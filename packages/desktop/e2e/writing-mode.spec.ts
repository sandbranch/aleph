// Writing mode, part 1 (docs/plans/writing-mode.md, backlog #130): the window
// shows its node alone. The sidebar, the titlebar and the side pane fade out
// and stay mounted, inert; the page's furniture goes; the same command, the
// View menu's item and Escape bring it back as it was, and a relaunch opens
// outside it. Part 2, typewriter scrolling: the caret's line stays at 45% of
// the window's height in every painted frame as Enter makes rows and a
// paragraph wraps, on a short page and on one of 1,200 rows; a click and a
// scroll by hand move nothing until the next key; the first and last rows
// reach the line; going out keeps the line where it stands on screen. Part 3,
// dimming: every row but the caret's, and the title, take 35% of their ink in
// both themes and stay readable; the dimming passes from row to row over `slow`;
// a scroll by hand, selected rows, a drag and a caret in no row lift it, and a
// key (or a click into a row) brings it back; a menu open for the row keeps it;
// Increase Contrast (Playwright's `contrast: 'more'` emulation, which sets
// `prefers-contrast`) and reduced motion change it. What the mode hides
// (backlog #1979): a tag's required field leaves the caret in the row, a typed
// `::` stays text, Escape lets selected rows go before it leaves, and opening
// something in the side pane ends the mode.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG, type Workspace, workspaceText } from './workspace.js'
import { lineNow, offNow, PAGE, startLineFrames, stopLineFrames, worst } from './line-frames.js'
import { clickAtEnd, editorWithText } from './rows.js'
import { colourDistance, mainColour, pixelsIn, type Rgb } from './ink.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour
${drawer('wm130000-0000-4000-a000-000000000001')}**** Moorings
${drawer('wm130000-0000-4000-a000-000000000002')}**** Buoy chains
${drawer('wm130000-0000-4000-a000-000000000003')}*** Workshop
${drawer('wm130000-0000-4000-a000-000000000004')}`

const LAYOUT = '.app-layout'
const MODE = '.app-layout[data-writing-mode="on"]'

async function runAction(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Actions' })
  await expect(palette).toBeVisible()
  await page.keyboard.type(name)
  await expect(palette.locator('.palette-item', { hasText: name }).first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(palette).toHaveCount(0)
}

async function chromeIs(page: Page, shown: boolean): Promise<void> {
  for (const part of ['.sidebar', '.main-titlebar']) {
    await expect(page.locator(`${LAYOUT} > ${part}`)).toHaveCSS('opacity', shown ? '1' : '0')
    if (shown) await expect(page.locator(`${LAYOUT} > ${part}`)).not.toHaveAttribute('inert', /.*/)
    else await expect(page.locator(`${LAYOUT} > ${part}`)).toHaveAttribute('inert', '')
  }
}

/** The page's column, its scroll, and the side pane's tabs: what a pass through the mode leaves as it was. */
async function state(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
    if (main === null) throw new Error('no page')
    return {
      scroll: main.scrollTop,
      tabs: [...document.querySelectorAll('.main-titlebar .tab-strip *')].length,
      side: document.querySelector('.side-pane .side-pane-bar')?.textContent ?? null,
      sidebarWidth: document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 0,
    }
  })
}

test('the command goes in and out, and the chrome is inert while it is gone', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await chromeIs(page, true)
    const before = await state(page)

    await editorWithText(page, 'Harbour').click()
    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    await chromeIs(page, false)
    // The page's column is in the middle of the window.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const main = document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
          const inner = main?.querySelector<HTMLElement>('.app-main-inner')
          if (main === null || !inner) throw new Error('no page')
          const m = main.getBoundingClientRect()
          const i = inner.getBoundingClientRect()
          return Math.abs(i.left + i.width / 2 - (m.left + main.clientWidth / 2))
        }),
      )
      .toBeLessThan(1)

    // Tab reaches nothing hidden.
    await page.keyboard.press('Escape')
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.closest('.sidebar, .main-titlebar, .side-pane') !== null)).toBe(false)
    }

    await runAction(page, 'Leave writing mode')
    await expect(page.locator(MODE)).toHaveCount(0)
    await chromeIs(page, true)
    expect(await state(page)).toEqual(before)
  } finally {
    await ws.close()
  }
})

test('Escape takes two presses from a row, and the second leaves', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Harbour').click()
    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    await editorWithText(page, 'Workshop').click()
    await page.keyboard.press('Escape')
    // The first ends the edit, as everywhere.
    await expect(editorWithText(page, 'Workshop')).not.toBeFocused()
    await expect(page.locator(MODE)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator(MODE)).toHaveCount(0)
    await chromeIs(page, true)
  } finally {
    await ws.close()
  }
})

test('the page keeps its title and rows, loses its path and Properties, and a link keeps the mode', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    await editorWithText(page, 'Write the thing').click()
    await page.keyboard.press('ControlOrMeta+.')
    const main = '.app-main:not(.app-main--side)'
    await expect(page.locator(`${main} .hoist-title`)).toBeVisible()
    await expect(page.locator(`${main} .breadcrumb-bar`)).toBeVisible()
    await expect(page.locator(`${main} .property-table`)).toBeVisible()
    // The title's buttons under the pointer: View, Add icon and Add cover.
    const pointerButtons = page.locator(`${main} .hoist-title-wrapper :is(.page-view-button, .page-title-adds)`)
    await expect(pointerButtons).toHaveCount(2)
    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    await expect(page.locator(`${main} .hoist-title`)).toBeVisible()
    await expect(page.locator(`${main} .breadcrumb-bar`)).toHaveCount(0)
    await expect(page.locator(`${main} .property-table`)).toHaveCount(0)
    await expect(pointerButtons).toHaveCount(0)
    await runAction(page, 'Leave writing mode')
    await expect(page.locator(`${main} .breadcrumb-bar`)).toBeVisible()
    await expect(page.locator(`${main} .property-table`)).toBeVisible()
    await expect(pointerButtons).toHaveCount(2)
  } finally {
    await ws.close()
  }
})

test('a section the mode does not take leaves it, and the command is off there', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    // Cmd+3 opens the Graph, a section the mode doesn't take.
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.locator(MODE)).toHaveCount(0)
    await chromeIs(page, true)
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog', { name: 'Actions' })
    await page.keyboard.type('writing mode')
    await expect(palette.locator('.palette-item', { hasText: 'writing mode' })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('the View menu item toggles it and its tick follows, and a relaunch opens outside the mode', async () => {
  const ws = await launchWith(SOURCE)
  let { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const item = () =>
      ws.app.evaluate(({ Menu }) => {
        const it = Menu.getApplicationMenu()?.getMenuItemById('writing-mode')
        return it === null || it === undefined ? null : { label: it.label, checked: it.checked, enabled: it.enabled }
      })
    await expect.poll(item).toEqual({ label: 'Writing Mode', checked: false, enabled: true })
    await ws.app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById('writing-mode')?.click()
    })
    await expect(page.locator(MODE)).toHaveCount(1)
    await expect.poll(item).toEqual({ label: 'Writing Mode', checked: true, enabled: true })
    await ws.app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById('writing-mode')?.click()
    })
    await expect(page.locator(MODE)).toHaveCount(0)
    await expect.poll(item).toEqual({ label: 'Writing Mode', checked: false, enabled: true })

    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    page = await ws.relaunch()
    await gotoSection(page, 'Notebook')
    await expect(page.locator(MODE)).toHaveCount(0)
    await chromeIs(page, true)
  } finally {
    await ws.close()
  }
})

test('the key a person gives it in Settings runs it', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Shortcuts' }).click()
    const keys = page.getByLabel('Writing mode keys')
    await expect(keys).toHaveText('None')
    await keys.click()
    await page.keyboard.press('ControlOrMeta+Shift+J')
    await expect(keys).toHaveText('⇧⌘J')
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+J')
    await expect(page.locator(MODE)).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+Shift+J')
    await expect(page.locator(MODE)).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// ── Typewriter scrolling (part 2) ────────────────────────────────────────────

const ROWS = 40
const rowId = (i: number) => `wm130000-0000-4000-b000-${String(i).padStart(12, '0')}`
const PAGE_OF_ROWS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}${Array.from({ length: ROWS }, (_, i) => `*** Mooring ${i + 1}\n${drawer(rowId(i + 1))}`).join('')}`

