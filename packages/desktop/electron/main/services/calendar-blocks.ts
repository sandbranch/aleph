// Which blocks are the calendar, and why nothing files or clones them.
//
// A year, a month or a day has one home: its place under Calendar. A mention
// of a date is a link to that home. It never becomes a clone of the day, and
// the day never gains a Library placement.
//
// Both used to happen. An @-mention of a day on its own row went through
// `convertToClone`, which placed the day under the row's parent and filed it
// in the Library besides. The Library placement then counted as canonical:
// opening the day from a pill landed on "Library › 25", and the next save
// moved the day's whole body under the Library, leaving a link in the
// calendar.
//
// Blocks written INSIDE a day are ordinary content and fall outside this
// rule. Only the three calendar levels are covered.

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { ANCHOR_BLOCK_IDS, ANCHOR_LABELS, calendarIso, calendarOrder, generateKeyBetween, readDayHeading, type CalendarDay, type CalendarYear, present } from '@aleph/shared'
import { DAYS_BLOCK_ID, LIBRARY_BLOCK_ID } from '@aleph/org'
import { statement } from '../db/statements.js'
import { AppError, type Ctx } from './context.js'

/**
 * The ids of every year, month and day, which no search lists (search.ts, and
 * the @ menu's matches, docs/plans/datetree-names.md): built once for each
 * statement, so a statement over many rows asks it. One over a few rows asks
 * `calendarBlockSql`. Calendar's id is a fixed constant, inlined.
 */
export const CALENDAR_BLOCK_IDS_SQL = `
             SELECT y.block_id FROM placements y WHERE y.parent_id = '${DAYS_BLOCK_ID}'
             UNION SELECT m.block_id FROM placements m
               JOIN placements y ON m.parent_id = y.block_id
               WHERE y.parent_id = '${DAYS_BLOCK_ID}'
             UNION SELECT d.block_id FROM placements d
               JOIN placements m ON d.parent_id = m.block_id
               JOIN placements y ON m.parent_id = y.block_id
               WHERE y.parent_id = '${DAYS_BLOCK_ID}'`

/**
 * SQL true for a year, a month or a day, the block `column` names: one of
 * its places sits one, two or three levels under Calendar. Walked up from
 * the block, as `isCalendarBlock` walks, three indexed lookups at most, for a
 * statement over a few rows: a kept search's re-test of a write's rows, where
 * the list of every year, month and day (`CALENDAR_BLOCK_IDS_SQL`) took
 * 1.8 ms at 100,000 blocks, built again for each re-test (P5, E17). Over
 * thousands of rows the list costs less.
 */
export function calendarBlockSql(column: string): string {
  const days = `'${DAYS_BLOCK_ID}'`
  return `EXISTS (SELECT 1 FROM placements cal1 WHERE cal1.block_id = ${column} AND (cal1.parent_id = ${days}
             OR EXISTS (SELECT 1 FROM placements cal2 WHERE cal2.block_id = cal1.parent_id AND (cal2.parent_id = ${days}
             OR EXISTS (SELECT 1 FROM placements cal3 WHERE cal3.block_id = cal2.parent_id AND cal3.parent_id = ${days})))))`
}

/** Years, months and days: the first three levels under Calendar. */
const CALENDAR_BLOCKS_CTE =
  'WITH RECURSIVE cal(id, depth) AS ( ' +
  'SELECT block_id, 1 FROM placements WHERE parent_id = ? ' +
  'UNION ALL ' +
  'SELECT p.block_id, c.depth + 1 FROM placements p JOIN cal c ON p.parent_id = c.id WHERE c.depth < 3 ' +
  ') '

/**
 * True for a calendar year, month or day: Calendar is a parent, a
 * grandparent or a great-grandparent of one of its placements.
 *
 * Walked up from the block, three indexed lookups at most. The walk down
 * from Calendar (`CALENDAR_BLOCKS_CTE`) answers the same question, but the
 * planner scanned every placement at each of its levels, and the Library's
 * filing pass and the search filter ask it once per block: N² at load.
 */
export function isCalendarBlock(db: Database, blockId: string): boolean {
  const parentsOf = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', {
    pluck: true,
  })
  let level = new Set([blockId])
  for (let depth = 1; depth <= 3; depth++) {
    const up = new Set<string>()
    for (const id of level) for (const p of parentsOf.all(id) as string[]) up.add(p)
    if (up.has(DAYS_BLOCK_ID)) return true
    level = up
  }
  return false
}

