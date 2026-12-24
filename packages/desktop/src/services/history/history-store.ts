import type { BlockWithPlacement, OutlineEditAnswer, OutlineOp, RelabelReceipt } from '@aleph/shared'
import type { LocalDataService } from '../local-data-service.js'
import type { Batch, Command, ReplayExtras } from './types.js'
import { displayTagName, isLongWriteCancelled, present, textOpLabels, viewChangeTravels, now as clockNow } from '@aleph/shared'
import { getCursorOffset, setCursorAt } from '../../lib/editor-dom.js'
import { cssEscape, holdDomWrites, releaseDomWrites, setBlockDomContent, setNoteDomContent } from './dom-writes.js'
import { contentToVisibleText } from '../../lib/render-links.js'
import { markTouched } from '../../lib/undo-mark.js'
import { touchedBy } from './touched.js'
import { applyCommand } from './apply-command.js'
import { skippedOnReplay } from './replay-skip.js'
import { ringRowBell } from '../../lib/row-bell.js'

/** A block id as a step's commands name it. */
const BLOCK_ID = /[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}/g

const CAPACITY = 500

type BumpFn = (topics?: string[], afterNotify?: () => void, options?: { travel?: boolean }) => void

/**
 * Whether a step's replay lets rows travel: a step of view changes alone
 * travels only where one changed the list's order (`viewChangeTravels`), so
 * undoing a filter puts the rows back in place, as setting it did (motion
 * rule 2, D125). Every other step moves rows as its edit did.
 */
function stepTravels(commands: readonly Command[]): boolean {
  return commands.some((c) => c.kind !== 'setBlockView' || viewChangeTravels(c.before, c.after))
}

class HistoryStore {
  private past: Batch[] = []
  private future: Batch[] = []
  private active: Batch | null = null
  private busy = false
  private bumpFn: BumpFn = (_topics, afterNotify) => afterNotify?.()
  private rawService: LocalDataService | null = null
  private flushTextEditFn: () => void = () => {}
  private rebaseTextEditFn: (blockId: string, content: string) => void = () => {}
  // Where the last replayed text change ended, for the caret.
  private replayCaret: { blockId: string; offset: number } | null = null

  setBump(fn: BumpFn) {
    this.bumpFn = fn
  }

  // How a step made at the key replays at the key (P4, `../outline-edit.ts`).
  private replayAtKeyFn: ReplayAtKey | null = null

  setReplayAtKey(fn: ReplayAtKey) {
    this.replayAtKeyFn = fn
  }

  /**
   * Undo or redo a step made at the key, at the key: its ops built from its
   * commands, landed on what the window shows with the rows it kept, and
   * sent; the text it puts back written into its editors, and the caret put
   * back. False when the step holds a command the window can't rebuild
   * exactly (a wrapper, a merge, a relabel, a repeat), or the window can't
   * land it: the main process's replay then.
   */
  private replayedAtKey(batch: Batch, dir: 'undo' | 'redo'): boolean {
    if (batch.rows === undefined || this.replayAtKeyFn === null) return false
    const ops = replayOps(batch, dir, clockNow())
    if (ops === null) return false
    const landed = this.replayAtKeyFn(ops, batch.rows, batch.primaryBlockId, () => {
      // Refused: the step goes back where it was.
      if (dir === 'undo') {
        this.future = this.future.filter((b) => b !== batch)
        this.past.push(batch)
      } else {
        this.past = this.past.filter((b) => b !== batch)
        this.future.push(batch)
      }
    }, dir === 'redo' ? { answered: (answer) => { learnLabels(batch.commands, ops, answer) } } : { under: batch.under })
    if (!landed) return false
    this.replayCaret = null
    this.coalescerSuspend?.()
    try {
      for (const op of ops) {
        if (op.kind === 'text') {
          setBlockDomContent(op.blockId, op.content)
          this.rebaseTextEditFn(op.blockId, op.content)
          this.replayCaret = { blockId: op.blockId, offset: changeEnd(op.before, op.content) }
        } else if (op.kind === 'note') {
          setNoteDomContent(op.blockId, op.note)
        }
      }
    } finally {
      this.coalescerResume?.()
    }
    this.focusBatch(batch, dir)
    const touched = touchedBy(batch.commands)
    requestAnimationFrame(() => { markTouched(touched) })
    return true
  }

  /**
   * A step is open: its writes are under way, and what they changed lands
   * once it closes, with the bumps made inside it (EA6, `DataVersion`).
   */
  isBatching(): boolean {
    return this.active !== null
  }

  private closeListeners = new Set<() => void>()

  /** Hear each step close, once its writes are done. Returns the unsubscribe. */
  onStepClosed(fn: () => void): () => void {
    this.closeListeners.add(fn)
    return () => { this.closeListeners.delete(fn) }
  }

