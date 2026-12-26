// EA5's test (docs/plans/ea5-statements-that-read-what-they-need.md): the
// statements each gesture's services run read what they need. Every
// statement run while a gesture's services run is recorded, its plan asked
// of SQLite as the audit asks it (`audit.ts`), and none may read `blocks`,
// `placements`, `block_properties` or `block_property_values` whole: a scan
// of the table, or of an index over all of it. A partial index holds only
// its rows, so a scan of one reads what it needs.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database, Statement } from 'better-sqlite3'
import { ChangeSets } from './change-sets.js'
import { openDatabase } from './db/index.js'
import { partialIndexes, planOf, WALK_BY_CHANGE, wholeScans as wholeOf } from './db/whole-scans.js'
import { loadWorkspace } from './org-sync/load.js'
import { loadBroadcast } from './org-sync/load-files.js'
import { OrgWriter } from './org-sync/org-writer.js'
import { reloadByHeading } from './org-sync/reload-plan.js'
import { renderWorkspace } from './org-sync/sync.js'
import { renderTrash } from './org-sync/trash-render.js'
import { listFileNodes } from './services/asset-links.js'
import { planning } from './services/candidates.js'
import { getReferenceCount } from './services/block-reads.js'
import { getOrCreateDate } from './services/calendar-dates.js'
import { addTag, removeTag, renameTag } from './services/tag-edits.js'
import { updateBlock } from './services/block-edits.js'
import { readTaggedWindow } from './services/tagged-window.js'
import { searchBlocks } from './services/block-search.js'
import { listClippingIds } from './services/clippings.js'
import type { Ctx } from './services/context.js'
import { DaysKeeper } from './services/days-kept.js'
import { deleteRendering } from './services/delete-rendering.js'
import { readEntriesWindows } from './services/entries-window.js'
import { ListFilters } from './services/list-filter.js'
import { ListKeeper } from './services/list-kept.js'
import { readChildrenWindow, readListWindows } from './services/list-window.js'
import {
  createPlacement,
  movePlacement,
} from './services/placement-edits.js'
import { getBlockReferences, getInverseRelations } from './services/references.js'
import { getChildren } from './services/child-rows.js'
import { isClonePlacement } from './services/complete-rows.js'
import { compileQuery, executeSearchQuery, retestBlocks, setBlockKind } from './services/search.js'
import { madeUnder } from './services/outline-edit.js'
import { setTagChildTag } from './services/tag-children.js'
import { restoreBlock } from './services/trash.js'
import { readTrashWindows } from './services/trash-view.js'
import { setBlockView } from './services/views.js'
import { weekReview, weekReviewGroup } from './services/week-review.js'
import { FILE_FORMULA_OPTIONS, FORMULA_KIND, LIBRARY_RESTING_VIEW, formulaStoredText, hostTimeZone, present, type BlockView, type FilterNode } from '@aleph/shared'
import { FormulaKeeper } from './services/formula-kept.js'
import { formulaCandidates, formulaFits, formulaPreview } from './services/formula-candidates.js'
import { PlacesCopy, placesHere } from './graph-places.js'
import { openWorkspaceIndex, writeWorkspaceFiles } from './open-workspace.js'
import { markIndexDirty, readOrgFileRecords } from './org-file-state.js'
import { writeFolderText } from './org-sync/test-support.js'
import { setAssetWidth } from './services/asset-widths.js'
import { addTagProperty } from './services/tag-schema.js'
import { addPropertyValue } from './services/block-properties.js'
import { setTagExtends } from './services/tag-extends.js'
import { expandOwedFields, fieldRowId, settleOwedChunk } from './services/tag-fields.js'
import { settleGraph, takeGraphDelta } from './services/graph-kept.js'
import { saveGraphPlaces } from './services/graph-place-saves.js'
import { WorkspaceCopies } from './workspace-files.js'

