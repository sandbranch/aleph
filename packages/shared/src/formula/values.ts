// Values and how they meet (FX1, docs/plans/fx1-the-formula-language.md §4):
// errors, dates without serial numbers, text, and the comparison the
// spreadsheets use (numbers before text before booleans, text without
// regard to case).

import type { ComparisonOp, FormulaErrorCode, FormulaValue, FormulaWhy } from '../types/formula.js'
import { compareNumbers, formatNumber } from './numbers.js'

export type ErrorValue = Extract<FormulaValue, { kind: 'error' }>
export type DateValue = Extract<FormulaValue, { kind: 'date' }>

export const EMPTY: FormulaValue = { kind: 'empty' }

export function num(value: number): FormulaValue {
  if (!Number.isFinite(value)) return fail('#NUM!', 'out-of-range')
  return { kind: 'number', value: Object.is(value, -0) ? 0 : value }
}

export function text(value: string): FormulaValue {
  return { kind: 'text', value }
}

export function bool(value: boolean): FormulaValue {
  return { kind: 'boolean', value }
}

export function fail(code: FormulaErrorCode, why: FormulaWhy): ErrorValue {
  return { kind: 'error', code, why }
}

export const ERRORS = {
  parse: fail('#ERROR!', 'parse'),
  arguments: fail('#ERROR!', 'arguments'),
  name: fail('#NAME?', 'unknown-name'),
  notNumber: fail('#VALUE!', 'not-a-number'),
  listAsValue: fail('#VALUE!', 'list-as-value'),
  wrongType: fail('#VALUE!', 'wrong-type'),
  notBlock: fail('#VALUE!', 'not-a-block'),
  divZero: fail('#DIV/0!', 'division-by-zero'),
  listsDiffer: fail('#VALUE!', 'lists-differ'),
  trashed: fail('#REF!', 'trashed'),
  cycle: fail('#REF!', 'cycle'),
  fieldGone: fail('#REF!', 'field-gone'),
  unknownField: fail('#NAME?', 'unknown-field'),
  perNode: fail('#VALUE!', 'per-node'),
  noAncestor: fail('#REF!', 'no-ancestor'),
  untagged: fail('#REF!', 'untagged'),
  notALevel: fail('#NUM!', 'not-a-level'),
  badCount: fail('#VALUE!', 'bad-count'),
  notFound: fail('#VALUE!', 'not-found'),
  noMatch: fail('#N/A', 'no-match'),
  badPattern: fail('#VALUE!', 'bad-pattern'),
  badFormat: fail('#VALUE!', 'bad-format'),
  notANode: fail('#VALUE!', 'not-a-node'),
  notNodes: fail('#VALUE!', 'not-nodes'),
  badOrder: fail('#VALUE!', 'bad-order'),
  title: fail('#VALUE!', 'title'),
  tooLong: fail('#NUM!', 'out-of-range'),
} as const

// Days, counted from 1970-01-01 (Howard Hinnant's `days_from_civil`), so a
// date's arithmetic never shows a serial number.

function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y
  const era = Math.floor(yy / 400)
  const yoe = yy - era * 400
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}

function civilFromDays(z: number): [number, number, number] {
  const zz = z + 719468
  const era = Math.floor(zz / 146097)
  const doe = zz - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp + (mp < 10 ? 3 : -9)
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d]
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** A date value for a day (`YYYY-MM-DD`) and, when it has one, its time in minutes. */
export function date(day: string, minutes?: number): DateValue {
  return minutes === undefined ? { kind: 'date', day } : { kind: 'date', day, minutes }
}

/** The date's place on the line of days: its day's number, its time a fraction. */
export function dayNumber(d: DateValue): number {
  const m = DAY.exec(d.day)
  if (m === null) return NaN
  return daysFromCivil(Number(m[1]), Number(m[2]), Number(m[3])) + (d.minutes ?? 0) / 1440
}

/** The date `n` days from the line's start; it keeps a time when it had one or `n` holds a fraction. */
export function fromDayNumber(n: number, withTime: boolean): FormulaValue {
  if (!Number.isFinite(n)) return fail('#NUM!', 'out-of-range')
  let whole = Math.floor(n)
  let minutes = Math.round((n - whole) * 1440)
  if (minutes === 1440) {
    whole++
    minutes = 0
  }
  const [y, mo, d] = civilFromDays(whole)
  const day = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  return withTime || minutes !== 0 ? date(day, minutes) : date(day)
}

