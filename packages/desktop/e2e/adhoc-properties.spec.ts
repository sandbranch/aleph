// An ad-hoc key can become a property, and a block's property can join its
// tag's Fields, from the block's properties.
//
// docs/plans/tag-property-creation.md, S5, flows F5 and F6. The fixture adds
// an ad-hoc `:Mood:` to the tagged `Write the thing`.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG, type Workspace, workspaceText } from './workspace.js'
import type { Page } from 'playwright'
import { writtenTitles } from '../test-support/org-text.js'
import { present } from '@aleph/shared'
import { rowWithText } from './rows.js'

const WITH_MOOD = ONE_PROPERTY_ONE_TAG.replace(
  ':status: [[id:aa000000-0000-4000-a000-000100000009][in progress]]\n',
  ':status: [[id:aa000000-0000-4000-a000-000100000009][in progress]]\n:Mood: calm\n',
)

function org(ws: Workspace): string {
  return workspaceText(ws.dir)
}

function bindingNames(ws: Workspace): string[] {
  const text = org(ws)
  const start = text.indexOf(':KIND: fields')
  const end = text.indexOf('** Properties', start)
  return [...text.slice(start, end).matchAll(/\[\[ref:[^\]]+\]\[([^\]]*)\]\]/g)].map(m => present(m[1]))
}

async function openProperties(page: Page) {
  await gotoSection(page, 'Library')
  await rowWithText(page, 'Write the thing').locator('.outline-item-bullet').first().click()
  await page.waitForTimeout(600)
}

const menuItem = (page: Page, label: string) =>
  page.locator('.block-context-menu .block-context-menu-item', { hasText: label })

test.describe('an ad-hoc key in a block’s properties', () => {
  test('Turn into property, in its menu, gives it a definition', async () => {
    const ws = await launchWith(WITH_MOOD)
    const { page } = ws
    try {
      await openProperties(page)
      // The key carries no "ad hoc" word since 2026-12-20: a field is a field, whether or not a tag brought it.
      await page.locator('.property-table-key-adhoc', { hasText: 'Mood' }).click({ button: 'right' })
      await menuItem(page, 'Turn into property').click()
      await page.waitForTimeout(1500)

      await expect(page.locator('.property-table-key-adhoc')).toHaveCount(0)
      // The holder's Mood heading names the new definition, its value under it
      // (docs/plans/fields-as-rows.md).
      // Its heading is one link to it; a Free field writes no :TYPE: (docs/plans/leaner-files.md).
      expect(org(ws)).toMatch(/^\*+ \[\[id:[^\]]+\]\[Mood\]\]\n\*+ calm\n/mu)
      expect(org(ws)).toMatch(/\*\*\* Mood\n:PROPERTIES:\n:ID: [^\n]+\n[^*]*:END:\n/)
      expect(org(ws)).not.toMatch(/\*\*\* Mood\n:PROPERTIES:\n[^*]*:TYPE: free\n/)

      // Undo puts the ad-hoc key back.
      await page.mouse.click(1200, 900)
      await page.keyboard.press('ControlOrMeta+z')
      await page.waitForTimeout(3000)
      await expect(page.locator('.property-table-key-adhoc', { hasText: 'Mood' })).toBeVisible()
      // The key's heading names no definition, its value under it.
      expect(org(ws)).toMatch(/^\*+ Mood\n\*+ calm\n:PROPERTIES:\n:ID: /mu)
    } finally {
      await ws.close()
    }
  })

  test('Add to #task properties makes it a property and binds it, in one step', async () => {
    const ws = await launchWith(WITH_MOOD)
    const { page } = ws
    try {
      await openProperties(page)
      await page.locator('.property-table-key-adhoc', { hasText: 'Mood' }).click({ button: 'right' })
      await menuItem(page, 'Add to task properties').click()
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'Mood'])
    } finally {
      await ws.close()
    }
  })
})

test.describe('a property on a tagged block', () => {
  test('offers Add to #tag properties for a tag that does not bind it', async () => {
    // `notes` is a definition `task` does not bind. Give the block a value
    // for it through the fixture, then add it to the tag from the pane.
    const ws = await launchWith(
      WITH_MOOD.replace(':Mood: calm\n', ':notes: true\n'),
    )
    const { page } = ws
    try {
      await openProperties(page)
      const key = page.locator('.property-table-key').filter({ hasText: 'notes' }).first()
      await key.locator('.outline-item-row').first().click({ button: 'right' })
      await expect(menuItem(page, 'Add to task properties')).toBeVisible()
      await menuItem(page, 'Add to task properties').click()
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'notes'])

      // Bound now, so the entry is gone.
      await key.locator('.outline-item-row').first().click({ button: 'right' })
      await expect(page.locator('.block-context-menu')).toBeVisible()
      await expect(menuItem(page, 'Add to task properties')).toHaveCount(0)
    } finally {
      await ws.close()
    }
  })
})

test.describe('a property name in the pane', () => {
  test('the menu\'s Delete takes the property off the block and keeps the definition', async () => {
    const ws = await launchWith(
      WITH_MOOD.replace(':Mood: calm\n', ':notes: true\n'),
    )
    const { page } = ws
    try {
      await openProperties(page)
      const key = page.locator('.property-table-key').filter({ hasText: 'notes' }).first()
      await key.locator('.outline-item-row').first().click({ button: 'right' })
      await expect(menuItem(page, 'Delete block')).toHaveCount(0)
      await menuItem(page, 'Remove from this block').click()
      await page.waitForTimeout(1500)
      await expect(page.locator('.property-table-key').filter({ hasText: 'notes' })).toHaveCount(0)
      // Off the block; the definition is still under Properties.
      expect(writtenTitles(org(ws), 'notes')).toEqual([])
      expect(org(ws)).toMatch(/\*\*\* notes\n:PROPERTIES:/)
    } finally {
      await ws.close()
    }
  })
})

test.describe('an ad-hoc key in the Fields picker', () => {
  test('is offered as Create property from …, and picking it binds', async () => {
    const ws = await launchWith(WITH_MOOD)
    const { page } = ws
    try {
      await gotoSection(page, 'Tags')
      await rowWithText(page, 'task').locator('.outline-item-bullet').first().dblclick()
      await page.waitForTimeout(700)
      // `+ Add property` ends Fields, which holds `status` and opens to show it.
      const fields = page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: /^Fields$/ }) }).first()
      if (await page.locator('.outline-item-add-row', { hasText: 'Add property' }).count() === 0) await fields.locator('.outline-item-bullet').click()
      await page.locator('.outline-item-add-row', { hasText: 'Add property' }).click()
      await page.waitForTimeout(700)
      const entry = page.locator('.field-candidate', { hasText: 'Create property from “Mood”' })
      await expect(entry).toContainText('on 1 task node')
      await entry.dispatchEvent('mousedown')
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'Mood'])
    } finally {
      await ws.close()
    }
  })
})
