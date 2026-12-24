// Whether a replay's landing lets the rows travel (U4, drift 5; motion rule
// 2, D125): a filter's undo and redo put the rows in place, as setting it
// did, and a sort's, like any other step's, lets them travel. Kept apart
// from `history-store.test.ts`, which is at its length's limit.

import { NO_VIEW } from '@aleph/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { recordingService } from '../../../test-support/recording-service.js'
import { historyStore } from './history-store.js'

beforeEach(() => {
  historyStore.clear()
  historyStore.setRawService(recordingService().service)
})

describe('historyStore', () => {
  it('replays a filter in place and a sort with travel, as they were set (motion rule 2, D125)', async () => {
    const travels: Array<boolean | undefined> = []
    historyStore.setBump((_topics, afterNotify, options) => {
      travels.push(options?.travel)
      afterNotify?.()
    })
    const where = { filter: { kind: 'all' as const, children: [{ kind: 'text' as const, text: 'budget' }] } }
    historyStore.recordStep('view', [{ kind: 'setBlockView', blockId: 'w', before: NO_VIEW, after: { ...NO_VIEW, where } }], 'w')
    await historyStore.undo()
    await historyStore.redo()
    historyStore.recordStep(
      'view',
      [{ kind: 'setBlockView', blockId: 'w', before: NO_VIEW, after: { ...NO_VIEW, sort: { by: 'text', propertyId: null, desc: false } } }],
      'w',
    )
    await historyStore.undo()
    // Any other step lets its rows travel, as its edit did.
    historyStore.recordStep('type', [{ kind: 'updateBlock', blockId: 'w', before: 'a', after: 'b', beforeKind: null, afterKind: null }], 'w')
    await historyStore.undo()
    expect(travels).toEqual([false, false, true, true])
    historyStore.setBump((_topics, afterNotify) => afterNotify?.())
  })
})