const STAMP = '[2026-10-23 Fri 09:00]'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `e5000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const HOME = '00000000-0000-0000-0000-000000000008'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const STATUS = id(900001)
const PARTNER = id(900002)
const TAG_TASK = id(900011)
const SEARCH = id(900021)
const PDF = id(900031)
const ROWS = 400

/**
 * A workspace a little like a used one: rows under Home that link to each
 * other, rows that are one link whole (stand-ins), tagged rows with a field's
 * values, a node held as a value, a file link and a search node. With
 * `clippings`, a PDF's row and a clipping of it every ten rows, on Home.
 */
function source(count = ROWS, clippings = false): string {
  let rows = ''
  for (let n = 1; n <= count; n++) {
    const tags = n % 4 === 0 ? '  :task:' : ''
    // Row 1 is the partner of 14 rows, Row 2 of 26: the field's 40 holders.
    const partner = n % 30 === 3 ? 1 : 2
    const values =
      n % 4 === 0 ? `:status: ${n % 8 === 0 ? 'open' : 'done'}\n` : n % 10 === 3 ? `:partner: [[id:${id(partner)}][Row ${partner}]]\n` : ''
    const text =
      n % 7 === 0 ? `[[id:${id(n - 1)}][Row ${n - 1}]]` : n % 5 === 0 ? `Row ${n} with [[id:${id(1)}][Row 1]] and [[file:assets/r${n}.pdf][r${n}.pdf]]` : `Row ${n}`
    rows += `*** ${text}${tags}\n${drawer(id(n), values)}`
    if (n % 9 === 0) rows += `**** A row under ${n}\n${drawer(id(10_000 + n))}`
    if (clippings && n % 10 === 0) {
      const clip = ':KIND: quote\n:NOTER_PAGE: 3\n:NOTER_DOCUMENT: assets/paper.pdf\n'
      rows += `*** \n${drawer(id(20_000 + n), clip)}#+begin_quote\nPassage ${n}\n#+end_quote\n`
    }
  }
  if (clippings) rows += `*** [[file:assets/paper.pdf][paper.pdf]]\n${drawer(PDF, ':NOTER_DOCUMENT: assets/paper.pdf\n')}`
  return (
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
    `** Home\n${drawer(HOME)}${rows}` +
    `*** Tasks to do\n${drawer(SEARCH, ':KIND: search\n')}` +
    `** Tags\n${drawer('00000000-0000-0000-0000-000000000004')}` +
    `*** task\n${drawer(TAG_TASK)}` +
    `**** Fields\n${drawer(id(900012), ':KIND: fields\n')}***** [[ref:${STATUS}][status]]\n` +
    `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
    `*** status\n${drawer(STATUS, ':TYPE: free\n:MULTI: false\n')}` +
    `*** partner\n${drawer(PARTNER, ':TYPE: node\n:MULTI: false\n')}`
  )
}

/** Every statement run, once each, with the arguments of its first run, and how many runs. */
const ran = new Map<string, { db: Database; args: unknown[] }>()
let runs = 0
let recording = false

let recorded = false

function record(): void {
  if (recorded) return
  recorded = true
  const probeDir = mkdtempSync(join(tmpdir(), 'aleph-scans-probe-'))
  const probe = openDatabase(probeDir)
  const proto = Object.getPrototypeOf(probe.prepare('SELECT 1')) as Record<string, (...args: unknown[]) => unknown>
  probe.close()
  rmSync(probeDir, { recursive: true, force: true })
  for (const method of ['run', 'get', 'all', 'iterate']) {
    const original = present(proto[method])
    proto[method] = function (this: Statement, ...args: unknown[]) {
      if (recording) runs++
      if (recording && !ran.has(this.source)) ran.set(this.source, { db: this.database, args })
      return original.apply(this, args)
    }
  }
}

/** The tables a statement's plan reads whole: by name, its aliases resolved (`db/whole-scans.ts`). */
function wholeScans(sql: string, db: Database, args: unknown[], partial: Set<string>): string[] {
  return wholeOf(sql, planOf(db, sql, args), partial)
}

/**
 * The walks of `parentId`'s list a statement's plan makes: every row under
 * it, by the index on (parent, position) with no bound on the position.
 * What a window reads of a long list once its order is kept (EA10) seeks to
 * its rows by their ids.
 */
function listWalks(sql: string, db: Database, args: unknown[], parentId: string): string[] {
  if (!args.includes(parentId)) return []
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>
  return plan.map((row) => row.detail).filter((detail) => detail.endsWith('INDEX idx_placements_parent_position (parent_id=?)'))
}

/**
 * The lists a statement's plan builds from the tables: a list subquery, a
 * co-routine or a materialized view whose reads go past the JSON bound to
 * it. Each is built again at every run of the statement: the Calendar's
 * years, months and days, or the tag lineage's walk, at each kept query's
 * re-test of a write's rows (P5, docs/plans/p5-every-search-node-kept.md, §1).
 * A text clause's list of the rows its words match stands: the full-text
 * index asked one row at a time expands each word's prefix again for every
 * row, and a whole run of a common word took 6.7 s at 100k blocks. So does a
 * walk up from one block, its places sought by its id at each step, as long
 * as the block is deep: Ancestor of's chain, its rows' parents and, for a
 * node with no row of its own, the holders of the fields that hold it, each
 * value sought by the node and its field by its key (backlog #97).
 */
function builtLists(sql: string, db: Database, args: unknown[]): string[] {
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ id: number; parent: number; detail: string }>
  const children = new Map<number, typeof plan>()
  for (const row of plan) children.set(row.parent, [...(children.get(row.parent) ?? []), row])
  const below = (id: number): typeof plan => (children.get(id) ?? []).flatMap((row) => [row, ...below(row.id)])
  const walksUp = (detail: string) =>
    detail.includes('INDEX uq_placements_block_parent (block_id=?') ||
    detail.includes('INDEX idx_block_property_values_ref_block_id (ref_block_id=?)') ||
    detail.includes('INDEX sqlite_autoindex_block_properties_1 (id=?)')
  // A recursive walk reads the rows it found so far, under its own name, and
  // the walk's start, a table of its own in the same WITH, reads none.
  const walks = new Set([...sql.matchAll(/(?:WITH RECURSIVE|,)\s*(\w+)\s*\(\w+(?:\s*,\s*\w+)*\)\s*AS\s*\(/gi)].map((m) => present(m[1])))
  const fromTables = (detail: string) => {
    const read = /^(?:SCAN|SEARCH) (\w+)/.exec(detail)
    if (read === null || detail === 'SCAN CONSTANT ROW' || walks.has(present(read[1]))) return false
    return !detail.includes('json_each') && !detail.includes('search_words VIRTUAL TABLE') && !walksUp(detail)
  }
  // A list inside a correlated subquery is one row's: the walk up from it.
  const parentOf = new Map(plan.map((row) => [row.id, row.parent]))
  const detailOf = new Map(plan.map((row) => [row.id, row.detail]))
  const perRow = (id: number): boolean => {
    for (let at = parentOf.get(id); at !== undefined && at !== 0; at = parentOf.get(at)) {
      if (detailOf.get(at)?.startsWith('CORRELATED') === true) return true
    }
    return false
  }
  return plan
    .filter((row) => /^(LIST SUBQUERY|CO-ROUTINE|MATERIALIZE)/.test(row.detail) && !perRow(row.id))
    .filter((row) => below(row.id).some((r) => fromTables(r.detail)))
    .map((row) => `${row.detail}: ${below(row.id).map((r) => r.detail).join('; ')}`)
}

describe("the statements a gesture's services run", () => {
  let dir: string
  let ctx: Ctx
  let partial: Set<string>

  beforeAll(() => {
    record()
    dir = mkdtempSync(join(tmpdir(), 'aleph-scans-'))
    const db = openDatabase(dir)
    loadWorkspace(db, source())
    ctx = { db, requestOrgSync: () => {} }
    partial = partialIndexes(db)
  })
  afterAll(() => {
    ctx.db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const placementOf = (blockId: string, parentId = HOME) =>
    ctx.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, parentId) as string

  const search = (filter: FilterNode) => () => executeSearchQuery(ctx, SEARCH, { filter })
  // A query whose field most rows hold, as a large workspace's are: the cap
  // between the node's 14 holders and the field's 40 (EA8, §1).
  const searchCapped = (filter: FilterNode) => async () => {
    const cap = vi.spyOn(planning, 'lookupCap').mockReturnValue(20)
    try {
      return await executeSearchQuery(ctx, SEARCH, { filter })
    } finally {
      cap.mockRestore()
    }
  }

  // A gesture marked `walks` may read blocks in the order they changed, and
  // nothing else whole: the walk stops when its page fills, and reads fewer
  // rows than a lookup of a clause most rows match. In more than one place
  // reads the places kept as they change (EA8).
  const gestures: Array<[string, () => unknown, { walks?: true }?]> = [
    ['a page', () => getChildren(ctx, HOME)],
    ['the Library', () => getChildren(ctx, LIBRARY)],
    // A list read by window (EA10): a jump, a step past a row, the rows
    // before one, a reveal, the Library and its orphans.
    ['a window of a page', () => readChildrenWindow(ctx, { parentId: HOME, at: { index: 200 }, count: 50 })],
    ['a window past a row', () => readChildrenWindow(ctx, { parentId: HOME, at: { after: placementOf(id(100)), index: 99 }, count: 50 })],
    ['a window before a row', () => readChildrenWindow(ctx, { parentId: HOME, at: { before: placementOf(id(100)), index: 99 }, count: 50 })],
    ['a window around a row', () => readChildrenWindow(ctx, { parentId: HOME, at: { around: id(300), index: 0, block: true }, count: 50 })],
    ["the Library's window", () => readChildrenWindow(ctx, { parentId: LIBRARY, at: { index: 0 }, count: 50 })],
    ["the Library's orphans", () => readChildrenWindow(ctx, { parentId: LIBRARY, at: { index: 0 }, count: 50, orphansOnly: true })],
    ["a tag's page", () => readTaggedWindow(ctx, 'task', 0, 200)],
    // The weekly review: the week the rows were made in, and a tag's "more".
    ["a week's review", () => weekReview(ctx, '2026-10-19')],
    ["a week's review, a tag's rows", () => weekReviewGroup(ctx, '2026-10-19', 'made', 'task')],
    ["a row's count", () => getReferenceCount(ctx, id(1))],
    ["a tag's count", () => getReferenceCount(ctx, TAG_TASK)],
    ['references', () => getBlockReferences(ctx, id(1), 50, 0, 50, 0, 50, 0, HOME)],
    // Lists of entries by window (EA10): a section's page, a field's, the Trash's.
    [
      'References by window',
      () =>
        readEntriesWindows(ctx, [
          { list: { kind: 'mentions', blockId: id(1) }, start: 10, count: 20 },
          { list: { kind: 'field', blockId: id(1), name: 'partner' }, start: 5, count: 5 },
          { list: { kind: 'tagged', tag: 'task' }, start: 20, count: 20 },
        ]),
    ],
    ['the Trash by window', () => readTrashWindows(ctx, [[0, 20], [20, 20]])],
    ['inverse relations', () => getInverseRelations(ctx, id(1))],
    ['a clone', () => isClonePlacement(ctx, placementOf(id(6)))],
    ['tag a row', () => addTag(ctx, id(2), 'task')],
    ['untag it', () => removeTag(ctx, id(2), 'task')],
    ['move a row', () => movePlacement(ctx, placementOf(id(3)), HOME, 'zz')],
    ['clone a row', () => createPlacement(ctx, id(11), id(12), 'a0')],
    // Row 17: nothing links to it, so its delete trashes it.
    ['delete a row', () => deleteRendering(ctx, placementOf(id(17)))],
    ['restore it', () => restoreBlock(ctx, id(17))],
    ['the @ menu', () => searchBlocks(ctx, 'Row 1')],
    ['file nodes', () => listFileNodes(ctx)],
    ['clippings', () => listClippingIds(ctx)],
    ['search: a tag', search({ kind: 'tag', op: 'has-any', tags: ['task'] })],
    ['search: a field', search({ kind: 'property', key: 'status', op: 'eq', values: [{ type: 'free', raw: 'open' }] })],
    [
      'search: a field is a node, the field held by more rows than the cap',
      searchCapped({ kind: 'property', key: 'partner', op: 'eq', values: [{ type: 'free', raw: 'Row 1', refBlockId: id(1) }] }),
    ],
    ['search: links to', search({ kind: 'relation', relation: 'links-to', target: id(1) })],
    ['search: linked from', search({ kind: 'relation', relation: 'linked-from', target: id(5) })],
    ['search: references', search({ kind: 'relation', relation: 'references', target: id(1) })],
    ['search: child of', search({ kind: 'relation', relation: 'child-of', target: id(9) })],
    ['search: child of a page most rows are under', search({ kind: 'relation', relation: 'child-of', target: HOME }), { walks: true }],
    ['search: text', search({ kind: 'text', text: 'row' })],
    ['search: a task', search({ kind: 'task', state: 'todo' })],
    ['search: in more than one place', search({ kind: 'shape', shape: 'multi-placed' })],
    ['search: a kind', search({ kind: 'block-kind', is: 'search' })],
    // A time clause's window, read by its index (P5): the rows were made on
    // the 23rd, so few fall after the 24th.
    ['search: done this week', search({ kind: 'time', field: 'done', op: 'within', days: 7 })],
    ['search: made after a day', search({ kind: 'time', field: 'created', op: 'after', date: '2026-10-24' })],
  ]

  for (const [name, gesture, how] of gestures) {
    it(`${name} reads no table whole${how?.walks === true ? ' but blocks in the order they changed' : ''}`, async () => {
      ran.clear()
      recording = true
      try {
        await gesture()
      } finally {
        recording = false
      }
      // A gesture that ran nothing would pass for nothing.
      expect(ran.size).toBeGreaterThan(0)
      const scans = [...ran].flatMap(([sql, { db, args }]) =>
        wholeScans(sql, db, args, partial)
          .filter((scan) => how?.walks !== true || !WALK_BY_CHANGE.test(scan))
          .map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
      )
      expect(scans).toEqual([])
    })
  }

  // A rename's catch-up (EA15b part 2d): a step reads the node's holders by
  // the values' index on the node they name, a chunk at a time, and each
  // holder's file by its id.
  // A tag's template copies, read by the tag (EA15b part 14, E82): its
  // carriers in the document, its rename, its replace, and the document's
  // rename of it.
  it('what reads a tag’s template copies reads no table whole', () => {
    const statements: Array<[string, unknown[]]> = [
      ['SELECT block_id FROM block_tags WHERE tag = ? UNION SELECT id FROM blocks WHERE template_tag = ?', ['task', 'task']],
      ['UPDATE blocks SET template_tag = ? WHERE template_tag = ?', ['chore', 'task']],
      ["SELECT id, content, template_source_id AS source FROM blocks WHERE template_tag = ? AND id NOT IN (SELECT block_id FROM trash)", ['task']],
    ]
    expect(statements.flatMap(([sql, args]) => wholeScans(sql, ctx.db, args, partial).map((scan) => `${scan}\n    ${sql}`))).toEqual([])
  })

  for (const [name, gesture] of [
    ['a tag renamed', () => { renameTag(ctx, 'task', 'chore') }],
    ['a tag renamed back', () => { renameTag(ctx, 'chore', 'task') }],
  ] as const) {
    it(`${name} reads no table whole`, () => {
      ran.clear()
      recording = true
      try {
        gesture()
      } finally {
        recording = false
      }
      expect(ran.size).toBeGreaterThan(0)
      const scans = [...ran].flatMap(([sql, { db, args }]) => wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`))
      expect(scans).toEqual([])
    })
  }

  it("a step of a rename's catch-up reads no table whole", () => {
    // Row 1, which the partner values name.
    updateBlock(ctx, id(1), 'Row 1, renamed', null)
    const writer = new OrgWriter(ctx.db)
    writer.install()
    ran.clear()
    recording = true
    let step: ReturnType<OrgWriter['stepLabels']> = null
    try {
      for (let n = 0; n < 10 && step !== 'rendered'; n++) step = writer.stepLabels()
    } finally {
      recording = false
      writer.uninstall()
      updateBlock(ctx, id(1), 'Row 1', null)
    }
    expect(step).toBe('rendered')
    expect(ran.size).toBeGreaterThan(0)
    const scans = [...ran].flatMap(([sql, { db, args }]) => wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`))
    expect(scans).toEqual([])
  })

  // A row tagged files its page in the Library, beside the pages made at its
  // time: found by the time index, never by walking the Library's every page
  // (EA13d: 27 ms a page at 100,000 blocks, in every tag given and every
  // other device's day taken).
  it('a tagged row filed in the Library walks not the Library', () => {
    // A page made after row 23 stands last in the Library, so row 23 files before it.
    ctx.db.prepare('UPDATE blocks SET created_at = created_at + 60000 WHERE id = ?').run(id(22))
    addTag(ctx, id(22), 'task')
    ran.clear()
    recording = true
    try {
      addTag(ctx, id(23), 'task')
    } finally {
      recording = false
      removeTag(ctx, id(23), 'task')
      removeTag(ctx, id(22), 'task')
      ctx.db.prepare('UPDATE blocks SET created_at = created_at - 60000 WHERE id = ?').run(id(22))
    }
    // The pages made at a time, each side of the page's place.
    const byTime = [...ran].filter(([sql]) => sql.includes('created_at = @time'))
    expect(byTime.length).toBeGreaterThan(0)
    // Their arguments are named: the plan is read whole.
    const walks = byTime.flatMap(([sql, { db, args }]) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>)
        .map((row) => row.detail)
        .filter((detail) => detail.endsWith('INDEX idx_placements_parent_position (parent_id=?)'))
        .map((walk) => `${walk}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
    )
    expect(walks).toEqual([])
  })

  // What a row made under a block takes, read ahead as the caret settles in
  // it (P4, child tags): a row made there, given its tags and read alone,
  // then rolled back. It reads no table whole, and none of the block's rows
  // but the last, however long its list: the page's 400 rows here.
  it('what a row made under a page takes reads no table whole, nor the page’s rows', () => {
    const parent = id(400)
    // The 400 rows moved under row 400, a #task, whose tag gives its rows #task.
    const moved = ctx.db.prepare("UPDATE placements SET parent_id = ? WHERE parent_id = ? AND block_id != ?").run(parent, HOME, parent).changes
    setTagChildTag(ctx, TAG_TASK, TAG_TASK)
    ran.clear()
    recording = true
    let under
    try {
      under = madeUnder(ctx, parent)
    } finally {
      recording = false
      setTagChildTag(ctx, TAG_TASK, null)
      ctx.db.prepare('UPDATE placements SET parent_id = ? WHERE parent_id = ?').run(HOME, parent)
    }
    expect(moved).toBeGreaterThan(300)
    expect(under).toMatchObject({ tags: ['task'] })
    // The child tags' read names the page beside the Tags anchor, whose list it walks.
    const oneRow = (sql: string) => sql.includes('JOIN placements tp ON tp.parent_id = ?')
    const scans = [...ran].flatMap(([sql, { db, args }]) =>
      [...wholeScans(sql, db, args, partial), ...(oneRow(sql) ? [] : listWalks(sql, db, args, parent))].map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
    )
    expect(scans).toEqual([])
  })

  // A kept query's re-test runs at every write the query could see, once a
  // query: it reads the rows it tests, and builds nothing from the tables.
  const retests: Array<[string, FilterNode]> = [
    ['a tag', { kind: 'tag', op: 'has-any', tags: ['task'] }],
    ['two tags, all', { kind: 'tag', op: 'has-all', tags: ['task', 'task'] }],
    ['open tasks', { kind: 'task', state: 'todo' }],
    ['a field', { kind: 'property', key: 'status', op: 'eq', values: [{ type: 'free', raw: 'open' }] }],
    ['words', { kind: 'text', text: 'row' }],
    ['child of', { kind: 'relation', relation: 'child-of', target: HOME }],
    ['under a row', { kind: 'relation', relation: 'descendant-of', target: HOME }],
    ['above a row', { kind: 'relation', relation: 'ancestor-of', target: id(10_009) }],
    ['linked from a row', { kind: 'relation', relation: 'linked-from', target: id(5) }],
    ['part of a row', { kind: 'relation', relation: 'part-of', target: id(1) }],
    ['a direct part of a row', { kind: 'relation', relation: 'part-of', target: id(1), depth: 1 }],
  ]
  for (const [name, filter] of retests) {
    it(`a re-test of ${name} builds no list from the tables`, async () => {
      const compiled = await compileQuery(ctx, filter)
      ran.clear()
      recording = true
      try {
        retestBlocks(ctx, present(compiled), [id(1), id(4), id(8)])
      } finally {
        recording = false
      }
      expect(ran.size).toBeGreaterThan(0)
      const lists = [...ran].flatMap(([sql, { db, args }]) =>
        builtLists(sql, db, args).map((list) => `${list}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
      )
      expect(lists).toEqual([])
    })
  }

  // A day made, as the days kept follow it (E110): the drain's year-naming
  // statement and the keeper's read of the one year, which neither reads a
  // table whole nor builds a list from the tables.
  it('a day made, its change set drained and the days kept read no table whole', async () => {
    const changes = new ChangeSets(ctx.db)
    changes.install()
    const days = new DaysKeeper()
    const shorten = (sql: string) => sql.replace(/\s+/g, ' ').slice(0, 220)
    // The lists a statement builds count for the days' own statements: the drain's other statements run once a drain, whatever a write names.
    const daysOwn = (sql: string) => sql.includes('json_each(@lists)') || sql.includes('WHERE m.parent_id = ?') || sql.includes('SELECT block_id AS id, position FROM placements')
    const { scans, lists } = await (async () => {
      try {
        await days.list(ctx.db)
        ran.clear()
        recording = true
        try {
          getOrCreateDate(ctx, 2026, 10, 24)
          const body = changes.drain()
          expect(body?.globals).toContain('days')
          days.take(ctx.db, body ?? {}, body?.daysIn)
          await days.list(ctx.db)
        } finally {
          recording = false
        }
        // The plans are asked while the drain's table is still there.
        return {
          scans: [...ran].flatMap(([sql, { db, args }]) => wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${shorten(sql)}`)),
          lists: [...ran].filter(([sql]) => daysOwn(sql)).flatMap(([sql, { db, args }]) => builtLists(sql, db, args).map((list) => `${list}\n    ${shorten(sql)}`)),
        }
      } finally {
        changes.uninstall()
      }
    })()
    expect(ran.size).toBeGreaterThan(0)
    expect([...ran.keys()].filter((sql) => sql.includes('WHERE m.parent_id = ?'))).toHaveLength(1)
    expect(scans).toEqual([])
    expect(lists).toEqual([])
  })

  // The formulas' keeper (FX2, `services/formula-kept.ts`) opens on the
  // formula rows alone, and what they read: a list's rows, a node by its id,
  // the row above. A write to a row a formula reads reads that row again.
  // Neither reads a large table whole.
  it("the formulas' keeper, opening and taking a write to a row a formula reads, reads no table whole", async () => {
    const changes = new ChangeSets(ctx.db)
    changes.install()
    const shorten = (sql: string) => sql.replace(/\s+/g, ' ').slice(0, 220)
    const made = [id(5), id(6), id(7)]
    const typed = ['Total =SUM(CHILDREN)', `=[[id:${id(1)}][a]]*2`, '=SUM(ABOVE)']
    try {
      made.forEach((row, at) => {
        setBlockKind(ctx, row, FORMULA_KIND)
        updateBlock(ctx, row, formulaStoredText(present(typed[at]), FILE_FORMULA_OPTIONS), null)
      })
      changes.drain()
      const keeper = new FormulaKeeper()
      const kept: Ctx = { ...ctx, formulas: keeper }
      ran.clear()
      recording = true
      try {
        keeper.open(kept)
        await keeper.settled()
        updateBlock(ctx, id(1), '42', null)
        keeper.take(kept, { ...(changes.drain() ?? { blocks: [], places: [], lists: [] }), results: [] })
      } finally {
        recording = false
      }
      expect(keeper.fact(present(made[1]))).toEqual({ value: { kind: 'number', value: 84 } })
      expect(ran.size).toBeGreaterThan(0)
      const scans = [...ran].flatMap(([sql, { db, args }]) => wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${shorten(sql)}`))
      expect(scans).toEqual([])
    } finally {
      changes.uninstall()
    }
  })

  // The formula picker's channels (FX3, `services/formula-candidates.ts`): its nodes in each place, with a word and
  // with none, pointing's fits, a sum's preview. Its search may walk blocks in the order they changed, as the @ menu's.
  it("the formula picker's nodes, fits and previews read no table whole but blocks in the order they changed", async () => {
    setBlockKind(ctx, id(11), FORMULA_KIND)
    updateBlock(ctx, id(11), formulaStoredText('=1+', FILE_FORMULA_OPTIONS), null)
    const keeper = new FormulaKeeper()
    const kept: Ctx = { ...ctx, formulas: keeper }
    keeper.open(kept)
    await keeper.settled()
    ran.clear()
    recording = true
    try {
      for (const takes of ['number', 'test', 'any'] as const) {
        for (const shape of ['value', 'either', 'list'] as const) for (const word of ['Row', 'Row 9', '']) formulaCandidates(kept, id(11), word, { shape, takes })
      }
      formulaFits(kept, id(11), { shape: 'value', takes: 'number' }, [id(1), id(7), id(9), id(10), SEARCH])
      for (const body of [`SUM([[id:${id(9)}][Row 9]])`, 'SUM(ABOVE)', 'SUM(CHILDREN)']) await formulaPreview(kept, id(11), body)
    } finally {
      recording = false
    }
    expect(ran.size).toBeGreaterThan(0)
    const scans = [...ran].flatMap(([sql, { db, args }]) =>
      wholeScans(sql, db, args, partial)
        .filter((scan) => !WALK_BY_CHANGE.test(scan))
        .map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
    )
    expect(scans).toEqual([])
  })

  // A kept order runs at every write a long sorted list could see (EA10):
  // it reads the rows the write changed, and their neighbours as a binary
  // search asks for them; so do the kept orphans. A window then cut from it
  // reads its own rows: neither walks the list.
  const views: Array<[string, BlockView]> = [
    ['by text', { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false }],
    ['by a field, grouped by one', { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: PARTNER, hideDone: true, showFields: [STATUS], showPath: false }],
  ]
  for (const [name, view] of views) {
    it(`a kept order ${name}, moving the rows a write changed, reads no table whole`, async () => {
      setBlockView(ctx, HOME, view)
      const lists = new ListKeeper({ from: 0 })
      const kept: Ctx = { ...ctx, lists }
      await readListWindows(kept, [{ parentId: HOME, at: { index: 0 }, count: 50 }])
      lists.orphans(kept)
      ran.clear()
      recording = true
      try {
        lists.take(kept, { blocks: [id(1), id(4)], tags: [id(8)], fields: [id(4), id(12)], places: [id(3)], lists: [HOME], refs: [id(1)], globals: [] })
        await readListWindows(kept, [{ parentId: HOME, at: { index: 200 }, count: 50 }])
      } finally {
        recording = false
        setBlockView(ctx, HOME, null)
      }
      expect(ran.size).toBeGreaterThan(0)
      const scans = [...ran].flatMap(([sql, { db, args }]) =>
        [...wholeScans(sql, db, args, partial), ...listWalks(sql, db, args, HOME)].map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
      )
      expect(scans).toEqual([])
    })
  }

  // The Library's filter (docs/plans/library-filter.md) re-tests the ids a
  // write names, and its window is cut from the Library's kept order: neither
  // reads a table whole, or walks the Library's list.
  it("the Library's filter, taking a write and cutting a window, reads no table whole", async () => {
    const library = () => ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE parent_id = ?').pluck().get(LIBRARY) as number
    expect(library()).toBeGreaterThan(50)
    setBlockView(ctx, LIBRARY, { ...LIBRARY_RESTING_VIEW, where: { filter: { kind: 'tag', op: 'has-any', tags: ['task'] } } })
    const lists = new ListKeeper({ from: 0 })
    const filters = new ListFilters()
    const kept: Ctx = { ...ctx, lists, filters }
    const read = { parentId: LIBRARY, within: LIBRARY }
    await readListWindows(kept, [{ ...read, at: { index: 0 }, count: 50 }])
    expect(present(filters.library.get()).matched.size).toBeGreaterThan(50)
    ran.clear()
    recording = true
    try {
      filters.take(kept, { blocks: [id(4)], tags: [id(4)], fields: [], places: [], tagNames: ['task'], lists: [HOME], refs: [], queries: [], results: [], related: [], globals: [] })
      await readListWindows(kept, [{ ...read, at: { index: 40 }, count: 50 }])
    } finally {
      recording = false
      setBlockView(ctx, LIBRARY, LIBRARY_RESTING_VIEW)
    }
    expect(ran.size).toBeGreaterThan(0)
    // The clone rule's count (`clone-rule.ts`) takes the Library's id to
    // leave its places out, and its search of a row's own rows is by that
    // row: no walk of the Library's list.
    const leavesOut = (sql: string) => sql.includes('parent_id IS NOT ?')
    const scans = [...ran].flatMap(([sql, { db, args }]) =>
      [...wholeScans(sql, db, args, partial), ...(leavesOut(sql) ? [] : listWalks(sql, db, args, LIBRARY))].map(
        (scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`,
      ),
    )
    expect(scans).toEqual([])
  })

  // A list's length is kept (EA15b part 5b, `services/list-rows.ts`): a window
  // of a list in your order counts no whole list. The rows before its anchor
  // are counted a stretch at a time from the list's nearer end, whatever
  // index its caller held, and a jump to its end walks in from the end.
  it('a window at a long list’s start, at its end, and around a row at its end counts no whole list', () => {
    const n = readChildrenWindow(ctx, { parentId: HOME, at: { index: 0 }, count: 0 }).length
    expect(n).toBeGreaterThan(200)
    const end = readChildrenWindow(ctx, { parentId: HOME, at: { index: n - 20 }, count: 20 })
    const anchor = present(end.rows[0])
    ran.clear()
    recording = true
    try {
      readChildrenWindow(ctx, { parentId: HOME, at: { index: 0 }, count: 50 })
      readChildrenWindow(ctx, { parentId: HOME, at: { index: n - 20 }, count: 20 })
      readChildrenWindow(ctx, { parentId: HOME, at: { from: anchor.placement.id, index: end.start }, count: 20 })
      readChildrenWindow(ctx, { parentId: HOME, at: { after: anchor.placement.id, index: end.start }, count: 20 })
      // A reveal holds no index for its row.
      readChildrenWindow(ctx, { parentId: HOME, at: { around: anchor.block.id, index: 0, block: true }, count: 20 })
    } finally {
      recording = false
    }
    const texts = [...ran.keys()].map((sql) => sql.replace(/\s+/g, ' '))
    // Every count left is stopped at a stretch of rows.
    expect(texts.filter((sql) => sql.startsWith('SELECT COUNT(*) FROM placements p'))).toEqual([])
    expect(texts.filter((sql) => sql.startsWith('SELECT COUNT(*) FROM (SELECT 1 FROM placements p')).length).toBeGreaterThan(0)
    expect(texts.some((sql) => sql.includes('ORDER BY p.position DESC, p.rowid DESC LIMIT 20 OFFSET 0'))).toBe(true)
  })

  // A reload by heading (EA11, docs/plans/ea11-a-reload-that-takes-what-changed.md):
  // an edit made outside Aleph, taken by heading, reads no table whole, and
  // runs as many statements in a workspace ten times the size.
  /** Row `n`'s lines in a rendered text: its heading, and its subtree's end. */
  const at = (lines: string[], n: number) => {
    const head = lines.indexOf(`:ID: ${id(n)}`) - 2
    const level = present(/^\*+/.exec(present(lines[head])))[0].length
    let end = head + 1
    while (end < lines.length && !(/^\*+ /.test(present(lines[end])) && present(/^\*+/.exec(present(lines[end])))[0].length <= level)) end++
    return { head, end }
  }
  const edit = (change: (lines: string[]) => void) => (text: string) => {
    const lines = text.split('\n')
    change(lines)
    return lines.join('\n')
  }
  const reloads: Array<[string, (text: string) => string]> = [
    ['a word typed into a row', edit((l) => { const row = at(l, 251).head; l[row] = String(l[row]) + ' edited' })],
    ['a row added', edit((l) => { l.splice(at(l, 251).end, 0, '*** A row typed in Emacs') })],
    ['a tag on a row', edit((l) => { const row = at(l, 252).head; l[row] = String(l[row]) + '  :task:' })],
    ['a row moved', edit((l) => {
      const { head, end } = at(l, 251)
      const cut = l.splice(head, end - head)
      l.splice(at(l, 253).end, 0, ...cut)
    })],
  ]
  /** Reload `change` by heading in `db`, recorded: the statements run. */
  const reload = (db: Database, change: (text: string) => string): number => {
    const { text, written } = renderWorkspace(db)
    const before = { text, trash: renderTrash(db, written).text }
    const after = { text: change(text), trash: before.trash }
    expect(after.text).not.toBe(text)
    ran.clear()
    runs = 0
    recording = true
    try {
      expect(reloadByHeading(db, before, after, { syncTagTemplate: loadBroadcast })).toMatchObject({ ok: true })
    } finally {
      recording = false
    }
    return runs
  }
  for (const [name, change] of reloads) {
    it(`a reload by heading of ${name} reads no table whole`, () => {
      reload(ctx.db, change)
      expect(ran.size).toBeGreaterThan(0)
      const scans = [...ran].flatMap(([sql, { db, args }]) =>
        wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 220)}`),
      )
      expect(scans).toEqual([])
    })
  }
  it('a reload by heading runs as many statements at ten times the size', () => {
    const counts = [ROWS, ROWS * 10].map((size) => {
      const at = mkdtempSync(join(tmpdir(), 'aleph-scans-size-'))
      try {
        const db = openDatabase(at)
        try {
          loadWorkspace(db, source(size))
          return reloads.map(([, change]) => reload(db, change))
        } finally {
          db.close()
        }
      } finally {
        rmSync(at, { recursive: true, force: true })
      }
    })
    expect(counts[1]).toEqual(counts[0])
  })

  // A delete asks whether anything outside the row keeps it: a live row
  // linking to it, a live clipping of its PDF placed elsewhere. One live
  // one answers, so the delete asks no more of them (4fc10300's cap): row
  // 1 is linked from every fifth row, the PDF clipped every tenth. Row 1
  // keeps a place under row 3: a delete that leaves a node in the Library
  // alone counts its every mention for the note it shows.
  it('a delete of a row many rows link to, or a PDF clipped many times, runs as many statements at ten times the size', () => {
    const counts = [ROWS, ROWS * 10].map((size) => {
      const at = mkdtempSync(join(tmpdir(), 'aleph-scans-size-'))
      try {
        const db = openDatabase(at)
        try {
          loadWorkspace(db, source(size, true))
          const sized: Ctx = { db, requestOrgSync: () => {} }
          createPlacement(sized, id(1), id(3), 'a0')
          return [id(1), PDF].map((blockId) => {
            const placement = db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, HOME) as string
            runs = 0
            recording = true
            try {
              deleteRendering(sized, placement)
            } finally {
              recording = false
            }
            return runs
          })
        } finally {
          db.close()
        }
      } finally {
        rmSync(at, { recursive: true, force: true })
      }
    })
    expect(counts[1]).toEqual(counts[0])
  })

  // Row 1 without the second place: the delete leaves it in the Library
  // alone, and the note it shows counts its live mentions, every fifth row.
  // Their liveness is asked in one read, so the count costs as many
  // statements at ten times the mentions.
  it('a delete that leaves a row many rows link to in the Library alone runs as many statements at ten times the size', () => {
    const counts = [ROWS, ROWS * 10].map((size) => {
      const at = mkdtempSync(join(tmpdir(), 'aleph-scans-size-'))
      try {
        const db = openDatabase(at)
        try {
          loadWorkspace(db, source(size))
          const sized: Ctx = { db, requestOrgSync: () => {} }
          const placement = db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(id(1), HOME) as string
          runs = 0
          recording = true
          let mentions: number | undefined
          try {
            const deleted = deleteRendering(sized, placement)
            if (deleted.kind === 'detached') mentions = deleted.staysNamed?.mentions
          } finally {
            recording = false
          }
          // Every fifth row, but those every seventh, which link to the row before.
          expect(mentions).toBe(size / 5 - Math.floor(size / 35))
          return runs
        } finally {
          db.close()
        }
      } finally {
        rmSync(at, { recursive: true, force: true })
      }
    })
    expect(counts[1]).toEqual(counts[0])
  })
})

// The open on a kept index (EA15b part 6, E32, docs/plans/ea15-the-budgets.md):
// what it settles of the fields' rows is what the last session's writes
// logged (`fields_owed`, migration v46), so a launch after a session that
// wrote none of them settles nothing: no row written, no large table read
// whole. A tag given or taken, a value, a binding and a tag's Extends settle
// their blocks' rows; an index made before the log settles every row, once.
// Until the log, each open read `block_properties` whole three times, and
// recorded the folder's copies again.
describe('an open on the kept index', () => {
  let root: string
  let folder: string
  const opts = {
    load: (db: Database, content: string, trash: string) => { loadWorkspace(db, content, { trash }) },
    loadVersion: 'scans',
    zone: hostTimeZone(),
  }
  const indexDir = () => join(root, 'index')

  /** A session: the index opened, `act` run on it, the files and the folder's copies written as a save and a close write them. */
  const session = (act: (ctx: Ctx) => void): void => {
    const opened = openWorkspaceIndex(indexDir(), folder, opts)
    if (!opened.ok) throw opened.error
    const db = opened.db
    const copies = new WorkspaceCopies(db, folder, undefined, (heard) => new PlacesCopy(db, folder, placesHere(() => db), heard))
    copies.install()
    act({ db, requestOrgSync: () => { markIndexDirty(db) } })
    writeWorkspaceFiles(db, folder, indexDir(), 'scans', Date.now(), readOrgFileRecords(db), false)
    copies.close()
    db.close()
  }

  /** An open, recorded: its path, the rows it wrote, the large tables it read whole, and what `read` reads of the index it leaves. */
  const open = <T,>(read: (db: Database) => T): { path: string; written: number; whole: string[]; owed: number; read: T } => {
    ran.clear()
    recording = true
    let opened: ReturnType<typeof openWorkspaceIndex>
    try {
      opened = openWorkspaceIndex(indexDir(), folder, opts)
    } finally {
      recording = false
    }
    if (!opened.ok) throw opened.error
    const db = opened.db
    try {
      const partial = partialIndexes(db)
      return {
        path: opened.path,
        // Every row the connection wrote since it opened, its triggers' among them.
        written: db.prepare('SELECT total_changes()').pluck().get() as number,
        whole: [...ran].flatMap(([sql, { args }]) => wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 160)}`)),
        owed: db.prepare('SELECT COUNT(*) FROM fields_owed').pluck().get() as number,
        read: read(db),
      }
    } finally {
      db.close()
    }
  }

  const sourceOf = (db: Database, blockId: string, propertyId: string) =>
    db.prepare('SELECT source FROM block_properties WHERE block_id = ? AND property_id = ?').pluck().get(blockId, propertyId) as string | undefined

  beforeAll(() => {
    record()
    root = mkdtempSync(join(tmpdir(), 'aleph-scans-open-'))
    folder = join(root, 'w')
    writeFolderText(folder, source())
    // A first session: the index built, and the folder's copies made, the
    // Graph's places and an image's width among them.
    session((ctx) => {
      settleGraph(ctx.db)
      takeGraphDelta(ctx.db)
      const nodes = ctx.db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]
      saveGraphPlaces(ctx, { seq: 0, slots: nodes, x: nodes.map((n) => n * 10), y: nodes.map((n) => -n), whole: true }, 0)
      setAssetWidth(ctx, id(1), 'assets/a.png', 320)
    })
    // And a launch after it, which records what that session left.
    open(() => null)
  })
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('with nothing written since the last one writes no row and reads no large table whole', () => {
    const opened = open(() => null)
    expect(opened.path).toBe('kept')
    expect(opened.whole).toEqual([])
    expect(opened.written).toBe(0)
  })

  it('after a tag comes off a block settles that block’s fields, reading no large table whole', () => {
    // Row 4 carries #task and holds its status.
    expect(open((db) => sourceOf(db, id(4), STATUS)).read).toBe('tag')
    session((ctx) => removeTag(ctx, id(4), 'task'))
    const opened = open((db) => [sourceOf(db, id(4), STATUS), sourceOf(db, id(8), STATUS)])
    expect(opened.path).toBe('kept')
    // As a load reads its line with no tag binding it; row 8 keeps its tag.
    expect(opened.read).toEqual(['adhoc', 'tag'])
    expect(opened.whole).toEqual([])
    expect(opened.owed).toBe(0)
    const again = open(() => null)
    expect(again.whole).toEqual([])
    expect(again.written).toBe(0)
  })

  it('after a field is bound to a tag settles the fields of the blocks carrying it, reading no large table whole', () => {
    // Row 3 holds a partner, typed by hand; it takes #task, which binds no partner yet.
    session((ctx) => addTag(ctx, id(3), 'task'))
    const tagged = open((db) => sourceOf(db, id(3), PARTNER))
    expect(tagged.read).toBe('adhoc')
    expect(tagged.whole).toEqual([])
    session((ctx) => addTagProperty(ctx, 'task', PARTNER))
    const bound = open((db) => [sourceOf(db, id(3), PARTNER), sourceOf(db, id(13), PARTNER)])
    expect(bound.path).toBe('kept')
    // Row 13 holds a partner and carries no #task.
    expect(bound.read).toEqual(['tag', 'adhoc'])
    expect(bound.whole).toEqual([])
    expect(bound.owed).toBe(0)
    const again = open(() => null)
    expect(again.whole).toEqual([])
    expect(again.written).toBe(0)
  })

  it('after a tag’s Extends changes settles the fields of the blocks carrying it, reading no large table whole', () => {
    const chore = (db: Database) =>
      db.prepare("SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id WHERE p.parent_id = '00000000-0000-0000-0000-000000000004' AND b.content = 'chore'").pluck().get() as string
    // Row 9 takes #chore, which extends #task, and holds a status through it.
    session((ctx) => {
      addTag(ctx, id(9), 'chore')
      setTagExtends(ctx, chore(ctx.db), ['task'])
      addPropertyValue(ctx, { id: fieldRowId(id(9), STATUS), blockId: id(9), propertyId: STATUS }, 'open', null)
    })
    expect(open((db) => sourceOf(db, id(9), STATUS)).read).toBe('tag')
    session((ctx) => setTagExtends(ctx, chore(ctx.db), []))
    const cut = open((db) => [sourceOf(db, id(9), STATUS), sourceOf(db, id(8), STATUS)])
    expect(cut.path).toBe('kept')
    // Row 8 carries #task itself.
    expect(cut.read).toEqual(['adhoc', 'tag'])
    expect(cut.whole).toEqual([])
    expect(cut.owed).toBe(0)
    const again = open(() => null)
    expect(again.whole).toEqual([])
    expect(again.written).toBe(0)
  })

  it('on an index made before the log settles every row once, and none at the open after', () => {
    // As migration v46 leaves an index: every row to settle, one of them left as no load builds it.
    session((ctx) => {
      ctx.db.prepare("UPDATE block_properties SET source = 'adhoc' WHERE block_id = ? AND property_id = ?").run(id(8), STATUS)
      ctx.db.prepare('DELETE FROM fields_owed').run()
      ctx.db.prepare("INSERT INTO fields_owed (kind, id) VALUES ('all', '')").run()
    })
    const first = open((db) => sourceOf(db, id(8), STATUS))
    expect(first.path).toBe('kept')
    expect(first.read).toBe('tag')
    // The one open that reads the fields whole.
    expect(first.whole.length).toBeGreaterThan(0)
    expect(first.owed).toBe(0)
    const again = open(() => null)
    expect(again.whole).toEqual([])
    expect(again.written).toBe(0)
  })

  it('a turn of the owed fields reads no large table whole', () => {
    // Rows 20 and 24 carry #task and hold its status; the session's log names them, settled a turn at a time (E104).
    session((ctx) => {
      removeTag(ctx, id(20), 'task')
      removeTag(ctx, id(24), 'task')
      const { db } = ctx
      ran.clear()
      recording = true
      let turns = 0
      try {
        expandOwedFields(db)
        while (settleOwedChunk(db, 1)) turns++
      } finally {
        recording = false
      }
      const partial = partialIndexes(db)
      const whole = [...ran].flatMap(([sql, { args }]) => wholeScans(sql, db, args, partial).map((scan) => `${scan}\n    ${sql.replace(/\s+/g, ' ').slice(0, 160)}`))
      expect(turns).toBe(1)
      expect(whole).toEqual([])
      expect(db.prepare('SELECT COUNT(*) FROM fields_owed').pluck().get()).toBe(0)
      expect([sourceOf(db, id(20), STATUS), sourceOf(db, id(24), STATUS)]).toEqual(['adhoc', 'adhoc'])
    })
  })
})
