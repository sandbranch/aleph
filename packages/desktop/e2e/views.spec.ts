// A list's view (V1, docs/plans/views.md): sorted, grouped under the
// value's node as a head, done tasks hidden; kept in the file on the block;
// the file keeps your order, so Tab indents under the row shown above, and a
// move by hand in a sorted list asks to turn the sort off.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'
import { editorWithText, rowOf } from './rows.js'

const STAMP = '[2026-10-09 Fri 09:00]'
const { drawer } = madeAt(STAMP)
const FRUIT = 'v1000000-0000-4000-a000-000000000001'
const CHORES = 'v1000000-0000-4000-a000-000000000002'
const DATE = 'v1000000-0000-4000-a000-000000000003'
const STATUS = 'v1000000-0000-4000-a000-000000000010'
const TODO = 'v1000000-0000-4000-a000-000000000011'
const DOING = 'v1000000-0000-4000-a000-000000000012'
const id = (n: number) => `v1000000-0000-4000-a000-0000000001${String(n).padStart(2, '0')}`

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Fruit
${drawer(FRUIT, ':SORT: text\n:GROUP: field status\n')}**** Pear
${drawer(id(1), `:status: [[id:${TODO}][To do]]\n`)}**** Apple
${drawer(id(2), `:status: [[id:${DOING}][Doing]]\n`)}**** Date
${drawer(DATE, `:status: [[id:${TODO}][To do]]\n`)}**** Fig
${drawer(id(3))}*** Chores
${drawer(CHORES)}**** Shopping
${drawer(id(4))}**** DONE Dishes
${drawer(id(5))}**** Laundry
${drawer(id(6))}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** status
${drawer(STATUS, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n')}**** Options
${drawer('v1000000-0000-4000-a000-000000000013', ':KIND: options\n')}***** To do
${drawer(TODO)}***** Doing
${drawer(DOING)}*** participants
${drawer('v1000000-0000-4000-a000-000000000014', ':TYPE: free\n:MULTI: false\n')}`

const org = (ws: Workspace) => workspaceText(ws.dir)
/** The drawer of a block's heading in the file. */
const drawerOf = (ws: Workspace, blockId: string) => {
  const text = org(ws)
  const at = text.indexOf(`:ID: ${blockId}`)
  return at === -1 ? '' : text.slice(at, text.indexOf(':END:', at))
}
/** A row's view line: under its Properties, right above its list (2026-10-11). */
const chipLine = (blockId: string) =>
  `.outline-item:has(> .outline-item-row[data-row-block-id="${blockId}"]) > .outline-item-children .row-view`
const chipOf = (page: Page, blockId: string) => page.locator(chipLine(blockId)).first()

/** What a list under a row shows, in order: heads, labels and rows' text. */
function shown(page: Page, blockId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const item = document.querySelector(`.outline-item-row[data-row-block-id="${id}"]`)?.parentElement
    const list = item?.querySelector(':scope > .outline-item-children')
    if (!list) return []
    // The list's own entries: those whose nearest row up is this one.
    return [...list.querySelectorAll('.view-group-label, .outline-item')]
      .filter((el) => el.parentElement?.closest('.outline-item') === item)
      .map((el) =>
        el.classList.contains('view-group-label')
          ? `[${el.textContent}]`
          : el.querySelector(':scope > .outline-item-row.is-group-header')
            ? `[${el.querySelector('.view-group-head')?.textContent ?? ''}]`
            : (el.querySelector(':scope > .outline-item-row .block-editor-input')?.textContent ?? ''),
      )
  }, blockId)
}

async function open(page: Page, blockId: string): Promise<void> {
  await rowOf(page, blockId).locator('.outline-item-bullet').first().click()
}

test('a grouped, sorted list shows each group under its value, and says so on its row', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, FRUIT)
    await expect.poll(() => shown(page, FRUIT)).toEqual(['[To do]', 'Date', 'Pear', '[Doing]', 'Apple', '[No status]', 'Fig'])
    await expect(chipOf(page, FRUIT).locator('.view-chip')).toHaveText('Text ↑ · By status')
    await expect(chipOf(page, FRUIT).locator('.view-chip')).toHaveAttribute('title', 'Sorted by text, A to Z. Grouped by status.')

    // Tab indents under the row shown above, whatever your order says.
    await editorWithText(page, 'Pear').click()
    await page.keyboard.press('Tab')
    await expect(page.locator(`.outline-item-row[data-row-block-id="${DATE}"]`).locator('xpath=..').getByText('Pear')).toBeVisible()
    await expect.poll(() => org(ws)).toMatch(/\*\*\*\* Date\n(?:.*\n)*?\*\*\*\*\* Pear/)
  } finally {
    await ws.close()
  }
})

// #1793: a plain-text group head wrote the value as stored ("2026-12-24",
// "true"); it reads as the field's date label and as Yes or No, as the phone does.
test('a list grouped by a date or a yes/no heads each group in words', async () => {
  const DUE = 'v1000000-0000-4000-a000-000000000020'
  const URGENT = 'v1000000-0000-4000-a000-000000000021'
  const source = (field: string) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Errands
${drawer(FRUIT, `:GROUP: field ${field}\n`)}**** Post a parcel
${drawer(id(1), ':due: <2026-12-24 Thu>\n:urgent: true\n')}**** Buy bread
${drawer(id(2), ':due: <2026-12-25 Fri>\n:urgent: false\n')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** due
${drawer(DUE, ':TYPE: date\n:MULTI: false\n')}*** urgent
${drawer(URGENT, ':TYPE: boolean\n:MULTI: false\n')}`
  for (const [field, heads] of [
    ['due', ['Thursday, 24 December', 'Friday, 25 December']],
    ['urgent', ['Yes', 'No']],
  ] as const) {
    const ws = await launchWith(source(field))
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      await open(page, FRUIT)
      await expect.poll(async () => (await page.locator('.view-group-label').allTextContents()).sort()).toEqual([...heads].sort())
    } finally {
      await ws.close()
    }
  }
})

