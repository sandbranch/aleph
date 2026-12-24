// A link typed over a value, then the cell left (backlog #1928): the typing
// since the cell was entered and the rebind are one step, so one Cmd+Z puts the
// value back as the cell was entered, and the next takes back what came before.
// Before, the rebind was a step of its own after the typing's, and the second
// Cmd+Z took back typing that changed nothing you could see. The main process
// is a stand-in that keeps the calls it was given.

import { beforeEach, describe, expect, it } from 'vitest'
import { historyStore } from '../services/history/history-store.js'
import { setRawForRecord } from '../services/history/record.js'
import { recordingService, type Recorder } from '../../test-support/recording-service.js'
import { rebindTypedLink } from './typed-link-rebind.js'

const NODE = 'value-node'
const VALUE = 'value'
const LINK = { id: 'rosa', label: 'Rosa Lind' }
const LINKED = '[[id:rosa][Rosa Lind]]'

let recorder: Recorder

/** The stand-in, its rebind answering what the main process answers: the node it put in the Trash, the text its undo puts back. */
function stand(rebound: { trashed: string | null; replaced: string | null } | 'refused') {
  recorder = recordingService((method, args) => {
    if (method !== 'rebindPropertyValueRef') return undefined
    if (rebound === 'refused') throw new Error('NotFound: rosa')
    // An undo binds back exactly, and puts nothing in the Trash here.
    return (args[4] as { exact?: boolean } | undefined)?.exact === true ? { trashed: null } : rebound
  })
  setRawForRecord(recorder.service)
  historyStore.setRawService(recorder.service)
}

/** A run of typing in the value's cell, committed as the coalescer commits one. */
const typed = (before: string, after: string) => {
  historyStore.record('typing', [{ kind: 'updateBlock', blockId: NODE, before, after, beforeKind: null, afterKind: null }], NODE)
}

/** The writes the last undo or redo sent: a text by its block and text, a rebind whole. A redo's read of the labels is none. */
const writes = () =>
  recorder.calls
    .filter((c) => c.method === 'updateBlock' || c.method === 'rebindPropertyValueRef')
    .map((c) => (c.method === 'updateBlock' ? [c.method, c.args[0], c.args[1]] : [c.method, ...c.args]))

beforeEach(() => {
  historyStore.clear()
})

describe('a link typed over a value, the cell left', () => {
  it('is one step with the typing since the cell was entered, and the next undo takes back the typing before it', async () => {
    stand({ trashed: NODE, replaced: 'Ines Varga' })
    // Typed in an earlier visit to the cell: a step of its own.
    typed('Ines', 'Ines Varga')
    // This visit: the name deleted, then the link typed, two runs.
    typed('Ines Varga', '')
    typed('', LINKED)
    await rebindTypedLink(VALUE, NODE, LINK, { blockId: NODE, content: 'Ines Varga' })
    expect(writes()).toEqual([['rebindPropertyValueRef', VALUE, 'rosa', 'Rosa Lind', false, { entered: 'Ines Varga' }]])

    recorder.calls.length = 0
    await historyStore.undo()
    // The value bound back to its node as it stands, then the typing taken back, newest first.
    expect(writes()).toEqual([
      ['rebindPropertyValueRef', VALUE, NODE, '', true, { back: 'Ines Varga', exact: true }],
      ['updateBlock', NODE, ''],
      ['updateBlock', NODE, 'Ines Varga'],
    ])

    recorder.calls.length = 0
    await historyStore.undo()
    expect(writes()).toEqual([['updateBlock', NODE, 'Ines']])
  })

  it('binds the value back to its node holding the link when the cell hands over no text, before the typing goes back', async () => {
    stand({ trashed: NODE, replaced: null })
    typed('', LINKED)
    // The cell was entered on another node: it hands over no text.
    await rebindTypedLink(VALUE, NODE, LINK, { blockId: 'another-node', content: 'Ines Varga' })
    recorder.calls.length = 0
    await historyStore.undo()
    expect(writes()).toEqual([
      ['rebindPropertyValueRef', VALUE, NODE, '', true, { back: null, exact: true }],
      ['updateBlock', NODE, ''],
    ])
    // The redo types the link again, then binds the value to its node.
    recorder.calls.length = 0
    await historyStore.redo()
    expect(writes()).toEqual([
      ['updateBlock', NODE, LINKED],
      ['rebindPropertyValueRef', VALUE, 'rosa', 'Rosa Lind', false, { entered: null }],
    ])
    expect(historyStore.hasRedo()).toBe(false)
  })

  it('leaves the typing its own step when the rebind is refused', async () => {
    stand('refused')
    typed('Ines Varga', LINKED)
    await expect(rebindTypedLink(VALUE, NODE, LINK, { blockId: NODE, content: 'Ines Varga' })).rejects.toThrow('NotFound')
    recorder.calls.length = 0
    await historyStore.undo()
    expect(writes()).toEqual([['updateBlock', NODE, 'Ines Varga']])
  })
})
