// The window's half of a row gesture at the key (test audit RB10): `editAtKey`
// lands the edit on the lists the window shows, records its undo step, sends the
// edit to the main process, and on a refusal drops the step and rings the row;
// `replayAtKey` lands an undo or a redo the same way. The main process is a
// stand-in that can answer or refuse, and the landing a spy bridge.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { LONG_WRITE_CANCELLED, type BlockWithPlacement, type OutlineEdit, type OutlineOp, type RelabelReceipt, type TextOp } from '@aleph/shared'
import { setBumpBridge, type LandingBridge } from './data-version-bridge.js'
import { recordingService } from '../../test-support/recording-service.js'
import { historyStore } from './history/history-store.js'
import { editAtKey, replayAtKey } from './outline-edit.js'

const mocks = vi.hoisted(() => ({ apply: vi.fn(), update: vi.fn(), bell: vi.fn() }))
vi.mock('./local-data-service.js', () => ({ rawLocalDataService: { applyOutlineEdit: mocks.apply, updateBlock: mocks.update } }))
vi.mock('../lib/row-bell.js', () => ({ ringRowBell: mocks.bell }))

const AT = Date.UTC(2026, 9, 1, 9)
const row = (id: string, content = id): BlockWithPlacement =>
  ({
    block: { id, content, createdAt: AT, updatedAt: AT },
    placement: { id: `p-${id}`, blockId: id, parentId: 'parent', position: 'a0', createdAt: AT, isReference: false },
  }) as unknown as BlockWithPlacement

const move: OutlineOp = { kind: 'move', placementId: 'p-a', blockId: 'a', from: { parentId: 'one', position: 'a0' }, to: { parentId: 'two', position: 'a1' } }
const text: OutlineOp = { kind: 'text', blockId: 'a', content: 'after', before: 'before', at: AT }
const task: OutlineOp = { kind: 'task', blockId: 'a', before: 'todo', after: 'done', at: AT }

let bridge: LandingBridge & { landEdit: ReturnType<typeof vi.fn>; settleEdit: ReturnType<typeof vi.fn>; editRows: ReturnType<typeof vi.fn> }
let record: MockInstance<typeof historyStore.recordStep>
let drop: MockInstance<typeof historyStore.dropStep>

/** What the stand-in main process was sent, as the edit's ops. */
const sent = (): OutlineOp[] => (mocks.apply.mock.calls[0]?.[0] as OutlineEdit).ops

beforeEach(() => {
  bridge = {
    bump: vi.fn<LandingBridge['bump']>(),
    hear: vi.fn<LandingBridge['hear']>(),
    notify: vi.fn<LandingBridge['notify']>(),
    landEdit: vi.fn(() => 7),
    settleEdit: vi.fn<LandingBridge['settleEdit']>(),
    editRows: vi.fn(() => undefined),
    shownList: () => undefined,
  }
  setBumpBridge(bridge)
  record = vi.spyOn(historyStore, 'recordStep')
  drop = vi.spyOn(historyStore, 'dropStep')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
    run()
    return 1
  })
  mocks.apply.mockReset()
  mocks.update.mockReset()
  mocks.bell.mockReset()
  mocks.apply.mockResolvedValue({ receipts: [] })
  historyStore.clear()
})

