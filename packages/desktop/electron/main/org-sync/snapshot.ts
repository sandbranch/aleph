// The phone's snapshot of the graph (M2, docs/plans/m2-snapshot-and-captures.md):
// `.aleph/snapshot.json` in the workspace folder, written whole once the
// saves settle, and read by the phone, which never reads the org file.
//
// It is built whole each time from a read of the index (`loadSerializeData`):
// the rows, tags, child order, clones, notes, tasks and colours, on a thread
// of its own since EA12b (`snapshot-builds.ts`; 0.7 s of the main process at
// 100,000 blocks before). What a row shows reaches past the blocks a save
// touched (a clone, an orphan), so a snapshot patched as the files are would
// need a tracker of its own; it retires when the phone becomes a peer (M6).
// Beside the rows it reads what the windows read: the clone
// rule, the Library's orphans, the Calendar's days, a list's view order and
// the filled values. It holds what the file holds, as a load would read it
// back: what the last save left out (an empty day, the rows under a trashed
// block) stays out, and so do the Trash, graph positions, widths, activity,
// and a list's view, but for its order and what `snapshot-view.ts` carries. Times go to the minute,
// as the file keeps them.
//
// Every search node's results follow the build, off the save path: each
// query takes a turn of the event loop of its own, and a clause by meaning
// asks the vectors the Mac already holds. So does each filtered list's
// filter (docs/plans/view-filter.md), the rows it shows under each node,
// from the session's keeper (`services/list-filter.ts`), and each Cards
// list's cards after them (`snapshot-cards.ts`).
//
// When (your answer, 2026-10-20): 10 s after the last save, at most 60 s
// after the first save it hasn't taken, after a reload from the file, at
// open when the snapshot names another file than the index's record, and at
// quit. A quit can't wait for a search: it writes the outline with the last
// run's results and says so (`resultsSha256`), and the next open runs them.

