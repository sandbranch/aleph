// The window's tabs move on the row spring when a tab comes or goes
// (design-system D73 and D135, motion rule 5), and so does the + after them.
// They did not when the close or the open also switched the page: the tabs
// held the bar as their drag bounds at rest, so motion put each one back at
// its new place as the bar changed size, and the page's update, landing
// before the next frame, ended the spring there (U4, drift 3). Each frame is
// read after layout, just before paint, so a frame motion resets is seen as
// it is painted.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith } from './workspace.js'
import { editorWithText, rowOf } from './rows.js'
import { type Frame, PAGE_TABS, readFrames, startFrames } from './tab-frames.js'
import { madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-10-09 Fri 09:00]')
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer('w7000000-0000-4000-a000-000000000001')}**** A step
${drawer('w7000000-0000-4000-a000-000000000002')}*** Notes
${drawer('w7000000-0000-4000-a000-000000000003')}`

const tabX = (name: string) => (f: Frame) => f.tabs.find((t) => t.name === name)?.x

/**
 * The left edges `xs`, one per painted frame from the press, glide from
 * `from` to `to`: they end there, at least one frame lies more than 10 px
 * from both ends (an 85 px move takes about ten frames on the spring), and
 * none turns back by more than 1 px (the row spring has no bounce, so a
 * frame painted at the end and then away from it fails).
 */
function expectGlide(xs: number[], from: number, to: number) {
  expect(xs.length).toBeGreaterThan(3)
  expect(Math.abs(present(xs[xs.length - 1]) - to)).toBeLessThan(1.5)
  expect(xs.some((x) => Math.abs(x - from) > 10 && Math.abs(x - to) > 10)).toBe(true)
  const way = Math.sign(to - from)
  for (let i = 1; i < xs.length; i++) expect((present(xs[i]) - present(xs[i - 1])) * way).toBeGreaterThan(-1)
}

/** Three tabs, Notebook, Notes and Project, Notes opened after Notebook; `shown` in front. */
async function threeTabs(page: Page, shown: 'Notebook' | 'Notes' | 'Project') {
  await gotoSection(page, 'Notebook')
  for (const name of ['Project', 'Notes']) {
    await editorWithText(page, name).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText(name)
    await page.locator('.titlebar-tab', { hasText: 'Notebook' }).click()
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Notebook')
  }
  await expect(page.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Notebook', 'Notes', 'Project'])
  if (shown !== 'Notebook') await page.locator('.titlebar-tab', { hasText: shown }).click()
  await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText(shown)
  // Every tab at rest before the gesture.
  await expect.poll(() => page.locator('.titlebar-tab').evaluateAll((els) => els.every((el) => getComputedStyle(el).transform === 'none'))).toBe(true)
  await page.waitForTimeout(400)
}

/** Closes the tab named `name` with its ×, the pointer brought onto the tab first. */
async function closeWithX(page: Page, name: string) {
  const tab = page.locator('.titlebar-tab', { hasText: name })
  await tab.hover()
  await page.waitForTimeout(150)
  await tab.locator('.titlebar-tab-close').click()
}

test('closing the tab in front, which switches the page, moves the tabs after it and the + on the spring', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await threeTabs(page, 'Notes')
    const from = present(await page.locator('.titlebar-tab', { hasText: 'Project' }).boundingBox()).x
    const plusFrom = present(await page.locator('.titlebar-tab-new').boundingBox()).x
    const to = present(await page.locator('.titlebar-tab', { hasText: 'Notes' }).boundingBox()).x
    await startFrames(page, 700)
    await closeWithX(page, 'Notes')
    const frames = await readFrames(page)
    const xs = frames.map(tabX('Project')).filter((x): x is number => x !== undefined)
    expectGlide(xs, from, to)
    expectGlide(
      frames.map((f) => f.plus),
      plusFrom,
      plusFrom - (from - to),
    )
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Project')
  } finally {
    await ws.close()
  }
})

test('closing a tab behind moves the tabs after it on the spring, with no frame at their new place first', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await threeTabs(page, 'Project')
    const from = present(await page.locator('.titlebar-tab', { hasText: 'Notes' }).boundingBox()).x
    const to = present(await page.locator('.titlebar-tab', { hasText: 'Notebook' }).boundingBox()).x
    const plusFrom = present(await page.locator('.titlebar-tab-new').boundingBox()).x
    await startFrames(page, 700)
    await closeWithX(page, 'Notebook')
    const frames = await readFrames(page)
    expectGlide(
      frames.map(tabX('Notes')).filter((x): x is number => x !== undefined),
      from,
      to,
    )
    expectGlide(
      frames.map((f) => f.plus),
      plusFrom,
      plusFrom - (from - to),
    )
  } finally {
    await ws.close()
  }
})

test('a tab opened beside others, which switches the page, pushes the tabs after it and the + on the spring', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Project')
    await page.locator('.titlebar-tab', { hasText: 'Notebook' }).click()
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Notebook')
    await expect(editorWithText(page, 'Notes')).toBeVisible()
    await page.waitForTimeout(400)
    await editorWithText(page, 'Notes').click({ button: 'right' })
    const item = page.locator('.block-context-menu-item', { hasText: 'Open in new tab' })
    await expect(item).toBeVisible()
    await page.waitForTimeout(300)
    await startFrames(page, 700)
    await item.click()
    const frames = await readFrames(page)
    await expect(page.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Notebook', 'Notes', 'Project'])
    // Project is pushed right by the new tab: on some painted frame it is
    // still drawn more than 10 px short of its place, by its transform.
    // The new tab's title may land mid-way and move that place, so the
    // frames are read for the shift alone.
    const shifts = frames.map((f) => f.tabs.find((t) => t.name === 'Project')?.shift ?? 0)
    expect(shifts.some((s) => s < -10)).toBe(true)
    const projectTo = present(await page.locator('.titlebar-tab', { hasText: 'Project' }).boundingBox()).x
    const plusTo = present(await page.locator('.titlebar-tab-new').boundingBox()).x
    expect(frames.some((f) => f.tabs.length === 3 && f.plus < plusTo - 10)).toBe(true)
    expect(
      Math.abs(
        present(
          frames
            .map(tabX('Project'))
            .filter((x): x is number => x !== undefined)
            .at(-1),
        ) - projectTo,
      ),
    ).toBeLessThan(1.5)
  } finally {
    await ws.close()
  }
})

test('under reduced motion the tabs after a closed one land in one frame', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await threeTabs(page, 'Notes')
    const to = present(await page.locator('.titlebar-tab', { hasText: 'Notes' }).boundingBox()).x
    await startFrames(page, 500)
    await closeWithX(page, 'Notes')
    const frames = await readFrames(page)
    const xs = frames.map(tabX('Project')).filter((x): x is number => x !== undefined)
    // No travel (rule 7): every frame after the first that moved it shows Project at its place.
    const moved = xs.findIndex((x) => Math.abs(x - to) < 1.5)
    expect(moved).toBeGreaterThanOrEqual(0)
    expect(xs.slice(moved).every((x) => Math.abs(x - to) < 1.5)).toBe(true)
  } finally {
    await ws.close()
  }
})

test("a tab dragged past the bar's end is held inside it, also after the bar has grown", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Project')
    // A first press and drag, while the bar holds two tabs.
    const dragRight = async (name: string, by: number) => {
      const box = present(await page.locator('.titlebar-tab', { hasText: name }).boundingBox())
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + by, box.y + box.height / 2, { steps: 20 })
    }
    await dragRight('Project', 300)
    await page.mouse.up()
    await page.waitForTimeout(500)
    await page.locator('.titlebar-tab', { hasText: 'Notebook' }).click()
    await expect(editorWithText(page, 'Notes')).toBeVisible()
    await editorWithText(page, 'Notes').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(page.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Notebook', 'Notes', 'Project'])
    await page.waitForTimeout(500)
    // The bar is wider now. Notebook, dragged 600 px right, passes the
    // others and stops at the bar's end, the +'s right edge.
    const bar = present(await page.locator('.titlebar-tabs').boundingBox())
    await dragRight('Notebook', 600)
    await expect(page.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Notes', 'Project', 'Notebook'])
    await page.waitForTimeout(200)
    const held = present(await page.locator('.titlebar-tab', { hasText: 'Notebook' }).boundingBox())
    expect(Math.abs(held.x + held.width - (bar.x + bar.width))).toBeLessThan(1.5)
    await page.mouse.up()
    await page.waitForTimeout(500)
    await expect(page.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Notes', 'Project', 'Notebook'])
  } finally {
    await ws.close()
  }
})

// A node with `:LAYOUT: tabs`: its page's tabs and + Add tab are the same
// strip, and what follows the tabs rides in the strip's slot (U4, drift 4).
const SHELF = 'w7000000-0000-4000-a000-000000000010'
const child = (n: number) => `w7000000-0000-4000-a000-0000000001${String(n).padStart(2, '0')}`

const shelfWith = (names: string[]) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Shelf
${drawer(SHELF, ':LAYOUT: tabs\n')}${names.map((n, i) => `**** ${n}\n${drawer(child(i + 1))}`).join('')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

/** Opens the shelf's page, whose tabs are the strip under its title. */
async function openShelf(page: Page) {
  await gotoSection(page, 'Notebook')
  await rowOf(page, SHELF).locator('.outline-item-bullet').first().dblclick()
  await expect(page.locator('.app-main:not(.app-main--side) .node-tabs-strip .titlebar-tab').first()).toBeVisible()
  await page.mouse.move(2, 2)
  await page.waitForTimeout(500)
}

test("a page's + Add tab moves on the spring as the new tab comes", async () => {
  const ws = await launchWith(shelfWith(['Alpha', 'Beta', 'Gamma']))
  try {
    const { page } = ws
    await openShelf(page)
    const add = page.locator('.node-tabs-add')
    const from = present(await add.boundingBox()).x
    await startFrames(page, 700, PAGE_TABS)
    await add.click()
    await expect(page.locator('.node-tabs-strip .titlebar-tab')).toHaveCount(4)
    const frames = await readFrames(page)
    const to = present(await add.boundingBox()).x
    expect(to - from).toBeGreaterThan(20)
    expectGlide(
      frames.map((f) => f.plus),
      from,
      to,
    )
  } finally {
    await ws.close()
  }
})

test("under reduced motion a page's + Add tab lands in one frame", async () => {
  const ws = await launchWith(shelfWith(['Alpha', 'Beta', 'Gamma']))
  try {
    const { page } = ws
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openShelf(page)
    const add = page.locator('.node-tabs-add')
    const from = present(await add.boundingBox()).x
    await startFrames(page, 500, PAGE_TABS)
    await add.click()
    await expect(page.locator('.node-tabs-strip .titlebar-tab')).toHaveCount(4)
    const frames = await readFrames(page)
    const to = present(await add.boundingBox()).x
    expect(to - from).toBeGreaterThan(20)
    const xs = frames.map((f) => f.plus)
    const moved = xs.findIndex((x) => Math.abs(x - to) < 1.5)
    expect(moved).toBeGreaterThanOrEqual(0)
    expect(xs.slice(moved).every((x) => Math.abs(x - to) < 1.5)).toBe(true)
  } finally {
    await ws.close()
  }
})

test("scrolling a page's tab strip is no layout change: nothing is drawn displaced", async () => {
  const names = Array.from({ length: 14 }, (_, n) => `Chapter number ${n + 1} of the long book`)
  const ws = await launchWith(shelfWith(names))
  try {
    const { page } = ws
    await openShelf(page)
    const strip = page.locator('.app-main:not(.app-main--side) .node-tabs-strip')
    await strip.evaluate((el) => {
      el.scrollLeft = el.scrollWidth
    })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100)
    const box = present(await strip.boundingBox())
    const inView = await page.locator('.node-tabs-strip .titlebar-tab').evaluateAll(
      (els, edges) => {
        for (const [i, el] of els.entries()) {
          const r = el.getBoundingClientRect()
          if (r.x > edges.left + 40 && r.right < edges.right - 40) return i
        }
        return -1
      },
      { left: box.x, right: box.x + box.width },
    )
    expect(inView).toBeGreaterThanOrEqual(0)
    await startFrames(page, 600, PAGE_TABS)
    await page.locator('.node-tabs-strip .titlebar-tab').nth(inView).click()
    await page.waitForTimeout(700)
    const frames = await readFrames(page)
    expect(frames.length).toBeGreaterThan(3)
    for (const f of frames) {
      expect(Math.abs(f.plusShift)).toBeLessThanOrEqual(1)
      for (const t of f.tabs) expect(Math.abs(t.shift)).toBeLessThanOrEqual(1)
    }
  } finally {
    await ws.close()
  }
})
