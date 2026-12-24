// A list's filter (docs/plans/view-filter.md, `list-filter.ts`): the rows
// under a list its query matches, each under its parents up to the list.
// The kept rows equal a fresh build after every write of the writer's
// random walk, and every list whose shown rows changed is named in its
// change set, which a window reads again. A window under the filter reads
// its shown rows alone, says where the others sit, and counts a row's rows
// as the filter shows them.
//
// The walks hold the kept rows to a fresh `ListFilters`, the same code, so a
// change to what a filter shows, made alike on both sides, passes them (test
// audit MA8). The fixed cases hold it with their answers written out: "shows
// the rows its query matches under their parents, and leaves the rest out",
// "keeps the row you type in until you leave it", "keeps the Library's
// nodes its query matches, and leaves their rows whole", "keeps a node typed
// out of it until it's left", and the counts of a filtered list.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { formatViewWhere, LIBRARY_BLOCK_ID, LIBRARY_RESTING_VIEW, NO_VIEW, present, type FilterNode, type SearchQuery } from '@aleph/shared'
import { DETAIL, HOME, PERSON, PROJECT, SOURCE, STEP, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { letGo } from '../../../test-support/let-go.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { changedOutside, reloadInSlices, rowsToChange } from '../../../test-support/outside-reload.js'
import { ChangeSets, type ChangeSetBody } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { addTag } from './tag-edits.js'
import { createBlock, updateBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { holdFilterRow, listFilterCounts, ListFilters } from './list-filter.js'
import { readChildrenWindow } from './list-window.js'
import { fileIfUnplaced, libraryOrphans } from './library-filing.js'
import { positionAfterLast } from './positions.js'
import { compileQuery, matchBlocks, setBlockKind } from './search.js'
import { TrashHeldWatch } from './trash-held.js'
import { getBlockView, setBlockView } from './views.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-list-filter-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const where = (filter: FilterNode): SearchQuery => ({ filter })
const filterOn = (ctx: Ctx, list: string, filter: FilterNode) => { setBlockView(ctx, list, { ...NO_VIEW, where: where(filter) }) }
const placementOf = (block: string) => db.prepare('SELECT id FROM placements WHERE block_id = ? ORDER BY rowid LIMIT 1').pluck().get(block) as string

describe('a filtered list', () => {
  it('shows the rows its query matches under their parents, and leaves the rest out', async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    filterOn(ctx, HOME, { kind: 'text', text: 'detail' })
    const kept = present(await filters.ready(ctx, HOME))
    // "A detail" stands under "A step" under "Project", and in Home's own
    // rows too: both shown, with their parents; the rest of Home out.
    const details = db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id IN (?, ?)').pluck().all(DETAIL, STEP, HOME) as string[]
    expect(details).toHaveLength(2)
    expect([...kept.shown].sort()).toEqual([placementOf(PROJECT), placementOf(STEP), ...details].sort())
    expect(kept.matchedRows).toBe(2)
    const home = readChildrenWindow(ctx, { parentId: HOME, at: { index: 0 }, count: 50, within: HOME })
    expect(home.rows.map((r) => r.block.id)).toEqual([PROJECT, DETAIL])
    expect(home.length).toBe(2)
    // The others' places, for an edit to step round (P4).
    expect(present(home.hidden).length).toBeGreaterThan(0)
    // Project's count is of the rows the filter shows under it.
    expect(present(home.rows[0]).facts?.children).toBe(1)
    // Unfiltered, the same list reads whole.
    expect(readChildrenWindow(ctx, { parentId: HOME, at: { index: 0 }, count: 50 }).rows.length).toBeGreaterThan(1)
  })

  it("reads a list named on screen under its own filter, else the one above it, and a search node's under none of its own", async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    const read = (parentId: string, within?: string) =>
      readChildrenWindow(ctx, { parentId, at: { index: 0 }, count: 50, ...(within === undefined ? {} : { within }) }).rows.map((r) => r.block.id)
    const whole = read(STEP)
    // A list with no filter, named as its own: every row (U4, drift 5).
    expect(read(STEP, STEP)).toEqual(whole)
    filterOn(ctx, HOME, { kind: 'text', text: 'step' })
    filterOn(ctx, STEP, { kind: 'text', text: 'detail' })
    await filters.ready(ctx, HOME)
    await filters.ready(ctx, STEP)
    // Its own filter, named as its own or under Home's.
    expect(read(STEP, STEP)).toEqual([DETAIL])
    expect(read(STEP, HOME)).toEqual([DETAIL])
    // A read that names no list takes no filter: a count, a day's rows.
    expect(read(STEP)).toEqual(whole)
    const search = createBlock(ctx, 'Searching', null, HOME, positionAfterLast(db, HOME)).block.id
    setBlockKind(ctx, search, 'search')
    createBlock(ctx, 'A row of its own', null, search, positionAfterLast(db, search))
    filterOn(ctx, search, { kind: 'text', text: 'nothing like it' })
    await filters.ready(ctx, search)
    expect(read(search, search)).toHaveLength(1)
  })

  it('keeps the row you type in until you leave it', async () => {
    const notified: Array<Array<string | null>> = []
    const filters = new ListFilters((lists) => notified.push([...lists]))
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    const writer = new OrgWriter(db)
    writer.install()
    const changes = new ChangeSets(db)
    changes.install()
    filterOn(ctx, HOME, { kind: 'text', text: 'detail' })
    changes.drain()
    await filters.ready(ctx, HOME)
    filters.hold(ctx, HOME, placementOf(DETAIL))
    updateBlock(ctx, DETAIL, 'A thing', null)
    filters.take(ctx, present(changes.drain()))
    expect(present(filters.get(HOME)).shown.has(placementOf(DETAIL))).toBe(true)
    expect(present(filters.get(HOME)).matchedRows).toBe(0)
    // A row Enter makes stays while the row held is the same.
    const made = createBlock(ctx, 'Unmatched new row', null, STEP, positionAfterLast(db, STEP)).block.id
    filters.take(ctx, present(changes.drain()))
    expect(present(filters.get(HOME)).shown.has(placementOf(made))).toBe(true)
    // Left, it goes, and the lists it leaves are told.
    filters.hold(ctx, HOME, null)
    expect(present(filters.get(HOME)).shown.size).toBe(0)
    expect(notified.at(-1)).toContain(STEP)
  })
})

