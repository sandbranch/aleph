// The properties the formula picker offers inside a field's brackets (FX4,
// docs/plans/fx4-formulas-in-fields.md 2.15): `[@Pr` or `[[Invoices]][Pr`.
// Whose properties the brackets read decides the list, matched by name as
// the picker matches words (`rankByWords`), up to 20:
// - THIS in a formula value: its holder's, in the order its Properties list
//   them, the value's own property left out;
// - THIS in a property's own formula: the properties of the tags binding the
//   definition, in binding order, the definition left out;
// - THIS in a tag's text formula (backlog #31, D1): the tag's fields you fill
//   in, the inherited ones first; no other node's, since it reads none;
// - THIS in a formula row, and a link to a single node: its own properties;
// - a link to a tag: the tag's, in binding order;
// - a link to a search node or a node with rows, and CHILDREN and ABOVE:
//   the properties of the first 200 rows, the most common first.
// - PARENT and ANCESTOR(…) (#1576): the node found above THIS, its own
//   properties where one value is taken (`own`), its rows' where a list is;
//   none there, the words of the error the formula would show; in a
//   property's own formula, every property, since each node's parent differs.
// - a property's name, where a function takes one (FX6, D11: `REFS(x; [`),
//   and a property across a list worked out as the formula runs (D7: after
//   a call that gives a list, SIBLINGS or ANCESTORS): every live property,
//   by name, up to 50, since the brackets read no node known while typing.
// THIS and a single node give each property's value there, as the formula
// would read it (`fieldsNow`), kept nowhere. Each read is a few statements
// whatever the workspace's size; a tag's bindings come from the lineage's
// cache. One node's properties are three statements however many it has
// (step 11): what the formula is, the node's properties in order with their
// names (`OWN_DEFS`), and the slots of the 20 offered with those their
// formulas link.

import {
  ancestorMissingWords,
  rankByWords,
  type FormulaAncestorBy,
  type FormulaCaret,
  type FormulaFieldAnswer,
  type FormulaFieldCandidate,
  type PrimitiveType,
} from '@aleph/shared'
import { statement } from '../db/statements.js'
import { listKindOf } from './formula-tag-lists.js'
import { firstPlace, readAncestor } from './formula-world.js'
import { searchResultIds } from './search.js'
import { effectiveFieldIds } from './tag-lineage.js'
import { tagsBinding, titleFields } from './formula-own-fields.js'
import type { Ctx } from './context.js'

/** Whose properties a field's brackets read: THIS, a link's node, its rows, or the rows above. */
export type FormulaFieldOf = NonNullable<FormulaCaret['field']>['of']

/** How many properties the list holds at most, of every property where the brackets name one (FX6, D11), and the rows read for the properties a list's rows have. */
const CANDIDATES = 20
const CANDIDATES_OF_ALL = 50
const ROWS = 200

/** A property definition as the list names it. */
interface Def {
  readonly id: string
  readonly name: string
  readonly type: PrimitiveType
}

/** Whose properties the list shows, in order, and the node whose values show beside them. */
interface Source {
  readonly defs: readonly Def[]
  readonly holder: string | null
}

const LIVE = 'NOT IN (SELECT block_id FROM trash)'

/**
 * What the formula `@self` is, in one statement: the definition it sits
 * under, when it is a property's own formula; the tag it sits under, when it
 * is that tag's text formula; a formula value's first live holder and the
 * property holding it.
 */
const SOURCE =
  `SELECT (SELECT p.parent_id FROM placements p JOIN property_definitions pd ON pd.id = p.parent_id WHERE p.block_id = @self AND p.parent_id ${LIVE} LIMIT 1), ` +
  `(SELECT p.parent_id FROM placements p JOIN tag_text_formulas f ON f.tag_id = p.parent_id WHERE p.block_id = @self AND p.parent_id ${LIVE} LIMIT 1), ` +
  'h.block_id, h.property_id FROM (SELECT 1) LEFT JOIN (' +
  'SELECT bp.block_id, bp.property_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
  `WHERE v.ref_block_id = @self AND bp.block_id ${LIVE} ORDER BY bp.created_at, bp.rowid LIMIT 1) h ON 1`

