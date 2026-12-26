// A value's node its field stops holding, across two computers (backlog
// #2016). A node the files write nowhere, once its field lets it go, stays in
// the index for the session's undo, and in the shared record with it. The
// next open drops it from both (`values-left.test.ts`). A rebuild builds a
// fresh index, which no trigger watched: it names for the record what the
// index before it held that the new one lacks (`droppedBy`, `nameDropped`,
// #2031), as the session's rebuilds do. Before, the record kept such a node,
// in no file, no trash and no index, and every computer's record with it.
//
// Each case does one gesture (`test-support/values-left.ts`) on `a`, which
// writes the files, and `b` takes it. Then `a` builds its index again from
// the files it saved, and `b` takes what that changed of the record.

import { describe, expect, it } from 'vitest'
import { exchange, indexHolds, rebuiltFrom, recordsOnly, same, savedTexts, settled, withDevices } from '../../../test-support/devices.js'
import { VALUE_GESTURES } from '../../../test-support/values-left.js'
import { DIRECTOR, PERSON, STEP } from '../../../test-support/writer-workspace.js'

describe("a value's node its field stops holding, across two computers (#2016)", () => {
  for (const { what, trashed, run } of VALUE_GESTURES) {
    it(`${what}: a rebuild leaves no record of it that the index lacks, on either computer`, async () => {
      await withDevices(
        (a, b) => {
          const node = run(a.ctx, { row: STEP, field: DIRECTOR, picked: PERSON })
          settled(a)
          exchange([a, b])
          same(a, b, 'after the gesture')
          rebuiltFrom(a, savedTexts(a))
          exchange([a, b])
          for (const d of [a, b]) {
            const label = d === a ? 'a' : 'b'
            expect(recordsOnly(d), label).toEqual([])
            expect(indexHolds(d, node), `${label}: the node`).toBe(trashed)
          }
        },
        [true, false],
      )
    }, 120_000)
  }
})
