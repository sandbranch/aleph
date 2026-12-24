// The Trash's line naming where an entry came from follows the text of the
// rows on its path, as an edit or an undo changes them while the Trash is
// shown (macedotavares/aleph-backlog#1949, seen once after an undo).

import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'
import { editorWithText } from './rows.js'
import { trashBlock } from './trash.js'
import { lineEndKey } from './line-keys.js'

const PARENT = 'tp000000-0000-4000-a000-000000000001'
const CHILD = 'tp000000-0000-4000-a000-000000000002'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour plan
${drawer(PARENT)}**** A first step
${drawer(CHILD)}`

const side = (page: Page) => page.locator('.side-pane')
const crumbs = (page: Page) => page.locator('.trash-entry .crumbs--compact .crumb-slot:not(.crumb-slot--folded) .crumb')

test('the Trash’s path follows its parent’s text through an edit, an undo and a redo', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    // The parent open in the side pane, to be edited while the Trash shows.
    await page
      .locator('.outline-item-row[data-row-key]', { has: editorWithText(page, 'Harbour plan') })
      .first()
      .click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side(page).locator('.hoist-title')).toHaveText(['Harbour plan'])
    await trashBlock(page, CHILD)
    await gotoSection(page, 'Trash')
    await expect(crumbs(page).last()).toHaveText('Harbour plan')
    // Rename the page in the side pane while the Trash is open.
    const title = side(page).locator('.hoist-title')
    await title.click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' two')
    await expect(crumbs(page).last()).toHaveText('Harbour plan two')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(side(page).locator('.hoist-title')).toHaveText(['Harbour plan'])
    await expect(crumbs(page).last()).toHaveText('Harbour plan')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(crumbs(page).last()).toHaveText('Harbour plan two')
  } finally {
    await ws.close()
  }
})