/**
 * The properties of `@node` with a live definition, as the picker names
 * them, in the order its Properties list them (`getBlockProperties`, which
 * `formula-field-candidates.test.ts` holds this to), those it hides left
 * out, in one statement however many it has:
 * - its tags' first, a tag at a time in the order the node got them (`t`);
 * - a tag's from the tags it extends and its own (`walk`: every way up its
 *   Extends, among live tags, each found by its own row of the kept lineage,
 *   so the read costs the node's tags whatever the workspace has; `anc`:
 *   each tag above once, at its least
 *   depth, by the way met first, `key` holding the place of each step in its
 *   tag's Extends), the farthest tag's first, tags at one depth in the order
 *   met, each tag's in its Fields' order (`b`);
 * - a property bound more than once up a tag listed where its nearest
 *   binding lists it, and one two tags of the node bring, with the first
 *   (`bound`);
 * - then those it holds a row of that no tag binds, in the rows' order.
 */
const OWN_DEFS =
  'WITH RECURSIVE t(n, name) AS (SELECT row_number() OVER (ORDER BY tag), tag FROM block_tags WHERE block_id = @node), ' +
  "walk(n, id, depth, key, path) AS (SELECT t.n, l.tag_id, 0, '', '/' || l.tag_id || '/' FROM t JOIN tag_lineage l ON l.tag = t.name AND l.depth = 0 " +
  "UNION ALL SELECT w.n, e.parent_id, w.depth + 1, w.key || printf('%08d', e.position), w.path || e.parent_id || '/' " +
  'FROM walk w JOIN tag_extends e ON e.tag_id = w.id JOIN tag_lineage l ON l.tag_id = e.parent_id AND l.ancestor_id = e.parent_id ' +
  "WHERE instr(w.path, '/' || e.parent_id || '/') = 0), " +
  'anc(n, id, depth, key) AS (SELECT n, id, depth, key FROM (' +
  'SELECT n, id, depth, key, row_number() OVER (PARTITION BY n, id ORDER BY depth, key) AS r FROM walk) WHERE r = 1), ' +
  // Named apart from every table's alias: a plan's scan of it would read as a scan of that table (`db/whole-scans.ts`).
  'binds(n, def, depth, key, pos) AS (' +
  'SELECT a.n, tp.property_id, a.depth, a.key, tp.position FROM anc a JOIN tag_lineage l ON l.tag_id = a.id AND l.ancestor_id = a.id ' +
  'JOIN tag_properties tp ON tp.tag = l.tag ' +
  // A tag with no live block has its own bindings alone.
  "UNION ALL SELECT t.n, tp.property_id, 0, '', tp.position FROM t JOIN tag_properties tp ON tp.tag = t.name " +
  'WHERE NOT EXISTS (SELECT 1 FROM tag_lineage l WHERE l.tag = t.name)), ' +
  'bound(def, n, depth, key, pos) AS (SELECT def, n, depth, key, pos FROM (' +
  'SELECT def, n, depth, key, pos, row_number() OVER (PARTITION BY def ORDER BY n, depth, key, pos) AS r FROM binds) WHERE r = 1), ' +
  'own(def, part, n, far, key, pos, created, row) AS (' +
  "SELECT def, 0, n, -depth, key, pos, 0, 0 FROM bound UNION ALL SELECT bp.property_id, 1, 0, 0, '', 0, MIN(bp.created_at), MIN(bp.rowid) " +
  'FROM block_properties bp WHERE bp.block_id = @node AND bp.property_id IS NOT NULL AND bp.property_id NOT IN (SELECT def FROM bound) GROUP BY bp.property_id) ' +
  'SELECT pd.id, d.content, pd.type FROM own o JOIN property_definitions pd ON pd.id = o.def JOIN blocks d ON d.id = pd.id ' +
  `WHERE pd.id ${LIVE} AND NOT (o.part = 0 AND EXISTS (SELECT 1 FROM block_hidden_fields hf WHERE hf.block_id = @node AND hf.property_id = pd.id) ` +
  'AND NOT EXISTS (SELECT 1 FROM block_properties bp WHERE bp.block_id = @node AND bp.property_id = pd.id)) ' +
  'ORDER BY o.part, o.n, o.far, o.key, o.pos, o.created, o.row'

const ROWS_FIRST = `SELECT p.block_id FROM placements p WHERE p.parent_id = ? AND p.block_id ${LIVE} ORDER BY p.position, p.rowid LIMIT ${String(ROWS)}`
const ROWS_ABOVE =
  `SELECT p.block_id FROM placements p WHERE p.parent_id = ? AND p.block_id ${LIVE} ` +
  `AND (p.position < ? OR (p.position = ? AND p.rowid < ?)) ORDER BY p.position DESC, p.rowid DESC LIMIT ${String(ROWS)}`

