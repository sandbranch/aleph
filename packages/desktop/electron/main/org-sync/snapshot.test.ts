// The phone's snapshot (M2, docs/plans/m2-snapshot-and-captures.md). Built
// from the session's writer, it is the snapshot a fresh load of the file the
// session wrote builds, as P1's kept index is the index a rebuild makes
// (./kept-index.test.ts); its rows are the rows the windows list; and it is
// written on its cadence, at quit, and never once the session is gone.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stampMadeAt } from '../services/places.js'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import { formatPropertyName, present, type BlockWithPlacement, type GraphSnapshot, type SnapshotNode, FILE_FORMULA_OPTIONS, formulaStoredText, hostTimeZone, LIBRARY_RESTING_VIEW, snapshotProblems } from '@aleph/shared'
import { blobId, folderHash, markIndexDirty, readOrgFileState } from '../org-file-state.js'
import { listWholeFolder, readOrgTexts } from '../workspace-folder.js'
import { openWorkspaceIndex } from '../open-workspace.js'
import { addTag, removeTag } from '../services/tag-edits.js'
import { createBlock, setBlockNote, setTaskState, updateBlock } from '../services/block-edits.js'
import { addTagProperty } from '../services/tag-schema.js'
import { addPropertyValue, getBlockProperties } from '../services/block-properties.js'
import { createPropertyDefinition } from '../services/property-definitions.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import type { Ctx } from '../services/context.js'
import { deleteRendering } from '../services/delete-rendering.js'
import { ListFilters } from '../services/list-filter.js'
import { createPlacement } from '../services/placement-edits.js'
import { pinBlock } from '../services/favorites.js'
import { countChildRows, getChildren } from '../services/child-rows.js'
import { batchLinkOnlyTargets, linkRowCloneOf } from '../services/complete-rows.js'
import { setBlockKind } from '../services/search.js'
import { setSearchQuery } from '../services/search-queries.js'
import { setBlockView } from '../services/views.js'
import { WorkspaceCopies } from '../workspace-files.js'
import { createWorkspaceSession, type WorkspaceSession } from '../workspace-session.js'
import { loadWorkspace } from './load.js'
import { OrgWriter } from './org-writer.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot, filteredListsOf, filterResults, searchNodesOf, searchResults, SnapshotWriter, withResults } from './snapshot.js'
import { formulaNodesOf, withFormulas } from './snapshot-formulas.js'
import { cardListsOf, cardsOf, withCards } from './snapshot-cards.js'
import { GARDEN, gardenCards, gardenReading } from '../../../test-support/garden-cards.js'
import { h, CALENDAR, DETAIL, DONE, HOME, IDEA, LIBRARY, MENTION, ORPHAN, PERSON, HOUSEHOLD_BUDGET, PHONE_SOURCE, PROJECT, SOURCE, STATUS, STEP, SWEEP, TAGS, TASK, WRITE } from '../../../test-support/snapshot-workspace.js'
import { drawBytes } from '../../../test-support/twin-writes.js'
import { FormulaKeeper } from '../services/formula-kept.js'
import { snapshotsHere, startSnapshotThread } from './snapshot-builds.js'
import { DB_FILENAME } from '../db/index.js'
import { phoneFixture, readFolderText, relationsFixture, saveFolder, writeFolderText, writtenWithFormulas } from './test-support.js'
import { fieldRowId } from '../services/tag-fields.js'

/** The hash of the folder's files as they stand: what the index records of them. */
const folderHashOf = (folder: string) =>
  folderHash(new Map([...readOrgTexts(folder, listWholeFolder(folder).keys())].map(([path, text]) => [path, { blob: blobId(text) }])))
import { renderTrash } from './trash-render.js'
import { writeTrashFile } from '../workspace-trash.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

// The phone's fixtures are written the same at every run (backlog #1820): the
// ids an edit or a load makes drawn from one counter, set to 0 before the
// fixture's run (`drawBytes`, `withDrawnIds`), and its clock and zone fixed.
const drawn = vi.hoisted(() => ({ n: 0 }))
vi.mock('node:crypto', async (original) => (await import('../../../test-support/twin-writes.js')).withDrawnIds(await original<typeof import('node:crypto')>(), drawn))
const zoneWas = process.env.TZ
process.env.TZ = 'Europe/Lisbon'
afterAll(() => {
  if (zoneWas === undefined) delete process.env.TZ
  else process.env.TZ = zoneWas
})


const opts = { load: (db: Database, content: string, trash: string) => { loadWorkspace(db, content, { trash }) }, loadVersion: 'b', zone: hostTimeZone() }

/** The index in `dir` of the workspace folder `folder`. */
function openIndex(dir: string, folder: string): Database {
  const opened = openWorkspaceIndex(dir, folder, opts)
  if (!opened.ok) throw opened.error
  return opened.db
}

/** The snapshot of `ctx`'s index with its search results and its Cards lists' cards, as a run writes it. */
async function snapshotOf(ctx: Ctx, data = loadSerializeData(ctx.db)): Promise<GraphSnapshot> {
  const snapshot = buildSnapshot(ctx, data)
  if (snapshot === null) throw new Error('the index holds no record of the file')
  const results = await searchResults(ctx, searchNodesOf(snapshot))
  const filters = await filterResults(ctx, filteredListsOf(ctx.db, snapshot))
  return withCards(withResults(snapshot, present(results), snapshot.orgSha256, present(filters)), present(await cardsOf(ctx, cardListsOf(snapshot), present(results))))
}

/**
 * A snapshot without what a load mints: the id of a value written whole on its holder's line, which reads as its text, as a value
 * with no block of its own does; the times of a block with no heading of its own; and the order of a node's `places`, by each
 * place's age, which a load sets to its own time (backlog #1801), so they are compared as a set. `text` is the file the load read.
 */