// On the row's line, at the right, the chip read as the page's (Home's first
// row) and pushed the row's tags onto a line of their own (2026-10-11). It
// says how the list under the row shows, so it shows with that list.
test("a row's view shows under its text, right above its list, and only while the row is open", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    const chip = chipOf(page, FRUIT).locator('.view-chip')
    await expect(rowOf(page, FRUIT)).toBeVisible()
    await expect(chip).toHaveCount(0)
    await open(page, FRUIT)
    await expect(chip).toHaveText('Text ↑ · By status')
    const where = await page.evaluate(([id, line]) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const r = inPage(document.querySelector(`.outline-item-row[data-row-block-id="${id}"]`))
      const text = inPage(r.querySelector('.block-editor-input')).getBoundingClientRect()
      const chip = inPage(document.querySelector(line)).getBoundingClientRect()
      const first = inPage(inPage(r.parentElement).querySelector(':scope > .outline-item-children .outline-item')).getBoundingClientRect()
      return { underText: chip.top >= text.bottom, aboveList: chip.bottom <= first.top }
    }, [FRUIT, chipLine(FRUIT)] as const)
    expect(where).toEqual({ underText: true, aboveList: true })
    await open(page, FRUIT)
    await expect(chip).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// View… read the view once, when it opened: an undo while it was open left
// it showing the old view, and its next change saved that back.
test('View… follows an undo made while it is open', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Fruit').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const panel = page.locator('.view-panel')
    const groupBy = panel.getByLabel('Group by')
    await groupBy.selectOption({ label: 'None' })
    await expect.poll(() => drawerOf(ws, FRUIT)).not.toContain(':GROUP:')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => drawerOf(ws, FRUIT)).toContain(':GROUP: field status\n')
    await expect(groupBy).toHaveValue(STATUS)
    // A change after it keeps the group the undo put back.
    await panel.getByRole('radio', { name: 'Hide' }).click()
    await expect.poll(() => drawerOf(ws, FRUIT)).toContain(':FILTER: hide-done\n')
    expect(drawerOf(ws, FRUIT)).toContain(':GROUP: field status\n')
  } finally {
    await ws.close()
  }
})

