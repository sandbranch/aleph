// How a link's label follows its target (docs/plans/other-names.md).
//
// A mention is `[[id:X][label]]` and a value carries its label on its drawer
// line, as a trail's `:FROM:` and `:TO:` do (TQ3). Nothing records whether a
// label follows the node: a label equal to the node's main name follows
// renames of it, a label equal to one of its other names follows edits of
// that name, and any other is the user's own. A value's label that follows
// the main name is stored empty and read from the node (EA15b part 2,
// `value-labels.ts`), so a rename rewrites the mentions and trails alone.
//
// A rename relabels once, when the edit ends. The editor saves every 300 ms
// while you type, and relabelling at each save walked the rename through
// every state the typing passed: "marta" to "Marta Pereira" passes through
// "Marta", and a mention labelled "Marta" by hand, or an other name "Marta",
// followed from there on. So a typing save defers the labels
// (`deferLabels`), and `settleLabels` relabels from the text the block had
// before the first deferred save to the text it has now. Another write of the
// text before that end (Enter's split) relabels at once from that text too,
// and its undo leaves the labels waiting again (`typedFrom`).

import type { Database } from 'better-sqlite3'
import { formatOrgLink, type RelabelReceipt, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { blockLabel, notCode } from './code-blocks.js'
import { type Ctx } from './context.js'
import { namesColumn, readNames } from './names.js'
import { labelFollows, shownLabel } from './value-labels.js'

/** One label's change: a block's text, or a value's label, before and after. */
interface Change { id: string; before: string; after: string }

/**
 * Every `[[id:<id>][from]]` in another block's text, as `[[id:<id>][to]]`.
 * A link with any other label is left alone: the match misses it. Returns
 * each text it changed. The rows keep their edit time: the rename edited
 * the node alone, and the document keeps a label that follows as the link
 * alone, so a rename is one change between devices (EA13, question 9).
 */
export function rewriteMentionLabels(db: Database, id: string, from: string, to: string): Change[] {
  if (from === '' || from === to) return []
  const oldPattern = formatOrgLink(id, from)
  const newPattern = formatOrgLink(id, to)
  // The links table narrows to the blocks linking to it (EA5); the
  // `includes` below to the ones holding the label.
  const candidates = statement(
    db,
    `SELECT b.id, b.content FROM block_links l JOIN blocks b ON b.id = l.source_id
      WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block'
        AND b.id NOT IN (SELECT block_id FROM trash)
        AND ${notCode('b')}
        AND b.id != ?`,
  ).all(id, id) as Array<{ id: string; content: string }>
  const update = statement(db, 'UPDATE blocks SET content = ? WHERE id = ?')
  const touched: Change[] = []
  for (const candidate of candidates) {
    if (!candidate.content.includes(oldPattern)) continue
    const updated = candidate.content.split(oldPattern).join(newPattern)
    update.run(updated, candidate.id)
    touched.push({ id: candidate.id, before: candidate.content, after: updated })
  }
  return touched
}

/**
 * The values pointing at `id` labelled `from` take `to`: a label equal to
 * one of the node's other names follows edits of that name (`setOtherNames`).
 * A label that follows the main name is stored empty and read from the node
 * (EA15b part 2), so a rename writes none. Returns each label it changed.
 */
export function rewriteValueLabels(db: Database, id: string, from: string, to: string, now: number): Change[] {
  if (from === '' || from === to) return []
  const which = 'WHERE ref_block_id = ? AND value = ?'
  const rows = statement(db, `SELECT id, value FROM block_property_values ${which}`).all(id, from) as Array<{
    id: string
    value: string
  }>
  if (rows.length === 0) return []
  statement(db, `UPDATE block_property_values SET value = ?, updated_at = ? ${which}`).run(to, now, id, from)
  return rows.map((r) => ({ id: r.id, before: r.value, after: to }))
}

/**
 * The labels of your own on values pointing at `id` that its new text names
 * exactly: they follow it from here on, stored empty, as a load of the files
 * stores them (EA15b part 2, migration v40). At the edit's end alone, so the
 * names a typing passes through take none. Returns each label it emptied.
 */
export function followRenamedLabels(db: Database, id: string, toContent: string, kind: string | null, now: number): Change[] {
  const rows = statement(
    db,
    "SELECT v.id, v.value FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id = ? AND v.value != '' " +
      "AND NOT EXISTS (SELECT 1 FROM property_definitions pd WHERE pd.id = bp.property_id AND pd.type = 'date')",
  ).all(id) as Array<{
    id: string
    value: string
  }>
  const empty = statement(db, "UPDATE block_property_values SET value = '', updated_at = ? WHERE id = ?")
  const touched: Change[] = []
  for (const r of rows) {
    if (!labelFollows(r.value, toContent, kind)) continue
    empty.run(now, r.id)
    touched.push({ id: r.id, before: r.value, after: '' })
  }
  return touched
}

/** A trail's end, `:FROM:` or `:TO:`, whose label changed. */
interface TrailChange { id: string; end: 'from' | 'to'; before: string; after: string }

/**
 * The trails whose question names `id` labelled `from` take `to`, as a
 * mention's label does (TQ3, docs/plans/trail-queries.md). Returns each end
 * it changed.
 */
export function rewriteTrailLabels(db: Database, id: string, from: string, to: string, now: number): TrailChange[] {
  if (from === '' || from === to) return []
  const touched: TrailChange[] = []
  for (const end of ['from', 'to'] as const) {
    const which = `WHERE ${end}_id = ? AND ${end}_label = ?`
    const rows = statement(db, `SELECT block_id FROM block_trails ${which}`, { pluck: true }).all(id, from) as string[]
    if (rows.length === 0) continue
    statement(db, `UPDATE block_trails SET ${end}_label = ?, updated_at = ? ${which}`).run(to, now, id, from)
    for (const trail of rows) touched.push({ id: trail, end, before: from, after: to })
  }
  return touched
}

/** A block's text and its kind, which its name is read from together (`blockLabel`). */
export interface NamedText { content: string; kind: string | null }

/**
 * The block's main name went from `from`'s to `to`'s, each read under its
 * own kind, so a change of kind relabels as a change of text does (backlog
 * #1730): the labels that followed it follow. A mention's and a trail end's
 * are rewritten, in the rows that hold them. A value's is stored empty and
 * read from the node (EA15b part 2, E22), so a rename writes none of them; a
 * label of your own that the new name equals follows from here on. Another
 * name the main name now equals is dropped, and its labels follow the main
 * name from here on. Returns what changed, for undo to put back
 * (`restoreLabels`), or null when nothing did.
 */
export function relabelRename(db: Database, id: string, from: NamedText, to: NamedText, now: number): RelabelReceipt | null {
  if (from.content === to.content && from.kind === to.kind) return null
  const values = followRenamedLabels(db, id, to.content, to.kind, now)
  // A rewrite from an empty name changes nothing.
  const old = from.content !== '' ? blockLabel(from.content, from.kind) : ''
  const main = blockLabel(to.content, to.kind)
  const texts = rewriteMentionLabels(db, id, old, main)
  const trails = rewriteTrailLabels(db, id, old, main, now)
  const row = statement(db, 'SELECT aliases, geo FROM blocks WHERE id = ?').get(id) as { aliases: string | null; geo: string | null } | undefined
  const column = row?.aliases ?? null
  const names = readNames(column)
  // A place renamed keeps the name it had among its other names
  // (docs/plans/own-tags-and-fields.md): the lookup that named it Porto
  // finds your Oporto by it, and a search for Porto too.
  const keepOld = row?.geo != null && old !== '' && old !== main && !names.includes(old)
  let namesChange: RelabelReceipt['names'] = null
  if (names.includes(main) || keepOld) {
    const after = namesColumn([...names.filter((n) => n !== main), ...(keepOld ? [old] : [])])
    statement(db, 'UPDATE blocks SET aliases = ? WHERE id = ?').run(after, id)
    namesChange = { before: column, after }
  }
  if (texts.length === 0 && values.length === 0 && trails.length === 0 && namesChange === null) return null
  return { blockId: id, content: to.content, texts, values, trails, names: namesChange }
}

/**
 * The labels that follow the block's name, from the name `from` gave it (a
 * text and a kind it had) to the one its row gives it now (`relabelRename`):
 * the rule a kind change follows its labels by (`followKindLabels`), and the
 * merge's upkeep after it puts a text on one line (`merge-upkeep.ts`,
 * backlog #1923). What changed, or null.
 */
export function relabelSince(db: Database, id: string, from: NamedText, now: number): RelabelReceipt | null {
  const to = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?').get(id) as NamedText | undefined
  return to === undefined ? null : relabelRename(db, id, from, to, now)
}

/**
 * Put back what a rename's relabel changed, as it was: a text or a label
 * changed since is left as it is now. A write that took the labels from a
 * typing still on (`typedFrom`) gives them back to it: they wait again, from
 * the name before the typing, and follow the text at the edit's end (backlog #1854).
 */
export function restoreLabels(ctx: Ctx, receipt: RelabelReceipt): void {
  const { db } = ctx
  const now = clockNow()
  db.transaction(() => {
    const text = statement(db, 'UPDATE blocks SET content = ? WHERE id = ? AND content = ?')
    for (const t of receipt.texts) text.run(t.before, t.id, t.after)
    const value = statement(db, 'UPDATE block_property_values SET value = ?, updated_at = ? WHERE id = ? AND value = ?')
    for (const v of receipt.values) value.run(v.before, now, v.id, v.after)
    for (const t of receipt.trails) {
      statement(db, `UPDATE block_trails SET ${t.end}_label = ?, updated_at = ? WHERE block_id = ? AND ${t.end}_label = ?`).run(
        t.before,
        now,
        t.id,
        t.after,
      )
    }
    if (receipt.names !== null) {
      statement(db, 'UPDATE blocks SET aliases = ? WHERE id = ? AND aliases IS ?').run(
        receipt.names.before,
        receipt.blockId,
        receipt.names.after,
      )
    }
  })()
  if (receipt.typedFrom !== undefined) deferredOf(db).set(receipt.blockId, receipt.typedFrom)
  ctx.requestOrgSync()
}

// --- what the last relabel changed, for the step that made it ---------------

/** Per open index: block id -> what the last write of its text relabelled. */
const receipts = new WeakMap<Database, Map<string, RelabelReceipt | null>>()

/**
 * What a write of `id`'s text relabelled, null for nothing; undefined forgets
 * it. One that took the labels from a typing still on carries the name they
 * read (`typedFrom`), for its undo to give back, when anything names the
 * node: with nothing relabelled too, the text split back to that name.
 */
export function keepRelabelReceipt(db: Database, id: string, relabelled: RelabelReceipt | null | undefined): void {
  const typedFrom = usedUp.get(db)?.get(id)
  usedUp.get(db)?.delete(id)
  let receipt = relabelled
  if (receipt !== undefined && typedFrom !== undefined && isNamed(db, id)) {
    const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string
    receipt = { ...(receipt ?? { blockId: id, content, texts: [], values: [], trails: [], names: null }), typedFrom }
  }
  let map = receipts.get(db)
  if (map === undefined) {
    map = new Map()
    receipts.set(db, map)
  }
  if (receipt === undefined) map.delete(id)
  else map.set(id, receipt)
}

/** Whether a mention, a value or a trail's end names `id`: only then does a label follow it. */
function isNamed(db: Database, id: string): boolean {
  const named = 'SELECT EXISTS (SELECT 1 FROM block_links WHERE target = @id) OR EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = @id)'
  return statement(db, `${named} OR EXISTS (SELECT 1 FROM block_trails WHERE from_id = @id OR to_id = @id)`, { pluck: true }).get({ id }) === 1
}

/** What the last write of `id`'s text relabelled, taken once. */
export function takeRelabelReceipt(db: Database, id: string): RelabelReceipt | null {
  const map = receipts.get(db)
  const receipt = map?.get(id) ?? null
  map?.delete(id)
  return receipt
}

// --- labels that wait for the edit's end -----------------------------------

/** Per open index: block id -> its text before the first deferred save. */
const deferred = new WeakMap<Database, Map<string, string>>()

/** Per open index: block id -> the text a write took from its typing's labels, until its receipt carries it (`keepRelabelReceipt`). */
const usedUp = new WeakMap<Database, Map<string, string>>()

function deferredOf(db: Database): Map<string, string> {
  let map = deferred.get(db)
  if (map === undefined) {
    map = new Map()
    deferred.set(db, map)
  }
  return map
}

/** A typing save: the labels wait, from the text the block had before the first. */
export function deferLabels(db: Database, id: string, fromContent: string): void {
  const map = deferredOf(db)
  if (!map.has(id)) map.set(id, fromContent)
  usedUp.get(db)?.delete(id)
}

/**
 * The labels that wait for a typing's end, as they stand: the answer makes
 * them wait again as they did, for a write read ahead or refused, whose
 * rollback puts back the index alone (backlog #1854).
 */
export function deferredAsTheyStand(db: Database): () => void {
  const waited = new Map(deferredOf(db))
  return () => {
    deferred.set(db, waited)
  }
}

/**
 * The value `valueId`'s label as the files write it: its own, or its node's
 * name, the one a rename's typing still defers its labels from (EA15b part 2).
 */
export function writtenLabel(db: Database, valueId: string): string | undefined {
  const row = statement(
    db,
    'SELECT v.value, v.ref_block_id AS ref, b.content, b.kind FROM block_property_values v LEFT JOIN blocks b ON b.id = v.ref_block_id WHERE v.id = ?',
  ).get(valueId) as { value: string; ref: string | null; content: string | null; kind: string | null } | undefined
  if (row === undefined) return undefined
  const content = row.ref !== null && row.content !== null ? (deferredLabelsFrom(db, row.ref) ?? row.content) : row.content
  return shownLabel(row.value, row.ref, content, row.kind)
}

/** Whether some block's typing defers its labels: the files hold the names from before it. */
export function labelsDeferred(db: Database): boolean {
  return (deferred.get(db)?.size ?? 0) > 0
}

/** The text a block's labels still read while its typing defers them; undefined when none wait. */
export function deferredLabelsFrom(db: Database, id: string): string | undefined {
  return deferred.get(db)?.get(id)
}

/**
 * The text the block's labels still read, if its typing deferred them. Clears
 * it, and holds it for the write's receipt (`keepRelabelReceipt`).
 */
export function takeDeferredLabels(db: Database, id: string): string | undefined {
  const map = deferred.get(db)
  const from = map?.get(id)
  map?.delete(id)
  if (from === undefined) usedUp.get(db)?.delete(id)
  else {
    let used = usedUp.get(db)
    if (used === undefined) usedUp.set(db, (used = new Map<string, string>()))
    used.set(id, from)
  }
  return from
}

/** The edit ended: the labels the typing deferred follow, once. Returns what changed. */
export function settleLabels(ctx: Ctx, id: string): RelabelReceipt | null {
  const from = takeDeferredLabels(ctx.db, id)
  usedUp.get(ctx.db)?.delete(id)
  if (from === undefined) return null
  const row = statement(ctx.db, 'SELECT content, kind FROM blocks WHERE id = ?').get(id) as
    | { content: string; kind: string | null }
    | undefined
  if (row === undefined) return null
  const receipt = ctx.db.transaction(() => relabelRename(ctx.db, id, { content: from, kind: row.kind }, row, clockNow()))()
  ctx.requestOrgSync()
  return receipt
}

/** The blocks whose typing defers their labels. */
export function deferredIds(db: Database): string[] {
  return [...(deferred.get(db)?.keys() ?? [])]
}

/** Each block whose typing defers its labels, with the text they still read: a large save's job defers them too (#1789). */
export function deferredLabels(db: Database): Array<[string, string]> {
  return [...(deferred.get(db)?.entries() ?? [])]
}

/** Every block whose labels still wait: the workspace is closing. */
export function settleAllLabels(ctx: Ctx): void {
  for (const id of deferredIds(ctx.db)) settleLabels(ctx, id)
}
