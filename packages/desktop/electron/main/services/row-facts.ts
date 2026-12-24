// What a row draws beside its text, read with its list (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md §3): the places an edit
// to it reaches, whether it has fields, whether one holds a value and
// whether one fills as a tag comes, its own list's rows and tasks, and the
// tags of the nodes its text links to, which tint those links.
// With the counts and the clone mark `finishRows` gives every row, a row
// that carries them reads nothing for its badges and its bullet as it
// mounts, where it asked for its counts, its places and its whole fields.
//
// `row-facts.test.ts` holds each fact to the per-block read it replaces
// (`getPlaceCount`, `getBlockProperties`) over the writer's cases and walk.

import { CODE_KIND, FORMULA_KIND, repeatOrgDates, type KeptFormula, type RowFacts, present } from '@aleph/shared'
import type { Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { effectiveFieldIds } from './tag-lineage.js'
import { schemaList } from './views.js'
import { listRows } from './list-rows.js'

const IN = 'IN (SELECT value FROM json_each(?))'

/**
 * How many of a list's rows carry their facts, in the order it shows them
 * (EA6, Question 4): more than a window draws, for 1.7 ms of a read at
 * 100,000 blocks. A row past them reads its own as it mounts, as every row
 * did before EA6, so the Library's 27,891 rows there read no facts they
 * won't draw (167 ms for all of them). EA10's windows read the rows in
 * view, and take the cap out.
 */
export const ROW_FACTS_CAP = 500

/** The blocks whose tag fills a field as it comes, added to `fills`. */
function fillingBlocks(db: Ctx['db'], tags: ReadonlyArray<[string, string]>, fieldsOf: ReadonlyMap<string, string[]>, bound: readonly string[], fills: Set<string>): void {
  // The fields a tag fills as it comes, as `addTag` fills them: from the row
  // above where switched on (`fillFromParent`), then a default (FD4,
  // `applyFieldDefaults`); a field a variable sets takes neither.
  const filling = new Set(
    statement(
      db,
      `SELECT id FROM property_definitions WHERE id ${IN} AND id NOT IN (SELECT block_id FROM trash) AND set_by IS NULL
         AND (from_parent = 1 OR (default_value IS NOT NULL AND default_value <> ''))`,
      { pluck: true },
    ).all(JSON.stringify(bound)) as string[],
  )
  if (filling.size === 0) return
  const pairs: Array<[string, string]> = []
  for (const [blockId, tag] of tags) for (const pid of present(fieldsOf.get(tag))) if (filling.has(pid)) pairs.push([blockId, pid])
  if (pairs.length === 0) return
  // Each such field the block holds no value in and didn't take off.
  for (const id of statement(
    db,
    `SELECT DISTINCT json_extract(j.value, '$[0]') FROM json_each(?) j
      WHERE NOT EXISTS (SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id
                         WHERE bp.block_id = json_extract(j.value, '$[0]') AND bp.property_id = json_extract(j.value, '$[1]'))
        AND NOT EXISTS (SELECT 1 FROM block_hidden_fields h
                         WHERE h.block_id = json_extract(j.value, '$[0]') AND h.property_id = json_extract(j.value, '$[1]'))`,
    { pluck: true },
  ).all(JSON.stringify(pairs)) as string[]) {
    fills.add(id)
  }
}

/**
 * Each block's fields, as its bullet reads them from `getBlockProperties`:
 * `held` when a field of it holds a value, `shown` when a tag of it binds a
 * live field and none holds one, `none` else. Two statements and one per
 * tag the blocks carry (`effectiveFieldIds`, kept per index). And `fills`,
 * the blocks with a field that fills as a tag comes (`RowFacts.fills`): two
 * statements more, where a tag binds such a field.
 */
export function batchFieldFacts(ctx: Ctx, blockIds: readonly string[]): { fields: Map<string, RowFacts['fields']>; fills: Set<string> } {
  const { db } = ctx
  const out = new Map<string, RowFacts['fields']>()
  const fills = new Set<string>()
  if (blockIds.length === 0) return { fields: out, fills }
  const ids = JSON.stringify([...new Set(blockIds)])
  // A stored field holds a value: an ad-hoc one, or one whose definition lives.
  for (const id of statement(
    db,
    `SELECT DISTINCT bp.block_id FROM block_properties bp
      WHERE bp.block_id ${IN}
        AND (bp.property_id IS NULL OR bp.property_id NOT IN (SELECT block_id FROM trash))
        AND EXISTS (SELECT 1 FROM block_property_values v WHERE v.property_id = bp.id)`,
    { pluck: true },
  ).all(ids) as string[]) {
    out.set(id, 'held')
  }
  // A tag binds a field whose definition lives: the field shows, empty or not.
  const tags = statement(db, `SELECT block_id, tag FROM block_tags WHERE block_id ${IN}`, { raw: true }).all(ids) as Array<[string, string]>
  if (tags.length === 0) return { fields: out, fills }
  const fieldsOf = new Map<string, string[]>()
  for (const [, tag] of tags) if (!fieldsOf.has(tag)) fieldsOf.set(tag, effectiveFieldIds(db, tag))
  const bound = [...new Set([...fieldsOf.values()].flat())]
  if (bound.length === 0) return { fields: out, fills }
  const live = new Set(
    statement(db, `SELECT id FROM property_definitions WHERE id ${IN} AND id NOT IN (SELECT block_id FROM trash)`, { pluck: true }).all(
      JSON.stringify(bound),
    ) as string[],
  )
  for (const [blockId, tag] of tags) {
    if (out.has(blockId)) continue
    if (present(fieldsOf.get(tag)).some(pid => live.has(pid))) out.set(blockId, 'shown')
  }
  fillingBlocks(db, tags, fieldsOf, bound, fills)
  return { fields: out, fills }
}

/**
 * Each block's own list, as `getChildren` lists it: its rows, and its rows
 * that are tasks and done. A trashed block's rows are its own (the Trash
 * opens them), and a view that hides done tasks hides them from both.
 */
export function batchChildFacts(ctx: Ctx, blockIds: readonly string[]): Map<string, Pick<RowFacts, 'children' | 'tasks'>> {
  const out = new Map<string, Pick<RowFacts, 'children' | 'tasks'>>()
  if (blockIds.length === 0) return out
  // Each list's counts are kept (EA15b part 5b, `list-rows.ts`): a row read
  // for each, where a count walked every row of each list.
  const kept = listRows(ctx.db, blockIds)
  if (kept.size === 0) return out
  const hiding = new Set(
    statement(ctx.db, `SELECT v.block_id FROM block_views v WHERE v.block_id ${IN} AND v.hide_done = 1 AND NOT ${schemaList('v.block_id')}`, { pluck: true }).all(
      JSON.stringify([...kept.keys()]),
    ) as string[],
  )
  for (const [id, list] of kept) {
    const hidden = hiding.has(id) ? list.done : 0
    const children = list.rows - hidden
    if (children === 0) continue
    out.set(id, { children, tasks: { done: list.done - hidden, total: list.tasks - hidden } })
  }
  return out
}

/**
 * Each list's count of its rows and of its tasks, as a row's facts give its
 * own list's (`batchChildFacts`): what a hoisted title counts for its "2/5"
 * without reading its list, which a long one holds in part (EA10).
 */
export function listCounts(ctx: Ctx, blockIds: readonly string[]): Record<string, Pick<RowFacts, 'children' | 'tasks'>> {
  const counts = batchChildFacts(ctx, blockIds)
  const out: Record<string, Pick<RowFacts, 'children' | 'tasks'>> = {}
  for (const id of blockIds) out[id] = counts.get(id) ?? { children: 0, tasks: { done: 0, total: 0 } }
  return out
}

/**
 * Each block's links to nodes, with the tags of each node they link to, in
 * the order it carries them: what a link's tint is drawn from (EA6, Question
 * 3). A node in the trash, or one no block is, maps to null: a link to it
 * takes no tint, and the window knows the row links to it, so a restore
 * reads the row's list again.
 */
function batchLinkFacts(ctx: Ctx, blockIds: readonly string[]): Map<string, Record<string, string[] | null>> {
  const out = new Map<string, Record<string, string[] | null>>()
  if (blockIds.length === 0) return out
  const links = statement(
    ctx.db,
    `SELECT l.source_id, l.target FROM block_links l
      WHERE l.source_kind = 'block' AND l.source_id ${IN} AND l.kind = 'id'
      ORDER BY l.source_id, l.target`,
    { raw: true },
  ).all(JSON.stringify([...new Set(blockIds)])) as Array<[string, string]>
  if (links.length === 0) return out
  const tags = linkTags(ctx, links.map(([, target]) => target))
  for (const [source, target] of links) {
    let own = out.get(source)
    if (own === undefined) out.set(source, (own = {}))
    own[target] = tags[target] ?? null
  }
  return out
}

/**
 * The tags of each node among `ids`, in the order it carries them: none for
 * a node with none, null for one in the trash or no block. What a link to it
 * is tinted by: the window reads it for a link no list's read brought
 * (`get_link_tags`).
 */
export function linkTags(ctx: Ctx, ids: readonly string[]): Record<string, string[] | null> {
  const out: Record<string, string[] | null> = {}
  if (ids.length === 0) return out
  const asked = [...new Set(ids)]
  for (const id of asked) out[id] = null
  const json = JSON.stringify(asked)
  for (const id of statement(ctx.db, `SELECT id FROM blocks WHERE id ${IN} AND id NOT IN (SELECT block_id FROM trash)`, { pluck: true }).all(
    json,
  ) as string[]) {
    out[id] = []
  }
  for (const [id, tag] of statement(
    ctx.db,
    `SELECT block_id, tag FROM block_tags WHERE block_id ${IN} AND implied = 0 AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY block_id, tag`,
    { raw: true },
  ).all(json) as Array<[string, string]>) {
    out[id]?.push(tag)
  }
  return out
}

/**
 * The open tasks among `blockIds` that a tick moves on and leaves open, as
 * `repeatTask` finds them (DT3): a stamp with a repeater on the planning
 * line, in the note, or in a Date value held by no place of its own. And
 * the blocks with dates a row's read doesn't bring (`dated`): a planning
 * line, or a repeat done.
 */
/**
 * Where each block came from, where it has any of it: its origin, the app
 * that changed it since your last edit (F6), and the place it was made in
 * (docs/plans/where-made.md).
 */
function batchOriginFacts(ctx: Ctx, blockIds: readonly string[]): Map<string, Pick<RowFacts, 'origin' | 'changedBy' | 'madeAt'>> {
  const out = new Map<string, Pick<RowFacts, 'origin' | 'changedBy' | 'madeAt'>>()
  if (blockIds.length === 0) return out
  for (const [id, origin, changedBy, madeAt] of statement(
    ctx.db,
    `SELECT id, origin, changed_by, made_at FROM blocks
      WHERE id ${IN} AND (origin IS NOT NULL OR changed_by IS NOT NULL OR made_at IS NOT NULL)`,
    { raw: true },
  ).all(JSON.stringify([...new Set(blockIds)])) as Array<[string, string | null, string | null, string | null]>) {
    out.set(id, {
      ...(origin !== null && origin !== '' ? { origin } : {}),
      ...(changedBy !== null && changedBy !== '' ? { changedBy } : {}),
      ...(madeAt !== null ? { madeAt } : {}),
    })
  }
  return out
}

function batchDateFacts(ctx: Ctx, blockIds: readonly string[]): { repeats: Set<string>; dated: Set<string> } {
  const out = new Set<string>()
  const dated = new Set<string>()
  if (blockIds.length === 0) return { repeats: out, dated }
  const repeats = (text: string | null) => text !== null && text.includes('<') && repeatOrgDates(text, new Date(0)) !== null
  const rows = statement(
    ctx.db,
    `SELECT id, planning, note, task_state = 'todo', last_repeat IS NOT NULL FROM blocks
      WHERE id ${IN} AND (task_state = 'todo' OR planning IS NOT NULL OR last_repeat IS NOT NULL)`,
    { raw: true },
  ).all(JSON.stringify([...new Set(blockIds)])) as Array<[string, string | null, string | null, number, number]>
  for (const [id, planning, , , repeated] of rows) if ((planning !== null && planning !== '') || repeated === 1) dated.add(id)
  const open = rows.filter(([, , , todo]) => todo === 1)
  if (open.length === 0) return { repeats: out, dated }
  for (const [id, planning, note] of open) if (repeats(planning) || repeats(note)) out.add(id)
  for (const [id, content] of statement(
    ctx.db,
    `SELECT bp.block_id, vb.content FROM block_property_values bpv
       JOIN block_properties bp ON bp.id = bpv.property_id
       JOIN blocks vb ON vb.id = bpv.ref_block_id
      WHERE bp.block_id ${IN} AND instr(vb.content, '<') > 0
        AND vb.id NOT IN (SELECT block_id FROM placements)`,
    { raw: true },
  ).all(JSON.stringify(open.map(([id]) => id))) as Array<[string, string]>) {
    if (repeats(content)) out.add(id)
  }
  return { repeats: out, dated }
}

/** A row's block as its facts read it: its text for the formulas it holds (FX5), where the list's read brought it. */
interface FactsBlock {
  id: string
  kind?: string | null
  content?: string
}

/**
 * Give each row its facts, the first `cap` of `rows` in their order: a
 * window's every row (EA10), a whole list's first `ROW_FACTS_CAP`.
 * `places` is each block's count of places as the clone rule counts them
 * (`batchPlaceCounts`, docs/plans/exact-clones.md: rows, stand-ins and the
 * fields that hold it, the Library entry and pins left out), which
 * `finishRows` read for each row's clone mark: the places an edit reaches.
 */
export function attachRowFacts(
  ctx: Ctx,
  all: Array<{ block: FactsBlock; facts?: RowFacts }>,
  places: ReadonlyMap<string, { places: number }>,
  cap = ROW_FACTS_CAP,
): void {
  const rows = all.length > cap ? all.slice(0, cap) : all
  if (rows.length === 0) return
  const ids = rows.map(r => r.block.id)
  const { fields, fills } = batchFieldFacts(ctx, ids)
  const lists = batchChildFacts(ctx, ids)
  const links = batchLinkFacts(ctx, ids)
  const dates = batchDateFacts(ctx, ids)
  const origins = batchOriginFacts(ctx, ids)
  const inline = batchInlineFacts(ctx, rows)
  for (const row of rows) {
    const id = row.block.id
    const held = inline.get(id)
    row.facts = {
      places: places.get(id)?.places ?? 0,
      fields: fields.get(id) ?? 'none',
      ...(fills.has(id) ? { fills: true as const } : {}),
      ...(lists.get(id) ?? { children: 0, tasks: { done: 0, total: 0 } }),
      links: links.get(id) ?? {},
      ...(dates.repeats.has(id) ? { repeats: true as const } : {}),
      ...(dates.dated.has(id) ? { dated: true as const } : {}),
      ...origins.get(id),
      ...formulaFact(ctx, row.block),
      ...(held !== undefined ? { inline: held } : {}),
    }
  }
}

const NO_INLINE: ReadonlyMap<string, Record<string, KeptFormula>> = new Map()

/**
 * The values of the formulas in the rows' texts, by row (FX5 2.15), from
 * the keeper in one call for them all: the rows whose text holds `{=`, a
 * formula row and a code block aside, whose braces are their own (2.7).
 * None with no keeper.
 */
function batchInlineFacts(ctx: Ctx, rows: ReadonlyArray<{ block: FactsBlock }>): ReadonlyMap<string, Record<string, KeptFormula>> {
  if (ctx.formulas === undefined) return NO_INLINE
  const held: Array<{ id: string; content: string }> = []
  for (const { block } of rows) {
    if (block.content?.includes('{=') === true && block.kind !== FORMULA_KIND && block.kind !== CODE_KIND) held.push({ id: block.id, content: block.content })
  }
  return held.length === 0 ? NO_INLINE : ctx.formulas.inlineFacts(ctx, held)
}

/** A formula row's value as the keeper holds it, or pending (FX2); nothing for another row, or with no keeper. */
function formulaFact(ctx: Ctx, block: { id: string; kind?: string | null }): { formula?: KeptFormula } {
  if (ctx.formulas === undefined || block.kind !== FORMULA_KIND) return {}
  return { formula: ctx.formulas.fact(block.id) ?? { pending: true } }
}
