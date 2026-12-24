// Bring back on… (backlog #128): a row's menu places the row on a day picked
// from today on, as well as where it is. It shows there that day, it is the
// same row (ticked there, it is ticked at home), the day's file holds its own
// link, and one undo takes it off the day.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchOn } from './workspace.js'
import { rowWithText } from './rows.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const TASK = 'bb128000-0000-4000-a000-000000000001'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** TODO Call the boat yard
${drawer(TASK)}*** Sand the oars
${drawer('bb128000-0000-4000-a000-000000000002')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

const now = new Date(NOW)
const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
const pad = (n: number) => String(n).padStart(2, '0')
const monthFile = (dir: string) => {
  try {
    return readFileSync(join(dir, 'calendar', `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}.org`), 'utf8')
  } catch {
    return ''
  }
}

const picker = (page: Page) => page.locator('.calendar-date-picker')
const cell = (page: Page, day: number) =>
  picker(page)
    .locator('.calendar-date-picker-cell', { has: page.locator('.calendar-date-picker-cell-num', { hasText: new RegExp(`^${day}$`) }) })
    .first()

/** Tomorrow's cell, a month on when tomorrow starts one. */
async function pickTomorrow(page: Page) {
  await expect(picker(page)).toBeVisible()
  if (tomorrow.getMonth() !== now.getMonth()) await picker(page).getByRole('button', { name: 'Next month' }).click()
  await cell(page, tomorrow.getDate()).click()
  await expect(picker(page)).toHaveCount(0)
}

test('Bring back on… places the row on a later day, the same row there, and undo takes it off', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Call the boat yard').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Bring back on…' }).click()
    await expect(picker(page)).toBeVisible()
    // Today and the days after it; the days before are closed.
    await expect(cell(page, now.getDate())).toBeEnabled()
    if (yesterday.getMonth() === now.getMonth()) await expect(cell(page, yesterday.getDate())).toBeDisabled()
    await pickTomorrow(page)

    // The day's file holds the row's own link, which Emacs follows.
    await expect.poll(() => monthFile(ws.dir)).toContain(`[[id:${TASK}]`)
    // Still at home, where it was.
    await expect(rowWithText(page, 'Call the boat yard')).toHaveCount(1)

    // One undo takes it off the day; redo puts it back.
    await page.mouse.click(1200, 880)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => monthFile(ws.dir)).not.toContain(`[[id:${TASK}]`)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => monthFile(ws.dir)).toContain(`[[id:${TASK}]`)

    // On the day itself it shows, and a tick there is the row's tick.
    await gotoSection(page, 'Calendar')
    const pick = present(await page.locator('.calendar-nav-pick').first().boundingBox())
    await page.mouse.click(pick.x + pick.width / 2, pick.y + pick.height / 2)
    await pickTomorrow(page)
    const onTheDay = rowWithText(page, 'Call the boat yard')
    await expect(onTheDay).toHaveCount(1)
    await onTheDay.locator(':scope > .task-checkbox').click()
    await expect(onTheDay.locator(':scope > .task-checkbox')).toHaveAttribute('aria-checked', 'true')
    await gotoSection(page, 'Notebook')
    await expect(rowWithText(page, 'Call the boat yard').locator(':scope > .task-checkbox')).toHaveAttribute('aria-checked', 'true')
    // A row with nothing but its text offers it too; a day's title doesn't (calendar-title-menu.spec.ts).
    await rowWithText(page, 'Sand the oars').click({ button: 'right' })
    await expect(page.locator('.block-context-menu-item', { hasText: 'Bring back on…' })).toBeVisible()
    await page.keyboard.press('Escape')
  } finally {
    await ws.close()
  }
})
