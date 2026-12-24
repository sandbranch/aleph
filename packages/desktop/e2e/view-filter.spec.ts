// A list's filter (docs/plans/view-filter.md): View…'s Filter row keeps the
// rows a search node's criteria match, each under its parents, with the
// search node's own editor. Kept in the file as `:FILTER_QUERY:` and after a
// relaunch; its line says how many rows match; a row typed out of the
// filter stays until it's left; Clear brings every row back. The panel
// opens wide with the filter's editor, Sort and Group on one line, inside
// the outline area, and fits a narrow window. The Library's filter
// (docs/plans/library-filter.md) keeps its own nodes the criteria match,
// with its Orphans too, in the folder's settings and after a relaunch.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { centreBelow, textInk } from './ink.js'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'
import { editorWithText } from './rows.js'

const LIST = 'vf000000-0000-4000-a000-000000000001'
const id = (n: number) => `vf000000-0000-4000-a000-0000000001${String(n).padStart(2, '0')}`

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Week
${drawer(LIST)}**** Meeting with Ana
${drawer(id(1))}***** Talk about the budget
${drawer(id(2))}***** Book the room
${drawer(id(3))}**** Buy milk
${drawer(id(4))}**** Project
${drawer(id(5))}***** A step
${drawer(id(6))}****** The budget's detail
${drawer(id(7))}`

const drawerOf = (ws: Workspace, blockId: string) => {
  const text = workspaceText(ws.dir)
  const at = text.indexOf(`:ID: ${blockId}`)
  return at === -1 ? '' : text.slice(at, text.indexOf(':END:', at))
}
/** Every row's text under the list, in the order shown, depth first. */
const shownUnder = (page: Page) =>
  page.evaluate((list) => {
    const item = document.querySelector(`.outline-item-row[data-row-block-id="${list}"]`)?.parentElement
    return [...(item?.querySelectorAll(':scope > .outline-item-children .outline-item-row .block-editor-input') ?? [])].map((el) => el.textContent)
  }, LIST)

/** Opens a row's list, by its bullet. */
const open = (page: Page, blockId: string) => page.locator(`.outline-item-row[data-row-block-id="${blockId}"]`).first().locator('.outline-item-bullet').first().click()

async function openView(page: Page): Promise<void> {
  await editorWithText(page, 'Week').click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
  await expect(page.locator('.view-panel')).toBeVisible()
}

test('a filter keeps the matching rows under their parents, in the file and after a relaunch, until Clear', async () => {
  const ws = await launchWith(SOURCE)
  let { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    for (const row of [LIST, id(1), id(5), id(6)]) await open(page, row)
    await expect.poll(() => shownUnder(page)).toEqual(['Meeting with Ana', 'Talk about the budget', 'Book the room', 'Buy milk', 'Project', 'A step', "The budget's detail"])
    await openView(page)
    const panel = page.locator('.view-panel')
    await panel.locator('.search-setup-actions button', { hasText: '+ Text' }).click()
    await panel.locator('.search-clause-row').last().locator('input').fill('budget')
    // Each match under its parents; the rest left out.
    await expect.poll(() => shownUnder(page)).toEqual(['Meeting with Ana', 'Talk about the budget', 'Project', 'A step', "The budget's detail"])
    await expect.poll(() => drawerOf(ws, LIST)).toContain(':FILTER_QUERY: {"filter":{"kind":"all","children":[{"kind":"text","text":"budget"}]}}')
    await page.keyboard.press('Escape')
    await expect(page.locator('.view-panel')).toHaveCount(0)
    // Its line says so, with the count.
    const chip = page.locator('.view-chip').first()
    await expect(chip).toContainText('Filtered: 2 of 7')
    await expect(chip).toHaveAttribute('title', '2 of the 7 nodes under it match the filter, each shown under its parents.')

    // A row typed out of the filter stays until it's left.
    await editorWithText(page, 'Talk about the budget').click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Talk about the room')
    await page.waitForTimeout(600)
    await expect(editorWithText(page, 'Talk about the room')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.poll(() => shownUnder(page)).toEqual(['Project', 'A step', "The budget's detail"])
    await expect(chip).toContainText('Filtered: 1 of 7')
    await expect(chip).toHaveAttribute('title', '1 of the 7 nodes under it matches the filter, shown under its parents.')

    // After a relaunch, as it was.
    page = await ws.relaunch()
    await gotoSection(page, 'Notebook')
    await expect.poll(() => shownUnder(page)).toEqual(['Project', 'A step', "The budget's detail"])

    // Clear: every row back, and the drawer as it was.
    await page.locator('.view-chip-clear').first().click()
    await expect.poll(() => shownUnder(page)).toEqual(['Meeting with Ana', 'Talk about the room', 'Book the room', 'Buy milk', 'Project', 'A step', "The budget's detail"])
    await expect.poll(() => drawerOf(ws, LIST)).not.toContain(':FILTER_QUERY:')
  } finally {
    await ws.close()
  }
})

/** Each part's box in the window, by selector inside the panel; null where none. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const box = (el: Element | null) => {
      if (el === null) return null
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 }
    }
    const panel = document.querySelector('.view-panel')
    const main = inPage(box(document.querySelector('.app-main')))
    const side = box(document.querySelector('aside.sidebar'))
    return {
      panel: box(panel),
      // The outline area: the main area less the sidebar over its left edge.
      area: { left: side !== null && side.right > main.left ? side.right : main.left, right: main.right },
      sort: box(panel?.querySelector('[aria-label="Sort by"]') ?? null),
      group: box(panel?.querySelector('[aria-label="Group by"]') ?? null),
      completed: box(panel?.querySelector('[aria-label="Completed tasks"]') ?? null),
      filter: box(panel?.querySelector('.search-setup-actions') ?? null),
      scrolls: (panel?.scrollWidth ?? 0) > (panel?.clientWidth ?? 0) + 1,
    }
  })

test('the panel opens wide with its filter, Sort and Group on one line, Completed after them, inside the outline area', async () => {
  const ws = await launchWith(SOURCE.replace(`:ID: ${LIST}\n`, `:ID: ${LIST}\n:SORT: created desc\n`))
  const { page } = ws
  try {
    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(1280, 820) })
    await page.waitForTimeout(400)
    await gotoSection(page, 'Notebook')
    await openView(page)
    let b = await boxes(page)
    expect(b.filter).not.toBeNull()
    expect(present(b.panel).right - present(b.panel).left).toBeGreaterThanOrEqual(600)
    // One line, the sort's direction shown too.
    await expect(page.locator('.view-panel').getByRole('radiogroup', { name: 'Sort direction' })).toBeVisible()
    expect(Math.abs(present(b.sort).mid - present(b.group).mid)).toBeLessThanOrEqual(1)
    // Completed follows on the line, wrapping to the next where this one is full.
    expect(present(b.completed).right).toBeLessThanOrEqual(present(b.panel).right)
    expect(present(b.panel).left).toBeGreaterThanOrEqual(b.area.left)
    expect(present(b.panel).right).toBeLessThanOrEqual(b.area.right)
    expect(b.scrolls).toBe(false)
    // Filter's label above its editor, which view-panel-layout.spec.ts measures.
    await expect(page.locator('.view-panel .view-panel-row--filter > .view-panel-label')).toHaveText('Filter')
    await page.keyboard.press('Escape')

    // A narrow window, the sidebar showing: the panel keeps clear of it, inside
    // the outline area and no wider than its room, its line wrapping.
    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(700, 820) })
    await page.waitForTimeout(400)
    await openView(page)
    b = await boxes(page)
    expect(b.area.left).toBeGreaterThan(0)
    expect(present(b.panel).left).toBeGreaterThanOrEqual(b.area.left)
    expect(present(b.panel).right).toBeLessThanOrEqual(b.area.right)
    expect(b.scrolls).toBe(false)
    expect(b.filter).not.toBeNull()
  } finally {
    await ws.close()
  }
})

// --- the Library's filter (docs/plans/library-filter.md) ---------------------------

const lf = (n: number) => `lf000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const lfDrawer = (id: string, day: number) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-11-${day} Mon 09:00]\n:END:\n`
// Five nodes in the Library, newest first: two sagas, the first with two
// chapters under it and placed on Home too, the second an orphan; Garden
// notes an orphan; Kitchen list and Old letters placed twice on Home, which
// keeps an untagged node filed.
const LIBRARY_SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Shelf
${drawer(lf(10))}**** [[id:${lf(1)}][Saga of the long voyage]]
**** [[id:${lf(4)}][Kitchen list]]
**** [[id:${lf(5)}][Old letters]]
*** Desk
${drawer(lf(13))}**** [[id:${lf(4)}][Kitchen list]]
**** [[id:${lf(5)}][Old letters]]
** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Saga of the long voyage  :saga:
${lfDrawer(lf(1), 20)}**** Chapter one
${lfDrawer(lf(11), 20)}**** Chapter two
${lfDrawer(lf(12), 20)}*** Saga of the quiet harbour  :saga:
${lfDrawer(lf(2), 19)}*** Garden notes
${lfDrawer(lf(3), 18)}*** Kitchen list
${lfDrawer(lf(4), 17)}*** Old letters
${lfDrawer(lf(5), 16)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** saga
${drawer(lf(20))}`

