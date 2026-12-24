// The calendar's headings are Org's datetree names (docs/plans/datetree-names.md):
// a month `2026-10 October`, a day `2026-10-14 Wednesday`, so `org-capture`
// files into the days Aleph shows. On screen, Aleph's own labels. A day
// Emacs filed in another language is read by its date, opened, never
// doubled, and keeps its words.

import { expect, test } from '@playwright/test'
import { MONTH_NAMES, dayHeading, formatDayLabel, monthHeading, present } from '@aleph/shared'
import { gotoSection, launchOn, type Workspace, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const HEAD = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A row
${drawer('dn000000-0000-4000-a000-000000000001')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

const readOrg = (ws: Workspace) => workspaceText(ws.dir)
const pad = (n: number) => String(n).padStart(2, '0')
const today = new Date(NOW)
const y = today.getFullYear()
const m = today.getMonth() + 1
const d = today.getDate()

test('a day Aleph makes is headed as Org datetree heads it, and reads as Aleph labels it', async () => {
  const ws = await launch(HEAD)
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    const title = page.locator('.section-title')
    await expect(title).toHaveText(formatDayLabel(d, present(MONTH_NAMES[m - 1]), y))
    // The date alone, its marker beside it (D109).
    await expect(page.locator('.section-title-wrapper .today-marker')).toHaveText('Today')
    // An empty day is not written; a row in it is.
    await page.locator('.outline-item-add-row').first().click()
    await page.locator('.block-editor-input:focus').waitFor()
    await page.keyboard.type('Written today', { delay: 20 })
    await expect
      .poll(() => readOrg(ws))
      .toContain(`*** ${y}\n`)
    const org = readOrg(ws)
    expect(org).toMatch(new RegExp(`\\*\\*\\*\\* ${monthHeading(y, m)}\\n(:PROPERTIES:[^]*?:END:\\n)?\\*\\*\\*\\*\\* ${dayHeading(y, m, d)}\\n`))
    // Up to the month: its crumb and its title name it as Aleph does.
    await page.locator('.breadcrumb-bar .crumb').nth(-1).click()
    await expect(title).toHaveText(`${String(MONTH_NAMES[m - 1])} ${y}`)
    await expect(page.locator('.breadcrumb-bar .crumb').nth(-1)).toHaveText(String(y))
  } finally {
    await ws.close()
  }
})

test('a day Emacs filed in Portuguese opens as today, and keeps its words', async () => {
  const filed =
    HEAD +
    `*** ${y}\n${drawer('dn000000-0000-4000-a000-000000000002')}` +
    `**** ${y}-${pad(m)} mês\n${drawer('dn000000-0000-4000-a000-000000000003')}` +
    `***** ${y}-${pad(m)}-${pad(d)} hoje\n${drawer('dn000000-0000-4000-a000-000000000004')}` +
    '****** Captured in Emacs\n'
  const ws = await launch(filed)
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.section-title')).toHaveText(formatDayLabel(d, present(MONTH_NAMES[m - 1]), y))
    await expect(page.locator('.block-editor-input', { hasText: 'Captured in Emacs' })).toBeVisible()
    // Saved once more, the file holds one month and one day, as Emacs wrote them.
    await page.locator('.block-editor-input', { hasText: 'Captured in Emacs' }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(', seen in Aleph', { delay: 20 })
    await expect.poll(() => readOrg(ws)).toContain('Captured in Emacs, seen in Aleph')
    const org = readOrg(ws)
    expect(org).toContain(`**** ${y}-${pad(m)} mês\n`)
    expect(org).toContain(`***** ${y}-${pad(m)}-${pad(d)} hoje\n`)
    expect(org.match(/^\*{4} /gm)?.length).toBe(1)
    expect(org.match(/^\*{5} /gm)?.length).toBe(1)
  } finally {
    await ws.close()
  }
})