const LONG = 'wm130000-0000-4000-c000-000000000001'
const longId = (i: number) => `wm130000-0000-4000-d000-${String(i).padStart(12, '0')}`
function longPage(n: number): string {
  let out = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`
  out += `*** See [[id:${LONG}][The long page]]\n${drawer(longId(0))}*** The long page\n${drawer(LONG)}`
  for (let i = 1; i <= n; i++) out += `**** Row ${i}\n${drawer(longId(i))}`
  return out
}

const PARAGRAPH =
  'The tide came in over the flats while the boats swung on their chains, and the harbour master walked the quay counting hulls against the list he kept in his coat, '.repeat(
    3,
  )

/** A click at the end of `text`'s row, where the caret goes. */
async function clickEnd(page: Page, text: string): Promise<void> {
  const row = page.locator(`${PAGE} .block-editor-input`, { hasText: new RegExp(`^${text}$`) }).first()
  await clickAtEnd(row)
  await expect(row).toBeFocused()
}

/** In the mode, from the caret at the end of `text`'s row, its line brought to its height. */
async function writeFrom(page: Page, text: string): Promise<void> {
  await clickEnd(page, text)
  await runAction(page, 'Start writing mode')
  await expect(page.locator(MODE)).toHaveCount(1)
  await expect.poll(() => offNow(page)).toBeLessThanOrEqual(1)
}

/** Twenty Enters, each with a word typed after it, every frame read. */
async function twentyEnters(page: Page): Promise<{ off: number; frames: number }> {
  await startLineFrames(page)
  for (let i = 1; i <= 20; i++) {
    await page.keyboard.press('Enter')
    await page.keyboard.type(`Line ${i}`, { delay: 15 })
  }
  await page.waitForTimeout(150)
  return worst(await stopLineFrames(page))
}

/** A long page opened from Home's link. */
async function openLongPage(ws: Workspace): Promise<void> {
  await gotoSection(ws.page, 'Notebook')
  await ws.page.locator('.inline-link', { hasText: 'The long page' }).click()
  await expect(ws.page.locator(`${PAGE} .hoist-title`)).toHaveText(['The long page'])
  await expect(ws.page.locator(`${PAGE} .block-editor-input`, { hasText: /^Row 1$/ })).toBeVisible()
}

/** `text`'s row brought into view: the page scrolled from its top, or from its end, a few rows at a time as their reads land. */
async function reach(page: Page, text: string, from: 'top' | 'end'): Promise<void> {
  await page.locator(PAGE).evaluate(
    async (el, [want, fromEnd]) => {
      const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
      const find = () => [...el.querySelectorAll('.block-editor-input')].find((e) => e.textContent === want)
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true })) // a hand takes over: a page just out of the mode holds its line
      el.scrollTo({ top: fromEnd ? el.scrollHeight : 0 })
      for (let i = 0; i < 600 && find() === undefined; i++) {
        await settle()
        if (fromEnd) el.scrollTo({ top: el.scrollHeight })
        else el.scrollBy({ top: 300 })
      }
      find()?.scrollIntoView({ block: 'center' })
    },
    [text, from === 'end'] as const,
  )
  await expect(page.locator(`${PAGE} .block-editor-input`, { hasText: new RegExp(`^${text}$`) }).first()).toBeVisible()
}

test('twenty Enters and a wrapped paragraph keep the caret’s line at its height in every painted frame', async () => {
  const ws = await launchWith(PAGE_OF_ROWS)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await writeFrom(page, 'Mooring 4')
    const enters = await twentyEnters(page)
    expect(enters.frames).toBeGreaterThan(20)
    expect(enters.off).toBeLessThanOrEqual(1)

    await startLineFrames(page)
    await page.keyboard.type(PARAGRAPH, { delay: 4 })
    await page.waitForTimeout(150)
    const typed = worst(await stopLineFrames(page))
    expect(typed.frames).toBeGreaterThan(20)
    expect(typed.off).toBeLessThanOrEqual(1)
    // The paragraph wrapped: its row holds several lines.
    const lines = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement
      return Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))
    })
    expect(lines).toBeGreaterThan(3)
  } finally {
    await ws.close()
  }
})

test('a click moves nothing, a scroll by hand stays, and the next key brings the line back', async () => {
  const ws = await launchWith(PAGE_OF_ROWS)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await writeFrom(page, 'Mooring 6')
    const main = page.locator(PAGE)
    const scrolled = () => main.evaluate((el) => el.scrollTop)

    // A click on a row above the line: the caret goes there, the page stays.
    // The column has come to rest first, and the click is the mouse's own, so
    // Playwright neither waits for a moving row nor scrolls it into view.
    await page.waitForTimeout(500)
    const before = await scrolled()
    const target = page.locator(`${PAGE} .block-editor-input`, { hasText: /^Mooring 2$/ }).first()
    const at = await target.boundingBox()
    if (at === null) throw new Error('no row')
    await page.mouse.click(at.x + at.width - 2, at.y + at.height / 2)
    await expect(target).toBeFocused()
    await page.waitForTimeout(300)
    expect(await scrolled()).toBe(before)
    expect(await offNow(page)).toBeGreaterThan(20)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => offNow(page)).toBeLessThanOrEqual(1)

    // A scroll by hand goes where it goes, and the next key comes back.
    const box = await main.boundingBox()
    if (box === null) throw new Error('no page')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const start = await scrolled()
    await page.mouse.wheel(0, 150)
    await expect.poll(scrolled).toBeGreaterThan(start + 100)
    const away = await scrolled()
    await page.waitForTimeout(300)
    expect(await scrolled()).toBe(away)
    await page.keyboard.type('x')
    await expect.poll(() => offNow(page)).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

test('the first row and the last reach the line, and going out keeps it where it stands', async () => {
  const ws = await launchWith(PAGE_OF_ROWS)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await writeFrom(page, 'Mooring 1')
    for (let i = 1; i < ROWS; i++) await page.keyboard.press('ArrowDown')
    await expect(page.locator(`${PAGE} .block-editor-input:focus`)).toHaveText(`Mooring ${ROWS}`)
    await expect.poll(() => offNow(page)).toBeLessThanOrEqual(1)

    // Out: the room above goes and the page's furniture comes back; the line stays on screen where it stood.
    for (let i = 0; i < ROWS / 2; i++) await page.keyboard.press('ArrowUp')
    const inMode = await lineNow(page)
    await runAction(page, 'Leave writing mode')
    await expect(page.locator(MODE)).toHaveCount(0)
    await page.waitForTimeout(600)
    const out = await lineNow(page)
    expect(out.mid).not.toBeNull()
    expect(Math.abs((out.mid ?? 0) - (inMode.mid ?? 0))).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

test('on a page of 1,200 rows, Enters in its middle and at its end keep the line in every painted frame', async () => {
  test.setTimeout(120_000)
  const ws = await launchWith(longPage(1_200))
  const { page } = ws
  try {
    await openLongPage(ws)
    await reach(page, 'Row 600', 'top')
    await writeFrom(page, 'Row 600')
    const middle = await twentyEnters(page)
    expect(middle.frames).toBeGreaterThan(20)
    expect(middle.off).toBeLessThanOrEqual(1)
    // The rows made sit right under row 600.
    await expect(page.locator(`${PAGE} .block-editor-input`, { hasText: /^Line 1$/ })).toBeVisible()

    await runAction(page, 'Leave writing mode')
    await expect(page.locator(MODE)).toHaveCount(0) // the palette goes first, by up to 40 ms
    await reach(page, 'Row 1200', 'end')
    await writeFrom(page, 'Row 1200')
    const end = await twentyEnters(page)
    expect(end.frames).toBeGreaterThan(20)
    expect(end.off).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

/** From now on each of the window's list reads runs in its turn, and its answer comes `ms` after. */
async function answerListsLate(ws: Workspace, ms: number): Promise<void> {
  await ws.app.evaluate(({ ipcMain }, ms) => {
    const handlers: unknown = Reflect.get(ipcMain, '_invokeHandlers')
    for (const name of ['aleph:invoke', 'aleph:invoke_many']) {
      const real: unknown = handlers instanceof Map ? handlers.get(name) : undefined
      if (typeof real !== 'function') throw new Error(`no handler for ${name}`)
      ipcMain.removeHandler(name)
      ipcMain.handle(name, async (...call: unknown[]) => {
        const out: unknown = await Reflect.apply(real, undefined, call)
        if (JSON.stringify(call.slice(1)).includes('read_children_windows')) await new Promise((resolve) => setTimeout(resolve, ms))
        return out
      })
    }
  }, ms)
}

// A list read back, and the lists under rows it brought the window had not
// shown, land together. An Enter made between the two reads was not in the
// first: the landing took its row away, the caret fell to the page, and the
// focus keeper put it in a row further down (backlog #1966).
test('with the lists’ answers late, each line typed after an Enter in a long page’s middle stays in its own row', async () => {
  test.setTimeout(90_000)
  const ws = await launchWith(longPage(1_200))
  const { page } = ws
  try {
    await openLongPage(ws)
    await reach(page, 'Row 600', 'top')
    await writeFrom(page, 'Row 600')
    await answerListsLate(ws, 150)
    for (let i = 1; i <= 12; i++) {
      await page.keyboard.press('Enter')
      await page.keyboard.type(`Line ${i}`, { delay: 15 })
    }
    await expect(page.locator(`${PAGE} .block-editor-input:focus`)).toHaveText('Line 12')
    await page.waitForTimeout(500)
    const texts = await page.locator(`${PAGE} .block-editor-input`).allTextContents()
    const from = texts.indexOf('Line 1')
    expect(texts.slice(from, from + 13)).toEqual([...Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`), 'Row 601'])
  } finally {
    await ws.close()
  }
})