  private stepClosed(): void {
    for (const fn of this.closeListeners) fn()
  }

  setRawService(svc: LocalDataService) {
    this.rawService = svc
  }

  /** Coalescer registers itself so undo/redo can flush the active typing run. */
  setFlushTextEdit(fn: () => void) {
    this.flushTextEditFn = fn
  }

  /** And so a replayed text becomes the baseline of the typing after it. */
  setRebaseTextEdit(fn: (blockId: string, content: string) => void) {
    this.rebaseTextEditFn = fn
  }

  /** A text written outside the editors is the baseline of the typing after it. */
  rebaseText(blockId: string, content: string): void {
    this.rebaseTextEditFn(blockId, content)
  }

  /** Add a single command to the current batch (or start a one-shot batch). */
  run(command: Command, primaryBlockId: string | null = null): void {
    if (this.active) {
      this.active.commands.push(command)
      if (primaryBlockId && !this.active.primaryBlockId) {
        this.active.primaryBlockId = primaryBlockId
      }
      return
    }
    this.pushBatch({
      label: command.kind,
      commands: [command],
      primaryBlockId: primaryBlockId ?? primaryBlockIdForCommand(command),
    })
  }

  /**
   * Several commands as one step, recorded at once: they already ran. Joins
   * the open batch, if there is one, like `run`.
   */
  record(label: string, commands: Command[], primaryBlockId: string | null = null): void {
    if (commands.length === 0) return
    if (this.active) {
      for (const command of commands) this.run(command, primaryBlockId)
      return
    }
    this.pushBatch({ label, commands, primaryBlockId })
  }

  /**
   * A step made at the key (P4, docs/plans/p4-instant-row-move.md): its
   * commands recorded before their writes return, with where the caret
   * stood in `primaryBlockId`, as `batch` keeps it (`caretBefore`, for a
   * caller that rewrote the row before the step). Joins the open batch, if
   * there is one. Returns the step, for `dropStep` should the main process
   * refuse its edit; null when it joined another, which stays.
   */
  recordStep(label: string, commands: Command[], primaryBlockId: string | null, caretBefore?: number): Batch | null {
    if (commands.length === 0) return null
    if (this.active) {
      for (const command of commands) this.run(command, primaryBlockId)
      return null
    }
    const batch: Batch = { label, commands, primaryBlockId }
    const caret = caretBefore ?? caretIn(primaryBlockId)
    if (caret !== null) batch.caretBefore = caret
    this.pushBatch(batch)
    return batch
  }

  /**
   * A step whose edit the main process refused: gone from both stacks (P4).
   * An edit made on top of it is refused in its turn, since it names the row
   * where the refused one put it, and its step goes the same way.
   */
  dropStep(batch: Batch): void {
    this.past = this.past.filter((b) => b !== batch)
    this.future = this.future.filter((b) => b !== batch)
  }

  /**
   * What the typing just committed in `blockId` meant, as a command: a tag
   * row's new name is a rename of the tag. The typing's text change gives way
   * to it, so the two are one step; with no typing of that block on top,
   * `command` is a step of its own.
   */
  replaceTyping(blockId: string, command: Command): void {
    const top = this.past[this.past.length - 1]
    if (!this.active && top?.label === 'typing' && top.primaryBlockId === blockId) {
      top.commands = top.commands.filter((c) => !(c.kind === 'updateBlock' && c.blockId === blockId))
      top.commands.push(command)
      top.label = command.kind
      return
    }
    this.run(command, blockId)
  }

  /**
   * The typing that renamed `blockId`, on top, taken out: the step that
   * follows records the rename whole (a tag joined into another on its
   * rename, `commitTagName`), and its undo puts the name back.
   */
  dropTyping(blockId: string): void {
    const top = this.past[this.past.length - 1]
    if (this.active || top?.label !== 'typing' || top.primaryBlockId !== blockId) return
    top.commands = top.commands.filter((c) => !(c.kind === 'updateBlock' && c.blockId === blockId))
    if (top.commands.length === 0) this.past.pop()
  }