describe('a filtered list under a clause on the edited time', () => {
  it('takes a row whose edited time alone moved, in and out of the list (backlog #1910)', async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    const writer = new OrgWriter(db)
    writer.install()
    const changes = new ChangeSets(db)
    changes.install()
    const setTime = (at: number) => { db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(at, DETAIL) }
    // Every row but this one was edited just now, so only it is before 2010.
    setTime(1000)
    filterOn(ctx, HOME, { kind: 'time', field: 'edited', op: 'before', date: '2010-01-01' })
    changes.drain()
    const shown = () => present(filters.get(HOME)).shown.has(placementOf(DETAIL))
    expect(present(await filters.ready(ctx, HOME)).shown.has(placementOf(DETAIL))).toBe(true)
    // Its time moves to now: the change set names it in `edited` alone, and the filter lets it go.
    setTime(Date.now())
    const out = present(changes.drain())
    expect(out.edited?.map(([id]) => id)).toEqual([DETAIL])
    expect(out.blocks).not.toContain(DETAIL)
    filters.take(ctx, out)
    expect(shown()).toBe(false)
    expect(out.lists).toContain(HOME)
    // And back: it joins the list again.
    setTime(1000)
    const back = present(changes.drain())
    filters.take(ctx, back)
    expect(shown()).toBe(true)
    expect(back.lists).toContain(HOME)
  })
})