import type { Database } from 'better-sqlite3'
import { readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { auditScope } from '../audit.js'
import { join } from 'node:path'
import { CODE_KIND,
  DAYS_BLOCK_ID,
  FORMULA_KIND,
  formulaOptionsOfNumbers,
  formulaShownText,
  type FormulaOptions,
  type SnapshotFormula,
  FAVORITES_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  ROOT_BLOCK_ID,
  SNAPSHOT_FILE,
  SNAPSHOT_MAX_BLOCKS,
  SNAPSHOT_STOPPED_FILE,
  TAGS_BLOCK_ID,
  blockTitleText,
  isTagColorValue,
  inlineFormulaText,
  linkPieces,
  type BlockKind,
  type BlockWithPlacement,
  type GraphSnapshot,
  type LinkPiece,
  type PrimitiveType,
  type SnapshotFilter,
  type SnapshotList,
  type SnapshotNode, type SnapshotRun, type SnapshotStopped,
  type TagColorValue, type BlockView, formatPropertyName, present, typedPieces, now as clockNow } from '@aleph/shared'
import { placementKey, type SerializeData } from '@aleph/org'
import { loadSerializeData } from './serialize-data.js'
import { snapshotDate, snapshotField } from './snapshot-dates.js'
import { withFieldTables } from './snapshot-fields.js'
import { withRelations } from './snapshot-relations.js'
import { withTemplates } from './snapshot-template.js'
import { formulaNodesOf, withFormulas, withLists } from './snapshot-formulas.js'
import { snapshotView } from './snapshot-view.js'
import type { SnapshotBuilds, SnapshotBuilt, SnapshotWorked } from './snapshot-builds.js'
import { readOrgFileState, unwrittenBlocks } from '../org-file-state.js'
import { writeCopyText } from '../workspace-files.js'
import { SETTINGS_DIR, numbersFromIndex } from '../workspace-settings.js'
import { listCalendarDays } from '../services/calendar-blocks.js'
import { soleLinkTarget } from '../services/canonical.js'
import type { Ctx } from '../services/context.js'
import { listFilterShown } from '../services/list-filter.js'
import { VALUE_IS_FILLED_SQL } from '../services/filled-values.js'
import { takesLook } from '../services/node-looks.js'
import { libraryOrphans } from '../services/library-filing.js'
import { batchPlaceCounts, cloneRule } from '../services/clone-rule.js'
import { batchLinkOnlyTargets } from '../services/complete-rows.js'
import { executeSearchQuery } from '../services/search.js'
import { getSearchQuery } from '../services/search-queries.js'
import { formulaLinks } from '../services/formula-snapshot-reads.js'
import { getBlockView, placeInView } from '../services/views.js'
import { ComputedReads, computedFieldsOf, withComputed, type ComputedValues } from './snapshot-computed.js'
import { inlineNodesOf, inlineValues, inlineValuesNow, withInline, type InlineRead, type InlineValues } from './snapshot-inline.js'
import { snapshotCode } from './snapshot-code.js'
import { withSearchLines } from './snapshot-search.js'
import { cardListsOf, cardsNow, cardsOf, withCards, type CardsWorked } from './snapshot-cards.js'
import { withWeb, type SnapshotWeb } from './snapshot-web.js'

/** How long after the last save the snapshot waits for quiet. */
const SNAPSHOT_QUIET_MS = 10_000
/** How long after the first save it hasn't taken it waits at most. */
const SNAPSHOT_MAX_WAIT_MS = 60_000

/** How long a quit waits for the snapshot's searches (the author's answer of 2026-10-21). */
export const SNAPSHOT_QUIT_WAIT_MS = 2_000

const KINDS: Record<BlockKind, true> = {
  search: true,
  code: true,
  quote: true,
  trail: true,
  formula: true,
  options: true,
  fields: true,
  template: true,
}

const TYPES: Record<PrimitiveType, true> = {
  free: true,
  number: true,
  date: true,
  boolean: true,
}

/** A kind the index holds that the app knows; one typed in Emacs that it doesn't is none. */
const kindOf = (kind: string | undefined): BlockKind | undefined =>
  kind !== undefined && Object.hasOwn(KINDS, kind) ? (kind as BlockKind) : undefined

/** A definition's type; one the app doesn't know reads as text, as its cells do. */
const typeOf = (type: string): PrimitiveType => (Object.hasOwn(TYPES, type) ? (type as PrimitiveType) : 'free')

/** A time as the file keeps it: to the minute. */
const toMinute = (ms: number): number => Math.floor(ms / 60_000) * 60_000

// --- a row's text -------------------------------------------------------------------

/** A row's text as the snapshot carries it. */
interface RowText {
  title: string
  runs?: SnapshotRun[]
}

function runOf(p: LinkPiece): SnapshotRun {
  const em = p.em.length > 0 ? { em: p.em } : {}
  switch (p.kind) {
    case 'text':
      return { t: 'text', s: p.text, ...em }
    case 'code':
      return { t: 'code', s: p.text, ...em }
    case 'link':
      return { t: 'link', s: p.label, id: p.id, ...em }
    case 'web':
      return { t: 'web', s: p.label, href: p.href, ...em }
    case 'file':
      return { t: 'file', s: p.label, path: p.path, ...em }
    // A formula in a sentence as its plain text, its value filled at the write (FX5 2.17, `snapshot-inline.ts`).
    case 'formula': {
      // With the nodes it links to, which list its row under Mentioned in (backlog #1838).
      const links = formulaLinks(p.body)
      return { t: 'text', s: inlineFormulaText(p.body), formula: links.length > 0 ? { links } : {}, ...em }
    }
  }
}

/** `content` read as the windows read it (`linkPieces`): runs only when it holds markup. */
function readRowText(content: string, kind: BlockKind | undefined, options: FormulaOptions): RowText {
  // A formula by its text as you type and read it (FX2, 2.10), so the phone's search finds it by
  // what you typed; its value and name ride in its `formula`, which the phone draws.
  if (kind === FORMULA_KIND) return { title: formulaTitle(formulaShownText(content, options)) }
  const title = blockTitleText({ content, kind: kind ?? null })
  // A code block's code is drawn whole, as code (C3).
  if (kind === CODE_KIND) return content === '' ? { title } : { title, runs: [{ t: 'code', s: content }] }
  const pieces = linkPieces(content)
  if (pieces.every(p => p.kind === 'text' && p.em.length === 0)) return { title }
  return { title, runs: pieces.map(runOf) }
}

/**
 * A formula's text as the phone shows it with no value: as typed, its links by
 * their labels, `Yearly =[[Monthly]]*12`. Its braces are its own (FX5 2.7), and
 * Org's emphasis is no part of it: `=2 *3* 4` keeps its stars (backlog #1569).
 */
export function formulaTitle(shown: string): string {
  return typedPieces(shown)
    .map(p => (p.kind === 'link' ? `[[${p.label}]]` : p.kind === 'text' ? p.text : p.label))
    .join('')
}

// --- the build ----------------------------------------------------------------------

interface FieldOf {
  field: string
  values: Array<{ value: string; ref: string | null }>
}

/**
 * Every block's fields that hold a value, filled as the windows count it
 * (`VALUE_IS_FILLED_SQL`), in the drawer's order. A field whose definition
 * the file leaves out (one in the trash) shows nothing, as on the Mac; a key
 * no definition names goes by the key.
 */
function filledFields(ctx: Ctx, defs: ReadonlySet<string>): Map<string, FieldOf[]> {
  const rows = ctx.db
    .prepare(
      'SELECT bp.id AS row, bp.block_id AS holder, bp.property_id AS property, bp.key AS key, ' +
        'bpv.value AS value, bpv.ref_block_id AS ref FROM block_properties bp ' +
        'JOIN block_property_values bpv ON bpv.property_id = bp.id ' +
        'LEFT JOIN blocks vb ON vb.id = bpv.ref_block_id ' +
        `WHERE ${VALUE_IS_FILLED_SQL} ` +
        'ORDER BY bp.block_id, bp.created_at ASC, bp.rowid ASC, bpv.position ASC, bpv.rowid ASC',
    )
    .all() as Array<{ row: string; holder: string; property: string | null; key: string; value: string; ref: string | null }>
  const out = new Map<string, FieldOf[]>()
  let row: string | null = null
  let field: FieldOf | null = null
  for (const r of rows) {
    if (r.property !== null && !defs.has(r.property)) continue
    if (r.row !== row || field === null) {
      row = r.row
      field = { field: r.property ?? `key:${r.key}`, values: [] }
      const list = out.get(r.holder)
      if (list) list.push(field)
      else out.set(r.holder, [field])
    }
    field.values.push({ value: r.value, ref: r.ref })
  }
  return out
}

/** A list's row as a view reads it: its text, times and box. */
function viewRow(data: SerializeData, id: string, parent: string): BlockWithPlacement {
  const [content, createdAt, updated] = present(data.blocks.get(id))
  const task = data.taskStates.get(id)
  return {
    block: {
      id,
      content,
      type: null,
      kind: kindOf(data.blockKinds.get(id)) ?? null,
      createdAt,
      updatedAt: updated ?? createdAt,
      ...(task === undefined ? {} : { task }),
    },
    placement: { id: placementKey(id, parent), blockId: id, parentId: parent, position: '', createdAt },
    placementCount: 0,
    referenceCount: 0,
  }
}

/**
 * The snapshot of the index as `data` holds it, the writer's model, with no
 * search results yet (`searchResults`). Null when the index holds no record
 * of the file: it would name none.
 *
 * Call it with no save on its way: what the last save left out of the file
 * (`org_unwritten`) is what the snapshot leaves out.
 */
export function buildSnapshot(ctx: Ctx, data: SerializeData): GraphSnapshot | null {
  const db = ctx.db
  const record = readOrgFileState(db)
  if (record === null) return null
  const unwritten = new Set(unwrittenBlocks(db))
  const defs = new Set(data.propDefs.map(d => d.id))
  // A property set by a formula carries its value worked out (`snapshot-computed.ts`): what its nodes held before is left out, as on the Mac (FX4 2.6).
  const fieldsOf = filledFields(ctx, new Set(data.propDefs.flatMap(d => (d.setBy === 'formula' ? [] : [d.id]))))

  // What a load of the file would hold: what the walk from Root reaches,
  // every definition, whose heading is written under Properties whatever
  // its places, and the values of what it holds.
  const reached = new Set<string>()
  const stack = [...defs].reverse()
  stack.push(ROOT_BLOCK_ID)
  while (stack.length > 0) {
    const id = present(stack.pop())
    if (reached.has(id) || unwritten.has(id) || !data.blocks.has(id)) continue
    reached.add(id)
    for (const f of fieldsOf.get(id) ?? []) for (const v of f.values) if (v.ref !== null) stack.push(v.ref)
    const children = data.children.get(id) ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(present(children[i]))
  }

  // The clone rule (`clone-rule.ts`), asked only about the rows it can make
  // a clone: a block with two placements or more, one made with @, one a
  // field holds, a stand-in's target. Any other row has one place at most,
  // and none is a clone. A stand-in (a link alone on a row, nothing under
  // it) draws as its target's clone by the target's count; a link with rows
  // under it is a row of its own (docs/plans/exact-clones.md, revised
  // 2026-11-19).
  const places = new Map<string, number>()
  const candidates = new Set<string>()
  for (const [parent, list] of data.children) {
    for (const id of list) {
      places.set(id, (places.get(id) ?? 0) + 1)
      if (data.referencePlacements.has(placementKey(id, parent))) candidates.add(id)
    }
  }
  for (const [id, n] of places) if (n >= 2) candidates.add(id)
  for (const fields of fieldsOf.values()) for (const f of fields) for (const v of f.values) if (v.ref !== null && places.has(v.ref)) candidates.add(v.ref)
  const linked: string[] = []
  for (const [id, [content]] of data.blocks) {
    if (!content.includes('[[')) continue
    const target = soleLinkTarget(content)
    if (target === null || target === id) continue
    candidates.add(target)
    if (reached.has(id)) linked.push(id)
  }
  const linkOnly = batchLinkOnlyTargets(ctx, linked)
  const targets = new Set(linkOnly.values())
  const counts = batchPlaceCounts(ctx, [...candidates].filter(id => reached.has(id) || targets.has(id)))

  // A list in its view (V1): sorted, grouped, done tasks left out.
  const views = new Set(db.prepare('SELECT block_id FROM block_views').pluck().all() as string[])
  const readViews = new Map<string, BlockView | null>()
  const viewOf = (id: string): BlockView | null => {
    if (!views.has(id)) return null
    if (!readViews.has(id)) readViews.set(id, getBlockView(db, id))
    return readViews.get(id) ?? null
  }
  // A list's rows as its view shows them, and those it hides (done tasks under
  // Done hidden), in the file's order: the list's structure, which a day's
  // Template rows are matched against (backlog #1586).
  const rowsOf = (parent: string): { rows: NonNullable<SnapshotNode['rows']>; hidden: string[] } => {
    const all = (data.children.get(parent) ?? []).filter(id => reached.has(id))
    let ids = all
    const view = viewOf(parent)
    if (view !== null && ids.length > 0) {
      ids = placeInView(ctx, view, ids.map(id => viewRow(data, id, parent)))
        .map((row, index) => ({ row, index }))
        .sort((a, b) => (a.row.view?.rank ?? a.index) - (b.row.view?.rank ?? b.index))
        .map(e => e.row.block.id)
    }
    const shown = new Set(ids)
    const rows = ids.map(id => {
      const ref = data.referencePlacements.has(placementKey(id, parent))
      const c = counts.get(id)
      const target = linkOnly.get(id)
      const t = target === undefined ? undefined : counts.get(target)
      const clone = cloneRule(parent, ref, c) || cloneRule(parent, false, t)
      return { id, ...(clone ? { clone: true as const } : {}) }
    })
    return { rows, hidden: all.filter(id => !shown.has(id)) }
  }

  const fields = new Map(data.propDefs.map(def => [def.id, snapshotField(def, typeOf(def.type))] as const))

  const orphans = libraryOrphans(db)
  // Where each note was made, a named place, for a place's Made here
  // (docs/plans/where-made.md), as the Mac lists it (`madeHerePlacements`).
  const madeAtOf = new Map(
    db
      .prepare('SELECT id, made_at FROM blocks WHERE made_at IS NOT NULL AND geo IS NULL AND id NOT IN (SELECT block_id FROM trash)')
      .raw()
      .all() as Array<[string, string]>,
  )
  const nodes: Record<string, SnapshotNode> = {}
  const options = formulaOptionsOfNumbers(numbersFromIndex(db))
  for (const id of reached) {
    const [content, created, updated] = present(data.blocks.get(id))
    const kind = kindOf(data.blockKinds.get(id))
    const text = readRowText(content, kind, options)
    const node: SnapshotNode = { title: text.title, created: toMinute(created), updated: toMinute(updated ?? created) }
    if (text.runs !== undefined) node.runs = text.runs
    if (kind !== undefined) node.kind = kind
    Object.assign(node, snapshotDate(kind, content), snapshotCode(kind, data.codeHeaders.get(id), content))
    const note = data.notes.get(id)
    if (note !== undefined && note !== '') node.note = note
    const task = data.taskStates.get(id)
    if (task !== undefined) node.task = task
    const closedAt = data.closedAt.get(id)
    if (task === 'done' && closedAt !== undefined) node.closedAt = toMinute(closedAt)
    const tags = data.tags.get(id)
    if (tags !== undefined && tags.length > 0) node.tags = tags
    const aliases = data.aliases.get(id)
    if (aliases !== undefined && aliases.length > 0) node.aliases = aliases
    // Its icon and cover (docs/plans/page-icons-and-covers.md), on a node that takes them.
    const look = data.looks?.get(id)
    if (look !== undefined && takesLook(db, id)) {
      if (look.icon !== null) node.icon = look.icon
      if (look.cover !== null) node.cover = look.cover
    }
    const held = (fieldsOf.get(id) ?? []).flatMap(f => {
      const values = f.values.flatMap(v => (v.ref === null ? [v.value] : reached.has(v.ref) ? [v.ref] : []))
      return values.length === 0 ? [] : [{ field: f.field, values }]
    })
    if (held.length > 0) {
      node.fields = held
      for (const f of held) {
        if (f.field.startsWith('key:') && !fields.has(f.field)) fields.set(f.field, { name: f.field.slice(4), label: formatPropertyName(f.field.slice(4)), type: 'free', multi: true })
      }
    }
    const { rows, hidden } = rowsOf(id)
    if (rows.length > 0) node.rows = rows
    if (hidden.length > 0) node.hiddenRows = hidden
    Object.assign(node, snapshotView(id, viewOf(id), fields))
    if (orphans.has(id)) node.orphan = true
    const madeAt = madeAtOf.get(id)
    if (madeAt !== undefined && reached.has(madeAt)) node.madeAt = madeAt
    nodes[id] = node
  }

  withSearchLines(db, nodes)

  const days = new Map<string, string>()
  for (const d of listCalendarDays(db)) {
    // Two days of one date (a copy an edit outside Aleph made): the one a date opens.
    if (reached.has(d.blockId) && !days.has(d.iso)) days.set(d.iso, d.blockId)
  }

  const tags = new Map<string, { id: string; color?: TagColorValue; extends?: string[] }>()
  for (const id of data.children.get(TAGS_BLOCK_ID) ?? []) {
    const name = data.blocks.get(id)?.[0] ?? ''
    if (!reached.has(id) || name === '' || tags.has(name)) continue
    const color = data.tagColors.get(id)
    const parents = data.tagExtends.get(id) ?? []
    tags.set(name, {
      id,
      // One of the twelve, or a colour of your own, which the phone draws as the desktop does.
      ...(color !== undefined && isTagColorValue(color) ? { color } : {}),
      ...(parents.length > 0 ? { extends: parents } : {}),
    })
  }

  return withTemplates(db, data, withRelations(db, withFieldTables(db, data.propDefs, {
    version: 1,
    writtenAt: clockNow(),
    orgSha256: record.sha256,
    resultsSha256: '',
    roots: {
      home: HOME_BLOCK_ID,
      library: LIBRARY_BLOCK_ID,
      calendar: DAYS_BLOCK_ID,
      tags: TAGS_BLOCK_ID,
      pinned: (data.children.get(FAVORITES_BLOCK_ID) ?? []).filter(id => reached.has(id)),
    },
    // Built as maps: a tag's name can be a key every object has (`constructor`).
    days: Object.fromEntries(days),
    tags: Object.fromEntries(tags),
    fields: Object.fromEntries(fields),
    nodes,
  })))
}

// --- the search results -------------------------------------------------------------

/** A turn of the event loop: a window's call waits no longer than one query. */
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve))