afterEach(() => {
  setBumpBridge(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('a gesture made at the key', () => {
  it('lands the edit, records its step, sends it, and settles it with the answer', async () => {
    expect(editAtKey({ label: 'Tab', edit: { ops: [text] }, primaryBlockId: 'a' })).toBe(true)
    expect(bridge.landEdit).toHaveBeenCalledOnce()
    expect(record).toHaveBeenCalledWith(
      'Tab',
      [expect.objectContaining({ kind: 'updateBlock', blockId: 'a', before: 'before', after: 'after' })],
      'a',
      undefined,
    )
    expect(sent()).toEqual([text])
    await flush()
    expect(bridge.settleEdit).toHaveBeenCalledWith(7, true)
    expect(drop).not.toHaveBeenCalled()
  })

  it('does nothing when no list on screen shows what it changes', async () => {
    bridge.landEdit.mockReturnValue(null)
    expect(editAtKey({ label: 'Tab', edit: { ops: [text] }, primaryBlockId: 'a' })).toBe(false)
    await flush()
    expect(record).not.toHaveBeenCalled()
    expect(mocks.apply).not.toHaveBeenCalled()
    expect(bridge.settleEdit).not.toHaveBeenCalled()
  })

  it('gives a move under a new parent a token that names its fill, the same one landed and sent', () => {
    editAtKey({ label: 'Tab', edit: { ops: [move] }, primaryBlockId: 'a' })
    const landed = (bridge.landEdit.mock.calls[0]?.[0] as OutlineOp[])[0]
    const fill = (landed as { fill?: string }).fill
    expect(typeof fill).toBe('string')
    expect((sent()[0] as { fill?: string }).fill).toBe(fill)
    expect(record.mock.calls[0]?.[1][0]).toMatchObject({ kind: 'movePlacement', fill, oldParentId: 'one', newParentId: 'two' })
  })

  it('keeps no token for a move within one parent', () => {
    const within: OutlineOp = { ...move, to: { parentId: 'one', position: 'a2' } }
    editAtKey({ label: 'Move', edit: { ops: [within] }, primaryBlockId: 'a' })
    expect((sent()[0] as { fill?: string }).fill).toBeUndefined()
  })

  it('puts what only the main process knew into the step: a tick’s mapped fields', async () => {
    const fields = [{ blockId: 'a', propertyId: 'status', values: [] }]
    mocks.apply.mockResolvedValue({ receipts: [{ parents: [], fields, repeat: null }] })
    editAtKey({ label: 'Tick', edit: { ops: [task] }, primaryBlockId: 'a' })
    const step = record.mock.results[0]?.value as { commands: Array<{ kind: string; fields?: unknown }> }
    await flush()
    expect(step.commands[0]).toMatchObject({ kind: 'setTaskState', fields })
  })

  it('keeps the rows its step takes away as the window showed them, with the text typed since', () => {
    const trash: OutlineOp = { kind: 'trash', blockId: 'a', placementId: 'p-a', parentId: 'parent' }
    bridge.editRows.mockReturnValue(new Map([['p-a', row('a', 'stale')]]))
    editAtKey({ label: 'Delete', edit: { ops: [trash] }, primaryBlockId: 'a', texts: new Map([['a', 'typed']]) })
    const step = record.mock.results[0]?.value as { rows: Map<string, BlockWithPlacement> }
    expect(step.rows.get('p-a')?.block.content).toBe('typed')
  })

  it('on a refusal reads the lists again, drops the step, and rings the row', async () => {
    mocks.apply.mockRejectedValue(new Error('a row is not where the window found it'))
    editAtKey({ label: 'Tab', edit: { ops: [text] }, primaryBlockId: 'a', bellBlockId: 'b' })
    const step: unknown = record.mock.results[0]?.value
    await flush()
    expect(bridge.settleEdit).toHaveBeenCalledWith(7, false)
    expect(drop).toHaveBeenCalledWith(step)
    expect(mocks.bell).toHaveBeenCalledOnce()
  })

  it('rings no row for a large write you cancelled, and still drops its step', async () => {
    mocks.apply.mockRejectedValue(new Error(`Error invoking: ${LONG_WRITE_CANCELLED}`))
    editAtKey({ label: 'Paste', edit: { ops: [text] }, primaryBlockId: 'a' })
    await flush()
    expect(drop).toHaveBeenCalledOnce()
    expect(mocks.bell).not.toHaveBeenCalled()
  })

  it('rings no row for a gesture of a selection, which has no row the caret is in', async () => {
    mocks.apply.mockRejectedValue(new Error('refused'))
    editAtKey({ label: 'Tab', edit: { ops: [text] }, primaryBlockId: null })
    await flush()
    expect(bridge.settleEdit).toHaveBeenCalledWith(7, false)
    expect(mocks.bell).not.toHaveBeenCalled()
  })

  it('records each kind of op as the command its undo replays backwards', () => {
    const ops: OutlineOp[] = [
      { kind: 'create', blockId: 'n', placementId: 'p-n', parentId: 'parent', position: 'a0', content: 'new', at: AT, task: null },
      { kind: 'trash', blockId: 'a', placementId: 'p-a', parentId: 'parent' },
      { kind: 'restore', blockId: 'a', placementId: 'p-a', parentId: 'parent', position: 'a0' },
      { kind: 'note', blockId: 'a', note: 'after', before: 'before' } as OutlineOp,
      task,
    ]
    editAtKey({ label: 'Edit', edit: { ops }, primaryBlockId: 'a' })
    const kinds = (record.mock.calls[0]?.[1] as Array<{ kind: string }>).map((c) => c.kind)
    expect(kinds).toEqual(['createBlock', 'trashBlock', 'restoreFromTrash', 'setBlockNote', 'setTaskState'])
  })
})

describe('an undo or a redo replayed at the key', () => {
  // FX2: `=` alone on an empty row makes it a formula at the key, its kind and its text one op.
  // The `=` is typing (backlog #1511): the step changes the kind alone, and its undo leaves `=` plain.
  it('replays a kind that changed with its text as one op carrying the kind, backwards and again', async () => {
    const made: OutlineOp = { kind: 'text', blockId: 'a', content: '=', before: '=', at: AT, rowKind: { before: null, after: 'formula' } }
    editAtKey({ label: 'make-formula', edit: { ops: [made] }, primaryBlockId: 'a' })
    expect(record.mock.calls[0]?.[1]).toEqual([{ kind: 'updateBlock', blockId: 'a', before: '=', after: '=', beforeKind: null, afterKind: 'formula' }])
    await flush()
    mocks.apply.mockClear()
    await historyStore.undo()
    expect(sent()).toEqual([{ ...made, content: '=', before: '=', at: expect.any(Number) as number, rowKind: { before: 'formula', after: null } }])
    mocks.apply.mockClear()
    await historyStore.redo()
    expect(sent()).toEqual([{ ...made, at: expect.any(Number) as number }])
  })

  // Backlog #1511: a name and `=` typed make a formula of the text as typed; its undo makes the kind plain and keeps the text.
  it('replays a name and = made a formula as the kind alone changing, its text kept', async () => {
    const made: OutlineOp = { kind: 'text', blockId: 'a', content: 'Rent=', before: 'Rent=', at: AT, rowKind: { before: null, after: 'formula' } }
    editAtKey({ label: 'make-formula', edit: { ops: [made] }, primaryBlockId: 'a' })
    expect(record.mock.calls[0]?.[1]).toEqual([{ kind: 'updateBlock', blockId: 'a', before: 'Rent=', after: 'Rent=', beforeKind: null, afterKind: 'formula' }])
    await flush()
    mocks.apply.mockClear()
    await historyStore.undo()
    expect(sent()).toEqual([{ ...made, at: expect.any(Number) as number, rowKind: { before: 'formula', after: null } }])
    expect(mocks.update).not.toHaveBeenCalled()
    mocks.apply.mockClear()
    await historyStore.redo()
    expect(sent()).toEqual([{ ...made, at: expect.any(Number) as number }])
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('lands the ops with the rows the step kept, and sends them', async () => {
    const refused = vi.fn()
    expect(replayAtKey([text], new Map([['p-a', row('a')]]), 'a', refused)).toBe(true)
    expect(bridge.landEdit).toHaveBeenCalledOnce()
    expect(sent()).toEqual([text])
    await flush()
    expect(bridge.settleEdit).toHaveBeenCalledWith(7, true)
    expect(refused).not.toHaveBeenCalled()
  })

  it('is false, and sends nothing, when the window can’t land them', () => {
    bridge.landEdit.mockReturnValue(null)
    const refused = vi.fn()
    expect(replayAtKey([text], new Map(), 'a', refused)).toBe(false)
    expect(mocks.apply).not.toHaveBeenCalled()
    expect(refused).not.toHaveBeenCalled()
  })

  it('on a refusal tells its step to go back where it was, and rings the row', async () => {
    mocks.apply.mockRejectedValue(new Error('refused'))
    const refused = vi.fn()
    replayAtKey([text], new Map(), 'a', refused)
    await flush()
    expect(bridge.settleEdit).toHaveBeenCalledWith(7, false)
    expect(refused).toHaveBeenCalledOnce()
    expect(mocks.bell).toHaveBeenCalledOnce()
  })

  // Backlog #1958: a row taken away with its rows comes back with them in the undo's commit.
  it('lands the undo of a row taken away with its rows with the lists under it, which mount in its commit', async () => {
    const under = new Map([['a', [row('a1')]]])
    bridge.editRows.mockReturnValue(new Map([['p-a', row('a')]]))
    editAtKey({ label: 'delete-block', edit: { ops: [{ kind: 'trash', blockId: 'a', placementId: 'p-a', parentId: 'parent' }] }, primaryBlockId: 'a', under })
    await flush()
    bridge.landEdit.mockClear()
    await historyStore.undo()
    expect(bridge.landEdit).toHaveBeenCalledOnce()
    const [ops, lists, options] = bridge.landEdit.mock.calls[0] as [OutlineOp[], Map<string, BlockWithPlacement[]>, { keep?: string[] }]
    expect(ops).toEqual([{ kind: 'restore', blockId: 'a', placementId: 'p-a', parentId: 'parent', position: 'a0' }])
    expect([...lists]).toEqual([['a', [row('a1')]]])
    expect(options.keep).toEqual(['a'])
  })

  // Backlog #1967: a row under it typed into just before, whose list still
  // holds the text from before, comes back with the text its editor held.
  it('lands the undo of a row taken away with its rows with the text typed since in each row under it', async () => {
    const under = new Map([['a', [row('a1', 'stale'), row('a2')]]])
    bridge.editRows.mockReturnValue(new Map([['p-a', row('a')]]))
    const trash: OutlineOp = { kind: 'trash', blockId: 'a', placementId: 'p-a', parentId: 'parent' }
    editAtKey({ label: 'delete-block', edit: { ops: [trash] }, primaryBlockId: 'a', under, texts: new Map([['a1', 'typed']]) })
    await flush()
    bridge.landEdit.mockClear()
    await historyStore.undo()
    const lists = bridge.landEdit.mock.calls[0]?.[1] as Map<string, BlockWithPlacement[]>
    expect(lists.get('a')?.map((r) => r.block.content)).toEqual(['typed', 'a2'])
  })

  // Backlog #1987: a formula's editor shows it at the workspace's marks, so
  // the text a step takes from it is turned into the form its save stores.
  const formula = (id: string): BlockWithPlacement => {
    const made = row(id, '=SUM(1;2)')
    return { ...made, block: { ...made.block, kind: 'formula' } }
  }
  const formulas: Array<[string, OutlineOp[]]> = [
    ['delete-block', [{ kind: 'trash', blockId: 'f', placementId: 'p-f', parentId: 'parent' }]],
    ['merge-prev', [text, { kind: 'trash', blockId: 'f', placementId: 'p-f', parentId: 'parent' }]],
  ]
  it.each(formulas)('%s: the undo of a formula row taken away shows its stored form, and of one under it too', async (label, ops) => {
    bridge.editRows.mockReturnValue(new Map([['p-f', formula('f')]]))
    const under = new Map([['f', [formula('f1'), row('f2')]]])
    const texts = new Map([
      ['f', '=sum(1,2)'],
      ['f1', '=sum(3,4)'],
      ['f2', 'sum(1,2)'],
    ])
    editAtKey({ label, edit: { ops }, primaryBlockId: 'f', under, texts })
    await flush()
    bridge.landEdit.mockClear()
    await historyStore.undo()
    const [, lists, options] = bridge.landEdit.mock.calls[0] as [OutlineOp[], Map<string, BlockWithPlacement[]>, { made: Map<string, BlockWithPlacement> }]
    expect(options.made.get('p-f')?.block.content).toBe('=SUM(1;2)')
    expect(lists.get('f')?.map((r) => r.block.content)).toEqual(['=SUM(3;4)', 'sum(1,2)'])
  })
})

// Backlog #1837: a text written at the key relabels in the main process, and
// the edit's answer carries what its labels changed. The step keeps it, so its
// undo puts back exactly that, the main process's way (`apply-command.ts`),
// never at the key, which would relabel from the names alone. One whose labels
// changed nothing undoes at the key with the labels kept, and its redo learns
// what they changed. Each of the three texts made at the key.
describe('the labels a text made at the key moved', () => {
  const RECEIPT: RelabelReceipt = {
    blockId: 'a',
    content: 'Rate',
    texts: [{ id: 'm', before: 'See [[id:a][Rate draft]]', after: 'See [[id:a][Rate]]' }],
    values: [{ id: 'v', before: 'Rate', after: '' }],
    trails: [],
    names: null,
  }
  const texts: Array<[string, TextOp]> = [
    ['a rename', { kind: 'text', blockId: 'a', content: 'Rate', before: 'Rate draft', at: AT }],
    [
      'a formula made by typing =',
      { kind: 'text', blockId: 'a', content: 'Rate =1+2', before: 'Rate =1+2', at: AT, rowKind: { before: null, after: 'formula' } },
    ],
    [
      'the Backspace that unmakes a formula',
      { kind: 'text', blockId: 'a', content: 'Rate ', before: 'Rate =', at: AT, rowKind: { before: 'formula', after: null } },
    ],
  ]
  /** What the step keeps of the text's labels. */
  const kept = () => (record.mock.results[0]?.value as { commands: Array<{ labels?: RelabelReceipt[] }> }).commands[0]?.labels
  /** The write an undo the main process's way makes: the text back, its kind with it, the labels kept. */
  const undoneWrite = (op: TextOp) => {
    if (op.rowKind === undefined) return { method: 'updateBlock', args: ['a', op.before, null, { keepLabels: true }] }
    const rowKind = { before: op.rowKind.after, after: op.rowKind.before }
    return {
      method: 'applyOutlineEdit',
      args: [{ ops: [{ ...op, content: op.before, before: op.content, at: expect.any(Number) as number, rowKind, keepLabels: true }] }],
    }
  }

  it.each(texts)('%s: its step keeps what they changed, from the answer', async (_, op) => {
    mocks.apply.mockResolvedValue({ receipts: [RECEIPT] })
    editAtKey({ label: 'Edit', edit: { ops: [op] }, primaryBlockId: 'a' })
    expect(kept()).toBeUndefined()
    await flush()
    expect(kept()).toEqual([RECEIPT])
  })

  it.each(texts)('%s that changed none: its undo at the key keeps them, and its redo learns what they changed', async (_, op) => {
    mocks.apply.mockResolvedValue({ receipts: [null] })
    editAtKey({ label: 'Edit', edit: { ops: [op] }, primaryBlockId: 'a' })
    await flush()
    expect(kept()).toEqual([])
    mocks.apply.mockClear()
    await historyStore.undo()
    expect(sent()).toEqual([expect.objectContaining({ kind: 'text', content: op.before, before: op.content, keepLabels: true })])
    mocks.apply.mockClear().mockResolvedValue({ receipts: [RECEIPT] })
    await historyStore.redo()
    expect(sent()).toEqual([{ ...op, at: expect.any(Number) as number }])
    await flush()
    expect(kept()).toEqual([RECEIPT])
  })

  it.each(texts)('%s whose labels moved: its undo goes the main process’s way, which writes with them kept and puts them back', async (_, op) => {
    const main = recordingService((method) => (method === 'applyOutlineEdit' ? { receipts: [null] } : undefined))
    historyStore.setRawService(main.service)
    mocks.apply.mockResolvedValue({ receipts: [RECEIPT] })
    editAtKey({ label: 'Edit', edit: { ops: [op] }, primaryBlockId: 'a' })
    await flush()
    mocks.apply.mockClear()
    await historyStore.undo()
    expect(mocks.apply).not.toHaveBeenCalled()
    const writes = main.calls.filter((c) => ['updateBlock', 'applyOutlineEdit', 'restoreLabels'].includes(c.method))
    expect(writes).toEqual([undoneWrite(op), { method: 'restoreLabels', args: [RECEIPT] }])
  })
})