// The Library's filter (docs/plans/library-filter.md, `library-filter.ts`):
// the Library's own nodes its query matches, their rows whole.
const LIBRARY = LIBRARY_BLOCK_ID
const libraryOn = (ctx: Ctx, filter: FilterNode) => { setBlockView(ctx, LIBRARY, { ...LIBRARY_RESTING_VIEW, where: where(filter) }) }
const libraryPlacementOf = (block: string) =>
  db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(block, LIBRARY) as string
/** The Library's nodes, out of the Trash. */
const libraryNodes = () =>
  db.prepare('SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash)').pluck().all(LIBRARY) as string[]
/** A fresh build's matches, made on the main process. */
async function freshMatches(ctx: Ctx): Promise<string[]> {
  const fresh = new ListFilters()
  await fresh.ready({ ...ctx, filters: fresh }, LIBRARY)
  return [...(fresh.library.get()?.matched ?? [])].sort()
}

describe("the Library's filter", () => {
  it("keeps the Library's nodes its query matches, and leaves their rows whole", async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    // Two rows filed: Project, with a step under it, and Ana.
    addTag(ctx, PROJECT, 'task')
    addTag(ctx, PERSON, 'task')
    expect(libraryNodes()).toEqual(expect.arrayContaining([PROJECT, PERSON]))
    libraryOn(ctx, { kind: 'text', text: 'project' })
    await filters.ready(ctx, LIBRARY)
    expect([...present(filters.library.get()).matched]).toEqual([PROJECT])
    const library = readChildrenWindow(ctx, { parentId: LIBRARY, at: { index: 0 }, count: 50, within: LIBRARY })
    expect(library.rows.map((r) => r.block.id)).toEqual([PROJECT])
    expect(library.length).toBe(1)
    // Project's rows show whole: its step, which the query doesn't match.
    const own = readChildrenWindow(ctx, { parentId: PROJECT, at: { index: 0 }, count: 50 })
    const under = readChildrenWindow(ctx, { parentId: PROJECT, at: { index: 0 }, count: 50, within: LIBRARY })
    expect(under).toEqual(own)
    expect(under.rows.map((r) => r.block.id)).toEqual([STEP])
    // Its count of rows is its own.
    expect(present(library.rows[0]).facts?.children).toBe(1)
  })

  it("keeps a node typed out of it until it's left", async () => {
    const notified: Array<Array<string | null>> = []
    const filters = new ListFilters((lists) => notified.push([...lists]))
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    const writer = new OrgWriter(db)
    writer.install()
    const changes = new ChangeSets(db)
    changes.install()
    addTag(ctx, PROJECT, 'task')
    libraryOn(ctx, { kind: 'text', text: 'project' })
    changes.drain()
    await filters.ready(ctx, LIBRARY)
    filters.hold(ctx, LIBRARY, libraryPlacementOf(PROJECT))
    updateBlock(ctx, PROJECT, 'A plan', null)
    const body = present(changes.drain())
    filters.take(ctx, body)
    expect(present(filters.library.get()).matched.size).toBe(0)
    expect(filters.library.shows(PROJECT)).toBe(true)
    // Left, it goes, and the Library is told.
    expect(filters.hold(ctx, LIBRARY, null)).toEqual([LIBRARY])
    expect(filters.library.shows(PROJECT)).toBe(false)
    expect(notified.at(-1)).toEqual([LIBRARY])
    expect(readChildrenWindow(ctx, { parentId: LIBRARY, at: { index: 0 }, count: 50, within: LIBRARY }).rows).toEqual([])
  })

  it('catches up with the writes made while the search thread ran it', async () => {
    const writer = new OrgWriter(db)
    writer.install()
    const changes = new ChangeSets(db)
    changes.install()
    const base: Ctx = { db, requestOrgSync: () => {} }
    let ctx: Ctx = base
    // The thread's run: the matches it read, then a write lands before its answer.
    let wrote = false
    const filters: ListFilters = new ListFilters(() => {}, {
      runs: async (filter, limit) => {
        const older = matchBlocks(ctx, present(await compileQuery(ctx, filter)), new Set(), limit, { kept: true })
        if (!wrote) {
          wrote = true
          addTag(ctx, PERSON, 'task')
          filters.take(ctx, present(changes.drain()))
        }
        return older
      },
    })
    ctx = { ...base, filters }
    libraryOn(ctx, { kind: 'tag', op: 'has-any', tags: ['task'] })
    changes.drain()
    const kept = await filters.library.ready(ctx)
    expect(wrote).toBe(true)
    expect(present(kept).matched.has(PERSON)).toBe(true)
    expect([...present(kept).matched].sort()).toEqual(await freshMatches(ctx))
  })
})

