// A date written twice in the Calendar across two devices (backlog #1635): the computer that reads the edit joins the two headings, and the
// other takes the joined day by its log. No date stands twice on either, and both hold what their files load.
import { describe, expect, it } from 'vitest'
import { DAYS_BLOCK_ID } from '@aleph/org'
import { dayBlockId } from '@aleph/shared'
import { createBlock } from '../services/block-edits.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import { positionAfterLast } from '../services/positions.js'
import { loadBroadcast } from '../org-sync/load-files.js'
import { reloadByHeading } from '../org-sync/reload-plan.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

const rowsOf = (d: Device, parent: string) =>
  d.ctx.db
    .prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position, p.rowid')
    .pluck()
    .all(parent) as string[]

/** A row in a day of 2026 on `d`, a minute after its last write. */
function written(d: Device, month: number, day: number, text: string): void {
  d.clock.now += 60_000
  const { dayId } = getOrCreateDate(d.ctx, 2026, month, day)
  createBlock(d.ctx, text, null, dayId, positionAfterLast(d.ctx.db, dayId))
  settled(d)
}

/** The year typed again under the Calendar on `d`, outside Aleph, a day of October in it, and the reload that reads it. */
function typedAgain(d: Device): void {
  d.clock.now += 60_000
  const saved = renderWorkspace(d.ctx.db)
  const before = { text: saved.text, trash: renderTrash(d.ctx.db, saved.written).text }
  const lines = before.text.split('\n')
  const calendar = lines.findIndex((l) => l === `:ID: ${DAYS_BLOCK_ID}`)
  let end = calendar
  while (end < lines.length && !/^\*{1,2} /u.test(lines[end] ?? '')) end++
  lines.splice(end, 0, '*** 2026', '**** 2026-10 October', '***** 2026-10-01 Thursday', '****** Typed in Emacs')
  const after = { text: lines.join('\n').replace(/\n*$/u, '\n'), trash: before.trash }
  expect(reloadByHeading(d.ctx.db, before, after, { syncTagTemplate: loadBroadcast, now: d.clock.now }).ok).toBe(true)
  settled(d)
}

describe('a date typed twice outside Aleph, across two devices (#1635)', () => {
  it('is one day on both, with the rows of both headings', async () => {
    await withDevices((a, b) => {
      written(a, 10, 1, 'Typed in Aleph')
      exchange([a, b])
      typedAgain(a)
      // The other computer writes in the same day before it hears of it.
      written(b, 10, 1, 'Typed on the other computer')
      exchange([a, b])
      const day = dayBlockId(2026, 10, 1)
      for (const d of [a, b]) {
        expect([...rowsOf(d, day)].sort()).toEqual(['Typed in Aleph', 'Typed in Emacs', 'Typed on the other computer'])
        expect(rowsOf(d, DAYS_BLOCK_ID)).toEqual(['2026'])
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
      same(a, b, 'after the year typed again')
    })
  })
})
