// Unhoisting goes back where the hoist came from. A tagged node's home is its
// Library entry, and until 2026-09-28 every hoist took the home path, so a
// node hoisted from today's page came back out into the Library.

import { expect, test } from '@playwright/test'
import { dayHeading, monthHeading } from '@aleph/shared'
import { gotoSection, launchOn } from './workspace.js'
import type { Page } from 'playwright'
import { madeAt } from '../test-support/org-headings.js'
import { rowOf } from './rows.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const STAMP = '[2026-09-28 Mon 09:00]'
const { drawer } = madeAt(STAMP)
const ANA = 'hr000000-0000-4000-a000-000000000001'
const RUI = 'hr000000-0000-4000-a000-000000000002'

const now = new Date(NOW)

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Rui  :person:
${drawer(RUI)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${now.getFullYear()}
**** ${monthHeading(now.getFullYear(), now.getMonth() + 1)}
***** ${dayHeading(now.getFullYear(), now.getMonth() + 1, now.getDate())}
****** Ana  :person:
${drawer(ANA)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** person
`

async function hoistAndReturn(page: Page, id: string, name: string, by: 'bullet' | 'keys' = 'bullet') {
  if (by === 'bullet') {
    await rowOf(page, id).locator('.outline-item-bullet').first().dblclick()
  } else {
    await rowOf(page, id).locator('.block-editor-input').first().click()
    await page.keyboard.press('ControlOrMeta+Period')
  }
  await expect(page.locator('.hoist-title')).toHaveText(name)
  await expect(page.locator('.breadcrumb-bar .crumb', { hasText: 'Library' })).toHaveCount(0)

  // One level up: the page the hoist came from.
  await page.locator('.breadcrumb-bar .crumb').last().click()
  await expect(page.locator('.hoist-title')).toHaveCount(0)
  await expect(rowOf(page, id)).toBeVisible()
  await expect(page.locator('.section-title', { hasText: 'Library' })).toHaveCount(0)
}

test.describe('unhoisting returns where the hoist came from', () => {
  test('a tagged node hoisted from today goes back to today', async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Calendar')
      await expect(rowOf(page, ANA)).toBeVisible()
      await hoistAndReturn(page, ANA, 'Ana')
    } finally {
      await ws.close()
    }
  })

  test('a tagged node hoisted from the Notebook goes back to the Notebook', async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      await expect(rowOf(page, RUI)).toBeVisible()
      await hoistAndReturn(page, RUI, 'Rui')
    } finally {
      await ws.close()
    }
  })

  test("Cmd+. from today keeps today's path too", async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Calendar')
      await expect(rowOf(page, ANA)).toBeVisible()
      await hoistAndReturn(page, ANA, 'Ana', 'keys')
    } finally {
      await ws.close()
    }
  })

  test('Cmd+[ after Cmd+. goes back to today', async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Calendar')
      await rowOf(page, ANA).locator('.block-editor-input').first().click()
      await page.keyboard.press('ControlOrMeta+Period')
      await expect(page.locator('.hoist-title')).toHaveText('Ana')
      await page.keyboard.press('ControlOrMeta+BracketLeft')
      await expect(page.locator('.hoist-title')).toHaveCount(0)
      await expect(rowOf(page, ANA)).toBeVisible()
      await expect(page.locator('.section-title', { hasText: 'Library' })).toHaveCount(0)
    } finally {
      await ws.close()
    }
  })
})