/** The Library's filters the walk keeps: by text, by a tag, by its absence, by rows under a node. */
const LIBRARY_FILTERS: Array<[name: string, filter: FilterNode]> = [
  ['text', { kind: 'text', text: 'a' }],
  ['a tag', { kind: 'tag', op: 'has-any', tags: ['task'] }],
  ['no tag', { kind: 'not', child: { kind: 'tag', op: 'has-any', tags: ['task'] } }],
  ['rows under it', { kind: 'shape', shape: 'children' }],
]

/** The filters the walk keeps: on Home and on Project, by text, by a tag, by a field, by a task's state. */
const FILTERS: Array<[list: string, filter: FilterNode]> = [
  [HOME, { kind: 'text', text: 'a' }],
  [HOME, { kind: 'tag', op: 'has-any', tags: ['task'] }],
  [PROJECT, { kind: 'text', text: 'step' }],
  [HOME, { kind: 'property', key: 'status', op: 'exists', values: [] }],
]

// A reload of many headings lands in slices (EA15b part 4, step 7): the
// filter takes each slice's change set, on an index where a heading whose
// rows were dropped is not yet written again.
describe.each([
  ['a tag', { kind: 'tag', op: 'has-any', tags: ['task'] }],
  ['words', { kind: 'text', text: 'outside' }],
] as Array<[string, FilterNode]>)('a filter on Home by %s', (_name, filter) => {
  it('follows a change of many headings made outside Aleph, landed in slices', async () => {
    const writer = new OrgWriter(db)
    writer.install()
    writer.render()
    const trashHeld = new TrashHeldWatch(db)
    trashHeld.install()
    const changes = new ChangeSets(db)
    changes.install()
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => { trashHeld.settle() }, filters }
    filterOn(ctx, HOME, filter)
    const rows = rowsToChange(ctx)
    changes.drain()
    await filters.ready(ctx, HOME)
    const before = new Map(present(filters.get(HOME)).shownIn)
    const bodies: ChangeSetBody[] = []
    const slice = () => {
      const part = changes.drain()
      if (part === null) return
      filters.take(ctx, part)
      bodies.push(part)
    }
    const { size, slices } = await reloadInSlices(db, text => changedOutside(text, rows), slice)
    ctx.requestOrgSync()
    slice()
    expect(size).toBeGreaterThanOrEqual(50)
    expect(slices).toBeGreaterThan(50)
    // Kept through it: no slice let the filter go.
    const kept = present(filters.get(HOME))
    expect(kept).not.toBeNull()
    const fresh = present(await new ListFilters().ready(ctx, HOME))
    // A row new to the list stays shown until the row held changes, with its parents.
    const expected = new Set(fresh.shown)
    const add = (id: string) => {
      if (expected.has(id) || !fresh.rows.has(id)) return
      expected.add(id)
      for (const parent of present(fresh.rows.get(id)).parents) if (parent !== null) add(parent)
    }
    for (const id of filters.heldIn(HOME)) add(id)
    expect([...kept.shown].sort()).toEqual([...expected].sort())
    expect(kept.matchedRows).toBe(fresh.matchedRows)
    expect(fresh.matchedRows).toBeGreaterThan(5)
    // Every list whose shown rows changed was named, for a window to read it again.
    const named = new Set(bodies.flatMap(b => b.lists))
    for (const parent of new Set([...before.keys(), ...kept.shownIn.keys()])) {
      const was = [...(before.get(parent) ?? [])].sort().join()
      const now = [...(kept.shownIn.get(parent) ?? [])].sort().join()
      expect(was === now || named.has(parent), `${parent} not named`).toBe(true)
    }
  }, 60_000)
})

