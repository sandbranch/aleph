// The property picker on a row in a tag's Fields.
//
// docs/plans/fields-property-picker.md. The fixture's `task` tag binds
// `status`; `notes` exists and is bound to nothing.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG, type Workspace, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { rowWithText } from './rows.js'

async function openFields(page: Page) {
  await gotoSection(page, 'Tags')
  const crumb = page.locator('.breadcrumb-bar .crumb', { hasText: 'Tags' }).first()
  if (await crumb.count() > 0) {
    await crumb.click()
    await page.waitForTimeout(500)
  }
  await rowWithText(page, 'task').locator('.outline-item-bullet').first().click()
  await page.waitForTimeout(400)
  await rowWithText(page, 'Fields').locator('.outline-item-bullet').first().dblclick()
  await page.waitForTimeout(700)
}

async function newRow(page: Page) {
  await page.locator('.outline-item-add-row').first().click()
  await page.waitForTimeout(600)
}

function bindingNames(ws: Workspace): string[] {
  const org = workspaceText(ws.dir)
  const start = org.indexOf(':KIND: fields')
  const end = org.indexOf('** Properties', start)
  return [...org.slice(start, end).matchAll(/\[\[ref:[^\]]+\]\[([^\]]*)\]\]/g)].map(m => present(m[1]))
}

function definitionCount(ws: Workspace): number {
  return (workspaceText(ws.dir).match(/^:TYPE: /gm) ?? []).length
}

function focusedRow(page: Page) {
  return page.locator('.outline-item-row:has(.block-editor-input:focus)').first()
}

async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.waitForTimeout(1200)
}

const entries = (page: Page) => page.locator('.field-candidate')
const create = (page: Page) => page.locator('.field-candidate-create')

