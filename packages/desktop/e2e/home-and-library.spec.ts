// The Notebook, and a Library that files itself (O7, docs/plans/o7-home-and-library.md).
//
// The Notebook (Home's old name) is the user's outline, second in the sidebar. The Library is kept by
// the app: no rows are written into it by hand, a node in two places is
// filed there and leaves when it is down to one, and an orphan carries a
// chip and can be listed alone.

import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { lineStartKey, lineEndKey } from './line-keys.js'
import { withoutPropertyDrawers } from '../test-support/org-text.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const DUNE = 'ab000000-0000-4000-a000-000000000001'
const PERSON = 'ab000000-0000-4000-a000-000000000002'

// Dune is in Home and under Reading list: two places, so the Library files
// it on load. Lonely is an old untagged note written straight into the
// Library, which nothing links to: an orphan. Ada is tagged, and nothing
// names her: an orphan too (2026-11-14).
const SHELF = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Reading list
**** [[id:${DUNE}][Dune]]
*** Dune
${drawer(DUNE)}*** Ideas
** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Lonely
*** Ada  :person:
${drawer(PERSON)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** person
`

// The outline's shape, with every row's property drawer taken out (docs/plans/row-ids-and-times.md).
const org = (dir: string) => withoutPropertyDrawers(workspaceText(dir))

/** The texts of the Library's own rows, in order. */
function libraryRows(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.outline-item-row[data-parent-block-id="00000000-0000-0000-0000-000000000002"]')].map(
      (row) => (row.querySelector('.block-editor-input, .pill-widget')?.textContent ?? '').replace(/\u200B/g, '').trim(),
    ),
  )
}

function rowOf(page: Page, title: string) {
  return page
    .locator('.outline-item-row[data-row-key]', {
      has: page.locator('.block-editor-input, .pill-widget', { hasText: new RegExp(`^${title}\u200B?$`) }),
    })
    .first()
}

const menuItem = (page: Page, label: string) => page.locator('.block-context-menu-item', { hasText: label })

test('the Calendar comes first in the sidebar and the Notebook second, and the app opens on Today', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await expect(page.locator('.sidebar-item-label').first()).toHaveText('Calendar')
    await expect(page.locator('.sidebar-item-label').nth(1)).toHaveText('Notebook')
    await expect(page.locator('.sidebar-item--active .sidebar-item-label')).toHaveText('Calendar')
    await gotoSection(page, 'Notebook')
    await expect(page.locator('.section-title')).toHaveText('Notebook')
    await expect(rowOf(page, 'Reading list')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('the sidebar keeps Calendar, Notebook, Graph and Map; the Library, Tags, Properties and Trash fold at its bottom (TV1)', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await expect(page.locator('.sidebar-sections .sidebar-item-label')).toHaveText(['Calendar', 'Notebook', 'Graph', 'Map'])
    // The workspace goes by its name, without the extension.
    // The workspace's name is its folder's (EA12a).
    await expect(page.locator('.sidebar-workspace-trigger-name')).toHaveText(basename(ws.dir))
    await expect(page.locator('.sidebar-folded .sidebar-item')).toHaveCount(0)
    await gotoSection(page, 'Library')
    await expect(page.locator('.section-title')).toHaveText('Library')
    await expect(page.locator('.sidebar-item--active')).toHaveText('Library')
    // Tags and Properties each have a title of their own.
    await gotoSection(page, 'Tags')
    await expect(page.locator('.section-title')).toHaveText('Tags')
    await gotoSection(page, 'Properties')
    await expect(page.locator('.section-title')).toHaveText('Properties')
    await expect(page.locator('.sidebar-folded .sidebar-item-label')).toHaveText(['Library', 'Tags', 'Properties', 'Trash'])
    // Open, a rule above the group sets it apart, the group's own (it folds with it).
    await expect(page.locator('.sidebar-folded-items')).toHaveCSS('border-top-width', '1px')
    // Settings sits across from the disclosure, and opens and shuts the pane.
    const settings = page.getByRole('button', { name: 'Settings', exact: true })
    await settings.click()
    await expect(page.locator('.settings-pane')).toBeVisible()
    await expect(settings).toHaveAttribute('aria-pressed', 'true')
    await settings.click()
    await expect(page.locator('.settings-pane')).toHaveCount(0)
    await expect(settings).toHaveAttribute('aria-pressed', 'false')
    // Cmd+5 to Cmd+8, folded or not.
    await gotoSection(page, 'Notebook')
    await page.locator('.sidebar-fold-toggle').click()
    await expect(page.locator('.sidebar-folded .sidebar-item')).toHaveCount(0)
    await expect(page.locator('.sidebar-folded')).toHaveCSS('border-top-width', '0px')
    await page.keyboard.press('ControlOrMeta+5')
    await expect(page.locator('.section-title')).toHaveText('Library')
    await page.keyboard.press('ControlOrMeta+6')
    await expect(page.locator('.section-title')).toHaveText('Tags')
    await page.keyboard.press('ControlOrMeta+7')
    await expect(page.locator('.section-title')).toHaveText('Properties')
    await page.keyboard.press('ControlOrMeta+8')
    await expect(page.locator('.trash-view')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('the Library takes no rows by hand: no +, and Enter does nothing', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Lonely')).toBeVisible()
    await expect(page.locator('.outline-item-add-row')).toHaveCount(0)
    const before = await page.locator('.outline-item-row[data-row-key]').count()

    const lonely = rowOf(page, 'Lonely').locator('.block-editor-input').first()
    await lonely.click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Enter')
    await page.keyboard.press(lineStartKey)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(600)
    await expect(page.locator('.outline-item-row[data-row-key]')).toHaveCount(before)
    await expect(lonely).toHaveText('Lonely')
  } finally {
    await ws.close()
  }
})

// The Library keeps its own order (notes of 2026-11-23, backlog
// 01a2097d-4f22): a drag over its top level shows no line and lands
// nothing, so no question about turning the sort off, and its View panel's
// Sort offers no "Your order". A node dragged out of it lands in a page open
// to the side, its Library entry kept while its tag files it. A row inside a
// Library page drags as anywhere else.
const SHELF_WITH_ROWS = SHELF.replace('*** Lonely\n', '*** Lonely\n**** First thought\n**** Second thought\n')

/**
 * Press `title`'s bullet and move to `to`. A row just shown by an expand is
 * revealed over a quarter second, its children's body growing in height and
 * clipping the rest, with the rows below sliding down under it: a press aimed
 * in those frames lands on the row below (backlog #1813). So the press waits
 * until the bullet's centre is the row's own.
 */
async function pressAndMoveTo(page: Page, title: string, to: { x?: number; y: number }): Promise<void> {
  const row = rowOf(page, title)
  await expect.poll(() => row.evaluate((el) => {
    const b = el.querySelector('.outline-item-bullet')?.getBoundingClientRect()
    return b !== undefined && el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
  })).toBe(true)
  const bullet = await row.locator('.outline-item-bullet').first().boundingBox()
  if (!bullet) throw new Error(`no bullet for ${title}`)
  const x = bullet.x + bullet.width / 2
  await page.mouse.move(x, bullet.y + bullet.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x ?? x, to.y, { steps: 12 })
  await page.waitForTimeout(150)
}

test("the Library's top level shows no drop line and takes no reorder; a node dragged out lands in a page to the side", async () => {
  const ws = await launchWith(SHELF_WITH_ROWS)
  const { page } = ws
  try {
    const main = page.locator('.app-main:not(.app-main--side)')
    const side = page.locator('.side-pane')
    // Ideas, open to the side.
    await gotoSection(page, 'Notebook')
    await main.locator('.block-editor-input', { hasText: /^Ideas$/ }).first().click({ button: 'right' })
    await menuItem(page, 'Open to the side').click()
    await expect(side.locator('.hoist-title').last()).toHaveText('Ideas')
    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Ada')).toBeVisible()
    const before = await libraryRows(page)

    // Ada moved up past Lonely, in the Library: a drag, and no line.
    const lonely = present(await rowOf(page, 'Lonely').boundingBox())
    await pressAndMoveTo(page, 'Ada', { y: lonely.y + 3 })
    await expect(page.locator('body.outliner-dnd-active')).toHaveCount(1)
    await expect(page.locator('.outliner-dnd-indicator, .outliner-dnd-drop-on')).toHaveCount(0)
    await page.mouse.up()
    await page.waitForTimeout(300)
    await expect(page.getByText('Turn the sort off?')).toHaveCount(0)
    expect(await libraryRows(page)).toEqual(before)

    // Ada dragged into Ideas, to the side: a line there, and Ada lands.
    const title = present(await side.locator('.hoist-title').last().boundingBox())
    await pressAndMoveTo(page, 'Ada', { x: title.x + 40, y: title.y + title.height + 18 })
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await page.mouse.up()
    await expect(side.locator('.block-editor-input', { hasText: /^Ada\u200B?$/ })).toBeVisible()
    await expect.poll(() => libraryRows(page)).toContain('Ada')

    // Sort lists the sorts the Library keeps, and no "Your order".
    await page.locator('.section-title-wrapper .page-view-button').click()
    const sort = page.locator('.view-panel select[aria-label="Sort by"]')
    await expect(sort).toBeVisible()
    const options = await sort.locator('option').allTextContents()
    expect(options).not.toContain('Your order')
    expect(options).toEqual(expect.arrayContaining(['Text', 'Date created', 'Date edited']))
    await page.keyboard.press('Escape')

    // Inside Lonely, its rows drag as anywhere else.
    await main.locator('.block-editor-input', { hasText: /^Lonely\u200B?$/ }).first().click()
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect(rowOf(page, 'Second thought')).toBeVisible()
    const first = present(await rowOf(page, 'First thought').boundingBox())
    await pressAndMoveTo(page, 'Second thought', { y: first.y + 3 })
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() =>
      [...document.querySelectorAll('.app-main:not(.app-main--side) .outline-item-row[data-row-key]')]
        .map((row) => (row.querySelector('.block-editor-input')?.textContent ?? '').replace(/\u200B/g, '').trim())
        .filter((t) => t.endsWith('thought')),
    )).toEqual(['Second thought', 'First thought'])
  } finally {
    await ws.close()
  }
})

test('a node in two places is filed; deleting one takes it out, and undo files it again', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Dune')).toBeVisible()

    // Delete the rendering under Reading list.
    await gotoSection(page, 'Notebook')
    await rowOf(page, 'Reading list').locator('.outline-item-toggle').first().click()
    await page.waitForTimeout(400)
    const clone = page.locator('.outline-item-row[data-row-key]', { has: page.locator('.pill-widget, .block-editor-input', { hasText: /^Dune\u200B?$/ }) })
    await expect(clone).toHaveCount(2)
    await clone.first().click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    await page.waitForTimeout(800)
    await expect(clone).toHaveCount(1)

    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Lonely')).toBeVisible()
    await expect(page.locator('.block-editor-input', { hasText: /^Dune$/ })).toHaveCount(0)

    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(800)
    await gotoSection(page, 'Notebook')
    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Dune')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('an orphan shows its chip, and the filter lists only orphans', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Lonely').locator('.library-orphan-chip')).toHaveText('Orphan')
    await expect(rowOf(page, 'Ada').locator('.library-orphan-chip')).toHaveText('Orphan')
    await expect(rowOf(page, 'Ada').locator('.library-orphan-chip')).toHaveAttribute('title', 'Nothing links to this node, and it appears nowhere outside the Library.')
    await expect(rowOf(page, 'Dune').locator('.library-orphan-chip')).toHaveCount(0)

    // The filter is a row of the Library's View… panel (2026-10-14).
    const button = page.locator('.section-title-wrapper .page-view-button')
    await expect(button.locator('.page-view-button-dot')).toHaveCount(0)
    await button.click()
    const panel = page.locator('.view-panel')
    await panel.locator('.segmented-option', { hasText: 'Orphans (2)' }).click()
    await expect.poll(() => libraryRows(page)).toEqual(['Lonely', 'Ada'])
    await expect(button.locator('.page-view-button-dot')).toHaveCount(1)
    await expect(page.locator('.hoist-title-view .view-chip')).toHaveText('Orphans')
    await panel.locator('.segmented-option', { hasText: 'All' }).click()
    await page.waitForTimeout(400)
    // Created, newest first, the Library's own view (EA12c): Lonely has no
    // :CREATED:, so the load dates it now, and it comes first.
    expect(await libraryRows(page)).toEqual(['Lonely', 'Ada', 'Dune'])
    await expect(page.locator('.hoist-title-view .view-chip')).toHaveCount(0)

    // Clear, on the panel or beside the chip, lists all of it again.
    await panel.locator('.segmented-option', { hasText: 'Orphans (2)' }).click()
    await page.keyboard.press('Escape')
    await page.locator('.hoist-title-view .view-chip-clear').click()
    await expect.poll(() => libraryRows(page)).toEqual(['Lonely', 'Ada', 'Dune'])
    await expect(button.locator('.page-view-button-dot')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Move to… Notebook takes an orphan out of the Library, and undo puts it back', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    await rowOf(page, 'Lonely').click({ button: 'right' })
    await menuItem(page, 'Move to…').click()
    await expect(page.locator('.picker-search')).toBeFocused()
    // Today and Notebook first; the blocks edited most recently follow.
    await expect(page.locator('.picker-item').nth(0)).toHaveText('Today')
    await expect(page.locator('.picker-item').nth(1)).toHaveText('Notebook')
    await page.locator('.picker-item').nth(1).click()
    await page.waitForTimeout(1500)

    await expect(page.locator('.block-editor-input', { hasText: /^Lonely$/ })).toHaveCount(0)
    // The save lands after the window shows the move: on a busy Mac, past the 1.5 s above (backlog #1813).
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Ideas\n\*\*\* Lonely\n\*\* Library/)

    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(1500)
    await gotoSection(page, 'Notebook')
    await gotoSection(page, 'Library')
    await expect(rowOf(page, 'Lonely')).toBeVisible()
  } finally {
    await ws.close()
  }
})

// Backlog #1585: the dialog offers Cancel and Delete everywhere alone (the
// answer of 2026-12-23: Keep it where it is went).
test('deleting a Library node that is used warns with the count and what Delete everywhere does, with Cancel beside it alone', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    await rowOf(page, 'Dune').click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    const dialog = page.locator('.confirm-dialog')
    await expect(dialog.locator('.confirm-title')).toHaveText('Delete “Dune”?')
    // The counts and what Delete everywhere does, a whole sentence each.
    await expect(dialog.locator('.confirm-body')).toContainText('It appears in 2 places outside the Library.')
    await expect(dialog.locator('.confirm-body')).toContainText(
      'Delete everywhere moves it to the Trash, with whatever only it holds, and takes it out of every place.',
    )
    await expect(dialog.locator('.confirm-body')).toContainText('Undo puts everything back.')
    await expect(dialog.locator('.confirm-body')).not.toContainText('Keep it where it is')
    // Delete everywhere is the main button, the one Enter presses, and Cancel
    // is the only other (the answers of 2026-11-14 and 2026-12-23).
    await expect(dialog.getByRole('button', { name: 'Delete everywhere' })).toBeFocused()
    await expect(dialog.getByRole('button')).toHaveText(['Cancel', 'Delete everywhere'])
  } finally {
    await ws.close()
  }
})

test('Delete everywhere takes a used Library node out of every place, and undo puts it back', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    const before = org(ws.dir)
    await gotoSection(page, 'Library')
    await rowOf(page, 'Dune').click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    const dialog = page.locator('.confirm-dialog')
    await expect(dialog.getByRole('button', { name: 'Delete everywhere' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => org(ws.dir)).not.toContain(DUNE)
    // No place keeps a row of it: Reading list holds nothing, Ideas follows it.
    expect(org(ws.dir)).toMatch(/\*\*\* Reading list\n\*\*\* Ideas/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).toBe(before)
  } finally {
    await ws.close()
  }
})

// A field's value that shows a label of its own keeps it when its node is
// deleted everywhere, in the window, in the file and after a rebuild
// (backlog #1809): the plain node the value is left with holds the label.
// The file wrote the deleted node's name before, which Emacs showed, and
// the window kept the label only through the shared document.
const BOOK = 'ab000000-0000-4000-a000-000000000021'
const IDEAS = 'ab000000-0000-4000-a000-000000000022'
const SHELF_WITH_A_FIELD = SHELF.replace('*** Ideas\n', `*** Ideas\n${drawer(IDEAS, `:book: [[id:${DUNE}][The desert novel]]\n`)}`).concat(
  `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}*** book\n${drawer(BOOK, ':TYPE: free\n')}`,
)

/** What the window shows for each value of `blockId`'s fields: its own label, or its node's text. */
async function shownValues(page: Page, blockId: string): Promise<string[]> {
  return page.evaluate(async (id) => {
    const { aleph } = window as Window & { aleph: { invoke: <T>(c: string, a: unknown) => Promise<T> } }
    const fields = await aleph.invoke<Array<{ values: Array<{ value: string; refBlockId: string | null }> }>>('get_block_properties', { blockId: id })
    const shown: string[] = []
    for (const v of fields.flatMap((f) => f.values)) {
      if (v.value !== '' || v.refBlockId === null) shown.push(v.value)
      else shown.push((await aleph.invoke<{ content: string }>('get_block', { id: v.refBlockId })).content)
    }
    return shown
  }, blockId)
}

test('Delete everywhere leaves a value that showed its own label showing it, after a rebuild too', async () => {
  const ws = await launchWith(SHELF_WITH_A_FIELD)
  try {
    let page = ws.page
    await expect.poll(() => shownValues(page, IDEAS)).toEqual(['The desert novel'])
    await gotoSection(page, 'Library')
    await rowOf(page, 'Dune').click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    await page.locator('.confirm-dialog').getByRole('button', { name: 'Delete everywhere' }).click()
    await expect.poll(() => org(ws.dir)).not.toContain(DUNE)
    await expect.poll(() => shownValues(page, IDEAS)).toEqual(['The desert novel'])
    // The file, the record: the value's plain node is written in full under the field, holding the label it showed.
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\*\*\* \[\[id:[^\]]+\]\[book\]\]\n\*\*\*\*\*\* The desert novel\n/)
    // A reopen builds the index from the folder.
    page = await ws.reopen()
    await expect.poll(() => shownValues(page, IDEAS)).toEqual(['The desert novel'])
  } finally {
    await ws.close()
  }
})

// The Trash says where an entry was deleted from, which is where Restore
// puts it back (the answer, 2026-11-15).
test('Delete everywhere leaves the node in the Trash under the page it stood on, and Restore puts it back on each', async () => {
  const ws = await launchWith(SHELF)
  const { page } = ws
  try {
    const before = org(ws.dir)
    await gotoSection(page, 'Library')
    await rowOf(page, 'Dune').click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    await page.locator('.confirm-dialog').getByRole('button', { name: 'Delete everywhere' }).click()
    await expect.poll(() => org(ws.dir)).not.toContain(DUNE)
    await gotoSection(page, 'Trash')
    const entry = page.locator('.trash-entry', { hasText: 'Dune' })
    await expect(entry.locator('.trash-entry-line')).toContainText('Notebook')
    await entry.locator('.trash-entry-line').hover()
    await entry.getByRole('button', { name: 'Restore' }).click()
    await expect.poll(() => org(ws.dir)).toBe(before)
  } finally {
    await ws.close()
  }
})

// The Trash's Restore puts back what a Delete everywhere made plain
// (docs/plans/restore-puts-links-back.md, backlog #50): each mention that
// still reads what the delete left and each value whose plain node is
// unchanged, from the trash file too, and says how many in a toast.
const READ_ROW = 'ab000000-0000-4000-a000-000000000031'
const LEND_ROW = 'ab000000-0000-4000-a000-000000000032'
const A_SHELF = 'ab000000-0000-4000-a000-000000000033'
const USED = SHELF.replace(
  '*** Ideas\n',
  `*** Read [[id:${DUNE}][Dune]] next\n${drawer(READ_ROW)}*** Lend [[id:${DUNE}][Dune]] to Ana\n${drawer(LEND_ROW)}*** A shelf\n${drawer(A_SHELF, `:book: [[id:${DUNE}][Dune]]\n`)}*** Ideas\n`,
).concat(`** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}*** book\n${drawer(BOOK, ':TYPE: free\n')}`)

/** The book field's value line naming Dune, as the file writes a field under its row: the field's heading, then the value. */
const bookNamesDune = (label: string) => new RegExp(`\\[\\[id:${BOOK}\\]\\[book\\]\\]\\n\\*+ \\[\\[id:${DUNE}\\]\\[${label}\\]\\]\\n`)

const trashFile = (dir: string): string => {
  try {
    return readFileSync(join(dir, '.aleph', 'trash.org'), 'utf8')
  } catch {
    return ''
  }
}

async function deleteDuneEverywhere(page: Page, dir: string): Promise<void> {
  await gotoSection(page, 'Library')
  await rowOf(page, 'Dune').click({ button: 'right' })
  await menuItem(page, 'Delete block').click()
  await page.locator('.confirm-dialog').getByRole('button', { name: 'Delete everywhere' }).click()
  await expect.poll(() => org(dir)).not.toContain(DUNE)
}

async function restoreDune(page: Page): Promise<void> {
  await gotoSection(page, 'Trash')
  const entry = page.locator('.trash-entry', { has: page.locator('.block-editor-input', { hasText: /^Dune$/ }) })
  await entry.locator('.trash-entry-line').hover()
  await entry.getByRole('button', { name: 'Restore' }).click()
}

test('Restore puts back the links Delete everywhere left, leaves a row changed since, says how many, and one undo takes them out again', async () => {
  const ws = await launchWith(USED)
  const { page } = ws
  try {
    await deleteDuneEverywhere(page, ws.dir)
    await expect.poll(() => trashFile(ws.dir)).toContain(':TRASHED_MENTION:')
    await gotoSection(page, 'Notebook')
    await rowOf(page, 'Lend Dune to Ana').locator('.block-editor-input').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' soon')
    await expect.poll(() => org(ws.dir)).toContain('Lend Dune to Ana soon')
    await restoreDune(page)
    await expect(page.locator('.toast')).toHaveText('2 of 3 links put back. 1 changed since and stays as text.')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`Read [[id:${DUNE}][Dune]] next`)
    const text = workspaceText(ws.dir)
    expect(text).toContain('Lend Dune to Ana soon')
    expect(text).toMatch(bookNamesDune('Dune'))
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).not.toContain(DUNE)
    expect(org(ws.dir)).toContain('Read Dune next')
  } finally {
    await ws.close()
  }
})

test('with the app’s data gone, Restore still puts back every link from the trash file', async () => {
  const ws = await launchWith(USED)
  try {
    await deleteDuneEverywhere(ws.page, ws.dir)
    await expect.poll(() => trashFile(ws.dir)).toContain(':TRASHED_VALUE:')
    const page = await ws.reopen()
    await restoreDune(page)
    await expect(page.locator('.toast')).toHaveText('3 links put back')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`Read [[id:${DUNE}][Dune]] next`)
    const text = workspaceText(ws.dir)
    expect(text).toContain(`Lend [[id:${DUNE}][Dune]] to Ana`)
    expect(text).toMatch(bookNamesDune('Dune'))
  } finally {
    await ws.close()
  }
})

// A value that showed its own label gets it back with its link (#1809 left
// the label on the plain node; the trash record keeps it for the Restore).
test('Restore gives a value that showed its own label its link and its label back, in the file too', async () => {
  const ws = await launchWith(SHELF_WITH_A_FIELD)
  const { page } = ws
  try {
    await deleteDuneEverywhere(page, ws.dir)
    await expect.poll(() => trashFile(ws.dir)).toMatch(/:TRASHED_VALUE: \[\[id:[^\]]+\]\] \[\[id:[^\]]+\]\[The desert novel\]\]/)
    await restoreDune(page)
    await expect(page.locator('.toast')).toHaveText('1 link put back')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(bookNamesDune('The desert novel'))
    await expect.poll(() => shownValues(page, IDEAS)).toEqual(['The desert novel'])
  } finally {
    await ws.close()
  }
})

// A tagged row deleted from the only page it stands on goes to the Trash
// when nothing names it, and stays in the Library with a toast when
// something does (the answer, 2026-11-14).
const JOAQUIM = 'ab000000-0000-4000-a000-000000000011'
const JOANA = 'ab000000-0000-4000-a000-000000000012'
const PEOPLE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** [[id:${JOAQUIM}][Joaquim]]
*** [[id:${JOANA}][Joana]]
*** Lunch with [[id:${JOANA}][Joana]]
${drawer('ab000000-0000-4000-a000-000000000013')}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Joaquim  :pessoa:
${drawer(JOAQUIM)}*** Joana  :pessoa:
${drawer(JOANA)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** pessoa
`