/** A date written as text: its day, and its time when it has one. */
function dateText(d: DateValue): string {
  if (d.minutes === undefined) return d.day
  const h = Math.floor(d.minutes / 60)
  const m = d.minutes % 60
  return `${d.day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** A day written as text (`2026-12-01`) read back as a date; null when it isn't one. */
export function readDay(t: string): DateValue | null {
  const s = t.trim()
  if (!DAY.test(s)) return null
  const d = date(s)
  const back = fromDayNumber(dayNumber(d), false)
  return back.kind === 'date' && back.day === s ? d : null
}

/** A value joined into text (`&`): numbers with 15 significant digits, booleans as 1 and 0, as LibreOffice joins them. */
export function toText(v: FormulaValue, mark: '.' | ','): string {
  switch (v.kind) {
    case 'number':
      return formatNumber(v.value, mark)
    case 'text':
      return v.value
    case 'boolean':
      return v.value ? '1' : '0'
    case 'date':
      return dateText(v)
    case 'empty':
      return ''
    case 'error':
      return v.code
  }
}

const COLLATOR = new Intl.Collator('en', { sensitivity: 'accent' })

/** Text compared as the spreadsheets compare it: without regard to case. */
export function compareText(a: string, b: string): -1 | 0 | 1 {
  const c = COLLATOR.compare(a, b)
  return c < 0 ? -1 : c > 0 ? 1 : 0
}

/** A boolean as LibreOffice reads it wherever it is compared, counted or matched: the number 1 or 0. */
export function asNumberIfBoolean(v: FormulaValue): FormulaValue {
  return v.kind === 'boolean' ? num(v.value ? 1 : 0) : v
}

/** `compareValues` when either side is empty, which takes the other side's kind; null when neither is. */
function compareWithEmpty(a: FormulaValue, b: FormulaValue): -1 | 0 | 1 | ErrorValue | null {
  if (a.kind === 'empty' && b.kind === 'empty') return 0
  if (a.kind === 'empty') return b.kind === 'date' ? -1 : compareValues(zeroOf(b), b)
  if (b.kind === 'empty') return a.kind === 'date' ? 1 : compareValues(a, zeroOf(a))
  return null
}

/**
 * Two values compared, -1, 0 or 1; an error when either is one, or when a
 * date meets anything but a date or an empty value. Numbers (booleans among
 * them, as 1 and 0) come before text; an empty value takes the other side's
 * kind, 0 or "".
 */
export function compareValues(x: FormulaValue, y: FormulaValue): -1 | 0 | 1 | ErrorValue {
  const a = asNumberIfBoolean(x)
  const b = asNumberIfBoolean(y)
  if (a.kind === 'error') return a
  if (b.kind === 'error') return b
  const withEmpty = compareWithEmpty(a, b)
  if (withEmpty !== null) return withEmpty
  if (a.kind === 'date' || b.kind === 'date') {
    if (a.kind !== 'date' || b.kind !== 'date') return ERRORS.wrongType
    return compareNumbers(dayNumber(a), dayNumber(b))
  }
  if (a.kind === 'number' && b.kind === 'number') return compareNumbers(a.value, b.value)
  if (a.kind === 'text' && b.kind === 'text') return compareText(a.value, b.value)
  return a.kind === 'number' ? -1 : 1
}

export type { ComparisonOp } from '../types/formula.js'

/**
 * What a column holds of an item without making it (`FormulaColumn.compare`,
 * backlog #1713): a number, nothing, text whose words are never read, a date
 * as its day's number. Any other item (a truth, a link, an error, a formula's
 * result) is read on its own.
 */
export type HeldItem = 'number' | 'empty' | 'text' | 'date'

/** The one value a column's items are compared with, read once: a number (a truth as 1 or 0), or a date as its day's number. */
export interface HeldOperand {
  readonly date: boolean
  readonly n: number
}

/** `v` as a column compares its items with it; null for text, an empty value or an error, which the items' own reading answers. */
export function heldOperand(v: FormulaValue): HeldOperand | null {
  if (v.kind === 'number') return { date: false, n: v.value }
  if (v.kind === 'boolean') return { date: false, n: v.value ? 1 : 0 }
  if (v.kind !== 'date') return null
  const n = dayNumber(v)
  return Number.isFinite(n) ? { date: true, n } : null
}

/**
 * An item a column holds (`n` its number or its day's number) compared with
 * the operand, -1, 0 or 1, as `compareValues` compares the item with the
 * value: an empty item as 0, or before a date; text after a number. Null
 * where `compareValues` gives an error (a date against a number, a number or
 * text against a date), which the item's own reading gives.
 */
export function compareHeld(item: HeldItem, n: number, to: HeldOperand): -1 | 0 | 1 | null {
  switch (item) {
    case 'number':
      return to.date ? null : compareNumbers(n, to.n)
    case 'empty':
      return to.date ? -1 : compareNumbers(0, to.n)
    case 'text':
      return to.date ? null : 1
    case 'date':
      return to.date ? compareNumbers(n, to.n) : null
  }
}

/** The operator that holds of `b` and `a` when `op` holds of `a` and `b`: `5 < list` is `list > 5`. */
export function turnedRound(op: ComparisonOp): ComparisonOp {
  switch (op) {
    case '<':
      return '>'
    case '>':
      return '<'
    case '<=':
      return '>='
    case '>=':
      return '<='
    default:
      return op
  }
}

/** Whether `c`, a comparison's -1, 0 or 1, satisfies `op`. */
export function holds(op: ComparisonOp, c: -1 | 0 | 1): boolean {
  switch (op) {
    case '=':
      return c === 0
    case '<>':
      return c !== 0
    case '<':
      return c < 0
    case '>':
      return c > 0
    case '<=':
      return c <= 0
    case '>=':
      return c >= 0
  }
}

function zeroOf(v: FormulaValue): FormulaValue {
  return v.kind === 'text' ? text('') : num(0)
}
