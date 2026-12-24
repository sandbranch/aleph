// A value written as its own line that one computer gives a row (backlog
// #1930). A value's block whose line says everything it holds is the
// document's value alone: the file names no id for it, and each computer's
// load makes its own. One a row links to is a record, which both computers
// hold by one id, and it goes back to being a line when the link goes, since
// a link files no such node in the Library. Given a row on one computer, the
// take on the other wrote it as a record, then took it away as its holder's
// old line while it wrote the holder's field, its row not landed yet. Its
// place in the Library then failed the foreign key, and no take landed after it.

import { describe, expect, it } from 'vitest'
import { LIBRARY_BLOCK_ID } from '@aleph/shared'
import { updateBlock } from '../services/block-edits.js'
import { createPlacement } from '../services/placement-edits.js'
import { FILM, HOME, PERSON, STEP, valueBlockOf } from '../../../test-support/writer-workspace.js'
import { exchange, same, settled, withDevices } from '../../../test-support/devices.js'

describe('a value written as its own line, given a row on one computer', () => {
  it('lands on the other once a link named its block and let it go', async () => {
    await withDevices((a, b) => {
      const cross = (label: string) => {
        a.clock.now += 60_000
        settled(a)
        exchange([a, b])
        same(a, b, label)
      }
      const director = valueBlockOf(a.ctx.db, FILM)
      updateBlock(a.ctx, director, `Shot by [[id:${PERSON}][Ana]]`, null)
      cross('its own line')
      updateBlock(a.ctx, STEP, `See [[id:${director}][the director]]`, null)
      cross('linked to: a record on both')
      updateBlock(a.ctx, STEP, 'A step', null)
      cross('the link gone: its own line again')
      createPlacement(a.ctx, director, HOME, 'zz')
      cross('given a row')
      // A row and a field are two places, so the Library files it, on both.
      const places = b.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY parent_id').pluck().all(director)
      expect(places).toEqual([HOME, LIBRARY_BLOCK_ID].sort())
    })
  })
})