function comparable(s: GraphSnapshot, text: string) {
  const headed = new Set([...text.matchAll(/^:ID: (\S+)$/gm)].map(m => present(m[1])))
  const minted = new Set(Object.keys(s.nodes).filter(id => !text.includes(id)))
  const valueOf = (v: string): string => {
    if (Object.hasOwn(s.nodes, v) && !minted.has(v)) return v
    const node = s.nodes[v]
    return `value ${JSON.stringify(node === undefined ? { title: v } : { title: node.title, runs: node.runs })}`
  }
  const nodes: Record<string, Partial<SnapshotNode>> = {}
  for (const [id, node] of Object.entries(s.nodes)) {
    if (minted.has(id)) continue
    const { created, updated, ...rest } = node
    const kept: Partial<SnapshotNode> = headed.has(id) ? { ...rest, created, updated } : rest
    if (node.fields !== undefined) kept.fields = node.fields.map(f => ({ ...f, values: f.values.map(valueOf) }))
    if (node.places !== undefined) kept.places = [...node.places].sort()
    nodes[id] = kept
  }
  return { roots: s.roots, days: s.days, tags: s.tags, fields: s.fields, nodes }
}

/** `v` as JSON with every object's keys in order, at every depth. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_key, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)))
      : x,
  )

/** The two snapshots side by side, with only what differs spelled out. */
function expectSame(live: GraphSnapshot, rebuilt: GraphSnapshot, text: string): void {
  const a = comparable(live, text)
  const b = comparable(rebuilt, text)
  const diffs: string[] = []
  for (const key of ['roots', 'days', 'tags', 'fields'] as const) {
    if (canonical(a[key]) !== canonical(b[key])) diffs.push(`${key}:\n  live:    ${canonical(a[key])}\n  rebuilt: ${canonical(b[key])}`)
  }
  for (const id of new Set([...Object.keys(a.nodes), ...Object.keys(b.nodes)])) {
    const x = canonical(a.nodes[id] ?? null)
    const y = canonical(b.nodes[id] ?? null)
    if (x !== y) diffs.push(`${id}:\n  live:    ${x}\n  rebuilt: ${y}`)
  }
  expect(diffs.join('\n')).toBe('')
}

/** A list in its view's order, as the window lays it out (`lib/view-rows.ts`). */
function inViewOrder(items: BlockWithPlacement[]): BlockWithPlacement[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.view?.rank ?? a.index) - (b.item.view?.rank ?? b.index))
    .map(e => e.item)
}

const placementOf = (ctx: Ctx, blockId: string, parentId: string) =>
  ctx.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, parentId) as string

/** A minute on: times the file keeps to the minute stay apart. */
const aMinuteOn = () => vi.setSystemTime(Date.now() + 60_000)

