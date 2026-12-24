// The files leave out the lines a load rebuilds by itself
// (docs/plans/leaner-files.md): a day of the Calendar writes its drawer with
// its `:ID:` alone, no times, and a property heading is one link line to its
// definition. Both come back as they were after a relaunch.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchOn, ONE_PROPERTY_ONE_TAG, workspaceText } from './workspace.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const pad = (n: number) => String(n).padStart(2, '0')

function row(page: Page, text: RegExp) {
  return page.locator('.outline-item-row').filter({ has: page.locator('.block-editor-input', { hasText: text }) }).first()
}

test("a day's drawer holds its id alone, and a property heading is one link line, through a relaunch", async () => {
  const ws = await launch(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  try {
    const now = new Date(NOW)
    const month = join(ws.dir, 'calendar', `${now.getFullYear()}-${pad(now.getMonth() + 1)}.org`)
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

    // 1. A row typed on today's page: the month's file and today's heading
    // carry a drawer with their id alone, and no times.
    await page.locator('.outline-item-add-row').first().click()
    await page.keyboard.type('a row on today')
    await page.keyboard.press('Escape')
    const monthText = () => {
      try {
        return readFileSync(month, 'utf8')
      } catch {
        return ''
      }
    }
    await expect.poll(monthText, { timeout: 10_000 }).toContain('a row on today')
    expect(monthText()).toMatch(/^:PROPERTIES:\n:ID: \S+\n:END:\n#\+title: /u)
    expect(monthText()).toMatch(new RegExp(`^\\* ${day} \\w+\\n:PROPERTIES:\\n:ID: \\S+\\n:END:\\n\\*\\* a row on today\\n`, 'mu'))

    // 2. The tagged node, edited: its status is one link line to its
    // definition, with no :PROPERTY: drawer under it.
    await gotoSection(page, 'Library')
    const title = row(page, /^Write the thing/).locator('.block-editor-input').first()
    await title.click()
    await page.keyboard.type('X')
    await page.keyboard.press('Escape')
    // Wherever the caret stood, the heading holds the letter typed.
    await expect.poll(() => workspaceText(ws.dir), { timeout: 10_000 }).toMatch(/^\*+ [^\n]*X[^\n]*:task:$/mu)
    expect(workspaceText(ws.dir)).toMatch(/^\*+ \[\[id:[^\]]+\]\[status\]\]\n\*+ /mu)
    expect(workspaceText(ws.dir)).not.toContain(':PROPERTY:')

    // 3. A relaunch: the row and the value are there.
    const again = await ws.relaunch()
    // It opens on the Library, left in front (backlog #141); today's page is the Calendar's.
    await gotoSection(again, 'Calendar')
    await expect(again.locator('.block-editor-input', { hasText: /^a row on today$/ }).first()).toBeVisible()
    await gotoSection(again, 'Library')
    await row(again, /X/).locator('.outline-item-bullet').first().click()
    await expect(again.locator('.property-table', { hasText: 'in progress' }).first()).toBeVisible()
  } finally {
    await ws.close()
  }
})