  /**
   * Fold into the step on top the typing in `blockId` just beneath it: its
   * runs back to the one that began on `from`, the text the block held when
   * its editor was entered, or every run of it on top when there is no text.
   * For a step that ends an edit the typing was part of: a link typed over a
   * value binds the value to the link's node when the cell is left, and one
   * undo puts the value back as the cell was entered (backlog #1928). The
   * typing goes first, as it ran, so an undo takes the step back before it.
   * Another step beneath, another block's typing or a stale run ends the walk.
   */
  joinTyping(blockId: string, from: string | null): void {
    if (this.active || this.busy || this.future.length > 0) return
    const top = this.past[this.past.length - 1]
    let at = this.past.length - 1
    while (at > 0) {
      const below = present(this.past[at - 1])
      if (below.label !== 'typing' || below.primaryBlockId !== blockId || below.stale === true) break
      at--
      if (from !== null && below.commands.some((c) => c.kind === 'updateBlock' && c.blockId === blockId && c.before === from)) break
    }
    if (top === undefined || at === this.past.length - 1) return
    const typing = this.past.splice(at, this.past.length - 1 - at)
    top.commands = [...typing.flatMap((b) => b.commands), ...top.commands]
  }

  hasRedo(): boolean {
    return this.future.length > 0
  }

  /**
   * A blank row a step made going away, as when a row made by Enter is left
   * empty: `remove` records into that step, so undo brings back no blank nobody
   * asked for. The step may lie below later ones that never touched the blank.
   * False, without running `remove`, otherwise or once something was undone.
   */
  async cleanUpCreation(
    blockId: string,
    placementId: string | null,
    remove: () => Promise<void>,
  ): Promise<boolean> {
    if (this.active || this.busy || this.future.length > 0) return false
    const touches = (b: Batch) => {
      const text = JSON.stringify(b.commands)
      return text.includes(blockId) || (placementId !== null && text.includes(placementId))
    }
    let at = -1
    for (let i = this.past.length - 1; i >= 0; i--) {
      const b = present(this.past[i])
      if (b.commands.some((c) => c.kind === 'createBlock' && c.blockId === blockId)) {
        at = i
        break
      }
      if (touches(b)) return false
    }
    if (at === -1) return false
    const made = present(this.past[at])
    this.past.splice(at, 1)
    this.active = made
    // Held while the removal records, so an undo can't move the stack under it.
    this.busy = true
    try {
      await remove()
    } catch (err) {
      this.past.splice(at, 0, made)
      throw err
    } finally {
      this.active = null
      this.busy = false
      this.stepClosed()
    }
    if (!madeOnly(made, blockId)) this.past.splice(at, 0, made)
    return true
  }

  /**
   * Fold into the step on top the earlier steps that only made and filled
   * `blockId`: its typing, and the `createBlock` that made it, taken out of
   * the step it sits in (the blank row the last Fields pick opened). For a
   * step that is one act to the user: a field added to a tag's Fields is the
   * row, its name and the bind, so one undo takes all three (the user's
   * answer, 2026-10-05). Steps that never touched the row are passed over,
   * as `cleanUpCreation` passes them; a step that touched it any other way
   * stops the walk, and what lies below it stays as it was.
   */
  absorbRow(blockId: string, placementId: string | null): void {
    if (this.active || this.busy || this.future.length > 0) return
    const top = this.past[this.past.length - 1]
    if (!top) return
    const names = (c: unknown) => {
      const text = JSON.stringify(c)
      return text.includes(blockId) || (placementId !== null && text.includes(placementId))
    }
    // Newest first; applied only once the walk ends.
    const taken: Command[][] = []
    const drop: number[] = []
    let creation: { at: number; rest: Command[] } | null = null
    for (let i = this.past.length - 2; i >= 0; i--) {
      const b = present(this.past[i])
      if (!names(b.commands)) continue
      if (b.label === 'typing' && b.commands.every((c) => c.kind === 'updateBlock' && c.blockId === blockId)) {
        taken.push(b.commands)
        drop.push(i)
        continue
      }
      const k = b.commands.findIndex((c) => c.kind === 'createBlock' && c.blockId === blockId)
      if (k !== -1) {
        const rest = b.commands.filter((_, j) => j !== k)
        if (!names(rest)) {
          taken.push([present(b.commands[k])])
          creation = { at: i, rest }
        }
      }
      break
    }
    if (taken.length === 0) return
    top.commands = [...taken.reverse().flat(), ...top.commands]
    if (creation !== null) {
      if (creation.rest.length === 0) drop.push(creation.at)
      else present(this.past[creation.at]).commands = creation.rest
    }
    for (const i of drop.sort((a, b) => b - a)) this.past.splice(i, 1)
  }

