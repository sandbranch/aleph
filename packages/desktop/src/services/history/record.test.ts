// The helpers that record an undo step for a write whose inverse needs the
// state before it (test audit RB10): each calls the raw service once and leaves
// the command its undo replays, in the order the undo needs. The raw service is
// a stand-in answering what the main process answers; the history store's `run`
// and `batch` are spies that keep what they were given.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance, type Mock } from 'vitest'
import { FAVORITES_BLOCK_ID, LAST_POSITION, present, type DeletedTag, type ReplacedTag } from '@aleph/shared'
import type { LocalDataService } from '../local-data-service.js'
import { historyStore } from './history-store.js'
import {
  recordAddToTagFields,
  recordAddressAsClone,
  recordConvertToClone,
  recordDeleteRendering,
  recordDeleteRenderings,
  recordDeleteTag,
  recordDissolveLibraryNode,
  recordFillFieldDefault,
  recordMovePlacement,
  recordPromoteAdhocKey,
  recordRebindPropertyValueRef,
  recordReifyPlacementToWrapper,
  recordRemovePropertyValue,
  recordReorderPropertyValues,
  recordReplaceTag,
  recordSetBlockNote,
  recordSetTagExtends,
  recordSetTagTask,
  recordSetTaskState,
  setRawForRecord,
} from './record.js'

const mocks = vi.hoisted(() => ({ bump: vi.fn(), flush: vi.fn(), touched: vi.fn(), stays: vi.fn() }))
vi.mock('../data-version-bridge.js', () => ({ bridgeBump: mocks.bump }))
vi.mock('./text-edit-coalesce.js', () => ({ flushTextEdit: mocks.flush }))
vi.mock('../../lib/undo-mark.js', () => ({ markTouched: mocks.touched }))
vi.mock('../../lib/stays-in-library.js', () => ({ announceStaysInLibrary: mocks.stays }))

type Raw = Record<string, Mock<(...args: never[]) => unknown>>
let raw: Raw
/** Every command `run` was given, with the block it names to focus, in order; and each batch's label and focus. */
let rebase: MockInstance<typeof historyStore.rebaseText>
let ran: Array<[command: Record<string, unknown>, focus: string | null | undefined]>
let batches: Array<[label: string, focus: string | null | undefined]>

/** The stand-in's method `name`, which a test has set. */
const call = (name: string) => present(raw[name], name)

const method = (name: string, answer?: unknown) => {
  raw[name] = vi.fn(() => Promise.resolve(answer))
}

beforeEach(() => {
  raw = {}
  setRawForRecord(raw as unknown as LocalDataService)
  ran = []
  batches = []
  vi.spyOn(historyStore, 'run').mockImplementation((command, focus) => {
    ran.push([{ ...command }, focus])
  })
  vi.spyOn(historyStore, 'batch').mockImplementation(async (label, fn, focus) => {
    batches.push([label, focus])
    return await fn()
  })
  rebase = vi.spyOn(historyStore, 'rebaseText').mockImplementation(() => {})
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
    run()
    return 1
  })
  for (const m of Object.values(mocks)) m.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const kinds = () => ran.map(([command]) => command['kind'])

describe('a move', () => {
  it('under a new parent carries one fill token, sent and recorded', async () => {
    method('movePlacement')
    await recordMovePlacement('p', 'one', 'a0', 'two', 'a1')
    const sent: unknown[] = call('movePlacement').mock.calls[0] ?? []
    expect(sent.slice(0, 3)).toEqual(['p', 'two', 'a1'])
    const fill = (sent[5] as { fill?: string }).fill
    expect(typeof fill).toBe('string')
    expect(ran[0]?.[0]).toEqual({ kind: 'movePlacement', placementId: 'p', oldParentId: 'one', oldPos: 'a0', newParentId: 'two', newPos: 'a1', fill })
  })

  it('within one parent carries none', async () => {
    method('movePlacement')
    await recordMovePlacement('p', 'one', 'a0', 'one', 'a2')
    expect(call('movePlacement').mock.calls[0]?.[5]).toEqual({})
    expect(ran[0]?.[0]).not.toHaveProperty('fill')
  })
})

