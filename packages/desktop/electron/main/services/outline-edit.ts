// A row's gesture as the window made it (P4,
// docs/plans/p4-instant-row-move.md): the window has landed it in the lists
// it shows already, and here its ops run in one transaction, through the
// services that make each write today, so their upkeep stays theirs (the
// Library's filing, the tags' Fields, the template's copies, the org
// writer, the change set). The edit is refused whole, with nothing written,
// when a row it names isn't where the window found it, or a write puts a
// row somewhere other than where the window put it: the window then reads
// its lists again, and the row goes back.

import { newBlockId, type LongWriteKind, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID, TEMPLATE_KIND, withFillTokens, type BlockWithPlacement, type CopyOp, type CreateOp, type DrawnOp, type MadeUnder, type MoveOp, type NoteOp, type OutlineEdit, type OutlineEditAnswer, type OutlineOp, type ReifyOp, type RelabelReceipt, type RemovedRow, type RestoreOp, type TaskOp, type TaskStateChange, type TextOp, type TrashOp, type UnwrapOp, now } from '@aleph/shared'
import { randomUUID } from 'node:crypto'
import { createBlock, setBlockNote, setTaskState, updateBlock } from './block-edits.js'
import { findTagBlock, getTagContainer } from './tag-blocks.js'
import { AppError, type Ctx, type WriteSteps } from './context.js'
import { statement } from '../db/statements.js'
import { runSteps } from './write-line.js'
import { deleteRendering } from './delete-rendering.js'
import { restoreTaskFields } from './tag-tasks.js'
import { beginTaking, bringBack, takeAwayMade } from './take-away.js'
import { convertToClone, keepingOwnWrappers, reifyPlacementToWrapper } from './clones.js'
import { movePlacement } from './placement-edits.js'
import { getChildrenOf, getChildUnder } from './child-rows.js'
import { applyChildTags, childTagsUnder } from './tag-children.js'
import { lineageOf } from './tag-lineage.js'
import { fillOnMove, unfillOnMove } from './field-from-parent.js'
import { copyRowsAt } from './paste-rows.js'
import { makeDrawnCopy } from './drawn-template.js'
import { setBlockKind } from './search.js'
import { deferredAsTheyStand, takeRelabelReceipt } from './labels.js'

export function applyOutlineEdit(ctx: Ctx, edit: OutlineEdit): OutlineEditAnswer {
  return ctx.db.transaction(() => runSteps(outlineEditSteps(ctx, edit).steps))()
}

/** What an op does to its row, in the words a large write's progress takes; any other op changes it. */
const KIND_OF: Partial<Record<OutlineOp['kind'], LongWriteKind>> = { create: 'add', drawn: 'add', trash: 'delete', restore: 'restore', move: 'move' }

/**
 * What an edit does to its rows: what most of its ops do, the earlier kind
 * at a tie. A paste where the caret is writes its first line into that row
 * and makes a row of every other, so its first op alone would call it a
 * change (step 8's line for a paste, docs/plans/ea15-the-budgets.md).
 */
