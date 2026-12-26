// The labels a typed rename defers go once, at the edit's end, and so do the
// labels an undo left waiting (backlog #1854), whichever row's edit ends: the
// undo of Enter's split takes the new row away, and its end settles the row
// the typing was in.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { RelabelReceipt } from '@aleph/shared'
import { labelsWaitAgain, takeWaitingLabels } from '../lib/labels-waiting.js'
import { useDeferredLabels } from './useDeferredLabels.js'

const { settleLabels, attachRelabel } = vi.hoisted(() => ({
  settleLabels: vi.fn<(id: string) => Promise<RelabelReceipt | null>>(),
  attachRelabel: vi.fn<(id: string, content: string, receipt: RelabelReceipt | null) => void>(),
}))

vi.mock('../services/local-data-service.js', () => ({ rawLocalDataService: { settleLabels } }))
vi.mock('../services/history/index.js', () => ({ attachRelabel }))

afterEach(() => {
  takeWaitingLabels()
  settleLabels.mockReset()
  attachRelabel.mockReset()
})

const receipt = (blockId: string, content: string): RelabelReceipt => ({ blockId, content, texts: [], values: [], trails: [], names: null })

/** The hook on the row `blockId`, reading `text`. */
function rowOf(blockId: string, text: string) {
  const el = document.createElement('div')
  el.textContent = text
  return renderHook(() => useDeferredLabels(blockId, { current: el })).result.current
}
const endOf = (row: ReturnType<typeof rowOf>) =>
  act(async () => {
    row.settleLabels()
    await Promise.resolve()
  })

describe('the end of an edit', () => {
  it('settles nothing when no typing deferred a label', async () => {
    await endOf(rowOf('price', 'Price'))
    expect(settleLabels).not.toHaveBeenCalled()
  })

  it('settles the row’s own labels once, and hands the step what they changed', async () => {
    settleLabels.mockResolvedValue(null)
    const row = rowOf('price', 'Rate card')
    row.labelsDeferred.current = true
    await endOf(row)
    await endOf(row)
    expect(settleLabels.mock.calls).toEqual([['price']])
    expect(attachRelabel.mock.calls).toEqual([['price', 'Rate card', null]])
  })

  it('settles the labels an undo left waiting on another row, once, for the step that wrote that name', async () => {
    const changed = receipt('price', 'Rate card')
    settleLabels.mockResolvedValue(changed)
    labelsWaitAgain('price')
    const tail = rowOf('tail', '')
    await endOf(tail)
    await endOf(tail)
    expect(settleLabels.mock.calls).toEqual([['price']])
    expect(attachRelabel.mock.calls).toEqual([['price', 'Rate card', changed]])
  })

  it('gives no step a change when another row’s labels moved nothing', async () => {
    settleLabels.mockResolvedValue(null)
    labelsWaitAgain('price')
    await endOf(rowOf('tail', ''))
    expect(attachRelabel).not.toHaveBeenCalled()
  })
})
