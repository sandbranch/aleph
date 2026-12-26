// The Calendar's dates: today's page and any date's, its year, month and day
// found among their siblings by the date each names, and made when missing
// (docs/plans/split-blocks.md, seam 3).

import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import {
  monthHeading,
  dayHeading,
  readYearHeading,
  readDayHeading,
  newBlockId,
  zonedInstant,
  yearBlockId,
  readMonthHeading,
  monthBlockId,
  dayBlockId,
  nowDate,
  calendarOrder,
  dateOfId,
  yearOfId,
  present,
  type CalendarPath,
  now as clockNow,
} from '@aleph/shared'
import { DAYS_BLOCK_ID } from '@aleph/org'
import { statement } from '../db/statements.js'
import { AppError, type Ctx } from './context.js'
import { findCalendarChild, calendarPosition } from './calendar-blocks.js'
import { settleCalendarTagsOf } from './calendar-tags.js'
import { settleTrashHeld } from './trash-held.js'
import { readIndexZone } from '../org-file-state.js'

// A year, a month and a day are headed as Org's datetree heads them, `2026`,
// `2026-09 September`, `2026-09-24 Thursday` (docs/plans/datetree-names.md).
// Each is found among its siblings by the date it names, so a day Emacs wrote
// in another language, or with a wrong weekday, is the day Aleph opens.

/** The year's, the month's and the day's headings for a date; a date that is none is a typed error. */
function calendarHeadings(year: number, month: number, day: number): [string, string, string] {
  const headings: [string, string, string] = [String(year), monthHeading(year, month), dayHeading(year, month, day)]
  if (readYearHeading(headings[0]) === null || readDayHeading(headings[2]) === null) {
    throw AppError.invalidInput(`not a calendar date: ${year}-${month}-${day}`)
  }
  return headings
}

export function getOrCreateToday(ctx: Ctx): CalendarPath {
  const [year, month, day] = localToday()
  return getOrCreateDate(ctx, year, month, day)
}

/**
 * Resolve today's day block id WITHOUT creating any calendar blocks.
 * Returns null whenever any of the year/month/day blocks doesn't already
 * exist — callers that just want to check "are we on today?" (e.g. the
 * sidebar's Today button) shouldn't trigger lazy creation as a side effect.
 */
export function peekToday(ctx: Ctx): CalendarPath | null {
  return findDate(ctx, ...localToday())
}

/** A date's year, month and day blocks, if all three exist; nothing is made. */
export function findDate(ctx: Ctx, year: number, month: number, day: number): CalendarPath | null {
  const { db } = ctx
  const [yearText, monthText, dayText] = calendarHeadings(year, month, day)

  const yearId = findCalendarChild(db, DAYS_BLOCK_ID, 1, yearText)
  if (yearId === null) {
    return null
  }
  const monthId = findCalendarChild(db, yearId, 2, monthText)
  if (monthId === null) {
    return null
  }
  const dayId = findCalendarChild(db, monthId, 3, dayText)
  if (dayId === null) {
    return null
  }
  return { dayId, monthId, yearId }
}

export function getOrCreateDate(ctx: Ctx, year: number, month: number, day: number): CalendarPath {
  // In a past version a day is found, never made: made there it was a page
  // nothing real holds, which a step through the history then landed on
  // with no way on, and Close couldn't open (2026-10-18).
  if (ctx.pastVersion === true) {
    const found = findDate(ctx, year, month, day)
    if (found === null) throw AppError.notFound(`${year}-${month}-${day}, not in this version`)
    return found
  }
  const now = clockNow()
  const [yearText, monthText, dayText] = calendarHeadings(year, month, day)

  const yearNode = findOrCreateCalendarChild(ctx.db, DAYS_BLOCK_ID, 1, yearText, now)
  const monthNode = findOrCreateCalendarChild(ctx.db, yearNode.id, 2, monthText, now)
  const dayNode = findOrCreateCalendarChild(ctx.db, monthNode.id, 3, dayText, now)

  // A day found asks for no save. Asked at every find, every open and every
  // visit to the Calendar wrote the whole file (E5, docs/efficiency-audit.md).
  if (yearNode.made || monthNode.made || dayNode.made) ctx.requestOrgSync()

  return { dayId: dayNode.id, monthId: monthNode.id, yearId: yearNode.id }
}

/**
 * Today as `[year, month, day]` on the user's clock (local time), the date
 * the day's title, the Today button and search's `today` read.
 */
function localToday(): [number, number, number] {
  const now = nowDate()
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
}

/** `depth`: 1 for a year, 2 for a month, 3 for a day. `made`: it wasn't there. */
function findOrCreateCalendarChild(db: Database, parentId: string, depth: number, heading: string, now: number): { id: string; made: boolean } {
  const existing = findCalendarChild(db, parentId, depth, heading)
  if (existing !== null) {
    return { id: existing, made: false }
  }
  const dated = calendarIdOf(depth, heading)
  if (dated !== null && blockBackFromTrash(db, dated.id)) return { id: dated.id, made: true }
  return { id: makeCalendarChild(db, { parentId, depth, heading }, dated, now), made: true }
}

/** Where a year, month or day goes: the block above it, its level (1 for a year, 2 for a month, 3 for a day) and its heading. */
interface CalendarSlot {
  parentId: string
  depth: number
  heading: string
}

/**
 * A new year, month or day in `slot`, by its date: a year since no file
 * keeps its id (EA12c), a month and a day so two devices that make one
 * apart make the same (EA13). Its id comes back.
 */