/**
 * Every search node's results, as the node lists them (`executeSearchQuery`),
 * each query in a turn of its own. With `kept`, a node no change set named
 * since the last run (EA8, `../services/search-kept.ts`) keeps that run's
 * results. Null when `stop` says the run is over: the session closed, or a
 * reload replaced the index.
 */
export async function searchResults(
  ctx: Ctx,
  nodes: readonly string[],
  stop: () => boolean = () => false,
  kept: SnapshotKept | null = null,
): Promise<Map<string, string[]> | null> {
  const out = new Map<string, string[]>()
  for (const id of nodes) {
    const held = kept !== null && !kept.changed.has(id) ? kept.last.get(id) : undefined
    if (held !== undefined) {
      out.set(id, held)
      continue
    }
    await nextTurn()
    if (stop() || !ctx.db.open) return null
    const query = getSearchQuery(ctx, id)
    if (query === null) continue
    let found: BlockWithPlacement[]
    try {
      found = await executeSearchQuery(ctx, id, query)
    } catch (err) {
      if (stop() || !ctx.db.open) return null
      console.error(`[snapshot] the search node ${id} could not be run; it lists nothing:`, err)
      continue
    }
    out.set(id, found.map(r => r.block.id))
  }
  return stop() ? null : out
}

/** The search nodes a snapshot holds, which `searchResults` runs. */
export function searchNodesOf(snapshot: GraphSnapshot): string[] {
  return Object.entries(snapshot.nodes).flatMap(([id, node]) => (node.kind === 'search' ? [id] : []))
}