  /**
   * Group commands into one batch. Nested batches join the outer batch.
   * `primaryBlockId` is the block that should receive focus after a future
   * undo/redo replay (typically the active editor at the time of the action).
   * `caretBefore` is where the caret stood in it, for a caller that changed
   * the row's text before opening the step; others leave it to be read.
   */
  async batch<T>(
    label: string,
    fn: () => T | Promise<T>,
    primaryBlockId: string | null = null,
    caretBefore?: number,
  ): Promise<T> {
    if (this.active) {
      // Nested — join outer batch.
      return await fn()
    }
    this.active = { label, commands: [], primaryBlockId }
    // Where the caret stands now, unless the caller rewrote the row before
    // the step and says where it stood.
    const caret = caretBefore ?? caretIn(primaryBlockId)
    if (caret !== null) this.active.caretBefore = caret
    try {
      const result = await fn()
      const batch = this.active
      this.active = null
      if (batch.commands.length > 0) this.pushBatch(batch)
      this.stepClosed()
      return result
    } catch (err) {
      // On error, drop the partial batch (the forward ops that did run will
      // not be undoable from here). The user would have seen the error.
      this.active = null
      this.stepClosed()
      throw err
    }
  }

  private pushBatch(batch: Batch) {
    this.past.push(batch)
    if (this.past.length > CAPACITY) this.past.shift()
    this.future = []
  }

  async undo(): Promise<void> {
    if (this.busy) return
    // Flush any in-progress typing run so the latest characters are on the stack.
    this.flushTextEditFn()
    const batch = this.past.pop()
    // Nothing to undo: the key is heard, and refused, as a stale step is.
    if (!batch) {
      ringRowBell(document.activeElement)
      return
    }
    if (batch.stale) {
      ringRowBell(document.activeElement)
      return
    }
    if (this.replayedAtKey(batch, 'undo')) {
      this.future.push(batch)
      return
    }
    this.busy = true
    const at = this.reportStep('undo')
    try {
      const writes = await this.replayHoldingText(batch.commands, 'undo')
      this.future.push(batch)
      await this.land(batch, writes, 'undo')
    } catch (err) {
      // A large write cancelled (EA15d part 4): it rolled back, and the step stays where it was.
      if (!isLongWriteCancelled(err)) throw err
      this.past.push(batch)
    } finally {
      this.busy = false
      this.reportStep('undo', at)
    }
  }

  async redo(): Promise<void> {
    if (this.busy) return
    this.flushTextEditFn()
    const batch = this.future.pop()
    if (!batch) {
      ringRowBell(document.activeElement)
      return
    }
    if (batch.stale) {
      ringRowBell(document.activeElement)
      return
    }
    if (this.replayedAtKey(batch, 'redo')) {
      this.past.push(batch)
      return
    }
    this.busy = true
    const at = this.reportStep('redo')
    try {
      const writes = await this.replayHoldingText(batch.commands, 'redo')
      this.past.push(batch)
      await this.land(batch, writes, 'redo')
    } catch (err) {
      // A large write cancelled (EA15d part 4): it rolled back, and the step stays where it was.
      if (!isLongWriteCancelled(err)) throw err
      this.future.push(batch)
    } finally {
      this.busy = false
      this.reportStep('redo', at)
    }
  }

  /**
   * The step's start, and its end once given the start, for the activity
   * log: the writes it replays between are marked as its own. Sent and
   * forgotten; the calls arrive in order.
   */
  private reportStep(step: 'undo' | 'redo', startedAt?: number): number {
    const now = clockNow()
    const report = startedAt === undefined
      ? { kind: 'history' as const, at: now, step, phase: 'start' as const }
      : { kind: 'history' as const, at: startedAt, step, phase: 'end' as const, ms: now - startedAt }
    void this.rawService?.recordActivityEvent?.(report)?.catch(() => { /* why: an activity report that can't be sent is dropped; reporting never raises. */ })
    return now
  }

  /**
   * What a typed rename's labels changed, learned when the edit ended
   * (`settleLabels`): it joins the newest step that wrote the block's text
   * to the name the labels followed. Null says the labels changed nothing,
   * so undo relabels nothing either.
   */
  attachRelabel(blockId: string, content: string, receipt: RelabelReceipt | null): void {
    const batches = this.active ? [this.active, ...[...this.past].reverse()] : [...this.past].reverse()
    for (const batch of batches) {
      for (let i = batch.commands.length - 1; i >= 0; i--) {
        const cmd = present(batch.commands[i])
        if (cmd.kind !== 'updateBlock' || cmd.blockId !== blockId) continue
        if (cmd.after !== content) return
        cmd.labels = [...(cmd.labels ?? []), ...(receipt === null ? [] : [receipt])]
        return
      }
    }
  }

  /**
   * The blocks a reload changed outside Aleph (LR1, docs/plans/live-reload.md):
   * a step that names one would revert that edit, so it stays on its stack,
   * marked, and is dropped with the bell when undo or redo reaches it
   * (Miguel's answer of 2026-10-19). The other steps keep working.
   */
  forget(blockIds: readonly string[]): void {
    if (blockIds.length === 0) return
    const changed = new Set(blockIds)
    for (const batch of [...this.past, ...this.future]) {
      if (batch.stale) continue
      const named = JSON.stringify(batch.commands).match(BLOCK_ID) ?? []
      if (named.some((id) => changed.has(id))) batch.stale = true
    }
  }

