// The data service that records an undo step for each write (test audit RB10):
// each mutating call goes to the raw service once, reads the state before it
// where the inverse needs it, and leaves the command its undo replays, naming
// the block the caret returns to. Calls that leave no step (a cancelled
// change, a value left as it was, a paste that wrote nothing) leave none. The
// raw service is a stand-in whose methods answer what the main process does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FAVORITES_BLOCK_ID } from '@aleph/shared'
import type { LocalDataService } from '../local-data-service.js'
import { applyCommand } from './apply-command.js'
import { historyStore } from './history-store.js'
import type { Command } from './types.js'
import { RecordedLocalDataService } from './recorded-data-service.js'

const mocks = vi.hoisted(() => ({ bump: vi.fn(), flush: vi.fn(), rebase: vi.fn() }))
vi.mock('../data-version-bridge.js', () => ({ bridgeBump: mocks.bump }))
vi.mock('./text-edit-coalesce.js', () => ({ flushTextEdit: mocks.flush, rebaseTextEdit: mocks.rebase }))

type Raw = Record<string, ReturnType<typeof vi.fn>>
let raw: Raw
let service: RecordedLocalDataService
let ran: Array<[command: Record<string, unknown>, focus: string | null | undefined]>

/** The stand-in's method `name` answers `answer`. */
const answers = (name: string, answer?: unknown) => {
  raw[name] = vi.fn(() => Promise.resolve(answer))
}
const last = () => ran[ran.length - 1]

beforeEach(() => {
  raw = {}
  service = new RecordedLocalDataService(raw as unknown as LocalDataService)
  ran = []
  vi.spyOn(historyStore, 'run').mockImplementation((command, focus) => {
    ran.push([{ ...command }, focus])
  })
  for (const m of Object.values(mocks)) m.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a row made', () => {
  const made = { block: { id: 'b' }, placement: { id: 'p', parentId: 'parent', position: 'a0' } }

  it('records the block and its place, as the row was made, naming it to focus', async () => {
    answers('createBlock', made)
    await service.createBlock('text', 'code', 'parent', 'a0')
    expect(last()).toEqual([
      { kind: 'createBlock', blockId: 'b', placementId: 'p', parentId: 'parent', position: 'a0', content: 'text', blockType: 'code' },
      'b',
    ])
  })

  it('a field’s source search, a link target and a clipping record the row they made', async () => {
    answers('createSourceSearch', made)
    await service.createSourceSearch('def')
    expect(last()?.[0]).toMatchObject({ kind: 'createBlock', blockId: 'b', content: '' })
    answers('createSourceSearch', null)
    ran.length = 0
    await service.createSourceSearch('def')
    expect(ran).toEqual([])
    answers('createLinkTarget', made)
    await service.createLinkTarget('target')
    expect(last()?.[0]).toMatchObject({ kind: 'createBlock', content: 'target' })
    answers('clipPassage', { block: { id: 'q', content: 'passage' }, placement: { id: 'p', parentId: 'host', position: 'b0' } })
    await service.clipPassage('host', 'passage', '3', 'assets/a.pdf')
    expect(last()?.[0]).toMatchObject({ kind: 'createBlock', blockId: 'q', parentId: 'host', content: 'passage' })
  })

  it('a property’s formula records the row it made, and nothing when the definition has one (FX4)', async () => {
    answers('createFieldFormula', { block: { id: 'f', content: '=' }, placement: { id: 'fp', parentId: 'def', position: 'a5' } })
    await service.createFieldFormula('def')
    expect(last()?.[0]).toEqual({ kind: 'createBlock', blockId: 'f', placementId: 'fp', parentId: 'def', position: 'a5', content: '=', blockType: null })
    answers('createFieldFormula', null)
    ran.length = 0
    await service.createFieldFormula('def')
    expect(ran).toEqual([])
  })

  it('a place made records its flag only when given', async () => {
    answers('createPlacement', { id: 'np' })
    await service.createPlacement('b', 'parent', 'a0')
    expect(last()?.[0]).toEqual({ kind: 'createPlacement', placementId: 'np', blockId: 'b', parentId: 'parent', position: 'a0' })
    await service.createPlacement('b', 'parent', 'a0', true)
    expect(last()?.[0]).toMatchObject({ isReference: true })
  })

  it('a pin is a place under Favorites; an unpin records the place it took, and none when there was none', async () => {
    answers('pinBlock', { id: 'pin', position: 'f0' })
    await service.pinBlock('b')
    expect(last()?.[0]).toEqual({ kind: 'createPlacement', placementId: 'pin', blockId: 'b', parentId: FAVORITES_BLOCK_ID, position: 'f0' })
    answers('getPinnedBlocks', [{ block: { id: 'b' }, placement: { id: 'pin', position: 'f0' } }])
    answers('unpinBlock')
    await service.unpinBlock('b')
    expect(last()?.[0]).toEqual({ kind: 'removePlacement', placementId: 'pin', blockId: 'b', parentId: FAVORITES_BLOCK_ID, position: 'f0' })
    ran.length = 0
    await service.unpinBlock('other')
    expect(ran).toEqual([])
  })
})