const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)

describe.each(FILTERS)('a filter on %s', (list, filter) => {
  it(`follows a random walk of ${STEPS} steps`, async () => {
    const writer = new OrgWriter(db)
    writer.install()
    writer.render()
    const trashHeld = new TrashHeldWatch(db)
    trashHeld.install()
    const changes = new ChangeSets(db)
    changes.install()
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => { trashHeld.settle() }, filters }
    filterOn(ctx, list, filter)
    // Some rows the filter can match, made before the walk starts.
    for (const text of ['A step further', 'Another thing']) createBlock(ctx, text, null, list, positionAfterLast(db, list))
    changes.drain()
    await filters.ready(ctx, list)
    const random = seeded(Number(process.env['ALEPH_WALK_SEED'] ?? 0xf17e))
    const { ops, at, pick } = walkOps(ctx, random)
    for (at.n = 0; at.n < STEPS; at.n++) {
      const before = new Map(filters.get(list)?.shownIn ?? [])
      const write = () => {
        try {
          pick(ops)()
        } catch {
          // A refused operation changes nothing, or rolls back what it began.
        }
      }
      // One step in ten is a large write of three (EA15b part 3): in slices,
      // inside one transaction, the filter taking each slice's change set,
      // whose named lists the check below reads with the last one's.
      const sliced: ChangeSetBody[] = []
      // A slice that lets the filter go (its view changed, or a definition)
      // leaves the slices after it no filter to name lists for: no window
      // reads until the write ends, and it reads the list whole then.
      let letGo = false as boolean
      const slice = () => {
        const part = changes.drain()
        if (part === null) return
        filters.take(ctx, part)
        sliced.push(part)
        if (filters.get(list) === null) letGo = true
      }
      if (throughLineAt(at.n)) await throughLine(db, [write, write, write], slice)
      else write()
      const body = changes.drain()
      if (body !== null) filters.take(ctx, body)
      const bodies = [...sliced, ...(body === null ? [] : [body])]
      // Let go (its view changed, or a definition): built again, as a read would.
      const kept = filters.get(list) ?? (await filters.ready(ctx, list))
      if (formatViewWhere(where(filter)) === null || kept === null) continue
      const fresh = present(await new ListFilters().ready(ctx, list))
      // A row new to the list stays shown until the row held changes, with its parents.
      const expected = new Set(fresh.shown)
      const add = (id: string) => {
        if (expected.has(id) || !fresh.rows.has(id)) return
        expected.add(id)
        for (const parent of present(fresh.rows.get(id)).parents) if (parent !== null) add(parent)
      }
      for (const id of filters.heldIn(list)) add(id)
      expect([...kept.shown].sort(), `step ${at.n}`).toEqual([...expected].sort())
      expect(kept.matchedRows, `step ${at.n}`).toBe(fresh.matchedRows)
      // Every list whose shown rows changed was named, for a window to read it again.
      if (bodies.length === 0 || letGo || filters.get(list) === null) continue
      const named = new Set(bodies.flatMap(b => b.lists))
      for (const parent of new Set([...before.keys(), ...kept.shownIn.keys()])) {
        const was = [...(before.get(parent) ?? [])].sort().join()
        const now = [...(kept.shownIn.get(parent) ?? [])].sort().join()
        expect(was === now || named.has(parent), `step ${at.n}: ${parent} not named`).toBe(true)
      }
    }
  }, 300_000)
})

