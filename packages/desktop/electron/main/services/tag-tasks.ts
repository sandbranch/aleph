// Tag-driven tasks (T9, docs/plans/t9-tag-driven-tasks.md).
//
// A tag can make its blocks tasks (O8's checkbox, Org's TODO / DONE keyword)
// and map the checkbox onto one of its fields: a tick sets the field to its
// Done option (or `true`), an untick to its Not done option (or `false`), and
// picking a value in the field ticks or unticks the box. The nearest tag up a
// block's tag's lineage with a setting decides (T7).
//
// The tag gives the box and the block keeps it: a box comes when the tag
// reaches a block, and goes when no tag of the block makes it a task any
// more. In between it is the block's keyword, so "Remove checkbox" on one
// block keeps the tag, and the loader gives no box: the file's keywords are
// the truth. When a keyword and a mapped field disagree after an edit
// outside Aleph, the keyword wins and the field follows.

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { newBlockId, present, now as clockNow } from '@aleph/shared'
import { OPTIONS_KIND, TAGS_BLOCK_ID, parseOrgLink, type OrgTagTask } from '@aleph/org'
import {
  ANCHOR_BLOCK_IDS,
  type PrimitiveType,
  type SetTagTaskResult,
  type TagTaskInfo,
  type TagTaskSetting,
  type TaskBoxChange,
  type TaskFieldChoice,
  type TaskFieldSnapshot,
  type TaskState,
} from '@aleph/shared'
import { AppError, type Ctx, type WriteSteps } from './context.js'
import { statement } from '../db/statements.js'
import { fieldCount, inFieldSql } from './node-places.js'
import { runSteps } from './write-line.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { isSchemaBlock } from './schema-blocks.js'
import { blocksAtOrBelow, effectiveFieldIds, lineageOf, liveTagIdOf } from './tag-lineage.js'
import { ensureFieldRow, fieldRowId, nameBasedId } from './tag-fields.js'
import { deleteTaken } from './taken-rows.js'

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function ownSetting(db: Database, tagId: string): TagTaskSetting | null {
  const row = statement(db, 'SELECT mode, field_id, done_id, todo_id FROM tag_tasks WHERE tag_id = ?').get(tagId) as { mode: 'on' | 'off'; field_id: string | null; done_id: string | null; todo_id: string | null } | undefined
  if (row === undefined) return null
  return { mode: row.mode, fieldId: row.field_id, doneId: row.done_id, todoId: row.todo_id }
}

/**
 * The setting `tag`'s blocks follow: the nearest tag up its lineage with one
 * (answer 3), its own first. Two at one distance, through two parents: the
 * first met, as `lineageOf` orders them. With `above`, the tag's own is left
 * out: what it would follow without one.
 */
