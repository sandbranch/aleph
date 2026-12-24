// What the continuous calendar's specs share: dates on the app's pinned clock, a
// datetree to write them into, and the reads of the list (the day at the
// trail's line, the headings, a press on the trail's buttons).

import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const pad = (n: number) => String(n).padStart(2, '0')

/** The time the app's clock starts at in these specs (`launchOn`, docs/plans/app-clock.md): `dated(0)` is its day. */
export const CALENDAR_NOW = '2026-03-18T10:00:00'

/** The date `offset` days from today, on the app's pinned clock. */
export function dated(offset: number) {
  const d = new Date(CALENDAR_NOW)
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + offset)
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), weekday: present(DAYS[d.getDay()]) }
}

/**
 * A day's name as its heading reads it: "Friday, 16 October", and a day of
 * another year names its year, "Friday, 1 January 2027" (the answer,
 * 2026-10-28), so the spec holds on a date whose days cross a new year.
 */
export function dayName(offset: number): string {
  const t = dated(offset)
  const year = t.y === new Date(CALENDAR_NOW).getFullYear() ? '' : ` ${String(t.y)}`
  return `${t.weekday}, ${t.d} ${String(MONTHS[t.m - 1])}${year}`
}

/** A datetree holding these days, each with its rows, and its ID if given. */
export function datetree(days: Array<{ offset: number; rows: string[]; id?: string }>): string {
  const byYear = new Map<number, Map<number, string[]>>()
  for (const { offset, rows, id } of [...days].sort((a, b) => a.offset - b.offset)) {
    const t = dated(offset)
    const months = byYear.get(t.y) ?? new Map<number, string[]>()
    byYear.set(t.y, months)
    const list = months.get(t.m) ?? []
    months.set(t.m, list)
    list.push(`***** ${t.y}-${pad(t.m)}-${pad(t.d)} ${t.weekday}\n${id === undefined ? '' : drawer(id)}${rows.map((r) => `****** ${r}\n`).join('')}`)
  }
  let out = ''
  for (const [y, months] of [...byYear].sort((a, b) => a[0] - b[0])) {
    out += `*** ${y}\n`
    for (const [m, list] of [...months].sort((a, b) => a[0] - b[0])) out += `**** ${y}-${pad(m)} ${String(MONTHS[m - 1])}\n${list.join('')}`
  }
  return out
}

/** The heading of the day at the trail's line. */
export const dayAtLine = (page: Page) =>
  page.evaluate(() => {
    const inPage = <T>(v: T | null | undefined): T => {
      if (v === null || v === undefined) throw new Error('expected a value')
      return v
    }
    const scroller = inPage(document.querySelector<HTMLElement>('.app-main'))
    const trail = document.querySelector<HTMLElement>('.sticky-trail')
    const line =
      trail?.dataset.stuck === 'true'
        ? trail.getBoundingClientRect().bottom
        : scroller.getBoundingClientRect().top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0)
    const at = [...document.querySelectorAll<HTMLElement>('.day-stream .outline-window-item:not(.is-pinned-away)')].find(
      (el) => el.getBoundingClientRect().bottom > line + 1,
    )
    return at?.querySelector('.day-heading-label')?.textContent ?? null
  })

/** The headings around the line, in the list's order. */
export const headings = (page: Page) => page.locator('.day-stream .outline-window-item .day-heading-label').allTextContents()

/**
 * A press on a control by where it is: a locator's click scrolls its target
 * into view first, and the trail's buttons sit in the scroller's top padding.
 */
export async function press(page: Page, label: string) {
  const box = present(await page.locator('.sticky-trail').getByRole('button', { name: label, exact: true }).boundingBox())
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

export async function continuous(page: Page) {
  await page.evaluate(() => window.aleph.setWorkspaceSettings({ calendar: { continuous: true } }))
  await page.reload()
  await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
  await expect(page.locator('.day-stream')).toBeVisible()
  await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
}

/** A day the index holds, shown as its row, open as a heading. */
export const madeDay = (page: Page, offset: number) =>
  page.locator('.outline-item.is-day-heading', { has: page.locator('.day-heading-label', { hasText: dayName(offset) }) })
/** A date with no day: its muted heading and a + row. */
export const neverMade = (page: Page, offset: number) =>
  page.locator('.day-stream-day.is-empty', { has: page.locator('.day-heading-label', { hasText: dayName(offset) }) })
