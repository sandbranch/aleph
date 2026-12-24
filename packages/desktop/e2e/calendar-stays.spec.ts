// A year, a month or a day of the Calendar stays at its date (#1334): none
// takes a drag or a drop of itself, and Tab, Cmd+Shift+↓ and a paste on a
// selection holding one do nothing and ring the bell. A year's or a month's
// page takes no row by hand: a paste there rings too. A day stays where rows
// go, and a day's row still drags to another day. The main process refuses
// such a move too (`assertCalendarStays`, calendar-stays.test.ts). A year or
// a month takes no delete either (#1871): its menu leaves Delete off, and
// Backspace or a cut on it selected ring and change nothing, while a day's
// menu still offers Delete.

import { expect, test } from '@playwright/test'
import { launchOn, workspaceText, type Workspace } from './workspace.js'
import type { Locator, Page } from 'playwright'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')

// This month's 10th and 12th, and the 5th of another month of the same year.
const now = new Date(NOW)
const y = now.getFullYear()
const m = now.getMonth() + 1
const other = m === 12 ? 11 : m + 1
const day = (month: number, d: number) => `${y}-${pad(month)}-${pad(d)} ${String(DAYS[new Date(y, month - 1, d).getDay()])}`
const monthHeading = (month: number) => `**** ${y}-${pad(month)} ${String(MONTHS[month - 1])}\n`
const monthOf = (month: number, days: string) => `${monthHeading(month)}${days}`
const THIS_MONTH = monthOf(m, `***** ${day(m, 10)}\n****** tenth one\n****** tenth two\n***** ${day(m, 12)}\n****** twelfth one\n`)
const OTHER_MONTH = monthOf(other, `***** ${day(other, 5)}\n****** fifth one\n`)

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${y}
${other < m ? OTHER_MONTH + THIS_MONTH : THIS_MONTH + OTHER_MONTH}`

/** A calendar row by the words its label holds. */
const calendarRow = (page: Page, words: RegExp): Locator => page.locator('.outline-item-row:has(.calendar-label)', { hasText: words }).first()
const dayRow = (page: Page, d: number) => calendarRow(page, new RegExp(`, ${d} `))
const rowOf = (page: Page, text: string) => page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: text }) }).first()

async function openMonth(page: Page): Promise<void> {
  await page
    .locator('.breadcrumb-bar .crumb', { hasText: present(MONTHS[m - 1]) })
    .first()
    .click()
  await expect(page.locator('.section-title')).toHaveText(`${String(MONTHS[m - 1])} ${y}`)
}

async function openYear(page: Page): Promise<void> {
  await page
    .locator('.breadcrumb-bar .crumb', { hasText: String(y) })
    .first()
    .click()
  await expect(calendarRow(page, new RegExp(present(MONTHS[other - 1])))).toBeVisible()
}

/** The folder's text once the writes the launch makes have settled. */
async function settled(ws: Workspace): Promise<string> {
  await ws.page.waitForTimeout(1500)
  return workspaceText(ws.dir)
}

/** Press on `from`'s bullet and move to `to` (x into its text, y at its middle), as a drag does. */
async function dragBullet(page: Page, from: Locator, to: { x: number; y: number }): Promise<void> {
  const bullet = present(await from.locator('.outline-item-bullet').first().boundingBox())
  await page.mouse.move(bullet.x + bullet.width / 2, bullet.y + bullet.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
}

/** No drag started: no source row, no line, no drop box. */
async function noDrag(page: Page): Promise<void> {
  await expect(page.locator('body.outliner-dnd-active')).toHaveCount(0)
  await expect(page.locator('.is-drag-source, .outliner-dnd-indicator, .outliner-dnd-drop-on')).toHaveCount(0)
}

/**
 * Presses `key` and waits for the bell on `row`. The bell lasts 320 ms, so a
 * stall longer than that between the key and the first look would miss it:
 * the row is watched from before the key.
 */
async function rings(page: Page, row: Locator, key: string): Promise<void> {
  await row.evaluate((el) => {
    el.removeAttribute('data-rang')
    new MutationObserver((_, watch) => {
      if (!el.hasAttribute('data-bell')) return
      el.setAttribute('data-rang', '')
      watch.disconnect()
    }).observe(el, { attributeFilter: ['data-bell'] })
  })
  await page.keyboard.press(key)
  await expect(row).toHaveAttribute('data-rang', '')
}

test('on a month’s page a day takes no drag, and a day’s row still moves to another day', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await openMonth(page)
    await dayRow(page, 10).locator('.outline-item-bullet').first().click()
    await expect(rowOf(page, 'tenth two')).toBeVisible()
    const before = await settled(ws)

    // The 12th dragged onto the 10th, into it: no drag starts, nothing moves.
    const tenth = present(await dayRow(page, 10).boundingBox())
    await dragBullet(page, dayRow(page, 12), { x: tenth.x + 120, y: tenth.y + tenth.height / 2 })
    await noDrag(page)
    await page.mouse.up()
    expect(await settled(ws)).toBe(before)

    // A day's row is the page's: dropped below the 12th's row, it lands in the 12th.
    await dayRow(page, 12).locator('.outline-item-bullet').first().click()
    await expect(rowOf(page, 'twelfth one')).toBeVisible()
    const target = present(await rowOf(page, 'twelfth one').boundingBox())
    const twoBullet = present(await rowOf(page, 'tenth two').locator('.outline-item-bullet').first().boundingBox())
    await dragBullet(page, rowOf(page, 'tenth two'), { x: twoBullet.x + twoBullet.width / 2, y: target.y + target.height - 2 })
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await page.mouse.up()
    await expect
      .poll(() => {
        const text = workspaceText(ws.dir)
        return text.indexOf('****** tenth two') > text.indexOf(`***** ${day(m, 12)}`)
      })
      .toBe(true)
  } finally {
    await ws.close()
  }
})

test('on a year’s page a month dragged into a day takes no drag, and nothing moves', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await openYear(page)
    const month = calendarRow(page, new RegExp(present(MONTHS[m - 1])))
    await month.locator('.outline-item-bullet').first().click()
    await expect(dayRow(page, 10)).toBeVisible()
    const before = await settled(ws)

    const tenth = present(await dayRow(page, 10).boundingBox())
    await dragBullet(page, calendarRow(page, new RegExp(present(MONTHS[other - 1]))), { x: tenth.x + 140, y: tenth.y + tenth.height / 2 })
    await noDrag(page)
    await page.mouse.up()
    expect(await settled(ws)).toBe(before)
  } finally {
    await ws.close()
  }
})

test('on a year’s page a row dragged to the nest line of a collapsed month shows the not-allowed line, and nothing moves', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await openYear(page)
    await calendarRow(page, new RegExp(present(MONTHS[m - 1])))
      .locator('.outline-item-bullet')
      .first()
      .click()
    await dayRow(page, 10).locator('.outline-item-bullet').first().click()
    await expect(rowOf(page, 'tenth two')).toBeVisible()
    const before = await settled(ws)

    // One indent right of the other month's bullet, in its lower half: the line a collapsed row offers.
    const month = calendarRow(page, new RegExp(present(MONTHS[other - 1])))
    const row = present(await month.boundingBox())
    const bullet = present(await month.locator('.outline-item-bullet').first().boundingBox())
    await dragBullet(page, rowOf(page, 'tenth two'), { x: bullet.x + bullet.width / 2 + 24, y: row.y + row.height * 0.75 })
    await expect(page.locator('.outliner-dnd-indicator.is-invalid')).toHaveCount(1)
    await page.mouse.up()
    expect(await settled(ws)).toBe(before)
  } finally {
    await ws.close()
  }
})

test('Tab, Cmd+Shift+↓ and a paste on a selected day ring and change nothing; so do a paste and Enter on a month’s page', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await openMonth(page)
    const twelfth = dayRow(page, 12)
    await twelfth.locator('.calendar-label').click({ modifiers: ['ControlOrMeta'] })
    await expect(page.locator('.outline-item-row.is-selected')).toHaveCount(1)
    await expect(twelfth).toHaveClass(/is-selected/u)
    const before = await settled(ws)

    // Tab would put the 12th under the 10th.
    await rings(page, twelfth, 'Tab')
    expect(await settled(ws)).toBe(before)

    // Cmd+Shift+↑ would put the 12th before the 10th; ↓ on the 10th after the 12th.
    await rings(page, twelfth, 'ControlOrMeta+Shift+ArrowUp')
    expect(await settled(ws)).toBe(before)
    const tenth = dayRow(page, 10)
    await tenth.locator('.calendar-label').click({ modifiers: ['ControlOrMeta'] })
    await twelfth.locator('.calendar-label').click({ modifiers: ['ControlOrMeta'] })
    await expect(page.locator('.outline-item-row.is-selected')).toHaveCount(1)
    await expect(tenth).toHaveClass(/is-selected/u)
    await rings(page, tenth, 'ControlOrMeta+Shift+ArrowDown')
    expect(await settled(ws)).toBe(before)

    // A paste after the selected day would land under the month.
    await ws.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), 'pasted by hand')
    await rings(page, tenth, 'ControlOrMeta+v')
    expect(await settled(ws)).not.toContain('pasted by hand')

    // Nothing selected and nothing focused: the end of the month's page.
    await page.keyboard.press('Escape')
    await expect(page.locator('.outline-item-row.is-selected')).toHaveCount(0)
    await page.evaluate(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
    })
    await page.keyboard.press('ControlOrMeta+v')
    await expect(page.locator('.outline-item-row[data-bell]')).toHaveCount(1)
    expect(await settled(ws)).toBe(before)

    // Enter there has no row to type in: it rings and adds none.
    await page.keyboard.press('Enter')
    await expect(page.locator('.outline-item-row[data-bell]')).toHaveCount(1)
    const after = await settled(ws)
    expect(after).not.toContain('pasted by hand')
    expect(after).toBe(before)
  } finally {
    await ws.close()
  }
})

test('a month takes no delete: its menu leaves Delete off, and Backspace or a cut on it selected ring and change nothing (#1871)', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  const deleteItem = page.locator('.block-context-menu-item', { hasText: 'Delete block' })
  try {
    // A day goes with its rows, as a page does: its menu offers Delete.
    await openMonth(page)
    await dayRow(page, 10).locator('.calendar-label').click({ button: 'right' })
    await expect(deleteItem).toBeEnabled()
    await page.keyboard.press('Escape')

    await openYear(page)
    const month = calendarRow(page, new RegExp(present(MONTHS[m - 1])))
    await month.locator('.calendar-label').click({ button: 'right' })
    await expect(deleteItem).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(deleteItem).toHaveCount(0)

    await month.locator('.calendar-label').click({ modifiers: ['ControlOrMeta'] })
    await expect(month).toHaveClass(/is-selected/u)
    const before = await settled(ws)
    await rings(page, month, 'Backspace')
    expect(await settled(ws)).toBe(before)
    await rings(page, month, 'ControlOrMeta+x')
    expect(await settled(ws)).toBe(before)
    await expect(month).toBeVisible()
  } finally {
    await ws.close()
  }
})