// A field in the trash keeps its place in a view until the next open
// settles it; View… listed only the Properties anchor's fields, so its
// select fell back to "None" while the list stayed grouped.
test('View… names the field a view groups by after the field goes to the trash', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Properties')
    await editorWithText(page, 'status').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Delete block' }).click()
    const confirm = page.getByRole('alertdialog')
    if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: /Delete|Move/ }).click()
    await expect(editorWithText(page, 'status')).toHaveCount(0)
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Fruit').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const groupBy = page.locator('.view-panel').getByLabel('Group by')
    await expect(groupBy).toHaveValue(STATUS)
    await expect(groupBy.locator('option:checked')).toHaveText('status')
  } finally {
    await ws.close()
  }
})

test("View… offers the fields the list's rows have, and no others", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Fruit').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const sortBy = page.locator('.view-panel').getByLabel('Sort by')
    await expect(sortBy.locator('option')).toHaveText(['Your order', 'Text', 'Date created', 'Date edited', 'status'])
    await expect(page.locator('.view-panel').getByLabel('Group by').locator('option')).toHaveText(['None', 'status'])
  } finally {
    await ws.close()
  }
})

test("a group's head hoists its node along the list's path", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, FRUIT)
    await page.locator('.view-group-head', { hasText: 'To do' }).click()
    await expect(page.locator('.hoist-title')).toHaveText('To do')
    await expect(page.locator('.breadcrumb-bar .crumb', { hasText: 'Fruit' })).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('Clear takes the whole view off at once, and undo puts it back', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, FRUIT)
    await expect.poll(() => shown(page, FRUIT)).toEqual(['[To do]', 'Date', 'Pear', '[Doing]', 'Apple', '[No status]', 'Fig'])
    // "Clear" beside the chip.
    await chipOf(page, FRUIT).locator('.view-chip-clear').click()
    await expect.poll(() => shown(page, FRUIT)).toEqual(['Pear', 'Apple', 'Date', 'Fig'])
    await expect.poll(() => drawerOf(ws, FRUIT)).not.toMatch(/:SORT:|:GROUP:/)
    await expect(chipOf(page, FRUIT).locator('.view-chip')).toHaveCount(0)
    await editorWithText(page, 'Pear').click()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => shown(page, FRUIT)).toEqual(['[To do]', 'Date', 'Pear', '[Doing]', 'Apple', '[No status]', 'Fig'])
    await expect.poll(() => drawerOf(ws, FRUIT)).toContain(':SORT: text\n:GROUP: field status\n')

    // And in View….
    await editorWithText(page, 'Fruit').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const panel = page.locator('.view-panel')
    await panel.getByRole('button', { name: 'Clear' }).click()
    await expect(panel.getByRole('button', { name: 'Clear' })).toHaveCount(0)
    await expect.poll(() => shown(page, FRUIT)).toEqual(['Pear', 'Apple', 'Date', 'Fig'])
    await expect(chipOf(page, FRUIT).locator('.view-chip')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Clear sits centred beside the chip, on the row and under the title', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    // How far apart the two centres are, in px (third look, 2026-10-09:
    // the word's own line box sat 2px high).
    const apart = (scope: string) =>
      page.evaluate((scope) => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const mid = (sel: string) => {
          const b = inPage(document.querySelector(`${scope} ${sel}`)).getBoundingClientRect()
          return b.top + b.height / 2
        }
        return Math.abs(mid('.view-chip') - mid('.view-chip-clear'))
      }, scope)
    await open(page, FRUIT)
    await expect(chipOf(page, FRUIT).locator('.view-chip-clear')).toBeVisible()
    expect(await apart(chipLine(FRUIT))).toBeLessThanOrEqual(0.5)
    await rowOf(page, FRUIT).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title-view .view-chip-clear')).toBeVisible()
    expect(await apart('.hoist-title-view')).toBeLessThanOrEqual(0.5)
  } finally {
    await ws.close()
  }
})

