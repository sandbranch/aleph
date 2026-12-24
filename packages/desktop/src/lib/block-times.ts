// What a bullet's tooltip says about a block's times (Miguel's design of
// 2026-10-08, TASKS.md, Outliner): "Created 3 Oct 2026 · Edited 8 Oct,
// 14:03". Every block keeps `:CREATED:` and `:UPDATED:` across launches
// (docs/plans/row-ids-and-times.md); "edited" is the block's own text and
// fields, and an edit to a row under it leaves it alone. A clone shows its
// node's times. The year on Edited shows when it isn't this one, as a date
// link's does (lib/day-years.ts).

// Made once: every row's bullet asks on every render, and a formatter made
// for each call (`toLocaleDateString` with options) cost a day of the
// continuous calendar a quarter of a second as it mounted (2026-10-16).
import { nowDate } from '@aleph/shared/clock'

const withYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const withoutYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const date = (ms: number, year: boolean) => (year ? withYear : withoutYear).format(ms)
const time = (ms: number) => clock.format(ms)

/** The tooltip's text, or undefined for a block with no times (a block made before they were kept). */
export function blockTimesTitle(createdAt: number, updatedAt: number, now = nowDate()): string | undefined {
  if (!(createdAt > 0)) return undefined
  const created = `Created ${date(createdAt, true)}`
  // Never edited: the time of its making says it all.
  if (!(updatedAt > createdAt) || Math.floor(updatedAt / 60_000) === Math.floor(createdAt / 60_000)) {
    return `${created}, ${time(createdAt)}`
  }
  const thisYear = new Date(updatedAt).getFullYear() === now.getFullYear()
  return `${created} · Edited ${date(updatedAt, !thisYear)}, ${time(updatedAt)}`
}