/**
 * Drop the Library placement of every calendar block: a day lives under
 * Calendar, whatever the file places in the Library. Idempotent, run on
 * every load.
 *
 * Safe to run blind: a calendar block is one by virtue of its placement under
 * Calendar, so it always keeps that one.
 */
export function dropCalendarBlocksFromLibrary(db: Database, among?: readonly string[]): void {
  if (among === undefined) {
    statement(db, `${CALENDAR_BLOCKS_CTE}DELETE FROM placements WHERE parent_id = ? AND block_id IN (SELECT id FROM cal)`).run(DAYS_BLOCK_ID, LIBRARY_BLOCK_ID)
    return
  }
  // A reload's (EA11): the blocks it touched, each walked up from.
  const drop = statement(db, 'DELETE FROM placements WHERE parent_id = ? AND block_id = ?')
  const filed = statement(db, 'SELECT 1 FROM placements WHERE parent_id = ? AND block_id = ?', { pluck: true })
  for (const id of among) if (filed.get(LIBRARY_BLOCK_ID, id) !== undefined && isCalendarBlock(db, id)) drop.run(LIBRARY_BLOCK_ID, id)
}

// Date order (docs/plans/emacs-org-file.md, change 6): a new year, month or
// day goes in date order, and every load puts in order what the file holds
// out of it (a day typed in Emacs).

interface CalendarRow {
  id: string
  content: string
  position: string
}

function calendarRows(db: Database, parentId: string): CalendarRow[] {
  return statement(
    db,
    'SELECT p.id AS id, b.content AS content, p.position AS position FROM placements p ' +
      'JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position ASC',
  ).all(parentId) as CalendarRow[]
}

/**
 * Refuse a row placed straight under the Calendar, a year or a month: rows
 * go in a day. The calendar's own commands place its years, months and
 * days, and the folder of org files writes each year and month in a file of
 * its own (EA12a, docs/plans/ea12-the-folder-of-org-files.md), so nothing
 * else stands between them.
 */
export function assertNotIntoCalendar(db: Database, parentId: string | null): void {
  const level = levelUnder(db, parentId)
  if (level === 1) throw AppError.invalidInput('Cannot place rows directly under Calendar. Use the calendar to navigate to a day.')
  if (level === 2) throw AppError.invalidInput('Cannot place rows directly under a calendar year. Navigate to a specific day.')
  if (level === 3) throw AppError.invalidInput('Cannot place rows directly under a calendar month. Navigate to a specific day.')
}

/**
 * Refuse a move of a year, a month or a day from its place under the
 * Calendar, `parentId` (#1308), wherever it goes: out, into a day, under any
 * row, or among its siblings. Its place is its date, as its heading is
 * (`updateBlock`): moved out, it would be a plain row that takes a new
 * heading and other names. Asked before a move writes anything, a Template
 * the move would make on a tag among it. A row written at a calendar level
 * by hand, whose heading names no date there, moves as any row does.
 */
export function assertCalendarStays(db: Database, parentId: string | null, blockId: string): void {
  const level = levelUnder(db, parentId)
  if (level === 0) return
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(blockId) as string | undefined
  if (content !== undefined && calendarOrder(level, content) !== null) {
    throw AppError.invalidInput('A year, a month or a day stays at its date in the Calendar. The rows inside a day can move.')
  }
}

/**
 * Refuse taking away a piece of the workspace's frame (#1871): an anchor (the
 * Calendar, Home, the Library and the rest), or a year or a month of the
 * Calendar. `assertFramePlaceStays` asks it of one place, before a delete or a
 * detach of that place writes anything; `assertFrameStays` of every place of a
 * block, before it goes to the Trash. A year or a month holds its days, so one
 * call would empty a whole year into the Trash, and an anchor holds a section
 * of the workspace. The window offers no such delete (the rows' and the
 * titles' menus leave it off, and a selection holding one rings); a
 * connection reaches the services directly, so the rule is held here. A day
 * goes with its rows, as a page does, and a row written at a calendar level
 * by hand, whose heading names no date there, goes as any row does.
 */
export function assertFramePlaceStays(db: Database, parentId: string | null, blockId: string): void {
  assertAnchorStays(blockId)
  const level = levelUnder(db, parentId)
  if (level !== 1 && level !== 2) return
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(blockId) as string | undefined
  if (content !== undefined && calendarOrder(level, content) !== null) {
    throw AppError.invalidInput('A year or a month of the Calendar holds its days and can’t be deleted. A day, and the rows inside it, can.')
  }
}

/** `assertFramePlaceStays` for every place of `blockId`: asked before it goes to the Trash. */
export function assertFrameStays(db: Database, blockId: string): void {
  assertAnchorStays(blockId)
  const parents = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', { pluck: true }).all(blockId) as string[]
  for (const parentId of parents) assertFramePlaceStays(db, parentId, blockId)
}

