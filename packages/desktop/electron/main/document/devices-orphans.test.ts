// A row made on one computer under a row the other takes away for good
// (backlog #1875). The undo of a paste takes the rows it made away for good,
// and the merge then holds the row made under one of them with no place: the
// list it stood in belongs to a row gone. The files write a row only at a
// place, so the computer that writes them saved them without it, and a load
// of its files read otherwise than its index: the devices join walk found a
// clipping that way. Such a row goes to the Trash, filed in the Library, which
// gives it a heading in the Trash's file (`stranded.ts`): the user's answer of
// 2026-12-24 (#1956). It went live into the Library until then. An undo's
// taking away and a delete for good leave the same document behind.

import { describe, expect, it } from 'vitest'
import { LIBRARY_BLOCK_ID } from '@aleph/shared'
import { createBlock } from '../services/block-edits.js'
import { clipPassage } from '../services/clippings.js'
import { pasteRows, undoPasteRows } from '../services/paste-rows.js'
import { positionAfterLast } from '../services/positions.js'
import { PROJECT } from '../../../test-support/writer-workspace.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

/** The rows `b` makes under the pasted row: a clipping from a PDF, as the walk made it, and a row typed. */
const MADE = {
  'a clipping': (d: Device, host: string) => clipPassage(d.ctx, host, 'A passage worth keeping', '(2 . 0.5)', 'assets/paper.pdf').block.id,
  'a row': (d: Device, host: string) => createBlock(d.ctx, 'A row typed under it', null, host, positionAfterLast(d.ctx.db, host)).block.id,
} as const

/** Where `id` stands on `d`, and whether it is in the trash. */
const standing = (d: Device, id: string) => ({
  places: d.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY rowid').pluck().all(id),
  trashed: d.ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined,
})

describe('a row made on one computer under a row the other takes away for good', () => {
  for (const [what, make] of Object.entries(MADE)) {
    for (const writer of ['a', 'b'] as const) {
      it(`${what} is in the Trash on both, filed in the Library, and the files hold it, ${writer} writing them`, async () => {
        await withDevices(
          (a, b) => {
            const { receipt } = pasteRows(a.ctx, { target: { kind: 'end', parentId: PROJECT }, payload: null, text: '- A pasted row' })
            settled(a)
            exchange([a, b])
            const host = a.ctx.db.prepare("SELECT id FROM blocks WHERE content = 'A pasted row'").pluck().get() as string
            const made = make(b, host)
            settled(b)
            undoPasteRows(a.ctx, receipt)
            settled(a)
            exchange([a, b])
            same(a, b, 'after')
            for (const d of [a, b]) {
              expect(d.ctx.db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(host), 'the pasted row, gone').toBeUndefined()
              expect(standing(d, made)).toEqual({ places: [LIBRARY_BLOCK_ID], trashed: true })
              expect(loadsAsSaved(d.ctx.db)).toEqual([])
            }
          },
          writer === 'a' ? [true, false] : [false, true],
        )
      }, 120_000)
    }
  }
})
