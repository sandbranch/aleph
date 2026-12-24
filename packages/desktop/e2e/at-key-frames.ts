// What the specs of a row gesture at its key share (at-key.spec.ts,
// delete-key-at-key.spec.ts): the outline read in the first animation frame
// after a key or a click, and again once the main process's answer has
// landed, and the workspaces those cases open.

import { expect, type Locator } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, type Workspace } from './workspace.js'
import { exactly } from './rows.js'
import { madeAt } from '../test-support/org-headings.js'

export const STAMP = '[2026-10-26 Mon 09:00]'
export const { drawer } = madeAt(STAMP)

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
*** Bravo
**** b1
**** b2
*** Charlie
*** Delta
*** Echo
*** TODO Foxtrot
`

/** Runs in the page: the open outline as indented lines, a task with its box. */
export function readOutline(): string[] {
  const lines: string[] = []
  for (const row of document.querySelectorAll<HTMLElement>('.outline-item-row[data-placement-id]')) {
    if (getComputedStyle(row).visibility === 'hidden') continue
    let depth = 0
    for (let el = row.parentElement; el; el = el.parentElement) if (el.classList.contains('outline-item-children')) depth++
    const editor = row.querySelector('.block-editor-input, .pill-widget')
    const box = row.querySelector('.task-checkbox')
    const mark = box === null ? '' : box.classList.contains('is-done') ? '[done] ' : '[todo] '
    lines.push('  '.repeat(depth) + mark + (editor?.textContent ?? '').replace(/\u200B/g, ''))
  }
  return lines
}

/**
 * Runs in the page: the page's outline as `readOutline` reads it, the row whose editor holds the caret
 * marked with where the caret stands in its text, ` [caret 3 of 7]`, and a pill that has focus marked
 * with its slot, ` [pill caretRight]`. The hoisted title holding the caret comes first, `title Bravo [caret 5 of 5]`.
 */
export function readCaret(): string[] {
  const lines: string[] = []
  const sel = window.getSelection()
  const caretIn = (el: Element, text: string): string => {
    if (el !== document.activeElement || sel === null || sel.rangeCount === 0 || sel.focusNode === null) return ''
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(sel.focusNode, sel.focusOffset)
    return ` [caret ${String(before.toString().replace(/\u200B/g, '').length)} of ${String(text.length)}]`
  }
  const active = document.activeElement
  if (active instanceof HTMLElement && active.dataset.titleRow !== undefined) {
    const text = active.textContent.replace(/\u200B/g, '')
    lines.push(`title ${text}${caretIn(active, text)}`)
  }
  for (const row of document.querySelectorAll<HTMLElement>('.app-main .outline-item-row[data-placement-id]')) {
    if (getComputedStyle(row).visibility === 'hidden') continue
    let depth = 0
    for (let el = row.parentElement; el; el = el.parentElement) if (el.classList.contains('outline-item-children')) depth++
    const editor = row.querySelector<HTMLElement>('.block-editor-input, .pill-widget')
    const box = row.querySelector('.task-checkbox')
    const mark = box === null ? '' : box.classList.contains('is-done') ? '[done] ' : '[todo] '
    const text = (editor?.textContent ?? '').replace(/\u200B/g, '')
    const caret =
      editor === null ? '' : !editor.classList.contains('pill-widget') ? caretIn(editor, text) : editor === active ? ` [pill ${editor.dataset.slot ?? ''}]` : ''
    lines.push('  '.repeat(depth) + mark + text + caret)
  }
  return lines
}

/** A line `readCaret` marks as holding the caret or the focus. */
export const focusMark = (line: string) => line.includes('[caret') || line.includes('[pill')

/**
 * The outline in the first frame after an event of `type` (a key named
 * `key`, or a click), read from a capture listener that waits for the frame,
 * then the outline once the answer has landed. `act` makes the event.
 */
async function firstFrameAfterEvent(
  page: Page,
  event: { type: 'keydown' | 'click'; key: string | null },
  act: () => Promise<void>,
  read: () => string[],
): Promise<{ first: string[]; after: string[] }> {
  await page.evaluate(`window.__readOutline = ${read.toString()}`)
  await page.evaluate(({ type, key }) => {
    const w = window as unknown as { __first: string[] | null; __readOutline: () => string[] }
    w.__first = null
    const onEvent = (e: Event) => {
      if (key !== null && (e as KeyboardEvent).key !== key) return
      document.removeEventListener(type, onEvent, true)
      requestAnimationFrame(() => {
        w.__first = w.__readOutline()
      })
    }
    document.addEventListener(type, onEvent, true)
  }, event)
  await act()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __first: string[] | null }).__first)).not.toBeNull()
  const first = await page.evaluate(() => (window as unknown as { __first: string[] }).__first)
  await page.waitForTimeout(600)
  return { first, after: await page.evaluate(read) }
}

/**
 * The outline in the first frame after `key`, read from a capture listener
 * that waits for the frame, then the outline once the answer has landed.
 * `read` reads it (`readOutline`, or `readTagged` with each row's tags).
 */
export async function firstFrameAndAfter(page: Page, key: string, read: () => string[] = readOutline): Promise<{ first: string[]; after: string[] }> {
  return firstFrameAfterEvent(page, { type: 'keydown', key: key.split('+').at(-1) ?? key }, () => page.keyboard.press(key), read)
}

/** The outline in the first frame after a click on `target` (a menu's entry), and once the answer has landed. */
export async function firstFrameAndAfterClick(page: Page, target: Locator, read: () => string[] = readOutline): Promise<{ first: string[]; after: string[] }> {
  return firstFrameAfterEvent(page, { type: 'click', key: null }, () => target.click(), read)
}

export const editorOf = (page: Page, text: string) =>
  page
    .locator('.outline-item-row[data-placement-id]')
    .filter({ has: page.locator('.block-editor-input', { hasText: exactly(text) }) })
    .first()
    .locator('.block-editor-input')
    .first()

export async function caretAtEnd(page: Page, text: string) {
  await editorOf(page, text).click()
  await page.evaluate(() => {
    const inPage = <T>(v: T | null | undefined): T => {
      if (v === null || v === undefined) throw new Error('expected a value')
      return v
    }
    const el = document.activeElement as HTMLElement
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = inPage(window.getSelection())
    sel.removeAllRanges()
    sel.addRange(range)
  })
  // The caret settles: what the row's next gesture needs is read ahead.
  await page.waitForTimeout(250)
}

/** Backspace on the row reading `text`, emptied key by key from its end: the outline as `readCaret` reads it, in the first frame and after. */
export async function backspaceEmptied(page: Page, text: string) {
  await caretAtEnd(page, text)
  for (const key of Array.from(text, () => 'Backspace')) await page.keyboard.press(key)
  await page.waitForTimeout(400)
  return firstFrameAndAfter(page, 'Backspace', readCaret)
}

export async function withHome(fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launchWith(SOURCE)
  try {
    await gotoSection(ws.page, 'Notebook')
    await editorOf(ws.page, 'Bravo').click()
    await ws.page.keyboard.press('ControlOrMeta+ArrowDown')
    await ws.page.waitForTimeout(300)
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** A row's pill, drawn with no editor: a field's binding under Fields, or a clone. */
export const pillOf = (page: Page, text: string) =>
  page
    .locator('.app-main .outline-item-row[data-placement-id]')
    .filter({ has: page.locator('.pill-widget', { hasText: exactly(text) }) })
    .first()
    .locator('.pill-widget')
    .first()

// Pinned has two places in Home, so each row is its pill (decision 9).
const PINNED = 'pn000000-0000-4000-a000-000000000001'
/** Home with `row` between two places of Pinned: the first is the clone pill, drawn with no editor. */
const pillsAround = (row: string) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** [[id:${PINNED}][Pinned]]
${drawer('pn000000-0000-4000-a000-000000000011')}*** ${row}
*** [[id:${PINNED}][Pinned]]
${drawer('pn000000-0000-4000-a000-000000000012')}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Pinned
${drawer(PINNED)}`

export async function withPills(row: string, fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launchWith(pillsAround(row))
  try {
    await gotoSection(ws.page, 'Notebook')
    await expect(pillOf(ws.page, 'Pinned')).toBeVisible()
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}