/**
 * The filtered lists a snapshot holds, which `filterResults` runs: each node
 * whose view filters its list, a search node aside, whose View has no
 * filter (docs/plans/view-filter.md).
 */
export function filteredListsOf(db: Database, snapshot: GraphSnapshot): string[] {
  const ids = db.prepare('SELECT block_id FROM block_views WHERE where_query IS NOT NULL ORDER BY block_id').pluck().all() as string[]
  return ids.filter(id => Object.hasOwn(snapshot.nodes, id) && present(snapshot.nodes[id]).kind !== 'search' && getBlockView(db, id)?.where != null)
}

/**
 * Each filtered list's filter, as the snapshot carries it, each list in a
 * turn of its own, as `searchResults` runs its queries. Null when `stop`
 * says the run is over.
 */
export async function filterResults(
  ctx: Ctx,
  lists: readonly string[],
  stop: () => boolean = () => false,
): Promise<Map<string, SnapshotFilter> | null> {
  const out = new Map<string, SnapshotFilter>()
  for (const id of lists) {
    await nextTurn()
    if (stop() || !ctx.db.open) return null
    try {
      const filter = await listFilterShown(ctx, id)
      if (filter !== null) out.set(id, filter)
    } catch (err) {
      if (stop() || !ctx.db.open) return null
      console.error(`[snapshot] the filter of ${id} could not be run; its list shows whole:`, err)
    }
  }
  return stop() ? null : out
}