describe('the snapshot is the one a fresh load of the file builds', () => {
  let root: string
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // Inside a minute: the file keeps it, and the snapshot, to the minute.
    vi.setSystemTime(new Date(2026, 9, 20, 9, 0, 30, 250))
    drawn.n = 0
    drawBytes(drawn)
    root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-'))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })

  it('over clones, references, the Library, days, fields, a view, a search node and runs', async () => {
    writeFolderText(root, PHONE_SOURCE)
    const db = openIndex(join(root, 'live'), root)
    const writer = new OrgWriter(db)
    writer.install()
    const copies = new WorkspaceCopies(db, root)
    copies.install()
    const ctx: Ctx = { db, requestOrgSync: () => { markIndexDirty(db) } }
    let fresh: Database | null = null
    try {
      // A row with a link, code, emphasis and a web link.
      updateBlock(ctx, STEP, `See *[[id:${PERSON}][Ana]]* run ~pnpm backlog~ and /this/, on [[https://example.com][the site]]`, null)
      // A note made at a place: a place's Made here on the phone
      // (docs/plans/where-made.md), the place PROJECT standing in for one.
      stampMadeAt(ctx, [STEP], PROJECT)
      // A clone, and a mention's clone, a reference.
      createPlacement(ctx, DETAIL, HOME, 'zz')
      createPlacement(ctx, PERSON, PROJECT, 'zz', { isReference: true })
      aMinuteOn()
      // Fields: an option, a number given no node (it gets one of its own, #1324), a value holding a pill.
      addTag(ctx, PROJECT, 'task')
      const rating = createPropertyDefinition(ctx, 'rating', 'number', false)
      const company = createPropertyDefinition(ctx, 'company', 'free', true)
      addTagProperty(ctx, 'task', rating.id)
      addTagProperty(ctx, 'task', company.id)
      const fields = getBlockProperties(ctx, PROJECT)
      addPropertyValue(ctx, present(fields.find(f => f.propertyId === STATUS)), 'Done', DONE)
      const five = addPropertyValue(ctx, present(fields.find(f => f.propertyId === rating.id)), '5', null)
      const withAna = createBlock(ctx, `[[id:${PERSON}][Ana]] and Rui`, null, null, 'a0')
      addPropertyValue(ctx, present(fields.find(f => f.propertyId === company.id)), 'Ana and Rui', withAna.block.id)
      setBlockNote(ctx, PROJECT, 'Why this matters.')
      pinBlock(ctx, PROJECT)
      // The project read as a document (docs/plans/document-view.md).
      setBlockView(ctx, PROJECT, { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, layout: 'document' })
      aMinuteOn()
      setTaskState(ctx, WRITE, 'done')
      aMinuteOn()
      // A day visited and left empty, and one written on.
      const emptyDay = getOrCreateDate(ctx, 2026, 10, 19).dayId
      const { dayId, monthId } = getOrCreateDate(ctx, 2026, 10, 20)
      const onTheDay = createBlock(ctx, 'Written on the day', null, dayId, 'a0')
      // A Date value on the porch's sweep, which the day lists under "Appears as Due".
      const due = createPropertyDefinition(ctx, 'due', 'date', false)
      addPropertyValue(ctx, { id: fieldRowId(SWEEP, due.id), blockId: SWEEP, propertyId: due.id }, '2026-10-20', null)
      // A code block.
      const snippet = createBlock(ctx, '', null, PROJECT, 'zzz')
      setBlockKind(ctx, snippet.block.id, 'code')
      updateBlock(ctx, snippet.block.id, 'echo one\necho two', null)
      // A row with a row under it, deleted.
      const scrap = createBlock(ctx, 'Scrap', null, HOME, 'zzzz')
      const scrapChild = createBlock(ctx, 'Under the scrap', null, scrap.block.id, 'a0')
      deleteRendering(ctx, placementOf(ctx, scrap.block.id, HOME))
      // A search node for the tasks, and Home sorted by text, done tasks hidden.
      const search = createBlock(ctx, 'Open tasks', null, HOME, 'zzzzz')
      setBlockKind(ctx, search.block.id, 'search')
      setSearchQuery(ctx, search.block.id, { filter: { kind: 'tag', op: 'has-any', tags: ['task'] } })
      setBlockView(ctx, HOME, { sort: { by: 'text', propertyId: null, desc: true }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false })
      gardenReading(ctx, HOME, 'zzzzzz', rating.id, company.id) // A list laid out as Cards (backlog #1773).
      aMinuteOn()

      // Saved as the session saves it (`workspace-session.ts`): the trash file first.
      const out = writer.render()
      writeTrashFile(db, root, renderTrash(db, out.carries))
      saveFolder(db, root, join(root, 'live'), out)
      const saved = readFolderText(root)
      const live = await snapshotOf(ctx)

      fresh = openIndex(join(root, 'fresh'), root)
      const rebuilt = await snapshotOf({ db: fresh, requestOrgSync: () => {} })
      expectSame(live, rebuilt, saved)
      // The fixture the phone's tests decode: the snapshot as a session's writer writes it, the
      // formulas' keeper's values in it (`copies.ts`). Beside it, that snapshot with the groups the
      // Mac lists on each node's page, which the phone's own match (backlog #1801).
      const phone = await writtenWithFormulas(ctx, root)
      const relations = relationsFixture(ctx, phone)
      phoneFixture('snapshot.json', JSON.stringify(phone, null, 2) + '\n')
      phoneFixture('relations.json', JSON.stringify({ snapshot: phone, nodes: relations }, null, 2) + '\n')
      // Every group the phone lists has rows in it, the Clippings and Related aside.
      const titles = new Set(Object.values(relations).flatMap(r => r.groups.map(g => g.title)))
      for (const title of ['Made here', 'Notes on it', 'Parts', 'Chores', 'Sites', 'Tagged with this', 'Mentioned in', 'Cloned in', 'Appears as Status', 'Appears as Due', 'Used by tags', 'Held by', 'Extended by', 'Unlinked mentions'])
        expect([...titles], title).toContain(title)

      expect(live.orgSha256).toBe(present(readOrgFileState(db)).sha256)
      expect(live.resultsSha256).toBe(live.orgSha256)
      const n = live.nodes
      // Runs, only where the text has markup.
      expect(n[STEP]).toMatchObject({
        title: 'See Ana run pnpm backlog and this, on the site',
        runs: [
          { t: 'text', s: 'See ' },
          { t: 'link', s: 'Ana', id: PERSON, em: ['bold'] },
          { t: 'text', s: ' run ' },
          { t: 'code', s: 'pnpm backlog' },
          { t: 'text', s: ' and ' },
          { t: 'text', s: 'this', em: ['italic'] },
          { t: 'text', s: ', on ' },
          { t: 'web', s: 'the site', href: 'https://example.com' },
        ],
      })
      expect(present(n[DETAIL]).runs).toBeUndefined()
      expect(n[snippet.block.id]).toMatchObject({ kind: 'code', title: 'echo one', runs: [{ t: 'code', s: 'echo one\necho two' }] })
      // Clones and the reference.
      expect(present(n[STEP]).rows).toEqual([{ id: DETAIL, clone: true }])
      expect(present(n[PROJECT]).rows).toContainEqual({ id: PERSON, clone: true })
      // Where a note was made, which a place's Made here lists.
      expect(present(n[STEP]).madeAt).toBe(PROJECT)
      expect(present(n[PERSON]).madeAt).toBeUndefined()
      // Home in its view: by text, high to low, the done tasks left out
      // (the project's status, Done, ticks its box).
      expect(present(n[PROJECT]).task).toBe('done')
      expect(present(present(n[HOME]).rows).map(r => r.id)).toEqual([search.block.id, MENTION, GARDEN, HOUSEHOLD_BUDGET, PERSON, DETAIL])
      expect(present(present(n[HOME]).rows).find(r => r.id === DETAIL)).toEqual({ id: DETAIL, clone: true })
      // A layout, where a node has one; the outline says nothing.
      expect(present(n[PROJECT]).layout).toBe('document')
      expect(present(n[HOME]).layout).toBeUndefined()
      expect(n[GARDEN]).toMatchObject({ layout: 'cards', cards: gardenCards(rating.id, company.id) })
      // The Library's orphan, the pin, the days.
      expect(present(n[ORPHAN]).orphan).toBe(true)
      expect(present(n[LIBRARY]).rows).toContainEqual({ id: ORPHAN })
      expect(live.roots).toEqual({ home: HOME, library: LIBRARY, calendar: CALENDAR, tags: TAGS, pinned: [PROJECT] })
      expect(live.days).toEqual({ '2026-10-20': dayId })
      expect(present(n[monthId]).rows).toEqual([{ id: dayId }])
      expect(present(n[dayId]).rows).toEqual([{ id: onTheDay.block.id }])
      // Fields: an option by its node, a number by its own node, a value with a pill as its node.
      expect(present(n[PROJECT]).fields).toEqual([
        { field: STATUS, values: [DONE] },
        { field: rating.id, values: [present(five.refBlockId)] },
        { field: company.id, values: [withAna.block.id] },
      ])
      expect(n[withAna.block.id]).toMatchObject({ title: 'Ana and Rui', runs: [{ t: 'link', s: 'Ana', id: PERSON }, { t: 'text', s: ' and Rui' }] })
      expect(present(n[PERSON]).fields).toEqual([{ field: 'key:nickname', values: [expect.any(String)] }])
      expect(live.fields).toMatchObject({
        [STATUS]: { name: 'status', label: 'Status', type: 'free', multi: false },
        [rating.id]: { name: 'rating', label: 'Rating', type: 'number', multi: false },
        'key:nickname': { name: 'nickname', label: 'Nickname', type: 'free', multi: true },
      })
      // The phone's table reads `label`: the one rule the Mac's table draws a name by, on every field (backlog #1899).
      for (const def of Object.values(live.fields)) expect(def.label).toBe(formatPropertyName(def.name))
      expect(live.tags['task']).toEqual({ id: TASK, color: 'teal', fields: [STATUS, rating.id, company.id].map(field => ({ field })) })
      // A tag in a colour of your own, which the phone draws (2026-11-16).
      expect(live.tags['idea']).toEqual({ id: IDEA, color: '#3a7bd5' })
      // The task, done, its note, the search node's results, newest edit first.
      expect(n[WRITE]).toMatchObject({ task: 'done', closedAt: new Date(2026, 9, 20, 9, 2).getTime(), tags: ['task'] })
      expect(present(n[PROJECT]).note).toBe('Why this matters.')
      expect(present(n[search.block.id]).results).toEqual([WRITE, PROJECT])
      // What it looks for, in words, for the phone to show under its title (backlog #1826).
      expect(present(n[search.block.id]).searchLine).toBe('Lists the nodes tagged #task.')
      expect(present(n[onTheDay.block.id]).created).toBe(new Date(2026, 9, 20, 9, 3).getTime())
      // Left out: the deleted row and the row under it, the empty day.
      for (const id of [scrap.block.id, scrapChild.block.id, emptyDay]) expect(n[id]).toBeUndefined()

      // Every list holds the rows a window lists (`getChildren`), in its view's
      // order, each a clone as the window draws it: by the clone rule, or a
      // link alone on its row by its node's count (docs/plans/exact-clones.md).
      for (const [id, node] of Object.entries(n)) {
        const rows = inViewOrder(getChildren(ctx, id)).filter(r => Object.hasOwn(n, r.block.id))
        const standing = batchLinkOnlyTargets(ctx, rows.map(r => r.block.id))
        const listed = rows.map(r => {
          const target = standing.get(r.block.id)
          const clone = r.isClone === true || (target !== undefined && linkRowCloneOf(ctx, r.block.id, target) !== null)
          return { id: r.block.id, ...(clone ? { clone: true } : {}) }
        })
        expect(node.rows ?? [], node.title).toEqual(listed)
      }
    } finally {
      copies.close()
      writer.uninstall()
      db.close()
      fresh?.close()
    }
  })
})