function makeCalendarChild(db: Database, slot: CalendarSlot, dated: DatedId | null, now: number): string {
  // One with its date's id kept elsewhere (a day moved out of its month, or
  // renamed in Emacs) leaves the id to it.
  const blockId = dated !== null && !blockExists(db, dated.id) ? dated.id : newBlockId(now)
  // Its times are its date's first moment, in the home zone, as a load gives
  // them (docs/plans/leaner-files.md): the files write none. So is one whose
  // date's id another block holds, which takes a fresh id.
  const at = dated !== null ? zonedInstant(dated.y, dated.m, dated.d, 0, 0, readIndexZone(db)) : now
  db.prepare('INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(blockId, slot.heading, at, at)
  placeCalendarChild(db, slot, blockId, now)
  return blockId
}

/** `blockId` placed in `slot`, in date order among its siblings. */
function placeCalendarChild(db: Database, slot: CalendarSlot, blockId: string, now: number): void {
  const nextPos = calendarPosition(db, slot.parentId, slot.depth, slot.heading)
  const placementId = randomUUID()
  db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
    placementId,
    blockId,
    slot.parentId,
    nextPos,
    now,
  )
  // It carries its level's tag from its making (./calendar-tags.ts).
  settleCalendarTagsOf(db, [blockId])
}

/**
 * The year, month or day whose date `id` holds, made in the Calendar with
 * the year and the month above it, when the index holds no row of it: what
 * another computer's writes name of a date the document keeps no record of,
 * since the files leave it out (`document/applier.ts`, backlog #2073). A load
 * makes such a date from the trash file by the same rule (`@aleph/org`'s
 * `withCalendarPlaces`). Each of the three is found under the one above by
 * the id its date gives it, in the Trash or out of it, then by the date its
 * heading names. One whose row stands in no place yet is placed: a read
 * writes a year's and a month's rows before the lists that place them, and a
 * second year made meanwhile stood beside the first. Else it is made as
 * `getOrCreateDate` makes it. Nothing comes out of the Trash for it, since
 * the document says what the Trash holds. Whether the index holds `id` once
 * done: false for an id that holds no date, and for a date another id holds
 * here (a month made before ids held their dates, EA13).
 */
export function dateInPlace(db: Database, id: string): boolean {
  const year = yearOfId(id)
  const date = year !== null ? { y: year, m: null, d: null } : dateOfId(id)
  if (date === null) return false
  const headings = [String(date.y)]
  if (date.m !== null) headings.push(monthHeading(date.y, date.m))
  if (date.m !== null && date.d !== null) headings.push(dayHeading(date.y, date.m, date.d))
  // A date no calendar holds, as the 30th of February.
  if (headings.some((heading, i) => calendarOrder(i + 1, heading) === null)) return false
  if (blockExists(db, id)) return true
  const now = clockNow()
  let parentId: string = DAYS_BLOCK_ID
  headings.forEach((heading, i) => {
    parentId = calendarChildInPlace(db, { parentId, depth: i + 1, heading }, now)
  })
  return parentId === id
}

/** The block in `slot`, by `dateInPlace`'s rule: found, placed or made. */
function calendarChildInPlace(db: Database, slot: CalendarSlot, now: number): string {
  const { parentId, depth, heading } = slot
  const dated = present(calendarIdOf(depth, heading), 'a calendar date')
  if (statement(db, 'SELECT 1 FROM placements WHERE parent_id = ? AND block_id = ?', { pluck: true }).get(parentId, dated.id) !== undefined) return dated.id
  const named = findCalendarChild(db, parentId, depth, heading)
  if (named !== null) return named
  const unplaced = statement(db, 'SELECT content FROM blocks WHERE id = ? AND NOT EXISTS (SELECT 1 FROM placements WHERE block_id = blocks.id)', {
    pluck: true,
  }).get(dated.id) as string | undefined
  if (unplaced === undefined || calendarOrder(depth, unplaced) !== calendarOrder(depth, heading)) return makeCalendarChild(db, slot, dated, now)
  placeCalendarChild(db, slot, dated.id, now)
  return dated.id
}

/** A calendar heading's date and the id it gives. */
interface DatedId {
  id: string
  y: number
  m: number
  d: number
}

/** A calendar heading's id from its date, with the date's first day; null for one that names none. */
function calendarIdOf(depth: number, heading: string): DatedId | null {
  if (depth === 1) {
    const y = readYearHeading(heading)
    return y === null ? null : { id: yearBlockId(y), y, m: 1, d: 1 }
  }
  if (depth === 2) {
    const month = readMonthHeading(heading)
    return month === null ? null : { id: monthBlockId(month.y, month.m), y: month.y, m: month.m, d: 1 }
  }
  const day = readDayHeading(heading)
  return day === null ? null : { id: dayBlockId(day.y, day.m, day.d), ...day }
}

function blockExists(db: Database, id: string): boolean {
  return db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined
}

/**
 * A year, month or day you deleted, wanted again: its id is its date's, so
 * it comes out of the trash, and what was under it stays there, each an
 * entry of its own. A new day in 2027 brings back none of the days you
 * deleted with 2027, and today's page none of the rows you deleted with it.
 */
function blockBackFromTrash(db: Database, id: string): boolean {
  const trashedAt = db.prepare('SELECT trashed_at FROM trash WHERE block_id = ? AND root_id IS NULL').pluck().get(id) as number | undefined
  if (trashedAt === undefined) return false
  db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) SELECT block_id, ? FROM placements WHERE parent_id = ?').run(trashedAt, id)
  db.prepare('DELETE FROM trash WHERE block_id = ?').run(id)
  settleTrashHeld(db)
  return true
}
