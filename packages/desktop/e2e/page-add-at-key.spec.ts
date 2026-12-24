// A row made at a page's end lands at the key (backlog #1885): a click on the
// page's + row, a letter typed on the + row of an empty page, and a letter
// typed with nothing focused show the new row and the caret in it in the
// first frame after the click or the key, and send `apply_outline_edit`
// alone, as Enter does (`lastChildEdit` in @aleph/shared). What a row made
// under the page takes is read ahead as the pointer comes to the + row, as
// the caret comes to it, or as the caret settles in one of the page's rows
// (`made_under`): on a page of 20 rows, on one of 1,200 held in part by
// window (EA10), and on a page whose tag gives its rows a tag, which the new
// row shows with the box that tag gives it.

import { expect, test, type Locator, type Page } from '@playwright/test'
import { present } from '@aleph/shared'
import { gotoSection, invokedCalls, launchWith, tapInvokes, type Workspace } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const rowId = (i: number) => `a1885000-0000-4000-a000-${String(i).padStart(12, '0')}`
const PAGE = 'a1885000-0000-4000-b000-000000000001'
/** The main process's own way for a row made at the page's end: it means the row missed its key. */
const SLOW_WAY = 'create_block'

const head = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`

/** Home with a link to a page of `n` rows, the page carrying `tags` (`:meeting:`) when given. */
function source(n: number, tags = ''): string {
  let out = `${head}*** See [[id:${PAGE}][The page]]\n${drawer(rowId(0))}*** The page${tags === '' ? '' : ` ${tags}`}\n${drawer(PAGE)}`
  for (let i = 1; i <= n; i++) out += `**** Row ${i}\n${drawer(rowId(i))}`
  return out
}

/** A #meeting's rows take #action, which makes them tasks. */
const MEETING_TAGS = `** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** meeting
:PROPERTIES:
:ID: a1885000-0000-4000-c000-000000000001
:CREATED: [2026-12-24 Thu 09:00]
:CHILDREN: action
:END:
*** action
:PROPERTIES:
:ID: a1885000-0000-4000-c000-000000000002
:CREATED: [2026-12-24 Thu 09:00]
:TASK: on
:END:
`

declare global {
  interface Window {
    __pageAddFirst: string[] | null
    __pageAddRead: () => string[]
  }
}

const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const editor = (page: Page, text: string) => main(page).locator('.block-editor-input', { hasText: new RegExp(`^${text}$`) })
const addRow = (page: Page): Locator => main(page).locator('.outline-item-add-row').last()

/**
 * Runs in the page: the main outline's rows as indented lines, a task with
 * its box, each row with its tags, `[caret]` on the caret's row.
 */
function readPage(): string[] {
  const lines: string[] = []
  const pane = document.querySelector('.app-main:not(.app-main--side)')
  if (pane === null) return lines
  for (const row of pane.querySelectorAll<HTMLElement>('.outline-item-row[data-placement-id]')) {
    if (row.closest('.references-section, .outline-window-item.is-pinned-away') !== null) continue
    if (getComputedStyle(row).visibility === 'hidden') continue
    let depth = 0
    for (let el = row.parentElement; el; el = el.parentElement) if (el.classList.contains('outline-item-children')) depth++
    const text = (row.querySelector('.block-editor-input, .pill-widget')?.textContent ?? '').replace(/\u200B/g, '').trim()
    const box = row.querySelector('.task-checkbox')
    const mark = box === null ? '' : box.classList.contains('is-done') ? '[done]' : '[todo]'
    const tags = [...row.querySelectorAll('.block-tag-name')].map((t) => `#${t.textContent}`)
    const caret = row.contains(document.activeElement) ? '[caret]' : ''
    lines.push('  '.repeat(depth) + [mark, text, ...tags, caret].filter((part) => part !== '').join(' '))
  }
  return lines
}

/** The index of the line whose text is `text`, its marks aside; -1 when no line shows it. */
const lineOf = (lines: string[], text: string) => lines.findIndex((line) => line.trim().replace(/ \[caret\]$/, '') === text)
/** The lines from `text`'s to the end, unindented: what a row made at the page's end changes. */
const tail = (lines: string[], text: string) => {
  const at = lineOf(lines, text)
  return at < 0 ? [] : lines.slice(at).map((line) => line.trim())
}

/**
 * The page in the first frame after `act`'s first `event` (a click or a
 * key), read from a capture listener that waits for the frame, then 600 ms
 * later.
 */
