// Graph view service: the rule that decides the graph's nodes and edges, the
// labels its nodes read, and the saved layout positions. The graph itself is
// kept in the index by `./graph-kept.ts`.
//
// Port of src-tauri/src/commands/graph.rs.

import {
  DAYS_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
} from '@aleph/org'
import { CODE_KIND, FIELDS_KIND, OPTIONS_KIND, UNTITLED_SEARCH_LABEL, calendarLabel, dateBlockLabel, dateValueDayList, displayTagName, labelOf, parseDateValue, plainInline, present, now as clockNow } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { type Ctx } from './context.js'
import { dayIso } from './calendar-blocks.js'
import { DATE_FIELD_SQL } from './date-values.js'

const NODE_LABEL_MAX_CHARS = 80

/**
 * The structural anchors, Home among them (O7). Note this deliberately excludes Favorites:
 * the graph's anchor filter predates that anchor and still omits it, so a
 * Favorites node would be drawn like any other block.
 */
export function isAnchor(id: string): boolean {
  return (
    id === ROOT_BLOCK_ID ||
    id === HOME_BLOCK_ID ||
    id === LIBRARY_BLOCK_ID ||
    id === DAYS_BLOCK_ID ||
    id === TAGS_BLOCK_ID ||
    id === PROPERTIES_BLOCK_ID
  )
}

/**
 * Truncate to `max` **characters** (Unicode code points), appending an
 * ellipsis when anything was dropped. Labels routinely carry non-ASCII text,
 * so this must not count UTF-16 units: `for…of` iterates code points, unlike
 * `String.prototype.slice`, which would cut a surrogate pair in half and let a
 * two-unit emoji consume two of the 80 slots.
 */
export function truncateChars(s: string, max: number): string {
  let out = ''
  let i = 0
  for (const ch of s) {
    if (i >= max) {
      out += '…'
      break
    }
    out += ch
    i += 1
  }
  return out
}

export { extractInlineLinkTargets, isPureMentionBlock, renderInlineLinks } from './graph-links.js'
import { extractInlineLinkTargets, isPureMentionBlock, renderInlineLinks } from './graph-links.js'

/**
 * The pseudo-node id a tag gets in the graph. `graph_node_positions` rows for
 * tags key on exactly this string, so the prefix is a storage format, not a
 * display detail — changing it orphans every saved tag position.
 */
export function tagNodeId(tag: string): string {
  return `tag:${tag}`
}

// Edge pairs are deduplicated in a Set, which needs a scalar key. NUL cannot
// occur in a block id, so it is a safe joiner.
const PAIR_SEP = '\u0000'

export function pairKey(a: string, b: string): string {
  return `${a}${PAIR_SEP}${b}`
}

/**
 * A field as a line names it: its definition's id, or, for one of a single
 * block's own, `key:` and its key.
 */
export function fieldKey(propertyId: string | null, key: string): string {
  return propertyId ?? `key:${key}`
}

/** What joins each pair of nodes: the fields (`fieldKey`), null for a link in text or a placement. */
export type Joins = Map<string, Set<string | null>>

function joinedBy(joins: Joins, pair: string, by: Iterable<string | null>): void {
  const held = joins.get(pair)
  if (held === undefined) joins.set(pair, new Set(by))
  else for (const field of by) held.add(field)
}

function splitPair(key: string): [string, string] {
  const at = key.indexOf(PAIR_SEP)
  return [key.slice(0, at), key.slice(at + 1)]
}

interface TrashRow {
  block_id: string
}
interface BlockTagRow {
  block_id: string
  tag: string
}
interface BlockContentRow {
  id: string
  content: string
  kind: string | null
}
interface RefEdgeRow {
  block_id: string
  property_id: string | null
  key: string
  ref_block_id: string
}
interface PlacementEdgeRow {
  parent_id: string
  block_id: string
}

/**
 * The graph as one rule decides it for every block at once: the kept graph
 * is built from it (`./graph-kept.ts`, `buildGraph`), and its rule for one
 * block reads the same (`graph-kept.test.ts` holds the two equal).
 */
