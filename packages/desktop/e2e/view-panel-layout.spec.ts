// View…'s one layout (the answer of 2026-11-20, backlog 01a1f1a1): Sort,
// Group, Show, Completed, Paths and Layout on one line that wraps, each label at one
// distance from its control; Filter's label on a line of its own with its
// editor under it, from the panel's left edge. Held on a page and on a
// search node, both themes, at the default width and a narrow one, from
// element boxes for the distances and from the pixels for each label's
// level with its control (docs/design-system.md, the View panel).

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { textInk } from './ink.js'
import { gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'
import { editorWithText } from './rows.js'

const STAMP = '[2026-11-20 Fri 09:00]'
const { drawer } = madeAt(STAMP)
const id = (n: number) => `vp000000-0000-4000-a000-0000000001${String(n).padStart(2, '0')}`
const RECIPES = id(1)
const TEMPO = id(2)
const CITIES = id(3)

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Recipes
${drawer(RECIPES, ':SORT: field tempo\n')}**** TODO Bolo
${drawer(id(4), ':tempo: 45\n')}**** Sopa
${drawer(id(5), ':tempo: 30\n')}*** Places
${drawer(id(6))}**** Lisbon  :city:
${drawer(id(7), ':tempo: 5\n')}**** Porto  :city:
${drawer(id(8), ':tempo: 6\n')}*** Cities
${drawer(CITIES, ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["city"]}}\n:SORT: field tempo\n')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** city
${drawer(id(9))}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** tempo
${drawer(TEMPO, ':TYPE: number\n:MULTI: false\n')}`

async function openView(page: Page, name: string): Promise<void> {
  await editorWithText(page, name).click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
  await expect(page.locator('.view-panel')).toBeVisible()
  await page.waitForTimeout(400)
}

interface Box {
  left: number
  right: number
  top: number
  bottom: number
  mid: number
}

/** Each field's label and control boxes, in the order shown, and the panel's. */
const read = (page: Page) =>
  page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 }
    }
    const panel = inPage(document.querySelector('.view-panel'))
    const fields = [...panel.querySelectorAll('.view-panel-line > .view-panel-field')].map((f) => {
      const label = inPage(f.querySelector(':scope > .view-panel-label'))
      const control = inPage(f.querySelector(':scope > :not(.view-panel-label)'))
      // A control that holds several (Show's chips) is measured at its first.
      const first = control.classList.contains('view-panel-show') ? (control.firstElementChild ?? control) : control.firstElementChild?.classList.contains('select-control') ? control.firstElementChild : control
      return { name: inPage(label.textContent).trim(), field: box(f), label: box(label), control: box(first) }
    })
    const filterLabel = panel.querySelector('.view-panel-row--filter > .view-panel-label')
    const editor = panel.querySelector('.view-panel-filter > .search-setup-panel')
    return {
      panel: box(panel),
      fields,
      filterLabel: filterLabel === null ? null : box(filterLabel),
      editor: editor === null ? null : box(editor),
      scrolls: panel.scrollWidth > panel.clientWidth + 1,
    }
  })

type Read = Awaited<ReturnType<typeof read>>

const GAP = 8
const SHOTS = process.env['VIEW_PANEL_SHOTS']

/** The checks every layout holds, wide or narrow; returns the measured gaps. */
async function check(page: Page, expected: readonly string[], shot: string): Promise<{ gaps: Record<string, number>; r: Read }> {
  const r = await read(page)
  expect(r.fields.map((f) => f.name)).toEqual(expected)
  expect(r.scrolls).toBe(false)
  const panel = page.locator('.view-panel')
  const gaps: Record<string, number> = {}
  for (const f of r.fields) {
    // One distance from each label to its control.
    gaps[f.name] = f.control.left - f.label.right
    expect(Math.abs(present(gaps[f.name]) - GAP), `${f.name}: label to control`).toBeLessThanOrEqual(0.75)
    // The label's ink level with the control's middle, from the pixels.
    const ink = await textInk(page, panel.locator('.view-panel-line > .view-panel-field > .view-panel-label', { hasText: new RegExp(`^${f.name}$`) }), present(f.name[0]))
    expect(Math.abs((ink.top + ink.bottom) / 2 - f.control.mid), `${f.name}: label level with its control`).toBeLessThanOrEqual(0.75)
    // Inside the panel.
    expect(f.field.left).toBeGreaterThanOrEqual(r.panel.left)
    expect(f.field.right).toBeLessThanOrEqual(r.panel.right + 0.5)
  }
  // Nothing overlaps: any two fields are apart on a line or on separate lines.
  for (const [i, a] of r.fields.entries()) {
    for (const b of r.fields.slice(i + 1)) {
      const apart = a.field.right <= b.field.left + 0.5 || b.field.right <= a.field.left + 0.5 || a.field.bottom <= b.field.top + 0.5 || b.field.bottom <= a.field.top + 0.5
      expect(apart, `${a.name} and ${b.name} overlap`).toBe(true)
    }
  }
  if (r.filterLabel !== null) {
    // Filter's label above its editor, both from the line's first label's left.
    const first = present(r.fields[0]).label.left
    expect(Math.abs(present(r.editor).left - first), 'editor left to the first label').toBeLessThanOrEqual(0.75)
    expect(Math.abs(r.filterLabel.left - first), 'Filter label left to the first label').toBeLessThanOrEqual(0.75)
    expect(r.filterLabel.bottom).toBeLessThanOrEqual(present(r.editor).top + 0.5)
    const f = await textInk(page, panel.locator('.view-panel-row--filter > .view-panel-label'), 'F')
    expect(Math.abs(f.left - first)).toBeLessThanOrEqual(2)
  }
  if (SHOTS !== undefined) {
    mkdirSync(SHOTS, { recursive: true })
    const b = r.panel
    await page.screenshot({ path: join(SHOTS, `${shot}.png`), clip: { x: Math.max(0, b.left - 12), y: Math.max(0, b.top - 12), width: b.right - b.left + 24, height: b.bottom - b.top + 24 }, scale: 'device' })
  }
  return { gaps, r }
}

const setTheme = (page: Page, t: string) => page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, t)

test('the View panel on a page: one line of settings at one distance, the filter under its label from the left edge', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  try {
    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(1280, 820) })
    await page.waitForTimeout(400)
    await gotoSection(page, 'Notebook')
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme)
      await openView(page, 'Recipes')
      const { gaps, r } = await check(page, ['Sort', 'Group', 'Show', 'Completed', 'Layout', 'Numbers'], `page-${theme}-wide`)
      // Show on the first line, with Sort and Group.
      expect(Math.abs(present(r.fields[2]).field.top - present(r.fields[0]).field.top)).toBeLessThanOrEqual(1)
      console.log(`page ${theme} wide gaps`, JSON.stringify(gaps), 'editor-left minus first-label-left', (present(r.editor).left - present(r.fields[0]).label.left).toFixed(2))
      await page.keyboard.press('Escape')
    }

    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(700, 820) })
    await page.waitForTimeout(400)
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme)
      await openView(page, 'Recipes')
      const { gaps } = await check(page, ['Sort', 'Group', 'Show', 'Completed', 'Layout', 'Numbers'], `page-${theme}-narrow`)
      console.log(`page ${theme} narrow gaps`, JSON.stringify(gaps))
      await page.keyboard.press('Escape')
    }
  } finally {
    await page.evaluate((t) => { if (t === null) document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t) }, before).catch(() => {})
    await ws.close()
  }
})

test("the View options in line under a page's title: the same layout, at one distance, both themes", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  try {
    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(1280, 820) })
    await page.waitForTimeout(400)
    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^Recipes$/ }).first().locator('xpath=ancestor::*[contains(@class,"outline-item-row")][1]').locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Recipes'])
    await page.waitForTimeout(400)
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme)
      await page.locator('.hoist-title-wrapper').hover()
      await page.locator('.hoist-title-wrapper .page-view-button').click()
      await expect(page.locator('.page-view-options .view-panel')).toBeVisible()
      await page.waitForTimeout(400)
      await check(page, ['Sort', 'Group', 'Show', 'Completed', 'Layout', 'Numbers'], `inline-${theme}`)
      await page.locator('.hoist-title-wrapper .page-view-button').click()
      await expect(page.locator('.page-view-options')).toHaveCount(0)
    }
  } finally {
    await page.evaluate((t) => { if (t === null) document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t) }, before).catch(() => {})
    await ws.close()
  }
})

test("the View panel on a search node: Sort, Group, Show and Paths on one line at one distance", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(1280, 820) })
    await page.waitForTimeout(400)
    await gotoSection(page, 'Notebook')
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme)
      await openView(page, 'Cities')
      const { gaps, r } = await check(page, ['Sort', 'Group', 'Show', 'Paths', 'Layout', 'Numbers'], `search-${theme}-wide`)
      expect(r.filterLabel).toBeNull()
      expect(Math.abs(present(r.fields[2]).field.top - present(r.fields[0]).field.top)).toBeLessThanOrEqual(1)
      console.log(`search ${theme} wide gaps`, JSON.stringify(gaps))
      await page.keyboard.press('Escape')
    }
    await ws.app.evaluate(({ BrowserWindow }) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(BrowserWindow.getAllWindows()[0]).setContentSize(700, 820) })
    await page.waitForTimeout(400)
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme)
      await openView(page, 'Cities')
      const { gaps } = await check(page, ['Sort', 'Group', 'Show', 'Paths', 'Layout', 'Numbers'], `search-${theme}-narrow`)
      console.log(`search ${theme} narrow gaps`, JSON.stringify(gaps))
      await page.keyboard.press('Escape')
    }
  } finally {
    await ws.close()
  }
})
