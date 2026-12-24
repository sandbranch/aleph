// Remove link (backlog #113): a web link's toolbar and its row's menu each
// turn the link back into its label as plain text, its styles kept, as the
// selection's Remove link does; one undo brings the link back. An address
// is a link again as soon as it is text, so neither offers it on one written
// bare, nor on a link whose label is an address (#1517).

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** see [[https://example.com/tides][the tides]] first
${drawer('rl113000-0000-4000-a000-000000000001')}*** then *[[https://example.com/ferry][the ferry]]* at six
${drawer('rl113000-0000-4000-a000-000000000002')}*** bare https://example.org here
${drawer('rl113000-0000-4000-a000-000000000003')}*** full [[https://example.com/a][https://example.com/a/long]] label
${drawer('rl113000-0000-4000-a000-000000000004')}*** host [[https://example.com/b][example.com]] label
${drawer('rl113000-0000-4000-a000-000000000005')}`

const row = (page: Page, start: RegExp) => page.locator('.block-editor-input', { hasText: start }).first()
const toolbar = (page: Page) => page.locator('.floating-toolbar[aria-label="Link"]')
const menuItems = (page: Page) => page.locator('.block-context-menu-item')
const saved = (ws: Workspace, text: string) => expect.poll(() => workspaceText(ws.dir), { timeout: 5000 }).toContain(text)

test('the toolbar’s Remove link leaves the label as text, and one undo brings the link back', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const see = row(page, /^see/)
    await see.locator('.web-link').click()
    await expect(toolbar(page)).toBeVisible()
    await toolbar(page).locator('[data-action="link.remove"]').click()
    await expect(toolbar(page)).toHaveCount(0)
    await saved(ws, '*** see the tides first\n')
    await expect(see.locator('.web-link')).toHaveCount(0)
    await expect(see).toHaveText('see the tides first')

    await page.mouse.click(1200, 880)
    await page.keyboard.press('ControlOrMeta+z')
    await saved(ws, '*** see [[https://example.com/tides][the tides]] first\n')
    await expect(see.locator('.web-link')).toHaveText('the tides')

    // A bare address has none.
    await row(page, /^bare/).locator('.auto-link').click()
    await expect(toolbar(page)).toBeVisible()
    await expect(toolbar(page).locator('[data-action="link.remove"]')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('the menu’s Remove link on a link keeps its bold, and a bare address’s menu has none', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const then = row(page, /^then/)
    await then.locator('.web-link').click({ button: 'right' })
    await menuItems(page).filter({ hasText: 'Remove link' }).click()
    await saved(ws, '*** then *the ferry* at six\n')
    await expect(then.locator('.web-link')).toHaveCount(0)
    await expect(then.locator('.em')).toHaveText('the ferry')

    await row(page, /^bare/).locator('.auto-link').click({ button: 'right' })
    await expect(menuItems(page).filter({ hasText: 'Edit link…' })).toBeVisible()
    await expect(menuItems(page).filter({ hasText: 'Remove link' })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('a link whose label is an address offers no Remove link, in its toolbar or its menu', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    for (const start of [/^full/, /^host/]) {
      const link = row(page, start).locator('.web-link')
      await link.click()
      await expect(toolbar(page).locator('[data-action="link.edit"]')).toBeVisible()
      await expect(toolbar(page).locator('[data-action="link.remove"]')).toHaveCount(0)
      await link.click({ button: 'right' })
      await expect(menuItems(page).filter({ hasText: 'Edit link…' })).toBeVisible()
      await expect(menuItems(page).filter({ hasText: 'Remove link' })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(menuItems(page)).toHaveCount(0)
    }
  } finally {
    await ws.close()
  }
})
