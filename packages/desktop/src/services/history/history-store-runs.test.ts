// The history store's handling of runs of steps (test audit RB10): a rename's
// typing taken out of its step, the labels a rename moved kept with the step
// that wrote its text, a run of rows deleted together put back in one call, a
// note's typing as a step, a note shown again on a replay, and the values a tag
// or a field filled taken back before the tag (#1857). The main process
// is a stand-in that keeps the calls it was given.

import { beforeEach, describe, expect, it } from 'vitest'
import type { AddedTag, RelabelReceipt } from '@aleph/shared'
import type { LocalDataService } from '../local-data-service.js'
import { historyStore } from './history-store.js'
import { beginNoteEdit, flushTextEdit, updateNoteEdit } from './text-edit-coalesce.js'
import type { Command } from './types.js'

let calls: Array<{ method: string; args: unknown[] }>

function stand(): LocalDataService {
  return new Proxy({} as LocalDataService, {
    get(_, prop) {
      const method = String(prop)
      if (method === 'recordActivityEvent') return () => Promise.resolve()
      return (...args: unknown[]) => {
        calls.push({ method, args })
        return Promise.resolve(undefined)
      }
    },
  })
}

const called = (method: string) => calls.filter((c) => c.method === method)
const update = (blockId: string, before: string, after: string): Command => ({ kind: 'updateBlock', blockId, before, after, beforeKind: null, afterKind: null })
const receipt = { renamed: [] } as unknown as RelabelReceipt

beforeEach(() => {
  calls = []
  historyStore.clear()
  historyStore.setRawService(stand())
})

describe('a rename’s typing', () => {
  it('taken out of its step leaves the step with the rest, or no step at all', async () => {
    historyStore.record('typing', [update('tag-row', 'pessoa', 'pessoal'), update('other', 'a', 'b')], 'tag-row')
    historyStore.dropTyping('tag-row')
    await historyStore.undo()
    expect(called('updateBlock').map((c) => c.args[0])).toEqual(['other'])

    calls.length = 0
    historyStore.record('typing', [update('tag-row', 'pessoa', 'pessoal')], 'tag-row')
    historyStore.dropTyping('tag-row')
    await historyStore.undo()
    expect(calls.filter((c) => c.method !== 'recordActivityEvent')).toEqual([])
    // No empty step went to the redo stack.
    expect(historyStore.hasRedo()).toBe(false)
  })

  it('leaves a step of another block, or one that is no typing, as it is', async () => {
    historyStore.record('typing', [update('a', '1', '2')], 'a')
    historyStore.dropTyping('b')
    historyStore.record('move', [update('b', '1', '2')], 'b')
    historyStore.dropTyping('b')
    await historyStore.undo()
    await historyStore.undo()
    expect(called('updateBlock').map((c) => c.args[0])).toEqual(['b', 'a'])
  })
})

// A step that ends an edit the typing was part of (backlog #1928): a link typed
// over a value rebinds it when the cell is left, and one undo takes the rebind
// and the typing since the cell was entered.
describe('the typing a step ends', () => {
  const texts = () => called('updateBlock').map((c) => [c.args[0], c.args[1]])

  it('joins it from the run that began on the text given, the typing first, so the undo takes the step back before it', async () => {
    historyStore.record('typing', [update('other', '1', '2')], 'other')
    historyStore.record('typing', [update('cell', 'a', 'b')], 'cell')
    historyStore.record('typing', [update('cell', 'b', '')], 'cell')
    historyStore.record('typing', [update('cell', '', 'c')], 'cell')
    historyStore.record('rebind', [update('holder', 'x', 'y')], null)
    historyStore.joinTyping('cell', 'b')
    await historyStore.undo()
    expect(texts()).toEqual([
      ['holder', 'x'],
      ['cell', ''],
      ['cell', 'b'],
    ])
    calls.length = 0
    await historyStore.undo()
    await historyStore.undo()
    expect(texts()).toEqual([
      ['cell', 'a'],
      ['other', '1'],
    ])
  })

  it('with no text given joins all of the block’s typing on top, and stops at a step that is no typing', async () => {
    historyStore.record('move', [update('cell', '0', 'a')], 'cell')
    historyStore.record('typing', [update('cell', 'a', 'b')], 'cell')
    historyStore.record('typing', [update('cell', 'b', 'c')], 'cell')
    historyStore.record('rebind', [update('holder', 'x', 'y')], null)
    historyStore.joinTyping('cell', null)
    await historyStore.undo()
    expect(texts()).toEqual([
      ['holder', 'x'],
      ['cell', 'b'],
      ['cell', 'a'],
    ])
    calls.length = 0
    await historyStore.undo()
    expect(texts()).toEqual([['cell', '0']])
  })

  it('stops at another block’s typing, and leaves a step alone with nothing to join', async () => {
    historyStore.record('typing', [update('cell', 'a', 'b')], 'cell')
    historyStore.record('typing', [update('other', '1', '2')], 'other')
    historyStore.record('rebind', [update('holder', 'x', 'y')], null)
    historyStore.joinTyping('cell', null)
    await historyStore.undo()
    expect(texts()).toEqual([['holder', 'x']])
  })
})

