import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import type { BlockProperty } from '@aleph/shared'

const field = { propertyId: 'p1', key: 'mood', values: [] } as Partial<BlockProperty> as BlockProperty

vi.mock('../services/local-data-service.js', () => ({
  localDataService: { getEmptyField: vi.fn(async () => field) },
}))

const requestFocus = vi.fn()
vi.mock('../contexts/CollapseContext.js', () => ({ useCollapseContext: () => ({ ensureExpanded: vi.fn() }) }))
vi.mock('../contexts/OutlinerContext.js', () => ({ useOutlinerContext: () => ({ requestFocus }) }))

const { addFieldToNode, addedFieldsOf, dropAddedFields, forgetAddedField, useAddFieldTo, withAddedFields } = await import('./useAddedFields.js')
const { WritingModeProvider } = await import('../contexts/WritingModeContext.js')

describe('a field given by hand that waits for a value', () => {
  afterEach(() => {
    dropAddedFields('b1')
  })

  it('is drawn after the read, and gone from the list once the user removes it', async () => {
    await addFieldToNode('b1', 'p1')
    expect(withAddedFields([], addedFieldsOf('b1'))).toEqual([field])
    forgetAddedField('b1', 'p1')
    expect(addedFieldsOf('b1')).toEqual([])
    expect(withAddedFields([], addedFieldsOf('b1'))).toEqual([])
  })

  it('leaves other fields and other nodes alone', async () => {
    await addFieldToNode('b1', 'p1')
    forgetAddedField('b1', 'p2')
    forgetAddedField('b2', 'p1')
    expect(addedFieldsOf('b1')).toEqual([field])
  })
})

describe('Add property…’s pick', () => {
  afterEach(() => {
    dropAddedFields('b1')
    requestFocus.mockClear()
  })

  async function pickIn(on: boolean) {
    const set = vi.fn()
    const wrapper = ({ children }: { children: ReactNode }) => createElement(WritingModeProvider, { value: { on, set } }, children)
    const { result } = renderHook(() => useAddFieldTo(), { wrapper })
    await act(() => result.current('b1', 'p1', { collapseKey: null, placementId: undefined }))
    return set
  }

  it('ends writing mode, which draws no fields, and sends the caret to the field', async () => {
    const set = await pickIn(true)
    expect(set).toHaveBeenCalledExactlyOnceWith(false)
    expect(requestFocus).toHaveBeenCalledOnce()
  })

  it('leaves the mode alone when the window is out of it', async () => {
    const set = await pickIn(false)
    expect(set).not.toHaveBeenCalled()
    expect(requestFocus).toHaveBeenCalledOnce()
  })
})
