// The app's one clock (backlog #1325, docs/plans/app-clock.md): a test pins
// the day with `ALEPH_NOW` at launch, and the main process and the window both
// name it. Today's page is the window's read of the day it shows, and
// `peek_today` the main process's answer to which day today is.

import { expect, test } from '@playwright/test'
import { dayBlockId, type CalendarPath } from '@aleph/shared'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A row
${drawer('ac000000-0000-4000-a000-000000000001')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

test('a launch on 2 March 2026 at 10:00 opens on that day, in the window and in the main process', async () => {
  const ws = await launchWith(ORG, { now: '2026-03-02T10:00:00' })
  const { page } = ws
  try {
    // The Calendar opens on today's page: the window names the day and marks it as today.
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.section-title')).toHaveText('Monday, 2 March')
    await expect(page.locator('.section-title-wrapper .today-marker')).toBeVisible()

    // The main process's today is the same day, the one the Calendar made.
    const today = await page.evaluate(() => window.aleph.invoke<CalendarPath | null>('peek_today', {}))
    expect(today?.dayId).toBe(dayBlockId(2026, 3, 2))
  } finally {
    await ws.close()
  }
})
