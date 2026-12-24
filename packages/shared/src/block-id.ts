// The ids Aleph gives blocks (EA12c, docs/plans/ea12-the-folder-of-org-files.md,
// The drawer trimmed). A new block's id is a UUIDv7: its first 48 bits are the
// millisecond it was made, so its drawer needs no `:CREATED:` while that minute
// is its creation's. Every caller makes one here, the window's instant edits
// (P4) among them. An id that holds no time (one Emacs's `org-id` made, or a
// block made before EA12c) keeps its `:CREATED:`.
//
// A year of the Calendar has no file of its own, so its id comes from its date,
// the same at every load on every Mac: the Calendar's `3` in its fourth group,
// the year in its last. A month's and a day's come from theirs too (EA13,
// docs/plans/ea13-devices-in-sync.md, §2), so a day two devices make before
// they meet is one day: the year, month and day in the last group, the day
// `00` for a month.

import { readDayHeading, readMonthHeading } from './calendar-names.js'
import { now } from './clock.js'

const hex = (b: number): string => b.toString(16).padStart(2, '0')

/** A new block's id, a UUIDv7 holding `at`, the time it is made. */
export function newBlockId(at: number = now()): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let ms = Math.max(0, Math.floor(Number.isFinite(at) ? at : 0))
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const h = Array.from(bytes, hex).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

/** The time a UUIDv7 holds, in epoch ms; null for an id that holds none. */
export function timeOfId(id: string): number | null {
  const m = V7.exec(id)
  return m === null ? null : parseInt(`${String(m[1])}${String(m[2])}`, 16)
}

/** A year's id in the Calendar, from its date. */
export function yearBlockId(y: number): string {
  return `00000000-0000-0000-0003-${String(y).padStart(12, '0')}`
}

const YEAR_ID = /^00000000-0000-0000-0003-0{8}(\d{4})$/u

/** The year an id names, when it is a year's id; null otherwise. */
export function yearOfId(id: string): number | null {
  const m = YEAR_ID.exec(id)
  return m === null ? null : Number(m[1])
}

const two = (n: number) => String(n).padStart(2, '0')

/** A month's id in the Calendar, from its date. */
export function monthBlockId(y: number, m: number): string {
  return `00000000-0000-0000-0003-0000${String(y).padStart(4, '0')}${two(m)}00`
}

/** A day's id in the Calendar, from its date. */
export function dayBlockId(y: number, m: number, d: number): string {
  return `00000000-0000-0000-0003-0000${String(y).padStart(4, '0')}${two(m)}${two(d)}`
}

const DATE_ID = /^00000000-0000-0000-0003-0000(\d{4})(\d{2})(\d{2})$/u

/**
 * The date a month's or a day's id names, `d` null for a month; null for any
 * other id. A year's id names none: `yearOfId` reads it.
 */
export function dateOfId(id: string): { y: number; m: number; d: number | null } | null {
  const match = DATE_ID.exec(id)
  if (match === null) return null
  const m = Number(match[2])
  const d = Number(match[3])
  const y = Number(match[1])
  // A year's id reads as year 0, which no calendar holds.
  if (y < 1 || m < 1 || m > 12 || d > 31) return null
  return { y, m, d: d === 0 ? null : d }
}

/** The id a load gives a month's or a day's heading from its date (`monthBlockId`, `dayBlockId`); null for any other text. */
export function datedIdOfHeading(text: string): string | null {
  const day = readDayHeading(text)
  if (day !== null) return dayBlockId(day.y, day.m, day.d)
  const month = readMonthHeading(text)
  return month === null ? null : monthBlockId(month.y, month.m)
}
