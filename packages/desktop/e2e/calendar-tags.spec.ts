// Settings › Calendar › Tags (backlog #59, docs/plans/calendar-tags.md): a
// tag for every year, month and day, chosen with the row the PDFs' default
// tag uses. A day then shows the tag's properties with no chip on it, and
// nothing is written for it until one is filled: the file then holds the
// value under the day, its heading with no tag. Choosing None takes the tag
// off and leaves the value. The choice is the workspace's setting, kept
// across a launch.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchOn, openFieldFromTray, workspaceText } from './workspace.js'
import { fieldOf } from './value-cells.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')

const ENTRY_TAG = 'ca000000-0000-4000-a000-000000000001'
const WEATHER = 'cb000000-0000-4000-a000-000000000001'

/** Today's datetree heading, `2026-09-25 Friday`. */
function todayHeading(): string {
  const d = new Date(NOW)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${present(DAYS[d.getDay()])}`
}

/** A datetree holding one row today. */
function calendar(): string {
  const d = new Date(NOW)
  return `*** ${d.getFullYear()}\n**** ${d.getFullYear()}-${pad(d.getMonth() + 1)} ${present(MONTHS[d.getMonth()])}\n***** ${todayHeading()}\n****** written today\n`
}

// #entry gives its nodes a Weather property.
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${calendar()}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** entry
${drawer(ENTRY_TAG)}**** Fields
${drawer('cc000000-0000-4000-a000-000000000001', ':KIND: fields\n')}***** [[ref:${WEATHER}][Weather]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** Weather
${drawer(WEATHER, ':TYPE: free\n:MULTI: false\n')}`

/** The day's tag as the workspace's settings file keeps it: the tag's id, or null. */
function dayTagInFile(dir: string): string | null {
  const file = JSON.parse(readFileSync(join(dir, '.aleph', 'settings.json'), 'utf8')) as { calendarTags?: { day?: string | null } }
  return file.calendarTags?.day ?? null
}

/** Settings › Calendar, open. */
async function openCalendarSettings(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
  await expect(page.locator('.settings-group-title')).toHaveText(['Tags'])
}

/** The row of Settings › Calendar › Tags labelled `label`, and its button. */
const levelRow = (page: Page, label: string) => page.locator('.settings-item', { has: page.locator('.settings-item-label', { hasText: label }) })
const levelButton = (page: Page, label: string) => levelRow(page, label).locator('.settings-default-tag')

/** The tag's property waiting on the page, empty: its chip in the tray above the rows. */
const offered = (page: Page, name: string) => page.locator('.property-tray .dashed-add-button', { hasText: new RegExp(`^\\+ ${name}$`) })

async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.locator('.settings-pane')).toHaveCount(0)
}

test('a tag chosen for every day gives each day its properties, writes nothing until one is filled, and leaves the value when it is taken off', async () => {
  const ws = await launch(ORG)
  let page = ws.page
  try {
    // Today's page, before any tag: no property on it.
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    await expect(offered(page, 'Weather')).toHaveCount(0)
    const before = workspaceText(ws.dir)

    // Settings › Calendar › Tags: three rows, a level each, none chosen.
    await openCalendarSettings(page)
    await expect(page.locator('.settings-group', { has: page.locator('.settings-group-title') }).locator('.settings-item-label')).toHaveText([
      'Tag for every year',
      'Tag for every month',
      'Tag for every day',
    ])
    for (const label of ['Tag for every year', 'Tag for every month', 'Tag for every day']) await expect(levelButton(page, label)).toHaveText('None')

    // The day's tag chosen from the tags there are.
    await levelButton(page, 'Tag for every day').click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await page.keyboard.type('entry')
    await page.locator('.picker-item', { hasText: /^#?entry$/ }).click()
    await expect(levelButton(page, 'Tag for every day').locator('.block-tag')).toHaveText(/entry/)
    await expect(levelButton(page, 'Tag for every month')).toHaveText('None')
    // Kept in the workspace's settings by the tag's id.
    await expect.poll(() => dayTagInFile(ws.dir)).toBe(ENTRY_TAG)
    await closeSettings(page)

    // Today shows the tag's property, empty, and no chip; the files hold what they held.
    await expect(offered(page, 'Weather')).toBeVisible()
    await expect(page.locator('.app-main .block-tag')).toHaveCount(0)
    expect(workspaceText(ws.dir)).toBe(before)

    // A value filled in: the day's file holds it under the day, its heading with no tag.
    await openFieldFromTray(page, 'Weather')
    await page.keyboard.type('Clear skies')
    await page.locator('.hoist-title, .section-title').first().click()
    await expect.poll(() => workspaceText(ws.dir)).toContain('Clear skies')
    const written = workspaceText(ws.dir)
    expect(written).toContain(`[[id:${WEATHER}][Weather]]`)
    expect(written).toMatch(new RegExp(`\\* ${todayHeading()}\\n`))
    expect(written).not.toContain(':entry:')

    // None chosen: the tag comes off every day, and the value stays on this one.
    await openCalendarSettings(page)
    await levelButton(page, 'Tag for every day').click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await page.locator('.picker-item', { hasText: /^None$/ }).click()
    await expect(levelButton(page, 'Tag for every day')).toHaveText('None')
    await expect.poll(() => dayTagInFile(ws.dir)).toBeNull()
    await closeSettings(page)
    await expect(fieldOf(page, 'Weather')).toBeVisible()
    await expect(fieldOf(page, 'Weather').locator('.property-field-values .block-editor-input')).toHaveText(['Clear skies'])
    expect(workspaceText(ws.dir)).toBe(written)

    // Chosen again and kept across a launch: the day carries it, with its value.
    await openCalendarSettings(page)
    await levelButton(page, 'Tag for every day').click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await page.keyboard.type('entry')
    await page.locator('.picker-item', { hasText: /^#?entry$/ }).click()
    await expect(levelButton(page, 'Tag for every day').locator('.block-tag')).toHaveText(/entry/)
    await closeSettings(page)
    page = await ws.relaunch()
    expect(ws.lastOpen()).toBe('kept')
    await gotoSection(page, 'Calendar')
    await expect(fieldOf(page, 'Weather').locator('.property-field-values .block-editor-input')).toHaveText(['Clear skies'])
    await expect(page.locator('.app-main .block-tag')).toHaveCount(0)
    await openCalendarSettings(page)
    await expect(levelButton(page, 'Tag for every day').locator('.block-tag')).toHaveText(/entry/)
    expect(workspaceText(ws.dir)).toBe(written)
  } finally {
    await ws.close()
  }
})