/** The rows' tags and their own properties, in one statement each, in the order a node's Properties list them. */
const ROWS_TAGS = 'SELECT block_id, tag FROM block_tags WHERE block_id IN (SELECT value FROM json_each(?)) ORDER BY tag'
const ROWS_DEFS =
  'SELECT block_id, property_id FROM block_properties WHERE block_id IN (SELECT value FROM json_each(?)) AND property_id IS NOT NULL ORDER BY created_at, rowid'

const DEFS_NAMED =
  'SELECT pd.id, b.content, pd.type FROM property_definitions pd JOIN blocks b ON b.id = pd.id ' +
  `WHERE pd.id IN (SELECT value FROM json_each(?)) AND pd.id ${LIVE}`
/** Every live property, by name, case aside. */
const DEFS_ALL = `SELECT pd.id, b.content, pd.type FROM property_definitions pd JOIN blocks b ON b.id = pd.id WHERE pd.id ${LIVE} ORDER BY b.content COLLATE NOCASE, b.content`

/**
 * The properties a field's brackets in the formula `self` offer for what is
 * typed in them, up to 20, each with its value on the node the brackets
 * read where that is one node.
 */
export async function formulaFieldCandidates(ctx: Ctx, self: string, of: FormulaFieldOf, query: string, own = false): Promise<FormulaFieldCandidate[]> {
  return [...(await formulaFieldAnswer(ctx, { self, of, own, query })).fields]
}

/** The properties a field's brackets offer, as `formulaFieldCandidates` gives them, with the words for a node above that isn't there (#1576). */
export async function formulaFieldAnswer(
  ctx: Ctx,
  { self, of, own, query }: { self: string; of: FormulaFieldOf; own: boolean; query: string },
): Promise<FormulaFieldAnswer> {
  // A property's name reads no node, and a list worked out as the formula runs none known yet: no statement asks what the formula is.
  const source = of === 'all' ? null : await sourceOf(ctx, self, of, own)
  if (source !== null && 'missing' in source) return { fields: [], missing: source.missing }
  const defs = source === null ? allDefs(ctx) : source.defs
  const ranked = rankByWords(defs, query.trim(), (d) => d.name, 0)
    .slice(0, of === 'all' ? CANDIDATES_OF_ALL : CANDIDATES)
    .map((r) => r.item)
  const holder = source?.holder ?? null
  // The node's slots of the properties offered, and of those their formulas link, in one statement.
  const values =
    holder === null || ranked.length === 0
      ? undefined
      : ctx.formulas?.fieldsNow(
          ctx,
          [holder],
          ranked.map((d) => d.id),
        )[0]
  return {
    fields: ranked.map((d, i): FormulaFieldCandidate => {
      const value = values?.[i]
      return value === undefined ? d : { ...d, value }
    }),
  }
}

/** Whose properties the brackets read, in order; null where no node's are known, so every property is offered. */
async function sourceOf(ctx: Ctx, self: string, of: Exclude<FormulaFieldOf, 'all'>, own: boolean): Promise<Source | { missing: string } | null> {
  const [column, title, holder, held] = statement(ctx.db, SOURCE, { raw: true }).get({ self }) as [string | null, string | null, string | null, string | null]
  const named = (defs: readonly string[]): Source => ({ defs: namedDefs(ctx, defs), holder: null })
  // A tag's text formula reads the row it builds alone (backlog #31, D2): THIS's are the tag's fields you fill in, and no other node's are read.
  if (title !== null) return { defs: of === 'this' ? titleFields(ctx, title).map(({ id, name, type }) => ({ id, name, type })) : [], holder: null }
  if (column !== null) {
    // A property's own formula reads each node that has the property: THIS
    // is any of them, CHILDREN and ABOVE any node's rows (taken default).
    return of === 'this' ? named(tagsBinding(ctx, column).filter((d) => d !== column)) : null
  }
  const node = holder ?? self
  if (of === 'this') return { defs: ownDefs(ctx, node).filter((d) => d.id !== held), holder: node }
  if (of === 'children') return named(commonDefs(ctx, rowIds(ctx, node)))
  if (of === 'above') return named(commonDefs(ctx, rowsAbove(ctx, node)))
  if (typeof of === 'object' && 'link' in of) return own ? { defs: ownDefs(ctx, of.link), holder: of.link } : linked(ctx, of.link)
  return above(ctx, node, of === 'parent' ? { levels: 1 } : of.ancestor, own)
}

/**
 * After PARENT or ANCESTOR(…) (#1576): the node found above `node`, its own
 * where `own`, else as a link to it; none there, the words of the formula's
 * error; null, so any property, for a count worked out and for no tag.
 */
