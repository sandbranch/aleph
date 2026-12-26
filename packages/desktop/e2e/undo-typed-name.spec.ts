// A node renamed by typing, then split with Enter before the edit ended: the
// split takes the mentions' labels, which waited for that end, and its undo
// gives them back to it, so every mention reads the row's name once the edit
// is over (backlog #1854). The mention is under a closed row, and read in the
// file: a pill on screen reads its node's text of now, and its row writes it.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, UNDO_HOME, workspaceText } from './workspace.js'
import { editorWithText } from './rows.js'

const SOURCE = UNDO_HOME.replace('*** Plans for May\n*** Call ', '*** Plans for May\n**** Call ')

test('undoing a split made while a name is typed leaves a mention out of view with the name the row has', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  const mentionReads = (name: string) => expect.poll(() => /\]\[([^\]]*)\]\] tomorrow/.exec(workspaceText(ws.dir))?.[1], { timeout: 10_000 }).toBe(name)
  const press = async (key: string) => {
    await page.keyboard.press(key)
    await page.waitForTimeout(300)
  }
  const leave = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  try {
    await gotoSection(page, 'Notebook')
    await expect(page.locator('.app-main .inline-link')).toHaveCount(0)
    await editorWithText(page, 'Eduardo').click()
    await page.evaluate(() => {
      const el = document.activeElement
      if (el !== null) window.getSelection()?.selectAllChildren(el)
      window.getSelection()?.collapseToEnd()
    })
    await page.keyboard.type(' Silva Reis')
    // Past the typing's save, which leaves the labels to the edit's end.
    await page.waitForTimeout(700)
    for (const _ of ' Reis') await page.keyboard.press('ArrowLeft')
    await press('Enter')
    await expect(editorWithText(page, 'Reis')).toBeVisible()
    await mentionReads('Eduardo Silva')

    await press('ControlOrMeta+z')
    await expect(editorWithText(page, 'Eduardo Silva Reis')).toBeVisible()
    await leave()
    await mentionReads('Eduardo Silva Reis')

    // The typing undone too: the name and the mention as they were.
    await press('ControlOrMeta+z')
    await expect(editorWithText(page, 'Eduardo')).toBeVisible()
    await mentionReads('Eduardo')
  } finally {
    await ws.close()
  }
})
