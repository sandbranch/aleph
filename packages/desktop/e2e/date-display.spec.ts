// What a Date field shows (docs/plans/date-display.md, backlog #1668): Day,
// Time or Day and time, a setting of the field. The stored value never
// changes; the cell and its picker follow the setting.

import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchOn, type Workspace, workspaceText } from './workspace.js'
import { propertyTexts } from '../test-support/org-text.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const MEETING = 'dd000000-0000-4000-a000-000000000001'
const WHEN = 'dd000000-0000-4000-a000-000000000002'

const source = (when: string, extra = '') => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting
${drawer(MEETING, extra)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, `:TYPE: date\n:MULTI: false\n${when}`)}`

const VALUE = ':when: <2026-10-01 Thu 14:00-15:30>\n'
const readOrg = (ws: Workspace) => workspaceText(ws.dir)

const meetingValue = (page: Page) => {
  const meeting = page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first()
  return { meeting, value: meeting.locator('.outline-item-row[data-property-value-id]').first() }
}

const settingRow = (page: Page, label: string) =>
  page
    .locator('.settings-row')
    .filter({ has: page.locator('.settings-row-label', { hasText: new RegExp(`^${label}$`) }) })
    .first()

test('a Day field shows the day, offers no time, and keeps the time it holds', async () => {
  const ws = await launch(source(':DATE_SHOW: day\n', VALUE))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const { meeting, value } = meetingValue(page)
    await meeting.locator('.outline-item-bullet').first().click()
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 1 October')
    await value.locator('.date-property-trigger').click()
    await expect(page.locator('.calendar-date-picker-grid')).toBeVisible()
    await expect(page.locator('.date-value-picker-time')).toHaveCount(0)
    await page.getByRole('button', { name: 'Done' }).click()
    // Done wrote nothing new: the time the value held is still in the file.
    await expect.poll(() => propertyTexts(readOrg(ws), 'when').join('\n')).toBe('<2026-10-01 Thu 14:00-15:30>')
  } finally {
    await ws.close()
  }
})

test('a Time field shows the time alone, and its picker has no month', async () => {
  const ws = await launch(source(':DATE_SHOW: time\n', VALUE))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const { meeting, value } = meetingValue(page)
    await meeting.locator('.outline-item-bullet').first().click()
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('14:00–15:30')
    await value.locator('.date-property-trigger').click()
    await expect(page.locator('.date-value-picker-time').first()).toBeVisible()
    await expect(page.locator('.calendar-date-picker-grid')).toHaveCount(0)
    await expect(page.locator('.date-value-picker-day')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// #reuniao binds `when`; Meeting has no value yet, so the field waits in the tray.
const TAG = 'dd000000-0000-4000-a000-000000000004'
const tagged = (definition: string) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting  :reuniao:
${drawer(MEETING)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** reuniao
${drawer(TAG)}**** Fields
${drawer('dd000000-0000-4000-a000-000000000005', ':KIND: fields\n')}***** [[ref:${WHEN}][when]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, definition)}`

test('a time picked in an empty Time field takes today and reads as the time alone', async () => {
  const ws = await launch(tagged(':TYPE: date\n:MULTI: false\n:DATE_SHOW: time\n'))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const { meeting } = meetingValue(page)
    await meeting.locator('.outline-item-bullet').first().click()
    await page.locator('button', { hasText: '+ When' }).first().click()
    await page.locator('.property-field-add-row').click()
    await expect(page.locator('.calendar-date-picker-grid')).toHaveCount(0)
    const time = page.getByLabel('Start time')
    await time.fill('15:30')
    await time.press('Enter')
    await expect(page.locator('.calendar-date-picker')).toHaveCount(0)
    await expect(meeting.locator('.outline-item-row[data-property-value-id] .pill-widget .clone-pill')).toHaveText('15:30')
    const t = new Date(NOW)
    const iso = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
    await expect.poll(() => propertyTexts(readOrg(ws), 'when').join('\n')).toMatch(new RegExp(`^<${iso} \\w+ 15:30>$`, 'u'))
  } finally {
    await ws.close()
  }
})

test('the field’s Show row changes the cell, and the file keeps the choice', async () => {
  const ws = await launch(source('', VALUE))
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    await page
      .locator('.outline-item-row')
      .filter({ has: page.locator('.block-editor-input', { hasText: /^when$/ }) })
      .first()
      .locator('.outline-item-bullet')
      .first()
      .click()
    await expect(settingRow(page, 'Show').locator('.settings-row-value')).toHaveText('Day and time')
    await settingRow(page, 'Show').locator('.settings-row-value').click()
    await page.locator('.settings-popover .settings-popover-item', { hasText: /^Day$/ }).click()
    await expect.poll(() => workspaceText(ws.dir)).toContain(':DATE_SHOW: day\n')

    await gotoSection(page, 'Notebook')
    const { meeting, value } = meetingValue(page)
    await meeting.locator('.outline-item-bullet').first().click()
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 1 October')

    // Back to Day and time: the key leaves the file and the time comes back.
    await gotoSection(page, 'Properties')
    await settingRow(page, 'Show').locator('.settings-row-value').click()
    await page.locator('.settings-popover .settings-popover-item', { hasText: /^Day and time$/ }).click()
    await expect.poll(() => workspaceText(ws.dir)).not.toContain(':DATE_SHOW:')
    await gotoSection(page, 'Notebook')
    await expect(meetingValue(page).value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 1 October, 14:00–15:30')
  } finally {
    await ws.close()
  }
})
