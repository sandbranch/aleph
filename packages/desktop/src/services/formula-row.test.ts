// A formula made or unmade the main process's way (FX2, `kindWithText`): one
// write of the row's kind and its text, and one undo step. The step holds what
// the write's labels changed (backlog #1730), from the edit's answer as a text
// made at the key keeps it (#1837), so its undo puts back a label of your own
// that the formula's name made follow it.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FORMULA_KIND, type RelabelReceipt } from '@aleph/shared'
import { historyStore } from './history/index.js'
import { formulaFromTyped, MAKE_FORMULA, MAKE_PLAIN_TEXT, unmakeFormula } from './formula-row.js'

const raw = vi.hoisted(() => ({ applyOutlineEdit: vi.fn(), takeRelabelReceipt: vi.fn() }))
vi.mock('./local-data-service.js', async (actual) => ({ ...(await actual<typeof import('./local-data-service.js')>()), rawLocalDataService: raw }))

const RECEIPT: RelabelReceipt = { blockId: 'f', content: 'Rate =1+2', texts: [], values: [{ id: 'v', before: 'Rate', after: '' }], trails: [], names: null }

describe('a formula made or unmade the main process’s way', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    raw.applyOutlineEdit.mockReset().mockResolvedValue({ receipts: [] })
    raw.takeRelabelReceipt.mockReset()
  })

  it('keeps in its step what the write’s labels changed, from the edit’s answer', async () => {
    raw.applyOutlineEdit.mockResolvedValue({ receipts: [RECEIPT] })
    const recordStep = vi.spyOn(historyStore, 'recordStep').mockReturnValue(null)
    await formulaFromTyped('f', 'Rate =1+2', 'Rate =1+2')
    expect(raw.takeRelabelReceipt).not.toHaveBeenCalled()
    expect(recordStep).toHaveBeenCalledWith(
      MAKE_FORMULA,
      [{ kind: 'updateBlock', blockId: 'f', before: 'Rate =1+2', after: 'Rate =1+2', beforeKind: null, afterKind: FORMULA_KIND, labels: [RECEIPT] }],
      'f',
      undefined,
    )
  })

  it('keeps an empty list when the labels changed nothing', async () => {
    raw.applyOutlineEdit.mockResolvedValue({ receipts: [null] })
    const recordStep = vi.spyOn(historyStore, 'recordStep').mockReturnValue(null)
    await unmakeFormula('f', { before: 'Rate=', after: 'Rate' }, 5)
    expect(recordStep).toHaveBeenCalledWith(
      MAKE_PLAIN_TEXT,
      [{ kind: 'updateBlock', blockId: 'f', before: 'Rate=', after: 'Rate', beforeKind: FORMULA_KIND, afterKind: null, labels: [] }],
      'f',
      5,
    )
  })
})