test.describe('the Fields picker', () => {
  test('opens on an empty row, with a bound property greyed', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await expect(entries(page)).toHaveCount(2)
      await expect(entries(page).nth(0)).toContainText('notes')
      await expect(entries(page).nth(1)).toContainText('already given by task')
      await expect(entries(page).nth(1)).toBeDisabled()
      await expect(create(page)).toHaveCount(0)
    } finally {
      await ws.close()
    }
  })

  test('↓ Enter binds the highlighted property by id, and the caret rests on + Add property', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      const before = definitionCount(ws)
      await openFields(page)
      await newRow(page)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'notes'])
      expect(definitionCount(ws)).toBe(before)
      // P2, revised 2026-11-13: no row opens; the caret is on + Add property.
      await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('outline-item-add-row') ?? false)).toBe(true)
      expect(await page.locator('.block-editor-input:text-is("")').count()).toBe(0)
    } finally {
      await ws.close()
    }
  })

  // The answer of 2026-11-13: after a pick the caret rests on + Add property,
  // which takes typing, so four fields still go type, pick, type, pick, and
  // no empty row is left behind.
  test('two fields go in by the keys alone, type, pick, type, pick, with no empty row left', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('no')
      await expect(entries(page).first()).toContainText('notes')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('outline-item-add-row') ?? false)).toBe(true)
      // No list on the + row; a letter starts the next field with it.
      await expect(entries(page)).toHaveCount(0)
      await page.keyboard.type('priority')
      await expect(page.locator('.block-editor-input:focus')).toHaveText('priority')
      // A pick of Create: a new property by the typed name.
      await expect(create(page)).toHaveCount(1)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1500)
      await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('outline-item-add-row') ?? false)).toBe(true)
      expect(bindingNames(ws)).toEqual(['status', 'notes', 'priority'])
      expect(await page.locator('.block-editor-input:text-is("")').count()).toBe(0)
      // Escape leaves the + row; Enter on it adds an empty field row.
      await page.keyboard.press('Escape')
      await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('outline-item-add-row') ?? false)).toBe(false)
    } finally {
      await ws.close()
    }
  })

  test('on the Tags page too, a pick rests the caret on its Fields\' + Add property', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await gotoSection(page, 'Tags')
      await rowWithText(page, 'task').locator('.outline-item-bullet').first().click()
      await page.waitForTimeout(400)
      const add = page.locator('.outline-item-add-row', { hasText: 'Add property' }).first()
      if (!(await add.isVisible())) {
        await rowWithText(page, 'Fields').locator('.outline-item-bullet').first().click()
        await page.waitForTimeout(400)
      }
      await add.click()
      await page.waitForTimeout(600)
      await expect(entries(page)).toHaveCount(2)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await expect.poll(() => page.evaluate(() => (document.activeElement?.classList.contains('outline-item-add-row') ?? false) && (document.activeElement?.textContent ?? '').includes('Add property'))).toBe(true)
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'notes'])
    } finally {
      await ws.close()
    }
  })

  test('↓ pressed straight after typing is not lost to the query in flight', async () => {
    // The highlight used to reset whenever results arrived, so an arrow
    // pressed before the query for the last keystroke returned was undone.
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('no')
      await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(500)
      await expect(page.locator('.field-candidate.mention-autocomplete-item--selected')).toContainText('notes')
      await page.keyboard.press('Enter')
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'notes'])
    } finally {
      await ws.close()
    }
  })

  test('a click binds too, and a greyed entry cannot be clicked', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await entries(page).nth(1).dispatchEvent('mousedown')
      await page.waitForTimeout(800)
      expect(bindingNames(ws)).toEqual(['status'])
      await entries(page).nth(0).dispatchEvent('mousedown')
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'notes'])
    } finally {
      await ws.close()
    }
  })

  test('Create shows only without an exact match, and opens the new property', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('notes')
      await page.waitForTimeout(500)
      await expect(create(page)).toHaveCount(0)
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Backspace')
      await page.keyboard.type('ary')
      await page.waitForTimeout(500)
      await expect(create(page)).toHaveText('+ Create property "notary"')

      const settings = await page.locator('.settings-rows').count()
      await create(page).dispatchEvent('mousedown')
      await expect.poll(() => bindingNames(ws)).toEqual(['status', 'notary'])
      // A new property's first question is its type.
      await expect(page.locator('.settings-rows')).toHaveCount(settings + 1)
    } finally {
      await ws.close()
    }
  })

  test('Enter before moving into the list still commits the typed name', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('note')
      await page.waitForTimeout(500)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1500)
      // `note` — the typed name, not the `notes` the list was showing.
      expect(bindingNames(ws)).toEqual(['status', 'note'])
    } finally {
      await ws.close()
    }
  })

  test('an open @ popup hides the list, and Escape closes it keeping the text', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('@no')
      await page.waitForTimeout(600)
      await expect(entries(page)).toHaveCount(0)
      // Escape closes the @ popup, and the list stays down with it.
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      await expect(entries(page)).toHaveCount(0)
      // Typing brings it back.
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Backspace')
      await page.keyboard.type('no')
      await page.waitForTimeout(500)
      await expect(entries(page).first()).toContainText('notes')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      await expect(entries(page)).toHaveCount(0)
      const focused = page.locator('.outline-item-row:has(.block-editor-input:focus) .block-editor-input')
      await expect(focused).toHaveText('no')
    } finally {
      await ws.close()
    }
  })

  test('undo after a pick unbinds it', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1500)
      await expect(rowWithText(page, 'notes')).toBeVisible()
      // The pick opens no row (2026-11-13): one undo takes the pick back.
      await page.keyboard.press('ControlOrMeta+z')
      await page.waitForTimeout(3000)
      await expect(rowWithText(page, 'notes')).toHaveCount(0)
      expect(bindingNames(ws)).toEqual(['status'])
    } finally {
      await ws.close()
    }
  })

  test('closes when a field beside it is expanded', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await expect(entries(page)).toHaveCount(2)
      // The bullet keeps the caret in the new row, so focus never moves.
      await rowWithText(page, 'status').locator('.outline-item-bullet').first().click()
      await page.waitForTimeout(400)
      await expect(entries(page)).toHaveCount(0)
      // Typing brings it back.
      await page.keyboard.type('n')
      await expect(entries(page).first()).toContainText('notes')
    } finally {
      await ws.close()
    }
  })
})