test('a tagged row nothing names goes to the Trash from its only page', async () => {
  const ws = await launchWith(PEOPLE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowOf(page, 'Joaquim').click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    await expect.poll(() => org(ws.dir)).not.toContain(JOAQUIM)
    await gotoSection(page, 'Trash')
    await expect(page.locator('.trash-entry .block-editor-input, .trash-entry .pill-widget', { hasText: /^Joaquim/ })).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('a tagged row a mention names stays in the Library, and the toast says why and offers Delete everywhere', async () => {
  const ws = await launchWith(PEOPLE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowOf(page, 'Joana').click({ button: 'right' })
    await menuItem(page, 'Delete block').click()
    const toast = page.locator('.toast')
    await expect(toast).toContainText('Joana stays in the Library, named by 1 mention')
    await expect(toast.locator('.toast-action', { hasText: 'Show' })).toBeVisible()
    await toast.locator('.toast-action', { hasText: 'Delete everywhere' }).click()
    // Gone from the Library, the mention left as plain text.
    await expect.poll(() => org(ws.dir)).not.toContain(JOANA)
    expect(org(ws.dir)).toContain('*** Lunch with Joana\n')
  } finally {
    await ws.close()
  }
})

// An undo or redo of a Library node's delete rewrites the rows that mention
// it in the main process. A row open in its editor then shows the text the
// step wrote, and leaving it writes nothing back over it (01a1fc2e-e39b).
const ALPHA = 'ab000000-0000-4000-a000-000000000021'
const SEEING = 'ab000000-0000-4000-a000-000000000022'
// Alpha stands in two places in Home, so the Library files it, and its
// delete asks first.
const MENTIONED = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** see [[id:${ALPHA}][Alpha]] here
${drawer(SEEING)}*** Ideas
**** [[id:${ALPHA}][Alpha]]
*** Alpha
${drawer(ALPHA)}** Library
${drawer('00000000-0000-0000-0000-000000000002')}`

for (const choice of ['Delete everywhere'] as const) {
  test(`undo and redo of ${choice} show the rewritten mention in the open editor, and leaving it keeps it`, async () => {
    const ws = await launchWith(MENTIONED)
    const { page } = ws
    try {
      const linked = `see [[id:${ALPHA}][Alpha]] here`
      await gotoSection(page, 'Library')
      await rowOf(page, 'Alpha').click({ button: 'right' })
      await menuItem(page, 'Delete block').click()
      await page.locator('.confirm-dialog').getByRole('button', { name: choice }).click()
      await expect.poll(() => org(ws.dir)).toContain('*** see Alpha here\n')

      // The mention row, open in its editor with the caret at its end.
      await gotoSection(page, 'Notebook')
      const editor = page.locator(`.app-main .block-editor-input[data-block-id="${SEEING}"]`)
      await expect(editor).toHaveText('see Alpha here')
      await editor.click()
      await page.keyboard.press(lineEndKey)
      await expect(editor).toBeFocused()
      const pills = editor.locator('.inline-link')
      await expect(pills).toHaveCount(0)

      // Undo: the editor shows the link again, and so does the file.
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => org(ws.dir)).toContain(`*** ${linked}\n`)
      await expect(pills).toHaveCount(1)
      await expect(editor).toHaveText(/^see Alpha\u200b? here$/)
      // Leaving the editor writes nothing back over it.
      await page.keyboard.press('Escape')
      await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
      await page.waitForTimeout(2500)
      expect(org(ws.dir)).toContain(`*** ${linked}\n`)

      // Redo, with the row open again: the plain text, in both.
      await editor.click()
      await page.keyboard.press(lineEndKey)
      await expect(editor).toBeFocused()
      await expect(pills).toHaveCount(1)
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await expect.poll(() => org(ws.dir)).toContain('*** see Alpha here\n')
      await expect(pills).toHaveCount(0)
      await expect(editor).toHaveText('see Alpha here')
      await page.keyboard.press('Escape')
      await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
      await page.waitForTimeout(2500)
      expect(org(ws.dir)).toContain('*** see Alpha here\n')
      expect(org(ws.dir)).not.toContain(linked)
    } finally {
      await ws.close()
    }
  })
}

// The delete itself rewrites the rows that mention the node in the main
// process too. A mention row open in its editor in the side pane, while the
// main view's Library deletes the node, shows the plain text the delete
// wrote, and typing there writes no link back.
const NOTES = 'ab000000-0000-4000-a000-000000000023'
const MENTIONED_UNDER_NOTES = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Notes
${drawer(NOTES)}**** see [[id:${ALPHA}][Alpha]] here
${drawer(SEEING)}*** Ideas
**** [[id:${ALPHA}][Alpha]]
*** Alpha
${drawer(ALPHA)}** Library
${drawer('00000000-0000-0000-0000-000000000002')}`

for (const choice of ['Delete everywhere'] as const) {
  test(`${choice} shows the rewritten mention in an editor open in the side pane, and typing there keeps it`, async () => {
    const ws = await launchWith(MENTIONED_UNDER_NOTES)
    const { page } = ws
    try {
      const linked = `see [[id:${ALPHA}][Alpha]] here`
      const main = page.locator('.app-main:not(.app-main--side)')
      const side = page.locator('.side-pane')

      // Notes, open to the side, with the mention row's caret at its end.
      await gotoSection(page, 'Notebook')
      await main.locator('.block-editor-input', { hasText: /^Notes$/ }).first().click({ button: 'right' })
      await menuItem(page, 'Open to the side').click()
      await expect(side.locator('.hoist-title').last()).toHaveText('Notes')
      const editor = side.locator(`.block-editor-input[data-block-id="${SEEING}"]`)
      await editor.click()
      await page.keyboard.press(lineEndKey)
      await expect(editor).toBeFocused()
      const pills = editor.locator('.inline-link')
      await expect(pills).toHaveCount(1)

      // The main view's Library deletes Alpha.
      await gotoSection(page, 'Library')
      await main
        .locator('.outline-item-row[data-row-key]', {
          has: page.locator('.block-editor-input, .pill-widget', { hasText: /^Alpha\u200b?$/ }),
        })
        .first()
        .click({ button: 'right' })
      await menuItem(page, 'Delete block').click()
      await page.locator('.confirm-dialog').getByRole('button', { name: choice }).click()
      await expect.poll(() => org(ws.dir)).toContain('**** see Alpha here\n')

      // The open editor shows the plain text the delete wrote.
      await expect(pills).toHaveCount(0)
      await expect(editor).toHaveText('see Alpha here')

      // Typing in it writes the plain text on, with no link back.
      await editor.click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.type('!')
      await page.keyboard.press('Escape')
      await expect.poll(() => org(ws.dir)).toContain('**** see Alpha here!\n')
      expect(org(ws.dir)).not.toContain(linked)
    } finally {
      await ws.close()
    }
  })
}