/** Refuse a delete or a move of an anchor: each is a section of every workspace, at its place for good. */
export function assertAnchorStays(blockId: string): void {
  if (ANCHOR_BLOCK_IDS.has(blockId)) {
    throw AppError.invalidInput(`${ANCHOR_LABELS[blockId] ?? 'This section'} is part of every workspace and stays where it is.`)
  }
}

/** The level of the Calendar a row placed under `parentId` stands at: 1 a year's, 2 a month's, 3 a day's, 0 none. */
function levelUnder(db: Database, parentId: string | null): number {
  if (parentId === null) return 0
  if (parentId === DAYS_BLOCK_ID) return 1
  const depth = statement(
    db,
    'SELECT CASE WHEN EXISTS (SELECT 1 FROM placements WHERE block_id = @parent AND parent_id = @days) THEN 1 ' +
      'WHEN EXISTS (SELECT 1 FROM placements p1 JOIN placements p2 ON p2.block_id = p1.parent_id WHERE p1.block_id = @parent AND p2.parent_id = @days) THEN 2 ' +
      'ELSE 0 END',
    { pluck: true },
  ).get({ parent: parentId, days: DAYS_BLOCK_ID }) as number
  return depth === 0 ? 0 : depth + 1
}

/**
 * The child of `parentId` that names the same date as `heading`: a year at
 * `depth` 1, a month at 2, a day at 3.
 */
export function findCalendarChild(db: Database, parentId: string, depth: number, heading: string): string | null {
  const order = calendarOrder(depth, heading)
  const children = statement(
    db,
    'SELECT b.id AS id, b.content AS content FROM blocks b ' +
      'JOIN placements p ON p.block_id = b.id ' +
      'WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ' +
      'ORDER BY p.position ASC',
  ).all(parentId) as Array<{ id: string; content: string }>
  return children.find((c) => calendarOrder(depth, c.content) === order)?.id ?? null
}

/**
 * The position for a new year, month or day under `parentId`: right before
 * the first sibling that sorts after it, or else right after the last dated
 * one, ahead of any other rows that follow it.
 */
export function calendarPosition(db: Database, parentId: string, depth: number, content: string): string {
  const rows = calendarRows(db, parentId)
  const order = calendarOrder(depth, content)
  let at = rows.length
  if (order !== null) {
    const later = rows.findIndex(r => (calendarOrder(depth, r.content) ?? -1) > order)
    if (later !== -1) at = later
    else {
      let lastDated = rows.length - 1
      while (lastDated >= 0 && calendarOrder(depth, present(rows[lastDated]).content) === null) lastDated -= 1
      if (lastDated !== -1) at = lastDated + 1
    }
  }
  return generateKeyBetween(rows[at - 1]?.position ?? null, rows[at]?.position ?? null)
}

/**
 * Put the calendar in date order: the years, the months in each year, the
 * days in each month. The dated rows trade places among the slots they hold,
 * so a row that is not a date keeps its own. Run on every load; a calendar
 * already in order is left alone.
 */
export function sortCalendar(db: Database, only?: ReadonlyArray<{ parentId: string; depth: number }>): void {
  const setPosition = statement(db, 'UPDATE placements SET position = ? WHERE id = ?')
  const blockOf = statement(db, 'SELECT block_id FROM placements WHERE id = ?', { pluck: true })
  const sortLevel = (parentId: string, depth: number, deep: boolean): void => {
    const rows = calendarRows(db, parentId)
    const slots = rows.flatMap((r, i) => (calendarOrder(depth, r.content) === null ? [] : [i]))
    const dated = slots.map(i => present(rows[i]))
    const sorted = [...dated].sort(
      (a, b) => present(calendarOrder(depth, a.content)) - present(calendarOrder(depth, b.content)),
    )
    // Under the Calendar and a year, the rows that are no year or month go
    // after the dated ones: each year and month is a file of its own, which
    // the folder lists before what its parent's file holds (EA12). In a
    // month, the days sort among the slots they hold.
    const order = depth <= 2 ? [...sorted, ...rows.filter(r => calendarOrder(depth, r.content) === null)] : null
    if (order !== null) {
      order.forEach((row, k) => {
        if (row.id !== present(rows[k]).id) setPosition.run(present(rows[k]).position, row.id)
      })
    } else {
      sorted.forEach((row, k) => {
        const slot = present(rows[present(slots[k])])
        if (row.id !== slot.id) setPosition.run(slot.position, row.id)
      })
    }
    if (deep && depth < 3) {
      for (const row of sorted) sortLevel(blockOf.get(row.id) as string, depth + 1, true)
    }
  }
  // A reload's (EA11): the calendar's lists it wrote, each at its depth, alone.
  if (only !== undefined) {
    for (const { parentId, depth } of only) sortLevel(parentId, depth, false)
    return
  }
  sortLevel(DAYS_BLOCK_ID, 1, true)
}