function effectiveTagTask(
  db: Database,
  tag: string,
  above = false,
): { setting: TagTaskSetting | null; fromTag: string | null } {
  const lineage = lineageOf(db, tag).filter(l => !above || l.depth > 0)
  let best: { depth: number; tag: string; setting: TagTaskSetting } | null = null
  for (const l of lineage) {
    const id = liveTagIdOf(db, l.tag)
    if (id === null) continue
    const setting = ownSetting(db, id)
    if (setting === null) continue
    if (best === null || l.depth < best.depth) best = { depth: l.depth, tag: l.tag, setting }
  }
  if (best === null) return { setting: null, fromTag: null }
  return { setting: best.setting, fromTag: best.tag === tag ? null : best.tag }
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

function fieldType(db: Database, defId: string): PrimitiveType | null {
  return (statement(db, 'SELECT type FROM property_definitions WHERE id = ?', { pluck: true }).get(defId) as PrimitiveType | undefined) ?? null
}

/** A field's options, in order: the children of its `Options` container. */
function fieldOptions(db: Database, defId: string): Array<{ id: string; label: string }> {
  return statement(
    db,
    'SELECT b.id AS id, b.content AS label FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = (' +
      '  SELECT c.id FROM placements cp JOIN blocks c ON c.id = cp.block_id ' +
      '  WHERE cp.parent_id = ? AND c.kind = ? AND c.id NOT IN (SELECT block_id FROM trash) ' +
      '  ORDER BY cp.position LIMIT 1) ' +
      'AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position ASC',
  ).all(defId, OPTIONS_KIND) as Array<{ id: string; label: string }>
}

/** A field the checkbox can set: Fixed options, or Boolean (Q6). */
function mappable(db: Database, defId: string): boolean {
  const def = statement(db, 'SELECT type, values_mode FROM property_definitions WHERE id = ?').get(defId) as
    | { type: PrimitiveType; values_mode: string }
    | undefined
  if (def === undefined) return false
  return def.type === 'boolean' || def.values_mode === 'fixed'
}

/**
 * One mapping a block's tag gives it: the field, and the two values. Not done
 * defaults to the field's first option (answer 1); Done to its last, until
 * someone picks. Setting a task keeps the two it resolves to (`pinned`), so
 * the defaults serve a file that names none.
 */
interface Mapping {
  fieldId: string
  boolean: boolean
  done: { id: string; label: string } | null
  todo: { id: string; label: string } | null
}

function mappingOf(db: Database, setting: TagTaskSetting): Mapping | null {
  if (setting.mode !== 'on' || setting.fieldId === null || !mappable(db, setting.fieldId)) return null
  if (fieldType(db, setting.fieldId) === 'boolean') {
    return { fieldId: setting.fieldId, boolean: true, done: null, todo: null }
  }
  const options = fieldOptions(db, setting.fieldId)
  if (options.length === 0) return null
  const pick = (id: string | null, fallback: { id: string; label: string }) =>
    options.find(o => o.id === id) ?? fallback
  return {
    fieldId: setting.fieldId,
    boolean: false,
    done: pick(setting.doneId, present(options[options.length - 1])),
    todo: pick(setting.todoId, present(options[0])),
  }
}

/** What a block's tags make of it: a task or not, and the fields its box sets. */
interface BlockRule {
  makesTask: boolean
  mappings: Mapping[]
}

function blockTaskRule(db: Database, blockId: string): BlockRule {
  const tags = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag', { pluck: true }).all(
    blockId,
  ) as string[]
  let makesTask = false
  const mappings: Mapping[] = []
  for (const tag of tags) {
    const { setting } = effectiveTagTask(db, tag)
    if (setting?.mode !== 'on') continue
    makesTask = true
    const m = mappingOf(db, setting)
    if (m !== null && !mappings.some(x => x.fieldId === m.fieldId)) mappings.push(m)
  }
  return { makesTask, mappings }
}

function fieldRowOf(db: Database, blockId: string, defId: string): string | null {
  return (
    (statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?', { pluck: true }).get(blockId, defId) as
      | string
      | undefined) ?? null
  )
}

interface ValueRow {
  id: string
  value: string
  ref_block_id: string | null
}

function valuesOf(db: Database, rowId: string): ValueRow[] {
  return statement(db, 'SELECT id, value, ref_block_id FROM block_property_values WHERE property_id = ? ORDER BY position')
    .all(rowId) as ValueRow[]
}

function contentOf(db: Database, id: string | null): string | null {
  if (id === null) return null
  return (statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | undefined) ?? null
}

/** Whether the field holds its Done value on the block. */
function fieldIsDone(db: Database, blockId: string, m: Mapping): boolean {
  const rowId = fieldRowOf(db, blockId, m.fieldId)
  if (rowId === null) return false
  const values = valuesOf(db, rowId)
  if (m.boolean) {
    const v = values[0]
    if (v === undefined) return false
    return (contentOf(db, v.ref_block_id) ?? v.value).trim() === 'true'
  }
  return values.some(v => v.ref_block_id === present(m.done).id)
}

