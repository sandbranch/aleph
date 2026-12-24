// Today is the day on the user's clock. It used to be the UTC date, so near
// midnight the Today button opened the day before or after the one its title
// named. Two moments, just after midnight and just before, catch that drift
// at any offset from UTC.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { getOrCreateDate, getOrCreateToday, peekToday } from './calendar-dates.js'
import { dayBlockId, monthBlockId, present, yearBlockId, zonedInstant } from '@aleph/shared'
import { renderFolder, renderWorkspace } from '../org-sync/sync.js'
import { readIndexZone } from '../org-file-state.js'
import { createBlock } from './block-edits.js'
import { trashBlock } from './trash.js'
import { settleTrashHeld } from './trash-held.js'
import type { Ctx } from './context.js'
import { withIndex } from '../../../test-support/with-index.js'

const STAMP = '[2026-09-28 Mon 09:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:END:\n`

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  return withIndex(SOURCE, fn)
}

const contentOf = (ctx: Ctx, id: string) =>
  ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id)

const was = process.env.TZ
afterEach(() => {
  vi.useRealTimers()
  if (was === undefined) delete process.env.TZ
  else process.env.TZ = was
})

describe("today's node", () => {
  // Each moment in a zone where the local date and UTC's differ there, east of UTC just after midnight and west of it
  // just before, checked first: on a computer in UTC, the cloud's among them, the two dates agreed and the case held
  // nothing (MA7, docs/test-audit.md).
  it.each([
    ['just after midnight', 'Asia/Kathmandu', 0],
    ['just before midnight', 'America/New_York', 23],
  ])('is the local date %s', (_, zone, hour) => {
    process.env.TZ = zone
    const at = new Date(2026, 9, 7, hour, 30)
    expect({ local: at.getDate(), utc: at.getUTCDate() }).toEqual({ local: 7, utc: hour === 0 ? 6 : 8 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at)
    withCtx(ctx => {
      expect(peekToday(ctx)).toBeNull()
      const path = getOrCreateToday(ctx)
      expect(contentOf(ctx, path.yearId)).toBe('2026')
      expect(contentOf(ctx, path.monthId)).toBe('2026-10 October')
      expect(contentOf(ctx, path.dayId)).toBe('2026-10-07 Wednesday')
      expect(peekToday(ctx)).toEqual(path)
    })
  })
})

describe('a year by its date (EA12c)', () => {
  it('takes its id from its date', () => {
    withCtx(ctx => {
      expect(getOrCreateDate(ctx, 2027, 3, 14).yearId).toBe(yearBlockId(2027))
    })
  })

  it('comes back out of the trash for a new day, its months staying there', () => {
    withCtx(ctx => {
      const march = getOrCreateDate(ctx, 2027, 3, 14)
      // No service trashes a year (#1871): one reaches the Trash only from
      // outside them, a trash file an older Aleph or another computer wrote.
      // Put there as a load puts it: its row in the trash, its months held.
      ctx.db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, ?)').run(march.yearId, Date.UTC(2027, 2, 14, 10))
      settleTrashHeld(ctx.db)
      const trashed = (id: string) => ctx.db.prepare('SELECT root_id FROM trash WHERE block_id = ?').get(id) as { root_id: string | null } | undefined
      expect(trashed(march.monthId)).toEqual({ root_id: march.yearId })

      const may = getOrCreateDate(ctx, 2027, 5, 2)
      expect(may.yearId).toBe(yearBlockId(2027))
      expect(trashed(may.yearId)).toBeUndefined()
      expect(trashed(march.monthId)).toEqual({ root_id: null })
      expect(trashed(march.dayId)).toEqual({ root_id: march.monthId })
      expect(trashed(may.monthId)).toBeUndefined()
      expect(peekToday(ctx)).toBeNull()
    })
  })
})

describe('a month and a day by their date (EA13)', () => {
  it('take their ids from their date, made at its midnight', () => {
    withCtx(ctx => {
      const path = getOrCreateDate(ctx, 2027, 3, 14)
      expect(path.monthId).toBe(monthBlockId(2027, 3))
      expect(path.dayId).toBe(dayBlockId(2027, 3, 14))
      const zone = readIndexZone(ctx.db)
      const times = (id: string) => ctx.db.prepare('SELECT created_at, updated_at FROM blocks WHERE id = ?').get(id)
      expect(times(path.monthId)).toEqual({ created_at: zonedInstant(2027, 3, 1, 0, 0, zone), updated_at: zonedInstant(2027, 3, 1, 0, 0, zone) })
      expect(times(path.dayId)).toEqual({ created_at: zonedInstant(2027, 3, 14, 0, 0, zone), updated_at: zonedInstant(2027, 3, 14, 0, 0, zone) })
    })
  })

  it('write their id alone, their date being their time (leaner files)', () => {
    withCtx(ctx => {
      const path = getOrCreateDate(ctx, 2027, 3, 14)
      createBlock(ctx, 'a row', null, path.dayId, 'a0')
      const month = present(renderFolder(ctx.db).files.get('calendar/2027-03.org'))
      expect(month).toContain(`:PROPERTIES:\n:ID: ${path.monthId}\n:END:\n#+title: 2027-03 March\n`)
      expect(month).toContain(`* 2027-03-14 Sunday\n:PROPERTIES:\n:ID: ${path.dayId}\n:END:\n`)
    })
  })

  it('load back at their midnight from the file a save writes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-today-'))
    try {
      withCtx(ctx => {
        const path = getOrCreateDate(ctx, 2027, 3, 14)
        createBlock(ctx, 'a row', null, path.dayId, 'a0')
        const fresh = openDatabase(dir)
        try {
          loadWorkspace(fresh, renderWorkspace(ctx.db).text, { zone: readIndexZone(ctx.db) })
          const times = (db: typeof fresh, id: string) => db.prepare('SELECT created_at, updated_at FROM blocks WHERE id = ?').get(id)
          expect(times(fresh, path.dayId)).toEqual(times(ctx.db, path.dayId))
          expect(times(fresh, path.monthId)).toEqual(times(ctx.db, path.monthId))
        } finally {
          fresh.close()
        }
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("load with their date's id when the file gives them none", () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-today-'))
    try {
      const db = openDatabase(dir)
      try {
        loadWorkspace(db, `${SOURCE}*** 2027\n**** 2027-03 March\n***** 2027-03-14 Sunday\n****** a row\n`)
        const ids = db.prepare('SELECT id FROM blocks WHERE content IN (?, ?)').pluck().all('2027-03 March', '2027-03-14 Sunday')
        expect(ids.sort()).toEqual([dayBlockId(2027, 3, 14), monthBlockId(2027, 3)].sort())
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('comes back out of the trash for its date, its rows staying there', () => {
    withCtx(ctx => {
      const day = getOrCreateDate(ctx, 2027, 3, 14)
      const row = createBlock(ctx, 'a row', null, day.dayId, 'a0').block.id
      trashBlock(ctx, day.dayId)
      const trashed = (id: string) => ctx.db.prepare('SELECT root_id FROM trash WHERE block_id = ?').get(id) as { root_id: string | null } | undefined
      expect(trashed(row)).toEqual({ root_id: day.dayId })

      expect(getOrCreateDate(ctx, 2027, 3, 14)).toEqual(day)
      expect(trashed(day.dayId)).toBeUndefined()
      expect(trashed(row)).toEqual({ root_id: null })
    })
  })
})