test("the page title's View button opens View…, and carries a dot while a view is on", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    // Fruit has a view: the dot. Chores has none.
    await rowOf(page, FRUIT).locator('.outline-item-bullet').first().dblclick()
    const button = page.locator('.page-view-button')
    await expect(button).toHaveAttribute('aria-label', 'View, set')
    await expect(button.locator('.page-view-button-dot')).toHaveCount(1)
    // With a view on, the button stays, with no hover.
    await page.mouse.move(5, 5)
    await expect(button).toHaveCSS('opacity', '1')
    await button.click()
    await expect(page.locator('.view-panel')).toBeVisible()
    await button.click()
    await expect(page.locator('.view-panel')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+[')
    await rowOf(page, CHORES).locator('.outline-item-bullet').first().dblclick()
    await expect(button).toHaveAttribute('aria-label', 'View')
    await expect(button.locator('.page-view-button-dot')).toHaveCount(0)
    await page.mouse.move(5, 5)
    await expect(button).toHaveCSS('opacity', '0')
  } finally {
    await ws.close()
  }
})

test('View… hides completed tasks, kept in the file, and undo shows them again', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, CHORES)
    await expect.poll(() => shown(page, CHORES)).toEqual(['Shopping', 'Dishes', 'Laundry'])

    await editorWithText(page, 'Chores').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const panel = page.locator('.view-panel')
    await expect(panel).toBeVisible()
    await panel.getByRole('radio', { name: 'Hide' }).click()
    await expect.poll(() => shown(page, CHORES)).toEqual(['Shopping', 'Laundry'])
    await expect.poll(() => drawerOf(ws, CHORES)).toContain(':FILTER: hide-done\n')
    await expect(chipOf(page, CHORES).locator('.view-chip')).toHaveText('Done hidden')

    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await editorWithText(page, 'Shopping').click()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => shown(page, CHORES)).toEqual(['Shopping', 'Dishes', 'Laundry'])
    await expect.poll(() => drawerOf(ws, CHORES)).not.toContain(':FILTER:')
  } finally {
    await ws.close()
  }
})

test('a move by hand in a sorted list asks to turn the sort off, and then moves', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, CHORES)
    await editorWithText(page, 'Chores').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    await page.locator('.view-panel').getByLabel('Sort by').selectOption({ label: 'Text' })
    await expect.poll(() => shown(page, CHORES)).toEqual(['Dishes', 'Laundry', 'Shopping'])
    await expect.poll(() => drawerOf(ws, CHORES)).toContain(':SORT: text\n')
    await page.keyboard.press('Escape')

    await editorWithText(page, 'Laundry').click()
    await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('Turn the sort off?')
    await expect(dialog).toContainText('This list is sorted by text, so a node you move by hand wouldn’t show where you put it.')
    await dialog.getByRole('button', { name: 'Turn sort off' }).click()
    // Your order, with the move: Laundry up past Dishes.
    await expect.poll(() => shown(page, CHORES)).toEqual(['Shopping', 'Laundry', 'Dishes'])
    await expect.poll(() => drawerOf(ws, CHORES)).not.toContain(':SORT:')
  } finally {
    await ws.close()
  }
})

