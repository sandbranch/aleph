// A page deleted for good from anywhere but that page itself (another window,
// a connection, another computer) leaves the screen as the delete's change
// set arrives, with no other change to the workspace (backlog #2049). Before,
// only a later reload moved the window off it. Where it goes is where a node
// that a reload took goes: the nearest place on its path that is still there,
// for the page on screen, its Back and Forward, the other tabs and the side
// pane's.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { editorWithText } from './rows.js'
import { invokeIn } from '../test-support/in-app.js'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-12-01 Tue 09:00]'
const { drawer } = madeAt(STAMP)
const id = (n: number) => `df100000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const STEP = id(2)
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer(id(1))}**** A step
${drawer(STEP)}***** A detail
${drawer(id(3))}*** Notes
${drawer(id(4))}`

/** Trashed and deleted for good through the channels, as a caller outside the page does. */
async function deleteForGood(page: Page, blockId: string): Promise<void> {
  await invokeIn(page, 'trash_blocks', { blockIds: [blockId] })
  await invokeIn(page, 'delete_for_good', { ids: [blockId] })
}

const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const side = (page: Page) => page.locator('.side-pane')
const title = (page: Page) => main(page).locator('.hoist-title')

async function hoist(page: Page, name: string): Promise<void> {
  await editorWithText(page, name).click()
  await page.keyboard.press('ControlOrMeta+Period')
  await expect(title(page)).toHaveText([name])
}

test('the page on screen, deleted for good from outside it, is left within a second', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await hoist(page, 'Project')
    await hoist(page, 'A step')

    await deleteForGood(page, STEP)

    await expect(title(page)).toHaveText(['Project'], { timeout: 1000 })
    await expect(editorWithText(page, 'A detail')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('the views behind it, its other tab and the side pane leave it too', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await hoist(page, 'Project')
    await editorWithText(page, 'A step').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side(page).locator('.hoist-title')).toHaveText(['A step'])
    await editorWithText(page, 'A step').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(title(page)).toHaveText(['A step'])
    // The first tab: A step, then up to Project, so Back would reach A step.
    await page.keyboard.press('Control+Tab')
    await hoist(page, 'A step')
    await main(page).locator('.breadcrumb-bar .crumb', { hasText: 'Project' }).click()
    await expect(title(page)).toHaveText(['Project'])

    await deleteForGood(page, STEP)

    await expect(side(page).locator('.hoist-title')).toHaveText(['Project'], { timeout: 1000 })
    await page.keyboard.press('Control+Tab')
    await expect(title(page)).toHaveText(['Project'], { timeout: 1000 })
    await page.keyboard.press('Control+Tab')
    await page.locator('.main-titlebar .titlebar-btn[aria-label="Back"]').click()
    await expect(title(page)).toHaveText(['Project'])
    await expect(editorWithText(page, 'A detail')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
