// The first key typed once a picker shows lands in its search box (#1797): the
// box holds the focus from the moment the picker is placed, with no frame
// between where a fast typist's letter went to the row under it.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A loose idea
${drawer('f0017970-0000-4000-a000-000000000001')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

/** Notes what holds the focus the instant a popup matching `popup` turns visible. */
async function watchFocusAtShow(page: Page, popup: string): Promise<void> {
  await page.evaluate((selector) => {
    Reflect.deleteProperty(window, '__focusAtShow')
    const observer = new MutationObserver(() => {
      const shown = document.querySelector<HTMLElement>(selector)
      if (shown?.style.visibility !== 'visible') return
      observer.disconnect()
      Reflect.set(window, '__focusAtShow', shown.contains(document.activeElement) ? 'the popup' : 'elsewhere')
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] })
  }, popup)
}

for (const [entry, popup, input] of [
  ['Add property…', '.picker-popover', '.picker-search'],
  ['Move to…', '.picker-popover', '.picker-search'],
] as const) {
  test(`${entry} opens with its search box focused, and takes a key typed at once`, async () => {
    const ws = await launchWith(ORG)
    const { page } = ws
    try {
      await gotoSection(page, 'Notebook')
      const row = page.locator('.app-main .outline-item-row', { has: page.locator('.block-editor-input', { hasText: /^A loose idea$/ }) }).first()
      await row.click({ button: 'right' })
      await watchFocusAtShow(page, popup)
      await page.locator('.block-context-menu-item', { hasText: entry }).click()
      await expect(page.locator(popup)).toBeVisible()
      await page.keyboard.type('Mood')
      expect(await page.evaluate(() => Reflect.get(window, '__focusAtShow') as unknown)).toBe('the popup')
      await expect(page.locator(input)).toHaveValue('Mood')
      await expect(row.locator('.block-editor-input')).toHaveText('A loose idea')
    } finally {
      await ws.close()
    }
  })
}