  /** Drop all history. Caller-controlled; not invoked automatically today. */
  clear(): void {
    this.past = []
    this.future = []
    this.active = null
  }

  /**
   * Replay, with the text it puts back into editors held: a row's text
   * changes in the frame its lists land (`land`), so an undone split or
   * merge never shows a row's old text beside a row that hasn't come back
   * or gone yet (docs/plans/u3a-one-commit-edits.md).
   */
  private async replayHoldingText(commands: Command[], dir: 'undo' | 'redo'): Promise<Array<() => void>> {
    const writes: Array<() => void> = []
    holdDomWrites(writes)
    try {
      await this.replay(commands, dir)
    } finally {
      releaseDomWrites()
    }
    return writes
  }

  /**
   * Land what the replay's writes changed (EA6: their change sets, the lists
   * on screen they name read in one call per level), and once the lists are
   * notified, write the held text into its editors and put the caret back,
   * before the frame paints. Then mark what the step changed.
   */
  private land(batch: Batch, writes: Array<() => void>, dir: 'undo' | 'redo'): Promise<void> {
    return new Promise((resolve) => {
      this.bumpFn(undefined, () => {
        try {
          // The writes fire `input`; the typing coalescer must not take them
          // for typing, as during the replay itself.
          this.coalescerSuspend?.()
          try {
            for (const write of writes) write()
          } finally {
            this.coalescerResume?.()
          }
          this.focusBatch(batch, dir)
          // The rows a step brings back mount in the commit after this.
          const touched = touchedBy(batch.commands)
          requestAnimationFrame(() => { markTouched(touched) })
        } finally {
          resolve()
        }
      }, { travel: stepTravels(batch.commands) })
    })
  }

  private async replay(commands: Command[], dir: 'undo' | 'redo'): Promise<void> {
    const svc = this.rawService
    if (!svc) return
    this.replayCaret = null
    // Suppress the typing coalescer while we mutate the DOM. Replay dispatches
    // a synthetic `input` event from `setBlockDomContent` to reset each
    // block's autosave timer; that event would otherwise feed back into
    // `updateTextEdit` and create a phantom typing run that oscillates with
    // each subsequent undo.
    this.coalescerSuspend?.()
    try {
      await this.replayUnits(svc, commands, dir, false)
    } finally {
      this.coalescerResume?.()
    }
  }

  /**
   * A step's commands replayed a unit at a time (`replayUnitEnd`). A large
   * write cancelled stops the replay, and the units already applied are put
   * back, replayed the other way, before the cancel goes on: the step undoes
   * all of itself or none (backlog #1243, docs/plans/undo-cancel-whole-step.md).
   * While putting back, `puttingBack`, a cancelled unit runs again.
   */
  private async replayUnits(svc: LocalDataService, commands: Command[], dir: 'undo' | 'redo', puttingBack: boolean): Promise<void> {
    const ordered = dir === 'undo' ? [...commands].reverse() : commands
    const applied: Command[] = []
    try {
      for (let i = 0; i < ordered.length; ) {
        const end = replayUnitEnd(ordered, i)
        const unit = ordered.slice(i, end + 1)
        if (await this.replayUnit(svc, unit, dir, puttingBack)) applied.push(...unit)
        i = end + 1
      }
    } catch (err) {
      if (!isLongWriteCancelled(err)) throw err
      // In the step's own order, as the other way replays it.
      await this.replayUnits(svc, dir === 'undo' ? applied.reverse() : applied, dir === 'undo' ? 'redo' : 'undo', true)
      throw err
    }
  }

  /**
   * One unit replayed: whether it applied. A stale target is skipped. A
   * cancel stops the replay, or, while putting back, runs the unit again.
   */
  private async replayUnit(svc: LocalDataService, unit: Command[], dir: 'undo' | 'redo', puttingBack: boolean): Promise<boolean> {
    for (;;) {
      try {
        await this.applyUnit(svc, unit, dir)
        return true
      } catch (err) {
        if (puttingBack && isLongWriteCancelled(err)) continue
        skippedOnReplay(unit.length > 1 ? 'a run of commands' : 'a command', unit.length > 1 ? unit.length : unit[0], err) // why: a cancel stops the replay, a stale target is skipped
        return false
      }
    }
  }

