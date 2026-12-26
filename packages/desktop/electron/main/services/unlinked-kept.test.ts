// A page's Unlinked mentions kept as the writes come (EA15b part 10, E88,
// docs/plans/ea15-the-budgets.md, `unlinked-kept.ts`). Over the writer's
// walk, with steps that type a page's name into rows, link it, put it in an
// address and rename the page, every kept page's list equals a whole read
// after each write, and every window and page of it read through the kept
// list equals the same read whole; so do they with each read answered late,
// as the search thread answers, the walk's writes made while it was out.
// Then each kind of write a kept list must follow, one at a time, and a page
// whose name 20,000 rows say read as it reads at 1,000.
//
// The keeper fills itself with `readUnlinked`, the read the walk holds it to,
// so a change to what the read gives, made alike on both sides, passes the
// walk (test audit MB6). unlinked-mentions.test.ts holds what it gives with
// its answers written out: a row that says the page's name listed, a field
// of that name left out, a row filed in the Library listed once, none on a
// tag's or a field's page, and rows with a link or an address beside a plain
// mention. So do the cases of "a kept list follows" here: a row that comes
// to say the name comes first; a row linked, a row whose name moves into an
// address, a row trashed and a row made a code block each leave.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, type EntriesWindowRead } from '@aleph/shared'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { HOME, MENTION, PROJECT, SHARED, SOURCE, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { flatBetween } from '../../../test-support/counted.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import { linkUnlinkedMention } from './mention-links.js'
import { setBlockKind } from './search.js'
import type { Ctx } from './context.js'
import { readEntriesWindows, readEntriesWindowsKept, readUnlinkedMentionsKept } from './entries-window.js'
import { setOtherNames } from './other-names.js'
import { getUnlinkedMentions, readUnlinked, unlinkedRule } from './unlinked-mentions.js'
import { positionAfterLast } from './positions.js'
import { restoreBlock, trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'
import { UnlinkedKeeper, unlinkedColumns, type UnlinkedColumns } from './unlinked-kept.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-unlinked-kept-'))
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
    ? (pageId: string, rule: Parameters<typeof unlinkedColumns>[2]) => {
        builds++
        const read = unlinkedColumns(whole, pageId, rule)
        return new Promise<UnlinkedColumns | null>((resolve) => setImmediate(() => { resolve(read) }))
      }
    : null
  const unlinked = new UnlinkedKeeper({ from: 0, build })
  const ctx: Ctx = { ...whole, unlinked }
  const step = () => {
    const body = changes.drain()
    if (body === null) return
    unlinked.take(ctx, body)
  }
  return { ctx, whole, unlinked, step, builds: () => builds }
}

/** What differs between the page's kept list and a whole read, and between windows and pages read through each; empty when none. */
function wrongFor(ctx: Ctx, whole: Ctx, unlinked: UnlinkedKeeper, pageId: string, random: () => number): string[] {
  const kept = unlinked.keptOf(pageId)
  if (kept === null) return []
  const rule = unlinkedRule(whole, pageId)
  const fresh = rule === null ? [] : readUnlinked(whole, pageId, rule)
  const out: string[] = []
  if (rule === null) out.push(`${pageId} lists none now, and is kept`)
  if (JSON.stringify(kept) !== JSON.stringify(fresh)) out.push(`${pageId} kept ${JSON.stringify(kept)}\n    whole ${JSON.stringify(fresh)}`)
  const list = { kind: 'unlinked' as const, blockId: pageId }
  const reads: EntriesWindowRead[] = [
    { list, start: 0, count: 1_000 },
    { list, start: Math.floor(random() * 4), count: 1 + Math.floor(random() * 3) },
  ]
  const got = JSON.stringify(readEntriesWindows(ctx, reads))
  const want = JSON.stringify(readEntriesWindows(whole, reads))
  if (got !== want) out.push(`${pageId} windows: kept ${got}\n    whole ${want}`)
  const page = JSON.stringify(getUnlinkedMentions(ctx, pageId, 2, 1))
  const pageWhole = JSON.stringify(getUnlinkedMentions(whole, pageId, 2, 1))
  if (page !== pageWhole) out.push(`${pageId} a page: kept ${page}\n    whole ${pageWhole}`)
  return out
}