// --- a filtered list (docs/plans/view-filter.md) --------------------------------------

const PLANS = 'f1000000-0000-4000-a000-000000000001'
const REVIEW = 'f1000000-0000-4000-a000-000000000002'
const REVIEW_DETAIL = 'f1000000-0000-4000-a000-000000000003'
const HOLIDAYS = 'f1000000-0000-4000-a000-000000000004'
const MEETINGS = 'f1000000-0000-4000-a000-000000000005'
const CALL = 'f1000000-0000-4000-a000-000000000006'
const STANDUP = 'f1000000-0000-4000-a000-000000000007'
const WITH_FILTER = SOURCE.replace(
  h(3, 'Ana', PERSON, ':nickname: Aninhas\n'),
  h(3, 'Ana', PERSON, ':nickname: Aninhas\n') +
    h(3, 'Plans', PLANS, `:FILTER_QUERY: {"filter":{"kind":"all","children":[{"kind":"text","text":"budget"}]}}\n`) +
    h(4, 'Q1 budget review', REVIEW) +
    h(5, 'a detail of it', REVIEW_DETAIL) +
    h(4, 'Holidays', HOLIDAYS) +
    h(4, 'Meetings', MEETINGS) +
    h(5, 'the budget call', CALL) +
    h(5, 'standup', STANDUP),
)

