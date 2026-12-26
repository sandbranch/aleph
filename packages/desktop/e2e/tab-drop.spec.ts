// Rows dragged onto a tab (backlog #140, docs/plans/drag-to-a-tab.md): let go
// on a tab behind, they go to the end of its page, and you stay where you
// are. Option places them there and leaves the originals. One undo step, from
// whichever tab is in front. A tab whose page takes no rows doesn't light.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { rowWithText } from './rows.js'
import { withoutPropertyDrawers } from '../test-support/org-text.js'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `ad140000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const ANCHOR = (n: number) => `00000000-0000-0000-0000-00000000000${n}`

const SOURCE = `* Root
${drawer(ANCHOR(1))}** Home
${drawer(ANCHOR(8))}*** Ferry times
${drawer(id(1))}*** Tide tables
${drawer(id(2))}*** Rain jacket
${drawer(id(3))}*** Trip plans
${drawer(id(4))}**** Book the cabin
${drawer(id(5))}`

const org = (dir: string) => withoutPropertyDrawers(workspaceText(dir))
const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const bar = (page: Page) => page.locator('.main-titlebar .titlebar-tab')
const tab = (page: Page, title: string) => bar(page).filter({ has: page.locator('.titlebar-tab-title', { hasText: new RegExp(`^${title}$`) }) })
const front = (page: Page) => page.locator('.main-titlebar .titlebar-tab.is-active .titlebar-tab-title')
const lit = (page: Page) => page.locator('[data-drop-over]')
const toast = (page: Page) => page.locator('.toast')

const centre = async (el: Locator) => {
  const box = present(await el.boundingBox())
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Presses the row's bullet and carries it over `onto`, the button still down. */
async function carry(page: Page, title: string, onto: Locator): Promise<void> {
  const bullet = rowWithText(page, title).locator('.outline-item-bullet').first()
  // A page fading in after a tab switch takes the press itself: wait for the bullet to take it.
  await expect
    .poll(async () => {
      const at = await centre(bullet)
      return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.outline-item-bullet') != null, at)
    })
    .toBe(true)
  const from = await centre(bullet)
  const to = await centre(onto)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
}

/** A tab behind, on the page of the row `title`, with the Notebook in front again. */
async function tabBehind(page: Page, title: string): Promise<void> {
  await rowWithText(page, title).click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
  await expect(front(page)).toHaveText(title)
  await tab(page, 'Notebook').locator('.titlebar-tab-title').click()
  await expect(front(page)).toHaveText('Notebook')
  await expect(rowWithText(page, title)).toBeVisible()
}

test('a row let go on a tab lands last in its page; Show goes to it; undo from there puts it back', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await tabBehind(page, 'Trip plans')

    await carry(page, 'Tide tables', tab(page, 'Trip plans'))
    await expect(tab(page, 'Trip plans')).toHaveAttribute('data-drop-over', '')
    // No drop line while a tab is the target; the ghost stays.
    await expect(page.locator('.outliner-dnd-indicator')).toHaveCount(0)
    await expect(page.locator('.outliner-dnd-ghost')).toBeVisible()
    await page.mouse.up()

    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Trip plans\n\*\*\*\* Book the cabin\n\*\*\*\* Tide tables\n/)
    await expect(lit(page)).toHaveCount(0)
    // You stay where you are.
    await expect(front(page)).toHaveText('Notebook')
    await expect(rowWithText(page, 'Tide tables')).toHaveCount(0)
    await expect(toast(page)).toContainText('Moved to Trip plans')

    await toast(page).getByRole('button', { name: 'Show' }).click()
    await expect(front(page)).toHaveText('Trip plans')
    await expect(rowWithText(page, 'Tide tables')).toBeInViewport()

    // One undo step, from the other tab.
    await page.mouse.click(700, 600)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Ferry times\n\*\*\* Tide tables\n\*\*\* Rain jacket\n/)
    await expect(rowWithText(page, 'Tide tables')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('several rows land in order; Option places them there and leaves the rows', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await tabBehind(page, 'Trip plans')

    await rowWithText(page, 'Ferry times').locator('.block-editor-input').click()
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Shift+ArrowDown')
    await expect(page.locator('.outline-item-row.is-selected')).toHaveCount(2)
    await carry(page, 'Tide tables', tab(page, 'Trip plans'))
    await page.mouse.up()
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\*\* Book the cabin\n\*\*\*\* Ferry times\n\*\*\*\* Tide tables\n/)
    await expect(toast(page)).toContainText('Moved 2 nodes to Trip plans')

    await carry(page, 'Rain jacket', tab(page, 'Trip plans'))
    await page.keyboard.down('Alt')
    await page.mouse.move(1, 1, { steps: 1 })
    const to = await centre(tab(page, 'Trip plans'))
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Alt')
    await expect.poll(() => org(ws.dir)).toMatch(new RegExp(`\\*\\*\\*\\* Tide tables\\n\\*\\*\\*\\* \\[\\[id:${id(3)}\\]`))
    await expect(toast(page)).toContainText('Placed in Trip plans')
    // The row stays.
    await expect(rowWithText(page, 'Rain jacket')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('a tab that takes no drop doesn’t light; Escape and leaving the tab take the light away', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await tabBehind(page, 'Trip plans')
    const before = org(ws.dir)

    // The page inside what is dragged, and the tab in front.
    await carry(page, 'Trip plans', tab(page, 'Trip plans'))
    await expect(page.locator('.outliner-dnd-ghost')).toBeVisible()
    await expect(lit(page)).toHaveCount(0)
    const own = await centre(tab(page, 'Notebook'))
    await page.mouse.move(own.x, own.y, { steps: 4 })
    await expect(lit(page)).toHaveCount(0)
    await page.mouse.up()

    await carry(page, 'Tide tables', tab(page, 'Trip plans'))
    await expect(lit(page)).toHaveCount(1)
    await page.mouse.move(600, 500, { steps: 4 })
    await expect(lit(page)).toHaveCount(0)
    const onto = await centre(tab(page, 'Trip plans'))
    await page.mouse.move(onto.x, onto.y, { steps: 4 })
    await expect(lit(page)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(lit(page)).toHaveCount(0)
    await expect(page.locator('.outliner-dnd-ghost')).toHaveCount(0)
    await page.mouse.up()

    // The Library files itself: its tab takes none.
    await tab(page, 'Trip plans').locator('.titlebar-tab-title').click()
    await gotoSection(page, 'Library')
    await tab(page, 'Notebook').locator('.titlebar-tab-title').click()
    await expect(rowWithText(page, 'Tide tables')).toBeVisible()
    await carry(page, 'Tide tables', tab(page, 'Library'))
    await expect(lit(page)).toHaveCount(0)
    await page.mouse.up()
    expect(org(ws.dir)).toBe(before)
  } finally {
    await ws.close()
  }
})

test('a Today tab takes the rows into today’s page', async () => {
  const ws = await launchWith(SOURCE, { now: '2026-03-18T10:00:00' })
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await tabBehind(page, 'Trip plans')
    await tab(page, 'Trip plans').locator('.titlebar-tab-title').click()
    await page
      .locator('.sidebar-item-label', { hasText: /^(Today|Calendar)$/ })
      .first()
      .click()
    await expect(front(page)).toHaveText('Today')
    await tab(page, 'Notebook').locator('.titlebar-tab-title').click()
    await expect(rowWithText(page, 'Tide tables')).toBeVisible()

    await carry(page, 'Tide tables', tab(page, 'Today'))
    await expect(lit(page)).toHaveCount(1)
    await page.mouse.up()
    await expect.poll(() => org(ws.dir)).toMatch(/\*+ 2026-03-18 Wednesday\n(\*+ .*\n)*?\*+ Tide tables\n/)
    await expect(toast(page)).toContainText('Moved to Today')
  } finally {
    await ws.close()
  }
})

test('the side pane’s Page tab takes a drop while Connect is in front of it', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Trip plans').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await rowWithText(page, 'Ferry times').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Connect…' }).click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await page.keyboard.press('Escape')
    const side = page.locator('.side-pane .titlebar-tab')
    await expect(side.filter({ hasText: 'Connect' })).toHaveAttribute('aria-selected', 'true')

    await carry(page, 'Tide tables', side.filter({ hasText: 'Connect' }))
    await expect(lit(page)).toHaveCount(0)
    const onto = await centre(side.filter({ hasText: 'Trip plans' }))
    await page.mouse.move(onto.x, onto.y, { steps: 6 })
    await expect(side.filter({ hasText: 'Trip plans' })).toHaveAttribute('data-drop-over', '')
    await page.mouse.up()
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\*\* Book the cabin\n\*\*\*\* Tide tables\n/)
  } finally {
    await ws.close()
  }
})

const SHELF = id(20)
const TABS = `* Root
${drawer(ANCHOR(1))}** Home
${drawer(ANCHOR(8))}*** Shelf
${drawer(SHELF, ':LAYOUT: tabs\n')}**** Seeds
${drawer(id(21))}***** Tomatoes
${drawer(id(22))}***** Basil
${drawer(id(23))}**** Reading
${drawer(id(24))}***** A long book
${drawer(id(25))}`

test('a node’s own tabs take a drop into that child', async () => {
  const ws = await launchWith(TABS)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Shelf').locator('.outline-item-bullet').first().dblclick()
    const child = (title: string) => main(page).locator('.node-tabs-strip .titlebar-tab', { hasText: title })
    await expect(rowWithText(page, 'Tomatoes')).toBeVisible()

    await carry(page, 'Tomatoes', child('Reading'))
    await expect(child('Reading')).toHaveAttribute('data-drop-over', '')
    await page.mouse.up()
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\*\* Reading\n\*\*\*\*\* A long book\n\*\*\*\*\* Tomatoes\n/)
    await expect(rowWithText(page, 'Basil')).toBeVisible()
  } finally {
    await ws.close()
  }
})

const LONG = `* Root
${drawer(ANCHOR(1))}** Home
${drawer(ANCHOR(8))}*** Loose end
${drawer(id(30))}*** Long list
${drawer(id(31))}${Array.from({ length: 300 }, (_, i) => `**** Line ${i + 1}\n${drawer(`ad140001-0000-4000-a000-000000000${String(i).padStart(3, '0')}`)}`).join('')}`

test('Show brings the row into view at the end of a long page', async () => {
  const ws = await launchWith(LONG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await tabBehind(page, 'Long list')
    await carry(page, 'Loose end', tab(page, 'Long list'))
    await page.mouse.up()
    await toast(page).getByRole('button', { name: 'Show' }).click()
    await expect(front(page)).toHaveText('Long list')
    await expect(rowWithText(page, 'Loose end')).toBeInViewport()
  } finally {
    await ws.close()
  }
})