describe("a page's kept Unlinked mentions", () => {
  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
  // 0x4022 since 2026-12-24, when the walk's steps picked values that live in their field alone (#1930) and 0x4020's
  // late walk fell short of the rows moved; 0x4020 since 2026-12-09, when the walk gained formula rows (FX2 step 6)
  // and 0x401d's late walk fell short of the rows moved.
  for (const seed of [0x4022, 0x5eed]) {
    for (const late of [false, true]) {
      it(`equal a whole read after every write of a ${STEPS}-step walk (seed ${seed.toString(16)}${late ? ', each read answered late' : ''})`, async () => {
        const { ctx, whole, unlinked, step } = session(late)
        const random = seeded(seed + (late ? 1 : 0))
        const { ops, at, pick, live } = walkOps(ctx, random)
        // A page the walk's rows say: "Text 12", "Text about it".
        const TEXT = createBlock(ctx, 'Text', null, HOME, positionAfterLast(db, HOME)).block.id
        const pages = [TEXT, PROJECT, SHARED, MENTION]
        const names = ['Text', 'Project', 'A shared node', 'Lunch with', 'Passage', 'Plan B']
        ops.push(
          // A page's name typed into a row, alone, in a sentence, or twice.
          () => updateBlock(ctx, pick(live()), `${pick(['', 'About the ', 'went to '])}${pick(names)} ${at.n}`, null),
          () => updateBlock(ctx, pick(live()), `${pick(names)} and ${pick(names)}, ${at.n}`, null),
          // A page linked from a row that also says its name, or another's.
          () => updateBlock(ctx, pick(live()), `See [[id:${pick(pages)}][x]] and ${pick(names)} ${at.n}`, null),
          // Its name inside an address, alone or with a plain mention.
          () => updateBlock(ctx, pick(live()), `see https://example.org/${pick(names).replace(/ /g, '-')} ${random() < 0.5 ? pick(names) : 'here'} ${at.n}`, null),
          // A page renamed, given other names, or its other names taken away.
          () => updateBlock(ctx, pick(pages), pick(['Project', 'Text', 'Lunch with Ana', 'Plan B', 'Abc']), null),
          () => setOtherNames(ctx, pick(pages), random() < 0.4 ? [] : [pick(['Passage', 'Row of', 'Text'])], []),
          // A row made a code block, or a quote, and turned back.
          () => { setBlockKind(ctx, pick(live()), pick(['code', null] as const)) },
          // A row linked by "Link this".
          () => {
            const page = pick(pages)
            const listed = getUnlinkedMentions(whole, page, 50, 0).entries
            if (listed.length > 0) linkUnlinkedMention(ctx, pick(listed).block.id, page)
          },
        )
        step()
        for (const page of pages) await unlinked.ready(ctx, page)
        let moved = 0
        let letGo = 0
        let kept = 0
        for (at.n = 0; at.n < STEPS; at.n++) {
          if (at.n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
          // A read asked before this step's write, answered after it.
          const unkept = pages.filter((p) => unlinked.keptOf(p) === null)
          const asking = unkept.length > 0 ? unlinked.ready(ctx, pick(unkept)) : null
          const before = new Map(pages.map((p) => [p, JSON.stringify(unlinked.keptOf(p))]))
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
          for (const [p, was] of before) {
            if (was === 'null') continue
            const now = unlinked.keptOf(p)
            if (now === null) letGo++
            else if (JSON.stringify(now) !== was) moved++
          }
          const wrong: string[] = []
          for (const page of pages) {
            if (unlinked.keptOf(page) !== null) kept++
            wrong.push(...wrongFor(ctx, whole, unlinked, page, random))
          }
          expect(wrong, `step ${at.n}`).toEqual([])
          // Every tenth step, every page asked for again.
          if (at.n % 10 === 9) for (const page of pages) await unlinked.ready(ctx, page)
        }
        expect(moved).toBeGreaterThan(10)
        expect(letGo).toBeGreaterThan(0)
        expect(kept).toBeGreaterThan(STEPS)
      }, 300_000)
    }
  }
})

describe('a kept list follows', () => {
  /** A page named "Porto" with three rows saying it, kept; then `write` and its change set taken. */
  async function after(late: boolean, write: (ctx: Ctx, page: string, rows: string[]) => unknown) {
    const s = session(late)
    const page = createBlock(s.ctx, 'Porto', null, HOME, positionAfterLast(db, HOME)).block.id
    const rows = ['went to Porto', 'Porto again', 'nothing here'].map((text) => createBlock(s.ctx, text, null, HOME, positionAfterLast(db, HOME)).block.id)
    s.step()
    expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    expect(present(s.unlinked.keptOf(page)).map((e) => e.block).sort()).toEqual([rows[0], rows[1]].sort())
    // A millisecond later at least, so a write is the newest edit.
    await new Promise((resolve) => setTimeout(resolve, 5))
    await write(s.ctx, page, rows)
    s.step()
    const rule = unlinkedRule(s.whole, page)
    return { ...s, page, rows, kept: s.unlinked.keptOf(page), fresh: rule === null ? [] : readUnlinked(s.whole, page, rule) }
  }

  for (const late of [false, true]) {
    const when = late ? ', its read answered late' : ''

    it(`a row that comes to say the name comes first${when}`, async () => {
      const r = await after(late, (ctx, _page, rows) => updateBlock(ctx, present(rows[2]), 'and Porto too', null))
      expect(r.kept).toEqual(r.fresh)
      expect(present(present(r.kept)[0]).block).toBe(r.rows[2])
    })

    it(`a row linked by "Link this" leaves${when}`, async () => {
      const r = await after(late, (ctx, page, rows) => linkUnlinkedMention(ctx, present(rows[0]), page))
      expect(r.kept).toEqual(r.fresh)
      expect(present(r.kept).some((e) => e.block === r.rows[0])).toBe(false)
    })

    it(`a row whose name moves into an address leaves${when}`, async () => {
      const r = await after(late, (ctx, _page, rows) => updateBlock(ctx, present(rows[0]), 'see https://porto.example/x', null))
      expect(r.kept).toEqual(r.fresh)
      expect(present(r.kept).some((e) => e.block === r.rows[0])).toBe(false)
    })

    it(`a row trashed leaves, and comes back restored${when}`, async () => {
      const r = await after(late, (ctx, _page, rows) => { trashBlock(ctx, present(rows[1])) })
      expect(r.kept).toEqual(r.fresh)
      expect(present(r.kept).some((e) => e.block === r.rows[1])).toBe(false)
      restoreBlock(r.ctx, present(r.rows[1]))
      r.step()
      const rule = present(unlinkedRule(r.whole, r.page))
      expect(r.unlinked.keptOf(r.page)).toEqual(readUnlinked(r.whole, r.page, rule))
      expect(present(r.unlinked.keptOf(r.page)).some((e) => e.block === r.rows[1])).toBe(true)
    })

    it(`a row made a code block leaves${when}`, async () => {
      const r = await after(late, (ctx, _page, rows) => { setBlockKind(ctx, present(rows[0]), 'code') })
      expect(r.kept).toEqual(r.fresh)
      expect(present(r.kept).some((e) => e.block === r.rows[0])).toBe(false)
    })

    it(`the page renamed lets its list go, and the next read reads the new name${when}`, async () => {
      const r = await after(late, (ctx, page) => updateBlock(ctx, page, 'nothing', null))
      expect(r.kept).toBeNull()
      expect(await r.unlinked.ready(r.ctx, r.page)).toBe(true)
      expect(present(r.unlinked.keptOf(r.page)).map((e) => e.block)).toEqual([r.rows[2]])
    })

    it(`the page given another name lets its list go${when}`, async () => {
      const r = await after(late, (ctx, page) => setOtherNames(ctx, page, ['nothing'], []))
      expect(r.kept).toBeNull()
      expect(await r.unlinked.ready(r.ctx, r.page)).toBe(true)
      expect(present(r.unlinked.keptOf(r.page)).map((e) => e.block).sort()).toEqual([...r.rows].sort())
    })

    it(`the page's own edit that keeps its names keeps its list${when}`, async () => {
      const r = await after(late, (ctx, page) => { setBlockKind(ctx, page, null) })
      expect(r.kept).toEqual(r.fresh)
    })
  }

  it('a page too light to keep is read whole, as kept', async () => {
    const s = session()
    const keeper = new UnlinkedKeeper()
    const ctx: Ctx = { ...s.whole, unlinked: keeper }
    const page = createBlock(ctx, 'Porto', null, HOME, positionAfterLast(db, HOME)).block.id
    createBlock(ctx, 'went to Porto', null, HOME, positionAfterLast(db, HOME))
    expect(await keeper.ready(ctx, page)).toBe(false)
    expect(keeper.keptOf(page)).toBeNull()
    expect(await readUnlinkedMentionsKept(ctx, page, 20, 0)).toEqual(getUnlinkedMentions(s.whole, page, 20, 0))
  })

  it('an unlinked window waits for its keeper, and reads what a whole read reads', async () => {
    const { ctx, whole, unlinked } = session(true)
    const page = createBlock(ctx, 'Porto', null, HOME, positionAfterLast(db, HOME)).block.id
    for (let n = 0; n < 30; n++) createBlock(ctx, `Porto ${n}`, null, HOME, positionAfterLast(db, HOME))
    const list = { kind: 'unlinked' as const, blockId: page }
    const reads: EntriesWindowRead[] = [
      { list, start: 0, count: 5 },
      { list, start: 10, count: 5 },
    ]
    const got = await readEntriesWindowsKept(ctx, reads)
    expect(unlinked.keptOf(page)).not.toBeNull()
    expect(got).toEqual(readEntriesWindows(whole, reads))
  })
})

// The paths a kept list takes that the walk's few rows a step never reach (MB13, docs/test-audit.md).
describe('a kept list in the large and the concurrent', () => {
  /** A page named `name`, and `count` rows saying it, made before the keeper is asked. */
  function pageWith(ctx: Ctx, name: string, count: number): { page: string; rows: string[] } {
    const page = createBlock(ctx, name, null, HOME, positionAfterLast(db, HOME)).block.id
    const rows: string[] = []
    for (let n = 0; n < count; n++) rows.push(createBlock(ctx, `went to ${name} ${String(n)}`, null, HOME, positionAfterLast(db, HOME)).block.id)
    return { page, rows }
  }
  /** `count` more rows saying `name`. */
  function manyRows(ctx: Ctx, name: string, count: number): void {
    for (let n = 0; n < count; n++) createBlock(ctx, `again ${name} ${String(n)}`, null, HOME, positionAfterLast(db, HOME))
  }
  const NOTHING = { blocks: [], places: [], globals: [] }
  const idsOf = (count: number) => Array.from({ length: count }, (_, i) => `no-such-row-${String(i)}`)

  it('a second ask that finds a read out waits for it, and the read runs once', async () => {
    const s = session(true)
    const { page } = pageWith(s.ctx, 'Marlin', 3)
    s.step()
    const [first, second] = await Promise.all([s.unlinked.ready(s.ctx, page), s.unlinked.ready(s.ctx, page)])
    expect([first, second]).toEqual([true, true])
    expect(s.builds()).toBe(1)
  })

  it('three reads that each find a change give up, and the ask reads whole', async () => {
    const s = session()
    const { page } = pageWith(s.ctx, 'Quokka', 3)
    s.step()
    let reads = 0
    const keeper: { current: UnlinkedKeeper | null } = { current: null }
    // Each read is answered after a change to the definitions, which says it may have missed something.
    keeper.current = new UnlinkedKeeper({
      from: 0,
      build: (pageId, rule) => {
        reads++
        const columns = unlinkedColumns(s.whole, pageId, rule)
        keeper.current?.take(s.ctx, { ...NOTHING, globals: ['definitions'] })
        return Promise.resolve(columns)
      },
    })
    const ctx: Ctx = { ...s.whole, unlinked: keeper.current }
    expect(await keeper.current.ready(ctx, page)).toBe(false)
    expect(reads).toBe(3)
    expect(keeper.current.keptOf(page)).toBeNull()
  })

  it('a change set naming everything lets every list go, and a read out answers nothing', async () => {
    const s = session(true)
    const { page } = pageWith(s.ctx, 'Tern', 3)
    s.step()
    const asked = s.unlinked.ready(s.ctx, page)
    s.unlinked.take(s.ctx, { ...NOTHING, all: true })
    expect(await asked).toBe(false)
    expect(s.unlinked.keptOf(page)).toBeNull()
    expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    s.unlinked.take(s.ctx, { ...NOTHING, all: true })
    expect(s.unlinked.keptOf(page)).toBeNull()
  })

  it('a write naming more than 2,000 rows lets the list go, and sends a read out again', async () => {
    const s = session()
    const { page } = pageWith(s.ctx, 'Plover', 3)
    s.step()
    expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    s.unlinked.take(s.ctx, { ...NOTHING, blocks: idsOf(2_001) })
    expect(s.unlinked.keptOf(page)).toBeNull()
    // The same write while a read is out: it reads again, and keeps the list.
    const late = session(true)
    const { page: other } = pageWith(late.ctx, 'Wren', 3)
    late.step()
    const asked = late.unlinked.ready(late.ctx, other)
    late.unlinked.take(late.ctx, { ...NOTHING, blocks: idsOf(2_001) })
    expect(await asked).toBe(true)
    expect(late.builds()).toBe(2)
    expect(late.unlinked.keptOf(other)).toHaveLength(3)
  })

  it('more than 16 rows coming in one write are merged in, and as many leaving are taken out in one pass', async () => {
    const s = session()
    const { page } = pageWith(s.ctx, 'Marlin', 3)
    s.step()
    expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    const more: string[] = []
    for (let n = 0; n < 20; n++) more.push(createBlock(s.ctx, `also Marlin ${String(n)}`, null, HOME, positionAfterLast(db, HOME)).block.id)
    s.step()
    const rule = present(unlinkedRule(s.whole, page))
    expect(s.unlinked.keptOf(page)).toEqual(readUnlinked(s.whole, page, rule))
    expect(s.unlinked.keptOf(page)).toHaveLength(23)
    for (const row of more) updateBlock(s.ctx, row, 'no name here', null)
    s.step()
    expect(s.unlinked.keptOf(page)).toEqual(readUnlinked(s.whole, page, rule))
    expect(s.unlinked.keptOf(page)).toHaveLength(3)
  })

  it('a write moving more than 2,000 entries of one page lets the list go', async () => {
    const s = session()
    const { page, rows } = pageWith(s.ctx, 'Quokka', 1_200)
    s.step()
    expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    // Each of 1,200 rows leaves and comes back: 2,400 entries, from 1,200 rows named.
    for (const row of rows) updateBlock(s.ctx, row, 'Quokka again', null)
    s.step()
    expect(s.unlinked.keptOf(page)).toBeNull()
    expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    expect(s.unlinked.keptOf(page)).toEqual(readUnlinked(s.whole, page, present(unlinkedRule(s.whole, page))))
  }, 120_000)

  it('writes made while a read runs, more than 2,000 rows across the change sets, read the list again', async () => {
    const s = session(true)
    const { page } = pageWith(s.ctx, 'Tern', 3)
    s.step()
    const asked = s.unlinked.ready(s.ctx, page)
    manyRows(s.ctx, 'Tern', 1_100)
    s.step()
    manyRows(s.ctx, 'Tern', 1_100)
    s.step()
    expect(await asked).toBe(true)
    expect(s.builds()).toBeGreaterThan(1)
    expect(s.unlinked.keptOf(page)).toEqual(readUnlinked(s.whole, page, present(unlinkedRule(s.whole, page))))
  }, 120_000)

  it('lets the page asked least lately go past four pages kept', async () => {
    const s = session()
    const pages = ['Marlin', 'Quokka', 'Tern', 'Plover', 'Wren'].map((name) => pageWith(s.ctx, name, 2).page)
    s.step()
    for (const page of pages.slice(0, 4)) expect(await s.unlinked.ready(s.ctx, page)).toBe(true)
    // The first asked again: the second is the one asked least lately.
    expect(s.unlinked.keptOf(present(pages[0]))).not.toBeNull()
    expect(await s.unlinked.ready(s.ctx, present(pages[4]))).toBe(true)
    expect(pages.map((p) => s.unlinked.keptOf(p) !== null)).toEqual([true, false, true, true, true])
  })
})

describe("a page whose name 20,000 rows say reads its Unlinked mentions as at 1,000 (E88)", () => {
  /** A page named "Porto" under Home, and `count` rows saying it under a parent of their own. */
  const source = (count: number): string => {
    const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-11-28 Sat 09:00]\n:END:\n`
    let rows = ''
    for (let n = 0; n < count; n++) rows += `**** went to Porto ${n}\n${drawer(`a8100000-0000-4000-a000-${String(n).padStart(12, '0')}`)}`
    return (
      `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
      `** Home\n${drawer(HOME)}` +
      `*** Porto\n${drawer('a8000000-0000-4000-a000-000000000001')}` +
      `*** Trips\n${drawer('a8000000-0000-4000-a000-000000000002')}` +
      rows
    )
  }

  it('runs the same statements, in at most four times the time plus 3 ms', async () => {
    const made: Array<{ on: Database; at: string }> = []
    const ready = async (count: number) => {
      const at = mkdtempSync(join(tmpdir(), 'aleph-unlinked-kept-e88-'))
      const on = openDatabase(at)
      made.push({ on, at })
      loadWorkspace(on, source(count))
      const unlinked = new UnlinkedKeeper({ from: 0 })
      const ctx: Ctx = { db: on, requestOrgSync: () => {}, unlinked }
      const page = 'a8000000-0000-4000-a000-000000000001'
      expect(await unlinked.ready(ctx, page)).toBe(true)
      return () => {
        const { entries, total } = getUnlinkedMentions(ctx, page, 20, 0)
        if (entries.length !== 20 || total !== count) throw new Error(`${entries.length} entries of ${total}`)
        const [window] = readEntriesWindows(ctx, [{ list: { kind: 'unlinked', blockId: page }, start: 500, count: 100 }])
        if (present(window).rows.length !== 100) throw new Error(`a window of ${present(window).rows.length} rows`)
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

// The writer's fixed cases (audit W17): four pages kept as each case starts, the keeper taking each step's
// change set; at the end of a case every kept page's list, its windows and its pages equal a whole read.
describe("a page's kept Unlinked mentions, over the writer's cases", () => {
  it.each(SCENARIOS)('equal a whole read after %s', async (_name, run) => {
    const { ctx, whole, unlinked, step } = session()
    const pages = [PROJECT, SHARED, MENTION]
    // Rows that say the pages' names without linking them, so the lists hold something to move.
    for (const text of ['About the Project today', 'A shared node came up', 'Lunch with Ana again', 'Project and a shared node']) {
      createBlock(ctx, text, null, HOME, positionAfterLast(db, HOME))
    }
    step()
    for (const page of pages) await unlinked.ready(ctx, page)
    expect(pages.every((page) => unlinked.keptOf(page) !== null)).toBe(true)
    expect(unlinked.keptOf(PROJECT)?.length).toBeGreaterThan(0)
    run(ctx, () => {
      step()
    })
    step()
    const random = seeded(0x17)
    const wrong: string[] = []
    for (const page of pages) wrong.push(...wrongFor(ctx, whole, unlinked, page, random))
    expect(wrong.join('\n  ')).toBe('')
  })
})
