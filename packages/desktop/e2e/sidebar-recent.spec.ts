// The sidebar's Recent and Settings › Sidebar (TASKS.md, Sidebar, your
// answers of 2026-10-18): the last nodes opened, the page in view
// included, the latest first, sections' anchors and days left out; how
// many it lists, and which list shows; their rows stand as the outline's
// do (the Inbox, 2026-10-28).

import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { colourDistance, elementInk, mainColour, textInk } from './ink.js'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-10-18 Sun 10:00]'
const { drawer } = madeAt(STAMP)
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
${drawer('sr000000-0000-4000-a000-000000000001', ':ICON: 🚀\n')}**** under Alpha
*** Bravo
${drawer('sr000000-0000-4000-a000-000000000002')}**** under Bravo
*** Charlie
${drawer('sr000000-0000-4000-a000-000000000003')}**** under Charlie
*** Delta
${drawer('sr000000-0000-4000-a000-000000000004')}**** under Delta
** Favorites
${drawer('00000000-0000-0000-0000-000000000006')}*** [[id:sr000000-0000-4000-a000-000000000004][Delta]]
`

const section = (page: Page, title: string) => page.locator('.sidebar-section', { has: page.locator('.sidebar-section-title', { hasText: title }) })
const recent = (page: Page) => section(page, 'Recent').locator('.sidebar-row-name').allTextContents()
const titles = (page: Page) => page.locator('.sidebar-section-title').allTextContents()

async function open(page: Page, name: string): Promise<void> {
  await gotoSection(page, 'Notebook')
  // Home opens on the page last walked to in it: up to its root first.
  while (await page.locator('.hoist-title').count() > 0) {
    await page.keyboard.press('ControlOrMeta+Shift+.')
    await page.waitForTimeout(150)
  }
  await page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: new RegExp(`^${name}$`) }) }).first().locator('.outline-item-bullet').first().dblclick()
  await expect(page.locator('.hoist-title')).toHaveText([name])
}

test('Recent lists the nodes opened last, the latest first, and its rows open them', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    for (const name of ['Alpha', 'Bravo', 'Alpha', 'Charlie']) await open(page, name)
    // Charlie's page is in view; Home, an anchor, is left out.
    await expect.poll(() => recent(page)).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await section(page, 'Recent').locator('.sidebar-row-name', { hasText: 'Bravo' }).click()
    // The page before leaves as the new one comes: one title once it has.
    await expect(page.locator('.hoist-title')).toHaveText(['Bravo'])
    await expect.poll(() => recent(page)).toEqual(['Bravo', 'Charlie', 'Alpha'])
  } finally {
    await ws.close()
  }
})

test('Pinned\'s and Recent\'s rows stand as far apart as the outline\'s', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    for (const name of ['Alpha', 'Bravo']) await open(page, name)
    await expect.poll(() => recent(page)).toEqual(['Bravo', 'Alpha'])
    await gotoSection(page, 'Notebook')
    while (await page.locator('.hoist-title').count() > 0) {
      await page.keyboard.press('ControlOrMeta+Shift+.')
      await page.waitForTimeout(150)
    }
    // The distance from one row's top to the next's, for two one-line rows.
    const pitch = (rows: ReturnType<Page['locator']>) => rows.evaluateAll((els) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; return inPage(els[1]).getBoundingClientRect().top - inPage(els[0]).getBoundingClientRect().top })
    const outline = await pitch(page.locator('.app-main .outliner .outline-item-row'))
    expect(outline).toBeGreaterThan(24)
    // Pinned's rows are the same row (`.sidebar-outline .outline-item-row`).
    expect(await pitch(section(page, 'Recent').locator('.sidebar-outline .outline-item-row'))).toBeCloseTo(outline, 0)
  } finally {
    await ws.close()
  }
})

test('Settings › Sidebar sets how many Recent lists and hides a list', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    for (const name of ['Alpha', 'Bravo', 'Charlie']) await open(page, name)
    await expect.poll(() => recent(page)).toEqual(['Charlie', 'Bravo', 'Alpha'])
    await expect.poll(() => titles(page)).toEqual(['Pinned', 'Recent'])

    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Sidebar' }).click()
    // The count sits right under Recent's switch, only while it's on (the word of 2026-11-16).
    const rows = page.locator('.settings-pane .settings-item-label')
    await expect(rows).toHaveText(['Pinned', 'Recent', 'Nodes'])
    await page.getByRole('switch', { name: 'Show Recent' }).click()
    await expect(rows).toHaveText(['Pinned', 'Recent'])
    await page.getByRole('switch', { name: 'Show Recent' }).click()
    await expect(rows).toHaveText(['Pinned', 'Recent', 'Nodes'])
    await page.getByRole('radio', { name: '3' }).click()
    await page.getByRole('switch', { name: 'Show Pinned' }).click()
    await expect.poll(() => titles(page)).toEqual(['Recent'])
    await page.keyboard.press('Escape')

    await open(page, 'Delta')
    await expect.poll(() => recent(page)).toEqual(['Delta', 'Charlie', 'Bravo'])

    // Kept for the workspace, across a relaunch.
    await ws.relaunch()
    await expect.poll(() => titles(ws.page)).toEqual(['Recent'])
  } finally {
    await ws.close()
  }
})

test("the focus ring on a sidebar row goes round the node's icon and its name (#1669)", async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    for (const name of ['Bravo', 'Alpha']) await open(page, name)
    await expect.poll(() => recent(page)).toEqual(['Alpha', 'Bravo'])
    const row = section(page, 'Recent').locator('.outline-item-row', { has: page.locator('.node-icon--row') })
    const plain = section(page, 'Recent').locator('.outline-item-row', { hasText: 'Bravo' })
    const icon = row.locator('.node-icon--row')
    const name = row.locator('.sidebar-row-name')
    await expect(icon).toHaveText('🚀')
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      // The ring shows for the keyboard's focus.
      await page.keyboard.press('Shift')
      await name.focus()
      expect(await name.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).boxShadow !== 'none')).toBe(true)
      const [ring, picture, before] = await Promise.all([name.boundingBox(), icon.boundingBox(), row.locator('.outline-item-bullet').first().boundingBox()])
      if (ring === null || picture === null || before === null) throw new Error('no boxes')
      expect(ring.x, 'the ring starts before the icon').toBeLessThanOrEqual(picture.x + 0.5)
      expect(ring.x + ring.width).toBeGreaterThan(picture.x + picture.width)
      expect(ring.x - 4, "the ring's 4 px stop short of the bullet").toBeGreaterThanOrEqual(before.x + before.width)
      await name.blur()
      // The name's letters stand where the icon's box and its gap put them, clear of the picture.
      const letters = await textInk(page, name, 'A')
      const drawn = await elementInk(page, icon, 0)
      expect(letters.left).toBeGreaterThan(drawn.right)
      // A row with no icon keeps its name where it was, at the icon's own left edge.
      const bare = await plain.locator('.sidebar-row-name').boundingBox()
      expect(Math.abs((bare?.x ?? 0) - picture.x)).toBeLessThanOrEqual(0.5)
    }
    // The icon is part of what is pressed.
    await open(page, 'Bravo')
    const at = await icon.boundingBox()
    if (at === null) throw new Error('no icon')
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await expect(page.locator('.hoist-title')).toHaveText(['Alpha'])
  } finally {
    await ws.close()
  }
})

test("a list's first and last rows show their whole focus ring, and stand where they did (#1883)", async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    for (const name of ['Bravo', 'Alpha']) await open(page, name)
    await expect.poll(() => recent(page)).toEqual(['Alpha', 'Bravo'])
    const list = section(page, 'Recent')
    const names = list.locator('.sidebar-row-name')
    // The first row still starts at the head's foot.
    const head = await list.locator('.sidebar-section-stick').boundingBox()
    const row = await list.locator('.outline-item-row').first().boundingBox()
    if (head === null || row === null) throw new Error('no boxes')
    expect(Math.abs(row.y - (head.y + head.height))).toBeLessThanOrEqual(1)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      for (const name of [names.first(), names.last()]) {
        await page.keyboard.press('Shift')
        await name.focus()
        const b = await name.boundingBox()
        if (b === null) throw new Error('no name')
        const mid = b.x + b.width / 2
        // The ring's coloured band is 2 to 4 px outside the box, on every side alike.
        const band = async (x: number, y: number, width: number, height: number) => mainColour(page, { x, y, width, height })
        const side = await band(b.x + b.width + 2.5, b.y + b.height / 2 - 4, 1, 8)
        const above = await band(mid - 4, b.y - 3.5, 8, 1)
        const below = await band(mid - 4, b.y + b.height + 2.5, 8, 1)
        expect(colourDistance(above, side), `${theme}: the top edge, ${String(above)} against ${String(side)}`).toBeLessThan(0.03)
        expect(colourDistance(below, side), `${theme}: the bottom edge, ${String(below)} against ${String(side)}`).toBeLessThan(0.03)
      }
    }
  } finally {
    await ws.close()
  }
})