describe('a tick', () => {
  it('records nothing when the box did not change', async () => {
    method('setTaskState')
    await recordSetTaskState('a', 'todo', 'todo')
    expect(raw['setTaskState']).not.toHaveBeenCalled()
    expect(ran).toEqual([])
  })

  it('keeps the fields the main process set, and marks a repeating task it left to do', async () => {
    method('setTaskState', { fields: [{ blockId: 'a', propertyId: 'status', values: [] }], repeat: { blockId: 'a' } })
    await recordSetTaskState('a', 'todo', 'done')
    expect(ran[0]).toEqual([
      {
        kind: 'setTaskState',
        blockId: 'a',
        before: 'todo',
        after: 'done',
        fields: [{ blockId: 'a', propertyId: 'status', values: [] }],
        repeat: { blockId: 'a' },
      },
      'a',
    ])
    expect(mocks.touched).toHaveBeenCalledWith({ blocks: ['a'], placements: [] })
  })

  it('marks no row for a tick that did not repeat', async () => {
    method('setTaskState', { fields: [], repeat: null })
    await recordSetTagTaskNeutral()
    expect(mocks.touched).not.toHaveBeenCalled()
  })
})

async function recordSetTagTaskNeutral() {
  await recordSetTaskState('a', null, 'todo')
}

describe('a Delete', () => {
  it('on a place that is not the last records the place removed, with its flag', async () => {
    method('deleteRendering', { kind: 'detached', isReference: true, unpinned: null })
    await recordDeleteRendering('p', 'a', 'parent', 'a0')
    expect(ran).toEqual([[{ kind: 'removePlacement', placementId: 'p', blockId: 'a', parentId: 'parent', position: 'a0', isReference: true }, 'a']])
  })

  it('on the last place of a node records it trashed', async () => {
    method('deleteRendering', { kind: 'trashed' })
    await recordDeleteRendering('p', 'a', 'parent', 'a0')
    expect(ran).toEqual([[{ kind: 'trashBlock', blockId: 'a' }, 'a']])
  })

  it('on a place whose pin went with it records both in one step', async () => {
    method('deleteRendering', { kind: 'detached', isReference: false, unpinned: { placementId: 'pin', position: 'b0' } })
    await recordDeleteRendering('p', 'a', 'parent', 'a0')
    expect(batches).toEqual([['delete-block', 'a']])
    expect(ran.map(([c]) => [c['placementId'], c['parentId']])).toEqual([
      ['p', 'parent'],
      ['pin', FAVORITES_BLOCK_ID],
    ])
  })

  it('says so when what names a node keeps it in the Library', async () => {
    method('deleteRendering', { kind: 'detached', isReference: false, unpinned: null, staysNamed: { by: 'a mention' } })
    await recordDeleteRendering('p', 'a', 'parent', 'a0')
    expect(mocks.stays).toHaveBeenCalledWith({ blockId: 'a', by: 'a mention' })
  })

  it('on a selection records each row that answered, and none for a row with no answer', async () => {
    method('deleteRenderings', [{ kind: 'trashed' }, null, { kind: 'detached', isReference: false, unpinned: null }])
    const rows = ['x', 'y', 'z'].map((id) => ({ placementId: `p-${id}`, blockId: id, parentId: 'parent', position: 'a0' }))
    await recordDeleteRenderings(rows)
    expect(ran.map(([c]) => [c['kind'], c['blockId']])).toEqual([
      ['trashBlock', 'x'],
      ['removePlacement', 'z'],
    ])
    call('deleteRenderings').mockClear()
    await recordDeleteRenderings([])
    expect(raw['deleteRenderings']).not.toHaveBeenCalled()
  })
})

