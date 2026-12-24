// A day emptied of its rows, which nothing links to or names, is gone from
// the Calendar's list at the next launch, as it is gone from the files
// (backlog #1350): its date shows as a day never made, muted, with a + row.
// Writing there makes the day again, with its date's id.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { dayBlockId } from '@aleph/shared'
import { gotoSection, launchOn, workspaceText } from './workspace.js'
import { deleteTheEntryForGood, trashBlock } from './trash.js'
import { drawer } from '../test-support/org-headings.js'
import { MONTHS, dated, madeDay, neverMade, pad, CALENDAR_NOW as NOW } from './calendar-days.js'

// The app's clock starts on the day the calendar helpers name (docs/plans/app-clock.md).
const launch = launchOn(NOW)

/** A day's datetree heading, `2026-09-25 Friday`. */
function heading(offset: number): string {
  const t = dated(offset)
  return `${t.y}-${pad(t.m)}-${pad(t.d)} ${t.weekday}`
}

const ROW = 'ed000000-0000-4000-a000-000000000001'

/** A datetree holding today's row and, two days ago, the row the spec takes away. */
function calendar(): string {
  const days = [
    { offset: -2, rows: `****** soon gone\n${drawer(ROW)}` },
    { offset: 0, rows: '****** today one\n' },
  ]
  let out = ''
  let year = -1
  let month = -1
  for (const { offset, rows } of days) {
    const t = dated(offset)
    if (t.y !== year) out += `*** ${t.y}\n`
    if (t.y !== year || t.m !== month) out += `**** ${t.y}-${pad(t.m)} ${String(MONTHS[t.m - 1])}\n`
    year = t.y
    month = t.m
    out += `***** ${heading(offset)}\n${rows}`
  }
  return out
}

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${calendar()}`

/** The Calendar as one list of days (VZ2), kept in the workspace's settings. */
async function continuous(page: Page): Promise<void> {
  await page.evaluate(() => window.aleph.setWorkspaceSettings({ calendar: { continuous: true } }))
  await page.reload()
  await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
  await expect(page.locator('.day-stream')).toBeVisible()
}

test('a day emptied of its rows shows as never made after a relaunch, and writing there makes it again with its date’s id', async () => {
  const ws = await launch(ORG)
  let page = ws.page
  try {
    await continuous(page)
    await expect(madeDay(page, -2).locator('.block-editor-input')).toHaveText(['soon gone'])

    // Its one row deleted for good: the files leave the day out.
    await trashBlock(page, ROW)
    await deleteTheEntryForGood(page)
    await expect.poll(() => workspaceText(ws.dir)).not.toContain(heading(-2))

    // A relaunch on the kept index: the day is gone from the list, as from the files.
    page = await ws.relaunch()
    expect(ws.lastOpen()).toBe('kept')
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect(neverMade(page, -2)).toBeVisible()
    await expect(madeDay(page, -2)).toHaveCount(0)
    await expect(madeDay(page, 0).locator('.block-editor-input')).toHaveText(['today one'])

    // Writing there makes the day again, with its date's id.
    await neverMade(page, -2).locator('.outline-item-add-row').click()
    await page.keyboard.type('back again')
    await expect(madeDay(page, -2).locator('.block-editor-input')).toHaveText(['back again'])
    const t = dated(-2)
    await expect.poll(() => workspaceText(ws.dir)).toContain(heading(-2))
    expect(workspaceText(ws.dir)).toContain(`:ID: ${dayBlockId(t.y, t.m, t.d)}`)
  } finally {
    await ws.close()
  }
})
