// Taking one of two tags off a node.
//
// Filed 2026-09-26, seen once: the removed tag's fields stayed in the
// suggestion tray until a reload. Not reproduced on 2026-09-27; the likely
// cause, other renderings of a node not hearing a tag change, was fixed the
// day before (`touchesTags` in local-data-service.ts). This keeps it fixed.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG } from './workspace.js'

const WHERE = 'a1000000-0000-4000-a000-0000000000b7'
const TWO_TAGS = ONE_PROPERTY_ONE_TAG
  .replace('*** Write the thing  :task:', '*** Write the thing  :task:errand:')
  .replace(
    '** Properties',
    `*** errand\n**** Fields\n:PROPERTIES:\n:ID: cc000000-0000-4000-a000-0000000000b7\n:CREATED: [2026-09-23 Wed 09:00]\n:KIND: fields\n:END:\n***** [[ref:${WHERE}][where]]\n** Properties`,
  ) +
  `*** where\n:PROPERTIES:\n:ID: ${WHERE}\n:CREATED: [2026-09-23 Wed 09:03]\n:TYPE: free\n:MULTI: false\n:END:\n`

test('a tag taken off a node takes its fields with it, tray included', async () => {
  const ws = await launchWith(TWO_TAGS)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    const host = page
      .locator('.outline-item-row')
      .filter({ has: page.locator('.block-editor-input', { hasText: /^Write the thing$/ }) })
      .first()
    await host.locator('.outline-item-bullet').first().click()
    const keys = page.locator('.property-table-key .clone-pill')
    // The tray's chips; + Add property ends the tray since 2026-12-20 (backlog #3) and is no field waiting.
    const tray = page.locator('.property-tray .dashed-add-button').filter({ hasNotText: /^\+ Add property$/ })
    // `where` is empty and optional, so it waits in the tray.
    await expect(keys).toHaveText(['status'])
    await expect(tray).toHaveText(['+ Where'])

    const chip = host.locator('.block-tag', { hasText: 'errand' })
    await chip.hover()
    await chip.locator('.block-tag-remove').click()

    await expect(keys).toHaveText(['status'])
    await expect(tray).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