// --- the session's days through the swap behind the window ----------------------
//
// The file leaves out a day that holds no rows (docs/plans/emacs-org-file.md,
// "Empty days are not written"), and a month or a year holding only such days
// with it. The index built behind the window has none of them, and a page
// open on one would find nothing: a live reload left today's empty page with
// no title (the backlog, 2026-10-23). The swap keeps those the session holds,
// each with its id (`carryLocalState`). The next open drops them, as a load
// of the files would (backlog #1350).

/** A year, month or day the index holds, as the swap keeps it. */
export interface KeptCalendarBlock {
  id: string
  /** 1 for a year, 2 for a month, 3 for a day. */
  depth: number
  parentId: string
  placementId: string
  content: string
  createdAt: number
  updatedAt: number
}

/** Every live year, month and day the index holds, parents first. */
export function readCalendarBlocks(db: Database): KeptCalendarBlock[] {
  const under = db.prepare(
    'SELECT b.id AS id, p.parent_id AS parentId, p.id AS placementId, b.content AS content, ' +
      'b.created_at AS createdAt, b.updated_at AS updatedAt ' +
      'FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position',
  )
  const out: KeptCalendarBlock[] = []
  let level = [DAYS_BLOCK_ID]
  for (let depth = 1; depth <= 3; depth++) {
    const next: string[] = []
    for (const parentId of level) {
      for (const row of under.all(parentId) as Array<Omit<KeptCalendarBlock, 'depth'>>) {
        if (calendarOrder(depth, row.content) === null) continue
        out.push({ ...row, depth })
        next.push(row.id)
      }
    }
    level = next
  }
  return out
}

/**
 * Make again, with its id and its place's, each year, month and day of `kept`
 * the index lacks: the swap's, once the index built behind the window is in.
 * A date the file holds keeps the file's block, found under the same parent;
 * an id the load gave another block is left to it.
 */
export function keepCalendarBlocks(db: Database, kept: readonly KeptCalendarBlock[]): void {
  if (kept.length === 0) return
  const taken = db.prepare('SELECT EXISTS (SELECT 1 FROM blocks WHERE id = ?)').pluck()
  const placementTaken = db.prepare('SELECT EXISTS (SELECT 1 FROM placements WHERE id = ?)').pluck()
  const insertBlock = db.prepare('INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
  const insertPlacement = db.prepare(
    'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)',
  )
  // Each kept block's id in the rebuilt index: its own, or the file's for its date.
  const now = new Map<string, string>([[DAYS_BLOCK_ID, DAYS_BLOCK_ID]])
  db.transaction(() => {
    for (const k of kept) {
      const parent = now.get(k.parentId)
      if (parent === undefined) continue
      const found = findCalendarChild(db, parent, k.depth, k.content)
      if (found !== null) {
        now.set(k.id, found)
        continue
      }
      if (taken.get(k.id) === 1) continue
      insertBlock.run(k.id, k.content, k.createdAt, k.updatedAt)
      const placementId = placementTaken.get(k.placementId) === 1 ? randomUUID() : k.placementId
      insertPlacement.run(placementId, k.id, parent, calendarPosition(db, parent, k.depth, k.content), k.createdAt)
      now.set(k.id, k.id)
    }
  })()
}

// --- days by date (docs/plans/datetime.md, DT1) -------------------------------

/** The date a calendar day's heading names, `2026-10-08`, or null when it names none. */
export function dayIso(content: string): string | null {
  const day = readDayHeading(content)
  return day === null ? null : calendarIso(day)
}

/**
 * Every calendar day's date, `2026-10-08`, by block id: the rows three
 * levels under Calendar, each read from its own heading.
 */
export function calendarDayDates(db: Database): Map<string, string> {
  const rows = statement(
    db,
    `SELECT d.block_id AS id, dd.content AS content
       FROM placements y
       JOIN placements m ON m.parent_id = y.block_id
       JOIN placements d ON d.parent_id = m.block_id
       JOIN blocks dd ON dd.id = d.block_id
      WHERE y.parent_id = ?`,
  ).all(DAYS_BLOCK_ID) as Array<{ id: string; content: string }>
  const out = new Map<string, string>()
  for (const r of rows) {
    const iso = dayIso(r.content)
    if (iso !== null) out.set(r.id, iso)
  }
  return out
}

/** Two days of one date keep the order they were read in: the sort is stable. */
const byIso = (a: CalendarDay, b: CalendarDay) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0)

