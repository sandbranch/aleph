import type { BlockKind, RelabelReceipt } from '@aleph/shared'
import { historyStore } from './history-store.js'
import type { Command } from './types.js'
import { now as clockNow } from '@aleph/shared/clock'

interface ActiveRun {
  blockId: string
  before: string
  after: string
  beforeKind: BlockKind | null
  afterKind: BlockKind | null
  // What the typing did besides the text, undone with it: the node a mention
  // made (`attachToTextEdit`).
  attached: Command[]
  // What the rename's labels changed, once the edit ended (`attachRelabel`).
  labels?: RelabelReceipt[]
  // Typing in or deleting: a switch ends the step (`noteTextEditInput`).
  kind?: InputKind
  // When the run's last input came (`now()`): a pause ends the step.
  lastInputAt?: number
}

type InputKind = 'insert' | 'delete'

// How long a pause in the typing ends a step (the user's answer, 2026-10-05):
// long enough that a pause to think mid-sentence doesn't split it.
export const TYPING_PAUSE_MS = 2000

let active: ActiveRun | null = null
// The last committed `after` per block. When a fresh run opens via
// `updateTextEdit` (no focus event yet — typing snuck in during a structural
// async handler), this gives us a real `before` so the first keystroke isn't
// absorbed into the new run's baseline.
const lastCommittedAfter = new Map<string, string>()
// True while history replay is mutating DOM. The replay dispatches a
// synthetic `input` event to cancel each block's pending autosave timer;
// without this guard that synthetic event would feed back into
// `updateTextEdit` and create a phantom run that oscillates with each undo.
let suspended = false

function suspendCoalescing(): void {
  suspended = true
}

function resumeCoalescing(): void {
  suspended = false
}

// Blocks whose typing never becomes an undo step: the draft a cell of a
// fixed property types into (docs/plans/select-property-picker.md). The
// draft is thrown away when the edit ends; the pick that ends it is the step.
const untracked = new Set<string>()

/** Keep `blockId`'s typing out of history from now on. */
export function untrackTextEdits(blockId: string): void {
  untracked.add(blockId)
}

function commit() {
  const run = active
  if (!run) return
  // Cleared first: recording the step may flush again.
  active = null
  lastCommittedAfter.set(run.blockId, run.after)
  const commands = [...run.attached]
  if (!untracked.has(run.blockId) && (run.before !== run.after || run.beforeKind !== run.afterKind)) {
    commands.push({
      kind: 'updateBlock',
      blockId: run.blockId,
      before: run.before,
      after: run.after,
      beforeKind: run.beforeKind,
      afterKind: run.afterKind,
      ...(run.labels !== undefined ? { labels: run.labels } : {}),
    })
  }
  if (commands.length > 0) historyStore.record('typing', commands, run.blockId)
}

/**
 * Begin a typing run. The run stays open across the focus session and is
 * committed on blur, on the next undo/redo, when focus moves to a different
 * block, before a key that acts on the row (`settleTextEdit`), and where a
 * Mac text field ends a step (`breakTextEdit`, `noteTextEditInput`). A pause
 * ends the step at the next keystroke, from no timer: a run committed while
 * the editor sits idle would leave the keystrokes after it unrecorded, and
 * the next Cmd+Z would take them with the step before.
 */
export function beginTextEdit(
  blockId: string,
  before: string,
  beforeKind: BlockKind | null = null,
): void {
  if (suspended) return
  if (active && active.blockId !== blockId) commit()
  if (active?.blockId === blockId) {
    // Already tracking this block — keep `before` as the original snapshot.
    return
  }
  // Fresh focus session — drop any stale "remembered" baseline.
  lastCommittedAfter.delete(blockId)
  active = {
    blockId,
    before,
    after: before,
    beforeKind,
    afterKind: beforeKind,
    attached: [],
  }
  pendingKind = null
}

/** Update the latest content for the active run. */
export function updateTextEdit(
  blockId: string,
  after: string,
  afterKind: BlockKind | null = null,
): void {
  if (suspended) return
  if (active?.blockId !== blockId) {
    // No run for this block: the focus event was missed, or a structural key
    // closed the run and typing went on. Another block's run is a step of its
    // own, committed first. The new run starts from what history last saw of
    // this block, so the first keystroke isn't lost into the baseline.
    commit()
    const remembered = lastCommittedAfter.get(blockId)
    active = {
      blockId,
      before: remembered ?? after,
      after,
      beforeKind: afterKind,
      afterKind,
      attached: [],
      ...(pendingKind?.blockId === blockId ? { kind: pendingKind.kind, lastInputAt: pendingKind.at } : {}),
    }
    pendingKind = null
    return
  }
  active.after = after
  active.afterKind = afterKind
}

// The kind an input announced before the run it starts was open, and when.
let pendingKind: { blockId: string; kind: InputKind; at: number } | null = null

/**
 * A step of typing ends where a Mac text field ends one (the user's answer,
 * 2026-10-05): when the caret moves by a click or an arrow key, when typing
 * in turns to deleting or back, and after a pause of `TYPING_PAUSE_MS`. The
 * typing so far becomes a step; the next keystroke opens a run from where it
 * ended (`lastCommittedAfter`).
 */
export function breakTextEdit(blockId: string): void {
  if (active?.blockId === blockId) commit()
}

