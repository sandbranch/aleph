import { LIBRARY_BLOCK_ID, present, PROPERTIES_BLOCK_ID, type BlockWithPlacement, type DeletedTag, type DissolvedLibraryNode, type OutlineOp, type PasteReceipt, type ReplacedTag, type TrashValueFrom } from '@aleph/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { historyStore } from './history-store.js'
import { recordDeleteTag, recordDissolveLibraryNode, recordRemovePropertyValue, recordReplaceTag, setRawForRecord } from './record.js'
import { recordingService, type Recorder } from '../../../test-support/recording-service.js'
import type { LocalDataService } from '../local-data-service.js'
import type { Command } from './types.js'

/** The answers a replay needs from the service, by call. */
const answers = (method: string, args: unknown[], calls: Recorder['calls']): unknown => {
  // Some methods need a non-undefined return shape.
  if (method === 'addPropertyValue') return { id: 'pv-new' }
  // An outline edit answers each op: a text whose labels changed nothing, null.
  if (method === 'applyOutlineEdit') return { receipts: (args[0] as { ops: OutlineOp[] }).ops.map(() => null) }
  // A delete again makes each value's plain node afresh.
  if (method === 'dissolveLibraryNode') return { ...EMPTY_RECEIPT, values: [{ valueId: 'v1', plainId: 'fresh', label: 'Alpha' }] }
  // A Restore again from the Trash takes the row and field afresh.
  if (method === 'restoreFromTrash') return { joinedInto: null, relinked: null, from: { ...FROM, holderId: 'row-again' } }
  // A paste put back places its clones again under fresh placements.
  if (method === 'redoPasteRows') return { ...PASTE_RECEIPT, placed: [{ ...present(PASTE_RECEIPT.placed[0]), placementId: 'fresh' }] }
  // A placement made again comes back under a new id, as the main
  // process mints one.
  if (method === 'createPlacement') return { id: `pl-${calls.length}` }
  if (method === 'convertToClone') return { placement: { id: `pl-${calls.length}` } }
  // A tag off a run of rows answers the box each lost, in order.
  if (method === 'removeTagFromBlocks') return (args[1] as string[]).map((blockId) => [{ blockId, before: 'todo' }])
  return undefined
}

const EMPTY_RECEIPT: DissolvedLibraryNode = { blockId: 'n1', standIns: [], mentions: [], values: [] }

const FROM: TrashValueFrom = { holderId: 'row', fieldId: 'field', key: null }

const PASTE_RECEIPT: PasteReceipt = {
  created: [{ blockId: 'copy', placementId: 'p-copy' }],
  placed: [{ placementId: 'p-clone', blockId: 'n2', parentId: 'home', position: 'a1', isReference: true }],
  restored: [],
  replaced: null,
  tagBlocks: [],
}

function updateCommand(blockId: string, before: string, after: string): Command {
  return { kind: 'updateBlock', blockId, before, after, beforeKind: null, afterKind: null }
}

