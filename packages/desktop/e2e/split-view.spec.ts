// Split view (W3, docs/plans/tabs-and-windows.md): "Open to the side" and a
// Shift+click on a pill open a side pane on the right, a view of its own
// with Back and Forward; inside it, a bullet walks the pane and Cmd+[ steps
// back there; the page on the left stays where it was; × closes the pane. A
// row dragged from the page into the pane lands there, and only the pane
// under the pointer draws the drop line.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { dayHeading, monthHeading, present } from '@aleph/shared'
import { gotoSection, launchOn, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const PROJECT = 'w3000000-0000-4000-a000-000000000001'
const STEP = 'w3000000-0000-4000-a000-000000000002'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer(PROJECT)}**** A step
${drawer(STEP)}***** A detail
${drawer('w3000000-0000-4000-a000-000000000003')}*** Notes on [[id:${PROJECT}][Project]]
${drawer('w3000000-0000-4000-a000-000000000004')}`

const side = (page: Page) => page.locator('.side-pane')
const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const text = (scope: ReturnType<Page['locator']>, s: string) =>
  scope.locator('.block-editor-input', { hasText: new RegExp(`^${s}$`) }).first()

test('a row opens to the side; the pane walks on its own; × closes it', async () => {
  const ws = await launch(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await expect(side(page)).toHaveCount(0)

    await text(main(page), 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side(page)).toBeVisible()
    await expect(side(page).locator('.hoist-title').last()).toHaveText('Project')
    // The bar names no page: its title under the bar does (the answer of 2026-11-17).
    await expect(side(page).locator('.side-pane-title')).toHaveText('')
    await expect(text(side(page), 'A step')).toBeVisible()
    // The page stays where it was, beside it.
    await expect(text(main(page), 'Project')).toBeVisible()
    await expect(page.locator('.sidebar-item--active')).toContainText('Notebook')

    // A bullet in the pane walks the pane.
    await side(page)
      .locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: /^A step$/ }) })
      .locator('.outline-item-bullet')
      .first()
      .dblclick()
    await expect(side(page).locator('.hoist-title').last()).toHaveText('A step')
    await expect(text(side(page), 'A detail')).toBeVisible()
    await expect(main(page).locator('.hoist-title')).toHaveCount(0)

    // Cmd+[ with the caret in the pane steps back there.
    await text(side(page), 'A detail').click()
    await page.keyboard.press('ControlOrMeta+[')
    await expect(side(page).locator('.hoist-title').last()).toHaveText('Project')
    await expect(page.locator('.sidebar-item--active')).toContainText('Notebook')
    await side(page).getByLabel('Forward in the side pane').click()
    await expect(side(page).locator('.hoist-title').last()).toHaveText('A step')

    await side(page).getByLabel('Close the side pane').click()
    await expect(side(page)).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('a Shift+click on a pill opens it to the side, and an edit there shows on the left', async () => {
  const ws = await launch(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await main(page).locator(`.inline-link[data-link-id="${PROJECT}"]`).first().click({ modifiers: ['Shift'] })
    await expect(side(page).locator('.hoist-title').last()).toHaveText('Project')

    await text(side(page), 'A step').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' today')
    await page.waitForTimeout(500)
    // Opened in the page, the row has the pane's edit.
    await main(page).locator(`.inline-link[data-link-id="${PROJECT}"]`).first().click()
    await expect(text(main(page), 'A step today')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('a row dragged from the page into the pane lands there, and only the pane under the pointer takes part', async () => {
  const ws = await launch(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await text(main(page), 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(text(side(page), 'A step')).toBeVisible()

    const notes = main(page).locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: /^Notes on/ }) }).first()
    const bullet = present(await notes.locator('.outline-item-bullet').first().boundingBox())
    const projectRow = present(await main(page).locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: /^Project$/ }) }).first().boundingBox())
    const stepRow = side(page).locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: /^A step$/ }) }).first()
    const stepBullet = present(await stepRow.locator('.outline-item-bullet').first().boundingBox())

    // The overlays draw on the body, so the panes are told apart by where
    // the line is; one line in the window is the point.
    const sideLeft = present(await side(page).boundingBox()).x
    const line = page.locator('.outliner-dnd-indicator')
    await page.mouse.move(bullet.x + bullet.width / 2, bullet.y + bullet.height / 2)
    await page.mouse.down()
    // Over the page: its line alone.
    await page.mouse.move(bullet.x + bullet.width / 2, projectRow.y + 3, { steps: 8 })
    await expect(line).toHaveCount(1)
    await expect.poll(async () => present(await line.boundingBox()).x).toBeLessThan(sideLeft)
    // Over the pane, at A step's depth: the pane's line alone, one ghost.
    await page.mouse.move(stepBullet.x + bullet.width / 2, stepBullet.y + 3, { steps: 12 })
    await expect(line).toHaveCount(1)
    await expect.poll(async () => present(await line.boundingBox()).x).toBeGreaterThanOrEqual(sideLeft)
    await expect(page.locator('.outliner-dnd-ghost')).toHaveCount(1)
    await page.mouse.up()

    // The row is Project's first child now, in the file and in the pane; once.
    await expect.poll(() => workspaceText(ws.dir)).toMatch(
      /\*\*\* Project\n(?:.*\n)*?\*\*\*\* Notes on \[\[id:[^\]]+\]\[Project\]\]\n(?:.*\n)*?\*\*\*\* A step\n/,
    )
    expect(workspaceText(ws.dir).match(/Notes on \[\[id:/g)).toHaveLength(1)
    await expect(side(page).locator('.block-editor-input', { hasText: /^Notes on/ }).first()).toBeVisible()
  } finally {
    await ws.close()
  }
})

// Drops from the pane into the page (2026-10-14, the report): an empty day
// took the line in its References and the row landed in the referencing
// row's page; an empty page drew the line over its breadcrumbs; the dropped
// row morphed in from the pane, and the caret, landing in it out there,
// scrolled the page sideways, title and breadcrumbs with it; and Cmd+Z took
// back the typing before the drop first.
const H = (lvl: number, title: string, id: string) => `${'*'.repeat(lvl)} ${title}\n${drawer(id)}`
const DAY = 'w3d00000-0000-4000-a000-0000000000d1'
const today = new Date(NOW)
const DROPS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}${H(3, 'Source', 'w3d00000-0000-4000-a000-000000000001')}${H(4, 'Item A', 'w3d00000-0000-4000-a000-000000000002')}${H(4, 'Item B', 'w3d00000-0000-4000-a000-000000000003')}${H(3, 'Target', 'w3d00000-0000-4000-a000-000000000004')}${H(4, 'Existing', 'w3d00000-0000-4000-a000-000000000005')}${H(3, 'Empty', 'w3d00000-0000-4000-a000-000000000006')}${H(3, `Mentions [[id:${DAY}][${today.getDate()}]] here`, 'w3d00000-0000-4000-a000-000000000007')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${H(3, String(today.getFullYear()), 'w3d00000-0000-4000-a000-0000000000a1')}${H(4, monthHeading(today.getFullYear(), today.getMonth() + 1), 'w3d00000-0000-4000-a000-0000000000a2')}${H(5, dayHeading(today.getFullYear(), today.getMonth() + 1, today.getDate()), DAY)}`

