// A row both computers bring back from the Trash at once (#2019,
// docs/plans/returning-files.md, step 4). A returning file puts a trashed row
// back through Restore on the computer that writes the files, and the other
// computer can put the same row back before the two exchange: the row has
// one id, so it stands once under its parent on both.

import { describe, expect, it } from 'vitest'
import { HOME_BLOCK_ID, bucketOf } from '@aleph/shared'
import { createBlock } from '../services/block-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import { listIn } from './doc-read.js'
import { exchange, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

const placesUnder = (d: Device, id: string, parent: string): number =>
  d.ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(id, parent) as number
const inTrash = (d: Device, id: string): boolean => d.ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined

describe('a row put back on both computers at once', () => {
  it('a row both computers bring back from the Trash at once stands once under its parent on both', async () => {
    await withDevices(async (a, b) => {
      const id = createBlock(a.ctx, 'Call the plumber', null, HOME_BLOCK_ID, positionAfterLast(a.ctx.db, HOME_BLOCK_ID)).block.id
      settled(a)
      exchange([a, b])
      trashBlock(a.ctx, id)
      settled(a)
      exchange([a, b])
      expect(inTrash(b, id)).toBe(true)

      restoreBlock(a.ctx, id)
      restoreBlock(b.ctx, id)
      settled(a)
      settled(b)
      exchange([a, b])

      same(a, b, 'both put the row back')
      for (const d of [a, b]) {
        expect(inTrash(d, id)).toBe(false)
        expect(placesUnder(d, id, HOME_BLOCK_ID)).toBe(1)
        const list = listIn(d.doc.store.doc(bucketOf(HOME_BLOCK_ID, d.doc.store.n)), HOME_BLOCK_ID)
        expect(list.filter((e) => e.b === id)).toHaveLength(1)
      }
    })
  })
})