test('under reduced motion the line comes to its height at once, going in and as Enter makes rows', async () => {
  const ws = await launchWith(PAGE_OF_ROWS)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await gotoSection(page, 'Notebook')
    await clickEnd(page, 'Mooring 3')
    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    // The palette gives the caret back to its row a few frames after it
    // closes; the first frame read once it is there has the line at its height.
    await expect(page.locator(`${PAGE} .block-editor-input`, { hasText: /^Mooring 3$/ })).toBeFocused()
    expect(await offNow(page)).toBeLessThanOrEqual(1)
    const enters = await twentyEnters(page)
    expect(enters.off).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

// ── Dimming (part 3) ─────────────────────────────────────────────────────────

const NODE_ID = 'wm130000-0000-4000-e000-000000000001'
const NODE_PAGE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour log
${drawer(NODE_ID)}${Array.from({ length: ROWS }, (_, i) => `**** Mooring ${i + 1}\n${drawer(rowId(i + 1))}`).join('')}`

/** A node's own page, with its title above its rows, from the Notebook. */
async function openNode(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  await editorWithText(page, 'Harbour log').click()
  await page.keyboard.press('ControlOrMeta+.')
  await expect(page.locator(`${PAGE} .hoist-title`)).toBeVisible()
}

/** The ink a row keeps: its line's computed opacity, from the row holding `text`. */
async function inkOf(page: Page, text: string): Promise<number> {
  return editorWithText(page, text).evaluate((el) => {
    const row = el.closest('.outline-item-row')
    if (!row) throw new Error('no row')
    return Number(getComputedStyle(row).opacity)
  })
}

async function titleInk(page: Page): Promise<number> {
  return page.evaluate(() => {
    const title = document.querySelector('.app-main:not(.app-main--side) .hoist-title')?.closest('.hoist-title-wrapper > *')
    if (!title) throw new Error('no title')
    return Number(getComputedStyle(title).opacity)
  })
}

async function transitionOf(page: Page, text: string): Promise<string> {
  return editorWithText(page, text).evaluate((el) => {
    const row = el.closest('.outline-item-row')
    if (!row) throw new Error('no row')
    return getComputedStyle(row).transitionDuration
  })
}

/** How far a row's drawn text stands from the page under it, in OKLab: the pixel furthest from the ground. */
async function readable(page: Page, text: string): Promise<number> {
  const box = await editorWithText(page, text).boundingBox()
  if (box === null) throw new Error(`no row ${text}`)
  const area = { x: box.x, y: box.y, width: Math.min(box.width, 160), height: box.height }
  const ground: Rgb = await mainColour(page, area)
  const px = await pixelsIn(page, area)
  let far = 0
  for (let y = area.y; y < area.y + area.height; y += 0.5) {
    for (let x = area.x; x < area.x + area.width; x += 0.5) far = Math.max(far, colourDistance(px.at(x, y), ground))
  }
  return far
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(700)
}

for (const theme of ['light', 'dark'] as const) {
  test(`every row but the caret's, and the title, keep 35% of their ink and stay readable, ${theme}`, async () => {
    const ws = await launchWith(NODE_PAGE)
    const { page } = ws
    try {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await openNode(page)
      await setTheme(page, theme)
      await clickEnd(page, 'Mooring 6')
      const full = await readable(page, 'Mooring 6')
      await runAction(page, 'Start writing mode')
      await expect(page.locator(MODE)).toHaveCount(1)
      await expect.poll(() => inkOf(page, 'Mooring 7')).toBeCloseTo(0.35, 2)
      expect(await inkOf(page, 'Mooring 6')).toBe(1)
      expect(await inkOf(page, 'Mooring 5')).toBeCloseTo(0.35, 2)
      expect(await titleInk(page)).toBeCloseTo(0.35, 2)
      // Dimmed, a row is still further from the page than 0.07 in OKLab (the
      // memory rule: under that it doesn't read), and a lit one further still.
      const dim = await readable(page, 'Mooring 7')
      console.log(`writing-mode dimming ${theme}: lit ${full.toFixed(3)}, dimmed ${dim.toFixed(3)} (OKLab from the ground)`)
      expect(dim).toBeGreaterThan(0.07)
      expect(await readable(page, 'Mooring 6')).toBeGreaterThan(dim)

      // A dimmed row is clicked like any other, and the light passes to it.
      await editorWithText(page, 'Mooring 7').click()
      await expect.poll(() => inkOf(page, 'Mooring 7')).toBe(1)
      await expect.poll(() => inkOf(page, 'Mooring 6')).toBeCloseTo(0.35, 2)

      // Going out gives every row its ink back.
      await runAction(page, 'Leave writing mode')
      await expect(page.locator(MODE)).toHaveCount(0)
      await expect.poll(() => inkOf(page, 'Mooring 5')).toBe(1)
      expect(await titleInk(page)).toBe(1)
    } finally {
      await ws.close()
    }
  })
}