const headings = (dir: string) =>
  workspaceText(dir).split('\n').filter((l) => /^\*+ (Source|Target|Existing|Empty|Item|\d{4}$|\d{4}-\d{2}-\d{2} \w+$)/.test(l)).join(' | ')

async function sourceToTheSide(page: Page) {
  await gotoSection(page, 'Notebook')
  await text(main(page), 'Source').click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
  await expect(text(side(page), 'Item A')).toBeVisible()
}

/** Presses an item's bullet in the pane and moves to (x, y), the button held. */
async function pickUpInPane(page: Page, item: string, x: number, y: number) {
  const row = side(page).locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: new RegExp(`^${item}$`) }) }).first()
  const b = present(await row.locator('.outline-item-bullet').first().boundingBox())
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 15 })
}

test('a row dropped from the pane on an empty day lands in the day, its line on the add row', async () => {
  const ws = await launch(DROPS)
  try {
    const { page } = ws
    await sourceToTheSide(page)
    await gotoSection(page, 'Calendar')
    await expect(main(page).locator('.references-section')).toBeVisible()
    const add = present(await main(page).locator('.outline-item-add-row').first().boundingBox())
    const refs = present(await main(page).locator('.references-section').boundingBox())
    await pickUpInPane(page, 'Item A', add.x + 40, add.y + add.height / 2)
    const line = present(await page.locator('.outliner-dnd-indicator').boundingBox())
    expect(Math.abs(line.y - add.y)).toBeLessThan(6)
    expect(line.y).toBeLessThan(refs.y)
    await page.mouse.up()
    await expect(text(main(page), 'Item A')).toBeVisible()
    await expect.poll(() => headings(ws.dir)).toContain(`***** ${dayHeading(today.getFullYear(), today.getMonth() + 1, today.getDate())} | ****** Item A`)
  } finally {
    await ws.close()
  }
})