describe('a filtered list on the phone', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  // The phone showed a filtered list whole (filed 2026-11-16): the snapshot
  // carries the rows its filter shows, each under its parents, and its counts.
  it('carries the rows its filter shows under each node, and how many it matches of all', async () => {
    writeFolderText(root, WITH_FILTER)
    const db = openIndex(join(root, 'index'), root)
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    try {
      const snapshot = await snapshotOf(ctx)
      // The rows stay whole; the filter says which show.
      expect(present(present(snapshot.nodes[PLANS]).rows).map(r => r.id)).toEqual([REVIEW, HOLIDAYS, MEETINGS])
      const filter = present(present(snapshot.nodes[PLANS]).filter)
      expect(filter.matched).toBe(2)
      expect(filter.total).toBe(6)
      expect(Object.keys(filter.shown).sort()).toEqual([MEETINGS, PLANS].sort())
      expect([...present(filter.shown[PLANS])].sort()).toEqual([MEETINGS, REVIEW].sort())
      expect(filter.shown[MEETINGS]).toEqual([CALL])
      // A list with no filter carries none.
      expect(present(snapshot.nodes[HOME]).filter).toBeUndefined()
      expect(snapshotProblems(snapshot)).toEqual([])
      // A filter that went since the run is left off.
      const unfiltered = present(buildSnapshot(ctx, loadSerializeData(db)))
      const ran = present(await filterResults(ctx, [PLANS]))
      expect(present(withResults(unfiltered, new Map(), '', ran, new Set()).nodes[PLANS]).filter).toBeUndefined()
    } finally {
      db.close()
    }
  })

  // The Library's filter picks its own nodes alone (docs/plans/library-filter.md,
  // D9): the snapshot names the Library's list alone, and says the rows under
  // each show whole.
  it("carries the Library's filter on its own nodes, the rows under each whole", async () => {
    writeFolderText(root, WITH_FILTER)
    const db = openIndex(join(root, 'index'), root)
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    try {
      setBlockView(ctx, LIBRARY, { ...LIBRARY_RESTING_VIEW, where: { filter: { kind: 'text', text: 'thought' } } })
      const snapshot = await snapshotOf(ctx)
      const filter = present(present(snapshot.nodes[LIBRARY]).filter)
      expect(filter.ownRows).toBe(true)
      expect(Object.keys(filter.shown)).toEqual([LIBRARY])
      expect(filter.shown[LIBRARY]).toEqual([ORPHAN])
      const keeper = new ListFilters()
      await keeper.ready({ ...ctx, filters: keeper }, LIBRARY)
      expect(filter.matched).toBe(present(keeper.library.get()).matched.size)
      expect(filter.total).toBe(countChildRows(ctx, LIBRARY, {}))
      expect(filter.total).toBeGreaterThan(filter.matched)
      // Plans keeps its own, which names the rows under it.
      expect(present(present(snapshot.nodes[PLANS]).filter).ownRows).toBeUndefined()
      expect(snapshotProblems(snapshot)).toEqual([])
    } finally {
      db.close()
    }
  })
})

// --- when it's written -------------------------------------------------------------

const SEARCH = 'fd000000-0000-4000-a000-000000000010'
const WITH_SEARCH = SOURCE.replace(
  h(3, 'Ana', PERSON, ':nickname: Aninhas\n'),
  h(3, 'Ana', PERSON, ':nickname: Aninhas\n') +
    h(3, 'Tasks', SEARCH, `:KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["task"]}}\n`),
)

// The clock is faked but for setImmediate: a run takes its searches a real
// turn of the event loop each, and the test lets them pass (`turns`).
const FAKED = { toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] } satisfies Parameters<typeof vi.useFakeTimers>[0]

/** Real turns of the event loop: enough for a run's searches to finish. */
async function turns(n = 20): Promise<void> {
  for (let k = 0; k < n; k++) await new Promise<void>(resolve => setImmediate(resolve))
}

/** `ms` on the faked clock, then the turns a run that started takes. */
async function after(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await turns()
}

// A formula row on the phone (FX2, 2.10): its title is its text as typed, links
// by their labels; its result rides in `formula`, none while pending.
describe('a formula row on the phone', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('carries its text as typed and the result the keeper holds, and none while it is pending', async () => {
    writeFolderText(root, SOURCE)
    const db = openIndex(join(root, 'index'), root)
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    try {
      updateBlock(ctx, STEP, '800', null)
      setBlockKind(ctx, DETAIL, 'formula')
      updateBlock(ctx, DETAIL, formulaStoredText(`Yearly =[[id:${STEP}][Rent]]*12`, FILE_FORMULA_OPTIONS), null)
      const snapshot = present(buildSnapshot(ctx, loadSerializeData(db)))
      expect(formulaNodesOf(snapshot)).toEqual([DETAIL])
      expect(present(snapshot.nodes[DETAIL]).title).toBe('Yearly =[[Rent]]*12')
      expect(present(snapshot.nodes[DETAIL]).runs).toBeUndefined()
      expect(present(snapshot.nodes[DETAIL]).formula).toBeUndefined()
      const keeper = new FormulaKeeper()
      const withKeeper: Ctx = { ...ctx, formulas: keeper }
      keeper.open(withKeeper)
      expect(keeper.snapshotOf([DETAIL]).size).toBe(0)
      await keeper.settled()
      const written = withFormulas(snapshot, keeper.snapshotOf(formulaNodesOf(snapshot)))
      // As the Mac shows it at rest, its thousands set apart by a narrow space, with the node it links (backlog #1838).
      expect(present(written.nodes[DETAIL]).formula).toEqual({ name: 'Yearly', value: '9\u202f600', links: [STEP] })
      expect(snapshotProblems(written)).toEqual([])
    } finally {
      db.close()
    }
  })
})