test('the dimming passes from one row to the next over slow, and a title with the caret is the one lit', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    await expect.poll(() => inkOf(page, 'Mooring 7')).toBeCloseTo(0.35, 2)
    await page.keyboard.press('ArrowDown')
    await expect(editorWithText(page, 'Mooring 7')).toBeFocused()
    expect(await transitionOf(page, 'Mooring 7')).toBe('0.28s')
    await expect.poll(() => inkOf(page, 'Mooring 7')).toBe(1)
    await expect.poll(() => inkOf(page, 'Mooring 6')).toBeCloseTo(0.35, 2)
    // Only the caret's row is lit.
    const lit = await page.evaluate(
      () => [...document.querySelectorAll('.app-main:not(.app-main--side) .outline-item-row')].filter((r) => Number(getComputedStyle(r).opacity) === 1).length,
    )
    expect(lit).toBe(1)
    // The title takes the caret: it is lit and the rows are dimmed.
    await page.locator(`${PAGE} .hoist-title`).first().click()
    await expect.poll(() => titleInk(page)).toBe(1)
    await expect.poll(() => inkOf(page, 'Mooring 7')).toBeCloseTo(0.35, 2)
  } finally {
    await ws.close()
  }
})

test('a scroll by hand lifts the dimming over slow, a key brings it back, and a click into a row does not lift it', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    await expect.poll(() => inkOf(page, 'Mooring 5')).toBeCloseTo(0.35, 2)
    await page.waitForTimeout(400)
    // A click into another row keeps the dimming.
    const target = editorWithText(page, 'Mooring 7')
    const at = await target.boundingBox()
    if (at === null) throw new Error('no row')
    await page.mouse.click(at.x + at.width - 2, at.y + at.height / 2)
    await expect(target).toBeFocused()
    await expect.poll(() => inkOf(page, 'Mooring 7')).toBe(1)
    expect(await inkOf(page, 'Mooring 6')).toBeCloseTo(0.35, 2)

    const box = await page.locator(PAGE).boundingBox()
    if (box === null) throw new Error('no page')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, 120)
    await expect.poll(() => inkOf(page, 'Mooring 6')).toBe(1)
    expect(await transitionOf(page, 'Mooring 6')).toBe('0.28s')
    await page.keyboard.type('x')
    await expect.poll(() => inkOf(page, 'Mooring 6')).toBeCloseTo(0.35, 2)
    expect(await inkOf(page, 'Mooring 7x')).toBe(1)
  } finally {
    await ws.close()
  }
})

