// Writing mode draws no fields (docs/plans/writing-mode.md), so Add property…
// ends the mode as its field appears, and the caret goes to a field that is on
// screen (backlog #2071): from a row's menu, a page title's menu and `/`.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, workspaceText, type Workspace } from './workspace.js'
import { PAGE } from './line-frames.js'
import { editorWithText } from './rows.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour log
${drawer('wm207100-0000-4000-a000-000000000001')}**** North pontoon
${drawer('wm207100-0000-4000-a000-000000000002')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

const MODE = '.app-layout[data-writing-mode="on"]'

/** The node's own page, the caret in its row, the window in the mode. */
async function writeInRow(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  await editorWithText(page, 'Harbour log').click()
  await page.keyboard.press('ControlOrMeta+.')
  await expect(page.locator(`${PAGE} .hoist-title`)).toBeVisible()
  await editorWithText(page, 'North pontoon').click()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('Start writing mode')
  await expect(page.locator('.palette-item', { hasText: 'Start writing mode' }).first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator(MODE)).toHaveCount(1)
  await expect(page.getByRole('dialog', { name: 'Actions' })).toHaveCount(0)
  await expect(editorWithText(page, 'North pontoon')).toBeFocused()
}

/** The picker is up: a new property named, then its value typed where the caret went. */
async function addMood(ws: Workspace): Promise<void> {
  const { page } = ws
  await expect(page.locator('.picker-popover')).toBeVisible()
  await page.keyboard.type('Mood')
  await expect(page.locator('.picker-item').first()).toContainText('Create property')
  await page.keyboard.press('Enter')
  // The mode ends, and the field is on the page with the caret in it.
  await expect(page.locator(MODE)).toHaveCount(0)
  await expect(page.locator(`${PAGE} .property-table-row`, { hasText: 'Mood' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.property-table') !== null)).toBe(true)
  // Settled, the chrome back and the table open, and with the caret drawn: for a person to look at.
  await page.waitForTimeout(800)
  await page.screenshot({ path: test.info().outputPath('field-after-mode.png'), caret: 'initial' })
  await page.keyboard.type('calm')
  await expect.poll(() => workspaceText(ws.dir)).toMatch(/Mood\]\]\n[\s\S]*calm/)
}

test('Add property… from a row’s menu ends writing mode, the caret in the new field', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await writeInRow(ws.page)
    await editorWithText(ws.page, 'North pontoon').click({ button: 'right' })
    await ws.page.locator('.block-context-menu-item', { hasText: 'Add property…' }).click()
    await addMood(ws)
    await expect(editorWithText(ws.page, 'North pontoon')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('Add property… from the page title’s menu does the same', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await writeInRow(ws.page)
    await ws.page.locator(`${PAGE} .hoist-title`).first().click({ button: 'right' })
    await ws.page.locator('.block-context-menu-item', { hasText: 'Add property…' }).click()
    await addMood(ws)
  } finally {
    await ws.close()
  }
})

test('Add property… from / in a row does the same', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await writeInRow(ws.page)
    await ws.page.keyboard.type(' /Add property', { delay: 30 })
    await expect(ws.page.locator('.action-autocomplete-item').first()).toContainText('Add property…')
    await ws.page.keyboard.press('Enter')
    await addMood(ws)
  } finally {
    await ws.close()
  }
})