export interface GraphProjection {
  blockFirstTag: Map<string, string>
  tagSet: Set<string>
  supertagEdges: Array<[string, string]>
  linkEdges: Array<[string, string]>
  /** Tagged blocks, and every end of a kept link. */
  blockNodeIds: Set<string>
  /** The calendar's days, each with its heading. */
  days: Map<string, string>
  /** The fixed fields' options: untagged rows a definition's `Options` holds, to two levels. */
  options: Set<string>
  /** Each value that lives only in its field, with the rows holding it (`drawnAs`). */
  folded: Map<string, string[]>
}

/**
 * The rows a block's links are drawn from and land on (docs/plans/graph-values.md):
 * the block itself, or, for a value that lives only in its field (`folded`:
 * no place in the outline and no tag), the rows holding it, through any such
 * value holding it in turn. One holding none, or only itself, draws nothing.
 */
export function drawnAs(id: string, folded: (id: string) => boolean, holdersOf: (id: string) => readonly string[]): string[] {
  if (!folded(id)) return [id]
  const out = new Set<string>()
  const seen = new Set<string>([id])
  const stack = [id]
  while (stack.length > 0) {
    for (const holder of holdersOf(present(stack.pop()))) {
      if (seen.has(holder)) continue
      seen.add(holder)
      if (folded(holder)) stack.push(holder)
      else out.add(holder)
    }
  }
  return [...out]
}

/**
 * The values drawn as a row (`drawnAs`): those it holds that live only in
 * their field, and theirs, to every depth.
 */
export function foldedInto(id: string, folded: (id: string) => boolean, valuesOf: (id: string) => readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>([id])
  const stack = [id]
  while (stack.length > 0) {
    for (const value of valuesOf(present(stack.pop()))) {
      if (seen.has(value) || !folded(value)) continue
      seen.add(value)
      out.push(value)
      stack.push(value)
    }
  }
  return out
}

/**
 * The fields by which a row holds a value drawn as it (`drawnAs`): those of
 * the row's own, however many values lie between.
 */
function fieldsReaching(value: string, row: string, folded: (id: string) => boolean, holdersOf: (id: string) => readonly string[], rawJoins: Joins): Set<string> {
  // The value, and each value of no place that holds it.
  const within = new Set<string>([value])
  for (const at of within) for (const holder of holdersOf(at)) if (folded(holder)) within.add(holder)
  // A field's value is the only way one is held; a null among them is a link in the row's text.
  const by = [...within].flatMap(at => [...(rawJoins.get(pairKey(row, at)) ?? [])])
  return new Set(by.filter(field => field !== null))
}

/**
 * The fixed fields' options among some rows: each untagged one placed (not
 * by reference) under an `Options` container, or under a row placed so.
 */
const OPTION_SQL = `
  SELECT p.block_id AS id FROM placements p JOIN blocks c ON c.id = p.parent_id
   WHERE p.is_reference = 0 AND c.kind = '${OPTIONS_KIND}'
  UNION
  SELECT p.block_id AS id FROM placements p
    JOIN placements g ON g.block_id = p.parent_id AND g.is_reference = 0
    JOIN blocks c ON c.id = g.parent_id
   WHERE p.is_reference = 0 AND c.kind = '${OPTIONS_KIND}'`

/**
 * The calendar's days by id, each with its heading: the rows three levels
 * under Calendar.
 */
function calendarDayHeadings(db: Database): Map<string, string> {
  const out = new Map<string, string>()
  for (const { id, heading } of statement(db, 'SELECT d.block_id AS id, db.content AS heading ' +
        'FROM placements y ' +
        'JOIN placements m ON m.parent_id = y.block_id ' +
        'JOIN placements d ON d.parent_id = m.block_id JOIN blocks db ON db.id = d.block_id ' +
        'WHERE y.parent_id = ?')
    .all(DAYS_BLOCK_ID) as Array<{ id: string; heading: string }>) {
    out.set(id, heading)
  }
  return out
}

/** The days by date: each date's days, a date two days share (a copy an edit outside Aleph made) naming both. */
function daysByDate(days: ReadonlyMap<string, string>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [id, heading] of days) {
    const iso = dayIso(heading)
    if (iso === null) continue
    const held = out.get(iso)
    if (held === undefined) out.set(iso, [id])
    else held.push(id)
  }
  return out
}