test('selected rows lift the dimming, and Escape from a row lifts it while the mode stays', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
    await page.keyboard.press('Shift+ArrowDown')
    await expect(page.locator(`${PAGE} .outline-item-row.is-selected`).first()).toBeVisible()
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBe(1)
    expect(await titleInk(page)).toBe(1)
    // A click into a row ends the selection and the row takes the light.
    await editorWithText(page, 'Mooring 5').click()
    await expect(page.locator(`${PAGE} .outline-item-row.is-selected`)).toHaveCount(0)
    // A row's own Escape ends the edit: no row has the caret, so nothing is dimmed.
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
    await page.keyboard.press('Escape')
    await expect(editorWithText(page, 'Mooring 5')).not.toBeFocused()
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBe(1)
    await expect(page.locator(MODE)).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('a drag lifts the dimming and its end brings it back', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
    const bullet = page
      .locator('.outline-item-row', { has: editorWithText(page, 'Mooring 8') })
      .locator('.outline-item-bullet')
      .first()
    const b = await bullet.boundingBox()
    if (b === null) throw new Error('no bullet')
    const x = b.x + b.width / 2
    const y = b.y + b.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 12, { steps: 4 })
    await page.mouse.move(x, y, { steps: 4 })
    await expect(page.locator('body.outliner-dnd-active')).toHaveCount(1)
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBe(1)
    await expect.poll(() => inkOf(page, 'Mooring 5')).toBe(1)
    await page.mouse.up()
    await expect(page.locator('body.outliner-dnd-active')).toHaveCount(0)
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
  } finally {
    await ws.close()
  }
})

