// Repeat (backlog #144, docs/plans/repeat-last-action.md): one key does the
// last tag added or taken off, Move to… or Bring back on… again, on the row
// with the caret or on a selection of two or more rows, as one undo step. A
// repeat that would change nothing rings the bell, and nothing remembered
// does too.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchOn, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { rowWithText } from './rows.js'
import { withoutPropertyDrawers } from '../test-support/org-text.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const DUNE = 'bb144000-0000-4000-a000-000000000001'
const EMMA = 'bb144000-0000-4000-a000-000000000002'
const SHELF = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Dune
${drawer(DUNE)}*** Emma
${drawer(EMMA)}*** Ulysses
*** Kim
*** Hamlet
*** Reading list
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

const REPEAT = 'ControlOrMeta+Shift+y'
const org = (dir: string) => withoutPropertyDrawers(workspaceText(dir))
const menuItem = (page: Page, label: string) => page.locator('.block-context-menu-item', { hasText: label })

/** Starts watching the bell; the returned function reads the rows that rang it since, by their text or node id. */
async function watchBell(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const rang: string[] = []
    Object.assign(window, { rang })
    const observer = new MutationObserver((recs) => {
      for (const r of recs) {
        const el = r.target as Element
        if (el.hasAttribute('data-bell')) rang.push(el.querySelector('.block-editor-input')?.textContent ?? el.getAttribute('data-row-block-id') ?? '')
      }
    })
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-bell'] })
  })
  return async () => {
    await page.waitForTimeout(400)
    return page.evaluate(() => {
      const rang = Reflect.get(window, 'rang') as string[]
      return rang.splice(0)
    })
  }
}

async function addTagFromMenu(page: Page, row: string, tag: string) {
  await rowWithText(page, row).click({ button: 'right' })
  await menuItem(page, 'Add tag').click()
  await page.keyboard.type(tag)
  await page.waitForTimeout(500)
  await page.keyboard.press('Enter')
}

test('a tag repeats on the row with the caret and on a selection, one undo each, and typing keeps it', async () => {
  const ws = await launch(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await addTagFromMenu(page, 'Dune', 'reading')
    await expect.poll(() => org(ws.dir)).toMatch(/Dune\s+:reading:/)

    // The caret row.
    await rowWithText(page, 'Emma').locator('.block-editor-input').first().click()
    await page.keyboard.press(REPEAT)
    await expect.poll(() => org(ws.dir)).toMatch(/Emma\s+:reading:/)
    expect(org(ws.dir)).not.toMatch(/Ulysses\s+:reading:/)

    // Typing in a row does not make Aleph forget it.
    await rowWithText(page, 'Ulysses').locator('.block-editor-input').first().click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' 1922')
    await page.keyboard.press(REPEAT)
    await expect.poll(() => org(ws.dir)).toMatch(/Ulysses 1922\s+:reading:/)

    // One undo takes the repeat off its row alone.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).not.toMatch(/Ulysses 1922\s+:reading:/)
    expect(org(ws.dir)).toMatch(/Emma\s+:reading:/)

    // A selection of two: both take it, and one undo takes both off.
    await rowWithText(page, 'Kim')
      .locator('.block-editor-input')
      .first()
      .click({ modifiers: ['ControlOrMeta'] })
    await rowWithText(page, 'Hamlet')
      .locator('.block-editor-input')
      .first()
      .click({ modifiers: ['ControlOrMeta'] })
    await page.keyboard.press(REPEAT)
    await expect.poll(() => org(ws.dir)).toMatch(/Kim\s+:reading:/)
    expect(org(ws.dir)).toMatch(/Hamlet\s+:reading:/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).not.toMatch(/Kim\s+:reading:/)
    expect(org(ws.dir)).not.toMatch(/Hamlet\s+:reading:/)
    expect(org(ws.dir)).toMatch(/Emma\s+:reading:/)
  } finally {
    await ws.close()
  }
})

test('a repeat that would change nothing rings the bell and writes nothing', async () => {
  const ws = await launch(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const rang = await watchBell(page)
    // Nothing remembered yet.
    await rowWithText(page, 'Emma').locator('.block-editor-input').first().click()
    const before = org(ws.dir)
    await page.keyboard.press(REPEAT)
    expect(await rang()).toEqual(['Emma'])
    expect(org(ws.dir)).toBe(before)

    // The row already has the tag.
    await addTagFromMenu(page, 'Dune', 'reading')
    await expect.poll(() => org(ws.dir)).toMatch(/Dune\s+:reading:/)
    await rowWithText(page, 'Dune').locator('.block-editor-input').first().click()
    await rang()
    const tagged = org(ws.dir)
    await page.keyboard.press(REPEAT)
    expect(await rang()).toEqual(['Dune'])
    expect(org(ws.dir)).toBe(tagged)
  } finally {
    await ws.close()
  }
})

