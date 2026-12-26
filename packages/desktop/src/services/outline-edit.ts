// A row's gesture at its key (P4, docs/plans/p4-instant-row-move.md): the
// window lands the edit in the lists it shows (`DataVersion`'s `landEdit`),
// records its undo step, and sends the edit to the main process, which
// applies it in one transaction. A refusal reads the lists again, so the
// rows go back where the main process keeps them, and the step goes.

import { contentKind, FORMULA_KIND, isLongWriteCancelled, restoredOwnLists, textOpLabels, withFillTokens, type BlockWithPlacement, type OutlineEdit, type OutlineEditAnswer, type OutlineOp } from '@aleph/shared'
import type { EditLanding } from '../contexts/DataVersion.js'
import { bridgeEditRows, bridgeLandEdit, bridgeSettleEdit } from './data-version-bridge.js'
import { historyStore } from './history/history-store.js'
import type { Command, ReplayExtras } from './history/types.js'
import { rawLocalDataService } from './local-data-service.js'
import { ringRowBell } from '../lib/row-bell.js'
import { drawnAhead, drawnCommand } from './drawn-edits.js'
import { keptFormula } from '../lib/formula-text.js'

export interface AtKey extends EditLanding {
  /** The undo step's label. */
  label: string
  edit: OutlineEdit
  /** Lists the gesture holds off screen: a closed row's rows, read ahead. */
  lists?: ReadonlyMap<string, readonly BlockWithPlacement[]>
  /** The rows the gesture makes, by placement, as the main process will read them back. */
  rows?: ReadonlyMap<string, BlockWithPlacement>
  /**
   * The row the caret is in: an undo puts the caret back there, and a
   * refusal rings it. None for a selection's gesture, whose undo leaves the
   * selection be.
   */
  primaryBlockId: string | null
  /** The row a refusal rings, where it isn't `primaryBlockId`'s. */
  bellBlockId?: string
  /**
   * Where the caret stood in `primaryBlockId` before the gesture, for one
   * whose editor rewrote the row before the step (a paste of lines): what
   * an undo puts back. Read from the row when left out.
   */
  caretBefore?: number
  /**
   * The text each row the gesture takes away holds in its editor, by block,
   * the rows `under` it among them, where its list may lag the typing just
   * saved: what an undo brings back, in the form each row's save stores
   * (`storedText`).
   */
  texts?: ReadonlyMap<string, string>
  /** The lists under a row the gesture takes away, by key, as the window shows them: what an undo shows again with it. */
  under?: ReadonlyMap<string, readonly BlockWithPlacement[]>
}

/**
 * A row's editor text as its save stores it: a formula's editor shows it at
 * the workspace's marks, so it goes back in its kept form (#1987). Every
 * text a step takes from an editor passes here, once.
 */
function storedText(row: BlockWithPlacement, typed: string): string {
  return row.block.kind === FORMULA_KIND ? keptFormula(typed) : typed
}

/**
 * Make a gesture at its key. False when no list on screen shows what it
 * changes: the caller goes the main process's way.
 */
export function editAtKey(made: AtKey): boolean {
  // A move under a new parent fills a field from the row above; its token
  // names that fill for the undo (docs/plans/field-from-parent.md).
  // A gesture on a row a day draws from no block makes its copy first (`drawn-edits.ts`).
  const ahead = drawnAhead(made.edit.ops)
  if (ahead !== null) made = { ...made, edit: { ops: [...ahead.ops, ...made.edit.ops] }, rows: new Map([...ahead.rows, ...(made.rows ?? [])]) }
  const edit = withFillTokens(made.edit, () => crypto.randomUUID())
  const seq = bridgeLandEdit(edit.ops, made.lists, { ...made, ...(made.rows !== undefined ? { made: made.rows } : {}) })
  if (seq === null) return false
  const step = historyStore.recordStep(made.label, edit.ops.map(commandOf), made.primaryBlockId, made.caretBefore)
  if (step !== null) {
    // What its undo or redo shows again at the key: the rows it made, and
    // the rows it took away as the window showed them.
    const taken = bridgeEditRows(seq)
    const trashed = new Set(edit.ops.flatMap((op) => (op.kind === 'trash' ? [op.placementId] : [])))
    const asTyped = (row: BlockWithPlacement): BlockWithPlacement => {
      const typed = made.texts?.get(row.block.id)
      const content = typed === undefined ? undefined : storedText(row, typed)
      return content === undefined || content === row.block.content
        ? row
        : { ...row, block: { ...row.block, content, type: contentKind(content, row.block.kind ?? null) } }
    }
    step.rows = new Map([...(made.rows ?? []), ...[...(taken ?? [])].filter(([id]) => trashed.has(id)).map(([id, row]) => [id, asTyped(row)] as const)])
    // And the rows under a row it took away, which come back with it
    // (#1958), each with the text its editor held (#1967).
    if (made.under !== undefined) step.under = new Map([...made.under].map(([key, list]) => [key, list.map(asTyped)] as const))
  }
  // A text written is the baseline the typing after it is measured from.
  for (const op of edit.ops) if (op.kind === 'text') historyStore.rebaseText(op.blockId, op.content)
  send(edit, seq, made.bellBlockId ?? made.primaryBlockId, (answer) => {
    // What only the main process knew goes into the step: a tick's mapped
    // fields as they were (T9), a wrapper gone for good as it was, and what
    // a text's labels changed (backlog #1837), which their undo puts back.
    answer.receipts.forEach((receipt, i) => {
      const command = step?.commands[i]
      if (command?.kind === 'updateBlock') command.labels = [...(command.labels ?? []), ...textOpLabels(receipt)]
      if (receipt === null) return
      if (command?.kind === 'setTaskState' && 'fields' in receipt && receipt.fields.length > 0) command.fields = receipt.fields
      if (command?.kind === 'convertToClone' && 'placement' in receipt) command.removed = receipt
    })
  }, () => {
    if (step !== null) historyStore.dropStep(step)
  })
  return true
}