// The writer's fixed cases (audit W16): the filter takes each step's change set, and at the end of a case the
// shown rows equal a fresh build's, and every list whose shown rows changed was named.
describe.each(FILTERS)("a filter on %s, over the writer's cases", (list, filter) => {
  it.each(SCENARIOS)('follows %s', async (_name, run) => {
    const writer = new OrgWriter(db)
    writer.install()
    writer.render()
    const trashHeld = new TrashHeldWatch(db)
    trashHeld.install()
    const changes = new ChangeSets(db)
    changes.install()
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {
        trashHeld.settle()
      },
      filters,
    }
    filterOn(ctx, list, filter)
    changes.drain()
    await filters.ready(ctx, list)
    const first = new Map(filters.get(list)?.shownIn ?? [])
    const bodies: ChangeSetBody[] = []
    const state = { letGo: false }
    run(ctx, () => {
      const body = changes.drain()
      if (body === null) return
      filters.take(ctx, body)
      bodies.push(body)
      if (filters.get(list) === null) state.letGo = true
    })
    const body = changes.drain()
    if (body !== null) filters.take(ctx, body)
    const kept = filters.get(list) ?? (await filters.ready(ctx, list))
    // A case that clears the filter (its view set) has none to hold.
    if (formatViewWhere(where(filter)) === null || kept === null || formatViewWhere(getBlockView(db, list)?.where) === null) return
    const fresh = present(await new ListFilters().ready(ctx, list))
    const expected = new Set(fresh.shown)
    const add = (id: string) => {
      if (expected.has(id) || !fresh.rows.has(id)) return
      expected.add(id)
      for (const parent of fresh.rows.get(id)?.parents ?? []) if (parent !== null) add(parent)
    }
    for (const id of filters.heldIn(list)) add(id)
    expect([...kept.shown].sort()).toEqual([...expected].sort())
    expect(kept.matchedRows).toBe(fresh.matchedRows)
    const named = new Set([...bodies, ...(body === null ? [] : [body])].flatMap((b) => b.lists))
    const unnamed = [...new Set([...first.keys(), ...kept.shownIn.keys()])].filter(
      (parent) => [...(first.get(parent) ?? [])].sort().join() !== [...(kept.shownIn.get(parent) ?? [])].sort().join() && !named.has(parent),
    )
    expect(state.letGo || bodies.length === 0 ? [] : unnamed, 'lists whose shown rows changed and were not named').toEqual([])
  })
})

describe.each(LIBRARY_FILTERS)("the Library's filter by %s", (_name, filter) => {
  it(`follows a random walk of ${STEPS} steps`, async () => {
    const writer = new OrgWriter(db)
    writer.install()
    writer.render()
    const trashHeld = new TrashHeldWatch(db)
    trashHeld.install()
    const changes = new ChangeSets(db)
    changes.install()
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => { trashHeld.settle() }, filters }
    // Some nodes filed before the walk starts, one with a row under it.
    addTag(ctx, PROJECT, 'task')
    addTag(ctx, PERSON, 'task')
    libraryOn(ctx, filter)
    changes.drain()
    await filters.ready(ctx, LIBRARY)
    const random = seeded(Number(process.env['ALEPH_WALK_SEED'] ?? 0x11b7))
    const { ops, at, pick } = walkOps(ctx, random)
    for (at.n = 0; at.n < STEPS; at.n++) {
      if (at.n % 10 === 0) await letGo()
      const before = new Set(filters.library.get()?.matched ?? [])
      const write = () => {
        try {
          pick(ops)()
        } catch {
          // A refused operation changes nothing, or rolls back what it began.
        }
      }
      // One step in ten is a large write of three, in slices (EA15b part 3).
      const sliced: ChangeSetBody[] = []
      let letGoFilter = false as boolean
      const slice = () => {
        const part = changes.drain()
        if (part === null) return
        filters.take(ctx, part)
        sliced.push(part)
        if (filters.library.get() === null) letGoFilter = true
      }
      if (throughLineAt(at.n)) await throughLine(db, [write, write, write], slice)
      else write()
      const body = changes.drain()
      if (body !== null) filters.take(ctx, body)
      const bodies = [...sliced, ...(body === null ? [] : [body])]
      // The walk may set the Library's view: its filter is then its own.
      if (formatViewWhere(getBlockView(db, LIBRARY)?.where) === null) libraryOn(ctx, filter)
      const letGone = letGoFilter || filters.library.get() === null
      const kept = filters.library.get() ?? (await filters.library.ready(ctx))
      expect(kept, `step ${at.n}`).not.toBeNull()
      expect([...present(kept).matched].sort(), `step ${at.n}`).toEqual(await freshMatches(ctx))
      // The Library was named whenever the nodes it shows changed, for a window to read it again.
      if (bodies.length === 0 || letGone) continue
      const same = before.size === present(kept).matched.size && [...before].every((id) => present(kept).matched.has(id))
      expect(same || new Set(bodies.flatMap((b) => b.lists)).has(LIBRARY), `step ${at.n}: the Library not named`).toBe(true)
    }
  }, 300_000)
})