describe('a Library row deleted', () => {
  it('flushes the typing first, rebases the mentions it rewrote, records the receipt and lands the change', async () => {
    const receipt = { standIns: ['s'], mentions: [{ blockId: 'm', after: 'text' }] }
    method('dissolveLibraryNode', receipt)
    await recordDissolveLibraryNode('a')
    expect(mocks.flush).toHaveBeenCalledOnce()
    expect(raw['dissolveLibraryNode']).toHaveBeenCalledWith('a')
    expect(rebase.mock.calls).toEqual([['m', 'text']])
    expect(ran).toEqual([[{ kind: 'dissolveLibraryNode', receipt }, 'a']])
    expect(mocks.bump).toHaveBeenCalledOnce()
  })
})

describe('a tag deleted', () => {
  const removed: DeletedTag = {
    tagBlockId: 'tag',
    bindings: ['f1', 'f2'],
    carriers: ['c1', 'c2'],
    tasks: { boxes: [{ blockId: 'c1' }], fields: [] },
  } as unknown as DeletedTag

  it('records the boxes, the bindings, the carriers and the tag block, in the order its undo needs', async () => {
    method('deleteTag', removed)
    await recordDeleteTag('idea')
    expect(kinds()).toEqual(['restoreTaskBoxes', 'removeTagProperty', 'removeTagProperty', 'removeTag', 'removeTag', 'trashBlock'])
    expect(batches).toEqual([['delete-tag-idea', 'tag']])
    expect(ran.filter(([c]) => c['kind'] === 'removeTagProperty').map(([c]) => c['propertyId'])).toEqual(['f1', 'f2'])
    expect(ran[5]?.[0]).toEqual({ kind: 'trashBlock', blockId: 'tag' })
    expect(mocks.bump).toHaveBeenCalledOnce()
  })

  it('records no boxes when it took none, and no trash for a tag block already gone', async () => {
    method('deleteTag', { ...removed, tagBlockId: null, tasks: { boxes: [], fields: [] } })
    await recordDeleteTag('idea')
    expect(kinds()).not.toContain('restoreTaskBoxes')
    expect(kinds()).not.toContain('trashBlock')
  })
})

describe('a tag replaced', () => {
  it('records each part as applied, in the order it was done, and rebases the rows whose links it rewrote', async () => {
    const replaced = {
      added: [{ blockId: 'b1', receipt: 'r' }],
      copiesTrashed: ['copy'],
      marksCleared: [{ blockId: 'x' }],
      queries: [{ blockId: 'q', before: 'old', after: 'new' }],
      lineage: [{ tagId: 'live', before: ['old'], after: ['new'], seeded: [] }],
      links: [{ blockId: 'l', before: 'a', after: 'b', kind: null }],
      values: [{ valueId: 'v' }],
      clippingsTag: { before: 'old', after: 'new' },
      ownRole: { role: 'places', before: 'old', after: 'new' },
      childTags: [{ tagId: 't', before: null, after: 'new' }],
      deleted: { tagBlockId: 'oldtag', bindings: [], carriers: [], tasks: { boxes: [], fields: [] } },
    } as unknown as ReplacedTag
    method('replaceTag', replaced)
    await recordReplaceTag('old', 'next')
    expect(mocks.flush).toHaveBeenCalledOnce()
    expect(kinds()).toEqual([
      'addTag',
      'trashBlock',
      'clearTemplateMarks',
      'setSearchQuery',
      'setTagExtends',
      'updateBlock',
      'rebindPropertyValueRef',
      'setClippingsTag',
      'setOwnTagRole',
      'setTagChildTag',
      'trashBlock',
    ])
    expect(batches).toEqual([['replace-tag-old', 'oldtag']])
    expect(rebase.mock.calls).toEqual([['l', 'b']])
  })
})

