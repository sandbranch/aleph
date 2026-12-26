// A tag's Fields and Template can be made from inside the app.
//
// Reported 2026-09-24: a new tag is easy to make by adding it to the Tags
// outline, and its properties were not: a "Fields" node added by hand
// allowed no configuring of them. docs/plans/tag-property-creation.md, S3.
//
// Since 2026-10-21 a tag's rows hold its configuration alone
// (docs/plans/tag-page-config-only.md): Fields and Template each end in their
// + row, Template is drawn while there is none, Enter on either makes a row
// inside, Enter at the tag's end rings, and nothing leaves them for the tag.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import type { Page } from 'playwright'
import { withoutPropertyDrawers } from '../test-support/org-text.js'
import { rowWithText } from './rows.js'

async function gotoTagsRoot(page: Page) {
  await gotoSection(page, 'Tags')
  const crumb = page.locator('.breadcrumb-bar .crumb', { hasText: 'Tags' }).first()
  if (await crumb.count() > 0) {
    await crumb.click()
    await page.waitForTimeout(500)
  }
}

async function blurEditor(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.waitForTimeout(1200)
}

function orgText(dir: string): string {
  return workspaceText(dir)
}

test.describe('a new tag, given fields from its page', () => {
  test('the Tags outline canonicalises the name, and + Add property makes Fields', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await gotoTagsRoot(page)
      await page.locator('.outline-item-add-row').first().click()
      await page.waitForTimeout(400)
      await page.keyboard.type('Recipe Book')
      await blurEditor(page)
      await expect(rowWithText(page, 'recipe book')).toBeVisible()

      // Its page: a hoisted tag, offering the two places a row can go.
      await rowWithText(page, 'recipe book').locator('.outline-item-bullet').first().dblclick()
      await page.waitForTimeout(700)
      await expect(page.locator('.outline-item-add-label')).toHaveText(['Add property', 'Add template content'])

      await page.locator('.outline-item-add-row', { hasText: 'Add property' }).click()
      await page.waitForTimeout(500)
      await page.keyboard.type('servings')
      await blurEditor(page)

      await expect(rowWithText(page, 'servings').locator('.binding-required-word')).toHaveText('optional')
      expect(withoutPropertyDrawers(orgText(ws.dir))).toMatch(/\n\*\*\* recipe_book\n\*\*\*\* Fields\n/)
      expect(orgText(ws.dir)).toMatch(/\n\*\*\*\* Fields\n:PROPERTIES:\n[^*]*:KIND: fields\n/)
    } finally {
      await ws.close()
    }
  })
})

test.describe('a new tag, and "Fields" typed under it', () => {
  test('the tag has its Fields at once; a row typed "Fields" is template content; Enter on Fields makes a field inside', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await gotoTagsRoot(page)
      // A new tag: its Fields comes with it (the answer of 2026-10-13).
      await page.locator('.outline-item-add-row').first().click()
      await page.waitForTimeout(400)
      await page.keyboard.type('film')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      await expect.poll(() => orgText(ws.dir)).toMatch(/\n\*\*\* film\n(?:.*\n)*?\*\*\*\* Fields\n:PROPERTIES:\n[^*]*:KIND: fields\n/)

      // A row typed "Fields" under it goes into Template, as any other.
      await page.keyboard.press('Tab')
      await page.waitForTimeout(400)
      await page.keyboard.type('Fields')
      await blurEditor(page)
      await expect.poll(() => withoutPropertyDrawers(orgText(ws.dir))).toMatch(/\n\*\*\*\* Template\n\*\*\*\*\* Fields\n/)
      expect(orgText(ws.dir).match(/:KIND: fields/g)?.length).toBe(2)

      // The tag's own Fields, first under it: Enter on it makes its first
      // row inside, and a row typed there is a field.
      const fieldsEditor = rowWithText(page, 'Fields').locator('.block-editor-input').first()
      await fieldsEditor.click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      await page.keyboard.type('director')
      await blurEditor(page)
      await expect.poll(() => orgText(ws.dir)).toMatch(/:KIND: fields\n:END:\n\*+ \[\[ref:[0-9a-f-]+\]\[director\]\]/)
    } finally {
      await ws.close()
    }
  })
})

test.describe('renaming a tag row', () => {
  test('renames the tag on the blocks carrying it', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await gotoTagsRoot(page)
      const editor = rowWithText(page, 'task').locator('.block-editor-input').first()
      await editor.click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.type('s')
      await blurEditor(page)

      await gotoSection(page, 'Library')
      await expect(page.locator('.block-tag', { hasText: 'tasks' }).first()).toBeVisible()
      expect(orgText(ws.dir)).toContain('Write the thing  :tasks:')
    } finally {
      await ws.close()
    }
  })
})

test.describe('a tag holds its configuration alone', () => {
  test('Template is drawn until it has a row; Enter in a list makes a row inside it, and nothing else makes a row on the tag', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await gotoTagsRoot(page)
      // On the Tags page, the open tag ends in its Template, drawn, and each
      // list in its + row; `status` has a row, so Fields opens to show it.
      await rowWithText(page, 'task').locator('.outline-item-bullet').first().click()
      await expect(rowWithText(page, 'Template')).toBeVisible()
      await rowWithText(page, 'Fields').locator('.outline-item-bullet').first().click()
      await expect(page.locator('.outline-item-add-label')).toHaveText(['Add property', 'Add template content'])
      expect(orgText(ws.dir)).not.toMatch(/:KIND: template/)

      // Enter at the end of the open tag rings: no row, on the tag or beside it.
      const before = orgText(ws.dir)
      const tagEditor = rowWithText(page, 'task').locator('.block-editor-input').first()
      await tagEditor.click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(800)
      expect(orgText(ws.dir)).toBe(before)

      // Its page: Enter at the title's end rings too.
      await rowWithText(page, 'task').locator('.outline-item-bullet').first().dblclick()
      await page.waitForTimeout(700)
      await page.locator('.hoist-title').click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(800)
      expect(orgText(ws.dir)).toBe(before)

      // Enter on the open Fields makes its first row inside, above `status`;
      // Shift+Tab can't take it out to the tag.
      const fields = rowWithText(page, 'Fields').locator('.block-editor-input').first()
      await fields.click()
      await page.keyboard.press('Enter')
      await page.waitForTimeout(500)
      await page.keyboard.press('Shift+Tab')
      await page.waitForTimeout(500)
      await page.keyboard.type('genre')
      await blurEditor(page)
      await expect.poll(() => orgText(ws.dir)).toMatch(/:KIND: fields\n:END:\n\*+ \[\[ref:[0-9a-f-]+\]\[genre\]\]\n\*+ \[\[ref:[0-9a-f-]+\]\[status\]\]/)

      // The drawn Template's + row makes Template with its first row.
      await page.locator('.outline-item-add-row', { hasText: 'Add template content' }).click()
      await page.waitForTimeout(500)
      await page.keyboard.type('Ingredients')
      await blurEditor(page)
      await expect.poll(() => withoutPropertyDrawers(orgText(ws.dir))).toMatch(/\n\*\*\*\* Template\n\*\*\*\*\* Ingredients\n/)
    } finally {
      await ws.close()
    }
  })
})
