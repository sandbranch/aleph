// A tab opened with Open in new tab shows its page's title in the first frame
// it is painted, never the fallback "Untitled" while its page is read (#1817).
// Each frame is read after layout, just before paint, from the press.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { editorWithText } from './rows.js'
import { madeAt } from '../test-support/org-headings.js'
import { readFrames, startFrames } from './tab-frames.js'

const { drawer } = madeAt('[2026-10-09 Fri 09:00]')
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer('w7000000-0000-4000-a000-000000000001')}**** A step
${drawer('w7000000-0000-4000-a000-000000000002')}*** Notes
${drawer('w7000000-0000-4000-a000-000000000003')}`

test("a tab opened with Open in new tab reads its page's title in every painted frame", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Project').click({ button: 'right' })
    const item = page.locator('.block-context-menu-item', { hasText: 'Open in new tab' })
    await expect(item).toBeVisible()
    await page.waitForTimeout(300)
    await startFrames(page, 700)
    await item.click()
    const frames = await readFrames(page)
    await expect(page.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Notebook', 'Project'])
    const opened = frames.filter((f) => f.tabs.length === 2)
    expect(opened.length).toBeGreaterThan(3)
    // The tab's first painted frame, and every one after it, carries the title.
    for (const f of opened) {
      expect(
        f.tabs.map((t) => t.name),
        `at ${f.t.toFixed(0)} ms`,
      ).toEqual(['Notebook', 'Project'])
    }
  } finally {
    await ws.close()
  }
})