test('a menu open for the row leaves the dimming as it is', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
    await editorWithText(page, 'Mooring 6').click({ button: 'right' })
    await expect(page.locator('.block-context-menu')).toBeVisible()
    await page.waitForTimeout(400)
    expect(await inkOf(page, 'Mooring 6')).toBe(1)
    expect(await inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
    expect(await titleInk(page)).toBeCloseTo(0.35, 2)
    await page.keyboard.press('Escape')
    await expect(page.locator('.block-context-menu')).toHaveCount(0)
    await page.waitForTimeout(300)
    expect(await inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
  } finally {
    await ws.close()
  }
})

test('with Increase Contrast on nothing is dimmed', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference', contrast: 'more' })
    expect(await page.evaluate(() => matchMedia('(prefers-contrast: more)').matches)).toBe(true)
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    await page.waitForTimeout(400)
    expect(await inkOf(page, 'Mooring 9')).toBe(1)
    expect(await titleInk(page)).toBe(1)
    await page.emulateMedia({ contrast: 'no-preference' })
    await expect.poll(() => inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
  } finally {
    await ws.close()
  }
})

test('under reduced motion the dimming changes all at once', async () => {
  const ws = await launchWith(NODE_PAGE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openNode(page)
    await writeFrom(page, 'Mooring 6')
    expect(await inkOf(page, 'Mooring 9')).toBeCloseTo(0.35, 2)
    expect(await transitionOf(page, 'Mooring 9')).toBe('0s')
    await page.keyboard.press('ArrowDown')
    await expect(editorWithText(page, 'Mooring 7')).toBeFocused()
    // The frame after the key already holds the final ink.
    const frame = await page.evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          requestAnimationFrame(() => {
            const ink = (t: string) => {
              const el = [...document.querySelectorAll('.block-editor-input')].find((e) => e.textContent.replace('\u200B', '') === t)
              const row = el?.closest('.outline-item-row')
              if (!row) throw new Error(`no row reads ${t}`)
              return Number(getComputedStyle(row).opacity)
            }
            resolve([ink('Mooring 6'), ink('Mooring 7')])
          })
        }),
    )
    expect(frame[0]).toBeCloseTo(0.35, 2)
    expect(frame[1]).toBe(1)
  } finally {
    await ws.close()
  }
})

