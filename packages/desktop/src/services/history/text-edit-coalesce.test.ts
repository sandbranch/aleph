import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { historyStore } from './history-store.js'
import {
  attachRelabel,
  attachToTextEdit,
  beginTextEdit,
  breakTextEdit,
  noteTextEditInput,
  flushTextEdit,
  rebaseTextEdit,
  settleTextEdit,
  TYPING_PAUSE_MS,
  untrackTextEdits,
  updateTextEdit,
} from './text-edit-coalesce.js'
import { recordingService, type Recorder } from '../../../test-support/recording-service.js'

describe('text-edit coalescing', () => {
  let recorder: Recorder
  /** The text each write to a block put there, in order: [block, text]. */
  const writes = () => recorder.calls.filter((c) => c.method === 'updateBlock').map((c) => [c.args[0], c.args[1]])

  beforeEach(() => {
    historyStore.clear()
    recorder = recordingService()
    historyStore.setRawService(recorder.service)
  })

  afterEach(() => {
    flushTextEdit()
  })

  it('coalesces an entire focus session into one updateBlock command', async () => {
    beginTextEdit('block-1', 'hello')
    updateTextEdit('block-1', 'hello w')
    updateTextEdit('block-1', 'hello world')
    flushTextEdit()

    // One step: the undo writes the text the focus began with, the redo the text it ended with.
    await historyStore.undo()
    expect(writes()).toEqual([['block-1', 'hello']])
    await historyStore.redo()
    expect(writes()).toEqual([['block-1', 'hello'], ['block-1', 'hello world']])
    await historyStore.undo()
    expect(writes()).toHaveLength(3)
  })

  // The caret back in a row after an undo opens a run with nothing typed: the labels settled then are the typing's before it (backlog #1854).
  it('gives a rename’s labels to the step that wrote the name when the open run typed nothing', async () => {
    const receipt = { blockId: 'block-1', content: 'Rate card', texts: [], values: [], trails: [], names: null }
    beginTextEdit('block-1', 'Price')
    updateTextEdit('block-1', 'Rate card')
    flushTextEdit()
    beginTextEdit('block-1', 'Rate card')
    attachRelabel('block-1', 'Rate card', receipt)
    flushTextEdit()
    await historyStore.undo()
    expect(recorder.calls.filter((c) => c.method === 'restoreLabels').map((c) => c.args[0])).toEqual([receipt])
  })

  it('drops a no-op run where before === after on flush', async () => {
    beginTextEdit('block-1', 'hello')
    updateTextEdit('block-1', 'hello')
    flushTextEdit()

    await historyStore.undo()
    expect(recorder.calls).toEqual([])
  })

  it("keeps an untracked block's typing out of history", async () => {
    // A fixed property's draft: only the pick that ends the edit is a step.
    untrackTextEdits('draft-1')
    beginTextEdit('draft-1', '')
    updateTextEdit('draft-1', 'Nope')
    flushTextEdit()

    await historyStore.undo()
    expect(recorder.calls).toEqual([])
  })

  it('commits the prior block when focus moves to a new block', async () => {
    beginTextEdit('block-1', 'a')
    updateTextEdit('block-1', 'ab')
    // Switching focus mid-typing should commit the first run before opening
    // the second; otherwise Cmd+Z would lose block-1's edits.
    beginTextEdit('block-2', 'x')
    updateTextEdit('block-2', 'xy')
    flushTextEdit()

    // Two steps: one for block-1, one for block-2, undone newest first.
    await historyStore.undo()
    await historyStore.undo()
    expect(writes()).toEqual([['block-2', 'x'], ['block-1', 'a']])
    await historyStore.redo()
    await historyStore.redo()
    expect(writes().slice(2)).toEqual([['block-1', 'ab'], ['block-2', 'xy']])
  })

  it('commits a run when input arrives for another block', async () => {
    // A merge sets the row above's text and fires input there while this
    // row's run is still open.
    beginTextEdit('block-1', 'a')
    updateTextEdit('block-1', 'ab')
    updateTextEdit('block-2', 'xy')
    flushTextEdit()

    // One step, for block-1 alone, which block-2's input left out.
    await historyStore.undo()
    await historyStore.undo()
    expect(writes()).toEqual([['block-1', 'a']])
    await historyStore.redo()
    expect(writes().at(-1)).toEqual(['block-1', 'ab'])
  })

  it('settles a run from the row as it stands, before a key acts on it', async () => {
    // The pill a mention inserts fires no input: the run still reads the query.
    beginTextEdit('block-1', 'Plans')
    updateTextEdit('block-1', 'Plans @To')
    settleTextEdit('block-1', 'Plans [[id:r][Tomas]]')

    await historyStore.undo()
    await historyStore.undo()
    expect(writes()).toEqual([['block-1', 'Plans']])
    await historyStore.redo()
    expect(writes().at(-1)).toEqual(['block-1', 'Plans [[id:r][Tomas]]'])
  })

  it('measures typing after an undo from the text the undo put back', async () => {
    beginTextEdit('block-1', 'Plans for May')
    updateTextEdit('block-1', 'Plans for ')
    flushTextEdit()
    // The undo writes the old text back, with the row still focused.
    rebaseTextEdit('block-1', 'Plans for May')
    updateTextEdit('block-1', 'Plans for May 2027')
    flushTextEdit()

    // The newest step goes back to the text the undo put back, not to the shortened one before it.
    await historyStore.undo()
    expect(writes()).toEqual([['block-1', 'Plans for May']])
    await historyStore.redo()
    expect(writes().at(-1)).toEqual(['block-1', 'Plans for May 2027'])
  })

  it("empties a run opened by a step's own text, and keeps a run holding typing", async () => {
    // A merge shows the joined text ahead of its write; the write rebases.
    updateTextEdit('block-1', 'milkeggs')
    rebaseTextEdit('block-1', 'milkeggs')
    flushTextEdit()
    await historyStore.undo()
    expect(recorder.calls).toEqual([])

    beginTextEdit('block-2', 'a')
    updateTextEdit('block-2', 'abc')
    rebaseTextEdit('block-2', 'ab')
    flushTextEdit()
    await historyStore.undo()
    expect(writes()).toEqual([['block-2', 'a']])
    await historyStore.redo()
    expect(writes().at(-1)).toEqual(['block-2', 'abc'])
  })

  it('undoes a node a mention made together with the typing', async () => {
    beginTextEdit('block-1', 'Plans')
    attachToTextEdit('block-1', { kind: 'createBlock', blockId: 'node-1' })
    updateTextEdit('block-1', 'Plans [[id:node-1][Lisbon]]')
    flushTextEdit()

    // One step: the undo writes the text back and takes the node away, the redo makes it again.
    await historyStore.undo()
    expect(recorder.calls.map((c) => [c.method, c.args[0]])).toEqual([['updateBlock', 'block-1'], ['takeAwayMade', 'node-1']])
    await historyStore.undo()
    expect(recorder.calls).toHaveLength(2)
    await historyStore.redo()
    expect(recorder.calls.filter((c) => c.method === 'restoreBlock').map((c) => c.args[0])).toEqual(['node-1'])
    expect(writes().at(-1)).toEqual(['block-1', 'Plans [[id:node-1][Lisbon]]'])
  })

  describe('a step ends where a Mac text field ends one', () => {
    /** The text each undo puts back, newest first. */
    async function undoneTo(): Promise<string[]> {
      const seen: string[] = []
      for (;;) {
        const before = recorder.calls.length
        await historyStore.undo()
        const put = recorder.calls.slice(before).filter(c => c.method === 'updateBlock').map(c => String(c.args[1]))
        if (put.length === 0) break
        seen.push(put.join('|'))
      }
      return seen
    }

    it('a caret moved by a click or an arrow ends the step', async () => {
      beginTextEdit('b', '')
      noteTextEditInput('b', 'insertText')
      updateTextEdit('b', 'hello')
      breakTextEdit('b')
      noteTextEditInput('b', 'insertText')
      updateTextEdit('b', 'hellXo')
      flushTextEdit()
      expect(await undoneTo()).toEqual(['hello', ''])
    })

    it('typing that turns to deleting ends the step, and back', async () => {
      beginTextEdit('b', '')
      noteTextEditInput('b', 'insertText')
      updateTextEdit('b', 'abc')
      noteTextEditInput('b', 'deleteContentBackward')
      updateTextEdit('b', 'a')
      noteTextEditInput('b', 'deleteContentBackward')
      updateTextEdit('b', '')
      noteTextEditInput('b', 'insertText')
      updateTextEdit('b', 'x')
      flushTextEdit()
      expect(await undoneTo()).toEqual(['', 'abc', ''])
    })

    it('a break with nothing typed records nothing, and Enter is no switch', async () => {
      beginTextEdit('b', 'same')
      breakTextEdit('b')
      noteTextEditInput('b', 'insertText')
      updateTextEdit('b', 'same!')
      noteTextEditInput('b', 'insertParagraph')
      noteTextEditInput('b', 'insertText')
      updateTextEdit('b', 'same!!')
      flushTextEdit()
      expect(await undoneTo()).toEqual(['same'])
    })

    describe('a pause', () => {
      let now = 0
      beforeEach(() => {
        now = 1_000_000
        vi.spyOn(Date, 'now').mockImplementation(() => now)
      })
      afterEach(() => {
        vi.restoreAllMocks()
      })

      function type(text: string, inputType = 'insertText', midComposition = false) {
        noteTextEditInput('b', inputType, midComposition)
        updateTextEdit('b', text)
      }

      it('ends the step at the next keystroke, and a shorter one does not', async () => {
        beginTextEdit('b', '')
        type('Plans')
        now += TYPING_PAUSE_MS - 1
        type('Plans for')
        now += TYPING_PAUSE_MS
        type('Plans for May')
        flushTextEdit()
        expect(await undoneTo()).toEqual(['Plans for', ''])
      })

      it('counts from the last keystroke, deleting as typing', async () => {
        beginTextEdit('b', 'abc')
        now += 10 * TYPING_PAUSE_MS
        type('ab', 'deleteContentBackward')
        now += 500
        type('a', 'deleteContentBackward')
        now += TYPING_PAUSE_MS
        type('', 'deleteContentBackward')
        flushTextEdit()
        expect(await undoneTo()).toEqual(['a', 'abc'])
      })

      it('inside a composition ends no step; before one it does', async () => {
        beginTextEdit('b', '')
        type('Isto ')
        now += TYPING_PAUSE_MS
        type('Isto ´', 'insertCompositionText')
        now += TYPING_PAUSE_MS
        type('Isto é', 'insertCompositionText', true)
        type('Isto é bom')
        flushTextEdit()
        expect(await undoneTo()).toEqual(['Isto ', ''])
      })
    })
  })
})