/**
 * `snapshot` with `results` on its search nodes, run on the file `sha`; a
 * result it doesn't hold is left out. With `filters`, each list `lists`
 * names filtered takes its filter: a list whose filter went since the run
 * takes none.
 */
export function withResults(
  snapshot: GraphSnapshot,
  results: ReadonlyMap<string, readonly string[]>,
  sha: string,
  filters: ReadonlyMap<string, SnapshotFilter> = new Map(),
  lists: ReadonlySet<string> = new Set(filters.keys()),
): GraphSnapshot {
  for (const [id, ids] of results) {
    if (!Object.hasOwn(snapshot.nodes, id)) continue
    const node = present(snapshot.nodes[id])
    if (node.kind !== 'search') continue
    const held = ids.filter(r => Object.hasOwn(snapshot.nodes, r))
    if (held.length > 0) node.results = held
  }
  for (const [id, filter] of filters) {
    if (!lists.has(id) || !Object.hasOwn(snapshot.nodes, id)) continue
    const shown: Record<string, string[]> = {}
    for (const [parent, ids] of Object.entries(filter.shown)) {
      if (!Object.hasOwn(snapshot.nodes, parent)) continue
      const held = ids.filter(r => Object.hasOwn(snapshot.nodes, r))
      if (held.length > 0) shown[parent] = held
    }
    // The Library's says the rows under its nodes show whole (docs/plans/library-filter.md).
    present(snapshot.nodes[id]).filter = { matched: filter.matched, total: filter.total, shown, ...(filter.ownRows === true ? { ownRows: true as const } : {}) }
  }
  snapshot.resultsSha256 = sha
  return snapshot
}

// --- the file -----------------------------------------------------------------------

function isGraphSnapshot(raw: unknown): raw is GraphSnapshot {
  if (raw === null || typeof raw !== 'object') return false
  const s = raw as Record<string, unknown>
  return (
    s['version'] === 1 &&
    typeof s['orgSha256'] === 'string' &&
    typeof s['resultsSha256'] === 'string' &&
    s['nodes'] !== null &&
    typeof s['nodes'] === 'object'
  )
}

/** The search results a snapshot holds, by node. */
function resultsOf(snapshot: GraphSnapshot): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [id, node] of Object.entries(snapshot.nodes)) {
    const results = (node as { results?: unknown } | null)?.results
    if (Array.isArray(results)) out.set(id, results.filter((r): r is string => typeof r === 'string'))
  }
  return out
}

/** The filters a snapshot holds, by list. */
function filtersOf(snapshot: GraphSnapshot): Map<string, SnapshotFilter> {
  const out = new Map<string, SnapshotFilter>()
  for (const [id, node] of Object.entries(snapshot.nodes)) {
    const filter = (node as { filter?: SnapshotFilter } | null)?.filter
    if (filter !== undefined && typeof filter === 'object' && filter !== null) out.set(id, filter)
  }
  return out
}

/**
 * The snapshot's two hashes alone, scanned from the raw text: the open asks
 * whether the file is the index's, and parsing the whole snapshot held the
 * main process 195 ms at 100,000 blocks (EA15b part 8). The fields sit at
 * the top level, written by `writeSnapshot`; a file that holds neither
 * reads as none.
 */
async function readSnapshotShas(folder: string): Promise<{ orgSha256: string; resultsSha256: string } | null> {
  try {
    const raw = await readFile(join(folder, SETTINGS_DIR, SNAPSHOT_FILE), 'utf8')
    const field = (name: string): string | null => {
      const m = new RegExp(`"${name}"\\s*:\\s*"([0-9a-f]{64})"`, 'u').exec(raw.slice(0, 4096)) ?? new RegExp(`"${name}"\\s*:\\s*"([0-9a-f]{64})"`, 'u').exec(raw)
      return m?.[1] ?? null
    }
    const orgSha256 = field('orgSha256')
    const resultsSha256 = field('resultsSha256')
    return orgSha256 === null || resultsSha256 === null ? null : { orgSha256, resultsSha256 }
  } catch {
    // why: the snapshot is the phone's copy, built from the index; one missing or unreadable reads as none, and the next build writes it whole.
    return null
  }
}

/** `snapshot` as the file `.aleph/snapshot.json`, through a temporary file renamed over it; the marker of a stop goes. */
export function writeSnapshot(folder: string, snapshot: GraphSnapshot, now: number = clockNow()): void {
  snapshot.writtenAt = now
  writeCopyText(folder, SNAPSHOT_FILE, `${JSON.stringify(snapshot)}\n`)
  rmSync(join(folder, SETTINGS_DIR, SNAPSHOT_STOPPED_FILE), { force: true })
}

