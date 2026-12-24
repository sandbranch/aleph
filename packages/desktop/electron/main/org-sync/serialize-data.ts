// SQLite -> SerializeData, kept between saves.
//
// Port of the Rust `load_serialize_data`. Bulk queries assemble everything
// the writer needs, so the recursive walk in `packages/org` runs entirely in
// memory. An earlier per-block version issued roughly three queries per
// block, which is what made saving a large workspace slow.
//
// P2 (docs/plans/p2-saves-write-what-changed.md) keeps it between saves. A
// `SerializeModel` holds the writer's input with the per-block facts its
// derived parts come from: each block's links out, its placements in
// insertion order, its field rows. `patch` drops what the changed blocks
// gave, reads them again through the same queries limited to them, and
// updates the derived parts. `loadSerializeData` is the model's full read,
// so a save and a full render come from one derivation.
//
// See docs/plans/a1-org-spec/write-path.md.

import type { Database } from 'better-sqlite3'
import { CODE_KIND, FAVORITES_BLOCK_ID, QUOTE_KIND, formatOrgLink, hostTimeZone, isTagColorValue, parseOrgDate, present, type CardPicture } from '@aleph/shared'
import {
  FIELDS_KIND,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
  buildPropertySlugIndex,
  emptySerializeData,
  escapeOrgLabel,
  flattenOrgLabel,
  parsePropertyValues,
  placementKey,
  propertyDrawerKey,
  type PropertyDef,
  type PropertyValues,
  type SerializeData,
} from '@aleph/org'
import { statement } from '../db/statements.js'
import { readIndexZone } from '../org-file-state.js'
import { readNames } from '../services/names.js'
import { readShowFields, storedCardPicture, viewDrawerValues, type ViewRow } from '../services/views.js'
import { formatTrailEnd } from '../services/trail-question.js'
import { deferredLabelsFrom } from '../services/labels.js'
import { writtenLabel } from '../services/value-labels.js'
import { quoteIdent } from '../db/sql.js'
import { bump, bumpPair } from './count-maps.js'
import { readBuiltRowKeys } from '../services/built-rows.js'

