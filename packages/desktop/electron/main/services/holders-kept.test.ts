// A node's holders kept as the writes come (EA15b part 9, E39,
// docs/plans/ea15-the-budgets.md, `holders-kept.ts`). Over the writer's
// walk, every kept node's holders equal a whole read after each write, and
// every window of its "Appears as" groups and named sections read through
// the kept list equals the same window read whole; so do they with each
// sort answered late, as the search thread answers, the walk's writes made
// while it was out. Then each kind of write a kept list must follow, one at
// a time, and a window of a node 20,000 values name held to what it costs at
// 1,000.
//
// The walk holds the keeper to `readHolders`, and the keeper sorts and reads
// its entries with the same code (`compareHolders`, `holdersAmong`), so a
// change to what the read gives, made alike on both sides, passes the walk
// (test audit MA8). The cases of "a kept list follows" hold what it gives
// with their answers written out: the holder edited last comes first, a
// holder trashed leaves the list, a value bound to another node leaves it, a
// tagged holder is listed under its tag's section and an untagged one under
// none, and a value block that mentions the node holds it as no direct value.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, generateKeyBetween, present, type EntriesWindowRead } from '@aleph/shared'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { DIRECTOR, FILM, HOME, PERSON, SOURCE, STATUS, TODO, WRITE, seeded, valueBlockOf, walkOps } from '../../../test-support/writer-workspace.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { flatBetween } from '../../../test-support/counted.js'
import { NAMED, namedSource } from '../../../test-support/named-node.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { addTag } from './tag-edits.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addPropertyValue, rebindPropertyValueRef, removePropertyValue } from './block-properties.js'
import { createPropertyDefinition } from './property-definitions.js'
import { promoteAdhocKey, unpromoteAdhocKey } from './adhoc-properties.js'
import type { Ctx } from './context.js'
import { readEntriesWindows, readEntriesWindowsKept } from './entries-window.js'
import { fieldGroups, namedSections, readHolders } from './holders.js'
import { HolderKeeper, holderColumns, type HolderColumns } from './holders-kept.js'
import { settleLabels } from './labels.js'
import { getBlockReferences, getInverseRelations } from './references.js'
import { createPlacement, removePlacement } from './placement-edits.js'
import { positionAfterLast } from './positions.js'
import { fieldRowId } from './tag-fields.js'
import { setTagFieldSetting } from './tag-field-settings.js'
import { restoreBlock, trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-holders-kept-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/**
 * The walk's index with a keeper beside it, each change set given to it
 * (`step`), as the session drains them. With `late`, a whole read is made
 * when it is asked and answered once the writes made right after have gone,
 * as the search thread answers.
 */
function session(late = false, on: Database = db) {
  const trashHeld = new TrashHeldWatch(on)
  trashHeld.install()
  const changes = new ChangeSets(on)
  changes.install()
  const whole: Ctx = { db: on, requestOrgSync: () => { trashHeld.settle() } }
  let builds = 0
  const build = late
    ? (nodeId: string) => {
        builds++
        const read = holderColumns(whole, nodeId)
        return new Promise<HolderColumns | null>((resolve) => setImmediate(() => { resolve(read) }))
      }
    : null
  const holders = new HolderKeeper({ from: 0, build })
  const ctx: Ctx = { ...whole, holders }
  const step = () => {
    const body = changes.drain()
    if (body === null) return
    holders.take(ctx, body, body.followers ?? [])
  }
  const drain = () => present(changes.drain())
  return { ctx, whole, holders, step, drain, builds: () => builds }
}

/** Every node a value names, or a value block mentions, now. */
function namedNodes(on: Database = db): string[] {
  return on
    .prepare(
      `SELECT ref_block_id FROM block_property_values WHERE ref_block_id IS NOT NULL
       UNION SELECT l.target FROM block_links l JOIN block_property_values v ON v.ref_block_id = l.source_id WHERE l.source_kind = 'block' AND l.kind = 'id'
       ORDER BY 1`,
    )
    .pluck()
    .all() as string[]
}

/** What differs between the node's kept holders and a whole read, and between windows read through each; empty when none. */
function wrongFor(ctx: Ctx, whole: Ctx, holders: HolderKeeper, nodeId: string, random: () => number): string[] {
  const kept = holders.keptOf(nodeId)
  if (kept === null) return []
  const out: string[] = []
  const fresh = readHolders(whole, nodeId)
  if (JSON.stringify(kept) !== JSON.stringify(fresh)) out.push(`${nodeId} kept ${JSON.stringify(kept)}\n    whole ${JSON.stringify(fresh)}`)
  const lists: Array<EntriesWindowRead['list']> = [
    ...fieldGroups(fresh).map((g) => ({ kind: 'field' as const, blockId: nodeId, name: g.name })),
    ...namedSections(fresh).map((s) => ({ kind: 'named' as const, blockId: nodeId, name: s.name })),
  ]
  for (const list of lists) {
    const reads: EntriesWindowRead[] = [
      { list, start: 0, count: 1_000 },
      { list, start: Math.floor(random() * 4), count: 1 + Math.floor(random() * 3) },
    ]
    const got = JSON.stringify(readEntriesWindows(ctx, reads))
    const want = JSON.stringify(readEntriesWindows(whole, reads))
    if (got !== want) out.push(`${nodeId} ${list.kind} ${'name' in list ? list.name : ''}: kept ${got}\n    whole ${want}`)
  }
  return out
}

describe("a node's kept holders", () => {
  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
  for (const seed of [0x401d, 0x5eed]) {
    for (const late of [false, true]) {
      it(`equal a whole read after every write of a ${STEPS}-step walk (seed ${seed.toString(16)}${late ? ', each sort answered late' : ''})`, async () => {
        const { ctx, whole, holders, step } = session(late)
        const random = seeded(seed + (late ? 1 : 0))
        const { ops, at, pick } = walkOps(ctx, random, { restores: false })
        ops.push(
          // A word typed in a node values name, its labels deferred to the
          // edit's end, and the edit ended (EA15b part 2).
          () => {
            const named = namedNodes()
            if (named.length > 0) updateBlock(ctx, pick(named), pick(['Ana', 'Zé', `Typed ${at.n}`, 'Done', 'Todo']), null, { labels: 'later' })
          },
          () => {
            for (const id of namedNodes()) settleLabels(ctx, id)
          },
          // A value naming a node, given to a row, and a field's value bound to another node.
          () => {
            const live = db.prepare("SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND kind IS NULL AND id NOT LIKE '00000000-%' ORDER BY rowid").pluck().all() as string[]
            const row = pick(live)
            addPropertyValue(ctx, { id: fieldRowId(row, DIRECTOR), blockId: row, propertyId: DIRECTOR }, 'someone', pick([PERSON, FILM, WRITE]))
          },
          () => {
            const values = db.prepare('SELECT id FROM block_property_values WHERE ref_block_id IS NOT NULL ORDER BY rowid').pluck().all() as string[]
            if (values.length > 0) rebindPropertyValueRef(ctx, pick(values), pick([PERSON, FILM, TODO]), 'x')
          },
        )
        step()
        for (const node of namedNodes()) await holders.ready(ctx, node)
        let moved = 0
        let letGo = 0
        let kept = 0
        for (at.n = 0; at.n < STEPS; at.n++) {
          if (at.n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
          // A sort asked before this step's write, answered after it.
          const unkept = namedNodes().filter((n) => holders.keptOf(n) === null)
          const asking = unkept.length > 0 ? holders.ready(ctx, pick(unkept)) : null
          const before = new Map(namedNodes().map((n) => [n, JSON.stringify(holders.keptOf(n))]))
          const write = () => {
            try {
              pick(ops)()
            } catch {
              // A refused operation changes nothing, or rolls back what it began.
            }
          }
          if (throughLineAt(at.n)) await throughLine(db, [write, write, write], step)
          else write()
          step()
          if (asking !== null) await asking
          for (const [n, was] of before) {
            if (was === 'null') continue
            const now = holders.keptOf(n)
            if (now === null) letGo++
            else if (JSON.stringify(now) !== was) moved++
          }
          const wrong: string[] = []
          for (const node of namedNodes()) {
            if (holders.keptOf(node) !== null) kept++
            wrong.push(...wrongFor(ctx, whole, holders, node, random))
          }
          expect(wrong, `step ${at.n}`).toEqual([])
          // Every tenth step, every node asked for again.
          if (at.n % 10 === 9) for (const node of namedNodes()) await holders.ready(ctx, node)
        }
        expect(moved).toBeGreaterThan(10)
        expect(letGo).toBeGreaterThan(0)
        expect(kept).toBeGreaterThan(STEPS)
      }, 300_000)
    }
  }
})

describe('a kept list follows', () => {
  /** The keeper made ready for `node`, then `write` and its change set taken; the list after, kept and as a whole read. */
  async function after(late: boolean, node: string, write: (ctx: Ctx) => unknown) {
    const s = session(late)
    s.step()
    expect(await s.holders.ready(s.ctx, node)).toBe(true)
    await write(s.ctx)
    s.step()
    return { ...s, kept: s.holders.keptOf(node), fresh: readHolders(s.whole, node) }
  }

  for (const late of [false, true]) {
    const when = late ? ', its sort answered late' : ''

    it(`a holder edited comes first in its list${when}`, async () => {
      // Two holders of Todo's field, the older edited last.
      const r = await after(late, TODO, (ctx) => {
        const row = createBlock(ctx, 'Another task', null, HOME, positionAfterLast(db, HOME)).block.id
        addPropertyValue(ctx, { id: fieldRowId(row, STATUS), blockId: row, propertyId: STATUS }, 'Todo', TODO)
      })
      expect(r.kept).toEqual(r.fresh)
      // A millisecond later at least, so the edit is the newest.
      await new Promise((resolve) => setTimeout(resolve, 5))
      updateBlock(r.ctx, WRITE, 'TODO Write the thing again', null)
      r.step()
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
      expect(present(present(r.holders.keptOf(TODO))[0]).holder).toBe(WRITE)
    })

    it(`a holder whose edited time alone moved comes first in its list${when}`, async () => {
      // Backlog #1910: the write names the holder in `edited` and not in `blocks`; the order still follows the time.
      const r = await after(late, TODO, (ctx) => {
        const row = createBlock(ctx, 'Another task', null, HOME, positionAfterLast(db, HOME)).block.id
        addPropertyValue(ctx, { id: fieldRowId(row, STATUS), blockId: row, propertyId: STATUS }, 'Todo', TODO)
      })
      const first = present(present(r.kept)[0]).holder
      expect(first).not.toBe(WRITE)
      db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(Date.now() + 60_000, WRITE)
      r.step()
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
      expect(present(present(r.holders.keptOf(TODO))[0]).holder).toBe(WRITE)
    })

    it(`a holder trashed leaves its list, and comes back restored${when}`, async () => {
      const r = await after(late, TODO, (ctx) => { trashBlock(ctx, WRITE) })
      expect(r.kept).not.toBeNull()
      expect(r.kept).toEqual(r.fresh)
      expect(present(r.kept).some((e) => e.holder === WRITE)).toBe(false)
      restoreBlock(r.ctx, WRITE)
      r.step()
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
      expect(present(r.holders.keptOf(TODO)).some((e) => e.holder === WRITE)).toBe(true)
    })

    it(`a value naming the node added, removed, and bound to another node${when}`, async () => {
      let value = ''
      const r = await after(late, PERSON, (ctx) => {
        value = addPropertyValue(ctx, { id: fieldRowId(WRITE, DIRECTOR), blockId: WRITE, propertyId: DIRECTOR }, 'Ana', PERSON).id
      })
      expect(r.kept).toEqual(r.fresh)
      expect(present(r.kept).some((e) => e.holder === WRITE && e.direct)).toBe(true)
      rebindPropertyValueRef(r.ctx, value, TODO, 'Todo')
      r.step()
      expect(r.holders.keptOf(PERSON)).toEqual(readHolders(r.whole, PERSON))
      expect(present(r.holders.keptOf(PERSON)).some((e) => e.holder === WRITE)).toBe(false)
      rebindPropertyValueRef(r.ctx, value, PERSON, 'Ana')
      r.step()
      expect(r.holders.keptOf(PERSON)).toEqual(readHolders(r.whole, PERSON))
      removePropertyValue(r.ctx, value)
      r.step()
      expect(r.holders.keptOf(PERSON)).toEqual(readHolders(r.whole, PERSON))
      expect(present(r.holders.keptOf(PERSON)).some((e) => e.holder === WRITE)).toBe(false)
    })

    it(`a field typed by hand bound to a definition, and let go again${when}`, async () => {
      const now = Date.now()
      const r = await after(late, PERSON, () => {
        db.prepare("INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES ('hk-mood', ?, 'mood', '', 'adhoc', NULL, ?, ?)").run(WRITE, now, now)
        db.prepare("INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES ('hk-mood-1', 'hk-mood', '', ?, 0, ?, ?)").run(PERSON, now, now)
      })
      expect(r.kept).toEqual(r.fresh)
      const receipt = promoteAdhocKey(r.ctx, 'mood')
      r.step()
      const promoted = r.holders.keptOf(PERSON) ?? (await r.holders.ready(r.ctx, PERSON), r.holders.keptOf(PERSON))
      expect(promoted).toEqual(readHolders(r.whole, PERSON))
      expect(present(promoted).some((e) => e.propertyId === receipt.definitionId)).toBe(true)
      unpromoteAdhocKey(r.ctx, receipt)
      r.step()
      const back = r.holders.keptOf(PERSON) ?? (await r.holders.ready(r.ctx, PERSON), r.holders.keptOf(PERSON))
      expect(back).toEqual(readHolders(r.whole, PERSON))
    })

    it(`a tag given to a holder moves it to the section its tag names, and a tag’s setting changed lets the list go${when}`, async () => {
      const r = await after(late, TODO, (ctx) => setTagFieldSetting(ctx, STATUS, 'task', { inverseName: 'Tasks on it' }))
      // The setting let the list go: the next read sorts it again.
      expect(r.kept).toBeNull()
      expect(await r.holders.ready(r.ctx, TODO)).toBe(true)
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
      // A row with no tag holds Todo in References; tagged, in the task's section.
      const row = createBlock(r.ctx, 'An untagged row', null, HOME, positionAfterLast(db, HOME)).block.id
      addPropertyValue(r.ctx, { id: fieldRowId(row, STATUS), blockId: row, propertyId: STATUS }, 'Todo', TODO)
      r.step()
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
      expect(present(present(r.holders.keptOf(TODO)).find((e) => e.holder === row)).section).toBeNull()
      addTag(r.ctx, row, 'task')
      r.step()
      const kept = r.holders.keptOf(TODO)
      expect(kept).toEqual(readHolders(r.whole, TODO))
      expect(present(present(kept).find((e) => e.holder === row)).section).toBe('Tasks on it')
      expect(getInverseRelations(r.ctx, TODO)).toEqual(getInverseRelations(r.whole, TODO))
    })

    it(`a value block that comes to mention the node lets its list go${when}`, async () => {
      const valueBlock = db
        .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?')
        .pluck()
        .get(FILM, DIRECTOR) as string
      const r = await after(late, TODO, (ctx) => updateBlock(ctx, valueBlock, `Directed by [[id:${TODO}][Todo]]`, null))
      expect(r.kept).toBeNull()
      expect(await r.holders.ready(r.ctx, TODO)).toBe(true)
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
      expect(present(r.holders.keptOf(TODO)).some((e) => e.holder === FILM && !e.direct)).toBe(true)
    })

    it(`a write past 2,000 holders lets the list go${when}`, async () => {
      const r = await after(late, TODO, (ctx) => {
        const parent = createBlock(ctx, 'Many', null, HOME, positionAfterLast(db, HOME)).block.id
        let key: string | null = null
        for (let i = 0; i < 2_001; i++) createBlock(ctx, `row ${i}`, null, parent, (key = generateKeyBetween(key, null)))
      })
      expect(r.kept).toBeNull()
      expect(await r.holders.ready(r.ctx, TODO)).toBe(true)
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
    }, 60_000)

    it(`the edit’s end, naming every holder, keeps the list${when}`, async () => {
      const r = await after(late, TODO, (ctx) => updateBlock(ctx, TODO, 'To do', null, { labels: 'later' }))
      expect(r.kept).toEqual(r.fresh)
      const kept = r.kept
      settleLabels(r.ctx, TODO)
      r.step()
      // The same list, moved by nothing.
      expect(r.holders.keptOf(TODO)).toBe(kept)
      expect(r.holders.keptOf(TODO)).toEqual(readHolders(r.whole, TODO))
    })
  }
})

// The paths a kept list takes that the walk's few holders a step never reach (MA14, docs/test-audit.md).
describe('a kept list in the large and the concurrent', () => {
  /** `count` rows under Home, each holding Todo as its status. */
  function holdTodo(ctx: Ctx, count: number): string[] {
    const rows: string[] = []
    let key: string | null = null
    for (let i = 0; i < count; i++) {
      const row = createBlock(ctx, `holder ${String(i)}`, null, HOME, (key = generateKeyBetween(key, null))).block.id
      addPropertyValue(ctx, { id: fieldRowId(row, STATUS), blockId: row, propertyId: STATUS }, 'Todo', TODO)
      rows.push(row)
    }
    return rows
  }

  it('a change set naming everything lets every list go', async () => {
    const s = session()
    s.step()
    expect(await s.holders.ready(s.ctx, TODO)).toBe(true)
    expect(await s.holders.ready(s.ctx, PERSON)).toBe(true)
    s.holders.take(s.ctx, { blocks: [], tags: [], fields: [], places: [], refs: [], globals: [], all: true })
    expect(s.holders.keptOf(TODO)).toBeNull()
    expect(s.holders.keptOf(PERSON)).toBeNull()
    expect(await s.holders.ready(s.ctx, TODO)).toBe(true)
    expect(s.holders.keptOf(TODO)).toEqual(readHolders(s.whole, TODO))
  })

  /**
   * A film's director mentioning Todo beside other words, Todo named by as
   * many values as the app keeps a list from, and a keeper with that bound.
   */
  async function mentionedByAValue(write: (ctx: Ctx, director: string) => void = () => {}) {
    const s = session()
    const director = valueBlockOf(db, FILM)
    updateBlock(s.ctx, director, `Directed by [[id:${TODO}][Todo]]`, null)
    holdTodo(s.ctx, 500)
    write(s.ctx, director)
    s.step()
    const holders = new HolderKeeper()
    const ctx: Ctx = { ...s.whole, holders }
    const taken = async () => {
      const body = s.drain()
      holders.take(ctx, body, body.followers ?? [])
      expect(await holders.ready(ctx, TODO)).toBe(true)
      expect(holders.keptOf(TODO)).toEqual(readHolders(s.whole, TODO))
    }
    const listsFilm = () => holders.keptOf(TODO)?.some((e) => e.holder === FILM)
    expect(await holders.ready(ctx, TODO)).toBe(true)
    return { ctx, director, taken, listsFilm }
  }

  it('a value’s node that takes its first place takes its holder off the list (#1959)', async () => {
    const r = await mentionedByAValue()
    expect(r.listsFilm()).toBe(true)
    // No write in the value first: placing it is all the change set carries.
    createPlacement(r.ctx, r.director, HOME, positionAfterLast(db, HOME))
    await r.taken()
    expect(r.listsFilm()).toBe(false)
  }, 60_000)

  // A pin: a place taken off again leaves the node with none, where a row under Home leaves it filed in the Library.
  it('a value’s node unpinned brings its holder back to the list (#1959)', async () => {
    let pin = ''
    const r = await mentionedByAValue((ctx, director) => {
      pin = createPlacement(ctx, director, FAVORITES_BLOCK_ID, positionAfterLast(db, FAVORITES_BLOCK_ID)).id
    })
    expect(r.listsFilm()).toBe(false)
    removePlacement(r.ctx, pin)
    await r.taken()
    expect(r.listsFilm()).toBe(true)
  }, 60_000)

  it('more than 16 holders coming in one write are merged in, and as many leaving are taken out in one pass', async () => {
    const s = session()
    s.step()
    expect(await s.holders.ready(s.ctx, TODO)).toBe(true)
    const before = present(s.holders.keptOf(TODO)).length
    const rows = holdTodo(s.ctx, 20)
    s.step()
    const merged = present(s.holders.keptOf(TODO))
    expect(merged).toEqual(readHolders(s.whole, TODO))
    expect(merged.length).toBe(before + 20)
    for (const row of rows) expect(merged.some((e) => e.holder === row)).toBe(true)
    for (const row of rows) trashBlock(s.ctx, row)
    s.step()
    const left = present(s.holders.keptOf(TODO))
    expect(left).toEqual(readHolders(s.whole, TODO))
    expect(left.length).toBe(before)
  })

  it('sixteen holders coming and leaving are moved one by one, in the same order', async () => {
    const s = session()
    s.step()
    expect(await s.holders.ready(s.ctx, TODO)).toBe(true)
    const rows = holdTodo(s.ctx, 16)
    s.step()
    expect(s.holders.keptOf(TODO)).toEqual(readHolders(s.whole, TODO))
    for (const row of rows) trashBlock(s.ctx, row)
    s.step()
    expect(s.holders.keptOf(TODO)).toEqual(readHolders(s.whole, TODO))
  })

  it('a second ask that finds a sort running waits for it, and the sort runs once', async () => {
    const s = session(true)
    s.step()
    const first = s.holders.ready(s.ctx, TODO)
    const second = s.holders.ready(s.ctx, TODO)
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(s.builds()).toBe(1)
    expect(s.holders.keptOf(TODO)).toEqual(readHolders(s.whole, TODO))
  })

  it('writes made while a sort runs, more than 2,000 of them across the change sets, sort the list again', async () => {
    const s = session(true)
    s.step()
    const asked = s.holders.ready(s.ctx, TODO)
    // Two change sets, each of 1,100 holders: neither passes the limit, together they do.
    holdTodo(s.ctx, 1_100)
    s.step()
    holdTodo(s.ctx, 1_100)
    s.step()
    expect(await asked).toBe(true)
    expect(s.builds()).toBeGreaterThan(1)
    expect(s.holders.keptOf(TODO)).toEqual(readHolders(s.whole, TODO))
  }, 120_000)

  it('a write of one holder with more than 2,000 entries, made while a sort runs, sorts the list again', async () => {
    const s = session(true)
    s.step()
    const field = createPropertyDefinition(s.ctx, 'Knows', 'node', true).id
    const row = createBlock(s.ctx, 'Many mentions', null, HOME, positionAfterLast(db, HOME)).block.id
    s.step()
    const asked = s.holders.ready(s.ctx, PERSON)
    for (let i = 0; i < 2_001; i++) addPropertyValue(s.ctx, { id: fieldRowId(row, field), blockId: row, propertyId: field }, 'Ana', PERSON)
    s.step()
    expect(await asked).toBe(true)
    expect(s.builds()).toBeGreaterThan(1)
    expect(s.holders.keptOf(PERSON)).toEqual(readHolders(s.whole, PERSON))
  }, 120_000)

  it('more entries moving than 2,000, though fewer holders, let the list go', async () => {
    const s = session()
    s.step()
    const field = createPropertyDefinition(s.ctx, 'Knows', 'node', true).id
    const row = createBlock(s.ctx, 'Many mentions', null, HOME, positionAfterLast(db, HOME)).block.id
    s.step()
    expect(await s.holders.ready(s.ctx, PERSON)).toBe(true)
    // One holder naming Ana in 2,001 values of one field.
    for (let i = 0; i < 2_001; i++) addPropertyValue(s.ctx, { id: fieldRowId(row, field), blockId: row, propertyId: field }, 'Ana', PERSON)
    s.step()
    expect(s.holders.keptOf(PERSON)).toBeNull()
    expect(await s.holders.ready(s.ctx, PERSON)).toBe(true)
    expect(s.holders.keptOf(PERSON)).toEqual(readHolders(s.whole, PERSON))
    expect(present(s.holders.keptOf(PERSON)).filter((e) => e.holder === row)).toHaveLength(2_001)
  }, 120_000)
})

describe('a call for several windows of a node’s holders', () => {
  it('answers as the windows read whole, and lets the main process go between two', async () => {
    const { ctx, whole, holders, step } = session()
    step()
    expect(await holders.ready(ctx, TODO)).toBe(true)
    const name = present(fieldGroups(readHolders(whole, TODO))[0]).name
    const field = { kind: 'field' as const, blockId: TODO, name }
    const reads: EntriesWindowRead[] = [
      { list: field, start: 0, count: 1 },
      { list: { kind: 'mentions', blockId: PERSON }, start: 0, count: 5 },
      { list: field, start: 1, count: 2 },
      { list: field, start: 0, count: 50 },
    ]
    let between = false
    setImmediate(() => (between = true))
    const got = await readEntriesWindowsKept(ctx, reads)
    expect(between).toBe(true)
    expect(got).toEqual(readEntriesWindows(whole, reads))
  })
})

describe('a window of the References of a node 20,000 values name costs what it costs at 1,000 (E39)', () => {
  it('runs the same statements, in at most four times the time plus 3 ms', async () => {
    const made: Array<{ on: Database; at: string }> = []
    const ready = async (count: number) => {
      const at = mkdtempSync(join(tmpdir(), 'aleph-holders-kept-e39-'))
      const on = openDatabase(at)
      made.push({ on, at })
      loadWorkspace(on, namedSource(count))
      const holders = new HolderKeeper({ from: 0 })
      const ctx: Ctx = { db: on, requestOrgSync: () => {}, holders }
      expect(await holders.ready(ctx, NAMED)).toBe(true)
      const list = { kind: 'field' as const, blockId: NAMED, name: 'estado' }
      return () => {
        const [window] = readEntriesWindows(ctx, [{ list, start: 500, count: 100 }])
        if (present(window).rows.length !== 100) throw new Error(`a window of ${present(window).rows.length} rows`)
        getBlockReferences(ctx, NAMED, 20, 0, 20, 0, 20, 0, null)
        getInverseRelations(ctx, NAMED)
      }
    }
    try {
      const small = await ready(1_000)
      const large = await ready(20_000)
      expect(flatBetween(small, large).message).toBe('')
    } finally {
      for (const { on, at } of made) {
        on.close()
        rmSync(at, { recursive: true, force: true })
      }
    }
  }, 120_000)
})

// The writer's fixed cases (audit W17): every node a value names kept as each case starts, the keeper taking
// each step's change set; at the end of a case every kept node's holders, and every window of its groups and
// sections, equal a whole read.
describe("a node's kept holders, over the writer's cases", () => {
  it.each(SCENARIOS)('equal a whole read after %s', async (_name, run) => {
    const { ctx, whole, holders, step } = session()
    step()
    for (const node of namedNodes()) await holders.ready(ctx, node)
    run(ctx, () => {
      step()
    })
    step()
    const random = seeded(0x17)
    const wrong: string[] = []
    for (const node of namedNodes()) wrong.push(...wrongFor(ctx, whole, holders, node, random))
    expect(wrong.join('\n  ')).toBe('')
  })
})