  private async applyUnit(svc: LocalDataService, unit: Command[], dir: 'undo' | 'redo'): Promise<void> {
    const cmd = present(unit[0])
    // A run of rows trashed together (a selection's Delete) goes back,
    // or again, in one call: 1,200 calls took ten seconds.
    if (unit.length > 1 && cmd.kind === 'trashBlock') {
      const ids = unit.map((c) => (c as Extract<Command, { kind: 'trashBlock' }>).blockId)
      if (dir === 'undo') await svc.restoreBlocks(ids)
      else await svc.trashBlocks(ids)
      return
    }
    // A tag taken off a run of rows (a tag's delete) goes back, or off
    // again, in one call: 5,112 calls took 39.6 s at 100,000 nodes
    // (EA15b part 3, docs/plans/ea15-the-budgets.md).
    if (unit.length > 1 && cmd.kind === 'removeTag') {
      const run = unit as Array<Extract<Command, { kind: 'removeTag' }>>
      if (dir === 'undo') {
        await svc.putTagBackOnBlocks(cmd.tag, run.map((c) => ({ blockId: c.blockId, ...(c.boxes === undefined ? {} : { boxes: c.boxes }) })))
      } else {
        // The box each took, for the next undo to give back as it was.
        const boxes = await svc.removeTagFromBlocks(cmd.tag, run.map((c) => c.blockId))
        run.forEach((c, k) => {
          const taken = boxes?.[k]
          if (taken !== undefined) c.boxes = taken
        })
      }
      return
    }
    await applyCommand(svc, cmd, dir, (id, content) => { this.rebaseTextEditFn(id, content) })
    const text = replayedText(cmd, dir)
    if (text) {
      this.rebaseTextEditFn(text.blockId, text.to)
      this.replayCaret = { blockId: text.blockId, offset: changeEnd(text.from, text.to) }
    }
  }

  private coalescerSuspend: (() => void) | null = null
  private coalescerResume: (() => void) | null = null

  setCoalescerControls(suspend: () => void, resume: () => void) {
    this.coalescerSuspend = suspend
    this.coalescerResume = resume
  }