/**
 * An undo or a redo of a step made at the key, replayed at the key: `ops`,
 * landed on what the window shows with the rows the step kept, and sent.
 * False when the window can't land them: the history store replays the step
 * the main process's way. `refused`: the main process refused them, and the
 * lists read again show where the rows are. `answered`: what it answered,
 * which a redo learns its labels from (backlog #1837). `under`: the lists
 * under a row an undo brings back, as the step kept them (#1958).
 */
export function replayAtKey(
  ops: OutlineOp[],
  rows: ReadonlyMap<string, BlockWithPlacement>,
  primaryBlockId: string | null,
  refused: () => void,
  { answered = () => {}, under }: ReplayExtras = {},
): boolean {
  // A redo of rows made at the key (a Duplicate's copy and its rows): the
  // undo unmounted the copy's own list, so its rows land in an empty one.
  const lists = restoredOwnLists(ops, rows)
  // An undo of a row taken away with its rows: they mount with it, in its commit.
  for (const [key, list] of under ?? []) lists.set(key, [...list])
  const seq = bridgeLandEdit(ops, lists, { made: rows, ...(under !== undefined ? { keep: [...under.keys()] } : {}) })
  if (seq === null) return false
  send({ ops }, seq, primaryBlockId, answered, refused)
  return true
}

historyStore.setReplayAtKey(replayAtKey)

/** Send an edit landed at the key; settle it with the main process's answer. */
function send(edit: OutlineEdit, seq: number, primaryBlockId: string | null, answered: (answer: OutlineEditAnswer) => void, refused: () => void): void {
  rawLocalDataService.applyOutlineEdit(edit).then(
    (answer) => {
      answered(answer)
      bridgeSettleEdit(seq, true)
    },
    (err: unknown) => {
      console.warn('[edit] refused by the main process', err)
      bridgeSettleEdit(seq, false)
      refused()
      // Heard, and refused: the bell on the row, wherever it stands now. A
      // large write you cancelled rings none (EA15d part 4): you asked for it.
      if (primaryBlockId !== null && !isLongWriteCancelled(err)) {
        requestAnimationFrame(() => { ringRowBell(document.querySelector(`[data-block-id="${CSS.escape(primaryBlockId)}"]`)) })
      }
    },
  )
}

/** An op as the undo step's command, which undo replays backwards. */
function commandOf(op: OutlineOp): Command {
  switch (op.kind) {
    case 'move':
      return {
        kind: 'movePlacement',
        placementId: op.placementId,
        oldParentId: op.from.parentId,
        oldPos: op.from.position,
        newParentId: op.to.parentId,
        newPos: op.to.position,
        blockId: op.blockId,
        ...(op.fill !== undefined ? { fill: op.fill } : {}),
      }
    case 'reify':
      return {
        kind: 'reifyPlacementToWrapper',
        placementId: op.placementId,
        canonicalBlockId: op.canonicalId,
        wrapperBlockId: op.wrapperId,
        wasReference: op.wasReference,
      }
    case 'create':
      // Undo trashes the row (its task with it); redo restores it.
      return {
        kind: 'createBlock',
        blockId: op.blockId,
        placementId: op.placementId,
        parentId: op.parentId,
        position: op.position,
        content: op.content,
        blockType: null,
      }
    case 'text':
      return {
        kind: 'updateBlock',
        blockId: op.blockId,
        before: op.before,
        after: op.content,
        // A kind that changes with the text (a formula made or unmade, FX2) goes back with it.
        beforeKind: op.rowKind?.before ?? null,
        afterKind: op.rowKind?.after ?? null,
        ...(op.origin !== undefined ? { origin: op.origin } : {}),
      }
    case 'trash':
      // Undo restores the row from the trash, where its place waits.
      return { kind: 'trashBlock', blockId: op.blockId }
    case 'task':
      // Its mapped fields come with the main process's answer.
      return { kind: 'setTaskState', blockId: op.blockId, before: op.before, after: op.after, repeat: null }
    case 'note':
      return { kind: 'setBlockNote', blockId: op.blockId, before: op.before, after: op.note }
    case 'restore':
      // An edit made at the key never restores; an undo replays it.
      return { kind: 'restoreFromTrash', blockId: op.blockId }
    case 'copy':
      // Undo takes every row the copy made away, its rows first; redo brings
      // them back with the same ids (`replayOps`, or `undoPasteRows`).
      return {
        kind: 'pasteRows',
        receipt: { created: op.made.map(({ blockId, placementId }) => ({ blockId, placementId })), placed: [], restored: [], replaced: null, tagBlocks: [] },
      }
    case 'drawn':
      return drawnCommand(op)
    case 'unwrap':
      return {
        kind: 'convertToClone',
        containerPlacementId: op.placementId,
        containerBlockId: op.wrapperId,
        referencedBlockId: op.canonicalId,
        newPlacementId: op.newPlacementId,
        newPlacementWasCreated: true,
      }
  }
}