describe('the snapshot’s cadence', () => {
  let root: string
  let db: Database
  let writer: OrgWriter
  let ctx: Ctx
  let pending = false
  let open = true

  const file = () => join(root, '.aleph', 'snapshot.json')
  const written = (): GraphSnapshot | null => (existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as GraphSnapshot) : null)
  const snapshots = () =>
    new SnapshotWriter({ folder: root, ctx: () => (open ? ctx : null), builds: () => snapshotsHere(root, () => (open ? db : null)), pending: () => pending, web: () => ({}) })
  /** An edit, saved as the session saves it. */
  const edit = (text: string) => {
    updateBlock(ctx, STEP, text, null)
    saveFolder(db, root, join(root, 'index'), writer.render())
  }

  beforeEach(() => {
    vi.useFakeTimers(FAKED)
    vi.setSystemTime(new Date(2026, 9, 20, 9, 0, 0))
    root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-cadence-'))
    writeFolderText(root, WITH_SEARCH)
    db = openIndex(join(root, 'index'), root)
    writer = new OrgWriter(db)
    writer.install()
    ctx = { db, requestOrgSync: () => {} }
    pending = false
    open = true
  })
  afterEach(() => {
    writer.uninstall()
    db.close()
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })

  describe('past the limit of blocks (EA15b part 13, E86)', () => {
    const marker = () => join(root, '.aleph', 'snapshot-stopped.json')
    const stoppedAt = () => (existsSync(marker()) ? (JSON.parse(readFileSync(marker(), 'utf8')) as { version: number; writtenAt: number; blocks: number; limit: number }) : null)
    const blocks = () => db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number
    afterEach(() => {
      delete process.env['ALEPH_SNAPSHOT_MAX_BLOCKS']
    })

    it('writes the marker in place of the snapshot, which stays as it was, and writes it once', async () => {
      const under = snapshots()
      edit('A first step')
      under.saved()
      await after(10_000)
      const before = present(written())
      expect(stoppedAt()).toBeNull()
      under.close()
      // The workspace past the limit: one block under its count.
      process.env['ALEPH_SNAPSHOT_MAX_BLOCKS'] = String(blocks() - 1)
      const s = snapshots()
      edit('A step past the limit')
      s.saved()
      await after(10_000)
      expect(written()).toEqual(before)
      const first = present(stoppedAt())
      expect(first).toEqual({ version: 1, writtenAt: first.writtenAt, blocks: blocks(), limit: blocks() - 1 })
      // The fixture the phone's tests decode (ContractTests.swift).
      phoneFixture('snapshot-stopped.json', readFileSync(marker(), 'utf8'))
      // Another save: nothing rewritten.
      await after(60_000)
      edit('Another step past the limit')
      s.saved()
      await after(10_000)
      expect(written()).toEqual(before)
      expect(stoppedAt()).toEqual(first)
      s.close()
    })

    it('writes the snapshot again back under the limit, and the marker goes', async () => {
      process.env['ALEPH_SNAPSHOT_MAX_BLOCKS'] = '1'
      const past = snapshots()
      edit('A step past the limit')
      past.saved()
      await after(10_000)
      expect(written()).toBeNull()
      expect(stoppedAt()?.limit).toBe(1)
      past.close()
      delete process.env['ALEPH_SNAPSHOT_MAX_BLOCKS']
      const s = snapshots()
      edit('A step back under it')
      s.saved()
      await after(10_000)
      expect(present(present(written()).nodes[STEP]).title).toBe('A step back under it')
      expect(stoppedAt()).toBeNull()
      s.close()
    })

    it('builds nothing at a switch or a quit, and writes the marker', () => {
      process.env['ALEPH_SNAPSHOT_MAX_BLOCKS'] = '1'
      const s = snapshots()
      edit('A step past the limit')
      s.saved()
      s.flush()
      expect(written()).toBeNull()
      expect(stoppedAt()?.limit).toBe(1)
      s.close()
    })
  })

  // A formula reading the clock changes at midnight with nothing saved (FX2, 2.10).
  it('writes a formula’s value changed at midnight within its quiet, with nothing saved', async () => {
    setBlockKind(ctx, STEP, 'formula')
    edit(formulaStoredText('=TODAY()', FILE_FORMULA_OPTIONS))
    const keeper = new FormulaKeeper()
    keeper.open({ ...ctx, formulas: keeper }, new Date(2026, 9, 20, 23, 59))
    await keeper.settled()
    const s = new SnapshotWriter({ folder: root, ctx: () => ctx, builds: () => snapshotsHere(root, () => db), pending: () => false, web: () => ({}), formulas: ids => keeper.snapshotOf(ids) })
    s.saved()
    await after(10_000)
    const before = present(present(present(written()).nodes[STEP]).formula)
    expect(keeper.midnight(ctx, new Date(2026, 9, 21, 0, 0, 1))).toEqual([STEP])
    s.formulasChanged()
    await after(10_000)
    expect(present(present(written()).nodes[STEP]).formula).toEqual(keeper.snapshotOf([STEP]).get(STEP))
    expect(present(present(written()).nodes[STEP]).formula).not.toEqual(before)
    s.close()
  })

  it('is written 10 s after the last save', async () => {
    const s = snapshots()
    edit('A first step')
    s.saved()
    await after(9_999)
    expect(written()).toBeNull()
    await after(1)
    const snapshot = present(written())
    expect(present(snapshot.nodes[STEP]).title).toBe('A first step')
    expect(snapshot.orgSha256).toBe(present(readOrgFileState(db)).sha256)
    expect(snapshot.resultsSha256).toBe(snapshot.orgSha256)
    expect(present(snapshot.nodes[SEARCH]).results).toEqual([WRITE])
    s.close()
  })

  it('waits at most 60 s after the first save it hasn’t taken', async () => {
    const s = snapshots()
    for (let k = 0; k < 12; k++) {
      edit(`Step, edit ${k}`)
      s.saved()
      await after(5_000)
      expect(k < 11 ? written() : null).toBeNull()
    }
    // The twelfth save was at 55 s: the snapshot came at 60 s, with it.
    const snapshot = present(written())
    expect(present(snapshot.nodes[STEP]).title).toBe('Step, edit 11')
    expect(snapshot.writtenAt).toBe(new Date(2026, 9, 20, 9, 1, 0).getTime())
    s.close()
  })

  it('waits for a save on its way, then follows it', async () => {
    const s = snapshots()
    edit('Saved')
    s.saved()
    pending = true
    await after(60_000)
    expect(written()).toBeNull()
    pending = false
    edit('Saved again')
    s.saved()
    // Past its wait, it follows the save at once.
    await after(0)
    expect(present(present(written()).nodes[STEP]).title).toBe('Saved again')
    s.close()
  })

  it('at a switch, writes what is due with the last run’s results, and says whose they are', async () => {
    const s = snapshots()
    edit('Before the run')
    s.saved()
    await after(10_000)
    const first = present(written())
    expect(present(first.nodes[SEARCH]).results).toEqual([WRITE])
    // The task taken off its tag: a run now would list nothing.
    ctx.db.prepare('DELETE FROM block_tags WHERE block_id = ?').run(WRITE)
    edit('After the run')
    s.saved()
    await after(3_000)
    s.flush()
    const quit = present(written())
    expect(present(quit.nodes[STEP]).title).toBe('After the run')
    expect(present(quit.nodes[WRITE]).tags).toBeUndefined()
    expect(quit.orgSha256).toBe(present(readOrgFileState(db)).sha256)
    // The results are the run's, and say so: the next open runs them again.
    expect(present(quit.nodes[SEARCH]).results).toEqual([WRITE])
    expect(quit.resultsSha256).toBe(first.orgSha256)
    // Nothing due: a second flush writes nothing.
    vi.setSystemTime(Date.now() + 1_000)
    s.flush()
    expect(present(written()).writtenAt).toBe(quit.writtenAt)
    s.close()
  })

  it('at a switch with no run yet, writes the outline with the results it opened with', async () => {
    const before = snapshots()
    edit('Before')
    before.saved()
    await after(10_000)
    const opened = present(written())
    before.close()
    // The next session: opened, an edit, a switch within its quiet.
    const s = snapshots()
    await s.opened()
    edit('After')
    s.saved()
    s.flush()
    const quit = present(written())
    expect(present(quit.nodes[STEP]).title).toBe('After')
    expect(present(quit.nodes[SEARCH]).results).toEqual([WRITE])
    expect(quit.resultsSha256).toBe(opened.orgSha256)
    s.close()
  })

  it('at quit, runs the searches again for what is due, and writes their results', async () => {
    const s = snapshots()
    edit('Before the run')
    s.saved()
    await after(10_000)
    const first = present(written())
    // The task taken off its tag: the quit's run lists nothing. The
    // session's change set names the search node (EA8).
    ctx.db.prepare('DELETE FROM block_tags WHERE block_id = ?').run(WRITE)
    s.searchesChanged([SEARCH])
    edit('After the run')
    s.saved()
    await after(3_000)
    const quitting = s.finish(2_000)
    await turns()
    await quitting
    const quit = present(written())
    expect(present(quit.nodes[STEP]).title).toBe('After the run')
    expect(present(quit.nodes[SEARCH]).results).toBeUndefined()
    expect(quit.resultsSha256).toBe(quit.orgSha256)
    expect(quit.orgSha256).not.toBe(first.orgSha256)
    // Nothing due: a second quit writes nothing.
    vi.setSystemTime(Date.now() + 1_000)
    await s.finish(2_000)
    expect(present(written()).writtenAt).toBe(quit.writtenAt)
    s.close()
  })

  it('runs again only the search nodes a change set named, the others keeping their last results (EA8)', async () => {
    const s = snapshots()
    edit('Before the run')
    s.saved()
    await after(10_000)
    expect(present(present(written()).nodes[SEARCH]).results).toEqual([WRITE])
    // The task taken off its tag, and the node not named: the next run keeps
    // what the last one found.
    ctx.db.prepare('DELETE FROM block_tags WHERE block_id = ?').run(WRITE)
    edit('Unnamed')
    s.saved()
    await after(10_000)
    expect(present(present(written()).nodes[SEARCH]).results).toEqual([WRITE])
    // Named, it runs again.
    s.searchesChanged([SEARCH])
    edit('Named')
    s.saved()
    await after(10_000)
    expect(present(present(written()).nodes[SEARCH]).results).toBeUndefined()
    s.close()
  })

  it('at quit, past its wait, writes the last run’s results', async () => {
    const s = snapshots()
    edit('Before the run')
    s.saved()
    await after(10_000)
    const first = present(written())
    ctx.db.prepare('DELETE FROM block_tags WHERE block_id = ?').run(WRITE)
    s.searchesChanged([SEARCH])
    edit('After the run')
    s.saved()
    // The wait runs out before the searches' first turn.
    const quitting = s.finish(2_000)
    vi.advanceTimersByTime(2_000)
    await quitting
    const quit = present(written())
    expect(present(quit.nodes[STEP]).title).toBe('After the run')
    expect(present(quit.nodes[SEARCH]).results).toEqual([WRITE])
    expect(quit.resultsSha256).toBe(first.orgSha256)
    s.close()
  })

  it('writes nothing once closed, a run still out included', async () => {
    const s = snapshots()
    edit('Saved')
    s.saved()
    s.close()
    await after(60_000)
    expect(written()).toBeNull()

    const t = snapshots()
    t.saved()
    // The timer fires; the run is built, and waits on its first search.
    vi.advanceTimersByTime(10_000)
    t.close()
    await turns()
    expect(written()).toBeNull()
    t.flush()
    expect(written()).toBeNull()
  })

  it('writes nothing for a session that writes nothing more', async () => {
    const s = snapshots()
    edit('Saved')
    s.saved()
    open = false
    await after(60_000)
    s.flush()
    expect(written()).toBeNull()
    s.close()
  })

  it('at open, writes again a snapshot of another file, or of results run on another', async () => {
    const s = snapshots()
    await s.opened()
    // None yet: one follows, as after a save.
    await after(10_000)
    const first = present(written())
    expect(first.orgSha256).toBe(present(readOrgFileState(db)).sha256)
    s.close()

    // As the index's record: nothing is written.
    const t = snapshots()
    await t.opened()
    await after(60_000)
    expect(present(written()).writtenAt).toBe(first.writtenAt)
    t.close()

    // Results run on another file, as a quit leaves them.
    writeFileSync(file(), JSON.stringify({ ...first, resultsSha256: 'another' }))
    const u = snapshots()
    await u.opened()
    await after(10_000)
    expect(present(written()).resultsSha256).toBe(first.orgSha256)
    u.close()

    // Another file: an edit made while Aleph was closed.
    edit('Edited while closed')
    const v = snapshots()
    await v.opened()
    await after(10_000)
    expect(present(present(written()).nodes[STEP]).title).toBe('Edited while closed')
    v.close()
  })

  it('logs a snapshot it can’t write, and the next save tries again', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = snapshots()
    // `.aleph` taken by a file: nothing can go in it.
    writeFileSync(join(root, '.aleph'), '')
    edit('Saved')
    s.saved()
    await after(10_000)
    expect(errors).toHaveBeenCalledWith('[snapshot] the snapshot could not be written:', expect.anything())
    rmSync(join(root, '.aleph'))
    edit('Saved again')
    s.saved()
    await after(10_000)
    expect(present(present(written()).nodes[STEP]).title).toBe('Saved again')
    s.close()
    errors.mockRestore()
  })
})