  // An undo puts the caret where it stood when the step began, so undoing
  // a Tab or an Enter leaves it at the offset you pressed the key at
  // (docs/plans/u3b-rows-undo-views.md, item 3). A step with no such place
  // (typing, recorded after the fact) and a redo put it where the text
  // changed, as in any Mac text field: after what was put back. Other steps
  // leave it at the end of the row.
  private focusBatch(batch: Batch, dir: 'undo' | 'redo') {
    const id = batch.primaryBlockId
    if (!id) return
    const caret = (dir === 'undo' ? batch.caretBefore : undefined)
      ?? (this.replayCaret?.blockId === id ? this.replayCaret.offset : null)
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-block-id="${cssEscape(id)}"]`)
      if (!el) return
      el.focus()
      if (caret !== null) {
        setCursorAt(el, caret)
        return
      }
      // Place caret at end without forcing a re-render.
      const range = document.createRange()
      const sel = window.getSelection()
      range.selectNodeContents(el)
      range.collapse(false)
      sel?.removeAllRanges()
      sel?.addRange(range)
    })
  }
}

/** How a step made at the key is replayed at the key (`../outline-edit.ts`'s `replayAtKey`). */
type ReplayAtKey = (ops: OutlineOp[], rows: ReadonlyMap<string, BlockWithPlacement>, primaryBlockId: string | null, refused: () => void, extras?: ReplayExtras) => boolean

/**
 * What a redo replayed at the key learned of its texts' labels, from the
 * answer (backlog #1837): each text's, kept in the command it came from for
 * the next undo, as a redo the main process's way learns them. A redo's ops
 * come in the order of the step's commands, one text for each text written.
 */
function learnLabels(commands: readonly Command[], ops: readonly OutlineOp[], answer: OutlineEditAnswer): void {
  const texts = commands.filter((c) => c.kind === 'updateBlock')
  let next = 0
  ops.forEach((op, i) => {
    if (op.kind !== 'text') return
    const cmd = texts[next++]
    if (cmd !== undefined) cmd.labels = textOpLabels(answer.receipts[i])
  })
}

/**
 * A step made at the key as the ops its undo or redo makes, in order, at
 * `at`; null when one command is none the window can rebuild exactly: a
 * wrapper (its node's row is the main process's), a relabel, a repeat, a
 * row brought back with rows moved into it (a merge's: its kept row counts
 * them already), a move whose row the step doesn't name.
 */
function replayOps(batch: Batch, dir: 'undo' | 'redo', at: number): OutlineOp[] | null {
  const rows = batch.rows ?? new Map<string, BlockWithPlacement>()
  const rowOf = (blockId: string) => [...rows.values()].find((r) => r.block.id === blockId)
  if (batch.commands.some((c) => c.kind === 'trashBlock') && batch.commands.some((c) => c.kind === 'movePlacement')) return null
  const ops: OutlineOp[] = []
  for (const c of dir === 'undo' ? [...batch.commands].reverse() : batch.commands) {
    const undo = dir === 'undo'
    switch (c.kind) {
      case 'movePlacement': {
        if (c.blockId === undefined) return null
        const [from, to] = undo
          ? [{ parentId: c.newParentId, position: c.newPos }, { parentId: c.oldParentId, position: c.oldPos }]
          : [{ parentId: c.oldParentId, position: c.oldPos }, { parentId: c.newParentId, position: c.newPos }]
        // Its fill from the row above: taken away by the undo, written again
        // by the redo with the same ids (docs/plans/field-from-parent.md).
        const fill = c.fill === undefined ? {} : undo ? { unfill: c.fill } : { fill: c.fill }
        ops.push({ kind: 'move', placementId: c.placementId, blockId: c.blockId, from, to, ...fill })
        break
      }
      case 'createBlock': {
        if (c.placementId === undefined || c.parentId === undefined || c.position === undefined) return null
        if (undo) ops.push({ kind: 'trash', blockId: c.blockId, placementId: c.placementId, parentId: c.parentId, made: true })
        else if (rows.has(c.placementId)) ops.push({ kind: 'restore', blockId: c.blockId, placementId: c.placementId, parentId: c.parentId, position: c.position })
        else return null
        break
      }
      case 'trashBlock': {
        const row = rowOf(c.blockId)
        if (row === undefined) return null
        const slot = { blockId: c.blockId, placementId: row.placement.id, parentId: row.placement.parentId }
        ops.push(undo ? { kind: 'restore', ...slot, position: row.placement.position } : { kind: 'trash', ...slot })
        break
      }
      case 'updateBlock': {
        // Labels the text moved go back the main process's way (`apply-command.ts`); an undo of one that moved none keeps them (#1837).
        if ((c.labels?.length ?? 0) > 0) return null
        const [from, to] = undo ? [c.after, c.before] : [c.before, c.after]
        const origin = c.origin === undefined ? {} : { origin: undo ? { before: c.origin.after, after: c.origin.before } : c.origin }
        // A kind that changed with the text (a formula made or unmade, FX2) changes back with it, in the same op.
        const rowKind = c.beforeKind === c.afterKind ? {} : { rowKind: undo ? { before: c.afterKind, after: c.beforeKind } : { before: c.beforeKind, after: c.afterKind } }
        const keep = undo && c.labels !== undefined ? { keepLabels: true as const } : {}
        ops.push({ kind: 'text', blockId: c.blockId, content: to, before: from, at, ...origin, ...rowKind, ...keep })
        break
      }
      case 'setBlockNote': {
        const [from, to] = undo ? [c.after, c.before] : [c.before, c.after]
        ops.push({ kind: 'note', blockId: c.blockId, note: to, before: from, at })
        break
      }
      case 'pasteRows': {
        // A Duplicate copied at the key: each row it made, as the step kept
        // it, taken away (its rows first) or brought back (its rows after).
        const r = c.receipt
        if (r.placed.length > 0 || r.restored.length > 0 || r.replaced !== null || r.tagBlocks.length > 0) return null
        const made = r.created.map((m) => rows.get(m.placementId))
        if (made.some((row) => row === undefined)) return null
        for (const row of undo ? [...made].reverse() : made) {
          const slot = { blockId: present(row).block.id, placementId: present(row).placement.id, parentId: present(row).placement.parentId }
          ops.push(undo ? { kind: 'trash', ...slot, made: true } : { kind: 'restore', ...slot, position: present(row).placement.position })
        }
        break
      }
      case 'setTaskState': {
        if (c.repeat !== undefined && c.repeat !== null) return null
        const [from, to] = undo ? [c.after, c.before] : [c.before, c.after]
        ops.push({ kind: 'task', blockId: c.blockId, before: from, after: to, at, ...(undo && c.fields !== undefined ? { fields: c.fields } : {}) })
        break
      }
      default:
        return null
    }
  }
  return ops
}

/**
 * Whether a step did nothing but make `blockId` and take it away again, with
 * the wrapper a clone needed to hold it, now collapsed.
 */
function madeOnly(batch: Batch, blockId: string): boolean {
  const collapsed = new Set(
    batch.commands.flatMap((c) => (c.kind === 'convertToClone' ? [c.containerBlockId] : [])),
  )
  return batch.commands.every(
    (c) =>
      ('blockId' in c && c.blockId === blockId) ||
      (c.kind === 'reifyPlacementToWrapper' && collapsed.has(c.wrapperBlockId)) ||
      (c.kind === 'convertToClone' && collapsed.has(c.containerBlockId)),
  )
}

/**
 * The last index of the unit a replay applies from `i`: a run of rows trashed
 * together, a run of rows a tag was taken off, each one call, or the command alone.
 */
function replayUnitEnd(ordered: readonly Command[], i: number): number {
  const cmd = present(ordered[i])
  const joins = (next: Command | undefined): boolean =>
    cmd.kind === 'trashBlock' ? next?.kind === 'trashBlock' : cmd.kind === 'removeTag' && next?.kind === 'removeTag' && next.tag === cmd.tag
  let end = i
  while (joins(ordered[end + 1])) end++
  return end
}

/** The text a replayed command wrote to a block, and what it replaced. */
function replayedText(cmd: Command, dir: 'undo' | 'redo'): { blockId: string; from: string; to: string } | null {
  if (cmd.kind === 'updateBlock') {
    return dir === 'undo'
      ? { blockId: cmd.blockId, from: cmd.after, to: cmd.before }
      : { blockId: cmd.blockId, from: cmd.before, to: cmd.after }
  }
  if (cmd.kind === 'renameTag') {
    const [from, to] = dir === 'undo' ? [cmd.after, cmd.before] : [cmd.before, cmd.after]
    return { blockId: cmd.blockId, from: displayTagName(from), to: displayTagName(to) }
  }
  if (cmd.kind === 'linkUnlinkedMention') {
    return dir === 'undo'
      ? { blockId: cmd.blockId, from: cmd.afterContent, to: cmd.beforeContent }
      : { blockId: cmd.blockId, from: cmd.beforeContent, to: cmd.afterContent }
  }
  return null
}

/** Where the changed stretch ends in `to`'s visible text: after what came back. */
function changeEnd(from: string, to: string): number {
  const a = contentToVisibleText(from)
  const b = contentToVisibleText(to)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  const room = Math.min(a.length, b.length) - prefix
  while (suffix < room && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
  return b.length - suffix
}

/** The caret's offset in `blockId`'s editor, when the caret is there. */
function caretIn(blockId: string | null): number | null {
  if (blockId === null || typeof document === 'undefined') return null
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el.dataset.blockId !== blockId) return null
  return getCursorOffset(el)
}



function primaryBlockIdForCommand(cmd: Command): string | null {
  switch (cmd.kind) {
    case 'renameAsset':
      return cmd.blocks[0] ?? null
    case 'updateBlock':
    case 'createBlock':
    case 'trashBlock':
    case 'restoreFromTrash':
    case 'addTag':
    case 'removeTag':
    case 'setBlockKind':
    case 'setCodeHeader':
    case 'setBlockNote':
    case 'setOtherNames':
    case 'restoreNames':
    case 'setTaskState':
    case 'setSearchQuery':
    case 'setBlockView':
    case 'linkUnlinkedMention':
      return cmd.blockId
    case 'createPlacement':
    case 'removePlacement':
      return cmd.blockId
    case 'movePlacement':
      return null
    case 'addPropertyValue':
    case 'removePropertyValue':
    case 'reorderPropertyValues':
    case 'rebindPropertyValueRef':
    case 'addTagProperty':
    case 'removeTagProperty':
    case 'setTagPropertyRequired':
    case 'reorderTagProperties':
      return null
    case 'updatePropertyDefinition':
      // The definition IS a block, so focus can land on it.
      return cmd.id
    case 'setTagFieldSetting':
      return cmd.propertyId
    case 'setNodeIcon':
    case 'setNodeCover':
      return cmd.id
    case 'setRowBuilding':
      return cmd.blockId
    case 'setTagColor':
    case 'setDateValue':
    case 'setClippingsTag':
    case 'setOwnTagRole':
      return null
    case 'bindTypedFieldRow':
      return cmd.bound.placeholderId
    case 'promoteAdhocKey':
      return cmd.receipt.definitionId
    case 'renameTag':
      return cmd.blockId
    case 'setTagExtends':
    case 'setTagChildTag':
    case 'setTagTextBy':
    case 'setTagTask':
    case 'restoreTaskBoxes':
    case 'fillFieldDefault':
      return null
    case 'clearTemplateMarks':
      return cmd.marks[0]?.blockId ?? null
    case 'connectionStep':
      return null
    case 'dissolveLibraryNode':
      return cmd.receipt.blockId
    case 'restoreVersion':
      return cmd.pageId
    case 'hideBlockField':
      return cmd.receipt.blockId
    case 'setFieldOnBlocks':
      return cmd.receipt.rows[0]?.blockId ?? null
    case 'pasteRows':
      return cmd.receipt.created[0]?.blockId ?? cmd.receipt.placed[0]?.blockId ?? cmd.receipt.restored[0]?.blockId ?? null
    case 'convertToClone':
      return cmd.containerBlockId
    case 'reifyPlacementToWrapper':
      return cmd.wrapperBlockId
  }
}


export const historyStore = new HistoryStore()