describe('a text written', () => {
  it('records the text and kind before and after, rebases the typing, and keeps the labels it moved', async () => {
    answers('getBlock', { content: 'was', kind: null })
    answers('updateBlock', { id: 'b' })
    answers('takeRelabelReceipt', { renamed: [] })
    await service.updateBlock('b', 'now', 'code', { origin: 'pasted' } as never)
    expect(mocks.rebase).toHaveBeenCalledWith('b', 'now')
    expect(last()).toEqual([
      { kind: 'updateBlock', blockId: 'b', before: 'was', after: 'now', beforeKind: null, afterKind: 'code', labels: [{ renamed: [] }], origin: 'pasted' },
      'b',
    ])
  })

  it('records no labels for a rename whose labels follow later', async () => {
    answers('getBlock', { content: 'was', kind: null })
    answers('updateBlock', {})
    answers('takeRelabelReceipt', null)
    await service.updateBlock('b', 'now', null, { labelsLater: true })
    expect(last()?.[0]).not.toHaveProperty('labels')
    expect(raw['takeRelabelReceipt']).not.toHaveBeenCalled()
  })

  it('records nothing when the text and kind are as they were', async () => {
    answers('getBlock', { content: 'same', kind: null })
    answers('updateBlock', {})
    answers('takeRelabelReceipt', null)
    await service.updateBlock('b', 'same', null)
    expect(ran).toEqual([])
  })

  it('still makes the write when the block it reads first is missing', async () => {
    raw['getBlock'] = vi.fn(() => Promise.reject(new Error('missing')))
    answers('updateBlock', {})
    answers('takeRelabelReceipt', null)
    await service.updateBlock('b', 'now', null)
    expect(raw['updateBlock']).toHaveBeenCalledOnce()
    expect(last()?.[0]).toMatchObject({ before: '', after: 'now' })
  })

  it('a link made from an unlinked mention records the text before and after', async () => {
    answers('getBlock', { content: 'a Page' })
    answers('linkUnlinkedMention', { content: 'a [[id:x][Page]]' })
    await service.linkUnlinkedMention('s', 'x')
    expect(mocks.rebase).toHaveBeenCalledWith('s', 'a [[id:x][Page]]')
    expect(last()).toEqual([{ kind: 'linkUnlinkedMention', blockId: 's', beforeContent: 'a Page', afterContent: 'a [[id:x][Page]]' }, 's'])
  })

  it('a main name made records the names and text before, and rebases the typing', async () => {
    answers('getBlock', { content: 'Old', aliases: ['New'] })
    answers('makeMainName', { content: 'New', names: ['Old'] })
    await service.makeMainName('b', 'New')
    expect(mocks.rebase).toHaveBeenCalledWith('b', 'New')
    expect(last()?.[0]).toEqual({ kind: 'restoreNames', blockId: 'b', before: { content: 'Old', names: ['New'] }, after: { content: 'New', names: ['Old'] } })
  })

  it('other names set record a step only when they changed', async () => {
    answers('getBlock', { aliases: ['a'] })
    answers('setOtherNames', ['a', 'b'])
    await service.setOtherNames('x', ['a', 'b'], [])
    expect(last()?.[0]).toMatchObject({ kind: 'setOtherNames', before: ['a'], after: ['a', 'b'] })
    ran.length = 0
    answers('setOtherNames', ['a'])
    await service.setOtherNames('x', ['a'], [])
    expect(ran).toEqual([])
  })

  it('an asset renamed flushes the typing first, and records nothing when the path did not change', async () => {
    answers('renameAsset', { relPath: 'assets/new.png', touched: [{ id: 'b', content: 'x' }] })
    await service.renameAsset('assets/old.png', 'new.png')
    expect(mocks.flush).toHaveBeenCalledOnce()
    expect(last()?.[0]).toEqual({ kind: 'renameAsset', from: 'assets/old.png', to: 'assets/new.png', blocks: ['b'] })
    expect(mocks.bump).toHaveBeenCalledOnce()
    ran.length = 0
    answers('renameAsset', { relPath: 'assets/old.png', touched: [] })
    await service.renameAsset('assets/old.png', 'old.png')
    expect(ran).toEqual([])
  })
})

