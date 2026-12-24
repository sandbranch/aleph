// A Date field's value (docs/plans/datetime.md, DT1): a day, a moment, or a
// range between two of them, in two forms.
//
// - The VALUE STRING the index keeps in `bpv.value`, sortable as text:
//   `2026-10-08`, `2026-10-08T14:00`, and a range as two joined by `/`
//   (`2026-10-08T14:00/2026-10-08T15:30`). A day's string is the ISO date
//   the index held before DT1, so stored days need no change.
// - The ORG form the file holds, an active timestamp Emacs's agenda reads:
//   `<2026-10-08 Thu>`, `<2026-10-08 Thu 14:00-15:30>`, and a range across
//   days as two stamps joined by `--`.

import { MONTH_NAMES, formatDayLabel } from './day-label.js'
import { present } from './present'

export interface DateTime {
  y: number
  /** 1–12. */
  m: number
  d: number
  /** The time of day, or null for a whole day. */
  time: { h: number; min: number } | null
}

export interface DateValue {
  start: DateTime
  /** The range's end, or null for a single day or moment. */
  end: DateTime | null
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** A real calendar date: no month 13, no 30 February. */
function validDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function validTime(h: number, min: number): boolean {
  return h >= 0 && h <= 23 && min >= 0 && min <= 59
}

/** `2026-10-08`. */
export function dayString(p: Pick<DateTime, 'y' | 'm' | 'd'>): string {
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`
}

function pointString(p: DateTime): string {
  return p.time === null ? dayString(p) : `${dayString(p)}T${pad(p.time.h)}:${pad(p.time.min)}`
}

function parsePoint(s: string): DateTime | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  if (!validDay(y, mo, d)) return null
  if (m[4] === undefined) return { y, m: mo, d, time: null }
  const h = Number(m[4]), min = Number(m[5])
  return validTime(h, min) ? { y, m: mo, d, time: { h, min } } : null
}

/** The value string's value, or null when `s` isn't one. */
export function parseDateValue(s: string): DateValue | null {
  const parts = s.trim().split('/')
  if (parts.length > 2) return null
  const start = parsePoint(present(parts[0]))
  if (start === null) return null
  if (parts.length === 1) return { start, end: null }
  const end = parsePoint(present(parts[1]))
  return end === null ? null : normalizeDateValue({ start, end })
}

export function formatDateValue(v: DateValue): string {
  const n = normalizeDateValue(v)
  return n.end === null ? pointString(n.start) : `${pointString(n.start)}/${pointString(n.end)}`
}

/**
 * Before or after: by day, then by time, a whole day before any time on it.
 * Negative when `a` comes first.
 */
export function compareDateTimes(a: DateTime, b: DateTime): number {
  const da = dayString(a), db = dayString(b)
  if (da !== db) return da < db ? -1 : 1
  const ta = a.time === null ? -1 : a.time.h * 60 + a.time.min
  const tb = b.time === null ? -1 : b.time.h * 60 + b.time.min
  return ta - tb
}

/** An end before its start swaps with it; an end equal to it goes. */
export function normalizeDateValue(v: DateValue): DateValue {
  if (v.end === null) return v
  const c = compareDateTimes(v.start, v.end)
  if (c === 0) return { start: v.start, end: null }
  return c > 0 ? { start: v.end, end: v.start } : v
}

/** The value's first and last days, as ISO dates. */
export function dateValueDays(v: DateValue): [string, string] {
  return [dayString(v.start), dayString(v.end ?? v.start)]
}

/** The value's days, each as ISO, first to last. */
export function dateValueDayList(v: DateValue, max = 366): string[] {
  const [first, last] = dateValueDays(v)
  const out: string[] = []
  const at = new Date(Date.UTC(v.start.y, v.start.m - 1, v.start.d))
  for (let i = 0; i < max; i++) {
    const iso = `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`
    out.push(iso)
    if (iso >= last) break
    at.setUTCDate(at.getUTCDate() + 1)
  }
  return first <= last ? out : [first]
}

// --- the Org form ------------------------------------------------------------

function dow(p: DateTime): string {
  return present(DOW[new Date(p.y, p.m - 1, p.d).getDay()])
}

function hm(t: { h: number; min: number }): string {
  return `${pad(t.h)}:${pad(t.min)}`
}

function stamp(p: DateTime, extra: string): string {
  const time = p.time === null ? '' : ` ${hm(p.time)}`
  return `<${dayString(p)} ${dow(p)}${time}${extra}>`
}

/**
 * The value as an active Org timestamp. `cookies` (a repeater or a warning
 * delay, `+1w -2d`) go in the first stamp, where Emacs reads them.
 */
export function formatOrgDate(v: DateValue, cookies = ''): string {
  const n = normalizeDateValue(v)
  const extra = cookies.trim() === '' ? '' : ` ${cookies.trim()}`
  const { start, end } = n
  if (end === null) return stamp(start, extra)
  if (dayString(start) === dayString(end) && start.time !== null && end.time !== null) {
    return `<${dayString(start)} ${dow(start)} ${hm(start.time)}-${hm(end.time)}${extra}>`
  }
  return `${stamp(start, extra)}--${stamp(end, '')}`
}

/**
 * One active stamp: its date, a day name in any language (not checked), a
 * time or a span of times in one day, then cookies.
 */
const STAMP =
  /^<(\d{4})-(\d{2})-(\d{2})(?: +[^\s\d+\-.>][^\s>]*)?(?: +(\d{1,2}):(\d{2})(?:-(\d{1,2}):(\d{2}))?)?((?: +(?:(?:\.\+|\+\+|\+)\d+[hdwmy](?:\/\d+[hdwmy])?|--?\d+[hdwmy]))*) *>$/

interface ParsedStamp {
  point: DateTime
  /** The end of a span in one day, `14:00-15:30`. */
  spanEnd: DateTime | null
  cookies: string
}

function parseStamp(s: string): ParsedStamp | null {
  const m = STAMP.exec(s)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  if (!validDay(y, mo, d)) return null
  let time: DateTime['time'] = null
  let spanEnd: DateTime | null = null
  if (m[4] !== undefined) {
    const h = Number(m[4]), min = Number(m[5])
    if (!validTime(h, min)) return null
    time = { h, min }
    if (m[6] !== undefined) {
      const eh = Number(m[6]), emin = Number(m[7])
      if (!validTime(eh, emin)) return null
      spanEnd = { y, m: mo, d, time: { h: eh, min: emin } }
    }
  }
  return { point: { y, m: mo, d, time }, spanEnd, cookies: (m[8] ?? '').trim() }
}

/**
 * The value an active Org timestamp holds, and the first stamp's cookies.
 * Null for anything else: an inactive stamp, text around the stamp, a date
 * that doesn't exist. A span inside one stamp can't also open a `--` range.
 */
export function parseOrgDate(text: string): { value: DateValue; cookies: string } | null {
  const s = text.trim()
  if (!s.startsWith('<') || !s.endsWith('>')) return null
  const join = s.indexOf('>--<')
  if (join === -1) {
    const one = parseStamp(s)
    if (one === null) return null
    return { value: normalizeDateValue({ start: one.point, end: one.spanEnd }), cookies: one.cookies }
  }
  const a = parseStamp(s.slice(0, join + 1))
  const b = parseStamp(s.slice(join + 3))
  if (a === null || b === null || a.spanEnd !== null || b.spanEnd !== null) return null
  return { value: normalizeDateValue({ start: a.point, end: b.point }), cookies: a.cookies }
}

// --- labels --------------------------------------------------------------------

function dayLabel(p: DateTime): string {
  return formatDayLabel(p.d, present(MONTH_NAMES[p.m - 1]), p.y)
}

/** What a Date field shows of its values (docs/plans/date-display.md): the stored value never changes. */
export type DateShow = 'day' | 'time' | 'both'

export const DATE_SHOWS: readonly DateShow[] = ['both', 'day', 'time']

/**
 * The value as a cell shows it: "Thursday, 8 October", "Thursday, 8
 * October, 14:00", "Thursday, 8 October, 14:00–15:30", and a range across
 * days naming both: "Thursday, 8 October, 22:00 – Friday, 9 October, 01:00".
 *
 * `show` is the field's choice. Day leaves the times out ("Thursday, 8
 * October", a range across days "Thursday, 8 October – Friday, 9 October").
 * Time leaves the days out ("14:00–15:30", "22:00 – 01:00"); a value with no
 * time reads as its day, so a cell is never empty.
 */
export function dateValueLabel(v: DateValue, show: DateShow = 'both'): string {
  const { start, end } = normalizeDateValue(v)
  if (show === 'day') {
    return end === null || dayString(start) === dayString(end) ? dayLabel(start) : `${dayLabel(start)} – ${dayLabel(end)}`
  }
  if (show === 'time' && start.time !== null) {
    if (end?.time == null) return hm(start.time)
    return `${hm(start.time)}${dayString(start) === dayString(end) ? '–' : ' – '}${hm(end.time)}`
  }
  const first = start.time === null ? dayLabel(start) : `${dayLabel(start)}, ${hm(start.time)}`
  if (end === null) return first
  if (dayString(start) === dayString(end) && start.time !== null && end.time !== null) {
    return `${first}–${hm(end.time)}`
  }
  const last = end.time === null ? dayLabel(end) : `${dayLabel(end)}, ${hm(end.time)}`
  return `${first} – ${last}`
}

/**
 * A field's value as the words a person reads where a list heads a group or
 * shows a field (backlog #1793): a Date value by its field's Show setting
 * ("Thursday, 24 December"), a yes/no as "Yes" or "No" (as the phone writes
 * it), any other value as it is stored, trimmed. The stored value is never
 * changed.
 */
export function fieldValueLabel(type: string, value: string, dateShow: DateShow = 'both'): string {
  if (type === 'date') {
    const date = parseDateValue(value)
    if (date !== null) return dateValueLabel(date, dateShow)
  }
  if (type === 'boolean') {
    return value.trim() === 'true' ? 'Yes' : 'No'
  }
  return value.trim()
}

/**
 * A Date value's own block reads as the cell shows it: its whole text is
 * the active Org stamp the file keeps (DT1), and wherever the block is
 * named (its page's title, the graph, a crumb, a search result, a pin, a
 * tab) it reads "Thursday, 8 October", not `<2026-10-08 Thu>`. Null for a
 * block that is not one stamp; a repeater or a warning in the stamp is
 * left out, as the cell leaves it out.
 */
export function dateBlockLabel(content: string): string | null {
  const parsed = parseOrgDate(content)
  return parsed === null ? null : dateValueLabel(parsed.value)
}


// --- a typed time ----------------------------------------------------------------

/**
 * A time of day as typed in a picker's time field: `14:00`, `14.00`, `14`,
 * `1430`, `14h`, `14h30`, `2pm`, `2:30 pm`, `12am`. Null for anything else.
 */
export function parseTimeOfDay(text: string): { h: number; min: number } | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, '')
  const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?h?(am|pm)?$/.exec(s)
  if (!m) return null
  let h = Number(m[1])
  const min = m[2] === undefined ? 0 : Number(m[2])
  if (m[3] !== undefined) {
    if (h < 1 || h > 12) return null
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0)
  }
  return validTime(h, min) ? { h, min } : null
}

/** `14:00`. */
export function formatTimeOfDay(t: { h: number; min: number }): string {
  return hm(t)
}

/**
 * The picker's time field as it is typed (your third look, 2026-10-09: a
 * field that took anything and formatted nothing). `previous` is what the
 * field showed, `next` what the keystroke made of it. Digits, the colon and
 * am/pm stay, `h` and `.` read as the colon, anything else is dropped. With
 * digits alone the colon is placed as the hour completes, typed forward
 * only (`13` → `13:`, and a backspace takes it away), four digits at most
 * (`1330` → `13:30`, `930` → `9:30`).
 */
export function maskTimeOfDay(previous: string, next: string): string {
  const s = next
    .toLowerCase()
    .replace(/[^0-9:.hapm]/g, '')
    .replace(/[.h]/g, ':')
  if (/[apm]/.test(s)) {
    // am/pm as typed: the digits and one colon, then the letters.
    const [, hours = '', colon = '', minutes = ''] = /^(\d{0,2})(:?)(\d{0,2})/.exec(s) ?? []
    const letters = s.replace(/[^apm]/g, '').slice(0, 2)
    return `${hours}${colon}${minutes}${letters}`
  }
  const digits = s.replace(/:/g, '').slice(0, 4)
  if (s.includes(':')) {
    const at = s.indexOf(':')
    const hh = s.slice(0, at).slice(0, 2)
    const mm = s.slice(at + 1).replace(/:/g, '').slice(0, 2)
    return `${hh}:${mm}`
  }
  const grew = previous.replace(/\D/g, '').length < digits.length
  switch (digits.length) {
    case 2:
      if (Number(digits) > 23) return `${String(digits[0])}:${String(digits[1])}`
      return grew ? `${digits}:` : digits
    case 3:
      return Number(digits.slice(0, 2)) <= 23 ? `${digits.slice(0, 2)}:${String(digits[2])}` : `${String(digits[0])}:${digits.slice(1)}`
    case 4:
      return `${digits.slice(0, 2)}:${digits.slice(2)}`
    default:
      return digits
  }
}

/**
 * The time field's text on leaving it: a trailing separator is dropped
 * (`13:` is 13:00) and a lone minute digit is the tens (`13:3` is 13:30);
 * then as `parseTimeOfDay` reads it.
 */
export function readTypedTime(text: string): { h: number; min: number } | null {
  const s = text
    .trim()
    .replace(/[:.h]$/i, '')
    .replace(/^(\d{1,2})[:.h](\d)(am|pm)?$/i, '$1:$20$3')
  return parseTimeOfDay(s)
}

// --- repeaters (DT3) ---------------------------------------------------------------

export type RepeatUnit = 'h' | 'd' | 'w' | 'm' | 'y'
type Unit = RepeatUnit

/** A stamp's repeater: `+1w` once, `++1w` until it's in the future, `.+1w` from now. */
export interface Repeater {
  kind: '+' | '++' | '.+'
  n: number
  unit: Unit
}

/** A Date value's repeater changed by a pick, as Org writes each (`+2w`, '' for none). */
export interface DateRepeatChange {
  before: string
  after: string
}

const REPEATER = /(?:^|\s)(\.\+|\+\+|\+)(\d+)([hdwmy])(?:\/\d+[hdwmy])?(?=\s|$)/

/** The repeater in a stamp's cookies (`+1w -2d`), or null. */
export function repeaterOf(cookies: string): Repeater | null {
  const m = REPEATER.exec(cookies)
  if (!m) return null
  const n = Number(m[2])
  return n > 0 ? { kind: m[1] as Repeater['kind'], n, unit: m[3] as Unit } : null
}

/** A repeater as Org writes it: `+1w`, `++2d`, `.+1m`. */
export function formatRepeater(r: Repeater): string {
  return `${r.kind}${r.n}${r.unit}`
}

/**
 * `cookies` with its repeater replaced by `repeat` (`+2w`), or dropped for
 * '' (DT4, docs/plans/datetime.md). A warning delay (`-2d`) stays, after
 * the repeater, where Org writes it.
 */
export function setRepeater(cookies: string, repeat: string): string {
  const rest = cookies.replace(new RegExp(REPEATER.source, 'g'), ' ').trim().replace(/\s+/g, ' ')
  return [repeat.trim(), rest].filter((part) => part !== '').join(' ')
}

const UNIT_WORDS: Record<Unit, [string, string]> = {
  h: ['hour', 'hours'],
  d: ['day', 'days'],
  w: ['week', 'weeks'],
  m: ['month', 'months'],
  y: ['year', 'years'],
}

/**
 * A repeater in words, as its tooltip says it: "Every week", "Every 2
 * weeks", "Every week, skipping missed ones" (`++`: the date moves past
 * today), "Every week from when it’s done" (`.+`).
 */
export function repeaterWords(r: Repeater): string {
  const [one, many] = UNIT_WORDS[r.unit]
  const every = r.n === 1 ? `Every ${one}` : `Every ${r.n} ${many}`
  if (r.kind === '++') return `${every}, skipping missed ones`
  if (r.kind === '.+') return `${every} from when it’s done`
  return every
}

function toDate(p: DateTime): Date {
  return new Date(p.y, p.m - 1, p.d, p.time?.h ?? 0, p.time?.min ?? 0)
}

function fromDate(d: Date, timed: boolean): DateTime {
  return {
    y: d.getFullYear(),
    m: d.getMonth() + 1,
    d: d.getDate(),
    time: timed ? { h: d.getHours(), min: d.getMinutes() } : null,
  }
}

/**
 * `p` moved by `n` units. Months and years roll over as Emacs's do: 31
 * January and a month is 3 March. Hours on a stamp with no time move it by
 * whole days, at least one.
 */
function shift(p: DateTime, n: number, unit: Unit): DateTime {
  const d = toDate(p)
  if (unit === 'h' && p.time === null) d.setDate(d.getDate() + Math.max(1, Math.round(n / 24)))
  else if (unit === 'h') d.setHours(d.getHours() + n)
  else if (unit === 'd') d.setDate(d.getDate() + n)
  else if (unit === 'w') d.setDate(d.getDate() + 7 * n)
  else if (unit === 'm') d.setMonth(d.getMonth() + n)
  else d.setFullYear(d.getFullYear() + n)
  return fromDate(d, p.time !== null)
}

/** Whole days from `a` to `b`, by their dates. */
function daysBetween(a: DateTime, b: DateTime): number {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000)
}

/** Where a repeating value goes when its task is done at `now`. */
function repeated(v: DateValue, r: Repeater, now: Date): DateValue {
  let start: DateTime
  if (r.kind === '+') start = shift(v.start, r.n, r.unit)
  else if (r.kind === '++') {
    start = shift(v.start, r.n, r.unit)
    for (let i = 0; i < 100_000 && toDate(start) <= now; i++) start = shift(start, r.n, r.unit)
  } else if (r.unit === 'h' && v.start.time !== null) {
    start = shift(fromDate(now, true), r.n, 'h')
  } else {
    const today: DateTime = { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate(), time: v.start.time }
    start = shift(today, r.n, r.unit)
  }
  if (v.end === null) return { start, end: null }
  // The end keeps its distance from the start.
  const days = daysBetween(v.start, start)
  const end = fromDate(
    new Date(v.end.y, v.end.m - 1, v.end.d + days, v.end.time?.h ?? 0, v.end.time?.min ?? 0),
    v.end.time !== null,
  )
  if (r.unit === 'h' && start.time !== null && v.start.time !== null && end.time !== null) {
    const minutes = (toDate(start).getTime() - toDate(v.start).getTime()) / 60_000
    return { start, end: fromDate(new Date(toDate(v.end).getTime() + minutes * 60_000), true) }
  }
  return { start, end }
}

/** Active stamps, a `--` range taken whole. */
const STAMPS = /<\d{4}-\d{2}-\d{2}[^<>\n]*>(?:--<\d{4}-\d{2}-\d{2}[^<>\n]*>)?/g

/**
 * `text` with every active stamp that carries a repeater moved on, as Emacs
 * moves them when a repeating task is done (docs/plans/datetime.md, DT3).
 * Null when no stamp in it repeats.
 */
export function repeatOrgDates(text: string, now: Date): string | null {
  let changed = false as boolean
  const out = text.replace(STAMPS, (stamp) => {
    const read = parseOrgDate(stamp)
    const r = read === null ? null : repeaterOf(read.cookies)
    if (read === null || r === null) return stamp
    changed = true
    return formatOrgDate(repeated(read.value, r, now), read.cookies)
  })
  return changed ? out : null
}