// Home, the Library and a day had no View button: the button sat behind a
// title's menu, which an anchor has none of, and a day's title is its own
// (TASKS.md, 2026-10-11). Their lists take a view like any other.
test('the Notebook, the Library and a day carry the View button; a sort in the Notebook orders it and lands on its drawer', async () => {
  const HOME = '00000000-0000-0000-0000-000000000008'
  const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer(HOME)}*** Pear
${drawer(id(1))}*** Apple
${drawer(id(2))}*** Fig
${drawer(id(3))}** Library
${drawer('00000000-0000-0000-0000-000000000002')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    const top = () => page.locator('.outline-item-row[data-placement-id] .block-editor-input').allTextContents()
    await expect.poll(top).toEqual(['Pear', 'Apple', 'Fig'])
    const button = page.locator('.section-title-wrapper .page-view-button')
    await expect(button).toHaveCount(1)
    await page.locator('.section-title').hover()
    await expect(button).toHaveCSS('opacity', '1')
    await button.click()
    await page.locator('.view-panel').getByLabel('Sort by').selectOption({ label: 'Text' })
    await expect.poll(top).toEqual(['Apple', 'Fig', 'Pear'])
    await expect.poll(() => drawerOf(ws, HOME)).toContain(':SORT: text\n')
    await page.keyboard.press('Escape')
    // The view's chip under the title, and the dot.
    await expect(page.locator('.hoist-title-view .chip, .hoist-title-view [class*="view-chip"]').first()).toBeVisible()
    await expect(button.locator('.page-view-button-dot')).toHaveCount(1)

    await gotoSection(page, 'Library')
    await expect(page.locator('.section-title-wrapper .page-view-button')).toHaveCount(1)
    // Calendar opens on today's day.
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.section-title-wrapper .page-view-button')).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test("a page's view chip sits under its Properties, right above the list", async () => {
  // The chip sat above the tags, which pull up toward the title, so the two
  // overlapped; then above the Properties, it read as theirs (2026-10-11).
  const PAGE = id(30)
  const SUBJECT = id(34)
  const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Letter  :email:
${drawer(PAGE, ':SORT: text\n:subject: Phase 2\n')}**** b
${drawer(id(31))}**** a
${drawer(id(32))}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** email
${drawer(id(33))}**** Fields
${drawer(id(35), ':KIND: fields\n')}***** [[ref:${SUBJECT}][subject]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** subject
${drawer(SUBJECT, ':TYPE: free\n:MULTI: false\n')}`)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await rowOf(page, PAGE).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title-view .view-chip')).toBeVisible()
    await expect(page.locator('.property-table')).toBeVisible()
    const box = (sel: string) => page.locator(sel).first().evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect)
    const title = await box('.hoist-title')
    const tags = await box('.hoist-title-tags')
    const table = await box('.property-table')
    const chip = await box('.hoist-title-view .view-chip')
    // "a", first in the sorted list.
    const first = await box(`.outline-item-row[data-row-block-id="${id(32)}"]`)
    // The tags close under the title; the chip below the Properties with
    // room between, and close on the list's first row.
    expect(tags.top - title.bottom).toBeLessThanOrEqual(8)
    expect(chip.top - table.bottom).toBeGreaterThanOrEqual(12)
    expect(first.top - chip.bottom).toBeGreaterThanOrEqual(0)
    expect(first.top - chip.bottom).toBeLessThanOrEqual(8)
  } finally {
    await ws.close()
  }
})

test("a tag's page, a field's page and their containers offer no view", async () => {
  // They list in the schema's order (2026-10-11: "Property and Tag pages
  // should not have view options").
  const TAG = id(40)
  const DEF = id(41)
  const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Pear
${drawer(id(42))}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** recipe
${drawer(TAG)}**** Fields
${drawer(id(43), ':KIND: fields\n')}***** [[ref:${DEF}][time]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** time
${drawer(DEF, ':TYPE: free\n:MULTI: false\n')}`)
  try {
    const { page } = ws
    const viewItem = page.locator('.block-context-menu-item', { hasText: 'View…' })
    const noViewIn = async (label: string) => {
      await editorWithText(page, label).click({ button: 'right' })
      await expect(page.locator('.block-context-menu-item').first()).toBeVisible()
      await expect(viewItem).toHaveCount(0)
      await page.keyboard.press('Escape')
    }
    // A plain row offers it, as the control.
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Pear').click({ button: 'right' })
    await expect(viewItem).toHaveCount(1)
    await page.keyboard.press('Escape')

    await gotoSection(page, 'Tags')
    await noViewIn('recipe')
    await rowOf(page, TAG).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText('recipe')
    await expect(page.locator('.page-view-button')).toHaveCount(0)
    await noViewIn('Fields')

    await gotoSection(page, 'Properties')
    await noViewIn('time')
    await rowOf(page, DEF).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText('time')
    await expect(page.locator('.page-view-button')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// What a list shows (`:SHOW:`, the answers of 2026-10-13 and 14): the field
// it sorts by on each row by itself, muted at the row's end; View…'s Show
// adds fields or takes that one off, the whole list in the file once it
// differs; a search node's Paths puts each result's path above it.
const RECIPES = id(50)
const TEMPO = id(51)
const DATA = id(52)
const PLACES = id(53)
const CITIES = id(54)
const SHOW_SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Recipes
${drawer(RECIPES, ':SORT: field tempo\n')}**** Bolo
${drawer(id(55), ':tempo: 45\n:data: 2026-10-16\n')}**** Sopa
${drawer(id(56), ':tempo: 30\n')}**** Arroz  :receita:
${drawer(id(57), ':tempo: 90\n')}*** Places
${drawer(PLACES)}**** Lisbon  :city:
${drawer(id(58))}**** Porto  :city:
${drawer(id(59))}*** Cities
${drawer(CITIES, ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["city"]}}\n')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** city
${drawer(id(60))}*** receita
${drawer(id(61))}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** tempo
${drawer(TEMPO, ':TYPE: number\n:MULTI: false\n')}*** data
${drawer(DATA, ':TYPE: date\n:MULTI: false\n')}`

const detailsOf = (page: Page, label: string) =>
  page.locator('.outline-item-row', { has: editorWithText(page, label) }).locator('.row-details')

test("a sorted list shows its field on each row; Show adds one and takes the sort's off, in the file, and undo puts it back", async () => {
  const ws = await launchWith(SHOW_SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, RECIPES)
    await expect(detailsOf(page, 'Sopa')).toHaveText('30')
    await expect(detailsOf(page, 'Bolo')).toHaveText('45')
    await expect(detailsOf(page, 'Arroz')).toHaveText('90')
    // A tagged row's keep the row's right edge, on its first line, its tags
    // following its text (the answer of 2026-10-29).
    const arroz = await page.evaluate(() => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const d = inPage([...document.querySelectorAll('.row-details')].find((e) => e.textContent === '90'))
      const row = inPage(d.closest('.outline-item-row'))
      const tag = row.querySelector('.block-tags-inline > .block-tag')?.getBoundingClientRect()
      const box = d.getBoundingClientRect()
      return tag === undefined ? null : {
        line: Math.abs(box.top + 10 - (tag.top + tag.height / 2)) < 2,
        edge: Math.abs(row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight) - box.right) < 1,
        after: box.left > tag.right,
      }
    })
    expect(arroz).toEqual({ line: true, edge: true, after: true })
    expect(drawerOf(ws, RECIPES)).not.toContain(':SHOW:')

    await editorWithText(page, 'Recipes').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const panel = page.locator('.view-panel')
    await panel.getByLabel('Show a property').selectOption({ label: 'data' })
    await expect.poll(() => drawerOf(ws, RECIPES)).toContain(':SHOW: field tempo, field data\n')
    await expect(detailsOf(page, 'Bolo')).toContainText(/^45 · \w+day, 16 October/)

    await panel.getByRole('button', { name: 'Stop showing tempo' }).click()
    await expect.poll(() => drawerOf(ws, RECIPES)).toContain(':SHOW: field data\n')
    await expect(detailsOf(page, 'Sopa')).toHaveCount(0)
    await expect(detailsOf(page, 'Bolo')).toContainText(/^\w+day, 16 October/)

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => drawerOf(ws, RECIPES)).toContain(':SHOW: field tempo, field data\n')
    await expect(detailsOf(page, 'Sopa')).toHaveText('30')
  } finally {
    await ws.close()
  }
})

test("a search node's Paths puts each result's path above it, in the file, and a crumb opens that place", async () => {
  const ws = await launchWith(SHOW_SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await open(page, CITIES)
    await expect(editorWithText(page, 'Lisbon')).toBeVisible()
    await expect(page.locator('.row-path')).toHaveCount(0)

    await editorWithText(page, 'Cities').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
    const paths = page.locator('.view-panel').getByRole('switch', { name: "Show each result's path" })
    await paths.click()
    await expect.poll(() => drawerOf(ws, CITIES)).toContain(':SHOW: path\n')
    // Each result's place outside the Library, which a tagged node also has.
    await expect(page.locator('.row-path')).toHaveCount(2)
    await expect(page.locator('.row-path').first()).toContainText('Places')
    await expect(page.locator('.row-path').first()).not.toContainText('Library')
    await page.keyboard.press('Escape')

    await page.locator('.row-path').first().getByText('Places').click()
    await expect(page.locator('.hoist-title')).toHaveText('Places')
  } finally {
    await ws.close()
  }
})

/**
 * Two rows whose views hide their done tasks: Errands, holding one visible
 * row and one done, under Groceries; and Blank, no text, holding a done
 * task alone.
 */
const HIDING = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Groceries
${drawer(id(20))}*** Errands
${drawer(id(21), ':FILTER: hide-done\n')}**** Post office
${drawer(id(22))}**** DONE Bank
${drawer(id(23))}*** Before blank
${drawer(id(24))}***${' '}
${drawer(id(25), ':FILTER: hide-done\n')}**** DONE Paid the rent
${drawer(id(26))}`

async function caretAtStart(page: Page, locator: Locator): Promise<void> {
  await locator.click()
  await page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const el = document.activeElement as HTMLElement
    const range = document.createRange()
    range.setStart(el, 0)
    range.collapse(true)
    inPage(getSelection()).removeAllRanges()
    inPage(getSelection()).addRange(range)
  })
  await page.waitForTimeout(300)
}

test('a merge takes the done tasks a view hides with the row, into the row it joins', async () => {
  const ws = await launchWith(HIDING)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await caretAtStart(page, editorWithText(page, 'Errands'))
    await page.keyboard.press('Backspace')
    await expect(editorWithText(page, 'GroceriesErrands')).toBeVisible()
    // Bank, done and hidden there, is under the joined row in the file, out of the trash.
    await expect.poll(() => org(ws)).toMatch(/\*\*\* GroceriesErrands\n[^*]*:END:\n\*\*\*\* Post office\n[^*]*:END:\n\*\*\*\* DONE Bank\n/)
  } finally {
    await ws.close()
  }
})

test('Backspace on an empty row whose view hides its done tasks keeps the row, with them', async () => {
  const ws = await launchWith(HIDING)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    const blank = rowOf(page, id(25)).locator('.block-editor-input').first()
    await blank.click()
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(600)
    await expect(rowOf(page, id(25))).toHaveCount(1)
    // And left with the caret elsewhere, it stays too.
    await editorWithText(page, 'Groceries').click()
    await page.waitForTimeout(1500)
    await expect(rowOf(page, id(25))).toHaveCount(1)
    expect(org(ws)).toContain('**** DONE Paid the rent')
    expect(org(ws)).toContain(`:ID: ${id(25)}`)
  } finally {
    await ws.close()
  }
})

