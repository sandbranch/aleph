// A row moved under a row the other computer deletes (backlog #2001). A clone
// under the moved row stands in two places, the moved row and Home, so the
// Library files it. Once the moved row hangs under a row in the Trash, the
// clone's place under it is dead, and a load of the files leaves it out of
// the Library, its one live place being Home. The take that brings the move
// refiles the rows under a moved row, as it refiles those under a row it puts
// in the Trash or takes out, so the index agrees with a load. `movePlacement`
// does the same on one computer.

import { describe, expect, it } from 'vitest'
import { LIBRARY_BLOCK_ID } from '@aleph/shared'
import { createBlock } from '../services/block-edits.js'
import { createPlacement, movePlacement } from '../services/placement-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { trashBlock } from '../services/trash.js'
import { settleTrashHeld } from '../services/trash-held.js'
import { HOME, placementOf } from '../../../test-support/writer-workspace.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

/** Whether the Library files `id` on `d`. */
const filed = (d: Device, id: string): boolean =>
  d.ctx.db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(id, LIBRARY_BLOCK_ID) !== undefined

/** A row under Home holding a clone of a row Home holds too: the clone, filed in the Library, and its holder. */
function rowHoldingAClone(d: Device): { holder: string; clone: string } {
  const holder = createBlock(d.ctx, 'A row holding a clone', null, HOME, positionAfterLast(d.ctx.db, HOME)).block.id
  const clone = createBlock(d.ctx, 'A row in two places', null, HOME, positionAfterLast(d.ctx.db, HOME)).block.id
  createPlacement(d.ctx, clone, holder, positionAfterLast(d.ctx.db, holder))
  return { holder, clone }
}

describe('a row holding a clone, moved under a row the other computer deletes', () => {
  for (const writer of ['a', 'b'] as const) {
    it(`takes the clone out of the Library, as a load does, ${writer} writing the files`, async () => {
      await withDevices(
        (a, b) => {
          const { holder, clone } = rowHoldingAClone(a)
          const deleted = createBlock(a.ctx, 'A row to delete', null, HOME, positionAfterLast(a.ctx.db, HOME)).block.id
          settled(a)
          exchange([a, b])
          expect(filed(b, clone)).toBe(true)
          movePlacement(a.ctx, placementOf(a.ctx.db, holder, HOME), deleted, positionAfterLast(a.ctx.db, deleted))
          settled(a)
          trashBlock(b.ctx, deleted)
          settled(b)
          exchange([a, b])
          same(a, b, 'after')
          for (const d of [a, b]) {
            const label = d === a ? 'a' : 'b'
            expect(loadsAsSaved(d.ctx.db), label).toEqual([])
            expect(filed(d, clone), label).toBe(false)
          }
        },
        writer === 'a' ? [true, false] : [false, true],
      )
    }, 120_000)
  }
})

describe('a row holding a clone, moved under a row in the Trash on one computer', () => {
  it('takes the clone out of the Library, as a load of the saved files does', async () => {
    await withDevices((a) => {
      const { holder, clone } = rowHoldingAClone(a)
      const deleted = createBlock(a.ctx, 'A row to delete', null, HOME, positionAfterLast(a.ctx.db, HOME)).block.id
      trashBlock(a.ctx, deleted)
      settled(a)
      expect(filed(a, clone)).toBe(true)
      movePlacement(a.ctx, placementOf(a.ctx.db, holder, HOME), deleted, positionAfterLast(a.ctx.db, deleted))
      settleTrashHeld(a.ctx.db)
      settled(a)
      expect(loadsAsSaved(a.ctx.db)).toEqual([])
      expect(filed(a, clone)).toBe(false)
    })
  }, 120_000)
})
