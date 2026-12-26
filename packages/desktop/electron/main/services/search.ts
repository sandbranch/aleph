// Search-node services. Implements the kind discriminator for blocks,
// storage of the per-block filter AST, and the AST→SQL translator that
// turns a filter into a list of `BlockWithPlacement` rows for the
// outliner to render as children of the search node.

import type { BlockWithPlacement, FilterNode, PropertyOp, PropertyValueCount, SearchQuery, SearchRelation, SemanticHit, ShapeFilter, TaskFilterState, TypedValue } from '@aleph/shared'
import { holderPartOfSql } from './tag-field-settings.js'
import { ANCHOR_BLOCK_IDS, CODE_KIND, QUOTE_KIND, CONTAINER_KINDS, CONTENT_KIND_FILTERS, DEFAULT_SEARCH_LIMIT, KIND_FILTERS, MEANING_DEFAULT_COUNT, BARE_KEY_ID, TAGS_BLOCK_ID, THIS_DAY, holdsMeaningClause, meaningUnderNot, foldValueText, tagFilterParts, typedWords, present, now as clockNow, nowDate } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID } from '@aleph/org'
import { AppError, toBlock, toPlacement, type Ctx } from './context.js'
import { inLine } from './write-line.js'
import { VALUE_IS_FILLED_SQL } from './filled-values.js'
import { completeRows, tagsCsvSql } from './complete-rows.js'
import { buildAncestorPaths, pathParentId } from './ancestor-paths.js'
import { inOrderQuery, matchQuery } from './search-match.js'
import { codeAsLine, notCode } from './code-blocks.js'
import { DATE_END_MOMENT_SQL, DATE_FIRST_DAY_SQL, DATE_HOLDERS_ON_DAY_SQL, DATE_LAST_DAY_SQL, DATE_START_MOMENT_SQL, clauseDay } from './date-values.js'
import { getBlockView, placeInView } from './views.js'
import { CALENDAR_BLOCK_IDS_SQL, calendarBlockSql } from './calendar-blocks.js'
import { countUpTo, planning } from './candidates.js'
import { madeAtSql } from './made-at-search.js'
import { settleCounts, tagCarrierCounts } from './kept-counts.js'
import { liveAmong } from './library-filing.js'
import { VALUE_BLOCKS_MENTIONING_SQL, fieldAboveArm, fieldCountSql, ownFieldsBelowArm, rowsAboveArm, rowsBelowArm } from './node-places.js'
import { statement } from '../db/statements.js'
import { stubLinksToGone } from '../org-sync/links-to-gone.js'
import { getSearchQuery } from './search-queries.js'
import { thisNodesOf, type DrawnAt } from './search-here.js'
import { assertKindChangeAllowed, followKindChange, followKindLabels } from './block-kind-change.js'
import type { NamedText } from './labels.js'

// ---------------------------------------------------------------------------
// Value resolution
// ---------------------------------------------------------------------------