// A row made between two rows of a list hiding its done tasks keeps clear of
// a hidden task's position (2026-11-14): Enter after Post office, the row
// ticked done (hidden), then Enter after Post office again took the hidden
// row's very key, and the next gesture between them rang.
const TIE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Errands
${drawer(id(30), ':FILTER: hide-done\n')}**** Post office
${drawer(id(31))}**** Pharmacy
${drawer(id(32))}`

test('a row made where a done task hides takes a position of its own', async () => {
  const ws = await launchWith(TIE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await rowOf(page, id(30)).locator('.outline-item-toggle').first().click()
    await expect(editorWithText(page, 'Post office')).toBeVisible()
    const enterAfterPostOffice = async (typed: string) => {
      await editorWithText(page, 'Post office').click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      await page.keyboard.type(typed)
      await page.waitForTimeout(400)
    }
    await enterAfterPostOffice('Stamps')
    // Ticked done: the view hides it.
    await page.keyboard.press('ControlOrMeta+Enter')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(editorWithText(page, 'Stamps')).toHaveCount(0)
    await page.waitForTimeout(800)
    await enterAfterPostOffice('Envelopes')
    await page.waitForTimeout(800)
    const read = await page.evaluate(async (parentId) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const [w] = await (window as unknown as { aleph: { invoke: <T>(c: string, a: unknown) => Promise<T> } }).aleph.invoke<Array<{ rows: Array<{ block: { content: string }; placement: { position: string } }>; hidden?: string[] }>>(
        'read_children_windows',
        { reads: [{ parentId, at: { index: 0 }, count: 50 }] },
      )
      return { rows: inPage(w).rows.map((r) => [r.block.content, r.placement.position]), hidden: inPage(w).hidden ?? [] }
    }, id(30))
    expect(read.rows.map(([content]) => content)).toEqual(['Post office', 'Envelopes', 'Pharmacy'])
    expect(read.hidden).toHaveLength(1)
    const envelopes = present(read.rows.find(([content]) => content === 'Envelopes'))[1]
    expect(read.hidden).not.toContain(envelopes)
  } finally {
    await ws.close()
  }
})

// A Tab into a closed row whose view hides its done tasks keeps clear of a
// hidden task's position (2026-11-16): the row counts no rows, its done task
// hidden, so the window took its list as empty and gave the row the first
// key, the very one the done task holds.
const TAB_TIE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Errands
${drawer(id(40), ':FILTER: hide-done\n')}**** DONE Stamps
${drawer(id(41))}*** Buy bread
${drawer(id(42))}`