async function above(ctx: Ctx, node: string, by: FormulaAncestorBy | null, own: boolean): Promise<Source | { missing: string } | null> {
  if (by === null) return null
  const found = readAncestor(ctx.db, node, by).found
  if ('node' in found) return own ? { defs: ownDefs(ctx, found.node), holder: found.node } : linked(ctx, found.node)
  if (found.none === 'top') return { missing: ancestorMissingWords('no-ancestor', { levels: 'levels' in by ? by.levels : null }) }
  if (found.none === 'untagged' && 'tag' in by) return { missing: ancestorMissingWords('untagged', { tag: tagName(ctx, by.tag) }) }
  return null
}

/** A tag block's name, as a formula's link to it is labelled. */
function tagName(ctx: Ctx, id: string): string {
  return (statement(ctx.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | undefined) ?? ''
}

/** A link's node: a tag's bindings, a list's rows' properties, or one node's own with its values. */
async function linked(ctx: Ctx, id: string): Promise<Source> {
  const kind = listKindOf(ctx.db, id)
  const named = (defs: readonly string[]): Source => ({ defs: namedDefs(ctx, defs), holder: null })
  if (kind.kind === 'gone') return named([])
  if (kind.kind === 'tag') {
    const name = statement(ctx.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string
    return named(effectiveFieldIds(ctx.db, name))
  }
  if (kind.kind === 'search') return named(commonDefs(ctx, (await searchResultIds(ctx, id)).slice(0, ROWS)))
  const rows = rowIds(ctx, id)
  return rows.length > 0 ? named(commonDefs(ctx, rows)) : { defs: ownDefs(ctx, id), holder: id }
}

/** A node's properties with a live definition, in the order its Properties list them, those it hides left out. */
function ownDefs(ctx: Ctx, node: string): Def[] {
  return (statement(ctx.db, OWN_DEFS, { raw: true }).all({ node }) as Array<[string, string, PrimitiveType]>).map(([id, name, type]) => ({ id, name, type }))
}

function rowIds(ctx: Ctx, parent: string): string[] {
  return statement(ctx.db, ROWS_FIRST, { pluck: true }).all(parent) as string[]
}

/** The rows above a node's first place, nearest first. */
function rowsAbove(ctx: Ctx, node: string): string[] {
  const place = firstPlace(ctx.db, node)
  if (place === null) return []
  return statement(ctx.db, ROWS_ABOVE, { pluck: true }).all(place.parent, place.position, place.position, place.rowid) as string[]
}

/** The properties the rows have, their tags' and their own, the one most rows have first, then as the first row lists them. */
function commonDefs(ctx: Ctx, rows: readonly string[]): string[] {
  if (rows.length === 0) return []
  const json = JSON.stringify(rows)
  const byRow = new Map<string, Set<string>>()
  const add = (row: string, def: string) => {
    let defs = byRow.get(row)
    if (defs === undefined) byRow.set(row, (defs = new Set()))
    defs.add(def)
  }
  // Each tag's fields read once: the lineage's cache asks the index whether it is current at every read.
  const fields = new Map<string, readonly string[]>()
  for (const [row, tag] of statement(ctx.db, ROWS_TAGS, { raw: true }).all(json) as Array<[string, string]>) {
    let defs = fields.get(tag)
    if (defs === undefined) fields.set(tag, (defs = effectiveFieldIds(ctx.db, tag)))
    for (const def of defs) add(row, def)
  }
  for (const [row, def] of statement(ctx.db, ROWS_DEFS, { raw: true }).all(json) as Array<[string, string]>) add(row, def)
  const counts = new Map<string, number>()
  for (const row of rows) for (const def of byRow.get(row) ?? []) counts.set(def, (counts.get(def) ?? 0) + 1)
  return [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))
}

/** The named definitions still live, in the order named. */
function namedDefs(ctx: Ctx, ids: readonly string[]): Def[] {
  if (ids.length === 0) return []
  const rows = statement(ctx.db, DEFS_NAMED, { raw: true }).all(JSON.stringify(ids)) as Array<[string, string, PrimitiveType]>
  const byId = new Map(rows.map(([id, name, type]) => [id, { id, name, type }]))
  return ids.flatMap((id) => {
    const def = byId.get(id)
    return def === undefined ? [] : [def]
  })
}

function allDefs(ctx: Ctx): Def[] {
  return (statement(ctx.db, DEFS_ALL, { raw: true }).all() as Array<[string, string, PrimitiveType]>).map(([id, name, type]) => ({ id, name, type }))
}
