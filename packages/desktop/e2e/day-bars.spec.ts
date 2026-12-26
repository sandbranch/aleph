// How full each day is, in the calendar picker (TASKS.md, Calendar & dates,
// the answers of 2026-11-13): a bar under a day's number, 2px tall, as
// wide as the rows under the day, every level down, on a curve to the
// calendar's busiest day; no bar for a day with none; every day's number on
// one line, bar or none.

import { expect, test } from '@playwright/test'
import { dayHeading, monthHeading, present } from '@aleph/shared'
import { gotoSection, launchOn } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const now = new Date(NOW)
const Y = now.getFullYear()
const M = now.getMonth() + 1
const before = new Date(Y, M - 2, 1)
let n = 0
const id = () => `db000000-0000-4000-a000-${String(++n).padStart(12, '0')}`
const rows = (count: number, depth: number) => Array.from({ length: count }, (_, i) => `${'*'.repeat(depth)} row ${i}\n${drawer(id())}`).join('')

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${before.getFullYear()}
${drawer(id())}**** ${monthHeading(before.getFullYear(), before.getMonth() + 1)}
${drawer(id())}***** ${dayHeading(before.getFullYear(), before.getMonth() + 1, 1)}
${drawer(id())}${rows(9, 6)}${before.getFullYear() === Y ? '' : `*** ${Y}\n${drawer(id())}`}**** ${monthHeading(Y, M)}
${drawer(id())}***** ${dayHeading(Y, M, 1)}
${drawer(id())}****** A row
${drawer(id())}******* Its row
${drawer(id())}***** ${dayHeading(Y, M, 2)}
${drawer(id())}****** One row
${drawer(id())}`

test('a day’s bar is as wide as its rows, every level down, on a curve to the busiest day', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    const box = present(await page.locator('.calendar-nav-pick').first().boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    const cell = (d: number) => picker.locator('.calendar-date-picker-cell', { has: page.locator('.calendar-date-picker-cell-num', { hasText: new RegExp(`^${d}$`) }) }).first()
    const width = (d: number) => cell(d).locator('.calendar-date-picker-cell-bar').evaluate((el) => el.getBoundingClientRect().width)
    // Two rows under the 1st, one under the 2nd, nine under the busiest day.
    const curve = (r: number) => 2 + 18 * (Math.log1p(r) / Math.log1p(9))
    await expect.poll(() => width(1)).toBeCloseTo(curve(2), 1)
    expect(await width(2)).toBeCloseTo(curve(1), 1)
    expect(await width(3)).toBe(0)
    await expect(cell(1).locator('.calendar-date-picker-cell-bar')).toHaveAttribute('aria-label', '2 rows')
    // The numbers on one line, bar or none; the bar centred under its number.
    // The 2nd and the 3rd share a week: the 1st is a Sunday, which ends one.
    const numTop = (d: number) => cell(d).locator('.calendar-date-picker-cell-num').evaluate((el) => el.getBoundingClientRect().top)
    expect(await numTop(2)).toBeCloseTo(await numTop(3), 1)
    const centres = await cell(1).evaluate((el) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const num = inPage(el.querySelector('.calendar-date-picker-cell-num')).getBoundingClientRect()
      const bar = inPage(el.querySelector('.calendar-date-picker-cell-bar')).getBoundingClientRect()
      return [num.left + num.width / 2, bar.left + bar.width / 2, bar.height]
    })
    expect(Math.abs(present(centres[0]) - present(centres[1]))).toBeLessThanOrEqual(0.75)
    expect(centres[2]).toBeCloseTo(2, 1)
  } finally {
    await ws.close()
  }
})