test('a row dropped from the pane on an empty page: the line under the title, the page stays put', async () => {
  const ws = await launch(DROPS)
  try {
    const { page } = ws
    await sourceToTheSide(page)
    await main(page).locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: /^Empty$/ }) }).first().locator('.outline-item-bullet').first().dblclick()
    const title = main(page).locator('.hoist-title')
    await expect(title).toHaveText('Empty')
    // The title flies in from the row (the hoist's morph): measured once it lands.
    await page.waitForTimeout(700)
    const t = present(await title.boundingBox())
    await pickUpInPane(page, 'Item B', t.x + 40, t.y + t.height + 30)
    const line = present(await page.locator('.outliner-dnd-indicator').boundingBox())
    expect(line.y).toBeGreaterThan(t.y + t.height)
    // The title and the scroller, frame by frame, from the release.
    const frames = page.evaluate(() => new Promise<Array<{ x: number; scroll: number }>>((resolve) => {
      const out: Array<{ x: number; scroll: number }> = []
      const start = performance.now()
      const tick = () => {
        const el = document.querySelector('.app-main:not(.app-main--side) .hoist-title')
        const scroller = document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
        out.push({ x: Math.round(el?.getBoundingClientRect().x ?? -1), scroll: scroller?.scrollLeft ?? -1 })
        if (performance.now() - start < 600) requestAnimationFrame(tick)
        else resolve(out)
      }
      requestAnimationFrame(tick)
    }))
    await page.mouse.up()
    expect(new Set((await frames).map((f) => `${f.x},${f.scroll}`))).toEqual(new Set([`${Math.round(t.x)},0`]))
    await expect(text(main(page), 'Item B')).toBeVisible()
    await expect.poll(() => headings(ws.dir)).toContain('*** Empty | **** Item B')
  } finally {
    await ws.close()
  }
})

test('Cmd+Z after a drop from the pane takes back the drop, then the typing before it', async () => {
  const ws = await launch(DROPS)
  try {
    const { page } = ws
    await sourceToTheSide(page)
    await main(page).locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: /^Target$/ }) }).first().locator('.outline-item-bullet').first().dblclick()
    await expect(main(page).locator('.hoist-title')).toHaveText('Target')
    await text(main(page), 'Existing').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' typed')
    const row = present(await text(main(page), 'Existing typed').boundingBox())
    await pickUpInPane(page, 'Item A', row.x + 10, row.y + row.height - 2)
    await page.mouse.up()
    await expect(text(main(page), 'Item A')).toBeVisible()

    await page.keyboard.press('ControlOrMeta+z')
    await expect(text(side(page), 'Item A')).toBeVisible()
    await expect(text(main(page), 'Existing typed')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(text(main(page), 'Existing')).toBeVisible()
  } finally {
    await ws.close()
  }
})

// The Inbox of 2026-11-17: inside the side pane, a page's title offers no
// Open to the side, and Open in new tab opens it in the window's tabs; the
// pane's left edge drags its width, kept on this Mac.
test("the pane's own menu opens a new tab in the window, offers no Open to the side, and its edge sets its width", async () => {
  const ws = await launch(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await text(main(page), 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side(page).locator('.hoist-title').last()).toHaveText('Project')

    // The page's title in the pane: no Open to the side.
    await side(page).locator('.hoist-title').last().click({ button: 'right' })
    await expect(page.locator('.block-context-menu-item', { hasText: 'Open in new tab' })).toBeVisible()
    await expect(page.locator('.block-context-menu-item', { hasText: 'Open to the side' })).toHaveCount(0)
    // Open in new tab: a tab of the window's, the pane as it was.
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Project')
    await expect(main(page).locator('.hoist-title').last()).toHaveText('Project')
    await expect(side(page).locator('.hoist-title').last()).toHaveText('Project')
    await expect(side(page).locator('.breadcrumb-bar')).toBeVisible()

    // The pane's left edge drags its width.
    const before = present(await side(page).boundingBox())
    const handle = present(await side(page).locator('.side-pane-resize-handle').boundingBox())
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 200)
    await page.mouse.down()
    await page.mouse.move(handle.x + handle.width / 2 - 80, handle.y + 200, { steps: 4 })
    await page.mouse.up()
    const after = present(await side(page).boundingBox())
    expect(Math.round(after.width - before.width)).toBe(80)
    // Kept: closed and opened again, the pane takes the same width.
    await side(page).getByRole('button', { name: 'Close the side pane' }).click()
    await expect(side(page)).toHaveCount(0)
    await gotoSection(page, 'Notebook')
    await text(main(page), 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side(page)).toBeVisible()
    expect(Math.round(present(await side(page).boundingBox()).width)).toBe(Math.round(after.width))
  } finally {
    await ws.close()
  }
})