/** A web link in Org's form, `[[https://…]` or `[[http://…]`, which a value's label alone would lose. */
const WEB_LINK_IN = /\[\[https?:\/\//

/** A trail's question as `block_trails` holds it. */
interface TrailRecordRow {
  block_id: string
  from_id: string | null
  from_label: string
  to_id: string | null
  to_label: string
}

/**
 * Collect every `[[id:…` target in `content`.
 *
 * The scan resumes at the closing bracket rather than past it, so a nested
 * link is found too. Under-collecting is the dangerous direction: a target
 * that loses its `:ID:` leaves every pill pointing at it dangling, and the
 * resurrection pass then rebuilds it as a duplicate Library stub.
 */
function collectLinkedIds(content: string, into: Set<string>): void {
  const needle = '[[id:'
  let search = content
  for (;;) {
    const start = search.indexOf(needle)
    if (start === -1) break
    const rest = search.slice(start + needle.length)
    const end = rest.indexOf(']')
    if (end === -1) break
    into.add(rest.slice(0, end))
    search = rest.slice(end)
  }
}

/** Every block a saved search's JSON names: relation targets and ref values. */
function collectQueryTargets(json: string, into: Set<string>): void {
  let query: unknown
  try {
    query = JSON.parse(json)
  } catch { // why: a saved search whose JSON won't parse names no block it could find, so it holds no link to keep.
    return
  }
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return
    const n = node as Record<string, unknown>
    if (n.kind === 'relation' && typeof n.target === 'string') into.add(n.target)
    if (Array.isArray(n.values)) {
      for (const v of n.values) {
        const ref = (v as { refBlockId?: unknown } | null)?.refBlockId
        if (typeof ref === 'string' && ref !== '') into.add(ref)
      }
    }
    if (Array.isArray(n.children)) n.children.forEach(walk)
    if (n.child !== undefined) walk(n.child)
  }
  walk((query as { filter?: unknown } | null)?.filter)
}

/** A live block's row, as the writer reads it. */
interface RowFacts {
  content: string
  createdAt: number
  updatedAt: number
  kind: string | null
  templateTag: string | null
  templateSource: string | null
  note: string
  taskState: string | null
  closedAt: number | null
  planning: string | null
  lastRepeat: number | null
  codeHeader: string | null
  clipPlace: string | null
  clipDocument: string | null
  aliases: string | null
}

interface RowRecord {
  id: string
  content: string
  created_at: number
  updated_at: number
  kind: string | null
  template_tag: string | null
  template_source_id: string | null
  note: string
  task_state: string | null
  closed_at: number | null
  planning: string | null
  last_repeat: number | null
  code_header: string | null
  clip_place: string | null
  clip_document: string | null
  aliases: string | null
  origin: string | null
  changed_by: string | null
  made_at: string | null
  geo: string | null
  radius: number | null
  place_quiet: number | null
  role: string | null
  icon: string | null
  cover: string | null
}

/** A placement under a parent, in insertion order (rowid). */
interface PlacementFact {
  parent: string
  rowid: number
  isReference: boolean
}

/** A field row on a block, with its values in position order. */
interface PropRowFact {
  id: string
  key: string
  propertyId: string | null
  /** Each value's label as written, its node, and a label of its own (`PropertyValues`, #1862). */
  values: Array<[string, string | null, string?]>
}

/** The parts read in full every save: small tables, compared each time. */
export interface Globals {
  propDefs: PropertyDef[]
  propDefNames: Map<string, string>
  trashedDefIds: Set<string> // The definitions in the trash, which the trash file holds (backlog #1366, #1384).
  slugIndex: Map<string, string[]>
  tagProps: SerializeData['tagProps']
  requiredByContainer: Map<string, string[]>
  tagColors: Map<string, string>
  tagExtends: Map<string, string[]>
  tagTasks: SerializeData['tagTasks']
  tagClippings: Set<string>
  tagChildren: Map<string, string>
  tagTextFormulas: Set<string> // The tags whose formula builds their rows' text (docs/plans/built-text.md, D1).
  preamble: string
  /** The zone the index read the files' times in, which they are written in (docs/plans/home-time-zone.md). */
  zone: string
}

/**
 * What `SerializeModel.loadFiles` reads (`./file-scope.ts`): the blocks the
 * files carry, and what their text reads from them.
 */
export interface FileScope {
  /** Every block the files write, as a heading or a placement line, and the values they hold. */
  blocks: ReadonlySet<string>
  /** The blocks whose child lists the files write or read. */
  parents: ReadonlySet<string>
  /** Each parent of those blocks' places that the writer's walk reaches. */
  reachable: ReadonlySet<string>
  /** The values that keep children written under each holder (FD5), as a full read places them. */
  valueHeadings: ReadonlyMap<string, readonly string[]>
}

/** The live definitions the writer declares, by id: what a scope of the Properties file walks (`./file-scope.ts`). */
export function liveDefinitionIds(db: Database): string[] {
  return readPropertyDefs(db, 'live').map(d => d.id)
}

/**
 * Each live definition's drawer key, by id: what a holder's drawer writes
 * for it. A save compares them with the last save's to find the holders a
 * rename, or a collision of names, moved (`./org-writer.ts`).
 */
export function definitionKeys(db: Database): Map<string, string> {
  const defs = readPropertyDefs(db, 'live')
  const slugIndex = buildPropertySlugIndex(defs.map(d => ({ id: d.id, name: d.name })))
  return new Map(defs.map(d => [d.id, propertyDrawerKey(d.id, d.name, slugIndex)]))
}

// The temporary tables a limited read joins on. Temporary, so they live in
// the connection and need no migration.
const SCOPE = 'temp.org_scope'
const SCOPE_PARENTS = 'temp.org_scope_parents'

/** A list's view as the index keeps it (V1). */
interface ViewFact {
  sortBy: string | null
  sortPropertyId: string | null
  sortDesc: boolean
  groupPropertyId: string | null
  hideDone: boolean
  showFields: string[] | null
  showPath: boolean
  /** The filter's query, as `:FILTER_QUERY:` writes it (docs/plans/view-filter.md). */
  where: string | null
  /** The layout as `:LAYOUT:` writes it (null for the outline), and where a card's picture comes from (none for the cover, cropped). */
  layout: string | null
  cardPicture?: CardPicture
}

/** The definitions a view names. */
function viewFields(v: ViewFact): string[] {
  return [...new Set([v.sortPropertyId, v.groupPropertyId, ...(v.showFields ?? []), v.cardPicture?.propertyId ?? null].filter((p): p is string => p !== null))]
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export class SerializeModel {
  readonly data: SerializeData = emptySerializeData(hostTimeZone())

  /** Every block id the index holds, trashed ones included. */
  private readonly ids = new Set<string>()
  private readonly trashed = new Set<string>()
  /** Live blocks only: a trashed block has no row in the writer's input. */
  private readonly rows = new Map<string, RowFacts>()
  /** Every block's placements under a parent, trashed blocks included. */
  private readonly placementsOf = new Map<string, PlacementFact[]>()
  private readonly propRowsOf = new Map<string, PropRowFact[]>()
  /** Block -> the definitions of the tag fields hidden on it (P3), in the order hidden. */
  private readonly hiddenOf = new Map<string, string[]>()
  /** Block -> its list's view (V1); its fields are named by their drawer keys. */
  private readonly viewOf = new Map<string, ViewFact>()

  // Links out, per block, and the counts they add up to. A live block's text
  // links; every saved query and every value links, trashed or not, as the
  // full read always counted them.
  private readonly outContent = new Map<string, string[]>()
  private readonly outQuery = new Map<string, string[]>()
  /** A trail's ends (TQ3), which are links too. */
  private readonly outTrail = new Map<string, string[]>()
  private readonly contentCount = new Map<string, number>()
  private readonly queryCount = new Map<string, number>()
  private readonly trailCount = new Map<string, number>()
  /** Per VALUE: `ownLine` asks for exactly one. */
  private readonly valueCount = new Map<string, number>()
  /** Template sources named by a live block. */
  private readonly sourceCount = new Map<string, number>()
  /** target -> holder -> values: whose drawer lines read the target. */
  private readonly refHolders = new Map<string, Map<string, number>>()

  private globals: Globals | null = null
  private defIds = new Set<string>()

  /** Reads trashed blocks' rows and child lists too: the trash file's model (`loadScope`). */
  constructor(private readonly withTrashed = false) {}

  /** The trashed definitions in a scope's model, as the trash file declares them. */
  readonly trashedDefinitions = new Map<string, PropertyDef>()

  /** Every block id the index holds, for the record of what a write left out. */
  get blockIds(): ReadonlySet<string> {
    return this.ids
  }

  /** The whole index, read in full. */
  static load(db: Database): SerializeModel {
    const model = new SerializeModel()
    model.readAll(db)
    return model
  }

  /**
   * The blocks of `ids` alone, trashed ones included, with the drawer lines
   * the org file would give them: the trash file's input (EA4,
   * ./trash-render.ts). Each value's count is read across the index, so a
   * value written on its line here is one the org file would write so too.
   */
  static loadScope(db: Database, ids: Iterable<string>): SerializeModel {
    const model = new SerializeModel(true)
    model.setGlobals(readGlobals(db))
    const scope = new Set(ids)
    if (scope.size === 0) return model
    fillScope(db, SCOPE, scope)
    fillScope(db, SCOPE_PARENTS, scope)
    for (const id of statement(db, `SELECT id FROM blocks WHERE id IN (SELECT id FROM ${SCOPE})`, { pluck: true }).all() as string[]) {
      model.ids.add(id)
    }
    model.readBlocks(db, true)
    model.readChildren(db, scope)
    // A trashed tag is written as a tag, a trashed definition as one.
    const tags = readTagSettings(db, 'trashed in scope')
    for (const [id, color] of tags.tagColors) model.data.tagColors.set(id, color)
    for (const [id, task] of tags.tagTasks) model.data.tagTasks.set(id, task)
    for (const id of tags.tagClippings) model.data.tagClippings.add(id)
    for (const id of tags.tagTextFormulas) model.data.tagTextFormulas.add(id)
    for (const [id, name] of tags.tagChildren) model.data.tagChildren.set(id, name)
    for (const def of readPropertyDefs(db, 'trashed in scope')) model.trashedDefinitions.set(def.id, def)
    // How many values name each node, from their kept count (`value_fields`,
    // migration v47): a node many values name is counted with no read of
    // them (EA15b part 9: 5.4 ms a catch-up step at 500k, 284 steps).
    const counts = statement(db, 'SELECT node AS id, sum(count) AS n FROM value_fields WHERE node IN (SELECT value FROM json_each(?)) GROUP BY node')
      .all(JSON.stringify([...model.valueCount.keys()])) as Array<{ id: string; n: number }>
    for (const { id, n } of counts) model.valueCount.set(id, n)
    for (const holder of new Set([...model.propRowsOf.keys(), ...model.hiddenOf.keys(), ...model.viewOf.keys()])) {
      model.setDrawer(holder)
    }
    return model
  }

  /**
   * The blocks of a few of the folder's files alone (`./file-scope.ts`, the
   * idle check, EA12a), with what their text reads from elsewhere taken
   * from the index exactly: the parents their places reach Root through, a
   * value's links and holders, a day's links. What a full read derives
   * from every block, it reads for these. `globals`, when given, are the
   * small tables as the caller read them just now.
   */
  static loadFiles(db: Database, scope: FileScope, globals: Globals = readGlobals(db)): SerializeModel {
    const model = new SerializeModel()
    model.setGlobals(globals)
    fillScope(db, SCOPE, scope.blocks)
    fillScope(db, SCOPE_PARENTS, scope.parents)
    for (const id of statement(db, `SELECT id FROM blocks WHERE id IN (SELECT id FROM ${SCOPE})`, { pluck: true }).all() as string[]) {
      model.ids.add(id)
    }
    for (const id of statement(db, `SELECT block_id FROM trash WHERE block_id IN (SELECT id FROM ${SCOPE})`, { pluck: true }).all() as string[]) {
      model.trashed.add(id)
    }
    model.readBlocks(db, true)
    model.readChildren(db, new Set(scope.parents))
    for (const id of model.placementsOf.keys()) model.setCanonical(id, scope.reachable)
    for (const id of model.defIds) model.setCanonical(id, scope.reachable)

    // Who links to each block, across the index: what `ownLine` and the
    // calendar's pruning read.
    model.readLinksIn(db, scope.blocks)

    for (const holder of new Set([...model.propRowsOf.keys(), ...model.hiddenOf.keys(), ...model.viewOf.keys()])) {
      model.setDrawer(holder)
    }
    model.data.valueHeadings = new Map([...scope.valueHeadings].map(([holder, refs]) => [holder, [...refs].sort()]))
    return model
  }

  /**
   * Who links to each of `blocks`, across the index, read exactly: what
   * `ownLine` and the calendar's pruning read. A scoped model counts only
   * what it holds, so each count it keeps is read whole here.
   */
  private readLinksIn(db: Database, blocks: Iterable<string>): void {
    const ids = JSON.stringify([...blocks])
    const content = new Set(
      statement(
        db,
        "SELECT DISTINCT l.target FROM block_links l JOIN blocks b ON b.id = l.source_id WHERE l.target IN (SELECT value FROM json_each(?)) " +
          "AND l.kind = 'id' AND l.source_kind = 'block' AND l.source_id NOT IN (SELECT block_id FROM trash) AND (b.kind IS NULL OR b.kind != ?)",
        { pluck: true },
      ).all(ids, CODE_KIND) as string[],
    )
    const query = new Set<string>()
    for (const r of statement(
      db,
      "SELECT l.target, q.query_json FROM block_links l JOIN block_search_queries q ON q.block_id = l.source_id " +
        "WHERE l.target IN (SELECT value FROM json_each(?)) AND l.source_kind = 'query'",
    ).all(ids) as Array<{ target: string; query_json: string }>) {
      const named = new Set<string>()
      collectQueryTargets(r.query_json, named)
      if (named.has(r.target)) query.add(r.target)
    }
    const trail = new Set<string>()
    for (const r of statement(
      db,
      'SELECT from_id, to_id FROM block_trails WHERE from_id IN (SELECT value FROM json_each(?)) OR to_id IN (SELECT value FROM json_each(?))',
    ).all(ids, ids) as Array<{ from_id: string | null; to_id: string | null }>) {
      if (r.from_id !== null) trail.add(r.from_id)
      if (r.to_id !== null) trail.add(r.to_id)
    }
    const values = new Map(
      (statement(
        db,
        // From the kept count (`value_fields`), as above.
        'SELECT node AS id, sum(count) AS n FROM value_fields WHERE node IN (SELECT value FROM json_each(?)) GROUP BY node',
      ).all(ids) as Array<{ id: string; n: number }>).map(r => [r.id, r.n]),
    )
    const sources = new Set(
      statement(
        db,
        'SELECT DISTINCT template_source_id FROM blocks WHERE template_source_id IN (SELECT value FROM json_each(?)) ' +
          'AND id NOT IN (SELECT block_id FROM trash)',
        { pluck: true },
      ).all(ids) as string[],
    )
    const exactly = (counts: Map<string, number>, id: string, n: number) => {
      if (n > 0) counts.set(id, n)
      else counts.delete(id)
    }
    for (const id of blocks) {
      exactly(this.contentCount, id, content.has(id) ? 1 : 0)
      exactly(this.queryCount, id, query.has(id) ? 1 : 0)
      exactly(this.trailCount, id, trail.has(id) ? 1 : 0)
      exactly(this.valueCount, id, values.get(id) ?? 0)
      exactly(this.sourceCount, id, sources.has(id) ? 1 : 0)
      this.syncLinked(id)
    }
  }

  /**
   * Rows copied out of the outline (Copy and Duplicate,
   * docs/plans/rows-on-the-clipboard.md; EA12b): the blocks under `roots`,
   * down to each child `asLink` puts in as a placement line, and the values
   * their drawers write, read as `loadFiles` reads a file's. A root that
   * goes in as a link is read for its line alone.
   */
  static loadRows(
    db: Database,
    roots: ReadonlyArray<{ id: string; whole: boolean }>,
    asLink: (blockId: string, parentId: string) => boolean,
  ): SerializeModel {
    const blocks = new Set<string>()
    const parents = new Set<string>()
    const childrenOf = statement(db, 'SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY position, rowid', { pluck: true })
    const stack: string[] = []
    for (const root of roots) {
      blocks.add(root.id)
      if (root.whole) stack.push(root.id)
    }
    while (stack.length > 0) {
      const id = present(stack.pop())
      if (parents.has(id)) continue
      parents.add(id)
      for (const child of childrenOf.all(id) as string[]) {
        blocks.add(child)
        // A child that is one of its own ancestors goes in as a link.
        if (!parents.has(child) && !asLink(child, id)) stack.push(child)
      }
    }
    // The values their drawers write: `ownLine` reads their rows and lists.
    for (const ref of statement(db, 'SELECT DISTINCT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
          'WHERE bp.block_id IN (SELECT value FROM json_each(?)) AND v.ref_block_id IS NOT NULL', { pluck: true })
      .all(JSON.stringify([...blocks])) as string[]) {
      blocks.add(ref)
      parents.add(ref)
    }
    return SerializeModel.loadFiles(db, { blocks, parents, reachable: new Set(), valueHeadings: new Map() })
  }

  /** The definitions the drawers of `holders` name, for what renders them again. */
  definitionsNamedBy(holders: Iterable<string>): Set<string> {
    const named = new Set<string>()
    for (const holder of holders) {
      for (const r of this.propRowsOf.get(holder) ?? []) if (r.propertyId !== null) named.add(r.propertyId)
      for (const id of this.hiddenOf.get(holder) ?? []) named.add(id)
      const view = this.viewOf.get(holder)
      if (view !== undefined) for (const id of viewFields(view)) named.add(id)
    }
    return named
  }

  private readAll(db: Database): void {
    for (const id of statement(db, 'SELECT id FROM blocks', { pluck: true }).all() as string[]) this.ids.add(id)
    for (const id of statement(db, 'SELECT block_id FROM trash', { pluck: true }).all() as string[]) this.trashed.add(id)
    this.readBlocks(db, false)
    this.readChildren(db, null)

    this.setGlobals(readGlobals(db))
    this.setValueHeadings()

    // Canonical placement, from one walk of what the writer reaches: a value written in full under its holder too (#1930).
    const reachable = new Set<string>()
    const stack = [ROOT_BLOCK_ID]
    while (stack.length > 0) {
      const id = present(stack.pop())
      if (reachable.has(id)) continue
      reachable.add(id)
      for (const child of [...(this.data.children.get(id) ?? []), ...(this.data.valueHeadings.get(id) ?? [])]) stack.push(child)
    }
    for (const id of this.placementsOf.keys()) this.setCanonical(id, reachable)
    for (const id of this.defIds) this.setCanonical(id, reachable)

    for (const holder of new Set([...this.propRowsOf.keys(), ...this.hiddenOf.keys(), ...this.viewOf.keys()])) {
      this.setDrawer(holder)
    }
  }

  // --- reads ----------------------------------------------------------------

  /** Rows, queries, tags, placements and field rows: all, or the scope's. */
  private readBlocks(db: Database, scoped: boolean): void {
    const where = (col: string) => (scoped ? ` AND ${col} IN (SELECT id FROM ${SCOPE})` : '')

    for (const r of statement(
      db,
      'SELECT id, content, created_at, updated_at, kind, template_tag, template_source_id, note, task_state, closed_at, planning, last_repeat, code_header, clip_place, clip_document, aliases, origin, changed_by, made_at, geo, radius, place_quiet, role, icon, cover FROM blocks ' +
        `WHERE ${this.withTrashed ? '1' : 'id NOT IN (SELECT block_id FROM trash)'}${where('id')}`,
    ).all() as RowRecord[]) {
      this.addRow(r)
    }

    for (const r of statement(db, `SELECT block_id, query_json FROM block_search_queries WHERE 1${where('block_id')}`).all() as Array<{ block_id: string; query_json: string }>) {
      this.addQuery(r.block_id, r.query_json)
    }

    for (const r of statement(db, `SELECT block_id, from_id, from_label, to_id, to_label FROM block_trails WHERE 1${where('block_id')}`).all() as TrailRecordRow[]) {
      this.addTrail(r)
    }

    // A built row's keys (docs/plans/built-text.md, D5).
    for (const [id, keys] of readBuiltRowKeys(db, scoped)) this.data.builtRows.set(id, keys)

    // Tags, already ascending so the writer's suffix order is fixed.
    for (const r of statement(db, `SELECT block_id, tag FROM block_tags WHERE implied = 0${where('block_id')} ORDER BY block_id, tag ASC`).all() as Array<{ block_id: string; tag: string }>) {
      const list = this.data.tags.get(r.block_id)
      if (list) list.push(r.tag)
      else this.data.tags.set(r.block_id, [r.tag])
    }

    for (const r of statement(
      db,
      'SELECT block_id, parent_id, rowid AS rowid, is_reference FROM placements ' +
        `WHERE parent_id IS NOT NULL${where('block_id')} ORDER BY rowid ASC`,
    ).all() as Array<{ block_id: string; parent_id: string; rowid: number; is_reference: number | null }>) {
      const fact: PlacementFact = { parent: r.parent_id, rowid: r.rowid, isReference: r.is_reference === 1 }
      const list = this.placementsOf.get(r.block_id)
      if (list) list.push(fact)
      else this.placementsOf.set(r.block_id, [fact])
      // Which placements are references, so a non-canonical one picks `ref:`
      // over `id:`. Losing this collapses the categorization-vs-reference
      // distinction on the next load. A trashed block's count too: the trash
      // file writes its line under a trashed row (#1815).
      if (fact.isReference) {
        this.data.referencePlacements.add(placementKey(r.block_id, r.parent_id))
      }
    }

    // Field rows and their values. A row's order is its creation, then its
    // insertion: a load stamps every row with one time.
    const rows = statement(
      db,
      `SELECT bp.block_id, bp.id, bp.key, bp.property_id FROM block_properties bp WHERE 1${where('bp.block_id')} ` +
        'ORDER BY bp.block_id, bp.created_at ASC, bp.rowid ASC',
    ).all() as Array<{ block_id: string; id: string; key: string; property_id: string | null }>
    const byRow = new Map<string, PropRowFact>()
    for (const r of rows) {
      const fact: PropRowFact = { id: r.id, key: r.key, propertyId: r.property_id, values: [] }
      byRow.set(r.id, fact)
      const list = this.propRowsOf.get(r.block_id)
      if (list) list.push(fact)
      else this.propRowsOf.set(r.block_id, [fact])
    }
    // A label that follows its node is written as the node's name, read
    // here whatever file holds the node (EA15b part 2): the name the labels
    // still read while a rename's typing defers them (`deferredLabelsFrom`),
    // as the document reads it.
    const values = statement(
      db,
      "SELECT v.property_id, v.value, v.ref_block_id, CASE WHEN v.value = '' THEN vb.content END AS content, vb.kind, v.value IS NOT vb.content AS own " +
        'FROM block_property_values v LEFT JOIN blocks vb ON vb.id = v.ref_block_id ' +
        (scoped ? `JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id IN (SELECT id FROM ${SCOPE}) ` : '') +
        'ORDER BY v.property_id, v.position ASC, v.rowid ASC',
    ).all() as Array<{ property_id: string; value: string; ref_block_id: string | null; content: string | null; kind: string | null; own: number }>
    for (const v of values) {
      const content = v.content !== null && v.ref_block_id !== null ? (deferredLabelsFrom(db, v.ref_block_id) ?? v.content) : v.content
      const label = writtenLabel(v.value, v.ref_block_id, content, v.kind)
      // A label of its own, which a node written in full keeps on its drawer: not its node's text, as a Date's is.
      byRow.get(v.property_id)?.values.push(v.value !== '' && v.ref_block_id !== null && v.own === 1 ? [label, v.ref_block_id, v.value] : [label, v.ref_block_id])
    }
    for (const r of rows) this.addPropRow(r.block_id, present(byRow.get(r.id)))

    // The tag fields hidden on each block (P3). Their keys are the
    // definitions' drawer keys, so a rename moves them as it moves a value's.
    for (const r of statement(
      db,
      `SELECT block_id, property_id FROM block_hidden_fields WHERE 1${where('block_id')} ` +
        'ORDER BY block_id, created_at ASC, rowid ASC',
    ).all() as Array<{ block_id: string; property_id: string }>) {
      const list = this.hiddenOf.get(r.block_id)
      if (list) list.push(r.property_id)
      else this.hiddenOf.set(r.block_id, [r.property_id])
    }

    // The Template rows taken out of each block, as links with each row's
    // text at this save (docs/plans/template-rows-you-delete.md). A row in
    // the trash is still named: its block is in the index until the trash
    // is emptied, and its decline goes then.
    for (const r of statement(
      db,
      'SELECT d.block_id, d.source_id, b.content FROM block_template_declines d JOIN blocks b ON b.id = d.source_id ' +
        `WHERE 1${where('d.block_id')} ORDER BY d.block_id, d.created_at ASC, d.rowid ASC`,
    ).all() as Array<{ block_id: string; source_id: string; content: string }>) {
      const label = flattenOrgLabel(r.content).trim()
      const link = label === '' ? `[[id:${r.source_id}]]` : formatOrgLink(r.source_id, label)
      const list = this.data.templateDeleted.get(r.block_id)
      if (list) list.push(link)
      else this.data.templateDeleted.set(r.block_id, [link])
    }

    // Each list's view (V1). Its fields are named by their drawer keys, so
    // a rename moves them as it moves a value's.
    for (const r of statement(
      db,
      'SELECT block_id, sort_by, sort_property_id, sort_desc, group_property_id, hide_done, show_fields, show_path, where_query, layout, card_picture, card_picture_property_id FROM block_views ' +
        `WHERE 1${where('block_id')}`,
    ).all() as ViewRow[]) {
      const fact: ViewFact = {
        sortBy: r.sort_by,
        sortPropertyId: r.sort_property_id,
        sortDesc: r.sort_desc === 1,
        groupPropertyId: r.group_property_id,
        hideDone: r.hide_done === 1,
        showFields: readShowFields(r.show_fields),
        showPath: r.show_path === 1,
        where: r.where_query,
        layout: r.layout,
        ...storedCardPicture(r.card_picture, r.card_picture_property_id),
      }
      this.viewOf.set(r.block_id, fact)
    }
  }

  /**
   * Child lists in position order: all, or the given parents'. `position` is
   * a fractional-index TEXT key compared BYTE-wise by SQLite, which is what
   * makes a9 sort before b00.
   */
  private readChildren(db: Database, parents: Set<string> | null): void {
    const lists = new Map<string, string[]>()
    for (const r of statement(
      db,
      'SELECT p.parent_id, p.block_id FROM placements p ' +
        `WHERE ${this.withTrashed ? '1' : 'p.block_id NOT IN (SELECT block_id FROM trash)'} AND p.parent_id IS NOT NULL` +
        (parents === null ? '' : ` AND p.parent_id IN (SELECT id FROM ${SCOPE_PARENTS})`) +
        ' ORDER BY p.parent_id, p.position ASC, p.rowid ASC',
    ).all() as Array<{ parent_id: string; block_id: string }>) {
      const list = lists.get(r.parent_id)
      if (list) list.push(r.block_id)
      else lists.set(r.parent_id, [r.block_id])
    }
    if (parents === null) {
      for (const [parent, list] of lists) this.data.children.set(parent, list)
      return
    }
    for (const parent of parents) {
      const list = lists.get(parent)
      if (list === undefined) this.data.children.delete(parent)
      else this.data.children.set(parent, list)
    }
  }

  // --- contributions --------------------------------------------------------

  private addRow(r: RowRecord): void {
    const d = this.data
    this.rows.set(r.id, {
      content: r.content,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      kind: r.kind,
      templateTag: r.template_tag,
      templateSource: r.template_source_id,
      note: r.note,
      taskState: r.task_state,
      closedAt: r.closed_at,
      planning: r.planning,
      lastRepeat: r.last_repeat,
      codeHeader: r.code_header,
      clipPlace: r.clip_place,
      clipDocument: r.clip_document,
      aliases: r.aliases,
    })
    d.blocks.set(r.id, [r.content, r.created_at, r.updated_at] as const)
    // Its other names (docs/plans/other-names.md).
    const aliases = readNames(r.aliases)
    if (aliases.length > 0) d.aliases.set(r.id, aliases)
    if (r.kind !== null && r.kind !== '') d.blockKinds.set(r.id, r.kind)
    const isCode = r.kind === CODE_KIND
    if (isCode && r.code_header !== null && r.code_header !== '') d.codeHeaders.set(r.id, r.code_header)
    // A clipping's place (MD2), and the PDF a block names (MD2b).
    if (r.kind === QUOTE_KIND && r.clip_place !== null && r.clip_place !== '') d.clipPlaces.set(r.id, r.clip_place)
    if (r.clip_document !== null && r.clip_document !== '') d.clipDocuments.set(r.id, r.clip_document)
    // Where it came from (docs/plans/mcp-and-api.md).
    if ((r.origin !== null && r.origin !== '') || (r.changed_by !== null && r.changed_by !== '')) {
      d.origins.set(r.id, { origin: r.origin || null, changedBy: r.changed_by || null })
    }
    // Where it was made, and a place's own lines (docs/plans/where-made.md).
    if ((r.made_at !== null && r.made_at !== '') || (r.geo !== null && r.geo !== '') || r.radius !== null || r.place_quiet === 1) {
      d.places.set(r.id, { madeAt: r.made_at || null, geo: r.geo || null, radius: r.radius, quiet: r.place_quiet === 1 })
    }
    // What Aleph uses a tag or a field for (CLAUDE.md, rule 12).
    if (r.role !== null && r.role !== '') present(d.roles).set(r.id, r.role)
    // Its icon and its cover (docs/plans/page-icons-and-covers.md).
    if (r.icon !== null || r.cover !== null) present(d.looks).set(r.id, { icon: r.icon, cover: r.cover })
    if (r.note !== '') d.notes.set(r.id, r.note)
    if (r.task_state === 'todo' || r.task_state === 'done') d.taskStates.set(r.id, r.task_state)
    if (r.task_state === 'done' && r.closed_at !== null) d.closedAt.set(r.id, r.closed_at)
    if (r.planning !== null && r.planning !== '') d.planning.set(r.id, r.planning)
    if (r.last_repeat !== null) d.lastRepeat.set(r.id, r.last_repeat)
    if (r.template_tag !== null && r.template_tag !== '') d.templateTags.set(r.id, r.template_tag)
    if (r.template_source_id !== null && r.template_source_id !== '') {
      d.templateSources.set(r.id, r.template_source_id)
      // A source is a heading of its own, never a value's line (`ownLine`).
      bump(this.sourceCount, r.template_source_id, 1)
    }
    // Linked ids, scanned from content in memory, no extra query. A code
    // block's code holds no links (C3).
    const targets = new Set<string>()
    if (!isCode) collectLinkedIds(r.content, targets)
    if (targets.size > 0) {
      this.outContent.set(r.id, [...targets])
      for (const t of targets) {
        bump(this.contentCount, t, 1)
        this.syncLinked(t)
      }
    }
  }

  // A saved search's targets are links too: a relation's target and a clause
  // value that names a block. Without a drawer such a block came back under
  // a fresh id and the clause found nothing.
  private addQuery(blockId: string, json: string): void {
    this.data.blockSearchQueries.set(blockId, json)
    const targets = new Set<string>()
    collectQueryTargets(json, targets)
    if (targets.size === 0) return
    this.outQuery.set(blockId, [...targets])
    for (const t of targets) {
      bump(this.queryCount, t, 1)
      this.syncLinked(t)
    }
  }

  // A trail's question (TQ3): its ends are links, so their blocks count as
  // linked, as a query's targets do.
  private addTrail(r: TrailRecordRow): void {
    this.data.trails.set(r.block_id, { from: formatTrailEnd(r.from_id, r.from_label), to: formatTrailEnd(r.to_id, r.to_label) })
    const targets = [...new Set([r.from_id, r.to_id].filter((id): id is string => id !== null))]
    if (targets.length === 0) return
    this.outTrail.set(r.block_id, targets)
    for (const t of targets) {
      bump(this.trailCount, t, 1)
      this.syncLinked(t)
    }
  }

  // Every ref target also counts as linked, with no trash filter: a value on
  // a trashed block still keeps its target alive.
  private addPropRow(holder: string, row: PropRowFact): void {
    for (const [, ref] of row.values) {
      if (ref === null) continue
      bump(this.valueCount, ref, 1)
      bumpPair(this.refHolders, ref, holder, 1)
      this.syncLinked(ref)
    }
  }

  /** Every id reachable from an inline `[[id:` link, a query or a ref value. */
  private syncLinked(id: string): void {
    if (this.contentCount.has(id) || this.queryCount.has(id) || this.trailCount.has(id) || this.valueCount.has(id)) this.data.linkedIds.add(id)
    else this.data.linkedIds.delete(id)
  }

  // --- derived --------------------------------------------------------------

  /**
   * Canonical placement: for a block with more than one placement, one
   * renders full content and the rest emit a one-line link. Only placements
   * the writer will reach count: under a parent reachable from Root (a
   * trashed block is never a child, so its subtree is not reached). Counting
   * a placement under a trashed parent, and picking it, wrote the heading
   * nowhere: the clone came back from the next load as a bare label with no
   * children.
   *
   * Among the reachable ones, a node's Library entry wins: the Library is
   * its home, and every other placement is a clone
   * (docs/plans/library-home-clones.md, D1, 2026-09-27; this reverses O7's
   * "keeps its full heading where the user put it"). With no Library entry,
   * the EARLIEST-inserted (lowest rowid) wins, which is the one that came
   * first in the file, and a pin only when nothing else is reached: a pin
   * is a bare link line (EA13d; a pin made before a clone, with the row's
   * first place gone, wrote the heading in Favorites, and a load put the
   * clone first, so the save after it moved the heading). The Library rule also keeps a save stable: the
   * earliest-inserted rule alone moved a heading on the next load when
   * filing added the Library entry after the node's own placement, since
   * the Library comes earlier in the file.
   *
   * A definition is written in full under Properties whatever its
   * placements say, so every other placement of it has to be a link. Left to
   * the earliest-rowid rule, a definition whose Properties row was removed
   * would be written in full twice, with the same :ID:.
   */
  private setCanonical(id: string, reachable: ReadonlySet<string>): void {
    const map = this.data.clonedCanonical
    if (this.defIds.has(id)) {
      map.set(id, PROPERTIES_BLOCK_ID)
      return
    }
    const parents: string[] = []
    if (!this.trashed.has(id)) {
      for (const p of this.placementsOf.get(id) ?? []) {
        if (reachable.has(p.parent)) parents.push(p.parent)
      }
    }
    // Only multi-placed blocks are clones; a single-placement block renders
    // in full where it sits.
    if (parents.length > 1) map.set(id, parents.includes(LIBRARY_BLOCK_ID) ? LIBRARY_BLOCK_ID : (parents.find(p => p !== FAVORITES_BLOCK_ID) ?? present(parents[0])))
    else map.delete(id)
  }

  /**
   * A value whose block holds text beside a pill is written on its line,
   * whole: `:director: Directed by [[id:X][Chen Ka-wing]]` (O5). The block
   * has no heading to carry that content, and a Library placement would
   * count as a second rendering and turn the cell into a pill. So only when
   * the line says everything the block holds: no placement, children, tags,
   * properties or kind, one value pointing at it, nothing linking to it, and
   * content the parser reads back as one whole value. Anything else keeps
   * its id link, whose label resurrects it at the next load — except that a
   * label flattens links, so a draft holding a `[[file:…]]` attachment
   * (docs/plans/attachments.md, decided 2026-10-02: an image value stays a
   * literal) must write its own line too, or the link dies with the label.
   * And a Date value's block, whose text is its Org timestamp, writes the
   * stamp bare, for Emacs's agenda to read (docs/plans/datetime.md, DT1).
   * A web link with a label of its own (`[[https://…][label]]`) is the
   * attachment's case: its label alone lost the address (2026-11-17).
   */
  private ownLine(refId: string): string | null {
    const d = this.data
    const content = this.rows.get(refId)?.content
    if (content === undefined || content.includes('\n')) return null
    if (!content.includes('[[id:') && !content.includes('[[file:') && !WEB_LINK_IN.test(content) && parseOrgDate(content) === null) return null
    const placed = (this.placementsOf.get(refId)?.length ?? 0) > 0
    const holds = this.propRowsOf.get(refId)?.some(r => r.values.length > 0) ?? false
    if (placed || d.children.has(refId) || d.tags.has(refId) || holds) return null
    if (d.blockKinds.has(refId) || d.templateTags.has(refId) || d.templateSources.has(refId)) return null
    if (this.sourceCount.has(refId) || this.contentCount.has(refId) || d.notes.has(refId)) return null
    if ((this.valueCount.get(refId) ?? 0) !== 1) return null
    const line = content.trim()
    const read = parsePropertyValues(line)
    return read.length === 1 && read[0]?.[1] === null && read[0][0] === line ? line : null
  }

  /**
   * The block's properties that hold values, for its Properties outline
   * (docs/plans/fields-as-rows.md): one entry per property, its values in
   * order, each with its line (`ownLine`, or a link with its label, or its
   * text). A property row with no values contributes nothing at all. And
   * the block's hidden marks, as `:HIDDEN:`.
   */
  private setDrawer(holder: string): void {
    const g = present(this.globals)
    const properties: PropertyValues[] = []
    for (const r of this.propRowsOf.get(holder) ?? []) {
      if (r.values.length === 0) continue
      // A field naming a definition a file holds writes its link (`[[id:<definition>][name]]`, leaner-files.md): a live
      // one's name from the definition, one in the trash (which the trash file holds) by the row's key, its name, and a
      // load binds it again (#1366). Any other row is an ad-hoc key, written verbatim as its title, no slug, no check: a
      // link to a definition neither file holds (one deleted for good) would load keyed `prop@<id>` (backlog #1384).
      const values = r.values.map(([value, refId, own]): readonly [string, string | null, string?] => {
        const line = refId !== null ? this.ownLine(refId) : null
        if (line !== null) return [line, refId]
        if (refId === null) return [value, null]
        const link = `[[id:${refId}][${escapeOrgLabel(value)}]]`
        return own !== undefined ? [link, refId, own] : [link, refId]
      })
      if (r.propertyId !== null && (g.propDefNames.has(r.propertyId) || g.trashedDefIds.has(r.propertyId))) properties.push({ property: r.propertyId, name: g.propDefNames.get(r.propertyId) ?? r.key, values })
      else properties.push({ property: null, name: r.key, values })
    }
    if (properties.length > 0) this.data.propertyValues.set(holder, properties)
    else this.data.propertyValues.delete(holder)

    // `:HIDDEN:`, each field by `fieldKey`: one in the trash by its id (backlog #1376).
    const hidden = (this.hiddenOf.get(holder) ?? []).flatMap(id => this.fieldKey(g, id) ?? [])
    if (hidden.length > 0) this.data.hiddenFields.set(holder, hidden)
    else this.data.hiddenFields.delete(holder)

    // The view's lines (V1), each field by `fieldKey`. A field gone for good
    // names nothing, so its sort or group isn't written.
    const view = this.viewOf.get(holder)
    const lines = view === undefined ? null : viewDrawerValues(view, id => this.fieldKey(g, id))
    if (lines !== null) this.data.views.set(holder, lines)
    else this.data.views.delete(holder)
  }

  /** A hidden mark's or a view's key for a field: a live one's drawer key, one in the trash's `prop@<id>` (#1376), none for one gone. */
  private fieldKey(g: Globals, id: string): string | null {
    const name = g.propDefNames.get(id)
    return name !== undefined ? propertyDrawerKey(id, name, g.slugIndex) : g.trashedDefIds.has(id) ? `prop@${id}` : null
  }

  /**
   * The values each holder writes in full (docs/plans/fields-as-rows.md,
   * decisions 2 and 8): a value block with no place of its own is its
   * heading in the Properties outline of its first live holder (by id), its
   * rows under it; every other holder writes its line. Worked out whole, at
   * a full read.
   */
  private setValueHeadings(): void {
    const next = new Map<string, string[]>()
    for (const [ref, holders] of this.refHolders) {
      if (!this.rows.has(ref)) continue
      if ((this.placementsOf.get(ref)?.length ?? 0) > 0) continue
      const holder = [...holders.keys()].filter(h => this.rows.has(h) && h !== ref).sort()[0]
      if (holder === undefined) continue
      const list = next.get(holder)
      if (list) list.push(ref)
      else next.set(holder, [ref])
    }
    for (const list of next.values()) list.sort()
    this.data.valueHeadings = next
  }

  // --- globals --------------------------------------------------------------

  private setGlobals(g: Globals): void {
    this.globals = g
    this.defIds = new Set(g.propDefs.map(d => d.id))
    const d = this.data
    d.propDefs = g.propDefs
    d.tagProps = g.tagProps
    d.requiredByContainer = g.requiredByContainer
    d.tagColors = g.tagColors
    d.tagExtends = g.tagExtends
    d.tagTasks = g.tagTasks
    d.tagClippings = g.tagClippings
    d.tagChildren = g.tagChildren
    d.tagTextFormulas = g.tagTextFormulas
    d.preamble = g.preamble
    d.zone = g.zone
  }
}

/**
 * The blocks whose own lines read a global part that changed between two
 * reads of them (EA15b, a save by heading): a definition's heading, a
 * Fields container's Required line, and a tag's heading, whose `:EXTENDS:`,
 * `:CHILDREN:` and task lines name other blocks by their text. The holders
 * a definition's new drawer key moves are the writer's to find
 * (`touchedFiles`).
 */
export function globalsChanged(before: Globals, after: Globals): Set<string> {
  const dirty = new Set<string>()
  const diff = <V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>) => {
    for (const id of new Set([...a.keys(), ...b.keys()])) if (!sameJson(a.get(id), b.get(id))) dirty.add(id)
  }
  diff(new Map(before.propDefs.map(d => [d.id, d])), new Map(after.propDefs.map(d => [d.id, d])))
  diff(before.requiredByContainer, after.requiredByContainer)
  diff(before.tagColors, after.tagColors)
  diff(before.tagExtends, after.tagExtends)
  diff(before.tagChildren, after.tagChildren)
  diff(before.tagTasks, after.tagTasks)
  for (const set of ['tagClippings', 'tagTextFormulas'] as const) {
    for (const id of new Set([...before[set], ...after[set]])) if (before[set].has(id) !== after[set].has(id)) dirty.add(id)
  }
  return dirty
}

function fillScope(db: Database, table: string, ids: Iterable<string>): void {
  const name = quoteIdent(table)
  db.exec(`CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY)`)
  db.exec(`DELETE FROM ${name}`)
  statement(db, `INSERT OR IGNORE INTO ${name} (id) SELECT value FROM json_each(?)`).run(JSON.stringify([...ids]))
}

/** The tags or definitions a read takes: the live ones, or the trashed ones in the scope table (EA4). */
type Which = 'live' | 'trashed in scope'

/** `col` among the blocks `which` takes. */
function among(col: string, which: Which): string {
  return which === 'live'
    ? `${col} NOT IN (SELECT block_id FROM trash)`
    : `${col} IN (SELECT id FROM ${SCOPE}) AND ${col} IN (SELECT block_id FROM trash)`
}

/** The property definitions `which` takes, as the writer declares them. */
function readPropertyDefs(db: Database, which: Which): PropertyDef[] {
  const defs = readPropertyDefRows(db, which)
  if (defs.length === 0) return defs
  // Each one's heading and switch per tag (docs/plans/inverse-by-tag.md),
  // by the tag's name.
  const rows = statement(
    db,
    'SELECT s.property_id AS property_id, s.tag AS tag, s.inverse_name AS inverse_name, s.part_of AS part_of ' +
      'FROM tag_field_settings s WHERE s.property_id IN (SELECT value FROM json_each(?)) ' +
      'ORDER BY s.property_id, s.position',
  ).all(JSON.stringify(defs.map(d => d.id))) as Array<{ property_id: string; tag: string; inverse_name: string | null; part_of: number | null }>
  if (rows.length === 0) return defs
  const byDef = new Map<string, typeof rows>()
  for (const r of rows) {
    const list = byDef.get(r.property_id)
    if (list === undefined) byDef.set(r.property_id, [r])
    else list.push(r)
  }
  return defs.map(d => {
    const own = byDef.get(d.id)
    if (own === undefined) return d
    return {
      ...d,
      inverseFor: own.filter(r => r.inverse_name !== null).map(r => ({ tag: r.tag, name: present(r.inverse_name) })),
      partOfFor: own.filter(r => r.part_of !== null).map(r => ({ tag: r.tag, partOf: r.part_of !== 0 })),
    }
  })
}

function readPropertyDefRows(db: Database, which: Which): PropertyDef[] {
  // Property definitions, trashed ones excluded: the loader un-trashes any
  // block present in the file, so writing one resurrects it. The order here
  // is only the fallback for a definition with no Properties placement; the
  // anchor's placements order the rest. The trash file writes a trashed one (EA4).
  return (
    statement(
      db,
      'SELECT pd.id AS id, b.content AS name, pd.type AS type, pd.multi AS multi, ' +
        'pd.values_mode AS values_mode, pd.suggest_saved AS suggest_saved, ' +
        'pd.default_value AS default_value, pd.set_by AS set_by, pd.inverse_name AS inverse_name, pd.part_of AS part_of, pd.from_parent AS from_parent, pd.date_show AS date_show, ' +
        'b.created_at AS created_at, MAX(b.updated_at, pd.updated_at) AS updated_at ' +
        'FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id ' +
        `WHERE ${among('pd.id', which)} ` +
        // A nameless definition nothing uses is a row the user has not
        // typed into yet; written, it would load back as a nameless
        // property. One that IS used — bound in a Fields container, holding
        // options, carrying values — is kept, or those would dangle.
        "AND NOT (TRIM(b.content) = '' " +
        'AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = pd.id AND p.parent_id != ?) ' +
        'AND NOT EXISTS (SELECT 1 FROM placements c WHERE c.parent_id = pd.id) ' +
        'AND NOT EXISTS (SELECT 1 FROM block_properties bp WHERE bp.property_id = pd.id)) ' +
        'ORDER BY b.created_at ASC',
    ).all(PROPERTIES_BLOCK_ID) as Array<{
      id: string
      name: string
      type: string
      multi: number
      values_mode: string
      suggest_saved: number
      default_value: string | null
      set_by: string | null
      inverse_name: string | null
      part_of: number
      from_parent: number
      date_show: string
      created_at: number
      updated_at: number
    }>
  ).map(r => ({
    id: r.id,
    name: r.name,
    type: r.type,
    multi: r.multi !== 0,
    valuesMode: r.values_mode,
    suggestSaved: r.suggest_saved !== 0,
    defaultValue: r.default_value,
    setBy: r.set_by,
    inverseName: r.inverse_name,
    partOf: r.part_of !== 0,
    fromParent: r.from_parent !== 0,
    dateShow: r.date_show === 'day' || r.date_show === 'time' ? r.date_show : 'both',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }))
}

/** Each tag's own settings, on the tags `which` takes: its colour, task setting, clippings and child tag. */
function readTagSettings(
  db: Database,
  which: Which,
): Pick<Globals, 'tagColors' | 'tagTasks' | 'tagClippings' | 'tagChildren' | 'tagTextFormulas'> {
  // Tag colours (docs/plans/tag-colours.md): a trashed tag keeps its row,
  // which the org file leaves out and the trash file writes (EA4); a blank
  // row has no heading to carry one.
  const tagColors = new Map<string, string>()
  for (const r of statement(db, 'SELECT c.tag_id AS tag_id, c.color AS color FROM tag_colors c ' +
        'JOIN placements p ON p.block_id = c.tag_id ' +
        'JOIN blocks b ON b.id = c.tag_id ' +
        "WHERE p.parent_id = ? AND b.content != '' " +
        `AND ${among('b.id', which)}`)
    .all(TAGS_BLOCK_ID) as Array<{ tag_id: string; color: string }>) {
    if (isTagColorValue(r.color)) tagColors.set(r.tag_id, r.color)
  }

  // Each tag's task setting (docs/plans/t9-tag-driven-tasks.md), its field
  // and options as links with their names at this save. A link to a block
  // that is gone is left out.
  const tagTasks = new Map<string, { mode: string; field: string | null; done: string | null; todo: string | null }>()
  const liveContent = statement(db, 'SELECT content FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)', { pluck: true })
  const link = (id: string | null): string | null => {
    if (id === null) return null
    const label = liveContent.get(id) as string | undefined
    return label === undefined ? null : formatOrgLink(id, label)
  }
  for (const r of statement(db, 'SELECT t.tag_id AS tag_id, t.mode AS mode, t.field_id AS field_id, t.done_id AS done_id, t.todo_id AS todo_id ' +
        'FROM tag_tasks t JOIN placements p ON p.block_id = t.tag_id ' +
        `WHERE p.parent_id = ? AND ${among('t.tag_id', which)}`)
    .all(TAGS_BLOCK_ID) as Array<{ tag_id: string; mode: string; field_id: string | null; done_id: string | null; todo_id: string | null }>) {
    // Done and Not done are options of the field: with the field gone (its
    // definition in the trash, kept in the index for undo), the file names
    // neither, so the first save writes what a load of it reads back.
    const field = link(r.field_id)
    tagTasks.set(r.tag_id, {
      mode: r.mode,
      field,
      done: field === null ? null : link(r.done_id),
      todo: field === null ? null : link(r.todo_id),
    })
  }

  // The tag that joins every new clipping (Settings › PDFs).
  const tagClippings = new Set(
    statement(
      db,
      'SELECT t.tag_id FROM tag_clippings t JOIN placements p ON p.block_id = t.tag_id ' +
        `WHERE p.parent_id = ? AND ${among('t.tag_id', which)}`,
      { pluck: true },
    ).all(TAGS_BLOCK_ID) as string[],
  )

  // The tag each tag's new children take (Properties & tags), by its name at
  // this save.
  const tagChildren = new Map(
    (
      statement(
        db,
        'SELECT c.tag_id AS tagId, child.content AS name FROM tag_children c ' +
          'JOIN blocks child ON child.id = c.child_id JOIN placements p ON p.block_id = c.tag_id ' +
          "WHERE p.parent_id = ? AND child.content != '' " +
          `AND ${among('c.tag_id', which)} AND c.child_id NOT IN (SELECT block_id FROM trash)`,
      ).all(TAGS_BLOCK_ID) as Array<{ tagId: string; name: string }>
    ).map((r) => [r.tagId, r.name] as const),
  )

  // The tags whose formula builds their rows' text (docs/plans/built-text.md, D1).
  const formulas = `SELECT t.tag_id FROM tag_text_formulas t JOIN placements p ON p.block_id = t.tag_id WHERE p.parent_id = ? AND ${among('t.tag_id', which)}`
  const tagTextFormulas = new Set(statement(db, formulas, { pluck: true }).all(TAGS_BLOCK_ID) as string[])

  return { tagColors, tagTasks, tagClippings, tagChildren, tagTextFormulas }
}

/** Definitions, tag bindings and settings, Required marks and the preamble. */
export function readGlobals(db: Database): Globals {
  const propDefs = readPropertyDefs(db, 'live')
  const propDefNames = new Map(propDefs.map(d => [d.id, d.name]))
  const slugIndex = buildPropertySlugIndex(propDefs.map(d => ({ id: d.id, name: d.name })))

  // Tag bindings, grouped into runs by change-of-tag. `position ASC` is the
  // schema's column order as the user arranged it.
  const tagProps: Array<readonly [string, Array<readonly [string, string]>]> = []
  let currentTag: string | null = null
  for (const r of statement(db, 'SELECT tp.tag AS tag, tp.property_id AS property_id, b.content AS name ' +
        'FROM tag_properties tp JOIN blocks b ON b.id = tp.property_id ' +
        'ORDER BY tp.tag ASC, tp.position ASC')
    .all() as Array<{ tag: string; property_id: string; name: string }>) {
    if (currentTag !== r.tag) {
      currentTag = r.tag
      tagProps.push([r.tag, [[r.property_id, r.name] as const]] as const)
    } else {
      present(tagProps[tagProps.length - 1])[1].push([r.property_id, r.name] as const)
    }
  }

  // `required` per Fields container. Resolved from the tag NAME the table
  // keys on to the container block that now holds the bindings, because the
  // writer emits the drawer key on the container. Each field is named by the
  // key its values carry in a drawer (`rating`), so the line reads in Emacs;
  // a definition the index doesn't know keeps its id.
  const requiredByContainer = new Map<string, string[]>()
  for (const r of statement(db, 'SELECT fields.id AS container_id, tp.property_id AS property_id ' +
        'FROM tag_properties tp ' +
        'JOIN placements tagp ON tagp.parent_id = ? ' +
        'JOIN blocks tagb ON tagb.id = tagp.block_id AND tagb.content = tp.tag ' +
        'JOIN placements fp ON fp.parent_id = tagb.id ' +
        'JOIN blocks fields ON fields.id = fp.block_id AND fields.kind = ? ' +
        'WHERE tp.required = 1 ORDER BY tp.position ASC')
    .all(TAGS_BLOCK_ID, FIELDS_KIND) as Array<{ container_id: string; property_id: string }>) {
    const name = propDefNames.get(r.property_id)
    const key = name === undefined ? r.property_id : propertyDrawerKey(r.property_id, name, slugIndex)
    const list = requiredByContainer.get(r.container_id)
    if (list) list.push(key)
    else requiredByContainer.set(r.container_id, [key])
  }

  // The tags each tag extends (docs/plans/t7-tag-inheritance.md), by their
  // names at this save, in the tag's order. A trashed or blank parent is left
  // out, so deleting a tag takes it out of every `:EXTENDS:` that named it;
  // the link stays in the index for undo.
  const tagExtends = new Map<string, string[]>()
  for (const r of statement(db, 'SELECT e.tag_id AS tag_id, b.content AS name FROM tag_extends e ' +
        'JOIN blocks b ON b.id = e.parent_id ' +
        'JOIN placements p ON p.block_id = e.parent_id ' +
        "WHERE p.parent_id = ? AND b.content != '' " +
        'AND e.parent_id NOT IN (SELECT block_id FROM trash) ' +
        'ORDER BY e.tag_id, e.position ASC')
    .all(TAGS_BLOCK_ID) as Array<{ tag_id: string; name: string }>) {
    const list = tagExtends.get(r.tag_id)
    if (list) list.push(r.name)
    else tagExtends.set(r.tag_id, [r.name])
  }

  const { tagColors, tagTasks, tagClippings, tagChildren, tagTextFormulas } = readTagSettings(db, 'live')

  return {
    propDefs,
    propDefNames,
    trashedDefIds: new Set(statement(db, 'SELECT pd.id FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id WHERE pd.id IN (SELECT block_id FROM trash)', { pluck: true }).all() as string[]),
    slugIndex,
    tagProps,
    requiredByContainer,
    tagColors,
    tagExtends,
    tagTasks,
    tagClippings,
    tagChildren,
    tagTextFormulas,
    preamble: (statement(db, 'SELECT text FROM org_preamble WHERE id = 1').get() as { text: string } | undefined)?.text ?? '',
    zone: readIndexZone(db),
  }
}

export function loadSerializeData(db: Database): SerializeData {
  return SerializeModel.load(db).data
}