/**
 * Every calendar day with its date and the month and year it sits under:
 * for the renderer's day-year stylesheet (lib/day-years.ts) and the
 * continuous calendar (VZ2), in date order. A date two days share (a copy
 * an edit outside Aleph made) lists both, the one first in its month (the
 * one a date opens, `getOrCreateDate`) first. Ties in position fall to the
 * ids, so the kept list (`days-kept.ts`) can be held to this read exactly.
 */
export function listCalendarDays(db: Database): CalendarDay[] {
  const rows = statement(
    db,
    `SELECT d.block_id AS id, d.id AS placementId, dd.content AS content, m.block_id AS monthId, y.block_id AS yearId
       FROM placements y
       JOIN placements m ON m.parent_id = y.block_id
       JOIN placements d ON d.parent_id = m.block_id
       JOIN blocks dd ON dd.id = d.block_id
      WHERE y.parent_id = ?
        AND d.block_id NOT IN (SELECT block_id FROM trash)
      ORDER BY y.position, y.block_id, m.position, m.block_id, d.position, d.id`,
  ).all(DAYS_BLOCK_ID) as Array<{ id: string; placementId: string; content: string; monthId: string; yearId: string }>
  const out: CalendarDay[] = []
  for (const r of rows) {
    const iso = dayIso(r.content)
    if (iso !== null) out.push({ blockId: r.id, placementId: r.placementId, iso, monthId: r.monthId, yearId: r.yearId })
  }
  return out.sort(byIso)
}

/** The Calendar's years in their order, each with its place's position: the list a kept read of the days starts from. */
export function calendarYears(db: Database): Array<{ id: string; position: string }> {
  return statement(db, 'SELECT block_id AS id, position FROM placements WHERE parent_id = ? ORDER BY position, block_id').all(DAYS_BLOCK_ID) as Array<{
    id: string
    position: string
  }>
}

/**
 * One year's days in the order the whole read gives within a year: by month's
 * place, then day's place, trashed days and headings that name no date left
 * out. The statement starts from the year's months, which keeps a read of one
 * year to the year's own rows.
 */
export function yearDays(db: Database, yearId: string): CalendarDay[] {
  const rows = statement(
    db,
    `SELECT d.block_id AS id, d.id AS placementId, dd.content AS content, m.block_id AS monthId
       FROM placements m
 CROSS JOIN placements d ON d.parent_id = m.block_id
 CROSS JOIN blocks dd ON dd.id = d.block_id
      WHERE m.parent_id = ?
        AND d.block_id NOT IN (SELECT block_id FROM trash)
      ORDER BY m.position, m.block_id, d.position, d.id`,
  ).all(yearId) as Array<{ id: string; placementId: string; content: string; monthId: string }>
  const out: CalendarDay[] = []
  for (const r of rows) {
    const iso = dayIso(r.content)
    if (iso !== null) out.push({ blockId: r.id, placementId: r.placementId, iso, monthId: r.monthId, yearId })
  }
  return out
}

/** Every year with its days, as the main process keeps them: read whole, once. */
export function readCalendarYears(db: Database): CalendarYear[] {
  return calendarYears(db).map((y) => ({ ...y, days: yearDays(db, y.id) }))
}

/** The days of kept years in date order, equal to `listCalendarDays`: the sort is stable. */
export function daysOfYears(years: readonly CalendarYear[]): CalendarDay[] {
  return years.flatMap((y) => y.days).sort(byIso)
}

/** Every calendar day in date order, from the kept list when the workspace keeps one (`days-kept.ts`), else read whole. */
export async function calendarDays(ctx: Ctx): Promise<CalendarDay[]> {
  return ctx.days === undefined ? listCalendarDays(ctx.db) : await ctx.days.list(ctx.db)
}

/** The date of one calendar day, or null for any other block. */
export function calendarDayDate(db: Database, blockId: string): string | null {
  const content = statement(
    db,
    `SELECT dd.content
       FROM placements d
       JOIN blocks dd ON dd.id = d.block_id
       JOIN placements m ON m.block_id = d.parent_id
       JOIN placements y ON y.block_id = m.parent_id AND y.parent_id = ?
      WHERE d.block_id = ?
      LIMIT 1`,
    { pluck: true },
  ).get(DAYS_BLOCK_ID, blockId) as string | undefined
  return content === undefined ? null : dayIso(content)
}