test('a row tabbed into a closed row whose view hides its done tasks takes a position of its own', async () => {
  const ws = await launchWith(TAB_TIE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Buy bread').click()
    await page.keyboard.press(lineEndKey)
    // The read ahead of the row above, which the caret's arrival starts.
    await page.waitForTimeout(400)
    await page.keyboard.press('Tab')
    await expect.poll(() => org(ws)).toMatch(/\*\*\* Errands\n[^*]*:END:\n\*\*\*\* (DONE Stamps\n[^*]*:END:\n\*\*\*\* Buy bread|Buy bread\n[^*]*:END:\n\*\*\*\* DONE Stamps)\n/)
    const read = await page.evaluate(async (parentId) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const [w] = await (window as unknown as { aleph: { invoke: <T>(c: string, a: unknown) => Promise<T> } }).aleph.invoke<Array<{ rows: Array<{ block: { content: string }; placement: { position: string } }>; hidden?: string[] }>>(
        'read_children_windows',
        { reads: [{ parentId, at: { index: 0 }, count: 50 }] },
      )
      return { rows: inPage(w).rows.map((r) => [r.block.content, r.placement.position]), hidden: inPage(w).hidden ?? [] }
    }, id(40))
    expect(read.rows.map(([content]) => content)).toEqual(['Buy bread'])
    expect(read.hidden).toHaveLength(1)
    expect(read.hidden).not.toContain(present(read.rows[0])[1])
  } finally {
    await ws.close()
  }
})