/**
 * What the input about to land in `blockId` does, from its `inputType`
 * (`beforeinput`, before the text changes): a switch between typing in and
 * deleting, or a pause since the last input, closes the run there. Enter and
 * line breaks are structural, and settle the run themselves. An input in the
 * middle of a composition (`midComposition`: an accent, an input method's
 * candidates) ends no step, so a step never holds half a character.
 */
export function noteTextEditInput(blockId: string, inputType: string, midComposition = false): void {
  if (suspended || inputType === 'insertParagraph' || inputType === 'insertLineBreak') return
  const kind: InputKind | null = inputType.startsWith('delete') ? 'delete' : inputType.startsWith('insert') ? 'insert' : null
  if (kind === null) return
  const now = clockNow()
  if (active?.blockId === blockId) {
    const switched = active.kind !== undefined && active.kind !== kind
    const paused = active.lastInputAt !== undefined && now - active.lastInputAt >= TYPING_PAUSE_MS
    if (!midComposition && (switched || paused)) commit()
    else {
      active.kind = kind
      active.lastInputAt = now
      return
    }
  }
  pendingKind = { blockId, kind, at: now }
}

/**
 * Close the typing before a key that acts on the row: Enter, Tab, a merge, a
 * move, a tag picked. `content` is the row as it stands, before the key
 * changes it, so the typing is its own step, undone after the key's.
 */
export function settleTextEdit(blockId: string, content: string): void {
  if (active?.blockId === blockId) active.after = content
  flushTextEdit()
}

/**
 * A step wrote `content` to the block: history's own record of it, or an undo
 * putting it back. Typing from here on is measured against it. A run the step
 * itself opened, by setting the editor's text ahead of the write, becomes
 * empty; a run holding other typing is left alone.
 */
export function rebaseTextEdit(blockId: string, content: string): void {
  lastCommittedAfter.set(blockId, content)
  if (active?.blockId === blockId && active.after === content) active.before = content
}

/**
 * The editor's text was written from the block itself, not typed: a code
 * block's editor switching shape with its kind (C3). A run on the block
 * that holds no typing yet starts from that text, so a focus taken on the
 * text before the write measures nothing against it.
 */
export function restartTextEdit(blockId: string, content: string): void {
  lastCommittedAfter.set(blockId, content)
  if (active?.blockId === blockId && active.before === active.after) {
    active.before = content
    active.after = content
  }
}

/**
 * A command the typing in `blockId` caused, undone with it: the node a
 * mention made goes with the mention. With no run on the block, a step of its
 * own.
 */
export function attachToTextEdit(blockId: string, command: Command): void {
  if (active?.blockId === blockId) {
    active.attached.push(command)
    return
  }
  historyStore.record(command.kind, [command], blockId)
}

/**
 * What a typed rename's labels changed, from `settleLabels`: undone with the
 * step that wrote the name (docs/plans/clones-pills-links.md). `content` is
 * the text the labels followed to, so a receipt never joins another step. A
 * run with nothing typed yet makes no step, so the name is an earlier one's.
 */
export function attachRelabel(blockId: string, content: string, receipt: RelabelReceipt | null): void {
  if (active?.blockId === blockId && (active.before !== active.after || active.beforeKind !== active.afterKind)) {
    if (active.after === content) active.labels = [...(active.labels ?? []), ...(receipt === null ? [] : [receipt])]
    return
  }
  historyStore.attachRelabel(blockId, content, receipt)
}

/**
 * Blocks changed outside Aleph (a reload, LR1): a typing run on one of them
 * ends here, so the step it makes is marked with the others and an undo
 * never writes its old text over the edit made outside.
 */
export function endTextEditOn(blockIds: ReadonlySet<string>): void {
  if (active !== null && blockIds.has(active.blockId)) commit()
  if (activeNote !== null && blockIds.has(activeNote.blockId)) commitNote()
}

/** Force-commit the active runs, text and note, if any. */
export function flushTextEdit(): void {
  commit()
  commitNote()
}

// --- the note run (O6) -------------------------------------------------------
//
// A note is edited in its own element, so it keeps its own run: opened when
// the note gains focus, committed as one `setBlockNote` step by the same
// flushes that close a text run (blur, the next undo/redo, a structural
// action). Only one editor holds focus, so the two runs never interleave.

interface NoteRun {
  blockId: string
  before: string
  after: string
}

let activeNote: NoteRun | null = null

function commitNote() {
  const run = activeNote
  if (!run) return
  activeNote = null
  if (run.before !== run.after) {
    historyStore.run({ kind: 'setBlockNote', blockId: run.blockId, before: run.before, after: run.after }, run.blockId)
  }
}

/** Begin a note run from the note as it stood when the editor took focus. */
export function beginNoteEdit(blockId: string, before: string): void {
  if (suspended) return
  if (activeNote?.blockId === blockId) return
  commit()
  commitNote()
  activeNote = { blockId, before, after: before }
}

/** The note as it stands now. Opens a run if the focus event was missed. */
export function updateNoteEdit(blockId: string, after: string): void {
  if (suspended) return
  if (activeNote?.blockId !== blockId) {
    commitNote()
    activeNote = { blockId, before: after, after }
    return
  }
  activeNote.after = after
}

// Wire the store so undo/redo can flush before popping the stack and so
// replay can suspend the coalescer while it mutates the DOM.
historyStore.setFlushTextEdit(flushTextEdit)
historyStore.setRebaseTextEdit(rebaseTextEdit)
historyStore.setCoalescerControls(suspendCoalescing, resumeCoalescing)