describe('a session’s snapshot', () => {
  let root: string
  let session: WorkspaceSession | null = null

  beforeEach(() => {
    vi.useFakeTimers(FAKED)
    vi.setSystemTime(new Date(2026, 9, 20, 9, 0, 0))
    root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-session-'))
    mkdirSync(join(root, 'workspace'), { recursive: true })
  })
  afterEach(() => {
    session?.close()
    session = null
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })

  it('is written at open, after a save’s quiet, and at quit, and never after', async () => {
    const folder = join(root, 'workspace')
    writeFolderText(folder, WITH_SEARCH)
    const org = join(folder, 'home.org')
    const file = join(folder, '.aleph', 'snapshot.json')
    const written = () => JSON.parse(readFileSync(file, 'utf8')) as GraphSnapshot
    const s = createWorkspaceSession(join(root, 'app'), 'build-1')
    s.open({ path: org, dir: folder, status: 'ready' })
    session = s
    // The open reads the folder's snapshot, of which there is none yet.
    await turns()
    await after(10_000)
    expect(written().orgSha256).toBe(present(readOrgFileState(present(s.getCtx()).db)).sha256)
    expect(present(written().nodes[SEARCH]).results).toEqual([WRITE])

    updateBlock(present(s.getCtx()), STEP, 'Typed in Aleph', null)
    // The save, a second after the edit; the snapshot, 10 s after the save.
    await after(1_000 + 9_000)
    expect(present(written().nodes[STEP]).title).toBe('A step')
    await after(1_000)
    expect(present(written().nodes[STEP]).title).toBe('Typed in Aleph')

    // Typed a second before quitting: the quit's save and its snapshot.
    updateBlock(present(s.getCtx()), STEP, 'Typed before quitting', null)
    await after(1_000)
    s.close()
    session = null
    const quit = written()
    expect(present(quit.nodes[STEP]).title).toBe('Typed before quitting')
    expect(quit.orgSha256).toBe(folderHashOf(folder))
    await after(120_000)
    expect(written().writtenAt).toBe(quit.writtenAt)
  })

  it('at quit, waits for its searches on the quit’s save, then closes', async () => {
    const folder = join(root, 'workspace')
    writeFolderText(folder, WITH_SEARCH)
    const org = join(folder, 'home.org')
    const file = join(folder, '.aleph', 'snapshot.json')
    const written = () => JSON.parse(readFileSync(file, 'utf8')) as GraphSnapshot
    const s = createWorkspaceSession(join(root, 'app'), 'build-1')
    s.open({ path: org, dir: folder, status: 'ready' })
    session = s
    await turns()
    await after(10_000)
    expect(present(written().nodes[SEARCH]).results).toEqual([WRITE])

    // The task taken off its tag a second before quitting.
    removeTag(present(s.getCtx()), WRITE, 'task')
    await after(1_000)
    const quitting = s.quit(2_000)
    await turns()
    await quitting
    session = null
    const quit = written()
    expect(present(quit.nodes[WRITE]).tags).toBeUndefined()
    expect(present(quit.nodes[SEARCH]).results).toBeUndefined()
    expect(quit.resultsSha256).toBe(quit.orgSha256)
    expect(quit.orgSha256).toBe(folderHashOf(folder))
    expect(s.getCtx()).toBeNull()
  })
})