describe('a setting changed', () => {
  it('a tag’s parents records what it was and what it seeded, and lands the change', async () => {
    method('setTagExtends', { before: ['a'], after: ['b'], seeded: ['s'], tasks: 't' })
    await recordSetTagExtends('tag', ['b'])
    expect(ran[0]?.[0]).toEqual({ kind: 'setTagExtends', tagId: 'tag', before: ['a'], after: ['b'], seeded: ['s'], tasks: 't' })
    expect(mocks.bump).toHaveBeenCalledOnce()
  })

  it('a default filled records the values it wrote, and nothing when it wrote none', async () => {
    method('fillFieldDefault', [])
    await recordFillFieldDefault('f')
    expect(ran).toEqual([])
    method('fillFieldDefault', ['v1', 'v2'])
    await recordFillFieldDefault('f')
    expect(ran[0]?.[0]).toEqual({ kind: 'fillFieldDefault', propertyId: 'f', written: ['v1', 'v2'] })
  })

  it('a tag’s task setting records the receipt', async () => {
    method('setTagTask', 'receipt')
    await recordSetTagTask('tag', null)
    expect(ran[0]?.[0]).toEqual({ kind: 'setTagTask', tagId: 'tag', receipt: 'receipt' })
  })
})

describe('a field’s values', () => {
  // Backlog #2000: the value as the main process held it, whatever the window had read of it.
  it('a value removed records the value the main process answers with, and the node it put in the Trash', async () => {
    method('removePropertyValue', { removed: { field: { id: 'f', blockId: 'a', propertyId: 'p' }, value: 'text', refBlockId: 'node' }, trashed: 'node' })
    expect(await recordRemovePropertyValue('v')).toBe(true)
    expect(raw['removePropertyValue']).toHaveBeenCalledWith('v', true)
    expect(ran[0]?.[0]).toEqual({
      kind: 'removePropertyValue',
      valueId: 'v',
      field: { id: 'f', blockId: 'a', propertyId: 'p' },
      value: 'text',
      refBlockId: 'node',
      trashed: 'node',
    })
  })

  it('a value gone already records nothing', async () => {
    method('removePropertyValue', { removed: null, trashed: null })
    expect(await recordRemovePropertyValue('v')).toBe(false)
    expect(ran).toEqual([])
  })

  it('values reordered records the order before and after', async () => {
    method('reorderPropertyValues')
    await recordReorderPropertyValues('f', ['a', 'b'], ['b', 'a'])
    expect(raw['reorderPropertyValues']).toHaveBeenCalledWith('f', ['b', 'a'])
    expect(ran[0]?.[0]).toEqual({ kind: 'reorderPropertyValues', propertyId: 'f', before: ['a', 'b'], after: ['b', 'a'] })
  })

  it('a value rebound records both nodes, what the cell held, and the value the pick replaced', async () => {
    method('rebindPropertyValueRef', { trashed: false, replaced: undefined })
    await recordRebindPropertyValueRef('v', 'old', 'Old', 'new', 'New', 'typed')
    expect(raw['rebindPropertyValueRef']).toHaveBeenCalledWith('v', 'new', 'New', false, { entered: 'typed' })
    expect(ran[0]?.[0]).toEqual({
      kind: 'rebindPropertyValueRef',
      valueId: 'v',
      oldRefBlockId: 'old',
      oldLabel: 'Old',
      newRefBlockId: 'new',
      newLabel: 'New',
      trashedOld: false,
      entered: 'typed',
      replacedOld: null,
    })
  })
})

describe('a row swapped, noted or turned into a clone', () => {
  it('a placement swapped for a wrapper records the flag the place had, a reference unless it says otherwise', async () => {
    method('reifyPlacementToWrapper', { block: { id: 'w' }, placement: {} })
    await recordReifyPlacementToWrapper('p', 'canon')
    expect(ran[0]).toEqual([{ kind: 'reifyPlacementToWrapper', placementId: 'p', canonicalBlockId: 'canon', wrapperBlockId: 'w', wasReference: true }, 'w'])
    method('reifyPlacementToWrapper', { block: { id: 'w' }, placement: { isReference: false } })
    await recordReifyPlacementToWrapper('p', 'canon')
    expect(ran[1]?.[0]).toMatchObject({ wasReference: false })
  })

  it('a note set records the note as stored', async () => {
    method('setBlockNote', 'trimmed')
    await recordSetBlockNote('a', 'was', 'wrote')
    expect(ran[0]).toEqual([{ kind: 'setBlockNote', blockId: 'a', before: 'was', after: 'trimmed' }, 'a'])
  })

  it('a container turned into a clone records the new place and the row removed', async () => {
    method('convertToClone', { placement: { id: 'np' }, removed: 'receipt' })
    expect(await recordConvertToClone('cp', 'cb', 'ref')).toBe('np')
    expect(ran[0]).toEqual([
      {
        kind: 'convertToClone',
        containerPlacementId: 'cp',
        containerBlockId: 'cb',
        referencedBlockId: 'ref',
        newPlacementId: 'np',
        newPlacementWasCreated: true,
        removed: 'receipt',
      },
      'cb',
    ])
  })
})

