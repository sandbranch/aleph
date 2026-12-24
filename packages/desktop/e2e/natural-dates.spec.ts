// Dates typed in words (docs/plans/datetime.md, DT2): in a Date cell's
// picker, "amanhã 15h" reads as tomorrow at three and Enter writes it; in a
// row, "@next friday" offers that day first and Enter links it, the day made
// when it has none yet.

import { expect, test } from '@playwright/test'
import { MONTH_NAMES, dateValueLabel, dayHeading, formatDayLabel, monthHeading, present } from '@aleph/shared'
import { gotoSection, launchOn, type Workspace, workspaceText } from './workspace.js'
import { propertyTexts } from '../test-support/org-text.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const MEETING = 'nd000000-0000-4000-a000-000000000001'
const WHEN = 'nd000000-0000-4000-a000-000000000002'
const NOTE = 'nd000000-0000-4000-a000-000000000003'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting
${drawer(MEETING)}*** Lunch
${drawer(NOTE)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, ':TYPE: date\n:MULTI: false\n')}`

const readOrg = (ws: Workspace) => workspaceText(ws.dir)
const pad = (n: number) => String(n).padStart(2, '0')

test('a Date cell takes a date in words', async () => {
  const ws = await launch(SOURCE.replace(drawer(MEETING), drawer(MEETING, ':when: <2026-10-01 Thu>\n')))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const meeting = page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first()
    await meeting.locator('.outline-item-bullet').first().click()
    const value = meeting.locator('.outline-item-row[data-property-value-id]').first()
    await value.locator('.date-property-trigger').click()
    const field = page.getByLabel('Type a date')
    await expect(field).toBeFocused()
    await field.fill('amanhã 15h')
    const t = new Date(NOW)
    t.setDate(t.getDate() + 1)
    const label = dateValueLabel({ start: { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate(), time: { h: 15, min: 0 } }, end: null })
    await expect(page.locator('.date-value-picker-guess')).toHaveText(label)
    await field.press('Enter')
    await expect(page.locator('.calendar-date-picker')).toHaveCount(0)
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText(label)
    const iso = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
    await expect.poll(() => propertyTexts(readOrg(ws), 'when').join('\n')).toMatch(new RegExp(`^<${iso} \\w+ 15:00>$`, 'mu'))
  } finally {
    await ws.close()
  }
})

test('@ offers a date in words first, and links its day', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^Lunch$/ }).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' @next friday', { delay: 30 })
    // The coming Friday, a week on when today is one.
    const t = new Date(NOW)
    t.setDate(t.getDate() + (((5 - t.getDay() + 7) % 7) || 7))
    const label = formatDayLabel(t.getDate(), present(MONTH_NAMES[t.getMonth()]), t.getFullYear())
    await expect(page.locator('.mention-autocomplete-item--selected')).toContainText(label)
    await page.keyboard.press('Enter')
    await expect(page.locator('.pill-widget, .inline-link', { hasText: label }).first()).toBeVisible()
    await page.locator('.section-title').first().click()
    await expect.poll(() => readOrg(ws)).toMatch(new RegExp(`Lunch \\[\\[id:[^\\]]+\\]\\[${label}\\]\\]`))
    // The day exists now, under its month, both named as Org's datetree
    // names them (docs/plans/datetree-names.md).
    const org = readOrg(ws)
    expect(org).toContain(`**** ${monthHeading(t.getFullYear(), t.getMonth() + 1)}\n`)
    expect(org).toContain(`***** ${dayHeading(t.getFullYear(), t.getMonth() + 1, t.getDate())}\n`)
  } finally {
    await ws.close()
  }
})