function kindOf(ops: readonly OutlineOp[]): LongWriteKind {
  const counts = new Map<LongWriteKind, number>()
  for (const op of ops) {
    const kind = KIND_OF[op.kind] ?? 'change'
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  let most: LongWriteKind = 'change'
  let n = 0
  for (const [kind, count] of counts) {
    if (count <= n) continue
    most = kind
    n = count
  }
  return most
}

/**
 * The edit as steps, an op a step (EA15b part 3, `write-line.ts`): in one go
 * for `applyOutlineEdit`, and in slices from `LONG_ROWS` ops on, the write
 * line holding the transaction. A name's split is refused before any step.
 */
export function outlineEditSteps(ctx: Ctx, edit: OutlineEdit): WriteSteps<OutlineEditAnswer> {
  beginTaking(ctx.db)
  refuseNameSplit(ctx, edit)
  function* steps(): Generator<number, OutlineEditAnswer, void> {
    const receipts: OutlineEditAnswer['receipts'] = []
    const labelsWaitAgain = deferredAsTheyStand(ctx.db)
    try {
      for (const op of edit.ops) {
        receipts.push(applyOp(ctx, op))
        yield receipts.length
      }
    } catch (err) {
      labelsWaitAgain()
      throw err
    }
    return { receipts }
  }
  return { kind: kindOf(edit.ops), total: edit.ops.length, steps: steps() }
}

/**
 * An edit that writes a tag's name on the Tags page, or a field's name in
 * Properties, and makes a row holding text: Enter inside the name, which the
 * window refuses at the key (`configSplitRefused`). Refused here too, so no
 * other caller splits a name: the row would take the head alone, its
 * carriers keeping the old name, and the tail would be a second tag or field.
 */
function refuseNameSplit(ctx: Ctx, edit: OutlineEdit): void {
  if (!edit.ops.some((op) => op.kind === 'create' && op.content !== '')) return
  const named = statement(ctx.db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id IN (?, ?)')
  for (const op of edit.ops) {
    if (op.kind === 'text' && named.get(op.blockId, TAGS_BLOCK_ID, PROPERTIES_BLOCK_ID) !== undefined) {
      throw AppError.invalidInput(`A tag's or a field's name is changed by typing in its row: ${op.blockId}`)
    }
  }
}

/**
 * The lists under `parentIds` as they would read after `edit`, which is
 * written and then rolled back, the memory a write keeps with it put back:
 * what the window reads ahead for a gesture it can't make from its own rows
 * (a wrapper's node, a list a view orders). Null when the edit is refused.
 */
export function previewOutlineEdit(ctx: Ctx, edit: OutlineEdit, parentIds: Array<string | null>): BlockWithPlacement[][] | null {
  const quiet: Ctx = { ...ctx, requestOrgSync: () => {} }
  // A gesture read ahead: its moves under a new parent fill as the edit
  // will, so a list a view sorts or groups by the field places the row
  // where it will stay (docs/plans/field-from-parent.md).
  const ahead = withFillTokens(edit, () => 'read-ahead')
  const labelsWaitAgain = deferredAsTheyStand(ctx.db)
  return keepingOwnWrappers(ctx, () => {
    ctx.db.exec('SAVEPOINT outline_preview')
    try {
      for (const op of ahead.ops) applyOp(quiet, op)
      return getChildrenOf(quiet, parentIds)
    } catch {
      // why: an edit that throws is one refused, which previews as null (above).
      return null
    } finally {
      ctx.db.exec('ROLLBACK TO outline_preview')
      ctx.db.exec('RELEASE outline_preview')
      labelsWaitAgain()
    }
  })
}

/**
 * What a row made under `parentId` takes from the child tags of its tags
 * (./tag-children.ts), as a row made there reads back: one made with no
 * text, given them, read, and rolled back, the memory a write keeps with
 * it put back. Null where the block gives its rows no tag. The window
 * reads it ahead when the caret settles, and makes Enter's, a paste's and
 * a Duplicate's rows there at the key, dressed with it (`madeRow`).
 */
export function madeUnder(ctx: Ctx, parentId: string): MadeUnder | null {
  const tags = childTagsUnder(ctx, parentId)
  if (tags.length === 0) return null
  const quiet: Ctx = { ...ctx, requestOrgSync: () => {} }
  // What the read reads besides the block's fields: each tag the child tags
  // extend, with its Template and the Template's rows, which the row's count
  // of rows and of tasks reads.
  const reads = new Set<string>()
  for (const tag of tags) {
    for (const { tag: source } of lineageOf(ctx.db, tag)) {
      const tagBlock = findTagBlock(ctx, source)
      if (tagBlock === null) continue
      reads.add(tagBlock)
      const template = getTagContainer(ctx, tagBlock, TEMPLATE_KIND)
      if (template === null) continue
      reads.add(template)
      for (const id of statement(ctx.db, 'SELECT block_id FROM placements WHERE parent_id = ?', { pluck: true }).all(template) as string[]) reads.add(id)
    }
  }
  return keepingOwnWrappers(ctx, () => {
    ctx.db.exec('SAVEPOINT made_under')
    try {
      const at = now()
      const id = newBlockId(at)
      // Last in the list, as the unwrap's read ahead places its row: the
      // read needs a row there, and no read of the list's keys.
      createBlock(quiet, '', null, parentId, 'zzzzzz', { id, placementId: randomUUID(), at })
      applyChildTags(quiet, parentId, id)
      const row = getChildUnder(quiet, parentId, id)
      if (row?.facts === undefined) throw AppError.invalidInput(`No row made under ${parentId} reads back`)
      const { places, fields, fills, children, tasks } = row.facts
      return {
        tags: row.tags ?? [],
        task: row.block.task ?? null,
        placementCount: row.placementCount,
        propValueRefCount: row.propValueRefCount ?? 0,
        referenceCount: row.referenceCount,
        isClone: row.isClone ?? false,
        facts: { places, fields, ...(fills === true ? { fills } : {}), children, tasks },
        givesTags: childTagsUnder(quiet, id).length > 0,
        reads: [...reads],
      }
    } finally {
      ctx.db.exec('ROLLBACK TO made_under')
      ctx.db.exec('RELEASE made_under')
    }
  })
}

/** One op, written; what its undo needs that only the main process knows, or null. */
function applyOp(ctx: Ctx, op: OutlineOp): TaskStateChange | RemovedRow | RelabelReceipt | null {
  if (op.kind === 'task') return applyTask(ctx, op)
  if (op.kind === 'unwrap') return applyUnwrap(ctx, op)
  if (op.kind === 'text') return applyText(ctx, op)
  // A Duplicate's rows copied whole, as its paste makes them (./paste-rows.ts).
  if (op.kind === 'copy') {
    copyRowsAt(ctx, op)
    return null
  }
  // A row a calendar node drew, made its copy ahead of the gesture on it (./drawn-template.ts).
  if (op.kind === 'drawn') {
    makeDrawnCopy(ctx, op)
    return null
  }
  applyWrite(ctx, op)
  return null
}

function applyTask(ctx: Ctx, op: TaskOp): TaskStateChange {
  const was = ctx.db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(op.blockId) as TaskOp['before'] | undefined
  if (was === undefined || (was ?? null) !== op.before) throw AppError.invalidInput(`The box changed since the edit was made: ${op.blockId}`)
  const change = setTaskState(ctx, op.blockId, op.after, op.at)
  // A repeating task stays open, its dates moved on: the window ticked it.
  if (change.repeat !== null) throw AppError.invalidInput(`The task repeats, and stays open: ${op.blockId}`)
  // An undo puts back what the tick set the mapped fields from (T9).
  if (op.fields !== undefined && op.fields.length > 0) restoreTaskFields(ctx, op.fields)
  return change
}

function applyWrite(ctx: Ctx, op: Exclude<OutlineOp, TaskOp | UnwrapOp | CopyOp | DrawnOp | TextOp>): void {
  switch (op.kind) {
    case 'move':
      applyMove(ctx, op); return
    case 'reify':
      applyReify(ctx, op); return
    case 'create':
      applyCreate(ctx, op); return
    case 'trash':
      applyTrash(ctx, op); return
    case 'note':
      applyNote(ctx, op); return
    case 'restore':
      applyRestore(ctx, op); return
  }
}

/** The wrapper back to a clone of its node; the wrapper as it was when it went for good, which its undo makes again. */
function applyUnwrap(ctx: Ctx, op: UnwrapOp): RemovedRow | null {
  const at = ctx.db.prepare('SELECT block_id FROM placements WHERE id = ?').pluck().get(op.placementId) as string | undefined
  const left = ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE parent_id = ?').pluck().get(op.wrapperId) as number
  if (at !== op.wrapperId || left > 0) throw AppError.invalidInput(`The wrapper changed since the edit was made: ${op.placementId}`)
  const made = convertToClone(ctx, op.placementId, op.canonicalId, undefined, { placementId: op.newPlacementId, at: op.at })
  if (made.placement.id !== op.newPlacementId || made.block.id !== op.canonicalId) {
    throw AppError.invalidInput(`The wrapper became another clone than the edit made: ${op.placementId}`)
  }
  return made.removed
}

function applyRestore(ctx: Ctx, op: RestoreOp): void {
  // From the trash, or made again from what an undo took away for good.
  bringBack(ctx, op.blockId)
  const at = statement(ctx.db, 'SELECT block_id, parent_id, position FROM placements WHERE id = ?').get(op.placementId) as
    | { block_id: string; parent_id: string | null; position: string }
    | undefined
  if (at?.block_id !== op.blockId || at.parent_id !== op.parentId || at.position !== op.position) {
    throw AppError.invalidInput(`The row came back somewhere else than the edit put it: ${op.blockId}`)
  }
}

function applyNote(ctx: Ctx, op: NoteOp): void {
  // The window normalized it as the note is kept, so it is written as it came.
  if (setBlockNote(ctx, op.blockId, op.note, op.at) !== op.note) {
    throw AppError.invalidInput(`The note is kept otherwise than the edit wrote it: ${op.blockId}`)
  }
}

function applyTrash(ctx: Ctx, op: TrashOp): void {
  const at = statement(ctx.db, 'SELECT block_id, parent_id FROM placements WHERE id = ?').get(op.placementId) as
    | { block_id: string; parent_id: string | null }
    | undefined
  if (at?.block_id !== op.blockId || at.parent_id !== op.parentId) {
    throw AppError.invalidInput(`The row moved since the edit was made: ${op.placementId}`)
  }
  // The undo of its making: gone for good, or to the trash when something
  // else holds it; either way the row the window took away is gone.
  if (op.made === true) {
    takeAwayMade(ctx, op.blockId)
    return
  }
  // The delete keeps a node something else holds, and files it: the window
  // took the row away as trashed, so the edit stands on nothing then.
  if (deleteRendering(ctx, op.placementId).kind !== 'trashed') {
    throw AppError.invalidInput(`The row is held elsewhere, and stays: ${op.blockId}`)
  }
}

function applyCreate(ctx: Ctx, op: CreateOp): void {
  const taken = statement(ctx.db, 'SELECT 1 FROM blocks WHERE id = ? UNION ALL SELECT 1 FROM placements WHERE id = ?').get(op.blockId, op.placementId)
  if (taken !== undefined) throw AppError.invalidInput(`The row's ids are taken: ${op.blockId}`)
  const made = createBlock(ctx, op.content, null, op.parentId, op.position, {
    id: op.blockId,
    placementId: op.placementId,
    at: op.at,
    ...(op.origin !== undefined ? { origin: op.origin } : {}),
  })
  if (made.placement.parentId !== op.parentId || made.placement.position !== op.position) {
    throw AppError.invalidInput(`The row went somewhere else than the edit put it: ${op.blockId}`)
  }
  // A row you make takes the child tags of the block it is made under, as
  // `create_block` gives them (./tag-children.ts).
  const took = applyChildTags(ctx, op.parentId, op.blockId)
  if (op.task !== null) {
    setTaskState(ctx, op.blockId, op.task, op.at)
    // A pasted or duplicated done task keeps when it was done.
    if (op.task === 'done' && op.closedAt !== undefined) {
      statement(ctx.db, 'UPDATE blocks SET closed_at = ? WHERE id = ?').run(op.closedAt, op.blockId)
    }
  }
  // The window normalized it as a note is kept, so it is written as it came.
  if (op.note !== undefined && op.note !== '' && setBlockNote(ctx, op.blockId, op.note, op.at) !== op.note) {
    throw AppError.invalidInput(`The note is kept otherwise than the edit wrote it: ${op.blockId}`)
  }
  // Made at the key: the row keeps the window's time as edited too, the box
  // or the fields its child tags gave it included.
  if (op.task !== null || op.note !== undefined || took.length > 0) statement(ctx.db, 'UPDATE blocks SET updated_at = ? WHERE id = ?').run(op.at, op.blockId)
}

/**
 * A row's text, its kind with it where the op says so; what its labels
 * changed, which its undo puts back (backlog #1837), or null for nothing
 * and for undo's write, which keeps them.
 */
function applyText(ctx: Ctx, op: TextOp): RelabelReceipt | null {
  const kind = statement(ctx.db, 'SELECT kind FROM blocks WHERE id = ?', { pluck: true }).get(op.blockId) as string | null | undefined
  if (kind === undefined) throw AppError.notFound(op.blockId)
  // The row's kind changes with its text, as one write (a formula made or
  // unmade, FX2): refused whole when the row's kind moved since the window read it.
  // Its labels follow once, with the text, from the name under the kind it had (#1730).
  if (op.rowKind !== undefined) {
    if (kind !== op.rowKind.before) throw AppError.invalidInput(`The row's kind changed since the edit was made: ${op.blockId}`)
    setBlockKind(ctx, op.blockId, op.rowKind.after, { labels: 'keep' })
  }
  const labels = op.keepLabels === true ? 'keep' : 'now'
  updateBlock(ctx, op.blockId, op.content, null, { at: op.at, labels, kindBefore: kind, ...(op.origin !== undefined ? { origin: op.origin.after } : {}) })
  // Taken here, so the answer is the one way it reaches the step.
  return takeRelabelReceipt(ctx.db, op.blockId)
}

function applyReify(ctx: Ctx, op: ReifyOp): void {
  const at = ctx.db.prepare('SELECT block_id FROM placements WHERE id = ?').pluck().get(op.placementId) as string | undefined
  if (at !== op.canonicalId) throw AppError.invalidInput(`The clone changed since the edit was made: ${op.placementId}`)
  const made = reifyPlacementToWrapper(ctx, op.placementId, { wrapperId: op.wrapperId, at: op.at })
  // A node that is one link already is handed back as it is: the window
  // made a wrapper the main process doesn't, so the edit stands on nothing.
  if (made.block.id !== op.wrapperId || made.block.content !== op.content) {
    throw AppError.invalidInput(`The clone became another wrapper than the edit made: ${op.placementId}`)
  }
}

function applyMove(ctx: Ctx, op: MoveOp): void {
  const at = statement(ctx.db, 'SELECT block_id, parent_id, position FROM placements WHERE id = ?').get(op.placementId) as
    | { block_id: string; parent_id: string | null; position: string }
    | undefined
  if (at?.block_id !== op.blockId || at.parent_id !== op.from.parentId || at.position !== op.from.position) {
    throw AppError.invalidInput(`The row moved since the edit was made: ${op.placementId}`)
  }
  // An undo's move back takes away what the move filled (./field-from-parent.ts).
  if (op.unfill !== undefined) unfillOnMove(ctx, op.blockId, op.unfill)
  const placed = movePlacement(ctx, op.placementId, op.to.parentId, op.to.position)
  if (placed.parentId !== op.to.parentId || placed.position !== op.to.position) {
    throw AppError.invalidInput(`The row went somewhere else than the edit put it: ${op.placementId}`)
  }
  // A gesture's move under a new parent fills the row's fields switched on
  // to fill from the row above; the window's lists take them with the
  // change set (your answer of 2026-11-16).
  if (op.fill !== undefined && op.to.parentId !== op.from.parentId) fillOnMove(ctx, op.blockId, op.to.parentId, op.fill)
}