describe('an address pasted as a clone', () => {
  const row = { blockId: 'r', typed: 'aleph://x', before: 'was' }

  it('in the row’s place writes the text back first, then the clone, one step', async () => {
    method('updateBlock')
    method('takeRelabelReceipt', null)
    const place = vi.fn(() => Promise.resolve(true))
    expect(await recordAddressAsClone(row, 'replace', place)).toBe(true)
    expect(batches).toEqual([['paste-rows', 'r']])
    expect(raw['updateBlock']).toHaveBeenCalledWith('r', 'was', null)
    expect(ran[0]?.[0]).toMatchObject({ kind: 'updateBlock', blockId: 'r', before: 'aleph://x', after: 'was', labels: [] })
    expect(rebase).toHaveBeenCalledWith('r', 'was')
  })

  it('beside the row writes the clone first, then the text', async () => {
    method('updateBlock')
    method('takeRelabelReceipt', 'receipt')
    const order: string[] = []
    const place = vi.fn(() => {
      order.push('place')
      return Promise.resolve(true)
    })
    call('updateBlock').mockImplementation(() => {
      order.push('text')
      return Promise.resolve()
    })
    await recordAddressAsClone(row, 'after', place)
    expect(order).toEqual(['place', 'text'])
    expect(ran[0]?.[0]).toMatchObject({ labels: ['receipt'] })
  })

  it('refused leaves the address in the row and no step', async () => {
    method('updateBlock')
    method('takeRelabelReceipt', null)
    expect(await recordAddressAsClone(row, 'replace', () => Promise.resolve(false))).toBe(false)
    expect(raw['updateBlock']).toHaveBeenLastCalledWith('r', 'aleph://x', null)
    expect(rebase).toHaveBeenLastCalledWith('r', 'aleph://x')
  })
})

describe('an ad-hoc key turned into a property', () => {
  it('records the receipt under the new definition and lands the change', async () => {
    method('promoteAdhocKey', { definitionId: 'def' })
    expect(await recordPromoteAdhocKey('key')).toEqual({ definitionId: 'def' })
    expect(ran[0]).toEqual([{ kind: 'promoteAdhocKey', receipt: { definitionId: 'def' } }, 'def'])
    expect(mocks.bump).toHaveBeenCalledOnce()
  })

  it('added to a tag’s fields turns an ad-hoc key into a property first, in one step', async () => {
    method('promoteAdhocKey', { definitionId: 'def' })
    method('addTagProperty')
    await recordAddToTagFields('idea', { adhocKey: 'key' })
    expect(batches).toEqual([['add-to-fields-idea', null]])
    expect(raw['addTagProperty']).toHaveBeenCalledWith('idea', 'def')
    expect(kinds()).toEqual(['promoteAdhocKey', 'addTagProperty'])
  })

  it('added to a tag’s fields binds a property that is one already, with no promotion', async () => {
    method('addTagProperty')
    await recordAddToTagFields('idea', { propertyId: 'p' })
    expect(raw['promoteAdhocKey']).toBeUndefined()
    expect(ran[0]?.[0]).toEqual({ kind: 'addTagProperty', tag: 'idea', propertyId: 'p' })
  })
})

describe('a move to a list’s end', () => {
  it('keeps the key the main process chose, which a redo takes', async () => {
    method('movePlacement', { id: 'p', position: 'a7' })
    await recordMovePlacement('p', 'from', 'a0', 'to', LAST_POSITION)
    expect(ran[0]?.[0]).toMatchObject({ kind: 'movePlacement', oldPos: 'a0', newParentId: 'to', newPos: 'a7' })
  })
})