test('a tag taken off repeats on the next row, and the palette names what it repeats', async () => {
  const ws = await launch(SHELF.replace('*** Dune', '*** Dune  :reading:').replace('*** Emma', '*** Emma  :reading:'))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const chip = rowWithText(page, 'Dune').locator('.block-tag', { hasText: 'reading' })
    await chip.hover()
    await chip.locator('.block-tag-remove').click()
    await expect.poll(() => org(ws.dir)).not.toMatch(/Dune\s+:reading:/)
    expect(org(ws.dir)).toMatch(/Emma\s+:reading:/)

    await rowWithText(page, 'Emma').locator('.block-editor-input').first().click()
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('repeat')
    await expect(page.locator('.palette-item', { hasText: 'Repeat: Remove tag #reading' }).locator('.palette-item-keys')).toHaveText('⇧⌘Y')
    await page.keyboard.press('Enter')
    await expect.poll(() => org(ws.dir)).not.toMatch(/Emma\s+:reading:/)
  } finally {
    await ws.close()
  }
})

test('Move to… repeats on a row and on a selection, one undo each', async () => {
  const ws = await launch(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Dune').click({ button: 'right' })
    await menuItem(page, 'Move to…').click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await page.keyboard.type('Read')
    await expect(page.locator('.picker-item .suggestion-row-title')).toHaveText(['Reading list'])
    await page.keyboard.press('Enter')
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Reading list\n\*\*\*\* Dune\n/)

    await rowWithText(page, 'Emma').locator('.block-editor-input').first().click()
    await page.keyboard.press(REPEAT)
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Reading list\n\*\*\*\* Dune\n\*\*\*\* Emma\n/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).not.toMatch(/\*\*\*\* Emma/)

    await rowWithText(page, 'Ulysses').locator('.block-editor-input').first().click()
    await rowWithText(page, 'Kim')
      .locator('.block-editor-input')
      .first()
      .click({ modifiers: ['ControlOrMeta'] })
    await page.keyboard.press(REPEAT)
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\*\* Dune\n\*\*\*\* Ulysses\n\*\*\*\* Kim\n/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).not.toMatch(/\*\*\*\* Kim/)
    expect(org(ws.dir)).toMatch(/\*\*\*\* Dune\n/)
  } finally {
    await ws.close()
  }
})

test('Bring back on… repeats on another row, and on the row already there rings the bell', async () => {
  const ws = await launch(SHELF)
  const { page } = ws
  const now = new Date(NOW)
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const pad = (n: number) => String(n).padStart(2, '0')
  const monthFile = () => {
    try {
      return readFileSync(join(ws.dir, 'calendar', `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}.org`), 'utf8')
    } catch {
      return ''
    }
  }
  try {
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Dune').click({ button: 'right' })
    await menuItem(page, 'Bring back on…').click()
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    if (tomorrow.getMonth() !== now.getMonth()) await picker.getByRole('button', { name: 'Next month' }).click()
    await picker
      .locator('.calendar-date-picker-cell', { has: page.locator('.calendar-date-picker-cell-num', { hasText: new RegExp(`^${tomorrow.getDate()}$`) }) })
      .first()
      .click()
    await expect(picker).toHaveCount(0)
    await expect.poll(monthFile).toContain(`[[id:${DUNE}]`)

    await rowWithText(page, 'Emma').locator('.block-editor-input').first().click()
    await page.keyboard.press(REPEAT)
    await expect.poll(monthFile).toContain(`[[id:${EMMA}]`)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(monthFile).not.toContain(`[[id:${EMMA}]`)
    expect(monthFile()).toContain(`[[id:${DUNE}]`)

    // Dune is on that day already: nothing to do.
    await rowWithText(page, 'Dune').click()
    const rang = await watchBell(page)
    await page.keyboard.press(REPEAT)
    expect(await rang()).toEqual([DUNE])
  } finally {
    await ws.close()
  }
})

test('Repeat answers to the keys Settings › Shortcuts gives it, and Cmd+Y stays redo', async () => {
  const ws = await launch(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Shortcuts' }).click()
    const keys = page.getByLabel('Repeat the last action keys')
    await expect(keys).toHaveText('⇧⌘Y')
    await keys.click()
    await page.keyboard.press('ControlOrMeta+Shift+u')
    await expect(keys).toHaveText('⇧⌘U')
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)

    await addTagFromMenu(page, 'Dune', 'reading')
    await expect.poll(() => org(ws.dir)).toMatch(/Dune\s+:reading:/)
    await rowWithText(page, 'Emma').locator('.block-editor-input').first().click()
    // The old keys do nothing now; the new ones repeat.
    await page.keyboard.press(REPEAT)
    await page.waitForTimeout(400)
    expect(org(ws.dir)).not.toMatch(/Emma\s+:reading:/)
    await page.keyboard.press('ControlOrMeta+Shift+u')
    await expect.poll(() => org(ws.dir)).toMatch(/Emma\s+:reading:/)

    // Cmd+Y is redo: it brings back what Cmd+Z took.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).not.toMatch(/Emma\s+:reading:/)
    await page.keyboard.press('ControlOrMeta+y')
    await expect.poll(() => org(ws.dir)).toMatch(/Emma\s+:reading:/)
  } finally {
    await ws.close()
  }
})
