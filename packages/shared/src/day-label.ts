// A calendar day's name, one format everywhere: "Friday, 25 September", and
// "Thursday, 27 December 2012" for a day of another year (your answer,
// 2026-10-28). The day block's own content is its datetree heading
// (`2026-09-25 Friday`, calendar-names.ts), so every surface that shows a
// day, in the renderer or the main process, names it through this.

import { nowDate } from './clock.js'

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

/**
 * When a day's name gives its year: for a day of another year than this one,
 * or never, where the year shows beside it (a crumb under its year's crumb)
 * or the name is written where a load reads it back.
 */
export type DayYear = 'other-years' | 'never'

export function formatDayLabel(dayNum: number, monthName: string, year: number, withYear: DayYear = 'other-years'): string {
  const monthIndex = MONTH_NAMES.indexOf(monthName)
  if (monthIndex === -1) return String(dayNum)
  const date = new Date(year, monthIndex, dayNum)
  const weekday = DAY_NAMES[date.getDay()]
  const name = `${String(weekday)}, ${dayNum} ${monthName}`
  return withYear === 'other-years' && year !== nowDate().getFullYear() ? `${name} ${year}` : name
}
