// A week as the weekly review counts it (docs/plans/weekly-review.md): it
// starts on Monday, and is named by that Monday's date, `YYYY-MM-DD`. The
// arithmetic is done in UTC on the date alone, so a change of the clocks never
// moves a day.

import { dayString } from './date-value.js'

const DAY_MS = 86_400_000

/** `iso` moved by `days`, either way. */
export function addIsoDays(iso: string, days: number): string {
  const at = new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS)
  return dayString({ y: at.getUTCFullYear(), m: at.getUTCMonth() + 1, d: at.getUTCDate() })
}

/** The Monday of the week `iso` falls in. */
export function weekStartOf(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay()
  return addIsoDays(iso, -((day + 6) % 7))
}

/** Whether `value` is a date written `YYYY-MM-DD`. */
export function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && addIsoDays(value, 0) === value
}