// ── What the mode hides (backlog #1979) ──────────────────────────────────────

const DEPTH = 'wm130000-0000-4000-f000-000000000001'
const QUAY = 'wm130000-0000-4000-f000-000000000002'
/** A page with rows, a link row, and a tag, #berth, that requires a depth. */
const WITH_FIELDS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour log
${drawer(NODE_ID)}**** North pontoon
${drawer(rowId(1))}**** South pontoon
${drawer(rowId(2))}**** See [[id:${QUAY}][The old quay]]
${drawer(rowId(3))}*** The old quay
${drawer(QUAY)}**** Bollards
${drawer(rowId(4))}**** Ladders
${drawer(rowId(5))}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** berth
**** Fields
:PROPERTIES:
:KIND: fields
:REQUIRED: depth
:END:
***** [[ref:${DEPTH}][depth]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** depth
:PROPERTIES:
:ID: ${DEPTH}
:TYPE: free
:MULTI: false
:END:
`

/** The text of the row or title with the caret; null when the caret is in neither. */
async function caretText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.activeElement
    return el instanceof HTMLElement && el.isContentEditable ? el.innerText.replace(/[\u200B\u00A0]/g, ' ').trim() : null
  })
}

/** `#berth` typed where the caret is, and picked. */
async function typeBerth(page: Page): Promise<void> {
  await page.keyboard.type(' #ber')
  await expect(page.locator('.mention-autocomplete-item', { hasText: /^berth$/ })).toBeVisible()
  await page.keyboard.press('Enter')
}

const HINT = `${PAGE} .property-field-required-hint`
const SELECTED = `${PAGE} .outline-item-row.is-selected`

test('a tag with a required field leaves the caret in the row, and the field says Required afterwards', async () => {
  const ws = await launchWith(WITH_FIELDS)
  const { page } = ws
  try {
    await openNode(page)
    await writeFrom(page, 'North pontoon')
    await typeBerth(page)
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/North pontoon\s+:berth:/)
    await page.waitForTimeout(500)
    await page.keyboard.type('at dawn')
    expect(await caretText(page)).toMatch(/^North pontoon\s*at dawn$/)

    // Out: the row shows the field, still empty, and the caret has not gone to it.
    await runAction(page, 'Leave writing mode')
    await expect(page.locator(HINT)).toHaveCount(1)
    await page.waitForTimeout(500)
    expect(await caretText(page)).toMatch(/^North pontoon\s*at dawn$/)
  } finally {
    await ws.close()
  }
})

test('a tag with a required field typed in the title leaves the caret there', async () => {
  const ws = await launchWith(WITH_FIELDS)
  const { page } = ws
  try {
    await openNode(page)
    await runAction(page, 'Start writing mode')
    await expect(page.locator(MODE)).toHaveCount(1)
    await page.locator(`${PAGE} .hoist-title`).first().click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await typeBerth(page)
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/Harbour log\s+:berth:/)
    await page.waitForTimeout(500)
    await runAction(page, 'Leave writing mode')
    await expect(page.locator(HINT)).toHaveCount(1)
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => document.activeElement?.closest('.property-table') !== null)).toBe(false)
  } finally {
    await ws.close()
  }
})