/** The days a Date value falls in, as their dates: a day, a moment's day, each day of a range. */
export function dateValueDays(value: string): string[] {
  const v = parseDateValue(value)
  return v === null ? [] : dateValueDayList(v)
}

/**
 * The graph, whole. Asked with `joins`, it also says there what joins each
 * pair it links (`graph-lines.ts`), which a load has no use for.
 */
export function projectGraph(conn: Database, joins?: Joins): GraphProjection {
  // Trash IDs once — referenced repeatedly below as a set membership
  // check, which is cheaper than NOT IN subqueries in SQLite.
  const trashed = new Set<string>()
  for (const row of statement(conn, 'SELECT block_id FROM trash').all() as TrashRow[]) {
    trashed.add(row.block_id)
  }

  // Collect tagged block_ids and the tags they wear.
  const blockFirstTag = new Map<string, string>()
  const tagSet = new Set<string>()
  const supertagEdges: Array<[string, string]> = []
  {
    // ORDER BY is load-bearing: "first tag" is the block's first by name,
    // the order the file's heading keeps and a load reads, and that tag
    // decides the node's colour. A tag's time is not in the files, so a
    // load gives a row's tags one time, and an order by time made a kept
    // index and a rebuild colour a node apart (backlog #1741).
    const rows = conn
      .prepare('SELECT block_id, tag FROM block_tags ORDER BY block_id ASC, tag ASC')
      .all() as BlockTagRow[]
    for (const { block_id: blockId, tag } of rows) {
      if (isAnchor(blockId) || trashed.has(blockId)) {
        continue
      }
      if (!blockFirstTag.has(blockId)) {
        blockFirstTag.set(blockId, tag)
      }
      tagSet.add(tag)
      supertagEdges.push([blockId, tagNodeId(tag)])
    }
  }

  // Single-shot block-content fetch. Reading every block once, rather than
  // per candidate edge, is what keeps this off the N+1 path that once held
  // the connection for minutes on a 1k-block workspace.
  const blockContent = new Map<string, string>()
  // A tag's Fields container is configuration: its bindings are reference
  // placements of the property definitions, which drew the container and
  // every bound property as nodes. Edges that touch one are left out, so a
  // property shows only where something else links to it.
  const fieldsContainers = new Set<string>()
  // A code block's code holds no links (C3).
  const codeBlockIds = new Set<string>()
  {
    const rows = conn.prepare('SELECT id, content, kind FROM blocks').all() as BlockContentRow[]
    for (const { id, content, kind } of rows) {
      blockContent.set(id, content)
      if (kind === FIELDS_KIND) fieldsContainers.add(id)
      if (kind === CODE_KIND) codeBlockIds.add(id)
    }
  }

  // Mention-pill blocks: content is just `[[id:…]]` (with optional label).
  // These are not standalone concepts — they label a reference to another
  // block and otherwise have no content of their own. We hide them from
  // the graph (unless tagged) so they don't render as a duplicate of the
  // link target. See `isPureMentionBlock` for the precise rule.
  const pureMentionBlocks = new Set<string>()
  for (const [id, content] of blockContent) {
    if (!codeBlockIds.has(id) && isPureMentionBlock(content)) {
      pureMentionBlocks.add(id)
    }
  }
  const isHiddenPill = (id: string): boolean =>
    pureMentionBlocks.has(id) && !blockFirstTag.has(id)

  // First pass: collect all candidate link edges from four sources:
  //   1. Property-value references (block_property_values.ref_block_id)
  //   2. Date values, to the days they fall in
  //   3. Inline `[[id:UUID]]` links in block content
  //   4. Reference clones (placements.is_reference = 1) — parent → block
  // All are flattened into one (source, target) list, deduplicated. Mentions
  // and clones are merged: the graph view doesn't distinguish them.
  const rawEdgeSet = new Set<string>()
  const rawJoins: Joins = new Map()
  const link = (owner: string, target: string, by: string | null): void => {
    const pair = pairKey(owner, target)
    rawEdgeSet.add(pair)
    if (joins !== undefined) joinedBy(rawJoins, pair, [by])
  }
  {
    const rows = conn
      .prepare(
        `SELECT bp.block_id, bp.property_id, bp.key, bpv.ref_block_id
             FROM block_property_values bpv
             JOIN block_properties bp ON bp.id = bpv.property_id
             WHERE bpv.ref_block_id IS NOT NULL`,
      )
      .all() as RefEdgeRow[]
    for (const { block_id: owner, property_id: property, key, ref_block_id: target } of rows) {
      link(owner, target, fieldKey(property, key))
    }
  }
  // Date values reach the days they fall in, matched by date
  // (docs/plans/datetime.md, DT1): a range, each day of it that exists.
  const days = calendarDayHeadings(conn)
  {
    const dayByDate = daysByDate(days)
    const rows = conn
      .prepare(
        `SELECT bp.block_id AS owner, bp.property_id AS property, bp.key AS key, bpv.value AS value
             FROM block_property_values bpv
             JOIN block_properties bp ON bp.id = bpv.property_id
             WHERE ${DATE_FIELD_SQL} AND bpv.value != ''`,
      )
      .all() as Array<{ owner: string; property: string | null; key: string; value: string }>
    for (const { owner, property, key, value } of rows) {
      for (const iso of dateValueDays(value)) {
        for (const day of dayByDate.get(iso) ?? []) link(owner, day, fieldKey(property, key))
      }
    }
  }
  // Inline links live only in block content text. Scan once, build edges
  // wherever a `[[id:UUID]]` reference points at a block we know about.
  for (const [owner, content] of blockContent) {
    if (content.length === 0 || codeBlockIds.has(owner)) continue
    for (const target of extractInlineLinkTargets(content)) {
      if (blockContent.has(target)) {
        link(owner, target, null)
      }
    }
  }
  // Reference clones: a placement with is_reference=1 means the parent block
  // points at the child as a reference (drag-clone or @mention auto-promote).
  {
    const rows = conn
      .prepare(
        'SELECT parent_id, block_id FROM placements WHERE is_reference = 1 AND parent_id IS NOT NULL',
      )
      .all() as PlacementEdgeRow[]
    for (const { parent_id: parent, block_id: child } of rows) {
      link(parent, child, null)
    }
  }
  // Values that live only in their field draw no node: a link from one is
  // drawn from the rows holding it, and a link to one lands on them, so a
  // row's own value draws nothing (docs/plans/graph-values.md).
  const valueHolders = new Map<string, string[]>()
  for (const [value, holder] of statement(conn, `SELECT DISTINCT bpv.ref_block_id, bp.block_id FROM block_property_values bpv
         JOIN block_properties bp ON bp.id = bpv.property_id WHERE bpv.ref_block_id IS NOT NULL`, { raw: true })
    .all() as Array<[string, string]>) {
    const held = valueHolders.get(value)
    if (held === undefined) valueHolders.set(value, [holder])
    else held.push(holder)
  }
  const placed = new Set(conn.prepare('SELECT DISTINCT block_id FROM placements').pluck().all() as string[])
  const isFolded = (id: string): boolean =>
    valueHolders.has(id) && blockContent.has(id) && !placed.has(id) && !blockFirstTag.has(id) && !trashed.has(id)
  const folded = new Map<string, string[]>()
  for (const [value, holders] of valueHolders) if (isFolded(value)) folded.set(value, holders)
  const drawn = (id: string) => drawnAs(id, isFolded, value => valueHolders.get(value) ?? [])
  const drawnEdgeSet = new Set<string>()
  for (const key of rawEdgeSet) {
    const [owner, target] = splitPair(key)
    for (const s of drawn(owner)) {
      // A value's own links take the fields its row holds it by.
      const by = joins === undefined ? [] : s === owner ? (rawJoins.get(key) ?? []) : fieldsReaching(owner, s, isFolded, value => valueHolders.get(value) ?? [], rawJoins)
      for (const t of drawn(target)) {
        const pair = pairKey(s, t)
        drawnEdgeSet.add(pair)
        if (joins !== undefined) joinedBy(joins, pair, by)
      }
    }
  }

  const linkEdges: Array<[string, string]> = []
  for (const key of drawnEdgeSet) {
    const [owner, target] = splitPair(key)
    if (
      !isAnchor(owner) &&
      !isAnchor(target) &&
      owner !== target &&
      !trashed.has(owner) &&
      !trashed.has(target) &&
      // Both endpoints must reference real blocks we have content for.
      // (Targets of inline `[[id:…]]` to non-existent blocks are
      // already filtered above; this also drops clone edges to
      // already-deleted blocks not yet in trash.)
      blockContent.has(owner) &&
      blockContent.has(target) &&
      // Mention-pill blocks aren't real graph entities — drop any
      // edge that touches one. Also keeps them out of blockNodeIds
      // since the only way an untagged block enters that set is by
      // being an edge endpoint.
      !isHiddenPill(owner) &&
      !isHiddenPill(target) &&
      !fieldsContainers.has(owner) &&
      !fieldsContainers.has(target)
    ) {
      linkEdges.push([owner, target])
    }
  }

  // Final block node set: tagged blocks + every endpoint of a kept link edge.
  const blockNodeIds = new Set<string>(blockFirstTag.keys())
  for (const [a, b] of linkEdges) {
    blockNodeIds.add(a)
    blockNodeIds.add(b)
  }
  const options = new Set<string>()
  for (const id of statement(conn, OPTION_SQL, { pluck: true }).all() as string[]) if (!blockFirstTag.has(id)) options.add(id)
  return { blockFirstTag, tagSet, supertagEdges, linkEdges, blockNodeIds, days, options, folded }
}