describe('a tag or a field changed', () => {
  it('a tag added and removed record the receipt the main process gave', async () => {
    answers('addTag', 'receipt')
    await service.addTag('b', 'idea')
    expect(last()).toEqual([{ kind: 'addTag', blockId: 'b', tag: 'idea', receipt: 'receipt' }, 'b'])
    answers('removeTag', ['box'])
    await service.removeTag('b', 'idea')
    expect(last()?.[0]).toEqual({ kind: 'removeTag', blockId: 'b', tag: 'idea', boxes: ['box'] })
  })

  it('a field bound to a tag and unbound record the pair', async () => {
    answers('addTagProperty')
    answers('removeTagProperty')
    await service.addTagProperty('idea', 'f')
    expect(last()?.[0]).toEqual({ kind: 'addTagProperty', tag: 'idea', propertyId: 'f' })
    await service.removeTagProperty('idea', 'f')
    expect(last()?.[0]).toEqual({ kind: 'removeTagProperty', tag: 'idea', propertyId: 'f' })
  })

  it('a colour records a step only when there was a colour and it changed', async () => {
    answers('listTagColors', [{ tagId: 't', color: 'red' }])
    answers('setTagColor')
    await service.setTagColor('t', 'blue')
    expect(last()?.[0]).toEqual({ kind: 'setTagColor', tagId: 't', before: 'red', after: 'blue' })
    ran.length = 0
    await service.setTagColor('t', 'red')
    await service.setTagColor('none', 'red')
    expect(ran).toEqual([])
  })

  it('a child tag and the clippings tag record a step only when they changed', async () => {
    answers('getTagChildTag', { tagId: 'old' })
    answers('setTagChildTag')
    await service.setTagChildTag('t', 'new')
    expect(last()).toEqual([{ kind: 'setTagChildTag', tagId: 't', before: 'old', after: 'new' }, 't'])
    ran.length = 0
    await service.setTagChildTag('t', 'old')
    expect(ran).toEqual([])
    answers('getClippingsTag', null)
    answers('setClippingsTag')
    await service.setClippingsTag('t')
    expect(last()?.[0]).toEqual({ kind: 'setClippingsTag', before: null, after: 't' })
    ran.length = 0
    await service.setClippingsTag(null)
    expect(ran).toEqual([])
  })

  it('a row built again records the text it had, and its undo stops it again with that text', async () => {
    answers('getBlock', { id: 'r', content: 'Kickoff, moved by hand' })
    answers('setRowBuilding')
    await service.setRowBuilding('r', true, null)
    expect(raw['setRowBuilding']).toHaveBeenCalledWith('r', true, null)
    const command: Command = { kind: 'setRowBuilding', blockId: 'r', on: true, before: 'Kickoff, moved by hand' }
    expect(last()).toEqual([command, 'r'])
    const setRowBuilding = vi.fn<LocalDataService['setRowBuilding']>(() => Promise.resolve())
    const svc: Pick<LocalDataService, 'setRowBuilding'> = { setRowBuilding }
    await applyCommand(svc as LocalDataService, command, 'undo', () => undefined)
    expect(setRowBuilding).toHaveBeenCalledWith('r', false, 'Kickoff, moved by hand')
    await applyCommand(svc as LocalDataService, command, 'redo', () => undefined)
    expect(setRowBuilding).toHaveBeenLastCalledWith('r', true, null)
  })

  it('a field hidden records the receipt only when it hid something', async () => {
    answers('hideBlockField', { row: { id: 'r' }, hidden: false })
    await service.hideBlockField('b', 'f')
    expect(last()?.[0]).toMatchObject({ kind: 'hideBlockField' })
    ran.length = 0
    answers('hideBlockField', { row: null, hidden: false })
    await service.hideBlockField('b', 'f')
    expect(ran).toEqual([])
    answers('hideBlockField', { row: null, hidden: true })
    await service.hideBlockField('b', 'f')
    expect(ran).toHaveLength(1)
  })

  it('a value added records the value the main process made', async () => {
    answers('addPropertyValue', { id: 'v' })
    await service.addPropertyValue({ id: 'f', blockId: 'b', propertyId: 'p' }, 'text', 'node')
    expect(last()?.[0]).toEqual({
      kind: 'addPropertyValue',
      valueId: 'v',
      field: { id: 'f', blockId: 'b', propertyId: 'p' },
      value: 'text',
      refBlockId: 'node',
    })
  })

  it('a date changed records a step when the date or its repeat changed', async () => {
    answers('setDatePropertyValue')
    await service.setDatePropertyValue('v', '<2026-10-02>', '<2026-10-01>')
    expect(last()?.[0]).toEqual({ kind: 'setDateValue', valueId: 'v', before: '<2026-10-01>', after: '<2026-10-02>' })
    ran.length = 0
    await service.setDatePropertyValue('v', '<2026-10-01>', '<2026-10-01>')
    expect(ran).toEqual([])
    await service.setDatePropertyValue('v', '<2026-10-01>', '<2026-10-01>', { before: null, after: '+1w' } as never)
    expect(last()?.[0]).toMatchObject({ kind: 'setDateValue', repeat: { before: null, after: '+1w' } })
  })
})