test('name:: typed in a row stays the row’s text, in the mode and after it', async () => {
  const ws = await launchWith(WITH_FIELDS)
  const { page } = ws
  try {
    await openNode(page)
    await writeFrom(page, 'North pontoon')
    await page.keyboard.press('Enter')
    await page.keyboard.type('When:: Friday', { delay: 40 })
    expect(await caretText(page)).toBe('When:: Friday')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/^\*{4} When:: Friday$/m)
    await runAction(page, 'Leave writing mode')
    await expect(editorWithText(page, 'When:: Friday')).toBeVisible()
    await expect(page.locator(`${PAGE} .property-table-row`)).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('with rows selected Escape lets them go, and the next leaves the mode', async () => {
  const ws = await launchWith(WITH_FIELDS)
  const { page } = ws
  const twice = async (from: string) => {
    await clickEnd(page, from)
    await page.keyboard.press('Shift+ArrowDown')
    await expect(page.locator(SELECTED).first()).toBeVisible()
    // The outline settles a lost focus 60 ms on (`useFocusKeeper`): a selection let go sooner gives the caret back.
    await page.waitForTimeout(150)
    await page.keyboard.press('Escape')
    await expect(page.locator(SELECTED)).toHaveCount(0)
    await page.waitForTimeout(200)
    await expect(page.locator(MODE)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator(MODE)).toHaveCount(0)
  }
  try {
    await openNode(page)
    await writeFrom(page, 'North pontoon')
    await twice('North pontoon')
    // The same on a page reached by a link in the mode, whose outline came after it.
    await runAction(page, 'Start writing mode')
    await page.locator(`${PAGE} .inline-link`, { hasText: 'The old quay' }).click()
    await expect(page.locator(`${PAGE} .hoist-title`)).toHaveText(['The old quay'])
    await expect(page.locator(MODE)).toHaveCount(1)
    await twice('Bollards')
  } finally {
    await ws.close()
  }
})

test('Escape lets go of selected rows scrolled out of view, and the mode stays', async () => {
  test.setTimeout(90_000)
  const ws = await launchWith(longPage(1_200))
  const { page } = ws
  try {
    await openLongPage(ws)
    await writeFrom(page, 'Row 3')
    await editorWithText(page, 'Row 5').click({ modifiers: ['ControlOrMeta'] })
    await editorWithText(page, 'Row 6').click({ modifiers: ['ControlOrMeta'] })
    // Row 3 had the caret, so it was taken with them, and its row stays mounted wherever the page goes.
    await editorWithText(page, 'Row 3').click({ modifiers: ['ControlOrMeta'] })
    await expect(page.locator(SELECTED)).toHaveCount(2)
    await page.locator(PAGE).evaluate((el) => {
      el.scrollTo({ top: el.scrollHeight })
    })
    await expect(page.locator(SELECTED)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await expect(page.locator(MODE)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator(MODE)).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('opening a node or Connect… in the side pane ends the mode, so it shows', async () => {
  const ws = await launchWith(WITH_FIELDS)
  const { page } = ws
  const pane = page.locator('.side-pane')
  const shows = async () => {
    await expect(page.locator(MODE)).toHaveCount(0)
    await expect(pane).toHaveCSS('opacity', '1')
    await expect(pane).not.toHaveAttribute('inert', /.*/)
    // The column makes room for it, and its rows end left of it.
    const paneLeft = (await pane.boundingBox())?.x ?? 0
    const right = async () => {
      const box = await editorWithText(page, 'North pontoon').boundingBox()
      return box === null ? Infinity : box.x + box.width
    }
    await expect.poll(right).toBeLessThanOrEqual(paneLeft)
  }
  const fromMenu = async (name: string) => {
    await editorWithText(page, 'North pontoon').click({ button: 'right' })
    await page.locator('.block-context-menu .block-context-menu-item', { hasText: name }).click()
  }
  try {
    await openNode(page)
    // No pane yet: Shift+click on a link makes it.
    await writeFrom(page, 'North pontoon')
    await page.locator(`${PAGE} .inline-link`, { hasText: 'The old quay' }).click({ modifiers: ['Shift'] })
    await expect(pane.locator('.hoist-title')).toHaveText(['The old quay'])
    await shows()

    // The pane is there, faded out: the row's menu brings its node up in it.
    await writeFrom(page, 'North pontoon')
    await expect(pane).toHaveCSS('opacity', '0')
    await fromMenu('Open to the side')
    await expect(pane.locator('.side-pane-tab.is-active .hoist-title')).toHaveText(['North pontoon'])
    await shows()

    await writeFrom(page, 'North pontoon')
    await fromMenu('Connect…')
    await expect(pane.locator('.side-pane-tab.is-active .helper-pane')).toBeVisible()
    await shows()
  } finally {
    await ws.close()
  }
})