// The "3 of 12" a filtered list shows, and the row held shown by the call the window makes (MA13,
// docs/test-audit.md).
describe('the counts of a filtered list', () => {
  it("counts the rows the filter matches of all the list's rows, and answers null for a list with no filter", async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    expect(await listFilterCounts(ctx, HOME)).toBeNull()
    filterOn(ctx, HOME, { kind: 'text', text: 'detail' })
    const kept = present(await filters.ready(ctx, HOME))
    expect(await listFilterCounts(ctx, HOME)).toEqual({ matched: 2, total: kept.rows.size })
    expect(kept.rows.size).toBeGreaterThan(2)
  })

  it("counts the Library's own nodes, or its orphans alone with Orphans on", async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    const first = createBlock(ctx, 'Orphan project', null, null, 'a0').block.id
    const second = createBlock(ctx, 'Orphan idea', null, null, 'a1').block.id
    fileIfUnplaced(db, first)
    fileIfUnplaced(db, second)
    const total = libraryNodes().length
    const orphans = libraryOrphans(db).size
    expect(libraryOrphans(db)).toEqual(new Set([first, second]))
    expect(total).toBeGreaterThan(orphans)
    expect(await listFilterCounts(ctx, LIBRARY)).toBeNull()
    // Two orphans match "orphan": a match set no smaller than the orphans.
    libraryOn(ctx, { kind: 'text', text: 'orphan' })
    expect(await listFilterCounts(ctx, LIBRARY)).toEqual({ matched: 2, total })
    expect(await listFilterCounts(ctx, LIBRARY, true)).toEqual({ matched: 2, total: orphans })
    // One orphan matches "project".
    libraryOn(ctx, { kind: 'text', text: 'project' })
    expect(await listFilterCounts(ctx, LIBRARY, true)).toEqual({ matched: 1, total: orphans })
    expect([...present(filters.library.get()).matched]).toEqual([first])
    // A node filed and also placed under a project is no orphan: it matches, and counts in neither orphan figure.
    libraryOn(ctx, { kind: 'text', text: 'detail' })
    expect(await listFilterCounts(ctx, LIBRARY)).toEqual({ matched: 1, total })
    expect(await listFilterCounts(ctx, LIBRARY, true)).toEqual({ matched: 0, total: orphans })
  })

  it('holds the row you type in shown under the filter, and lets it go with null', async () => {
    const filters = new ListFilters()
    const ctx: Ctx = { db, requestOrgSync: () => {}, filters }
    filterOn(ctx, HOME, { kind: 'text', text: 'detail' })
    await filters.ready(ctx, HOME)
    const row = placementOf(PERSON)
    expect(present(filters.get(HOME)).shown.has(row)).toBe(false)
    holdFilterRow(ctx, HOME, row)
    expect(present(filters.get(HOME)).shown.has(row)).toBe(true)
    holdFilterRow(ctx, HOME, null)
    expect(present(filters.get(HOME)).shown.has(row)).toBe(false)
    // A context with no filters holds nothing, and says nothing.
    expect(() => {
      holdFilterRow({ db, requestOrgSync: () => {} }, HOME, row)
    }).not.toThrow()
  })
})
