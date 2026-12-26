// A row typed in again while a take lands (backlog #110, docs/plans/lost-text-typed-since.md):
// a landing settles the texts both computers edited in its tail, after the
// part that wrote the other computer's text into the row. A text typed in
// that row between the two is the newest edit of all, and stands; this
// computer's earlier text goes beside it as a copy.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOME_BLOCK_ID } from '@aleph/shared'
import { createBlock, updateBlock } from '../services/block-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { importAsJob } from '../../../test-support/take-job.js'
import { exchange, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

/** The peers the two computers write as: on one edit each, the larger's wins Loro's merge. */
const WINS = 2n ** 62n
const LOSES = 7n

const textOf = (d: Device, id: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
const rowsWith = (d: Device, text: string) => d.ctx.db.prepare('SELECT count(*) FROM blocks WHERE content = ?').pluck().get(text) as number

/** `id`'s text set on `d` at `minute` past noon, the clock and the times alike. */
function typeAt(d: Device, id: string, text: string, minute: number): void {
  d.clock.now = Date.UTC(2026, 10, 5, 12, minute)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(d.clock.now)
  updateBlock(d.ctx, id, text, null)
  vi.useRealTimers()
}

/** b's import of what waits, as the jobs process runs it, and its landing begun. */
function beginTake(b: Device): void {
  expect(importAsJob(b)).toBe(true)
  expect(b.doc.beginTakeApply()).toBe(true)
}

describe('a row typed in again while a take lands (#110)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the newest typing, and this computer’s earlier text beside it as a copy', async () => {
    await withDevices((a, b) => {
      a.doc.store.forget(WINS)
      b.doc.store.forget(LOSES)
      const row = createBlock(a.ctx, 'Ana', null, HOME_BLOCK_ID, positionAfterLast(a.ctx.db, HOME_BLOCK_ID)).block.id
      settled(a)
      exchange([a, b])

      // a's edit is the earlier and wins the merge; b's is the later.
      typeAt(a, row, 'Ana, edited on a', 5)
      settled(a)
      typeAt(b, row, 'Ana, edited on b', 9)
      settled(b)

      // b lands a's change a unit at a time, up to the part that writes the row.
      beginTake(b)
      let done = false
      while (!done && textOf(b, row) !== 'Ana, edited on a') done = b.doc.takeStep(1, 0).done
      expect(textOf(b, row)).toBe('Ana, edited on a')

      // Typed on b before the landing's tail.
      typeAt(b, row, 'Ana, typed during the landing', 12)
      b.doc.changed()
      while (!done) done = b.doc.takeStep(1, 0).done
      settled(b)
      expect(textOf(b, row)).toBe('Ana, typed during the landing')

      exchange([a, b])
      same(a, b, 'after')
      for (const d of [a, b]) {
        expect(textOf(d, row)).toBe('Ana, typed during the landing')
        expect(rowsWith(d, 'Ana, edited on b')).toBe(1)
        expect(rowsWith(d, 'Ana, typed during the landing')).toBe(1)
      }
    })
  }, 300_000)
})