/** A value block nothing else uses: no placement, no children, one value row. */
function isPrivate(db: Database, blockId: string): boolean {
  const n = (sql: string) => statement(db, sql, { pluck: true }).get(blockId) as number
  return (
    n('SELECT COUNT(*) FROM placements WHERE block_id = ?') === 0 &&
    n('SELECT COUNT(*) FROM placements WHERE parent_id = ?') === 0 &&
    fieldCount(db, blockId) <= 1
  )
}

/** The field as it is on the block, for an undo to put back. */
function snapshotField(db: Database, blockId: string, defId: string): TaskFieldSnapshot {
  const rowId = fieldRowOf(db, blockId, defId)
  const values = rowId === null ? [] : valuesOf(db, rowId)
  return {
    blockId,
    propertyId: defId,
    values: values.map(v => ({ value: v.value, refBlockId: v.ref_block_id, refContent: contentOf(db, v.ref_block_id) })),
  }
}

/**
 * The field's row on the block, made if the block has none yet, by the rule
 * every first value follows (./tag-fields.ts): under the id the empty field
 * reads with.
 */
function fieldRowFor(db: Database, blockId: string, defId: string, now: number): string {
  return ensureFieldRow(db, { id: fieldRowId(blockId, defId), blockId, propertyId: defId }, now)
}

/**
 * Take a field's values off, and its row's own value with them: a row left
 * with none read the value it last took (backlog #1852). Returns the value
 * blocks only they used, each once, for the caller to settle.
 */
function clearValues(db: Database, rowId: string, now: number): string[] {
  const left = new Set<string>()
  for (const v of valuesOf(db, rowId)) {
    statement(db, 'DELETE FROM block_property_values WHERE id = ?').run(v.id)
    if (v.ref_block_id !== null && isPrivate(db, v.ref_block_id)) left.add(v.ref_block_id)
  }
  statement(db, "UPDATE block_properties SET value = '', updated_at = ? WHERE id = ?").run(now, rowId)
  return [...left]
}

