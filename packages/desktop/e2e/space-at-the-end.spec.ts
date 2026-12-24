// A row's text is kept without the space it ends in (backlog #1739), and the
// space just typed stays in the editor for the next word: a save, and the
// change it sends every editor of the row, never takes it from the caret.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { drawer } from '../test-support/org-headings.js'

const ROW = 'ed000000-0000-4000-a000-000000000001'
const CHILD = 'ed000000-0000-4000-a000-000000000002'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Groceries
${drawer(ROW)}**** milk
${drawer(CHILD)}`

/** The editor's text as it stands, a space at its end included. */
const shown = (editor: Locator) => editor.evaluate((el) => el.textContent.replaceAll('\u00a0', ' '))

/** Types a word and a space, lets the save and its change sets land, then types on. */
async function typeAcrossASave(page: Page, editor: Locator, saved: () => Promise<void>) {
  await editor.click()
  await page.keyboard.press(lineEndKey)
  await page.keyboard.type(' first ', { delay: 30 })
  await saved()
  // Past the pause after which every editor of the row takes the kept text.
  await page.waitForTimeout(600)
  expect(await shown(editor)).toMatch(/ first $/)
  await page.keyboard.type('then', { delay: 30 })
  expect(await shown(editor)).toMatch(/ first then$/)
}

test('a space typed at the end of a row waits for the next word, and the file never holds it', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const editor = page.locator(`.block-editor-input[data-block-id="${ROW}"]`).first()
    await typeAcrossASave(page, editor, () => expect.poll(() => workspaceText(ws.dir)).toContain('*** Groceries first\n'))
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** Groceries first then\n')
    await page.keyboard.type(' ')
    await page.keyboard.press('Escape')
    await expect.poll(() => shown(editor)).toBe('Groceries first then')
  } finally {
    await ws.close()
  }
})

test('a space typed at the end of a page’s title, and of a row open in two panes, stays too', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const main = page.locator('.app-main:not(.app-main--side)')
    const side = page.locator('.side-pane')
    await main.locator(`.block-editor-input[data-block-id="${ROW}"]`).first().click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    const title = side.locator('.hoist-title').last()
    await expect(title).toHaveText('Groceries')
    await typeAcrossASave(page, title, () => expect.poll(() => workspaceText(ws.dir)).toContain('*** Groceries first\n'))
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** Groceries first then\n')
    await expect(main.locator(`.block-editor-input[data-block-id="${ROW}"]`).first()).toHaveText('Groceries first then')

    await main.locator(`.block-editor-input[data-block-id="${ROW}"]`).first().click()
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await page.keyboard.press('Escape')
    const inMain = main.locator(`.block-editor-input[data-block-id="${CHILD}"]`).first()
    await typeAcrossASave(page, inMain, () => expect.poll(() => workspaceText(ws.dir)).toContain('**** milk first\n'))
    await expect(side.locator(`.block-editor-input[data-block-id="${CHILD}"]`).first()).toHaveText('milk first then')
  } finally {
    await ws.close()
  }
})