/** Whether a day's heading names it as every other surface does ("Friday, 25 September"). */
export function dayLabel(heading: string): string | null {
  return calendarLabel('day', heading)
}

/**
 * A block node's label: a day's name, as everywhere else (docs/plans/datetree-names.md),
 * a Date value's own block as the cell shows it (DT1), a code block by its
 * first line (C3), a formula by its name (FX2, `labelOf`), otherwise its text with links as their labels and inline
 * code as its text (C2), cut at 80 characters.
 */
export function blockNodeLabel(content: string, kind: string | null, day: boolean): string {
  if (day) {
    const label = dayLabel(content)
    if (label !== null) return label
  }
  const code = kind === CODE_KIND
  const date = code ? null : dateBlockLabel(content)
  if (date !== null) return date
  const rendered = labelOf(content, kind, (text) => plainInline(renderInlineLinks(text)))
  const trimmed = rendered.trim()
  const empty = kind === 'search' ? UNTITLED_SEARCH_LABEL : '(empty)'
  return trimmed.length === 0 ? empty : truncateChars(trimmed, NODE_LABEL_MAX_CHARS)
}

/** A tag node's label. */
export function tagNodeLabel(tag: string): string {
  return `#${displayTagName(tag)}`
}

/** Each node's place saved, by its id: the Graph's saves by slot (`saveGraphPlaces`, graph-place-saves.ts), and a test's. */
export function writeGraphPositions(ctx: Ctx, rows: ReadonlyArray<readonly [id: string, x: number, y: number]>): void {
  if (rows.length === 0) {
    return
  }
  const now = clockNow()
  const stmt = statement(
    ctx.db,
    `INSERT INTO graph_node_positions (node_id, x, y, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(node_id) DO UPDATE SET
               x = excluded.x,
               y = excluded.y,
               updated_at = excluded.updated_at`,
  )
  // One transaction for the whole drag-release batch: a partially written
  // layout is worse than none, and this is also what keeps the per-row
  // INSERT cost off the fsync path. In whole pixels, as the folder's copy
  // keeps them (V2, `../workspace-files.ts`), so the index holds what a
  // rebuild from that copy holds.
  ctx.db.transaction(() => {
    for (const [id, x, y] of rows) stmt.run(id, Math.round(x), Math.round(y), now)
  })()
  // The windows' copies of the kept graph hear the places (EA14b).
  ctx.requestOrgSync()
}