/** A tick's or a load's values taken off: the value blocks only they used go to the trash, as they have since T9. */
function trashValuesOff(db: Database, rowId: string, now: number): void {
  for (const id of clearValues(db, rowId, now)) statement(db, 'INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(id, now)
}

function insertValue(db: Database, rowId: string, cell: { value: string; refBlockId: string | null; position: number }, now: number): void {
  const { value, refBlockId, position } = cell
  statement(
    db,
    'INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), rowId, value, refBlockId, position, now, now)
  statement(db, 'UPDATE block_properties SET value = ?, updated_at = ? WHERE id = ?').run(value, now, rowId)
}

/** A private value block holding `content`, as a value cell makes one. */
function newValueBlock(db: Database, content: string, now: number): string {
  const id = newBlockId(now)
  statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, content, now, now)
  return id
}

/** The namespace of `loadedValueId`'s name-based UUIDs. */
const LOADED_VALUE_NAMESPACE = Buffer.from('5d0c7e1f92b84a36b1e47f08c6a35d29', 'hex')

/**
 * The id of the node a load writes for a Boolean's `true` or `false`: worked
 * out from the node and the field, so two loads of the same files, on one
 * computer or on two, make one node (backlog #1961). It is an exception to
 * the file's rule 1, whose `newBlockId` gives another id at every call.
 *
 * The first id may be in use: the value it was made for sits in the Trash, was
 * given a row of its own, or is linked from a text. That node keeps it, and
 * the next id is tried, as every load of those files does. A node nothing
 * holds or links is in no file (a value the session let go), so a load would
 * not find it: it goes, and its id is taken again.
 */
function loadedValueId(db: Database, blockId: string, fieldId: string): string {
  for (let n = 0; ; n++) {
    const id = nameBasedId(LOADED_VALUE_NAMESPACE, `${blockId}/${fieldId}/${String(n)}`)
    if (contentOf(db, id) === null) return id
    if (isHeldOrLinked(db, id)) continue
    deleteTaken(db, [id])
    statement(db, 'DELETE FROM trash WHERE block_id = ?').run(id)
    return id
  }
}

/** Whether a node has a place (one in the Trash included), rows under it, a field holding it, or a text out of the Trash linking it (a load makes a node for that link). */
function isHeldOrLinked(db: Database, id: string): boolean {
  const held = statement(
    db,
    `SELECT EXISTS (SELECT 1 FROM placements WHERE block_id = @id)
         OR EXISTS (SELECT 1 FROM placements WHERE parent_id = @id)
         OR ${inFieldSql('@id')}
         OR EXISTS (SELECT 1 FROM block_links WHERE target = @id AND kind = 'id' AND source_kind = 'block'
                      AND source_id NOT IN (SELECT block_id FROM trash))`,
    { pluck: true },
  ).get({ id }) as number
  return held !== 0
}

/**
 * The node a load writes for a Boolean's value. Its time is its holder's, to
 * the minute the file keeps, which is the same at every load.
 */
function loadedValueBlock(db: Database, field: { blockId: string; fieldId: string }, content: string): string {
  const id = loadedValueId(db, field.blockId, field.fieldId)
  statement(
    db,
    'INSERT INTO blocks (id, content, type, created_at, updated_at) ' +
      'SELECT ?, ?, NULL, made, made FROM (SELECT created_at / 60000 * 60000 AS made FROM blocks WHERE id = ?)',
  ).run(id, content, field.blockId)
  return id
}

/** When a field is set, and whether a load, a reload or a take sets it, with no gesture behind it. */
interface FieldWrite {
  now: number
  atLoad?: boolean
}

/** The node of a Boolean's new value: the one every load makes, or a new one for a gesture's. */
function booleanBlock(db: Database, field: { blockId: string; fieldId: string }, text: string, write: FieldWrite): string {
  return write.atLoad === true ? loadedValueBlock(db, field, text) : newValueBlock(db, text, write.now)
}

/** Set the mapped field to Done or Not done. A no-op when it already reads so. */
function setField(db: Database, blockId: string, m: Mapping, done: boolean, write: FieldWrite): void {
  const { now } = write
  if (fieldIsDone(db, blockId, m) === done && (m.boolean || done || fieldHolds(db, blockId, m, present(m.todo).id))) return
  const rowId = fieldRowFor(db, blockId, m.fieldId, now)
  if (m.boolean) {
    const text = done ? 'true' : 'false'
    const values = valuesOf(db, rowId)
    const only = values.length === 1 ? present(values[0]) : null
    if (only !== null && only.ref_block_id !== null && isPrivate(db, only.ref_block_id)) {
      statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(text, now, only.ref_block_id)
      statement(db, 'UPDATE block_property_values SET value = ?, updated_at = ? WHERE id = ?').run(text, now, only.id)
    } else {
      trashValuesOff(db, rowId, now)
      const made = booleanBlock(db, { blockId, fieldId: m.fieldId }, text, write)
      insertValue(db, rowId, { value: text, refBlockId: made, position: 0 }, now)
    }
  } else {
    const target = done ? present(m.done) : present(m.todo)
    trashValuesOff(db, rowId, now)
    insertValue(db, rowId, { value: target.label, refBlockId: target.id, position: 0 }, now)
  }
  statement(db, 'UPDATE blocks SET updated_at = ? WHERE id = ?').run(now, blockId)
}

function fieldHolds(db: Database, blockId: string, m: Mapping, optionId: string): boolean {
  const rowId = fieldRowOf(db, blockId, m.fieldId)
  if (rowId === null) return false
  const values = valuesOf(db, rowId)
  return values.length === 1 && present(values[0]).ref_block_id === optionId
}

/**
 * Put a field back as a snapshot found it: the undo of a tick or an untick.
 * A value block the tick made goes for good with its rows, as an undo takes
 * what its step made (`take-away.ts`; backlog #1852): before, it went to the
 * trash with no place, which the Trash never listed and a load dropped.
 */
function restoreFieldSnapshot(db: Database, snap: TaskFieldSnapshot, now: number): void {
  const rowId = fieldRowFor(db, snap.blockId, snap.propertyId, now)
  const kept = new Set(snap.values.map((v) => v.refBlockId))
  const made = clearValues(db, rowId, now).filter((id) => !kept.has(id))
  if (made.length > 0) deleteTaken(db, made)
  snap.values.forEach((v, i) => {
    if (v.refBlockId !== null) {
      statement(db, 'DELETE FROM trash WHERE block_id = ?').run(v.refBlockId)
      if (v.refContent !== null) statement(db, 'UPDATE blocks SET content = ? WHERE id = ?').run(v.refContent, v.refBlockId)
    }
    insertValue(db, rowId, { value: v.value, refBlockId: v.refBlockId, position: i }, now)
  })
  db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(now, snap.blockId)
}

// ---------------------------------------------------------------------------
// Boxes
// ---------------------------------------------------------------------------

/** O8's rule for a checkbox: content with a place in the outline. */
function canBeTask(db: Database, id: string): boolean {
  const kind = statement(db, 'SELECT kind FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | null | undefined
  if (kind === undefined || (kind !== null && kind !== '')) return false
  if (ANCHOR_BLOCK_IDS.has(id) || isCalendarBlock(db, id) || isSchemaBlock(db, id)) return false
  return statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id IS NOT NULL LIMIT 1').get(id) !== undefined
}

/**
 * Whether a tick can happen on `id`: a block with a place that has its
 * checkbox, or a tag that makes it a task. Its Date values offer a repeat
 * (DT4, docs/plans/datetime.md), since a repeat moves on a tick.
 */
export function canTick(db: Database, id: string): boolean {
  if (!canBeTask(db, id)) return false
  return taskStateOf(db, id) !== null || (anyTagTask(db) && blockTaskRule(db, id).makesTask)
}

export function taskStateOf(db: Database, id: string): TaskState | null {
  return (statement(db, 'SELECT task_state FROM blocks WHERE id = ?', { pluck: true }).get(id) as TaskState | null | undefined) ?? null
}

/**
 * The keyword, and when it was done (O8b): stamped on ticking, kept while it
 * stays done, cleared on anything else. Written as Org's `CLOSED:` line.
 */
export function writeBox(db: Database, id: string, state: TaskState | null, now: number): void {
  statement(
    db,
    'UPDATE blocks SET task_state = ?, ' +
      "closed_at = CASE WHEN ? = 'done' THEN (CASE WHEN task_state = 'done' THEN closed_at ELSE ? END) ELSE NULL END, " +
      'updated_at = ? WHERE id = ?',
  ).run(state, state, now, now, id)
}

/**
 * A tick or an untick on `blockId`: each mapped field follows. Returns the
 * fields as they were, for the undo.
 */
export function applyBoxToFields(db: Database, blockId: string, state: TaskState, now: number): TaskFieldSnapshot[] {
  const { mappings } = blockTaskRule(db, blockId)
  const before: TaskFieldSnapshot[] = []
  for (const m of mappings) {
    before.push(snapshotField(db, blockId, m.fieldId))
    setField(db, blockId, m, state === 'done', { now })
  }
  return before
}

/**
 * A mapped field changed on `blockId`: its box follows, and so do the block's
 * other mapped fields. A block with no box has none to tick: that is a block
 * someone took the box off.
 */
function syncBoxFromField(db: Database, blockId: string, defId: string, now: number): void {
  const current = taskStateOf(db, blockId)
  if (current === null) return
  const { mappings } = blockTaskRule(db, blockId)
  const m = mappings.find(x => x.fieldId === defId)
  if (m === undefined) return
  const next: TaskState = fieldIsDone(db, blockId, m) ? 'done' : 'todo'
  if (next === current) return
  writeBox(db, blockId, next, now)
  for (const other of mappings) if (other !== m) setField(db, blockId, other, next === 'done', { now })
}

/**
 * The holders of a value block whose text changed, for the sync above: on a
 * Boolean field a tag's checkbox sets, whose value is its block's text. An
 * option's box reads which option it is, never its words, so a node many
 * values name reads none of its holders (EA15b part 2, E22). A Boolean's
 * box reads whether that text is `true` (`fieldIsDone`): a text that was
 * not and is not moves no box, and its holders go unread (EA15b part 9,
 * decision 13: 49.3 ms at 500k for a node 56,484 values name).
 */
export function syncBoxesFromValueBlock(db: Database, valueBlockId: string, now: number, texts: { before: string; after: string }): void {
  if (texts.before.trim() !== 'true' && texts.after.trim() !== 'true') return
  if (!anyTagTask(db)) return
  const holders = statement(
    db,
    'SELECT bp.block_id AS block_id, bp.property_id AS def_id FROM block_property_values v ' +
      'JOIN block_properties bp ON bp.id = v.property_id ' +
      "WHERE v.ref_block_id = ? AND bp.property_id IN (SELECT t.field_id FROM tag_tasks t JOIN property_definitions pd ON pd.id = t.field_id WHERE t.mode = 'on' AND pd.type = 'boolean')",
  ).all(valueBlockId) as Array<{ block_id: string; def_id: string }>
  for (const h of holders) syncBoxFromField(db, h.block_id, h.def_id, now)
}

export function syncBoxFromFieldRow(db: Database, fieldRowId: string, now: number): void {
  const row = db.prepare('SELECT block_id, property_id FROM block_properties WHERE id = ?').get(fieldRowId) as
    | { block_id: string; property_id: string | null }
    | undefined
  if (row === undefined || row.property_id === null) return
  syncBoxFromField(db, row.block_id, row.property_id, now)
}

/**
 * Bring each block's box in line with its tags, where the change that ran
 * turned them from making it a task to not, or the reverse: a block a tag
 * now reaches gets an unticked box (ticked when a mapped field holds Done);
 * one no tag reaches any more loses its box. `before` is each block's
 * makes-task answer from before the change. A block that stays a task has
 * its fields put in step with its box, the keyword winning. `atLoad`: the
 * load's pass, whose values take the ids every load gives them.
 */
export function reconcileBoxes(
  db: Database,
  before: Map<string, boolean>,
  now: number,
  atLoad = false,
): { boxes: TaskBoxChange[]; fields: TaskFieldSnapshot[] } {
  const boxes: TaskBoxChange[] = []
  const fields: TaskFieldSnapshot[] = []
  // No block was a task by its tags, and no tag makes one: nothing to give
  // or take, and nothing to ask of each block.
  if (!anyTagTask(db) && [...before.values()].every(was => !was)) return { boxes, fields }
  for (const [blockId, wasTask] of before) {
    const rule = blockTaskRule(db, blockId)
    const state = taskStateOf(db, blockId)
    if (!wasTask && rule.makesTask) {
      if (state !== null || !canBeTask(db, blockId)) continue
      const done = rule.mappings.length > 0 && rule.mappings.some(m => fieldIsDone(db, blockId, m))
      writeBox(db, blockId, done ? 'done' : 'todo', now)
      boxes.push({ blockId, before: null })
    } else if (wasTask && !rule.makesTask) {
      if (state === null) continue
      writeBox(db, blockId, null, now)
      boxes.push({ blockId, before: state })
    } else if (rule.makesTask && state !== null) {
      for (const m of rule.mappings) {
        if (fieldIsDone(db, blockId, m) === (state === 'done')) continue
        fields.push(snapshotField(db, blockId, m.fieldId))
        setField(db, blockId, m, state === 'done', { now, atLoad })
      }
    }
  }
  return { boxes, fields }
}

/** Each block's makes-task answer now, for `reconcileBoxes` after a change. */
export function makesTaskNow(db: Database, blockIds: Iterable<string>): Map<string, boolean> {
  const out = new Map<string, boolean>()
  // With no tag setting tasks, no block is one by its tags, and a change
  // reaching many blocks asks nothing of each (P3).
  const any = anyTagTask(db)
  for (const id of new Set(blockIds)) out.set(id, any && blockTaskRule(db, id).makesTask)
  return out
}

/** Whether any tag has a task setting at all. Without one, no block is a task by its tags. */
export function anyTagTask(db: Database): boolean {
  return statement(db, 'SELECT 1 FROM tag_tasks LIMIT 1').get() !== undefined
}

/**
 * The load's pass: every task a mapped field disagrees with takes the
 * keyword's word (Q7). Gives and takes no box: a keyword on a block no tag
 * makes a task (#colega alone, or a tag whose tasks are off) is kept, the
 * file's keywords being the truth (your answer, 2026-10-13).
 */
export function reconcileTaskFieldsAtLoad(db: Database, now: number, among?: readonly string[]): void {
  if (statement(db, 'SELECT 1 FROM tag_tasks LIMIT 1').get() === undefined) return
  // A reload's (EA11): the blocks it touched.
  const tasks = statement(
    db,
    'SELECT DISTINCT b.id FROM blocks b JOIN block_tags bt ON bt.block_id = b.id WHERE b.task_state IS NOT NULL' +
      (among === undefined ? '' : ' AND b.id IN (SELECT value FROM json_each(?))'),
    { pluck: true },
  ).all(...(among === undefined ? [] : [JSON.stringify(among)])) as string[]
  const made = tasks.filter(id => blockTaskRule(db, id).makesTask)
  reconcileBoxes(db, new Map(made.map(id => [id, true])), now, true)
}

// ---------------------------------------------------------------------------
// The tag's page
// ---------------------------------------------------------------------------

function liveTagName(db: Database, tagId: string): string {
  const name = db
    .prepare(
      'SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        "WHERE p.parent_id = ? AND b.id = ? AND b.content != '' AND b.id NOT IN (SELECT block_id FROM trash)",
    )
    .pluck()
    .get(TAGS_BLOCK_ID, tagId) as string | undefined
  if (name === undefined) throw AppError.notFound(tagId)
  return name
}

/** Everything a tag's task rows show. */
export function getTagTask(ctx: Ctx, tagId: string): TagTaskInfo {
  const { db } = ctx
  const tag = liveTagName(db, tagId)
  const { setting, fromTag } = effectiveTagTask(db, tag)
  const fields: TaskFieldChoice[] = []
  for (const id of effectiveFieldIds(db, tag)) {
    if (!mappable(db, id)) continue
    fields.push({ id, name: contentOf(db, id) ?? '', type: fieldType(db, id) ?? 'free', options: fieldOptions(db, id) })
  }
  const up = effectiveTagTask(db, tag, true)
  const parent = up.setting !== null && up.fromTag !== null ? { setting: up.setting, fromTag: up.fromTag } : null
  return { own: ownSetting(db, tagId), effective: setting, fromTag, parent, fields }
}

/**
 * The setting as it is kept: on a field with options, the Done and Not done
 * values it resolves to now, so an option added later can't move them. A
 * Done left to the default moved when an option was added at the end, and
 * the next load set 92 done tasks to it (TASKS.md, 2026-10-09). A field with
 * no options yet, a Boolean, and a file with none written keep the default.
 */
function pinned(db: Database, setting: TagTaskSetting): TagTaskSetting {
  const m = mappingOf(db, setting)
  if (m === null || m.boolean) return setting
  return { ...setting, doneId: present(m.done).id, todoId: present(m.todo).id }
}

/**
 * Set a tag's own task setting, or clear it (`null`: the tag follows the
 * nearest one up its lineage). Every block the tag reaches follows at once.
 */
export function setTagTask(ctx: Ctx, tagId: string, requested: TagTaskSetting | null): SetTagTaskResult {
  const { db } = ctx
  const now = clockNow()
  const tag = liveTagName(db, tagId)
  if (requested !== null && requested.mode !== 'on' && requested.mode !== 'off') {
    throw AppError.invalidInput(`unknown task mode: ${String(requested.mode)}`)
  }
  if (requested?.fieldId != null && !mappable(db, requested.fieldId)) {
    throw AppError.invalidInput('The checkbox can set a field with fixed options, or a Boolean.')
  }
  const setting = requested === null ? null : pinned(db, requested)
  const before = ownSetting(db, tagId)
  let result: SetTagTaskResult = { before, after: setting, boxes: [], fields: [] }
  db.transaction(() => {
    const blocks = blocksAtOrBelow(db, tag)
    const was = makesTaskNow(db, blocks)
    if (setting === null) db.prepare('DELETE FROM tag_tasks WHERE tag_id = ?').run(tagId)
    else {
      db.prepare(
        'INSERT OR REPLACE INTO tag_tasks (tag_id, mode, field_id, done_id, todo_id) VALUES (?, ?, ?, ?, ?)',
      ).run(tagId, setting.mode, setting.fieldId, setting.doneId, setting.todoId)
    }
    db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(now, tagId)
    const changed = reconcileBoxes(db, was, now)
    result = { before, after: setting, ...changed }
  })()
  ctx.requestOrgSync()
  return result
}

/** Put fields back as snapshots found them: the undo of a tick (O8, T9). */
export function restoreTaskFields(ctx: Ctx, snapshots: TaskFieldSnapshot[]): void {
  const { db } = ctx
  const now = clockNow()
  db.transaction(() => {
    for (const snap of snapshots) restoreFieldSnapshot(db, snap, now)
  })()
  ctx.requestOrgSync()
}

/**
 * The undo of `setTagTask`, and of anything else that gave or took boxes:
 * the setting as it was, each box back in its state, each field as it was.
 */
export function undoTagTask(ctx: Ctx, tagId: string | null, receipt: SetTagTaskResult): void {
  ctx.db.transaction(() => { runSteps(undoTagTaskSteps(ctx, tagId, receipt).steps) })()
  ctx.requestOrgSync()
}

/**
 * `undoTagTask` as steps (EA15b part 3, `write-line.ts`): the setting first,
 * then the boxes and the fields, `STEP_ROWS` a step. In one go, or in slices
 * from `LONG_ROWS` boxes and fields on.
 */
export function undoTagTaskSteps(ctx: Ctx, tagId: string | null, receipt: SetTagTaskResult): WriteSteps<void> {
  const { db } = ctx
  function* steps(): Generator<number, void, void> {
    const now = clockNow()
    if (tagId !== null) {
      if (receipt.before === null) db.prepare('DELETE FROM tag_tasks WHERE tag_id = ?').run(tagId)
      else {
        const b = receipt.before
        db.prepare(
          'INSERT OR REPLACE INTO tag_tasks (tag_id, mode, field_id, done_id, todo_id) VALUES (?, ?, ?, ?, ?)',
        ).run(tagId, b.mode, b.fieldId, b.doneId, b.todoId)
      }
    }
    let done = 0
    for (const box of receipt.boxes) {
      writeBox(db, box.blockId, box.before, now)
      if (++done % STEP_ROWS === 0) yield done
    }
    for (const snap of receipt.fields) {
      restoreFieldSnapshot(db, snap, now)
      if (++done % STEP_ROWS === 0) yield done
    }
  }
  return { kind: 'change', total: receipt.boxes.length + receipt.fields.length, steps: steps() }
}

/** The rows one step of a large write takes where a row is a statement or two (EA15b part 3). */
export const STEP_ROWS = 20

/** Each tag's task setting, as the tree read it (pass 1b). */
export function writeTagTasks(db: Database, pending: ReadonlyArray<{ tagId: string; task: OrgTagTask }>): void {
  const insert = statement(db, 'INSERT OR REPLACE INTO tag_tasks (tag_id, mode, field_id, done_id, todo_id) VALUES (?, ?, ?, ?, ?)')
  const idOf = (raw: string | null) => (raw === null ? null : (parseOrgLink(raw.trim())?.uuid ?? null))
  for (const { tagId, task } of pending) {
    if (task.mode !== 'on' && task.mode !== 'off') continue
    insert.run(tagId, task.mode, idOf(task.field), idOf(task.done), idOf(task.todo))
  }
}