/** The texts of the Library's own rows, in order. */
const libraryRows = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.outline-item-row[data-parent-block-id="00000000-0000-0000-0000-000000000002"]')].map((row) =>
      (row.querySelector('.block-editor-input, .pill-widget')?.textContent ?? '').replace(/\u200B/g, '').trim(),
    ),
  )
/** The texts of the rows shown under a Library node opened in place. */
const rowsUnder = (page: Page, blockId: string): Promise<string[]> =>
  page.evaluate((id) => {
    const item = document.querySelector(`.outline-item-row[data-row-block-id="${id}"]`)?.parentElement
    return [...(item?.querySelectorAll(':scope > .outline-item-children .outline-item-row .block-editor-input') ?? [])].map((el) => el.textContent)
  }, blockId)
const libraryWhere = (ws: Workspace): string | null => {
  try {
    return (JSON.parse(readFileSync(join(ws.dir, '.aleph', 'settings.json'), 'utf8')) as { library?: { view?: { where?: string } } }).library?.view?.where ?? null
  } catch {
    return null
  }
}

test("the Library's filter keeps its matching nodes, with Orphans, in the settings and after a relaunch", async () => {
  const ws = await launchWith(LIBRARY_SOURCE)
  let { page } = ws
  try {
    await gotoSection(page, 'Library')
    await expect.poll(() => libraryRows(page)).toEqual(['Saga of the long voyage', 'Saga of the quiet harbour', 'Garden notes', 'Kitchen list', 'Old letters'])
    const button = page.locator('.section-title-wrapper .page-view-button')
    await expect(button.locator('.page-view-button-dot')).toHaveCount(0)
    await button.click()
    const panel = page.locator('.view-panel')
    await expect(panel.locator('.view-panel-row--filter > .view-panel-label')).toHaveText('Filter')
    await panel.locator('.search-setup-actions button', { hasText: '+ Text' }).click()
    await panel.locator('.search-clause-row').last().locator('input').fill('saga')
    // The matching nodes alone, in the Library's order.
    await expect.poll(() => libraryRows(page)).toEqual(['Saga of the long voyage', 'Saga of the quiet harbour'])
    await expect.poll(() => libraryWhere(ws)).toBe('{"filter":{"kind":"all","children":[{"kind":"text","text":"saga"}]}}')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    const chip = page.locator('.hoist-title-view .view-chip')
    await expect(chip).toHaveText('Filtered: 2 of 5')
    await expect(chip).toHaveAttribute('title', '2 of the Library’s 5 nodes match the filter.')
    await expect(button.locator('.page-view-button-dot')).toHaveCount(1)

    // The chip's words and Clear beside it stand on one centre, both themes.
    const clear = page.locator('.hoist-title-view .view-chip-clear')
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await page.waitForTimeout(200)
      const dy = centreBelow(await textInk(page, chip, '2'), await textInk(page, clear, 'C'))
      console.log(`the chip's count against Clear's capital, ${theme}: ${dy.toFixed(2)}px`)
      expect(Math.abs(dy), `the chip's count against Clear's capital, ${theme}`).toBeLessThanOrEqual(0.75)
    }
    await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })

    // A node opened in place shows all its rows, which the filter never tests.
    await page.locator(`.outline-item-row[data-row-block-id="${lf(1)}"]`).first().locator('.outline-item-bullet').first().click()
    await expect.poll(() => rowsUnder(page, lf(1))).toEqual(['Chapter one', 'Chapter two'])

    // Orphans: the orphans the filter matches.
    await button.click()
    await panel.locator('.segmented-option', { hasText: 'Orphans (2)' }).click()
    await expect.poll(() => libraryRows(page)).toEqual(['Saga of the quiet harbour'])
    await page.keyboard.press('Escape')
    await expect(chip).toHaveText('Orphans · Filtered: 1 of 2')
    await expect(chip).toHaveAttribute(
      'title',
      'Only the nodes that nothing links to and that appear nowhere outside the Library. 1 of the 2 orphans matches the filter.',
    )

    // A node typed out of the filter stays until it's left; then none match.
    const harbour = page.locator('.block-editor-input', { hasText: /^Saga of the quiet harbour$/ }).first()
    await harbour.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('The quiet harbour')
    await page.waitForTimeout(600)
    await expect(page.locator('.block-editor-input', { hasText: /^The quiet harbour$/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.poll(() => libraryRows(page)).toEqual([])
    await expect(page.locator('.outliner-empty')).toHaveText('No orphans match the filter. Clear it to see them all.')
    await expect(chip).toHaveText('Orphans · Filtered: 0 of 2')

    // After a relaunch: the filter kept, Orphans back on All.
    page = await ws.relaunch()
    await gotoSection(page, 'Library')
    await expect.poll(() => libraryRows(page)).toEqual(['Saga of the long voyage'])
    await expect(page.locator('.hoist-title-view .view-chip')).toHaveText('Filtered: 1 of 5')

    // Clear: all five back, and the dot gone.
    await page.locator('.hoist-title-view .view-chip-clear').click()
    await expect.poll(() => libraryRows(page)).toEqual(['Saga of the long voyage', 'The quiet harbour', 'Garden notes', 'Kitchen list', 'Old letters'])
    await expect(page.locator('.section-title-wrapper .page-view-button .page-view-button-dot')).toHaveCount(0)
    await expect.poll(() => libraryWhere(ws)).toBeNull()
  } finally {
    await ws.close()
  }
})

// U4, drift 5: a page names itself in its read, and so does the read made
// ahead of it (`usePrefetchPage`), so it opens on the rows its filter keeps.
test('a page whose view filters, opened from its row, shows the rows its filter keeps', async () => {
  const filter = ':FILTER_QUERY: {"filter":{"kind":"all","children":[{"kind":"text","text":"budget"}]}}\n'
  const ws = await launchWith(SOURCE.replace(drawer(LIST), drawer(LIST, filter)))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${LIST}"]`).first().locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.app-main:not(.app-main--side) .hoist-title')).toHaveText(['Week'])
    const rows = () =>
      page.evaluate(
        (list) =>
          [...document.querySelectorAll(`.app-main .outline-item-row[data-parent-block-id="${list}"]`)].map((row) =>
            (row.querySelector('.block-editor-input')?.textContent ?? '').replace(/\u200B/g, '').trim(),
          ),
        LIST,
      )
    // The two rows the matches sit under. "Buy milk" holds no match.
    await expect.poll(rows).toEqual(['Meeting with Ana', 'Project'])
    // No later read brings the rest.
    await page.waitForTimeout(600)
    expect(await rows()).toEqual(['Meeting with Ana', 'Project'])
  } finally {
    await ws.close()
  }
})