/** The blocks past which no snapshot is built: `SNAPSHOT_MAX_BLOCKS`, or `ALEPH_SNAPSHOT_MAX_BLOCKS`, which a test lowers. */
export function snapshotLimit(): number {
  const given = Number(process.env['ALEPH_SNAPSHOT_MAX_BLOCKS'])
  return Number.isFinite(given) && given > 0 ? given : SNAPSHOT_MAX_BLOCKS
}

/** The blocks `db` holds and the limit, when they pass it; null under it. 0.2 ms at 500,000 blocks. */
export function snapshotStopped(db: Database, limit: number = snapshotLimit()): { blocks: number; limit: number } | null {
  const blocks = db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number
  return blocks > limit ? { blocks, limit } : null
}

/**
 * The marker the phone reads while no snapshot is written (EA15b part 13):
 * written when it is missing or names another limit, so a workspace past
 * the limit rewrites no synced file at each save. `snapshot.json` stays as
 * it was.
 */
export function writeSnapshotStopped(folder: string, stopped: { blocks: number; limit: number }, now: number = clockNow()): void {
  const path = join(folder, SETTINGS_DIR, SNAPSHOT_STOPPED_FILE)
  try {
    const found = JSON.parse(readFileSync(path, 'utf8')) as Partial<SnapshotStopped>
    if (found.limit === stopped.limit) return
  } catch {
    // why: the read only skips a write that changes nothing; a marker missing or unreadable is written below, and that write throws on its own failure.
  }
  const marker: SnapshotStopped = { version: 1, writtenAt: now, blocks: stopped.blocks, limit: stopped.limit }
  writeCopyText(folder, SNAPSHOT_STOPPED_FILE, `${JSON.stringify(marker)}\n`)
}

// --- the session's writes -----------------------------------------------------------

/** What a session gives its snapshot, read at each call: a reload replaces the index and its writer. */
export interface SnapshotSession {
  /** The workspace folder: the snapshot goes in its `.aleph/`. */
  folder: string
  /** The session's context, or null once it writes nothing more. */
  ctx(): Ctx | null
  /** Where the snapshot is built and written: its thread, or the main process (`snapshot-builds.ts`). */
  builds(): SnapshotBuilds
  /** A save is on its way: the snapshot waits for it, to name the file that save writes. */
  pending(): boolean
  /** The icons of the sites whose previews show, and the pages of the cards shown, which the phone draws (docs/plans/web-link-pill.md). */
  web(): SnapshotWeb
  /** The named formulas' results as the keeper holds them, those pending left out (FX2, 2.10); none without a keeper. */
  formulas?(ids: readonly string[]): ReadonlyMap<string, SnapshotFormula>
  /** The formulas in the named nodes' texts as the keeper works them out, each node's in its text's order (FX5 2.17), read in slices (`inlineValues`); none without a keeper. */
  inline?: InlineRead
  /** The lists of the named formulas, their first items (FX6 D30), a long one worked out again in a turn of its own; null when `stop` says the run is over. None without a keeper. */
  lists?(ctx: Ctx, ids: readonly string[], stop: () => boolean): Promise<ReadonlyMap<string, SnapshotList> | null>
  /** The same for a write with no time to wait: the long lists worked out for a quarter second at most. */
  listsNow?(ctx: Ctx, ids: readonly string[]): ReadonlyMap<string, SnapshotList>
}

const NO_LISTS: ReadonlyMap<string, SnapshotList> = new Map()

/** The last run's results, and the searches the writes changed since. */
interface SnapshotKept {
  last: ReadonlyMap<string, string[]>
  changed: ReadonlySet<string>
}

/** What a run of the snapshot works out on the main process. */
interface SnapshotRan {
  results: Map<string, string[]>
  filters: Map<string, SnapshotFilter>
  computed: ComputedValues
  inline: InlineValues
  lists: ReadonlyMap<string, SnapshotList>
  /** Each Cards list's cards, worked out after the searches (backlog #1773). */
  cards: CardsWorked
}

/**
 * A session's snapshots: the timers, the run of the search results, and the
 * last run's results, which a switch, or a quit past its wait, writes again.
 * Its timers belong to the session and end with it. Nothing here throws: a
 * snapshot that can't be built or written is logged, and the next save tries
 * again.
 */
export class SnapshotWriter {
  private timer: NodeJS.Timeout | null = null
  /** The first save the snapshot hasn't taken, and the last. */
  private first: number | null = null
  private last = 0
  private running = false
  private closed = false
  /** The log said the workspace passed the limit, and it hasn't come back under. */
  private toldStopped = false
  /** The last run's results, and the file they were run on. */
  private results: Map<string, string[]> | null = null
  /** The last run's filters, by list, run with its results. */
  private filters: Map<string, SnapshotFilter> | null = null
  /** The reads of the properties set by a formula, from the keeper's columns (FX4 2.16, step 11): a flush reads them as they stand. */
  private readonly computed = new ComputedReads()
  private resultsSha = ''
  /**
   * The snapshot the open found current, by its hashes alone: its results
   * stand for a quit's until a run, parsed only when something needs them
   * (`keptResults`), since parsing the whole file held the open 195 ms at
   * 100,000 blocks (EA15b part 8).
   */
  private openedSha: { orgSha256: string; resultsSha256: string } | null = null
  /** The search nodes the change sets named since the last run, or all of them (EA8). */
  private changed: Set<string> | 'all' = 'all'

  constructor(private readonly session: SnapshotSession) {}