async function firstFrameAndAfter(page: Page, event: 'click' | 'keydown', act: () => Promise<void>): Promise<{ first: string[]; after: string[] }> {
  await page.evaluate(`window.__pageAddRead = ${readPage.toString()}`)
  await page.evaluate((event) => {
    const w = window
    w.__pageAddFirst = null
    const on = () => {
      document.removeEventListener(event, on, true)
      requestAnimationFrame(() => {
        w.__pageAddFirst = w.__pageAddRead()
      })
    }
    document.addEventListener(event, on, true)
  }, event)
  await act()
  await expect.poll(() => page.evaluate(() => window.__pageAddFirst)).not.toBeNull()
  const first = present(await page.evaluate(() => window.__pageAddFirst))
  await page.waitForTimeout(600)
  return { first, after: await page.evaluate(readPage) }
}

/** The page scrolled to its end until its last row, `last`, shows. */
async function reachEnd(page: Page, last: string): Promise<void> {
  await expect
    .poll(
      async () => {
        await main(page).evaluate((el) => {
          el.scrollTo({ top: el.scrollHeight })
        })
        return editor(page, last).isVisible()
      },
      { timeout: 20_000 },
    )
    .toBe(true)
}

/** A workspace from `org`, the page opened from Home's link, its reads landed. */
async function withPage(org: string, fn: (page: Page, ws: Workspace) => Promise<void>): Promise<void> {
  const ws = await launchWith(org)
  try {
    await gotoSection(ws.page, 'Notebook')
    await ws.page.locator('.inline-link', { hasText: 'The page' }).click()
    await expect(main(ws.page).locator('.hoist-title')).toHaveText(['The page'])
    await ws.page.waitForTimeout(500)
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** The pointer rests on the page's + row long enough for what a row made there takes to be read. */
async function hoverAdd(page: Page): Promise<void> {
  await addRow(page).hover()
  await page.waitForTimeout(250)
}

/** The channels of the calls recorded since `tapInvokes(…, 'calls', …)`. */
const channels = async (ws: Workspace) => (await invokedCalls(ws.app, 'calls')).map((call) => call.channel)

for (const n of [20, 1_200]) {
  test(`a click on the + row makes the page's last row and puts the caret in it in the first frame (${n} rows)`, async () => {
    await withPage(source(n), async (page, ws) => {
      await reachEnd(page, `Row ${n}`)
      await hoverAdd(page)
      await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', SLOW_WAY] })
      const { first, after } = await firstFrameAndAfter(page, 'click', () => addRow(page).click())
      expect(tail(first, `Row ${n}`)).toEqual([`Row ${n}`, '[caret]'])
      expect(tail(after, `Row ${n}`)).toEqual(tail(first, `Row ${n}`))
      expect(await channels(ws)).toEqual(['apply_outline_edit'])
    })
  })
}

test('a click on the + row of a page whose tag gives its rows a tag makes the row with that tag and its box in the first frame', async () => {
  await withPage(source(2, ':meeting:') + MEETING_TAGS, async (page, ws) => {
    await hoverAdd(page)
    await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', SLOW_WAY] })
    const { first, after } = await firstFrameAndAfter(page, 'click', () => addRow(page).click())
    expect(tail(first, 'Row 2')).toEqual(['Row 2', '[todo] #action [caret]'])
    expect(tail(after, 'Row 2')).toEqual(tail(first, 'Row 2'))
    expect(await channels(ws)).toEqual(['apply_outline_edit'])
  })
})

test('a letter typed on the + row of an empty page makes its first row with the caret in it in the first frame, the letter after', async () => {
  await withPage(source(0), async (page, ws) => {
    // From the title, ↓ goes to the + row, which takes the first letter.
    await main(page).locator('.hoist-title').click()
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowDown')
    await expect(addRow(page)).toBeFocused()
    await page.waitForTimeout(250)
    await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', SLOW_WAY] })
    const { first, after } = await firstFrameAndAfter(page, 'keydown', () => page.keyboard.press('x'))
    expect(first).toEqual(['[caret]'])
    expect(after).toEqual(['x [caret]'])
    expect(await channels(ws)).toEqual(['apply_outline_edit'])
  })
})

test("a letter typed with nothing focused makes the page's last row with the caret in it in the first frame, the letter after", async () => {
  await withPage(source(3), async (page, ws) => {
    // The caret settles in a row of the page, then leaves for the page's empty space.
    await editor(page, 'Row 3').click()
    await page.waitForTimeout(250)
    await page.mouse.click(1200, 900)
    await page.waitForTimeout(200)
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true)
    await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', SLOW_WAY] })
    const { first, after } = await firstFrameAndAfter(page, 'keydown', () => page.keyboard.press('y'))
    expect(tail(first, 'Row 3')).toEqual(['Row 3', '[caret]'])
    expect(tail(after, 'Row 3')).toEqual(['Row 3', 'y [caret]'])
    expect(await channels(ws)).toEqual(['apply_outline_edit'])
  })
})