describe('the labels a rename moved', () => {
  it('join the newest step that wrote the node’s text to the name they followed, and an undo relabels them', async () => {
    historyStore.record('typing', [update('n', 'Ana', 'Ana Lima')], 'n')
    historyStore.attachRelabel('n', 'Ana Lima', receipt)
    await historyStore.undo()
    expect(called('restoreLabels')).toHaveLength(1)
    expect(called('restoreLabels')[0]?.args[0]).toBe(receipt)
  })

  it('join nothing when the labels changed nothing', async () => {
    historyStore.record('typing', [update('n', 'Ana', 'Ana Lima')], 'n')
    historyStore.attachRelabel('n', 'Ana Lima', null)
    await historyStore.undo()
    expect(called('restoreLabels')).toHaveLength(0)
  })

  it('join no step whose text is another than the name they followed', async () => {
    historyStore.record('typing', [update('n', 'Ana', 'Ana Lima')], 'n')
    historyStore.record('typing', [update('n', 'Ana Lima', 'Ana Lima Sousa')], 'n')
    historyStore.attachRelabel('n', 'Ana Lima', receipt)
    await historyStore.undo()
    await historyStore.undo()
    expect(called('restoreLabels')).toHaveLength(0)
  })

  it('join a step still open, ahead of the ones before it', async () => {
    historyStore.record('typing', [update('n', 'Ana', 'Ana Lima')], 'n')
    await historyStore.batch(
      'rename',
      async () => {
        historyStore.run(update('n', 'Ana Lima', 'Ana L'), 'n')
        historyStore.attachRelabel('n', 'Ana L', receipt)
        await Promise.resolve()
      },
      'n',
    )
    await historyStore.undo()
    expect(called('restoreLabels')).toHaveLength(1)
  })
})

describe('rows deleted together', () => {
  const trash = (blockId: string): Command => ({ kind: 'trashBlock', blockId })

  it('go back, and go again, in one call each, in the order the undo needs', async () => {
    historyStore.record('delete', [trash('a'), trash('b'), trash('c')], 'a')
    await historyStore.undo()
    expect(called('restoreBlocks').map((c) => c.args[0])).toEqual([['c', 'b', 'a']])
    expect(called('restoreBlock')).toEqual([])
    await historyStore.redo()
    expect(called('trashBlocks').map((c) => c.args[0])).toEqual([['a', 'b', 'c']])
  })

  it('a lone row goes back by itself', async () => {
    historyStore.record('delete', [trash('a')], 'a')
    await historyStore.undo()
    expect(called('restoreBlock').map((c) => c.args[0])).toEqual(['a'])
    expect(called('restoreBlocks')).toEqual([])
  })

  it('a run is cut where another command stands between rows', async () => {
    historyStore.record('delete', [trash('a'), trash('b'), update('x', '1', '2'), trash('c'), trash('d')], 'a')
    await historyStore.undo()
    expect(called('restoreBlocks').map((c) => c.args[0])).toEqual([
      ['d', 'c'],
      ['b', 'a'],
    ])
  })
})

describe('a note', () => {
  it('typed in is one step for the run, and its undo and redo write the note as it was and as it is', async () => {
    beginNoteEdit('b', 'one')
    updateNoteEdit('b', 'one t')
    updateNoteEdit('b', 'one two')
    flushTextEdit()
    await historyStore.undo()
    expect(called('setBlockNote').map((c) => c.args)).toEqual([['b', 'one']])
    await historyStore.redo()
    expect(called('setBlockNote').map((c) => c.args)).toEqual([
      ['b', 'one'],
      ['b', 'one two'],
    ])
  })

  it('left as it was is no step', async () => {
    beginNoteEdit('b', 'same')
    updateNoteEdit('b', 'same')
    flushTextEdit()
    await historyStore.undo()
    expect(called('setBlockNote')).toEqual([])
  })

  it('is shown again in the editor that holds it, on an undo and a redo', async () => {
    const field = document.createElement('textarea')
    field.dataset['noteFor'] = 'b'
    field.value = 'one two'
    document.body.append(field)
    const heard: string[] = []
    field.addEventListener('input', () => heard.push(field.value))
    try {
      beginNoteEdit('b', 'one')
      updateNoteEdit('b', 'one two')
      flushTextEdit()
      await historyStore.undo()
      expect(field.value).toBe('one')
      await historyStore.redo()
      expect(field.value).toBe('one two')
      expect(heard).toEqual(['one', 'one two'])
    } finally {
      field.remove()
    }
  })
})

describe('a property set on a selection (backlog #112)', () => {
  it('is undone in one call from its receipt, and redone by setting it again', async () => {
    const request = { propertyId: 'due', blockIds: ['a', 'b', 'c'], value: '2026-12-20', refBlockId: null }
    const set = { propertyId: 'due', asked: 3, rows: [{ blockId: 'a', valueId: 'v1', row: null, values: [], made: null, trashed: [] }] }
    historyStore.record('set-field', [{ kind: 'setFieldOnBlocks', request, receipt: set }], 'a')
    await historyStore.undo()
    expect(called('undoSetFieldOnBlocks').map((c) => c.args[0])).toEqual([set])
    await historyStore.redo()
    expect(called('setFieldOnBlocks').map((c) => c.args[0])).toEqual([request])
  })
})

// Backlog #1857: each value goes with the node made for it, in one call a step.
describe('the values a tag or a field filled', () => {
  it('are taken back in one call a step, before the tag goes', async () => {
    const added: AddedTag = { tagBlockCreated: null, seeded: [], defaulted: ['v1', 'v2'] }
    historyStore.run({ kind: 'addTag', blockId: 'b', tag: 'job', receipt: added }, 'b')
    historyStore.run({ kind: 'fillFieldDefault', propertyId: 'f', written: ['v3'] }, 'f')
    await historyStore.undo()
    await historyStore.undo()
    expect(calls.map((c) => [c.method, c.args[0]])).toEqual([
      ['takeValuesBack', ['v3']],
      ['takeValuesBack', ['v1', 'v2']],
      ['removeTag', 'b'],
    ])
  })
})