describe('other writes', () => {
  it('a row restored from the Trash records a step, none for a tag that joined another', async () => {
    answers('restoreFromTrash', { joinedInto: null, relinked: null, from: null })
    await service.restoreFromTrash('b')
    expect(last()).toEqual([{ kind: 'restoreFromTrash', blockId: 'b' }, 'b'])
    ran.length = 0
    answers('restoreFromTrash', { joinedInto: 'other', relinked: null, from: null })
    await service.restoreFromTrash('b')
    expect(ran).toEqual([])
  })

  it('a paste records its receipt only when a row landed; a Duplicate always does', async () => {
    answers('pasteRows', { rows: [{ blockId: 'r' }], receipt: 'receipt' })
    answers('duplicateRows', { rows: [], receipt: 'copy' })
    await service.pasteRows({} as never)
    expect(last()).toEqual([{ kind: 'pasteRows', receipt: 'receipt' }, 'r'])
    ran.length = 0
    answers('pasteRows', { rows: [], receipt: 'none' })
    await service.pasteRows({} as never)
    expect(ran).toEqual([])
    await service.duplicateRows({} as never)
    expect(last()?.[0]).toEqual({ kind: 'pasteRows', receipt: 'copy' })
  })

  it('a block’s kind, a code header, a search query and a view record what they were', async () => {
    answers('getBlock', { kind: 'code', codeHeader: 'python' })
    answers('setBlockKind')
    // What the kind's labels changed, for its undo to put back (backlog #1730).
    answers('takeRelabelReceipt', 'labels')
    await service.setBlockKind('b', null)
    expect(last()).toEqual([{ kind: 'setBlockKind', blockId: 'b', before: 'code', after: null, labels: ['labels'], beforeHeader: 'python' }, 'b'])
    answers('setCodeHeader')
    await service.setCodeHeader('b', 'sh')
    expect(last()?.[0]).toEqual({ kind: 'setCodeHeader', blockId: 'b', before: 'python', after: 'sh' })
    answers('getSearchQuery', { filter: null })
    answers('setSearchQuery')
    await service.setSearchQuery('b', { filter: { kind: 'text', text: 'x' } } as never)
    expect(last()?.[0]).toMatchObject({ kind: 'setSearchQuery', before: { filter: null } })
    answers('getBlockView', { sort: null })
    answers('setBlockView')
    await service.setBlockView('b', null)
    expect(last()?.[0]).toEqual({ kind: 'setBlockView', blockId: 'b', before: { sort: null }, after: null })
  })

  it('a version restored and a trail kept record their receipts', async () => {
    answers('restoreVersion', 'receipt')
    await service.restoreVersion('page', 'b')
    expect(last()).toEqual([{ kind: 'restoreVersion', receipt: 'receipt', pageId: 'b' }, 'b'])
    answers('keepTrail', { trailId: 't', pasted: { receipt: 'kept' } })
    await service.keepTrail({} as never)
    expect(last()).toEqual([{ kind: 'pasteRows', receipt: 'kept' }, 't'])
  })

  it('a trash is recorded as the trash of its block', async () => {
    answers('trashBlock')
    await service.trashBlock('b')
    expect(last()).toEqual([{ kind: 'trashBlock', blockId: 'b' }, 'b'])
  })

  it('a move, a removal, a delete and a tag delete are left to their callers: the raw call alone, no step', async () => {
    answers('movePlacement')
    answers('removePlacement')
    answers('deleteRendering')
    answers('deleteTag')
    await service.movePlacement('p', 'parent', 'a0')
    await service.removePlacement('p')
    await service.deleteRendering('p')
    await service.deleteTag('idea')
    expect(ran).toEqual([])
    expect(raw['movePlacement']).toHaveBeenCalledOnce()
    expect(raw['deleteTag']).toHaveBeenCalledWith('idea')
  })
})
