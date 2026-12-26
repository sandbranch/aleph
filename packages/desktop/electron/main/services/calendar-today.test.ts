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
import { dateInPlace, findDate, getOrCreateDate, getOrCreateToday, peekToday } from './calendar-dates.js'
import { DAYS_BLOCK_ID, HOME_BLOCK_ID, dayBlockId, monthBlockId, present, yearBlockId, zonedInstant } from '@aleph/shared'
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

// Another computer's writes can name a year, month or day this index holds no row of: the document keeps no
// record of a date the files leave out, and its id holds its date. The document's applier makes it from that
// (backlog #2073, `document/devices-empty-index.test.ts`).
describe('a date made from its id, for what another computer wrote (#2073)', () => {
  /** The headings under `parent`, in order, with the id of each. */
  const under = (ctx: Ctx, parent: string) =>
    ctx.db.prepare('SELECT b.id, b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').all(parent)
  const trashed = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT root_id FROM trash WHERE block_id = ?').get(id) as { root_id: string | null } | undefined
  /** A block's row with no place, as a read writes a record before the list that places it. */
  const rowAlone = (ctx: Ctx, id: string, content: string) =>
    ctx.db.prepare('INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, 0, 0)').run(id, content)

  it('makes a day with its year and its month, each under the id its date gives', () => {
    withCtx(ctx => {
      expect(dateInPlace(ctx.db, dayBlockId(2027, 3, 14))).toBe(true)
      expect(findDate(ctx, 2027, 3, 14)).toEqual({ yearId: yearBlockId(2027), monthId: monthBlockId(2027, 3), dayId: dayBlockId(2027, 3, 14) })
      // A month alone, and a year alone, as a trash row names them.
      expect(dateInPlace(ctx.db, monthBlockId(2027, 5))).toBe(true)
      expect(dateInPlace(ctx.db, yearBlockId(2029))).toBe(true)
      expect(under(ctx, DAYS_BLOCK_ID)).toEqual([
        { id: yearBlockId(2027), content: '2027' },
        { id: yearBlockId(2029), content: '2029' },
      ])
      expect(under(ctx, yearBlockId(2027))).toEqual([
        { id: monthBlockId(2027, 3), content: '2027-03 March' },
        { id: monthBlockId(2027, 5), content: '2027-05 May' },
      ])
    })
  })

  it('places a year and a month whose rows stand in no place yet, and makes neither a second time', () => {
    withCtx(ctx => {
      rowAlone(ctx, yearBlockId(2027), '2027')
      rowAlone(ctx, monthBlockId(2027, 3), '2027-03 March')
      expect(dateInPlace(ctx.db, dayBlockId(2027, 3, 14))).toBe(true)
      expect(under(ctx, DAYS_BLOCK_ID)).toEqual([{ id: yearBlockId(2027), content: '2027' }])
      expect(under(ctx, yearBlockId(2027))).toEqual([{ id: monthBlockId(2027, 3), content: '2027-03 March' }])
      expect(under(ctx, monthBlockId(2027, 3))).toEqual([{ id: dayBlockId(2027, 3, 14), content: '2027-03-14 Sunday' }])
      expect(ctx.db.prepare('SELECT count(*) FROM blocks WHERE content IN (?, ?)').pluck().get('2027', '2027-03 March')).toBe(2)
    })
  })

  it('leaves a month in the Trash there, and makes the day under it', () => {
    withCtx(ctx => {
      const march = getOrCreateDate(ctx, 2027, 3, 14)
      ctx.db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, ?)').run(march.monthId, Date.UTC(2027, 2, 14, 10))
      settleTrashHeld(ctx.db)
      expect(dateInPlace(ctx.db, dayBlockId(2027, 3, 20))).toBe(true)
      expect(trashed(ctx, march.monthId)).toEqual({ root_id: null })
      expect(under(ctx, march.monthId)).toEqual([
        { id: march.dayId, content: '2027-03-14 Sunday' },
        { id: dayBlockId(2027, 3, 20), content: '2027-03-20 Saturday' },
      ])
      expect(under(ctx, march.yearId)).toEqual([{ id: march.monthId, content: '2027-03 March' }])
    })
  })

  it('leaves a date the index holds as it stands, in the Trash too', () => {
    withCtx(ctx => {
      const day = getOrCreateDate(ctx, 2027, 3, 14)
      createBlock(ctx, 'a row', null, day.dayId, 'a0')
      trashBlock(ctx, day.dayId)
      const before = ctx.db.prepare('SELECT * FROM placements ORDER BY id').all()
      expect(dateInPlace(ctx.db, day.dayId)).toBe(true)
      expect(trashed(ctx, day.dayId)).toEqual({ root_id: null })
      expect(ctx.db.prepare('SELECT * FROM placements ORDER BY id').all()).toEqual(before)
    })
  })

  it('makes nothing for an id that holds no date, for a date no calendar holds, or for a date another id holds here', () => {
    withCtx(ctx => {
      const count = () => ctx.db.prepare('SELECT count(*) FROM blocks').pluck().get()
      const blocks = count()
      expect(dateInPlace(ctx.db, HOME_BLOCK_ID)).toBe(false)
      expect(dateInPlace(ctx.db, '5f0c2d1e-0000-4000-a000-000000000001')).toBe(false)
      expect(dateInPlace(ctx.db, dayBlockId(2027, 2, 30))).toBe(false)
      expect(count()).toBe(blocks)
      // A month made before ids held their dates (EA13): the day goes under it, and no second March is made.
      const year = getOrCreateDate(ctx, 2027, 5, 2).yearId
      const march = '5f0c2d1e-0000-4000-a000-000000000002'
      rowAlone(ctx, march, '2027-03 March')
      ctx.db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, 0)').run('5f0c2d1e-0000-4000-a000-000000000003', march, year, 'Zz')
      expect(dateInPlace(ctx.db, monthBlockId(2027, 3))).toBe(false)
      expect(dateInPlace(ctx.db, dayBlockId(2027, 3, 14))).toBe(true)
      expect(under(ctx, year)).toEqual([
        { id: march, content: '2027-03 March' },
        { id: monthBlockId(2027, 5), content: '2027-05 May' },
      ])
      expect(under(ctx, march)).toEqual([{ id: dayBlockId(2027, 3, 14), content: '2027-03-14 Sunday' }])
    })
  })
})