  /** The opened snapshot's results, parsed on first need: a flush with no run yet, a run reusing the last one's. */
  private keptResults(): void {
    if (this.results !== null || this.openedSha === null) return
    const sha = this.openedSha
    this.openedSha = null
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.session.folder, SETTINGS_DIR, SNAPSHOT_FILE), 'utf8'))
      if (!isGraphSnapshot(raw) || raw.resultsSha256 !== sha.resultsSha256) return
      this.results = resultsOf(raw)
      this.filters = filtersOf(raw)
      this.resultsSha = raw.resultsSha256
    } catch {
      // why: the results kept in the snapshot only spare a run its work; with none read, the next run asks every search again.
    }
  }

  /** Search nodes whose results the writes changed, or every node's (a reload): the next run asks them again. */
  searchesChanged(nodes: Iterable<string> | 'all'): void {
    if (this.changed === 'all') return
    if (nodes === 'all') this.changed = 'all'
    else for (const id of nodes) this.changed.add(id)
  }

  /** What the next run asks again, taken; `put back` if the run doesn't land. */
  private takeChanged(): { kept: SnapshotKept | null; putBack: () => void } {
    this.keptResults()
    const changed = this.changed
    this.changed = new Set()
    return {
      kept: changed === 'all' || this.results === null ? null : { last: this.results, changed },
      putBack: () => { this.searchesChanged(changed) },
    }
  }

  /** Formula values changed with nothing saved (midnight, the numbers settings): the snapshot is written again, as after a save (FX2). */
  formulasChanged(): void {
    this.saved()
  }

  /** The named formulas' results from the session's keeper, with the properties' values, the sentences' formulas, the formulas' lists and the cards worked out. */
  private workedOf(formulaNodes: readonly string[], ran: Omit<SnapshotRan, 'results' | 'filters'>): SnapshotWorked {
    return { formulas: this.session.formulas?.(formulaNodes) ?? new Map(), inline: ran.inline, computed: ran.computed, lists: ran.lists, cards: ran.cards }
  }

  /** A run's searches, filters, properties' values, sentences' formulas, formulas' lists and cards, each in its turn; null when it was stopped. */
  private async ranOf(ctx: Ctx, snapshot: SnapshotBuilt, stop: () => boolean, kept: SnapshotKept | null): Promise<SnapshotRan | null> {
    const results = await searchResults(ctx, snapshot.searchNodes, stop, kept)
    const filters = results === null ? null : await filterResults(ctx, snapshot.filteredLists, stop)
    const computed = filters === null ? null : await this.computed.values(ctx, snapshot.computedFields, stop)
    const inline = computed === null ? null : await inlineValues(ctx, snapshot.inlineNodes, this.session.inline, stop)
    // The formulas' lists; none without a keeper.
    const lists = inline === null ? null : await (this.session.lists?.(ctx, snapshot.formulaNodes, stop) ?? NO_LISTS)
    // The cards after the searches: a search node's are its results.
    const cards = results === null || lists === null ? null : await cardsOf(ctx, snapshot.cardLists, results, stop)
    return results === null || filters === null || computed === null || inline === null || lists === null || cards === null ? null : { results, filters, computed, inline, lists, cards }
  }

  /** What a run works out, read with no time to wait: the properties' values as the keeper's columns hold them, and the sentences, the long lists and the cards (by the last run's results) for a quarter second at most each. */
  private readNow(ctx: Ctx, snapshot: SnapshotBuilt): Omit<SnapshotRan, 'results' | 'filters'> {
    return {
      computed: this.computed.valuesNow(ctx, snapshot.computedFields),
      inline: inlineValuesNow(ctx, snapshot.inlineNodes, this.session.inline),
      lists: this.session.listsNow?.(ctx, snapshot.formulaNodes) ?? NO_LISTS,
      cards: cardsNow(ctx, snapshot.cardLists, this.results ?? new Map()),
    }
  }

  /** A save landed, or a reload: the snapshot follows within its quiet, and its wait. */
  saved(now: number = clockNow()): void {
    if (this.closed) return
    this.first ??= now
    this.last = now
    this.arm(now)
  }

  /**
   * At open: a snapshot that names another file than the index's record (an
   * edit made while Aleph was closed), or whose results were run on another,
   * follows as a save's does. Its results stand for a quit's until a run.
   */
  async opened(): Promise<void> {
    // The hashes alone: parsing the whole snapshot held the main process
    // 195 ms at 100,000 blocks (EA15b part 8). The last run's results are
    // left in the file, so the session's first build runs its searches
    // again, on its thread; every build after it reuses that build's.
    const found = await readSnapshotShas(this.session.folder)
    if (this.closed) return
    try {
      const ctx = this.session.ctx()
      if (ctx === null) return
      if (found !== null && this.results === null) this.openedSha = found
      const record = readOrgFileState(ctx.db)?.sha256
      if (found === null || found.orgSha256 !== record || found.resultsSha256 !== record) this.saved()
    } catch (err) {
      console.error('[snapshot] the snapshot could not be checked at open:', err)
    }
  }

  /**
   * At a switch, and at the close a quit makes, after the last save: what is
   * due, now, with the last run's results, built here on the main process,
   * since the thread goes with the session. A save that didn't land leaves
   * the snapshot as it was, for the next open to write.
   */
  flush(): void {
    if (this.closed) return
    this.disarm()
    if ((this.first === null && !this.running) || this.session.pending()) return
    try {
      const ctx = this.session.ctx()
      if (ctx === null) return
      this.first = null
      // Past the limit, built here it would run the heap out (E86): the marker alone.
      const stopped = snapshotStopped(ctx.db)
      if (stopped !== null) {
        writeSnapshotStopped(this.session.folder, stopped)
        return
      }
      const snapshot = buildSnapshot(ctx, loadSerializeData(ctx.db))
      if (snapshot === null) return
      this.keptResults()
      const filters = this.filters ?? new Map<string, SnapshotFilter>()
      const fields = computedFieldsOf(ctx.db, snapshot)
      const formulaNodes = formulaNodesOf(snapshot)
      const lists = this.session.listsNow?.(ctx, formulaNodes) ?? NO_LISTS
      const cards = cardsNow(ctx, cardListsOf(snapshot), this.results ?? new Map())
      const worked = this.workedOf(formulaNodes, { computed: this.computed.valuesNow(ctx, fields), inline: inlineValuesNow(ctx, inlineNodesOf(snapshot), this.session.inline), lists, cards })
      const listed = withResults(snapshot, this.results ?? new Map(), this.resultsSha, filters, new Set(filteredListsOf(ctx.db, snapshot)))
      const formulas = withComputed(withInline(withLists(withFormulas(listed, worked.formulas), lists), worked.inline), fields, worked.computed)
      writeSnapshot(this.session.folder, withWeb(withCards(formulas, cards), this.session.web()))
    } catch (err) {
      console.error('[snapshot] the last snapshot could not be written:', err)
    }
  }

  /**
   * At quit, after the last save: what is due, with its searches run again,
   * the quit waiting `ms` for them at most; past that, the last run's
   * results, as `flush` writes them. The close that follows stops a run
   * still out.
   */
  async finish(ms: number): Promise<void> {
    if (this.closed) return
    this.disarm()
    if ((this.first === null && !this.running) || this.session.pending()) return
    const ctx = this.session.ctx()
    if (ctx === null) return
    let late = false as boolean
    let timer: NodeJS.Timeout | undefined
    const waited = new Promise<null>(resolve => {
      timer = setTimeout(() => {
        late = true
        resolve(null)
      }, ms)
    })
    try {
      const builds = this.session.builds()
      this.first = null
      const snapshot = await Promise.race([builds.build(), waited])
      if (snapshot === null || this.closed) return
      const stop = () => late || this.closed || this.session.ctx()?.db !== ctx.db
      const { kept, putBack } = this.takeChanged()
      const run = await Promise.race([this.ranOf(ctx, snapshot, stop, kept), waited])
      if (run === null) putBack()
      // Closed meanwhile, or a reload replaced the index: the close writes
      // the snapshot of the new one.
      if (this.closed || (run === null && !late)) return
      if (run !== null) {
        this.results = run.results
        this.filters = run.filters
        this.resultsSha = snapshot.orgSha256
      }
      this.keptResults()
      // Late: the properties' values as the keeper's columns hold them now, and the sentences and the cards read for a quarter second at most.
      const worked = run ?? this.readNow(ctx, snapshot)
      await builds.write(this.results ?? new Map(), this.resultsSha, this.session.web(), this.filters ?? new Map(), this.workedOf(snapshot.formulaNodes, worked))
    } catch (err) {
      console.error('[snapshot] the last snapshot could not be written:', err)
    } finally {
      clearTimeout(timer)
    }
  }

  /** Nothing more is written; a run still out drops what it built. */
  close(): void {
    this.closed = true
    this.disarm()
  }

  private arm(now: number): void {
    this.disarm()
    if (this.first === null) return
    const at = Math.min(this.last + SNAPSHOT_QUIET_MS, this.first + SNAPSHOT_MAX_WAIT_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      void auditScope('snapshot', () => this.run())
    }, Math.max(0, at - now))
  }

  private disarm(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private async run(): Promise<void> {
    // A run still out starts the next when it ends; a save on its way arms
    // the timer again.
    if (this.closed || this.running || this.session.pending()) return
    const ctx = this.session.ctx()
    if (ctx === null) return
    this.running = true
    try {
      const start = performance.now()
      // It takes every save so far, built or not, so a failure waits for the next.
      this.first = null
      const builds = this.session.builds()
      const snapshot = await builds.build()
      if (snapshot === null || this.closed) return
      const built = performance.now() - start
      if (snapshot.stopped !== undefined) {
        await builds.write(new Map(), snapshot.orgSha256, {}, new Map())
        if (!this.toldStopped) console.log(`[snapshot] not written: the workspace holds ${snapshot.stopped.blocks} blocks, past ${snapshot.stopped.limit}; the phone keeps its last one`)
        this.toldStopped = true
        // No snapshot reads the keeper's columns past the limit: those held for the last one are let go (FX4 step 11).
        await this.computed.letGo(ctx)
        return
      }
      this.toldStopped = false
      const searched = performance.now()
      const { kept, putBack } = this.takeChanged()
      const stop = () => this.closed || this.session.ctx()?.db !== ctx.db
      const ran = await this.ranOf(ctx, snapshot, stop, kept)
      if (ran === null) {
        putBack()
        return
      }
      const { results, filters } = ran
      this.results = results
      this.filters = filters
      this.resultsSha = snapshot.orgSha256
      const written = performance.now()
      await builds.write(results, snapshot.orgSha256, this.session.web(), filters, this.workedOf(snapshot.formulaNodes, ran))
      console.log(
        `[snapshot] written: built in ${Math.round(built)} ms, ${results.size} searches and ${filters.size} filters in ` +
          `${Math.round(written - searched)} ms, written in ${Math.round(performance.now() - written)} ms`,
      )
    } catch (err) {
      console.error('[snapshot] the snapshot could not be written:', err)
    } finally {
      this.running = false
      // Saves made while it ran start the next.
      if (!this.closed && this.first !== null) this.arm(clockNow())
    }
  }
}