describe('the snapshot’s thread (EA12b)', () => {
  it('builds and writes what the main process does, and builds nothing over a write the files lack', async () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-thread-'))
    const db = openIndex(join(root, 'index'), (writeFolderText(join(root, 'w'), WITH_SEARCH), join(root, 'w')))
    // The thread's TypeScript runs through tsx, by a shim that registers it.
    process.env['ALEPH_TSX_WORKER_ENTRY'] = resolve(import.meta.dirname, '../snapshot-worker.ts')
    const thread = startSnapshotThread({
      workerPath: resolve(import.meta.dirname, '../../../test-support/tsx-worker.mjs'),
      indexPath: join(root, 'index', DB_FILENAME),
      folder: join(root, 'w'),
      db: () => db,
    })
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    const file = join(root, 'w', '.aleph', 'snapshot.json')
    const read = () => ({ ...(JSON.parse(readFileSync(file, 'utf8')) as GraphSnapshot), writtenAt: 0 })
    try {
      const built = present(await thread.build())
      const here = snapshotsHere(join(root, 'w'), () => db)
      expect(await here.build()).toEqual(built)
      expect(built.searchNodes).toEqual([SEARCH])
      const results = present(await searchResults(ctx, built.searchNodes))
      // The sites' icons ride along (docs/plans/web-link-pill.md); the cards' pages too (`snapshot-web.test.ts`).
      const web = { siteIcons: { 'example.com': 'data:image/png;base64,AAAA' } }
      await here.write(results, built.orgSha256, web)
      const fromHere = read()
      await thread.write(results, built.orgSha256, web)
      expect(read()).toEqual(fromHere)
      expect(present(fromHere.nodes[SEARCH]).results).toEqual([WRITE])
      expect(fromHere.siteIcons).toEqual(web.siteIcons)
      expect(snapshotProblems(fromHere)).toEqual([])
      // A write the files lack waits for its save's snapshot.
      markIndexDirty(db)
      expect(await thread.build()).toBeNull()
    } finally {
      thread.stop()
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