/** Local-timezone `YYYY-MM-DD`. */
function formatLocalDate(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Local-timezone `YYYY-MM-DDTHH:MM`, a Date value's moment. */
function formatLocalMoment(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${formatLocalDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The string the SQL compiler should bind for this value. If `dateConstant`
 * is set, the constant resolves at compile time — `today` to `YYYY-MM-DD` in
 * the user's local timezone (matching how dates are entered via
 * `<input type="date">`, so a stored value and a resolved `today` agree on
 * which day it is); `now` to UTC RFC3339.
 */
function resolvedValue(value: TypedValue): string {
  switch (value.dateConstant) {
    case 'today':
      return formatLocalDate(nowDate())
    case 'now':
      // PORT NOTE: chrono's `to_rfc3339` renders nanosecond precision; JS
      // only carries milliseconds. Both are UTC and both sort the same way
      // under the string comparison this feeds, so the difference is in the
      // sub-second digits only.
      return nowDate().toISOString().replace('Z', '+00:00')
    default:
      return value.raw
  }
}

// ---------------------------------------------------------------------------
// Key resolution
// ---------------------------------------------------------------------------

/**
 * Resolve every `key` in the tree to its field, in place: a definition's id,
 * or a bare key (`FIELD_ID_SQL`). Stored queries name fields by key; the SQL
 * works in ids, and one pre-pass keeps the translation in one place.
 *
 * A key nothing holds leaves `propertyId` undefined, which matches nothing:
 * a query naming a deleted property returns no rows rather than everything.
 */
function resolvePropertyKeys(db: Database, node: FilterNode): void {
  switch (node.kind) {
    case 'all':
    case 'any':
      for (const c of node.children) {
        resolvePropertyKeys(db, c)
      }
      break
    case 'not':
      resolvePropertyKeys(db, node.child)
      break
    case 'tag': case 'relation': case 'text': case 'time':
    case 'task': case 'shape': case 'block-kind': case 'origin':
      break
    case 'property': {
      delete node.propertyId
      const key = node.key
      if (key !== undefined && key !== null) {
        // A key no definition names is a bare key, held ad hoc (docs/plans/ad-hoc-keys.md, step 3).
        const id = statement(db, DEFINITION_OR_BARE_KEY_SQL, { pluck: true }).get(key, key) as string | undefined
        if (id !== undefined) node.propertyId = id
      }
      break
    }
  }
}

// ---------------------------------------------------------------------------
// AST → SQL
// ---------------------------------------------------------------------------

/** A clause's field: a definition's id, or `key:` and a bare key no definition names, as a row holds it. */
const FIELD_ID_SQL = `COALESCE(bp.property_id, '${BARE_KEY_ID}' || bp.key)`
const DEFINITION_OR_BARE_KEY_SQL =
  'SELECT pd.id FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id WHERE b.content = ? ' +
  `UNION ALL SELECT '${BARE_KEY_ID}' || bp.key FROM block_properties bp WHERE bp.property_id IS NULL AND bp.key = ? LIMIT 1`

/**
 * The value rows of one field on the outer `blocks b` row, each joined to the
 * block it points at (`vb`), keeping only values that hold something (see
 * `VALUE_IS_FILLED_SQL`). Binds one `?`: the field (`FIELD_ID_SQL`).
 */
const FILLED_VALUES_SQL =
  'FROM block_properties bp JOIN block_property_values bpv ON bpv.property_id = bp.id LEFT JOIN blocks vb ON vb.id = bpv.ref_block_id ' +
  `WHERE bp.block_id = b.id AND ${FIELD_ID_SQL} = ? AND ${VALUE_IS_FILLED_SQL}`

/**
 * A value's text, as its cell displays it: the content of the block it
 * points at, or the stored string when it points at none. The stored
 * `bpv.value` of a ref-backed value is only a label, empty while it follows
 * its node (EA15b part 2). A block whose content holds pills reads through
 * its label, which is that content with the links stripped: "Directed by
 * Chen Ka-wing", without the `[[id:` markup.
 */
const VALUE_TEXT_SQL =
  'CASE WHEN bpv.ref_block_id IS NULL THEN bpv.value ' +
  "WHEN instr(vb.content, '[[id:') > 0 THEN COALESCE(NULLIF(bpv.value, ''), aleph_value_label(vb.content, vb.kind)) ELSE vb.content END"

/**
 * The value `vb` holds a pill of `?` beside text (O5): its block has no
 * placement and links the target, so "director is Chen Ka-wing" matches
 * "Directed by @Chen Ka-wing". Binds one `?`: the target.
 */
const VALUE_MENTIONS_SQL =
  "(EXISTS (SELECT 1 FROM block_links vl WHERE vl.target = ? AND vl.kind = 'id' AND vl.source_kind = 'block' AND vl.source_id = vb.id) " +
  'AND NOT EXISTS (SELECT 1 FROM placements pv WHERE pv.block_id = vb.id))'

/**
 * Render a filter node into a SQL fragment that evaluates to true/false for
 * the outer `blocks b` row, appending the positional bindings to feed into
 * it. Bindings are pushed in the order the `?` placeholders appear in the
 * returned fragment — the caller splices that fragment into a larger
 * statement and must preserve the order.
 */
export function translate(node: FilterNode, params: string[], resolved: Resolved): string {
  switch (node.kind) {
    case 'all':
      return groupSql(node.children, ' AND ', '1=1', params, resolved)
    case 'any':
      return groupSql(node.children, ' OR ', '1=0', params, resolved)
    case 'not':
      return `NOT (${translate(node.child, params, resolved)})`
    case 'tag':
      return tagSql(node, params, resolved.lineage)
    case 'property':
      return propertySql(node, params)
    case 'relation':
      return relationSql(node.relation, node.target, params, node.depth, resolved.rows === true)
    case 'text':
      return textSql(node.text, node.exact ?? false, params)
    case 'time':
      return timeSql(node, params)
    case 'task':
      return taskSql(node.state)
    case 'shape':
      return shapeSql(node.shape)
    case 'origin':
      return originSql(node)
    case 'block-kind':
      return blockKindSql(node.is, params)
    case 'meaning': {
      // The pre-pass resolved the clause against the semantic index; with
      // nothing resolved (no worker, an empty text) it matches nothing.
      const ids = resolved.meaning?.ids.get(node) ?? []
      if (ids.length === 0) return '1=0'
      params.push(...ids)
      return `b.id IN (${ids.map(() => '?').join(', ')})`
    }
  }
}

/** The children of an All or an Any joined by `glue`; `empty` when there are none. */
function groupSql(children: readonly FilterNode[], glue: string, empty: string, params: string[], resolved: Resolved): string {
  if (children.length === 0) {
    return empty
  }
  const parts = children.map((c) => translate(c, params, resolved))
  return `(${parts.join(glue)})`
}

/** A tag clause's SQL. */
function tagSql(node: Extract<FilterNode, { kind: 'tag' }>, params: string[], lineage: TagLineage): string {
  const { op, tags } = tagFilterParts(node)
  switch (op) {
    case 'exists':
      return 'EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id)'
    case 'not-exists':
      return 'NOT EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id)'
    case 'has-any': {
      // Empty set: nothing carries one of no tags — same as has-any
      // on a property.
      if (tags.length === 0) return '1=0'
      // A block tagged with a tag that extends one of these counts as
      // one of its blocks (T7, docs/plans/t7-tag-inheritance.md). The
      // `+` reads the row's own tags and tests each against the list:
      // a seek for each tag of a lineage of six cost a whole run of
      // thousands of rows 10% more (P5).
      const carriers = withExtensions(tags, lineage)
      params.push(...carriers)
      return `EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id AND +bt.tag IN (${marks(carriers)}))`
    }
    case 'has-all': {
      if (tags.length === 0) return '1=1'
      const parts = tags.map((t) => {
        const carriers = withExtensions([t], lineage)
        params.push(...carriers)
        return `EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id AND +bt.tag IN (${marks(carriers)}))`
      })
      return `(${parts.join(' AND ')})`
    }
    default: // An op this version doesn't know (a query is read unchecked) matches nothing, as a lost field does.
      return '1=0'
  }
}

/** A field clause's SQL. */
function propertySql(node: Extract<FilterNode, { kind: 'property' }>, params: string[]): string {
  // A key nothing holds, or a deleted definition: nothing, rather than dropping the constraint.
  const propertyId = node.propertyId
  if (propertyId === undefined || propertyId === null) {
    return '1=0'
  }
  const values = node.values ?? []
  switch (node.op) {
    case 'exists':
      params.push(propertyId)
      return `EXISTS (SELECT 1 ${FILLED_VALUES_SQL})`
    case 'not-exists':
      params.push(propertyId)
      return `NOT EXISTS (SELECT 1 ${FILLED_VALUES_SQL})`
    case 'has-any':
      return hasValuesSql(propertyId, values, params, false)
    case 'has-all':
      return hasValuesSql(propertyId, values, params, true)
    case 'eq':
    case 'neq':
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte':
      return compareValuesSql(propertyId, node.op, values, params)
    default: // An op this version doesn't know: nothing, as above.
      return '1=0'
  }
}

/** A kind clause's SQL. */
function blockKindSql(is: string, params: string[]): string {
  // A value the type doesn't know (a query edited outside Aleph) matches nothing.
  if (!(KIND_FILTERS as readonly string[]).includes(is)) return '1=0'
  params.push(is)
  // What the text holds (FD3), worked out when it was written.
  if ((CONTENT_KIND_FILTERS as readonly string[]).includes(is)) return 'b.type IS ?'
  // `IS`: a plain row's kind is NULL, and Not has to find it.
  return 'b.kind IS ?'
}

// ---------------------------------------------------------------------------
// Tag lineage (T7, docs/plans/t7-tag-inheritance.md)
// ---------------------------------------------------------------------------

/** Each tag a query's tag clauses name, with every tag that extends it. */
type TagLineage = ReadonlyMap<string, readonly string[]>

/** What a query's clauses resolved to before its SQL is written, and what the SQL is for. */
export interface Resolved {
  lineage: TagLineage
  meaning?: MeaningResolution
  /**
   * A re-test of a write's few rows (`retestBlocks`): a relation that reads
   * below a block walks up from each row, where a whole run lists the rows
   * below the block once.
   */
  rows?: boolean
}

/** Membership in the JSON list bound here. Binds one `?`. */
const IN_LIST = 'IN (SELECT value FROM json_each(?))'

/**
 * Each tag a query's clauses name, with the tags extending it, read once as
 * the query compiles (P5, docs/plans/p5-every-search-node-kept.md, §1), from
 * the kept lineage (migration v52): a kept query's re-test of one row then
 * names the tags found here, with no read of the lineage. A change
 * to a tag's name or extensions names `tag-settings`, which runs a kept query
 * that reads tags whole (EA8), compiled again.
 */
function resolveTagLineage(db: Database, root: FilterNode): Map<string, string[]> {
  const named = new Set<string>()
  const collect = (node: FilterNode): void => {
    if (node.kind === 'all' || node.kind === 'any') node.children.forEach(collect)
    else if (node.kind === 'not') collect(node.child)
    else if (node.kind === 'tag') for (const t of tagFilterParts(node).tags) named.add(t)
  }
  collect(root)
  const lineage = new Map<string, string[]>([...named].map((t) => [t, [t]]))
  if (named.size === 0) return lineage
  const rows = statement(db, `SELECT ancestor, tag FROM tag_lineage WHERE ancestor ${IN_LIST}`, { raw: true }).all(
    JSON.stringify([...named]),
  ) as Array<[string, string]>
  for (const [ancestor, tag] of rows) if (tag !== ancestor) present(lineage.get(ancestor)).push(tag)
  return lineage
}

/**
 * `tags` and every tag extending one of them: the tags whose carriers carry
 * one of `tags`, a handful, each bound as its own value.
 */
function withExtensions(tags: readonly string[], lineage: TagLineage): string[] {
  return [...new Set(tags.flatMap((t) => lineage.get(t) ?? [t]))]
}

/** A placeholder for each of `values`. */
const marks = (values: readonly unknown[]) => values.map(() => '?').join(', ')

// ---------------------------------------------------------------------------
// Meaning criterion (S4, docs/plans/s4-meaning-in-search-nodes.md)
// ---------------------------------------------------------------------------

/** The candidate pool a meaning clause asks the worker for. */
export const MEANING_POOL_LIMIT = 1000

/** What the pre-pass resolved: per clause the ids its SQL admits, per
 * matched block its score (the best, when clauses overlap), and the
 * tightest root-level window, which cuts the result after the other
 * clauses have filtered. */
export interface MeaningResolution {
  ids: Map<FilterNode, string[]>
  scores: Map<string, number>
  rootCount: number | null
}

/** A meaning clause's window, clamped to something the pool can serve. */
function meaningCount(node: Extract<FilterNode, { kind: 'meaning' }>): number {
  const raw = node.count ?? MEANING_DEFAULT_COUNT
  if (!Number.isFinite(raw)) return MEANING_DEFAULT_COUNT
  return Math.min(Math.max(Math.floor(raw), 1), MEANING_POOL_LIMIT)
}

/**
 * The tightest count among a query's clauses by meaning at its root (the
 * root itself, or a child of a root All), which cuts its list once the other
 * clauses have filtered: the resolution's `rootCount`, read from the query
 * alone. Null with none there.
 */
export function meaningCut(root: FilterNode): number | null {
  type MeaningNode = Extract<FilterNode, { kind: 'meaning' }>
  const atRoot: MeaningNode[] =
    root.kind === 'meaning' ? [root] : root.kind === 'all' ? root.children.filter((c): c is MeaningNode => c.kind === 'meaning') : []
  return atRoot.length === 0 ? null : Math.min(...atRoot.map(meaningCount))
}

/**
 * Whether a match comes before another in a query's order: the newest edit
 * first; for a query by meaning, its scored matches first, closest first,
 * and the rest after them, newest edit first (S4).
 */
export function orderOf(meaning: MeaningResolution | null): (a: SearchMatch, b: SearchMatch) => boolean {
  if (meaning === null) return comesBefore
  const { scores } = meaning
  return (a, b) => {
    const sa = scores.get(a.id)
    const sb = scores.get(b.id)
    if (sa !== undefined && sb !== undefined) return sa !== sb ? sa > sb : comesBefore(a, b)
    if (sa !== undefined || sb !== undefined) return sa !== undefined
    return comesBefore(a, b)
  }
}

/**
 * Ask the semantic index for each meaning clause's candidates. A clause at
 * the root (the root itself, or a child of a root `all`) admits the whole
 * pool and cuts the final list to its count instead, so the window lands
 * after the other clauses have filtered — "the 25 tasks closest to
 * cooking". Anywhere else (a root `any`'s arm, a nested group) the window
 * lands here, on the pool itself. Null when the tree holds no meaning
 * clause, the fast path.
 */
async function resolveMeaningClauses(ctx: Ctx, root: FilterNode): Promise<MeaningResolution | null> {
  const found = findMeaningClauses(root)
  if (found.length === 0) return null

  const resolution: MeaningResolution = { ids: new Map(), scores: new Map(), rootCount: null }
  for (const { node, atRoot } of found) {
    const hits = await meaningHits(ctx, node.text?.trim() ?? '')
    const count = meaningCount(node)
    const taken = atRoot ? hits : hits.slice(0, count)
    resolution.ids.set(node, taken.map((h) => h.blockId))
    for (const h of taken) {
      const held = resolution.scores.get(h.blockId)
      if (held === undefined || h.score > held) resolution.scores.set(h.blockId, h.score)
    }
    if (atRoot) {
      resolution.rootCount = Math.min(resolution.rootCount ?? Infinity, count)
    }
  }
  return resolution
}

/** The meaning clauses of a query, each marked when it sits at the root. */
function findMeaningClauses(root: FilterNode): Array<{ node: Extract<FilterNode, { kind: 'meaning' }>; atRoot: boolean }> {
  const found: Array<{ node: Extract<FilterNode, { kind: 'meaning' }>; atRoot: boolean }> = []
  if (root.kind === 'meaning') {
    found.push({ node: root, atRoot: true })
  } else if (root.kind === 'all') {
    for (const child of root.children) {
      if (child.kind === 'meaning') found.push({ node: child, atRoot: true })
      else collectMeaning(child, found)
    }
  } else {
    collectMeaning(root, found)
  }
  return found
}

/** The meaning clauses under `node`, below the root. */
function collectMeaning(node: FilterNode, found: Array<{ node: Extract<FilterNode, { kind: 'meaning' }>; atRoot: boolean }>): void {
  switch (node.kind) {
    case 'meaning':
      found.push({ node, atRoot: false })
      return
    case 'all':
    case 'any':
      for (const child of node.children) collectMeaning(child, found)
      return
    case 'not':
      collectMeaning(node.child, found)
      return
    default:
      return
  }
}

/** The semantic index's candidates for a clause's text: none for an empty text or a worker that is down. */
async function meaningHits(ctx: Ctx, text: string): Promise<SemanticHit[]> {
  if (text === '' || ctx.semantic === undefined) return []
  try {
    return await ctx.semantic.pool(text, MEANING_POOL_LIMIT)
  } catch (err) {
    // A worker that is down answers like an empty index; the panel's
    // status line says why.
    console.error('[search] the semantic index did not answer', err)
    return []
  }
}

/**
 * Shape: a block with rows under it, or one in more than one place. Binds
 * nothing.
 */
function shapeSql(shape: ShapeFilter): string {
  if (shape === 'children') {
    return 'EXISTS (SELECT 1 FROM placements cp WHERE cp.parent_id = b.id AND cp.block_id NOT IN (SELECT block_id FROM trash))'
  }
  // The places the clone rule counts (`batchPlaceCounts`, clone-rule.ts), so
  // the criterion and the diamond bullet agree, kept as they change (EA8,
  // `kept-counts.ts`): a placement under a live parent other than the
  // Library (filing's, D3) and Favorites (a pin is a bookmark), and each such
  // placement of a stand-in with no live children, a row whose whole text is
  // one link to the block, drawn as a pill. A wrapper with children is no
  // place.
  return 'EXISTS (SELECT 1 FROM block_places bpl WHERE bpl.block_id = b.id AND bpl.places > 1)'
}

/**
 * Tasks (O8b): any task, the open ones, the done ones. Binds nothing. `IS`
 * compares NULL as a value, so under Not a plain row counts as "not done".
 */
function taskSql(state: TaskFilterState): string {
  if (state === 'todo') return "b.task_state IS 'todo'"
  if (state === 'done') return "b.task_state IS 'done'"
  return 'b.task_state IS NOT NULL'
}

// ---------------------------------------------------------------------------
// Relation, text and time criteria (O2b)
// ---------------------------------------------------------------------------

/** `b` holds a link to the block bound here, by the links table (EA5). Binds one `?`. */
function linksToSql(target: string, params: string[]): string {
  params.push(target)
  // A code block's code holds no links (C3).
  return (
    "(EXISTS (SELECT 1 FROM block_links ll WHERE ll.target = ? AND ll.kind = 'id' " +
    `AND ll.source_kind = 'block' AND ll.source_id = b.id) AND ${notCode('b')})`
  )
}

/** A placement of the bound block sits under `b`. Binds one `?`. */
const PARENT_OF_SQL = 'EXISTS (SELECT 1 FROM placements rp WHERE rp.parent_id = b.id AND rp.block_id = ?)'

/**
 * A walk from the blocks `root` selects, through rows and the fields a node with no row of its own lives in
 * (backlog #97, docs/plans/descendant-through-fields.md), down or up; the caller selects from `name`.
 */
export function walkSql(name: string, root: string, down: boolean): string {
  const arms = (from: string): string => (down ? `${rowsBelowArm(from)} UNION ${ownFieldsBelowArm(from)}` : `${rowsAboveArm(from)} UNION ${fieldAboveArm(from)}`)
  return `WITH RECURSIVE root(id) AS (${root}), ${name}(id) AS (${arms('root')} UNION ${arms(name)})`
}

/** Every block under the bound one: its rows, the values that live in its fields, and the same under each. Binds one `?`. */
const BELOW_SQL = `${walkSql('below', 'SELECT ?', true)} SELECT id FROM below`

/** Every block above the bound one: its rows' parents, a node's holders where it has no row, and so on up. Binds one `?`. */
export const ABOVE_SQL = `${walkSql('above', 'SELECT ?', false)} SELECT id FROM above`

/**
 * Every block above the row `b`, as `ABOVE_SQL` climbs, as deep as the row
 * sits: a re-test's Descendant of (P5, docs/plans/p5-every-search-node-kept.md,
 * §2), where `BELOW_SQL` lists every row under the block for each re-test.
 * Binds nothing; the caller selects from `above`.
 */
const ABOVE_ROW_SQL = walkSql('above', 'SELECT b.id', false)

/**
 * Every placement counts, clones included — a clone is the block itself
 * (decided 2026-09-25). Pins under Favorites need no exclusion: Favorites
 * is an anchor, never a result, and the picker never offers it as X.
 * The recursive CTEs use UNION, which drops repeats, so a cycle ends.
 */
function relationSql(relation: SearchRelation, target: string, params: string[], depth?: number, rows = false): string {
  switch (relation) {
    case 'child-of':
      params.push(target)
      return 'EXISTS (SELECT 1 FROM placements rp WHERE rp.block_id = b.id AND rp.parent_id = ?)'
    case 'parent-of':
      params.push(target)
      return PARENT_OF_SQL
    case 'descendant-of':
      params.push(target)
      return rows ? `EXISTS (${ABOVE_ROW_SQL} SELECT 1 FROM above WHERE id = ?)` : `b.id IN (${BELOW_SQL})`
    case 'ancestor-of':
      params.push(target)
      return `b.id IN (${ABOVE_SQL})`
    case 'links-to':
      return linksToSql(target, params)
    case 'linked-from':
      params.push(target)
      return "EXISTS (SELECT 1 FROM block_links lf WHERE lf.target = b.id AND lf.kind = 'id' AND lf.source_kind = 'block' AND lf.source_id = ?)"
    case 'references': {
      // The References panel's three groups, seen from the other side:
      // mentioned in, cloned in, used as a value in.
      const links = linksToSql(target, params)
      params.push(target)
      const clones = PARENT_OF_SQL
      params.push(target, target, target)
      const values =
        'EXISTS (SELECT 1 FROM block_properties bp ' +
        'JOIN block_property_values bpv ON bpv.property_id = bp.id ' +
        `WHERE bp.block_id = b.id AND (bpv.ref_block_id = ? OR bpv.ref_block_id IN (${VALUE_BLOCKS_MENTIONING_SQL})))`
      return `(${links} OR ${clones} OR ${values})`
    }
    case 'part-of':
      return rows ? partOfRowSql(target, params, depth) : partOfSql(target, params, depth)
    case 'made-at':
      return madeAtSql(target, params, depth)
  }
}

/**
 * The blocks whose part-of values reach the bound block through at most
 * `depth` links, or through any number when it is unset (Miguel's answers of
 * 2026-10-16 and 2026-10-18). A value names the block itself, so a clone
 * changes nothing; a part in the Trash ends its branch of the chain. Without
 * a depth the CTE holds ids alone, and UNION drops a repeat, so a cycle
 * ends; with one, the depth does. Binds one `?`.
 */
function partOfSql(target: string, params: string[], depth?: number): string {
  // A holder's link counts where its field makes it a part: by the switch
  // its tag gives the field, or the field's own (docs/plans/inverse-by-tag.md).
  const holders =
    'JOIN block_properties bp ON bp.id = bpv.property_id ' +
    'JOIN property_definitions pd ON pd.id = bp.property_id ' +
    `WHERE ${holderPartOfSql('bp.block_id', 'pd')} AND bp.block_id NOT IN (SELECT block_id FROM trash)`
  params.push(target)
  // A number, so it can sit in the text; anything else is the whole chain.
  const levels = typeof depth === 'number' && depth >= 1 ? Math.floor(depth) : null
  const whole = levels === null
  const level = whole ? '' : ', level'
  const first = whole ? '' : ', 1'
  const next = whole ? '' : ', parts.level + 1'
  const bound = whole ? '' : ` AND parts.level < ${levels}`
  return (
    `b.id IN (WITH RECURSIVE parts(id${level}) AS (` +
    `SELECT bp.block_id${first} FROM block_property_values bpv ${holders} AND bpv.ref_block_id = ? ` +
    `UNION SELECT bp.block_id${next} FROM parts JOIN block_property_values bpv ON bpv.ref_block_id = parts.id ${holders}${bound}` +
    ') SELECT id FROM parts)'
  )
}

/**
 * Part of the bound block, walked up from the row `b` through its part-of
 * values, as many as `depth` allows: a re-test's form (P5, §2), where
 * `partOfSql` lists every part of the block for each re-test. A trashed
 * block breaks the chain, as it does there. Binds one `?`.
 */
function partOfRowSql(target: string, params: string[], depth?: number): string {
  const values =
    `JOIN property_definitions pd ON pd.id = bp.property_id AND ${holderPartOfSql('bp.block_id', 'pd')} ` +
    'JOIN block_property_values bpv ON bpv.property_id = bp.id'
  const levels = typeof depth === 'number' && depth >= 1 ? Math.floor(depth) : null
  const whole = levels === null
  const level = whole ? '' : ', level'
  const first = whole ? '' : ', 1'
  const next = whole ? '' : ', up.level + 1'
  const bound = whole ? '' : ` AND up.level < ${levels}`
  params.push(target)
  return (
    `EXISTS (WITH RECURSIVE up(id${level}) AS (` +
    `SELECT bpv.ref_block_id${first} FROM block_properties bp ${values} WHERE bp.block_id = b.id AND bpv.ref_block_id IS NOT NULL ` +
    `UNION SELECT bpv.ref_block_id${next} FROM up JOIN block_properties bp ON bp.block_id = up.id ${values} ` +
    `WHERE bpv.ref_block_id IS NOT NULL AND up.id NOT IN (SELECT block_id FROM trash)${bound}` +
    ') SELECT 1 FROM up WHERE id = ?)'
  )
}

// ---------------------------------------------------------------------------
// Candidates (EA5, docs/plans/ea5-statements-that-read-what-they-need.md)
// ---------------------------------------------------------------------------

/** The blocks a clause can look up, every match among them, and their bindings. */
interface CandidateSource {
  sql: string
  params: unknown[]
  /**
   * The tags whose kept counts, summed, stand for how many blocks the lookup
   * gives (EA8, `kept-counts.ts`), where the others are counted up to the cap.
   */
  tags?: string[]
  /**
   * Each block once, read from `blocks` itself: no DISTINCT around it. With
   * one, SQLite reads a time clause's range by scanning every block in id
   * order, which gives distinct ids unsorted (P5,
   * docs/plans/p5-every-search-node-kept.md).
   */
  unique?: true
}

/**
 * The candidate sets a query can start from: one for the filter itself, or
 * for each clause of its top-level All, each holding every block the query
 * matches. A clause under Any or Not narrows nothing, and neither does one
 * no index serves (an exact text, a shape, Not a kind): the walk in update
 * order reads those.
 */
function candidateSources(node: FilterNode, lineage: TagLineage, meaning?: MeaningResolution): CandidateSource[] {
  if (node.kind === 'all') return node.children.flatMap((c) => candidateSources(c, lineage, meaning))
  const source = candidateSource(node, lineage, meaning)
  return source === null ? [] : [source]
}

function candidateSource(node: FilterNode, lineage: TagLineage, meaning?: MeaningResolution): CandidateSource | null {
  switch (node.kind) {
    case 'tag':
      return tagCandidate(node, lineage)
    case 'property':
      return propertyCandidate(node)
    case 'relation':
      return relationCandidates(node.relation, node.target, node.depth)
    case 'text': {
      const match = textMatch(node.text, node.exact === true)
      if (match === null) return null
      return { sql: 'SELECT b.id AS id FROM blocks b WHERE b.rowid IN (SELECT rowid FROM search_words WHERE search_words MATCH ?)', params: [match] }
    }
    case 'task':
      return taskCandidate(node.state)
    case 'origin':
      // Every block from elsewhere: those you typed hold none.
      return { sql: 'SELECT id FROM blocks WHERE origin IS NOT NULL', params: [], unique: true }
    case 'block-kind': {
      if (!(KIND_FILTERS as readonly string[]).includes(node.is)) return null
      const column = (CONTENT_KIND_FILTERS as readonly string[]).includes(node.is) ? 'type' : 'kind'
      return { sql: `SELECT id FROM blocks WHERE ${column} = ?`, params: [node.is], unique: true }
    }
    case 'time': {
      const params: string[] = []
      const where = timeSql(node, params)
      return { sql: `SELECT b.id AS id FROM blocks b WHERE ${where}`, params, unique: true }
    }
    case 'meaning':
      return { sql: 'SELECT value AS id FROM json_each(?)', params: [JSON.stringify(meaning?.ids.get(node) ?? [])] }
    case 'shape':
      // In more than one place: a range of the kept places (EA8). A block
      // with rows under it is found by the walk.
      return node.shape === 'multi-placed' ? { sql: 'SELECT block_id AS id FROM block_places WHERE places > 1', params: [] } : null
    default:
      return null
  }
}

/** A tag clause's candidates: the carriers of the tags it names. */
function tagCandidate(node: Extract<FilterNode, { kind: 'tag' }>, lineage: TagLineage): CandidateSource | null {
  const { op, tags } = tagFilterParts(node)
  if ((op !== 'has-any' && op !== 'has-all') || tags.length === 0) return null
  // Every block that has all of them carries the first.
  const named = op === 'has-any' ? tags : [present(tags[0])]
  const carriers = withExtensions(named, lineage)
  return { sql: `SELECT block_id AS id FROM block_tags WHERE tag IN (${marks(carriers)})`, params: carriers, tags: named }
}

/** A field clause's candidates: the blocks holding the field or one of the nodes it names. */
function propertyCandidate(node: Extract<FilterNode, { kind: 'property' }>): CandidateSource | null {
  // A clause a row with no value passes looks nothing up; every other
  // op needs the field filled.
  if (node.propertyId === undefined || node.propertyId === null || passesEmpty(node)) return null
  // A bare key's holders, whatever its values: it has no type to read a day or a node by.
  if (node.propertyId.startsWith(BARE_KEY_ID)) return { sql: 'SELECT block_id AS id FROM block_properties WHERE property_id IS NULL AND key = ?', params: [node.propertyId.slice(BARE_KEY_ID.length)] }
  // Is a day or a moment: the holders of the values on that day (D15, #1587).
  const day = node.op === 'eq' ? clauseDay(node.values, formatLocalDate(nowDate())) : null
  if (day !== null) return { sql: DATE_HOLDERS_ON_DAY_SQL, params: [day, day, day, node.propertyId] }
  const nodes = namedNodes(node)
  if (nodes !== null) return nodeValueCandidates(node.propertyId, nodes)
  return { sql: 'SELECT block_id AS id FROM block_properties WHERE property_id = ?', params: [node.propertyId] }
}

/** A task clause's candidates: every task, or the open or done ones. */
function taskCandidate(state: TaskFilterState): CandidateSource {
  return {
    sql: state === 'any' ? 'SELECT id FROM blocks WHERE task_state IS NOT NULL' : 'SELECT id FROM blocks WHERE task_state = ?',
    params: state === 'any' ? [] : [state],
    unique: true,
  }
}

/**
 * The nodes every match of a Field clause holds one of, or null when a
 * match may hold none of them (a text value, Is not, a comparison): Is and
 * Is any of hold one of the nodes, Is all of the first it names.
 */
export function namedNodes(node: Extract<FilterNode, { kind: 'property' }>): string[] | null {
  const refs = node.values.map((v) => v.refBlockId ?? null)
  if (node.op === 'has-all') {
    const first = refs.find((r) => r !== null)
    return first === undefined ? null : [first]
  }
  if (node.op !== 'eq' && node.op !== 'has-any') return null
  if (refs.length === 0 || refs.some((r) => r === null)) return null
  return refs as string[]
}

/**
 * The holders of a value in the field naming one of `nodes`, or of a value
 * block that mentions one (a pill beside text, `VALUE_MENTIONS_SQL`): the
 * blocks the clause's own tests can match, looked up from the nodes (EA8,
 * docs/plans/ea8-search-kept-current.md, §1). A field most rows hold, "the
 * rows whose projecto is this node", walked every block for its few matches.
 */
function nodeValueCandidates(propertyId: string, nodes: string[]): CandidateSource {
  const named = JSON.stringify(nodes)
  return {
    sql:
      'SELECT bp.block_id AS id FROM block_property_values bpv CROSS JOIN block_properties bp ON bp.id = bpv.property_id ' +
      'WHERE bpv.ref_block_id IN (SELECT value FROM json_each(?)) AND bp.property_id = ? ' +
      'UNION SELECT bp.block_id FROM block_links l CROSS JOIN block_property_values bpv ON bpv.ref_block_id = l.source_id ' +
      'CROSS JOIN block_properties bp ON bp.id = bpv.property_id ' +
      "WHERE l.target IN (SELECT value FROM json_each(?)) AND l.kind = 'id' AND l.source_kind = 'block' " +
      'AND NOT EXISTS (SELECT 1 FROM placements pv WHERE pv.block_id = l.source_id) AND bp.property_id = ?',
    params: [named, propertyId, named, propertyId],
  }
}

/** The blocks a relation to `target` can hold, each looked up from it. */
function relationCandidates(relation: SearchRelation, target: string, depth?: number): CandidateSource | null {
  switch (relation) {
    case 'made-at':
      // Every block that records where it was made.
      return { sql: 'SELECT id FROM blocks WHERE made_at IS NOT NULL', params: [] }
    case 'child-of':
      return { sql: 'SELECT block_id AS id FROM placements WHERE parent_id = ?', params: [target] }
    case 'parent-of':
      return { sql: 'SELECT parent_id AS id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', params: [target] }
    case 'descendant-of':
      return { sql: BELOW_SQL, params: [target] }
    case 'ancestor-of':
      return { sql: ABOVE_SQL, params: [target] }
    case 'links-to':
      return { sql: LINKING_SQL, params: [target] }
    case 'linked-from':
      return {
        sql: "SELECT target AS id FROM block_links WHERE source_kind = 'block' AND source_id = ? AND kind = 'id'",
        params: [target],
      }
    case 'references':
      // Mentioned in, cloned in, used as a value in: the panel's three groups.
      return {
        sql:
          `${LINKING_SQL} UNION SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL ` +
          'UNION SELECT bp.block_id FROM block_property_values bpv CROSS JOIN block_properties bp ON bp.id = bpv.property_id WHERE bpv.ref_block_id = ? ' +
          `UNION SELECT bp.block_id FROM (${VALUE_BLOCKS_MENTIONING_SQL}) vm CROSS JOIN block_property_values bpv ON bpv.ref_block_id = vm.source_id ` +
          'CROSS JOIN block_properties bp ON bp.id = bpv.property_id',
        params: [target, target, target, target, target],
      }
    case 'part-of': {
      const params: string[] = []
      // The clause's own walk, as a set of ids: `b.id IN (…)` without the test.
      const where = partOfSql(target, params, depth)
      return { sql: where.slice('b.id IN ('.length, -1), params }
    }
  }
}

/** The blocks whose text links to the bound one. Binds one `?`. */
const LINKING_SQL = "SELECT source_id AS id FROM block_links WHERE target = ? AND kind = 'id' AND source_kind = 'block'"

/** What a search node reads (S5, The rule 3): a row's text, its other names and its note. */
const TEXT_CLAUSE_SCOPE = 'text names note' as const

/**
 * The Text clause's match by the search rule (S5,
 * docs/plans/s5-one-search.md): "contains" holds every word typed, each a
 * beginning or one of its forms, in any order; "contains exactly" the words
 * in that order, each whole. Both read the text, its other names and the
 * note under it (Miguel's answer of 2026-10-08: as Cmd+F reads notes, spec
 * §6.7), accents and case aside, and neither takes a typo, so a saved
 * search lists the same rows tomorrow. Null for a text with no word.
 */
function textMatch(text: string, exact: boolean): string | null {
  const typed = typedWords(text)
  return exact ? inOrderQuery(typed.words, TEXT_CLAUSE_SCOPE) : matchQuery(typed, TEXT_CLAUSE_SCOPE)
}

/** The Text clause, by the one full-text index (`textMatch`). */
function textSql(text: string, exact: boolean, params: string[]): string {
  const match = textMatch(text, exact)
  if (match === null) return '1=0'
  // One list of the rows the words match, for each statement. Asked a row
  // at a time, the index expands each word's prefix again for every row: a
  // whole run of "de" took 6.7 s at 100k blocks, where the list takes 80 ms
  // (P5, docs/plans/p5-every-search-node-kept.md).
  params.push(match)
  return 'b.rowid IN (SELECT rowid FROM search_words WHERE search_words MATCH ?)'
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Local midnight at the start of `date` (`YYYY-MM-DD` or `today`), or null. */
function localDayStart(date: string | undefined): number | null {
  if (date === 'today') {
    const now = nowDate()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2})?$/.exec(date ?? '')
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
}

/** The local moment a clause's `YYYY-MM-DDTHH:MM` names; null for a day with no time. */
function localMoment(date: string | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(date ?? '')
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime()
}

function timeSql(node: Extract<FilterNode, { kind: 'time' }>, params: string[]): string {
  // `done` reads when a task was ticked (O8b). A block with no such time
  // fails the comparison outright, so wrapped in Not it matches: a plain row
  // is "not done this week".
  if (node.field === 'done') {
    const inner = timeComparisonSql('b.closed_at', node, params)
    return `(b.closed_at IS NOT NULL AND ${inner})`
  }
  return timeComparisonSql(node.field === 'created' ? 'b.created_at' : 'b.updated_at', node, params)
}

function timeComparisonSql(column: string, node: Extract<FilterNode, { kind: 'time' }>, params: string[]): string {
  if (node.op === 'within') {
    const days = node.days ?? 0
    if (!(days > 0)) return '1=0'
    params.push(String(clockNow() - days * DAY_MS))
    return `${column} >= CAST(? AS INTEGER)`
  }
  // Before or after a moment (a time picked, 2026-10-12): to the minute.
  // "On" is the whole day, its time, if one came, set aside.
  const moment = node.op === 'on' ? null : localMoment(node.date)
  if (moment !== null) {
    params.push(String(moment))
    return `${column} ${node.op === 'before' ? '<' : '>='} CAST(? AS INTEGER)`
  }
  const start = localDayStart(node.date)
  if (start === null) return '1=0'
  if (node.op === 'before') {
    params.push(String(start))
    return `${column} < CAST(? AS INTEGER)`
  }
  // The next day's start. Local midnights, so a DST change can make the day
  // 23 or 25 hours; step by calendar date.
  const d = new Date(start)
  const next = String(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime())
  // On the day: from its start to the next one's.
  if (node.op === 'on') {
    params.push(String(start), next)
    return `(${column} >= CAST(? AS INTEGER) AND ${column} < CAST(? AS INTEGER))`
  }
  // After the day: from the start of the next one.
  params.push(next)
  return `${column} >= CAST(? AS INTEGER)`
}

/**
 * Build `EXISTS (...)` clauses that test whether a block's value list for a
 * given property contains at least one (`requireAll = false`) or every
 * (`requireAll = true`) of `values`. Each TypedValue with a non-null
 * `refBlockId` matches against `bpv.ref_block_id`; otherwise against the
 * value's text (`VALUE_TEXT_SQL`), letter case left out (`textComparisonSql`).
 * An empty value list collapses to `1=0`
 * (has-any) / `1=1` (has-all) — consistent with set semantics.
 */
function hasValuesSql(
  propertyId: string,
  values: TypedValue[],
  params: string[],
  requireAll: boolean,
): string {
  if (values.length === 0) {
    return requireAll ? '1=1' : '1=0'
  }

  if (!requireAll) {
    // EXISTS (... AND (v1 OR v2 OR ...))
    params.push(propertyId)
    const conds = values.map((v) => valueMatchSql(v, params))
    return `EXISTS (SELECT 1 ${FILLED_VALUES_SQL} AND (${conds.join(' OR ')}))`
  }

  // AND-chain of single-value EXISTS clauses.
  const parts = values.map((v) => {
    params.push(propertyId)
    return `EXISTS (SELECT 1 ${FILLED_VALUES_SQL} AND ${valueMatchSql(v, params)})`
  })
  return `(${parts.join(' AND ')})`
}

/** One value of a clause matched against `bpv` / `vb`, by reference or by text. */
function valueMatchSql(v: TypedValue, params: string[]): string {
  if (v.refBlockId !== undefined && v.refBlockId !== null) {
    params.push(v.refBlockId, v.refBlockId)
    return `(bpv.ref_block_id = ? OR ${VALUE_MENTIONS_SQL})`
  }
  if (v.type === 'date') return dateComparisonSql(v, '=', params)
  return textComparisonSql(v, '=', params)
}

/**
 * A Date value against a clause's day or moment (docs/plans/datetime.md,
 * DT1 and the clause's picker): "is" matches a value the day or the moment
 * falls in, "before" one that starts before it, "after" one that ends after
 * it. Against a moment (a time picked, or Now), a value's start and end are
 * moments too, a day with no time running from its start to its end. The
 * value string is `bpv.value`; its block holds the Org stamp. Today is
 * today's date on the user's clock, Now its moment.
 */
function dateComparisonSql(v: TypedValue, sqlOp: string, params: string[]): string {
  // "This day" left unresolved (a view's filter edited outside Aleph) names no day.
  if (v.dateConstant === THIS_DAY) return '1=0'
  const moment =
    v.dateConstant === 'now' ? formatLocalMoment(nowDate()) : v.dateConstant === undefined && v.raw.length > 10 ? v.raw.slice(0, 16) : null
  if (moment !== null) {
    switch (sqlOp) {
      case '=':
        params.push(moment, moment)
        return `(${DATE_START_MOMENT_SQL} <= ? AND ${DATE_END_MOMENT_SQL} >= ?)`
      case '<':
      case '<=':
        params.push(moment)
        return `${DATE_START_MOMENT_SQL} ${sqlOp} ?`
      default:
        params.push(moment)
        return `${DATE_END_MOMENT_SQL} ${sqlOp} ?`
    }
  }
  const day = v.dateConstant === 'today' ? formatLocalDate(nowDate()) : v.raw.slice(0, 10)
  switch (sqlOp) {
    case '=':
      params.push(day, day)
      return `(${DATE_FIRST_DAY_SQL} <= ? AND ${DATE_LAST_DAY_SQL} >= ?)`
    case '<':
    case '<=':
      params.push(day)
      return `${DATE_FIRST_DAY_SQL} ${sqlOp} ?`
    default:
      params.push(day)
      return `${DATE_LAST_DAY_SQL} ${sqlOp} ?`
  }
}

/**
 * Build `EXISTS (...)` for binary comparison ops (`eq`, `neq`, `lt`,
 * `lte`, `gt`, `gte`). Multi-value semantics: ANY value satisfies — the
 * inner clauses are OR-joined — except `neq`, which needs NONE of the
 * block's values to equal any of `values`, and so takes a row with no
 * value, as Notion and Airtable read "is not". So does "is false" on a
 * checkbox, which draws an empty value unticked. Only filled values take
 * part (`FILLED_VALUES_SQL`); per-value coercion is in `comparisonSql`.
 * An empty values list collapses to `1=0` — no value to compare against
 * means the predicate cannot be satisfied.
 */
export function compareValuesSql(
  propertyId: string,
  op: PropertyOp,
  values: TypedValue[],
  params: string[],
): string {
  let sqlOp: string
  switch (op) {
    case 'eq':
      sqlOp = '='
      break
    case 'neq':
      sqlOp = '!='
      break
    case 'lt':
      sqlOp = '<'
      break
    case 'lte':
      sqlOp = '<='
      break
    case 'gt':
      sqlOp = '>'
      break
    case 'gte':
      sqlOp = '>='
      break
    default:
      throw new Error('compareValuesSql called with non-comparison op')
  }
  if (values.length === 0) {
    return '1=0'
  }
  if (op === 'neq') {
    // "Is not X": none of its values is X, a row with none included. A
    // multi-valued block holding X and Y is not "not X" because Y differs
    // from X.
    params.push(propertyId)
    const conds = values.map((v) => comparisonSql(v, '=', params))
    return `NOT EXISTS (SELECT 1 ${FILLED_VALUES_SQL} AND (${conds.join(' OR ')}))`
  }
  if (op === 'eq' && isUnticked(values)) {
    // "Is false": the box isn't ticked, a row with no value included.
    params.push(propertyId)
    return `NOT EXISTS (SELECT 1 ${FILLED_VALUES_SQL} AND ${VALUE_TEXT_SQL} = 'true')`
  }
  params.push(propertyId)
  const conds = values.map((v) => comparisonSql(v, sqlOp, params))
  return `EXISTS (SELECT 1 ${FILLED_VALUES_SQL} AND (${conds.join(' OR ')}))`
}

/**
 * One value compared with `sqlOp`. A reference compares ids; a number
 * compares numerically, and only against values that read as numbers (SQLite
 * casts "abc" to 0); a date compares its days (`dateComparisonSql`); a
 * checkbox ticks on "true" alone, as its cell does; anything else compares
 * text, letter case and the space around it left out (`foldValueText`).
 */
function comparisonSql(v: TypedValue, sqlOp: string, params: string[]): string {
  if (v.refBlockId !== undefined && v.refBlockId !== null) {
    // Equality, and `neq` through it, also sees a pill beside text.
    if (sqlOp === '=') return valueMatchSql(v, params)
    params.push(v.refBlockId)
    return `bpv.ref_block_id ${sqlOp} ?`
  }
  if (v.type === 'date') return dateComparisonSql(v, sqlOp, params)
  if (v.type === 'number') {
    params.push(resolvedValue(v))
    const text = `TRIM(${VALUE_TEXT_SQL})`
    return `(${text} GLOB '*[0-9]*' AND ${text} NOT GLOB '*[^0-9.eE+-]*' AND CAST(${text} AS REAL) ${sqlOp} CAST(? AS REAL))`
  }
  return textComparisonSql(v, sqlOp, params)
}

/** A value's text against `v`'s (`comparisonSql`'s last case). */
function textComparisonSql(v: TypedValue, sqlOp: string, params: string[]): string {
  if (v.type === 'boolean') {
    params.push(v.raw)
    return `${VALUE_TEXT_SQL} ${sqlOp} ?`
  }
  params.push(foldValueText(resolvedValue(v)))
  return `aleph_fold(${VALUE_TEXT_SQL}) ${sqlOp} ?`
}

/** A clause's values say "is false" on a checkbox: an unticked box, which an empty value draws too. */
function isUnticked(values: readonly TypedValue[]): boolean {
  return values.length > 0 && values.every((v) => v.type === 'boolean' && v.raw === 'false')
}

/**
 * A property clause a row with no value passes: "is empty", "is not", and
 * "is false" on a checkbox. It looks no rows up (`candidateSource`).
 */
function passesEmpty(node: Extract<FilterNode, { kind: 'property' }>): boolean {
  return node.op === 'not-exists' || node.op === 'neq' || (node.op === 'eq' && isUnticked(node.values ?? []))
}

// ---------------------------------------------------------------------------
// Service functions
// ---------------------------------------------------------------------------

/**
 * Every filled value of a property, as its cell shows it, with the number of
 * live blocks carrying it (O2b's value picker). Grouped by text as a clause
 * compares it (`foldValueText`), so each count is exactly what a clause
 * picked from this list returns: two cells each holding their own
 * "Portuguesa" block are one entry of two, and so are "Portuguesa" and
 * "portuguesa", under the spelling more blocks hold.
 */
export function getPropertyValueCounts(ctx: Ctx, propertyId: string): PropertyValueCount[] {
  const rows = ctx.db
    .prepare(
      `WITH held AS (
         SELECT DISTINCT bp.block_id AS block, ${VALUE_TEXT_SQL} AS text
           FROM block_properties bp
           JOIN block_property_values bpv ON bpv.property_id = bp.id
           LEFT JOIN blocks vb ON vb.id = bpv.ref_block_id
          WHERE bp.property_id = ? AND ${VALUE_IS_FILLED_SQL}
            AND bp.block_id NOT IN (SELECT block_id FROM trash)
       ),
       folded AS (SELECT block, text, aleph_fold(text) AS key FROM held),
       spelled AS (
         SELECT key, text, ROW_NUMBER() OVER (PARTITION BY key ORDER BY COUNT(*) DESC, text) AS rank
           FROM folded GROUP BY key, text
       ),
       counted AS (SELECT key, COUNT(DISTINCT block) AS count FROM folded GROUP BY key)
       SELECT spelled.text AS text, counted.count AS count
         FROM spelled JOIN counted ON counted.key = spelled.key
        WHERE spelled.rank = 1
        ORDER BY count DESC, text`,
    )
    .all(propertyId) as PropertyValueCount[]
  return rows
}

/** A block's kind. `labels`: `keep` for a change a text write's relabel follows, or undo's (`followKindLabels`). */
export function setBlockKind(ctx: Ctx, blockId: string, kind: string | null, { labels = 'now' }: { labels?: 'now' | 'keep' } = {}): void {
  const now = clockNow()

  // Normalize: empty string means "clear".
  const normalized = kind !== null && kind !== '' ? kind : null

  const was = ctx.db.prepare('SELECT content, kind FROM blocks WHERE id = ?').get(blockId) as NamedText | undefined
  if (was === undefined) throw AppError.notFound(blockId)
  const current = was.kind
  assertKindChangeAllowed(ctx, blockId, current, normalized)

  // A code block's header goes with its kind (C3).
  const info = ctx.db
    .prepare(
      `UPDATE blocks SET kind = ?, code_header = CASE WHEN ? = '${CODE_KIND}' THEN code_header END, clip_place = CASE WHEN ? = '${QUOTE_KIND}' THEN clip_place END, updated_at = ? WHERE id = ?`,
    )
    .run(normalized, normalized, normalized, now, blockId)
  if (info.changes === 0) {
    throw AppError.notFound(blockId)
  }

  if (normalized === null) {
    ctx.db.prepare('DELETE FROM block_search_queries WHERE block_id = ?').run(blockId)
  }

  const followers = followKindChange(ctx, blockId, current, normalized, now)

  // Code that leaves a code block becomes a heading's text, on one line
  // (`codeAsLine`): what the file holds, and what a load reads back. "Turn
  // into text" sets the first line before it changes the kind, so undo
  // restores the code whole; this keeps any other path honest. A link to a
  // block gone for good gets the stub a load makes (backlog #2013).
  if (current === CODE_KIND && normalized !== CODE_KIND) {
    const read = ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck()
    const write = ctx.db.prepare('UPDATE blocks SET content = ? WHERE id = ?')
    for (const id of [blockId, ...followers]) {
      const content = read.get(id) as string
      const line = codeAsLine(content)
      if (line !== content) write.run(line, id)
    }
    stubLinksToGone(ctx.db, now, [blockId, ...followers], 'linking')
  }

  followKindLabels(ctx, blockId, was, labels, now)
  ctx.requestOrgSync()
}

// The workspace's own structure, which no search lists: the anchors, the
// calendar's year / month / day nodes, and the schema (tag blocks, property
// definitions, and the Fields / Template / Options containers). A negated
// clause ("is none of", "has no tag") matched all of them, since none
// carries a tag. The children of a day node and the option values under a
// definition are the user's blocks and stay searchable. Decided 2026-09-25;
// the calendar nodes may come back when a criterion needs them.
//
// Every value inlined here is a fixed constant, never input. `calendar` is
// how the years, months and days are left out (`LISTABLE_SQL`).
const quote = (v: string) => `'${v}'`
const systemBlockExclusionSql = (calendar: string) => `
           AND b.id NOT IN (${[...ANCHOR_BLOCK_IDS].map(quote).join(', ')})
           AND ${calendar}
           AND NOT EXISTS (
             SELECT 1 FROM placements tp WHERE tp.block_id = b.id AND tp.parent_id = ${quote(TAGS_BLOCK_ID)}
           )
           AND b.id NOT IN (SELECT id FROM property_definitions)
           AND COALESCE(b.kind, '') NOT IN (${CONTAINER_KINDS.map(quote).join(', ')})`

/** How many results a query lists, at most. */
export function searchLimit(query: SearchQuery): number {
  return Math.min(Math.max(query.limit ?? DEFAULT_SEARCH_LIMIT, 1), 1000)
}

/**
 * The search node and every block above it, through any placement: what it
 * never lists, or a search node living under Library would list itself,
 * creating visual recursion.
 */
export function searchNodeAndAbove(ctx: Ctx, blockId: string): Set<string> {
  const excluded = new Set<string>([blockId])
  const frontier: string[] = [blockId]
  const stmt = statement(ctx.db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', { pluck: true })
  for (let current = frontier.pop(); current !== undefined; current = frontier.pop()) {
    for (const pid of stmt.all(current) as string[]) {
      if (!excluded.has(pid)) {
        excluded.add(pid)
        frontier.push(pid)
      }
    }
  }
  return excluded
}

/** A filter made ready to run: its keys resolved, its meaning clauses asked, its SQL and bindings. */
export interface CompiledQuery {
  filter: FilterNode
  where: string
  params: string[]
  meaning: MeaningResolution | null
  lineage: TagLineage
  /** The same test in a re-test's form (`Resolved.rows`), for `retestBlocks`. */
  rows: { where: string; params: string[] }
}

/**
 * `filter` made ready to run, or null for one that matches nothing. Its
 * property keys are resolved in place.
 */
export async function compileQuery(
  ctx: Ctx,
  filter: FilterNode | null | undefined,
  given?: { meaning: MeaningResolution | null },
): Promise<CompiledQuery | null> {
  // No filter or an empty filter group → no results. Without this, an
  // empty AST translates to `1=1` and the search node would surface every
  // block in the workspace, which made newly-created search nodes look
  // like they were sucking in their siblings.
  if (filter === null || filter === undefined) return null
  if ((filter.kind === 'all' || filter.kind === 'any') && filter.children.length === 0) return null

  // A meaning clause under Not never matches (refused at save; only an
  // edit outside Aleph writes one). Structural, because NOT(an empty IN)
  // would match everything instead.
  if (meaningUnderNot(filter)) {
    console.error('[search] a meaning clause under Not matches nothing')
    return null
  }

  // Meaning clauses resolve against the semantic index before the SQL
  // runs; every other query skips the round-trip. A run on the search
  // thread is given the pools the main process resolved (P5).
  const meaning = given !== undefined ? given.meaning : await resolveMeaningClauses(ctx, filter)

  // The kept counts the planner and In more than one place read (EA8).
  settleCounts(ctx.db)

  // Stored queries name properties by key; the compiler works in ids.
  // Resolve once here so `translate` stays a pure AST → SQL function.
  resolvePropertyKeys(ctx.db, filter)
  const lineage = resolveTagLineage(ctx.db, filter)

  const resolved: Resolved = meaning === null ? { lineage } : { lineage, meaning }
  const params: string[] = []
  const where = translate(filter, params, resolved)
  const rowParams: string[] = []
  const rowWhere = translate(filter, rowParams, { ...resolved, rows: true })
  return { filter, where, params, meaning, lineage, rows: { where: rowWhere, params: rowParams } }
}

/** A block a query matches, with what orders it: last edited first. */
export interface SearchMatch {
  id: string
  updatedAt: number
  rowid: number
}

/** Whether `a` comes before `b` in a query's order. */
function comesBefore(a: SearchMatch, b: SearchMatch): boolean {
  return a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : a.rowid > b.rowid
}

/** What a match is besides: out of the Trash, none of the workspace's own structure, placed. */
const listableSql = (calendar: string) => `b.id NOT IN (SELECT block_id FROM trash)${systemBlockExclusionSql(calendar)}
           AND EXISTS (SELECT 1 FROM placements pl WHERE pl.block_id = b.id)`

/** For a run over many rows: the Calendar's years, months and days listed once for the statement. */
const LISTABLE_SQL = listableSql(`b.id NOT IN (${CALENDAR_BLOCK_IDS_SQL})`)

/**
 * For a re-test of a write's few rows: each row's own places asked, three
 * lookups, where the list is built again for each re-test, 1.8 ms at 100k
 * (P5, docs/plans/p5-every-search-node-kept.md, §1). A whole run of
 * thousands of rows takes the list.
 */
const LISTABLE_ROW_SQL = listableSql(`NOT ${calendarBlockSql('b.id')}`)

const toMatch = ([id, updatedAt, rowid]: unknown[]): SearchMatch => ({ id: id as string, updatedAt: updatedAt as number, rowid: rowid as number })

/** `rows` with those of a block in the Trash left out, as the outline holds them (`liveAmong`). */
function live(ctx: Ctx, rows: unknown[][]): SearchMatch[] {
  const held = liveAmong(ctx.db, rows.map((row) => row[0] as string))
  return rows.filter((row) => held.has(row[0] as string)).map(toMatch)
}


/**
 * The blocks a compiled query matches, in its order, up to `limit`, but for
 * `excluded`. The clause that looks up the fewest blocks, when they are
 * fewer than the walk in update order would read, gives the candidates; the
 * whole filter then tests each, newest first (EA5). Each set is counted no
 * further than that. With `kept`, whether the outline reaches a match is left
 * for the reader to ask (`liveAmong`), as EA8 keeps them: a move far above a
 * block changes it, and no change set names the block.
 */
export function matchBlocks(
  ctx: Ctx,
  compiled: CompiledQuery,
  excluded: ReadonlySet<string>,
  limit: number,
  { kept = false }: { kept?: boolean } = {},
): SearchMatch[] {
  const cap = planning.lookupCap(ctx.db, limit)
  let start: CandidateSource | null = null
  let fewest = cap + 1
  for (const source of candidateSources(compiled.filter, compiled.lineage, compiled.meaning ?? undefined)) {
    const n =
      source.tags === undefined
        ? countUpTo(ctx.db, source.sql, source.params, cap)
        : [...tagCarrierCounts(ctx.db, source.tags).values()].reduce((sum, count) => sum + count, 0)
    if (n < fewest) {
      start = source
      fewest = n
    }
  }
  const from =
    start === null
      ? 'blocks b'
      : `(${start.unique === true ? start.sql : `SELECT DISTINCT id FROM (${start.sql})`}) c CROSS JOIN blocks b ON b.id = c.id`
  const select = statement(
    ctx.db,
    `SELECT b.id, b.updated_at, b.rowid FROM ${from}
      WHERE b.id NOT IN (SELECT value FROM json_each(?)) AND ${LISTABLE_SQL}
        AND (${compiled.where})
      ORDER BY b.updated_at DESC, b.rowid DESC
      LIMIT ?`,
    { raw: true },
  )
  // The candidates' bindings come first, then the excluded ids, the
  // filter's, and the limit, as the statement names them.
  const bound: unknown[] = [...(start?.params ?? []), JSON.stringify([...excluded]), ...compiled.params]
  // A block in the Trash takes its rows with it, though the Trash names it
  // alone: asked of the rows fetched, and when that drops some from a full
  // fetch, the fetch asks for that many more.
  if (kept) return (select.all(...bound, limit) as unknown[][]).map(toMatch)
  let matches: SearchMatch[]
  for (let fetched = limit; ; ) {
    const rows = select.all(...bound, fetched) as unknown[][]
    matches = live(ctx, rows)
    if (matches.length >= limit || rows.length < fetched) break
    fetched += limit - matches.length
  }
  return matches.slice(0, limit)
}

/**
 * Which of `ids` a compiled query matches now, with what orders them, the
 * outline's reach left to the reader: its own test over those blocks alone
 * (EA8's re-test, docs/plans/ea8-search-kept-current.md, §4).
 */
export function retestBlocks(ctx: Ctx, compiled: CompiledQuery, ids: readonly string[]): SearchMatch[] {
  if (ids.length === 0) return []
  const rows = statement(
    ctx.db,
    `SELECT b.id, b.updated_at, b.rowid FROM (SELECT DISTINCT value AS id FROM json_each(?)) c CROSS JOIN blocks b ON b.id = c.id
      WHERE ${LISTABLE_ROW_SQL} AND (${compiled.rows.where})`,
    { raw: true },
  ).all(JSON.stringify(ids), ...compiled.rows.params) as unknown[][]
  return rows.map(toMatch)
}

/**
 * The rows of `ids`, in that order, each at its canonical placement
 * (Library wins, a pin in Favorites last, otherwise the oldest), with what
 * shapes its box.
 */
function searchRows(ctx: Ctx, ids: readonly string[]): BlockWithPlacement[] {
  if (ids.length === 0) return []
  // Raw mode: the SELECT list repeats column names across `b` and `p`
  // (`id`, `created_at`), which an object-keyed row would collapse.
  const rows = statement(
    ctx.db,
    `SELECT b.id, b.content, b.type, b.created_at, b.updated_at, b.kind,
            p.id, p.block_id, p.parent_id, p.position, p.created_at,
            (SELECT COUNT(*) FROM placements WHERE block_id = b.id) AS placement_count,
            ${fieldCountSql('b.id')} AS prop_value_refs,
            ${tagsCsvSql('b.id')} AS tags_csv,
            b.task_state, b.note, b.code_header, b.template_tag
       FROM json_each(?) c CROSS JOIN blocks b ON b.id = c.value
       JOIN placements p ON p.id = (
           SELECT id FROM placements
           WHERE block_id = b.id
           ORDER BY (parent_id = ?) DESC, (parent_id = '${FAVORITES_BLOCK_ID}') ASC, created_at ASC
           LIMIT 1
       )
      ORDER BY c.key`,
    { raw: true },
  ).all(JSON.stringify(ids), LIBRARY_BLOCK_ID) as unknown[][]
  return rows.map((row) => {
    const placementCount = row[11] as number
    const propValueRefs = row[12] as number
    const tagsCsv = row[13] as string | null
    const tags = tagsCsv === null ? [] : tagsCsv.split('\u001F')
    return {
      // What shapes the row's box comes with the row, as a page's rows have
      // it: its box waited on the live block's read, and a search node's
      // tasks grew their checkboxes a frame late (TASKS.md, 2026-10-09).
      block: toBlock({
        id: row[0] as string,
        content: row[1] as string,
        type: row[2] as string | null,
        created_at: row[3] as number,
        updated_at: row[4] as number,
        kind: row[5] as string | null,
        task_state: row[14] as string | null,
        note: row[15] as string | null,
        code_header: row[16] as string | null,
        template_tag: row[17] as string | null,
      }),
      placement: toPlacement({
        id: row[6] as string,
        block_id: row[7] as string,
        parent_id: row[8] as string | null,
        position: row[9] as string,
        created_at: row[10] as number,
        // Search results — not editable in-place; reify rule
        // doesn't fire here.
        is_reference: 0,
      }),
      placementCount,
      propValueRefCount: propValueRefs,
      referenceCount: placementCount + propValueRefs,
      tags,
      ancestors: [],
    }
  })
}

/** Each open index's last search read a window asked for, which the next one waits for. */
const lastRead = new WeakMap<Ctx['db'], Promise<unknown>>()

/**
 * `executeSearchQuery` as a window asks it (EA15b part 11, E89): one read
 * at a time, each in a turn of the event loop of its own. Home asks its 11
 * search nodes in one round trip, and every read went on at once once its
 * results were kept: their rows, built back to back, held the main process
 * 109 ms at 500k blocks, about twice that at a million. A turn each read
 * took at once would run with the others' in one pass, so a read waits for
 * the one asked before it, then for its turn, and reads in the write line's
 * turn (`inLine`), a large write of your own never half made under it.
 */
export function readSearchResults(ctx: Ctx, blockId: string, query: SearchQuery, drawn?: DrawnAt): Promise<BlockWithPlacement[]> {
  const before = lastRead.get(ctx.db) ?? Promise.resolve()
  const read = before
    .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
    .then(() => inLine(ctx, () => executeSearchQuery(ctx, blockId, query, drawn)))
  lastRead.set(ctx.db, read.catch(() => { /* why: the next read waits on this one however it ends; its caller has the rejection. */ }))
  return read
}

/**
 * A search node's results, in its view (V1, docs/plans/views.md): sorted,
 * grouped, done tasks left out when it hides them, the fields it shows on
 * each. Results have no order of their own in the file, so they arrive in
 * the view's. With paths on, each carries the path a References entry
 * shows: where the node lives, past its Library entry or pin
 * (docs/plans/library-out-of-paths.md, §3). `drawn`: a search row a day
 * draws from no block (./drawn-template.ts), `blockId` the Template search it
 * shows, `drawn.under` the block it stands under and `drawn.day` the day
 * that draws it: run whole, never kept.
 */
export async function executeSearchQuery(ctx: Ctx, blockId: string, query: SearchQuery, drawn?: DrawnAt): Promise<BlockWithPlacement[]> {
  const kept = drawn === undefined ? await ctx.searches?.ids(ctx, blockId, query) : null
  const results =
    kept === undefined || kept === null
      ? await matchSearchQuery(ctx, drawn?.under ?? blockId, thisNodesOf(ctx, blockId, query, drawn))
      : searchRows(ctx, kept)
  // Each row whole, with what it draws (EA6's facts): the node reads its list
  // again where a change set names it (EA8), so a row reads nothing as it
  // mounts. A result is never edited as a reference, so the rule that
  // reifies one never fires here.
  completeRows(ctx, results)
  for (const r of results) r.placement = { ...r.placement, isReference: false }
  const view = getBlockView(ctx.db, blockId)
  const viewed = placeInView(ctx, view, results)
  const ordered = viewed.some(r => r.view !== undefined)
    ? [...viewed].sort((a, b) => (a.view?.rank ?? 0) - (b.view?.rank ?? 0))
    : viewed
  if (view?.showPath === true) {
    const starts = ordered.map(r => pathParentId(ctx, r.block.id, r.placement.parentId))
    const paths = buildAncestorPaths(ctx, starts)
    ordered.forEach((r, i) => {
      const start = starts[i]
      const path = start === null || start === undefined ? [] : (paths.get(start) ?? [])
      r.view = { ...(r.view ?? { rank: i, group: null, sorted: false }), path }
    })
  }
  return ordered
}

/** The blocks a search node lists, in no order; none when it has no query. */
export async function searchResultIds(ctx: Ctx, blockId: string): Promise<string[]> {
  const query = getSearchQuery(ctx, blockId)
  if (query === null) return []
  const kept = await ctx.searches?.ids(ctx, blockId, query)
  if (kept !== undefined && kept !== null) return kept
  const results = await matchSearchQuery(ctx, blockId, thisNodesOf(ctx, blockId, query))
  return results.map(r => r.block.id)
}

/** A search node's results, its query run whole. */
async function matchSearchQuery(
  ctx: Ctx,
  blockId: string,
  query: SearchQuery,
): Promise<BlockWithPlacement[]> {
  const compiled = await compileQuery(ctx, query.filter)
  if (compiled === null) return []
  const { meaning } = compiled
  const limit = searchLimit(query)
  // With a meaning clause the score decides the final order and the window
  // cuts last, so the SQL fetches the whole pool, and the cut lands before
  // any row is read (P5).
  const matches = matchBlocks(ctx, compiled, searchNodeAndAbove(ctx, blockId), meaning === null ? limit : MEANING_POOL_LIMIT)
  if (meaning === null) return searchRows(ctx, matches.map((m) => m.id))
  const order = orderOf(meaning)
  const ranked = [...matches].sort((a, b) => (order(a, b) ? -1 : order(b, a) ? 1 : 0))
  return searchRows(ctx, ranked.slice(0, Math.min(limit, meaning.rootCount ?? limit)).map((m) => m.id))
}

/**
 * The Origin clause (docs/plans/mcp-and-api.md, F6): `:ORIGIN:` as written,
 * `pasted`, `phone` or `mcp <app>`, then `, edited` once you edited it. A
 * block you typed holds none, and Not finds it. Fixed words, no input.
 */
function originSql(node: Extract<FilterNode, { kind: 'origin' }>): string {
  const from = { elsewhere: '%', pasted: 'pasted%', phone: 'phone%', app: 'mcp %' }[node.from]
  if (from === undefined) return '1=0'
  const origin = "ifnull(b.origin, '')"
  const parts = [node.from === 'elsewhere' ? 'b.origin IS NOT NULL' : `${origin} LIKE '${from}'`]
  if (node.edited === 'yes') parts.push(`${origin} LIKE '%, edited'`)
  if (node.edited === 'no') parts.push(`${origin} NOT LIKE '%, edited'`)
  return `(${parts.join(' AND ')})`
}