// What a person does by typing in Fields, which the picker adds a list to and
// changes nothing of (docs/plans/fields-property-picker.md): a name left binds,
// Enter, Tab and Shift+Tab, @ and #, Backspace and a blur on an empty row, undo.
test.describe('typing in Fields', () => {
  test('1. a name, left, binds and shows the required word', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('publisher')
      await blur(page)
      await expect(rowWithText(page, 'publisher').locator('.binding-required-word')).toHaveText('optional')
      expect(bindingNames(ws)).toEqual(['status', 'publisher'])
    } finally {
      await ws.close()
    }
  })

  test('2. Enter after a name makes the next row, and the first binds', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('publisher')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1200)
      await expect(focusedRow(page)).toBeVisible()
      await page.keyboard.type('year')
      await blur(page)
      expect(bindingNames(ws)).toEqual(['status', 'publisher', 'year'])
    } finally {
      await ws.close()
    }
  })

  test('3. Tab indents a row in Fields and Shift+Tab brings it back', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('x')
      const x = rowWithText(page, 'x')
      const startDepth = await x.evaluate(el => el.getBoundingClientRect().left)
      await page.keyboard.press('Tab')
      await page.waitForTimeout(600)
      // Nested under `status`: the row sits one indent deeper.
      expect(await x.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(startDepth)
      await page.keyboard.press('Shift+Tab')
      await page.waitForTimeout(600)
      // Found by its text, not by focus: Shift+Tab out from under a bound
      // field loses the caret about four times in five, on the build before
      // the picker as well (docs/archive/fixes-and-improvements.md). That is its own bug;
      // this case pins the indentation.
      expect(await x.evaluate(el => el.getBoundingClientRect().left)).toBe(startDepth)
    } finally {
      await ws.close()
    }
  })

  test('4. @-mentioning an existing property binds it and mints nothing', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      const before = definitionCount(ws)
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('@notes')
      await page.waitForTimeout(800)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      await blur(page)
      expect(bindingNames(ws)).toEqual(['status', 'notes'])
      expect(definitionCount(ws)).toBe(before)
    } finally {
      await ws.close()
    }
  })

  test('5. # opens the tag popup, and Escape closes it', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('#ta')
      await page.waitForTimeout(600)
      await expect(page.locator('.mention-autocomplete')).toBeVisible()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      await expect(page.locator('.mention-autocomplete')).toHaveCount(0)
    } finally {
      await ws.close()
    }
  })

  test('6. Backspace on an empty row removes it', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      const rows = await page.locator('.outline-item-row:not(.outline-item-add-row)').count()
      await newRow(page)
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(700)
      await expect(page.locator('.outline-item-row:not(.outline-item-add-row)')).toHaveCount(rows)
    } finally {
      await ws.close()
    }
  })

  test('7. an empty row left in Fields goes, and binds nothing', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      const rows = await page.locator('.outline-item-row:not(.outline-item-add-row)').count()
      await newRow(page)
      await blur(page)
      await expect(page.locator('.outline-item-row:not(.outline-item-add-row)')).toHaveCount(rows)
      expect(bindingNames(ws)).toEqual(['status'])
    } finally {
      await ws.close()
    }
  })

  // Undo takes what was added, the field and its row, in one press (the
  // user's answer, 2026-10-05); it used to give back the typed row.
  test('8. undo after a bind takes the field and its row, redo binds again', async () => {
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await newRow(page)
      await page.keyboard.type('publisher')
      await blur(page)
      await expect(rowWithText(page, 'publisher').locator('.binding-required-word')).toBeVisible()
      await page.mouse.click(1200, 900)
      await page.keyboard.press('ControlOrMeta+z')
      await page.waitForTimeout(900)
      await expect(rowWithText(page, 'publisher')).toHaveCount(0)
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await page.waitForTimeout(900)
      await expect(rowWithText(page, 'publisher').locator('.binding-required-word')).toBeVisible()
    } finally {
      await ws.close()
    }
  })

  test('9. Tab under a bound field and Shift+Tab back keep the caret on the row', async () => {
    // Filed 2026-09-26 as losing the caret four times in five: Tab turns the
    // field into a wrapper, Shift+Tab moves the row back out, and the focus
    // did not follow. Not reproduced on 2026-09-27; this keeps it that way.
    const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
    const { page } = ws
    try {
      await openFields(page)
      await rowWithText(page, 'status').locator('.pill-widget, .clone-pill').first().click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      await page.keyboard.type('child')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(800)
      await expect(focusedRow(page).locator('.block-editor-input')).toHaveText('child')
      await page.keyboard.press('Shift+Tab')
      await page.waitForTimeout(800)
      await expect(focusedRow(page).locator('.block-editor-input')).toHaveText('child')
      await page.keyboard.type('!')
      await expect(rowWithText(page, 'child!')).toBeVisible()
    } finally {
      await ws.close()
    }
  })
})