describe('historyStore', () => {
  let recorder: Recorder

  beforeEach(() => {
    historyStore.clear()
    recorder = recordingService(answers)
    historyStore.setRawService(recorder.service)
  })

  // FX2: a formula made or unmade the main process's way, its kind and its text one write each way.
  it('replays a kind that changed with its text as one outline edit carrying the kind, backwards and again', async () => {
    historyStore.recordStep('make-formula', [{ kind: 'updateBlock', blockId: 'f', before: '', after: '=', beforeKind: null, afterKind: 'formula' }], 'f')
    const edits = () => recorder.calls.filter((c) => c.method === 'applyOutlineEdit').map((c) => (c.args[0] as { ops: OutlineOp[] }).ops)
    await historyStore.undo()
    await historyStore.redo()
    expect(edits()).toEqual([
      [{ kind: 'text', blockId: 'f', content: '', before: '=', at: expect.any(Number) as number, rowKind: { before: 'formula', after: null } }],
      [{ kind: 'text', blockId: 'f', content: '=', before: '', at: expect.any(Number) as number, rowKind: { before: null, after: 'formula' } }],
    ])
    // Never as a plain text write, which would take the kind for the text's type.
    expect(recorder.calls.filter((c) => c.method === 'updateBlock')).toEqual([])
  })

  // Backlog #1730: a change of kind moves the labels that follow the name, as a
  // rename does. Its undo writes with the labels kept and puts back what the
  // step holds; its redo relabels and learns them again.
  describe('the labels a change of kind moved', () => {
    const receipt = { blockId: 'f', content: 'Rate =1+2', texts: [], values: [{ id: 'v', before: 'Rate', after: '' }], trails: [], names: null }
    const calls = (...methods: string[]) => recorder.calls.filter((c) => methods.includes(c.method))

    it('with the text: put back from the step, and learned again from its redo’s answer', async () => {
      // The edit's answer carries what the redo's labels changed (backlog #1837).
      const learned = { ...receipt, values: [{ id: 'v', before: 'Rent', after: '' }] }
      recorder = recordingService((method, args, c) => (method === 'applyOutlineEdit' ? { receipts: [learned] } : answers(method, args, c)))
      historyStore.setRawService(recorder.service)
      const step = present(historyStore.recordStep('make-formula', [{ kind: 'updateBlock', blockId: 'f', before: 'Rate =1+2', after: 'Rate =1+2', beforeKind: null, afterKind: 'formula', labels: [receipt] }], 'f'))
      await historyStore.undo()
      const op = { kind: 'text', blockId: 'f', content: 'Rate =1+2', before: 'Rate =1+2', at: expect.any(Number) as number }
      expect(calls('applyOutlineEdit', 'restoreLabels', 'takeRelabelReceipt')).toEqual([
        { method: 'applyOutlineEdit', args: [{ ops: [{ ...op, rowKind: { before: 'formula', after: null }, keepLabels: true }] }] },
        { method: 'restoreLabels', args: [receipt] },
      ])
      recorder.calls.length = 0
      await historyStore.redo()
      expect(calls('applyOutlineEdit', 'restoreLabels', 'takeRelabelReceipt')).toEqual([
        { method: 'applyOutlineEdit', args: [{ ops: [{ ...op, rowKind: { before: null, after: 'formula' } }] }] },
      ])
      expect(step.commands[0]).toMatchObject({ labels: [learned] })
    })

    it('alone: put back from the step, and learned again by its redo', async () => {
      historyStore.run({ kind: 'setBlockKind', blockId: 'f', before: null, after: 'formula', labels: [receipt] })
      await historyStore.undo()
      expect(calls('setBlockKind', 'restoreLabels', 'takeRelabelReceipt')).toEqual([
        { method: 'setBlockKind', args: ['f', null, { keepLabels: true }] },
        { method: 'restoreLabels', args: [receipt] },
      ])
      recorder.calls.length = 0
      await historyStore.redo()
      expect(calls('setBlockKind', 'restoreLabels', 'takeRelabelReceipt')).toEqual([
        { method: 'setBlockKind', args: ['f', 'formula'] },
        { method: 'takeRelabelReceipt', args: ['f'] },
      ])
    })
  })

  describe('a placement made again keeps its id', () => {
    const removed = (r: Recorder) => r.calls.filter(c => c.method === 'removePlacement').map(c => c.args[0])

    it('removePlacement: undo, redo, undo each act on the live placement', async () => {
      historyStore.run({ kind: 'removePlacement', placementId: 'pl-orig', blockId: 'b1', parentId: 'p1', position: 'a0' })
      await historyStore.undo()
      const recreated = recorder.calls.filter(c => c.method === 'createPlacement')
      expect(recreated).toHaveLength(1)
      await historyStore.redo()
      // The redo removes the placement the undo made, under the id it had.
      expect(recreated[0]?.args[4]).toBe('pl-orig')
      expect(removed(recorder)).toEqual(['pl-orig'])
      await historyStore.undo()
      expect(recorder.calls.filter(c => c.method === 'createPlacement')).toHaveLength(2)
    })

    it("removePlacement: undo puts back a clone as a clone", async () => {
      historyStore.run({
        kind: 'removePlacement',
        placementId: 'pl-orig',
        blockId: 'b1',
        parentId: 'p1',
        position: 'a0',
        isReference: true,
      })
      await historyStore.undo()
      const [made] = recorder.calls.filter(c => c.method === 'createPlacement')
      expect(made?.args).toEqual(['b1', 'p1', 'a0', true, 'pl-orig'])
    })

    it('createPlacement: the undo after a redo removes the redone placement', async () => {
      historyStore.run({ kind: 'createPlacement', placementId: 'pl-orig', blockId: 'b1', parentId: 'p1', position: 'a0' })
      await historyStore.undo()
      await historyStore.redo()
      await historyStore.undo()
      expect(removed(recorder)).toEqual(['pl-orig', 'pl-orig'])
    })

    it('a pill deleted, then undone, is the pill the conversion\'s undo peels off', async () => {
      // A row typed into a link became the pill (convertToClone), and the pill was deleted.
      historyStore.run({
        kind: 'convertToClone',
        containerPlacementId: 'pl-c',
        containerBlockId: 'w1',
        referencedBlockId: 'b1',
        newPlacementId: 'pl-pill',
        newPlacementWasCreated: true,
      })
      historyStore.run({ kind: 'removePlacement', placementId: 'pl-pill', blockId: 'b1', parentId: 'p1', position: 'a0' })
      await historyStore.undo()
      // The first undo brings the pill back under the id it had.
      expect(recorder.calls.find(c => c.method === 'createPlacement')?.args[4]).toBe('pl-pill')
      await historyStore.undo()
      // The second peels that pill off, and so leaves none.
      expect(removed(recorder)).toEqual(['pl-pill'])
    })

    it('convertToClone: the undo after a redo peels off the redone placement', async () => {
      historyStore.run({
        kind: 'convertToClone',
        containerPlacementId: 'pl-c',
        containerBlockId: 'w1',
        referencedBlockId: 'b1',
        newPlacementId: 'pl-orig',
        newPlacementWasCreated: true,
      })
      await historyStore.undo()
      await historyStore.redo()
      await historyStore.undo()
      expect(removed(recorder)).toEqual(['pl-orig', 'pl-3'])
    })
  })

  // Redo of a value added in a step that then reorders it (Enter at the start
  // of a field's value): the reorder names the value's id, so the value must
  // come back under it (backlog 01a21ab3-3c2b).
  describe('a value added and reordered in one step', () => {
    const FIELD = { id: 'row', blockId: 'owner', propertyId: 'prop' }

    /** A field's values in order, as the main process keeps them: a reorder naming an id the field lacks leaves it out. */
    function fieldService(base: LocalDataService, ids: string[]) {
      let minted = 0
      const service = new Proxy({} as LocalDataService, {
        get(_, prop) {
          const method = String(prop)
          if (method === 'addPropertyValue') {
            return (_field: unknown, _value: string, _ref: string | null, id?: string) => {
              const made = id ?? `minted-${++minted}`
              ids.push(made)
              return Promise.resolve({ id: made })
            }
          }
          if (method === 'removePropertyValue') {
            return (valueId: string) => {
              ids.splice(ids.indexOf(valueId), 1)
              return Promise.resolve({ trashed: null })
            }
          }
          if (method === 'reorderPropertyValues') {
            return (_property: string, order: string[]) => {
              const leftIn = order.filter((id) => ids.includes(id))
              ids.splice(0, ids.length, ...leftIn, ...ids.filter((id) => !order.includes(id)))
              return Promise.resolve()
            }
          }
          return (base as unknown as Record<string, unknown>)[method]
        },
      })
      return service
    }

    it('undo takes the value away, and redo puts it back under its first id, in its place', async () => {
      const ids = ['existing']
      historyStore.setRawService(fieldService(recorder.service, ids))
      await historyStore.batch('enter-split', async () => {
        ids.push('added')
        historyStore.run({ kind: 'addPropertyValue', valueId: 'added', field: FIELD, value: '', refBlockId: null })
        ids.splice(0, ids.length, 'added', 'existing')
        historyStore.run({ kind: 'reorderPropertyValues', propertyId: 'prop', before: ['existing', 'added'], after: ['added', 'existing'] })
      })
      expect(ids).toEqual(['added', 'existing'])

      await historyStore.undo()
      expect(ids).toEqual(['existing'])

      await historyStore.redo()
      expect(ids).toEqual(['added', 'existing'])

      // The cycle holds: the next undo takes away the value the redo made.
      await historyStore.undo()
      expect(ids).toEqual(['existing'])
      await historyStore.redo()
      expect(ids).toEqual(['added', 'existing'])
    })
  })

  // Backlog #2000: a value removed is one undo step whatever the window had
  // read of it, the value written back as the main process answered it held.
  describe('a value removed', () => {
    const FIELD = { id: 'row', blockId: 'owner', propertyId: 'prop' }

    it('is one step: the undo writes the value back with its node out of the Trash, and the redo removes it again', async () => {
      recorder = recordingService((method, args, c) => {
        if (method === 'removePropertyValue') return { removed: { field: FIELD, value: 'Wren', refBlockId: 'node' }, trashed: 'node' }
        if (method === 'restoreRemovedValue') return { id: 'pv-back' }
        return answers(method, args, c)
      })
      historyStore.setRawService(recorder.service)
      setRawForRecord(recorder.service)
      await recordRemovePropertyValue('pv')
      await historyStore.undo()
      expect(recorder.calls.slice(-1)).toEqual([{ method: 'restoreRemovedValue', args: [FIELD, 'Wren', 'node', 'node'] }])
      await historyStore.redo()
      expect(recorder.calls.slice(-1)).toEqual([{ method: 'removePropertyValue', args: ['pv-back', true] }])
    })
  })

  // LR1 (docs/plans/live-reload.md): an undo never reverts an edit made
  // outside Aleph. A step naming a block a reload changed is dropped when
  // reached; the others keep working.
  describe('nothing to undo or redo', () => {
    it("rings the bell on the caret's row, and replays nothing", async () => {
      const row = document.createElement('div')
      row.className = 'outline-item-row'
      const editor = document.createElement('div')
      editor.setAttribute('contenteditable', 'true')
      editor.tabIndex = 0
      row.appendChild(editor)
      document.body.appendChild(row)
      try {
        editor.focus()
        await historyStore.undo()
        expect(row.hasAttribute('data-bell')).toBe(true)
        row.removeAttribute('data-bell')
        await historyStore.redo()
        expect(row.hasAttribute('data-bell')).toBe(true)
        expect(recorder.calls).toEqual([])
      } finally {
        row.remove()
      }
    })
  })

  describe('a reload from the file', () => {
    const A = 'aa000000-0000-4000-a000-000000000001'
    const B = 'aa000000-0000-4000-a000-000000000002'
    const updates = (r: Recorder) => r.calls.filter(c => c.method === 'updateBlock').map(c => c.args[0])

    it('drops a step naming a block changed outside, and undoes the one before it', async () => {
      historyStore.run(updateCommand(A, 'a0', 'a1'))
      historyStore.run(updateCommand(B, 'b0', 'b1'))
      historyStore.forget([B])
      await historyStore.undo()
      expect(updates(recorder)).toEqual([])
      await historyStore.undo()
      expect(updates(recorder)).toEqual([A])
    })

    it('drops a redo naming a block changed outside', async () => {
      historyStore.run(updateCommand(A, 'a0', 'a1'))
      await historyStore.undo()
      historyStore.forget([A])
      await historyStore.redo()
      expect(updates(recorder)).toEqual([A])
    })
  })

  describe('run + undo + redo', () => {
    it('round-trips a single updateBlock command', async () => {
      historyStore.run(updateCommand('b1', 'before', 'after'))
      await historyStore.undo()
      expect(recorder.calls).toContainEqual({
        method: 'updateBlock',
        args: ['b1', 'before', null],
      })
      await historyStore.redo()
      // The write, then what its labels changed, kept for the next undo.
      expect(recorder.calls.slice(-2)).toEqual([
        { method: 'updateBlock', args: ['b1', 'after', null] },
        { method: 'takeRelabelReceipt', args: ['b1'] },
      ])
    })

    // docs/plans/mcp-and-api.md, F6: a paste that filled an empty row set its
    // origin, which its undo puts back with the text, the labels the edit's
    // end attached or not.
    it('puts back the origin a paste set with its text, and the redo sets it again', async () => {
      const origin = { before: null, after: 'pasted' }
      historyStore.run({ kind: 'updateBlock', blockId: 'b1', before: '', after: 'From a web page', beforeKind: null, afterKind: null, origin, labels: [] })
      await historyStore.undo()
      expect(recorder.calls).toContainEqual({ method: 'updateBlock', args: ['b1', '', null, { keepLabels: true, origin: { before: 'pasted', after: null } }] })
      await historyStore.redo()
      expect(recorder.calls).toContainEqual({ method: 'updateBlock', args: ['b1', 'From a web page', null, { origin }] })
      historyStore.run({ kind: 'updateBlock', blockId: 'b2', before: '', after: 'Another', beforeKind: null, afterKind: null, origin })
      await historyStore.undo()
      expect(recorder.calls).toContainEqual({ method: 'updateBlock', args: ['b2', '', null, { origin: { before: 'pasted', after: null } }] })
    })

    // docs/plans/clones-pills-links.md: a step that learned what its rename's
    // labels changed puts back exactly that, and relabels nothing itself.
    it("puts back a rename's labels from the step, and relabels nothing on its own", async () => {
      const receipt = { blockId: 'b1', content: 'after', texts: [{ id: 'm', before: 'x [[id:b1][before]]', after: 'x [[id:b1][after]]' }], values: [], trails: [], names: null }
      historyStore.run({ kind: 'updateBlock', blockId: 'b1', before: 'before', after: 'after', beforeKind: null, afterKind: null, labels: [receipt] })
      await historyStore.undo()
      expect(recorder.calls).toContainEqual({ method: 'updateBlock', args: ['b1', 'before', null, { keepLabels: true }] })
      expect(recorder.calls).toContainEqual({ method: 'restoreLabels', args: [receipt] })
    })

    it('clears the redo stack when a new command is run', async () => {
      historyStore.run(updateCommand('b1', '', 'a'))
      await historyStore.undo()
      // After undo, future has the batch — redo would re-apply.
      historyStore.run(updateCommand('b1', '', 'b'))
      const before = recorder.calls.length
      await historyStore.redo()
      // Nothing was added because redo stack was cleared by the new run.
      expect(recorder.calls.length).toBe(before)
    })

    it('inverts a trashBlock with restoreBlock on undo', async () => {
      historyStore.run({ kind: 'trashBlock', blockId: 'b1' })
      await historyStore.undo()
      expect(recorder.calls).toContainEqual({ method: 'restoreBlock', args: ['b1'] })
      await historyStore.redo()
      expect(recorder.calls.at(-1)).toEqual({ method: 'trashBlock', args: ['b1'] })
    })

    it('inverts a movePlacement back to its old slot', async () => {
      historyStore.run({
        kind: 'movePlacement',
        placementId: 'p1',
        oldParentId: 'parent-a',
        oldPos: 'a0',
        newParentId: 'parent-b',
        newPos: 'b0',
      })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'movePlacement',
        args: ['p1', 'parent-a', 'a0', false, false],
      })
    })

    // A gesture's move under a new parent filled a field from the row above
    // (docs/plans/field-from-parent.md): undo takes that fill away as it
    // moves the row back, and redo fills again with the same token.
    it('takes a move’s fill away on undo, and fills again with the same token on redo', async () => {
      historyStore.run({
        kind: 'movePlacement',
        placementId: 'p1',
        oldParentId: 'parent-a',
        oldPos: 'a0',
        newParentId: 'parent-b',
        newPos: 'b0',
        fill: 'tok-1',
      })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'movePlacement',
        args: ['p1', 'parent-a', 'a0', false, false, { unfill: 'tok-1' }],
      })
      await historyStore.redo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'movePlacement',
        args: ['p1', 'parent-b', 'b0', false, false, { fill: 'tok-1' }],
      })
    })

    it('replays a move made at the key with its fill: taken away on undo, made again with the same token on redo', async () => {
      const sent: OutlineOp[][] = []
      historyStore.setReplayAtKey((ops) => {
        sent.push(ops)
        return true
      })
      try {
        const step = present(historyStore.recordStep(
          'tab',
          [{ kind: 'movePlacement', placementId: 'p1', oldParentId: 'parent-a', oldPos: 'a0', newParentId: 'parent-b', newPos: 'b0', blockId: 'r1', fill: 'tok-1' }],
          null,
        ))
        step.rows = new Map()
        await historyStore.undo()
        expect(sent.at(-1)).toEqual([
          { kind: 'move', placementId: 'p1', blockId: 'r1', from: { parentId: 'parent-b', position: 'b0' }, to: { parentId: 'parent-a', position: 'a0' }, unfill: 'tok-1' },
        ])
        await historyStore.redo()
        expect(sent.at(-1)).toEqual([
          { kind: 'move', placementId: 'p1', blockId: 'r1', from: { parentId: 'parent-a', position: 'a0' }, to: { parentId: 'parent-b', position: 'b0' }, fill: 'tok-1' },
        ])
      } finally {
        historyStore.setReplayAtKey(() => false)
      }
    })

    it('replays a Duplicate copied at the key: its rows taken away first on undo, brought back after their row on redo', async () => {
      const sent: OutlineOp[][] = []
      historyStore.setReplayAtKey((ops) => {
        sent.push(ops)
        return true
      })
      const made = (id: string, parentId: string, position: string): BlockWithPlacement => ({
        block: { id, content: id, type: null, kind: null, createdAt: 0, updatedAt: 0 },
        placement: { id: `p-${id}`, blockId: id, parentId, position, createdAt: 0, isReference: false },
        placementCount: 1,
        referenceCount: 1,
      })
      try {
        const step = present(historyStore.recordStep(
          'duplicate-rows',
          [{ kind: 'pasteRows', receipt: { created: [{ blockId: 'c', placementId: 'p-c' }, { blockId: 'k', placementId: 'p-k' }], placed: [], restored: [], replaced: null, tagBlocks: [] } }],
          null,
        ))
        step.rows = new Map([['p-c', made('c', 'home', 'a1')], ['p-k', made('k', 'c', 'a0')]])
        await historyStore.undo()
        expect(sent.at(-1)).toEqual([
          { kind: 'trash', blockId: 'k', placementId: 'p-k', parentId: 'c', made: true },
          { kind: 'trash', blockId: 'c', placementId: 'p-c', parentId: 'home', made: true },
        ])
        await historyStore.redo()
        expect(sent.at(-1)).toEqual([
          { kind: 'restore', blockId: 'c', placementId: 'p-c', parentId: 'home', position: 'a1' },
          { kind: 'restore', blockId: 'k', placementId: 'p-k', parentId: 'c', position: 'a0' },
        ])
      } finally {
        historyStore.setReplayAtKey(() => false)
      }
    })

    it('marks the undo of a move into Properties as undoing a promotion', async () => {
      // The main process refuses every other move out of Properties.
      historyStore.run({
        kind: 'movePlacement',
        placementId: 'p1',
        oldParentId: 'parent-a',
        oldPos: 'a0',
        newParentId: PROPERTIES_BLOCK_ID,
        newPos: 'b0',
      })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'movePlacement',
        args: ['p1', 'parent-a', 'a0', true, false],
      })
    })

    it('marks the undo of a move out of the Library as restoring it', async () => {
      // The one move into the Library the main process allows (O7).
      historyStore.run({
        kind: 'movePlacement',
        placementId: 'p1',
        oldParentId: LIBRARY_BLOCK_ID,
        oldPos: 'a0',
        newParentId: 'home',
        newPos: 'b0',
      })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'movePlacement',
        args: ['p1', LIBRARY_BLOCK_ID, 'a0', false, true],
      })
      await historyStore.redo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'movePlacement',
        args: ['p1', 'home', 'b0', false, false],
      })
    })

    it('undoes a paste of rows by its receipt, and keeps the one redo returns (docs/plans/rows-on-the-clipboard.md)', async () => {
      historyStore.run({ kind: 'pasteRows', receipt: PASTE_RECEIPT })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({ method: 'undoPasteRows', args: [PASTE_RECEIPT] })
      await historyStore.redo()
      expect(recorder.calls.at(-1)).toEqual({ method: 'redoPasteRows', args: [PASTE_RECEIPT] })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'undoPasteRows',
        args: [{ ...PASTE_RECEIPT, placed: [{ ...present(PASTE_RECEIPT.placed[0]), placementId: 'fresh' }] }],
      })
    })

    it('undoes a dissolved Library node by its receipt, and keeps the fresh one on redo', async () => {
      const cmd: Command = { kind: 'dissolveLibraryNode', receipt: EMPTY_RECEIPT }
      historyStore.run(cmd)
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({ method: 'undissolveLibraryNode', args: [EMPTY_RECEIPT] })
      await historyStore.redo()
      expect(recorder.calls.at(-1)).toEqual({ method: 'dissolveLibraryNode', args: ['n1'] })
      await historyStore.undo()
      expect(recorder.calls.at(-1)).toEqual({
        method: 'undissolveLibraryNode',
        args: [{ ...EMPTY_RECEIPT, values: [{ valueId: 'v1', plainId: 'fresh', label: 'Alpha' }] }],
      })
    })
  })

  // docs/plans/restore-puts-links-back.md
  it('undo of a Restore that carried a value’s row and field calls unrestoreFromTrash with them; redo takes the fresh ones', async () => {
    historyStore.run({ kind: 'restoreFromTrash', blockId: 'v1', from: FROM })
    await historyStore.undo()
    expect(recorder.calls.at(-1)).toEqual({ method: 'unrestoreFromTrash', args: [{ blockId: 'v1', relinked: null, from: FROM }] })
    await historyStore.redo()
    expect(recorder.calls.at(-1)).toEqual({ method: 'restoreFromTrash', args: ['v1'] })
    await historyStore.undo()
    expect(recorder.calls.at(-1)).toEqual({ method: 'unrestoreFromTrash', args: [{ blockId: 'v1', relinked: null, from: { ...FROM, holderId: 'row-again' } }] })
  })

  it('undo of a Restore with nothing kept trashes the block again, as before', async () => {
    historyStore.run({ kind: 'restoreFromTrash', blockId: 'v1' })
    await historyStore.undo()
    expect(recorder.calls.at(-1)).toEqual({ method: 'trashBlock', args: ['v1'] })
  })

  describe('batches', () => {
    it('groups commands into one undo step', async () => {
      await historyStore.batch('compound', async () => {
        historyStore.run(updateCommand('b1', '', 'one'))
        historyStore.run(updateCommand('b2', '', 'two'))
      })

      await historyStore.undo()
      // Both updates are reverted in one undo, in reverse order.
      const updateCalls = recorder.calls.filter((c) => c.method === 'updateBlock')
      expect(updateCalls.map((c) => c.args[0])).toEqual(['b2', 'b1'])
    })

    it('drops a partial batch if the body throws', async () => {
      await expect(
        historyStore.batch('boom', async () => {
          historyStore.run(updateCommand('b1', '', 'x'))
          throw new Error('mid-batch failure')
        }),
      ).rejects.toThrow('mid-batch failure')

      // Nothing on the past stack — Cmd+Z does nothing.
      await historyStore.undo()
      expect(recorder.calls).toHaveLength(0)
    })
  })

  describe('DOM mirroring on replay', () => {
    // setBlockDomContent (private) is called from applyCommand for
    // updateBlock so the live editor reflects undo/redo immediately,
    // without waiting for a React refetch. Earlier it assigned
    // `el.textContent = content` which dropped pill structure and
    // exposed raw `[[id:UUID][label]]` text. Fixed to use
    // setEditorContent so links rebuild as `.inline-link` atomic spans.

    function mountEditor(blockId: string, initialText = ''): HTMLDivElement {
      const el = document.createElement('div')
      el.setAttribute('data-block-id', blockId)
      el.setAttribute('contenteditable', 'true')
      el.textContent = initialText
      document.body.appendChild(el)
      return el
    }

    function cleanupEditors() {
      document.querySelectorAll('[data-block-id]').forEach((el) => { el.remove() })
    }

    it('rebuilds an inline-link pill on undo, not raw [[id:]] text', async () => {
      const editor = mountEditor('b1', 'after-edit content')
      try {
        // Replay-apply (`undo`) restores `before` to both the service
        // AND the DOM. `before` carries the canonical link syntax.
        historyStore.run(
          updateCommand('b1', 'see [[id:lg][old friend]] today', 'after-edit content'),
        )
        await historyStore.undo()

        const pill = editor.querySelector<HTMLElement>('span.inline-link')
        expect(pill).not.toBeNull()
        expect(present(pill).dataset.linkId).toBe('lg')
        expect(present(pill).textContent).toBe('old friend')
        // jsdom doesn't reflect the IDL property to the attribute, so
        // check via the property (which is what makes the span atomic
        // in real browsers).
        expect(present(pill).contentEditable).toBe('false')

        // Crucially the canonical syntax must NOT appear as visible text.
        // textContent collapses pill labels into the visible string, so
        // this assertion fires precisely on the regression we fixed.
        expect(editor.textContent).not.toContain('[[id:')
      } finally {
        cleanupEditors()
      }
    })

    it('rebuilds multiple pills + interleaved text on redo', async () => {
      const editor = mountEditor('b1', '')
      try {
        const after = 'a [[id:x][X]] mid [[id:y][Y]] z'
        historyStore.run(updateCommand('b1', '', after))
        await historyStore.undo()
        await historyStore.redo()

        const pills = editor.querySelectorAll('span.inline-link')
        expect(pills).toHaveLength(2)
        expect((pills[0] as HTMLElement).dataset.linkId).toBe('x')
        expect((pills[1] as HTMLElement).dataset.linkId).toBe('y')
        expect(editor.textContent.replace(/\u200b/g, '')).toBe('a X mid Y z')
        expect(editor.textContent).not.toContain('[[id:')
      } finally {
        cleanupEditors()
      }
    })

    // The delete itself rewrites them in the main process too: a row open in
    // its editor (the side pane's, while the Library deletes the node) shows
    // the text the delete wrote, and the typing after it is measured from it.
    it('shows a dissolve in the editors of the rows it rewrote', async () => {
      const receipt: DissolvedLibraryNode = {
        ...EMPTY_RECEIPT,
        mentions: [{ blockId: 'm1', before: 'see [[id:n1][Alpha]] here', after: 'see Alpha here' }],
      }
      setRawForRecord(new Proxy({} as LocalDataService, {
        get: (_, prop) => () => Promise.resolve(String(prop) === 'dissolveLibraryNode' ? receipt : undefined),
      }))
      const rebased = vi.spyOn(historyStore, 'rebaseText')
      const mention = mountEditor('m1', 'see [[id:n1][Alpha]] here')
      try {
        await recordDissolveLibraryNode('n1')
        expect(mention.textContent).toBe('see Alpha here')
        expect(rebased).toHaveBeenCalledWith('m1', 'see Alpha here')
      } finally {
        rebased.mockRestore()
        cleanupEditors()
      }
    })

    // Replace with another tag rewrites the texts that link the old tag in
    // the main process: a row open in its editor (the side pane's, while the
    // Tags page replaces the tag) shows the new link, and the typing after it
    // is measured from it.
    it('shows a tag replace in the editors of the rows whose links it rewrote', async () => {
      const receipt: ReplacedTag = {
        old: 'album', next: 'disco', added: [], copiesTrashed: [], marksCleared: [], queries: [],
        lineage: [], values: [], clippingsTag: null, ownRole: null, childTags: [],
        links: [{ blockId: 'm1', before: 'see [[id:t1][album]] here', after: 'see [[id:t2][disco]] here', kind: null }],
        deleted: { carriers: [], bindings: [], tagBlockId: 't1', tasks: { before: null, after: null, boxes: [], fields: [] } },
      }
      setRawForRecord(new Proxy({} as LocalDataService, {
        get: (_, prop) => () => Promise.resolve(String(prop) === 'replaceTag' ? receipt : undefined),
      }))
      const rebased = vi.spyOn(historyStore, 'rebaseText')
      const mention = mountEditor('m1', 'see [[id:t1][album]] here')
      try {
        await recordReplaceTag('album', 'disco')
        expect(mention.querySelector('.inline-link')?.textContent).toContain('disco')
        expect(mention.textContent).not.toContain('album')
        expect(rebased).toHaveBeenCalledWith('m1', 'see [[id:t2][disco]] here')
      } finally {
        rebased.mockRestore()
        cleanupEditors()
      }
    })

    // 01a1fc2e-e39b: an undo or redo of a Library node's delete rewrites the
    // rows that mention it in the main process; a row open in its editor
    // shows the text the step wrote.
    it("shows a dissolve's undo and redo in the editors of the rows it rewrote", async () => {
      const linked = 'see [[id:n1][Alpha]] here'
      const receipt: DissolvedLibraryNode = {
        ...EMPTY_RECEIPT,
        mentions: [{ blockId: 'm1', before: linked, after: 'see Alpha here' }],
      }
      historyStore.setRawService(new Proxy({} as LocalDataService, {
        get: (_, prop) => () => Promise.resolve(String(prop) === 'dissolveLibraryNode' ? receipt : undefined),
      }))
      const mention = mountEditor('m1', 'see Alpha here')
      try {
        historyStore.run({ kind: 'dissolveLibraryNode', receipt })
        await historyStore.undo()
        expect(mention.querySelector<HTMLElement>('span.inline-link')?.dataset.linkId).toBe('n1')
        expect(mention.textContent.replace(/\u200b/g, '')).toBe('see Alpha here')

        await historyStore.redo()
        expect(mention.querySelector('span.inline-link')).toBeNull()
        expect(mention.textContent).toBe('see Alpha here')
      } finally {
        cleanupEditors()
      }
    })

    it('is a no-op when no editor with the matching data-block-id is mounted', async () => {
      // The history-store should never throw when the row owning a
      // block is offscreen / unmounted. We just need replay to land
      // the service call without touching the DOM.
      historyStore.run(updateCommand('b1', 'see [[id:x][X]]', 'replaced'))
      await expect(historyStore.undo()).resolves.toBeUndefined()
      expect(recorder.calls).toContainEqual({
        method: 'updateBlock',
        args: ['b1', 'see [[id:x][X]]', null],
      })
    })
  })

  describe('replay resilience', () => {
    it('continues past a stale command and still moves the batch between stacks', async () => {
      const calls: Array<{ method: string; ok: boolean }> = []
      const flaky: ProxyHandler<LocalDataService> = {
        get: (_, prop) => {
          const method = String(prop)
          if (method === 'recordActivityEvent') return () => Promise.resolve()
          return () => {
            // Make `removePlacement` fail (e.g. the placement was already gone).
            if (method === 'removePlacement') {
              calls.push({ method, ok: false })
              return Promise.reject(new Error('not found'))
            }
            calls.push({ method, ok: true })
            return Promise.resolve(undefined)
          }
        },
      }
      historyStore.setRawService(new Proxy({} as LocalDataService, flaky))

      await historyStore.batch('mixed', async () => {
        historyStore.run({
          kind: 'createPlacement',
          placementId: 'p1',
          blockId: 'b1',
          parentId: null,
          position: 'a0',
        })
        historyStore.run(updateCommand('b1', '', 'x'))
      })

      // Suppress the expected console.warn for the stale command so tests stay quiet.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await historyStore.undo()
      // Even though removePlacement (the inverse of createPlacement) failed,
      // the updateBlock inverse still ran and the batch landed in `future`.
      expect(calls.some((c) => c.method === 'updateBlock')).toBe(true)
      // Redo must still find the batch on the future stack.
      await historyStore.redo()
      expect(calls.filter((c) => c.method === 'updateBlock')).toHaveLength(2)
      warn.mockRestore()
    })
  })

  // EA15b part 3: the replay sent a call a carrier, several for an undo,
  // 5,112 of them for a tag on as many rows.
  describe("a tag's delete, undone and redone", () => {
    const carriers = ['b1', 'b2', 'b3', 'b4', 'b5']
    const removed: DeletedTag = {
      carriers,
      bindings: ['prop-year'],
      tagBlockId: 't1',
      tasks: { before: null, after: null, boxes: [{ blockId: 'b1', before: 'done' }], fields: [] },
    }
    const called = (method: string) => recorder.calls.filter((c) => c.method === method)

    beforeEach(async () => {
      setRawForRecord(new Proxy({} as LocalDataService, {
        get: (_, prop) => () => Promise.resolve(String(prop) === 'deleteTag' ? removed : undefined),
      }))
      await recordDeleteTag('album')
    })

    it('the undo puts the tag back on its carriers in one call, after its block and before its bindings and boxes', async () => {
      await historyStore.undo()
      expect(called('addTag')).toEqual([])
      // In the undo's order: the last carrier first.
      expect(called('putTagBackOnBlocks').map((c) => c.args)).toEqual([['album', [...carriers].reverse().map((blockId) => ({ blockId }))]])
      const order = recorder.calls.map((c) => c.method).filter((m) => ['restoreBlock', 'putTagBackOnBlocks', 'addTagProperty', 'undoTagTask'].includes(m))
      expect(order).toEqual(['restoreBlock', 'putTagBackOnBlocks', 'addTagProperty', 'undoTagTask'])
    })

    it('the redo takes it off them in one call, and the next undo gives each its box back', async () => {
      await historyStore.undo()
      recorder.calls.length = 0
      await historyStore.redo()
      expect(called('removeTag')).toEqual([])
      expect(called('removeTagFromBlocks').map((c) => c.args)).toEqual([['album', carriers]])

      recorder.calls.length = 0
      await historyStore.undo()
      expect(called('addTag')).toEqual([])
      expect(called('putTagBackOnBlocks').map((c) => c.args)).toEqual([
        ['album', [...carriers].reverse().map((blockId) => ({ blockId, boxes: [{ blockId, before: 'todo' }] }))],
      ])
    })

    it('one row untagged alone still goes by its own call', async () => {
      historyStore.run({ kind: 'removeTag', blockId: 'b9', tag: 'album' })
      recorder.calls.length = 0
      await historyStore.undo()
      expect(called('putTagBackOnBlocks')).toEqual([])
      expect(called('addTag').map((c) => c.args)).toEqual([['b9', 'album']])
    })
  })

  describe('typing that meant a command', () => {
    const past = () => Reflect.get(historyStore, 'past') as Array<{ label: string; commands: Command[] }>

    it("gives way to it: a tag row's new name is one rename step", () => {
      historyStore.record('typing', [updateCommand('tag-row', 'pessoa', 'pessoal')], 'tag-row')
      historyStore.replaceTyping('tag-row', { kind: 'renameTag', blockId: 'tag-row', before: 'pessoa', after: 'pessoal' })
      expect(past()).toHaveLength(1)
      expect(present(past()[0]).commands.map((c) => c.kind)).toEqual(['renameTag'])
    })

    it('is a step of its own with no typing of that block on top', () => {
      historyStore.record('typing', [updateCommand('other', 'a', 'b')], 'other')
      historyStore.replaceTyping('tag-row', { kind: 'renameTag', blockId: 'tag-row', before: 'x', after: 'y' })
      expect(past().map((b) => b.commands.map((c) => c.kind))).toEqual([['updateBlock'], ['renameTag']])
    })
  })

  describe('a tag colour', () => {
    it('undo puts the colour it had, redo the one chosen', async () => {
      historyStore.run({ kind: 'setTagColor', tagId: 't1', before: 'purple', after: 'teal' })
      await historyStore.undo()
      await historyStore.redo()
      expect(recorder.calls.map(c => `${c.method}:${c.args.join(',')}`)).toEqual(['setTagColor:t1,purple', 'setTagColor:t1,teal'])
    })
  })

  describe('a field added to Fields is one step', () => {
    const bound = (row: string, def: string) =>
      ({
        defId: def,
        placeholderId: row,
        defWasCreated: false,
        replacements: [{ fieldsId: 'fields', position: 'a1', placeholderPlacementId: `pl-${row}`, createdPlacementId: `pl-${def}` }],
        placeholderTrashed: true,
      }) as never
    const methods = (r: Recorder) => r.calls.map(c => `${c.method}:${String((c.args[0] as { placeholderId?: string })?.placeholderId ?? c.args[0])}`)

    it('takes the row, what was typed into it, and the bind in one undo', async () => {
      historyStore.record('add', [{ kind: 'createBlock', blockId: 'row', placementId: 'pl-row', parentId: 'fields' }], 'row')
      historyStore.record('typing', [updateCommand('row', '', 'not')], 'row')
      await historyStore.batch('pick-field', async () => {
        historyStore.run({ kind: 'bindTypedFieldRow', bound: bound('row', 'notes') })
        historyStore.run({ kind: 'createBlock', blockId: 'blank', placementId: 'pl-blank', parentId: 'fields' })
      }, 'row')
      historyStore.absorbRow('row', 'pl-row')

      await historyStore.undo()
      expect(methods(recorder)).toEqual(['takeAwayMade:blank', 'unbindTypedFieldRow:row', 'updateBlock:row', 'takeAwayMade:row'])
      recorder.calls.length = 0
      await historyStore.undo()
      expect(recorder.calls).toEqual([])

      await historyStore.redo()
      expect(methods(recorder)).toEqual(['restoreBlock:row', 'updateBlock:row', 'takeRelabelReceipt:row', 'bindTypedFieldRow:row', 'restoreBlock:blank'])
    })

    it('takes the blank the last pick opened out of that pick', async () => {
      await historyStore.batch('pick-field', async () => {
        historyStore.run({ kind: 'bindTypedFieldRow', bound: bound('first', 'role') })
        historyStore.run({ kind: 'createBlock', blockId: 'second', placementId: 'pl-second', parentId: 'fields' })
      }, 'first')
      historyStore.record('typing', [updateCommand('second', '', 'age')], 'second')
      historyStore.run({ kind: 'bindTypedFieldRow', bound: bound('second', 'age') }, 'second')
      historyStore.absorbRow('second', 'pl-second')

      await historyStore.undo()
      expect(methods(recorder)).toEqual(['unbindTypedFieldRow:second', 'updateBlock:second', 'takeAwayMade:second'])
      recorder.calls.length = 0
      await historyStore.undo()
      expect(methods(recorder)).toEqual(['unbindTypedFieldRow:first'])
    })

    it('passes over steps that never touched the row, and stops at one that did', async () => {
      historyStore.record('add', [{ kind: 'createBlock', blockId: 'row', placementId: 'pl-row', parentId: 'fields' }], 'row')
      historyStore.run({ kind: 'setBlockNote', blockId: 'row', before: '', after: 'why' })
      historyStore.record('typing', [updateCommand('row', '', 'age')], 'row')
      historyStore.record('typing', [updateCommand('other', 'a', 'b')], 'other')
      historyStore.run({ kind: 'bindTypedFieldRow', bound: bound('row', 'age') }, 'row')
      historyStore.absorbRow('row', 'pl-row')

      await historyStore.undo()
      expect(methods(recorder)).toEqual(['unbindTypedFieldRow:row', 'updateBlock:row'])
      recorder.calls.length = 0
      await historyStore.undo()
      expect(methods(recorder)).toEqual(['updateBlock:other'])
    })
  })

  describe('a blank row the latest step made', () => {
    const past = () => Reflect.get(historyStore, 'past') as Array<{ label: string; commands: Command[] }>

    it('goes with that step when the step made nothing else', async () => {
      historyStore.run({ kind: 'createBlock', blockId: 'blank' })
      const cleaned = await historyStore.cleanUpCreation('blank', 'pl-blank', async () => {
        historyStore.run({ kind: 'trashBlock', blockId: 'blank' })
      })
      expect(cleaned).toBe(true)
      expect(past()).toHaveLength(0)
    })

    it('joins the step when it made more, so undo takes the rest', async () => {
      historyStore.record('pick-field', [
        { kind: 'addTagProperty', tag: 'pessoa', propertyId: 'notes' },
        { kind: 'createBlock', blockId: 'blank' },
      ])
      await historyStore.cleanUpCreation('blank', 'pl-blank', async () => {
        historyStore.run({ kind: 'trashBlock', blockId: 'blank' })
      })
      expect(past()).toHaveLength(1)
      expect(present(past()[0]).commands.map((c) => c.kind)).toEqual(['addTagProperty', 'createBlock', 'trashBlock'])
    })

    it('reaches back past steps that never touched it', async () => {
      // Enter made the blank; leaving the row it came from bound that row.
      historyStore.run({ kind: 'createBlock', blockId: 'blank' })
      historyStore.run({ kind: 'addTagProperty', tag: 'pessoa', propertyId: 'age' })
      await historyStore.cleanUpCreation('blank', 'pl-blank', async () => {
        historyStore.run({ kind: 'trashBlock', blockId: 'blank' })
      })
      expect(past().map((b) => b.commands.map((c) => c.kind))).toEqual([['addTagProperty']])
    })

    it('stops at a later step that touched it', async () => {
      historyStore.run({ kind: 'createBlock', blockId: 'blank' })
      historyStore.run({ kind: 'movePlacement', placementId: 'pl-blank', oldParentId: 'p', oldPos: 'a0', newParentId: 'p', newPos: 'a1' })
      const remove = vi.fn(async () => {})
      expect(await historyStore.cleanUpCreation('blank', 'pl-blank', remove)).toBe(false)
      expect(remove).not.toHaveBeenCalled()
    })

    it('is a step of its own once something was undone since', async () => {
      historyStore.run({ kind: 'createBlock', blockId: 'blank' })
      historyStore.run(updateCommand('blank', '', 'typed'))
      await historyStore.undo()
      const remove = vi.fn(async () => {})
      expect(await historyStore.cleanUpCreation('blank', 'pl-blank', remove)).toBe(false)
      expect(remove).not.toHaveBeenCalled()
      // The redo is still there.
      expect(Reflect.get(historyStore, 'future') as unknown[]).toHaveLength(1)
    })

    it('hasRedo tells a walk back from a fresh state', async () => {
      historyStore.run({ kind: 'createBlock', blockId: 'blank' })
      expect(historyStore.hasRedo()).toBe(false)
      await historyStore.undo()
      expect(historyStore.hasRedo()).toBe(true)
      await historyStore.redo()
      expect(historyStore.hasRedo()).toBe(false)
    })
  })
})
