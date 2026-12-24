// Row gestures at the key on a long page (backlog #86,
// docs/plans/enter-at-key-on-long-pages.md). On a page of 400 rows, read
// whole, and one of 1,200, held in part by window (EA10), Enter, Backspace on
// an empty row, Tab, Shift+Tab, Cmd+Shift+↑ and the tick show their result in
// the first frame after the key, the caret in its row (Backspace's in the row
// above, backlog #1927), and send
// `apply_outline_edit` alone. A row Enter makes at the key reads no rows
// around it as the caret moves into it, and a page of 20 rows is the measure
// Enter is held to. An Enter right after the row takes a tag stays at the key
// after the caret has settled in more rows than a tag change reads again
// (`REREAD`, 16, in src/lib/child-tags.ts). On the page of 1,200 rows, Enter
// in row 100 with the view scrolled to the page's end makes the row right
// under row 100, on screen and in the files (backlog #1886): the window keeps
// the rows around the caret's row however far the view goes.

import { expect, test, type Page } from '@playwright/test'
import { present } from '@aleph/shared'
import { gotoSection, invokedCalls, launchWith, tapInvokes, workspaceText, type Workspace } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const rowId = (i: number) => `a8600000-0000-4000-a000-${String(i).padStart(12, '0')}`
const LONG = 'a8600000-0000-4000-b000-000000000001'
/** The main process's own ways for the gestures here: each one means the gesture missed its key. */
const SLOW_WAYS = ['create_block', 'move_placement', 'remove_placement', 'set_task_state', 'trash_block']

/** Home with a link to a page of `n` rows, the fourth from its end a task. */
function source(n: number): string {
  let out = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`
  out += `*** See [[id:${LONG}][The long page]]\n${drawer(rowId(0))}*** The long page\n${drawer(LONG)}`
  for (let i = 1; i <= n; i++) out += `**** ${i === n - 4 ? 'TODO ' : ''}Row ${i}\n${drawer(rowId(i))}`
  return out
}

declare global {
  interface Window {
    __longPageFirst: string[] | null
    __longPageRead: () => string[]
  }
}

const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const editor = (page: Page, text: string) => main(page).locator('.block-editor-input', { hasText: new RegExp(`^${text}$`) })

/** Runs in the page: the main outline's rows as indented lines, a task with its box, ` [caret]` on the caret's row. */
function readPage(): string[] {
  const lines: string[] = []
  const pane = document.querySelector('.app-main:not(.app-main--side)')
  if (pane === null) return lines
  for (const row of pane.querySelectorAll<HTMLElement>('.outline-item-row[data-placement-id]')) {
    if (row.closest('.references-section, .outline-window-item.is-pinned-away') !== null) continue
    if (getComputedStyle(row).visibility === 'hidden') continue
    let depth = 0
    for (let el = row.parentElement; el; el = el.parentElement) if (el.classList.contains('outline-item-children')) depth++
    const text = row.querySelector('.block-editor-input, .pill-widget')
    const box = row.querySelector('.task-checkbox')
    const mark = box === null ? '' : box.classList.contains('is-done') ? '[done] ' : '[todo] '
    const caret = row.contains(document.activeElement) ? ' [caret]' : ''
    lines.push('  '.repeat(depth) + mark + (text?.textContent ?? '').replace(/\u200B/g, '') + caret)
  }
  return lines
}

/** A line without its indent or its box: the row's text, with ` [caret]` on the caret's row. */
const shown = (line: string | undefined) => (line ?? '').trim().replace(/^\[(todo|done)\] /, '')
/** The index of the line showing `text`, its caret mark aside; -1 when no line shows it. */
const lineOf = (lines: string[], text: string) => lines.findIndex((line) => shown(line).replace(/ ?\[caret\]$/, '') === text)
/** The lines with the caret mark taken off. */
const bare = (lines: string[]) => lines.map((line) => line.replace(/ ?\[caret\]$/, ''))
/** Whether `lines` show the caret mark on the line of `text`. */
const caretOn = (lines: string[], text: string) => (lines[lineOf(lines, text)] ?? '').endsWith('[caret]')
/** How far a line is indented, in spaces. */
const indent = (line: string | undefined) => (line ?? '').length - (line ?? '').trimStart().length
/** The lines from two before `text`'s to three after it: what a gesture at that row changes. */
const near = (lines: string[], text: string) => {
  const at = lineOf(lines, text)
  return at < 0 ? [] : lines.slice(Math.max(0, at - 2), at + 4)
}

/** The page in the first frame after `key`, read from a capture listener that waits for the frame, then 600 ms later. */
async function firstFrameAndAfter(page: Page, key: string): Promise<{ first: string[]; after: string[] }> {
  await page.evaluate(`window.__longPageRead = ${readPage.toString()}`)
  await page.evaluate((key) => {
    const w = window
    w.__longPageFirst = null
    const name = key.split('+').at(-1)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== name) return
      document.removeEventListener('keydown', onKey, true)
      requestAnimationFrame(() => {
        w.__longPageFirst = w.__longPageRead()
      })
    }
    document.addEventListener('keydown', onKey, true)
  }, key)
  await page.keyboard.press(key)
  await expect.poll(() => page.evaluate(() => window.__longPageFirst)).not.toBeNull()
  const first = present(await page.evaluate(() => window.__longPageFirst))
  await page.waitForTimeout(600)
  return { first, after: await page.evaluate(readPage) }
}

/** `text`'s row mounted: the page scrolled to its end until its last row shows, then up 200 px at a time. */
async function reach(page: Page, text: string, n: number): Promise<void> {
  await expect
    .poll(
      async () => {
        await main(page).evaluate((el) => {
          el.scrollTo({ top: el.scrollHeight })
        })
        return editor(page, `Row ${n}`).isVisible()
      },
      { timeout: 20_000 },
    )
    .toBe(true)
  await expect
    .poll(
      async () => {
        if ((await editor(page, text).count()) > 0) return true
        await main(page).evaluate((el) => {
          el.scrollBy({ top: -200 })
        })
        return false
      },
      { timeout: 20_000 },
    )
    .toBe(true)
}

/** `text`'s row mounted in view: the page scrolled to its top until its first row shows, then down 400 px at a time. */
async function reachDown(page: Page, text: string): Promise<void> {
  await expect
    .poll(async () => {
      await main(page).evaluate((el) => {
        el.scrollTo({ top: 0 })
      })
      return lineOf(await page.evaluate(readPage), 'Row 1')
    })
    .toBeGreaterThanOrEqual(0)
  await expect
    .poll(
      async () => {
        if (lineOf(await page.evaluate(readPage), text) >= 0) return true
        await main(page).evaluate((el) => {
          el.scrollBy({ top: 400 })
        })
        return false
      },
      { timeout: 20_000, intervals: [150] },
    )
    .toBe(true)
}

/** The caret at the end of `text`'s row, left there `ms` so the read ahead answers (60 ms after the caret settles, src/hooks/useReadAhead.ts). */
async function caretSettledAtEnd(page: Page, text: string, ms = 250): Promise<void> {
  const row = editor(page, text)
  const box = present(await row.boundingBox())
  await row.click({ position: { x: box.width - 2, y: box.height / 2 } })
  await expect(row).toBeFocused()
  await page.waitForTimeout(ms)
}

/** A workspace with a page of `n` rows, opened from Home's link and scrolled to its end, its reads landed. */
async function withLongPage(n: number, fn: (page: Page, ws: Workspace) => Promise<void>): Promise<void> {
  const ws = await launchWith(source(n))
  try {
    await gotoSection(ws.page, 'Notebook')
    await ws.page.locator('.inline-link', { hasText: 'The long page' }).click()
    await expect(main(ws.page).locator('.hoist-title')).toHaveText(['The long page'])
    await expect(editor(ws.page, 'Row 1')).toBeVisible()
    await reach(ws.page, `Row ${n}`, n)
    await ws.page.waitForTimeout(500)
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** The channels of the calls recorded since `tapInvokes(…, 'calls', …)`. */
const channels = async (ws: Workspace) => (await invokedCalls(ws.app, 'calls')).map((call) => call.channel)

for (const n of [20, 400, 1_200]) {
  test(`Enter at the end of the last row makes the row and moves the caret into it in the first frame, reading nothing around it (${n} rows)`, async () => {
    await withLongPage(n, async (page, ws) => {
      await reach(page, `Row ${n}`, n)
      await caretSettledAtEnd(page, `Row ${n}`)
      await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', ...SLOW_WAYS, 'read_children_windows'] })
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = lineOf(first, `Row ${n}`)
      expect([shown(first[at]), shown(first[at + 1])]).toEqual([`Row ${n}`, '[caret]'])
      expect(near(after, `Row ${n}`)).toEqual(near(first, `Row ${n}`))
      const calls = await invokedCalls(ws.app, 'calls')
      expect(calls.map((call) => call.channel).filter((channel) => channel !== 'read_children_windows')).toEqual(['apply_outline_edit'])
      const made = await page.evaluate(() => document.activeElement?.closest<HTMLElement>('.outline-item-row')?.dataset.rowBlockId ?? null)
      expect(made).not.toBeNull()
      expect(calls.filter((call) => call.channel === 'read_children_windows' && JSON.stringify(call.args).includes(`"around":"${String(made)}"`))).toEqual([])
    })
  })
}

for (const n of [400, 1_200]) {
  test(`Enter between two rows, Backspace on the empty row, Tab, Shift+Tab, Cmd+Shift+↑ and the tick land at the key (${n} rows)`, async () => {
    await withLongPage(n, async (page, ws) => {
      const row = (i: number) => `Row ${n - i}`
      await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', ...SLOW_WAYS] })

      await reach(page, row(10), n)
      await caretSettledAtEnd(page, row(10))
      const enter = await firstFrameAndAfter(page, 'Enter')
      const e = lineOf(enter.first, row(10))
      expect([shown(enter.first[e]), shown(enter.first[e + 1]), shown(enter.first[e + 2])]).toEqual([row(10), '[caret]', row(9)])
      expect(bare(near(enter.after, row(10)))).toEqual(bare(near(enter.first, row(10))))

      const gone = await firstFrameAndAfter(page, 'Backspace')
      expect(gone.first.some((line) => shown(line) === '' || shown(line) === '[caret]')).toBe(false)
      expect(shown(gone.first[lineOf(gone.first, row(10)) + 1])).toBe(row(9))
      // The caret is in the row above in the same frame, and stays there (#1927).
      expect(caretOn(gone.first, row(10))).toBe(true)
      expect(near(gone.after, row(10))).toEqual(near(gone.first, row(10)))

      await reach(page, row(8), n)
      await caretSettledAtEnd(page, row(8))
      const tab = await firstFrameAndAfter(page, 'Tab')
      expect(indent(tab.first[lineOf(tab.first, row(8))])).toBe(indent(tab.first[lineOf(tab.first, row(9))]) + 2)
      expect(bare(near(tab.after, row(8)))).toEqual(bare(near(tab.first, row(8))))
      expect(caretOn(tab.after, row(8))).toBe(true)
      await page.waitForTimeout(250)
      const back = await firstFrameAndAfter(page, 'Shift+Tab')
      expect(indent(back.first[lineOf(back.first, row(8))])).toBe(indent(back.first[lineOf(back.first, row(9))]))
      expect(bare(near(back.after, row(8)))).toEqual(bare(near(back.first, row(8))))
      expect(caretOn(back.after, row(8))).toBe(true)

      await reach(page, row(6), n)
      await caretSettledAtEnd(page, row(6))
      const up = await firstFrameAndAfter(page, 'ControlOrMeta+Shift+ArrowUp')
      expect(lineOf(up.first, row(6))).toBe(lineOf(up.first, row(7)) - 1)
      expect(bare(near(up.after, row(6)))).toEqual(bare(near(up.first, row(6))))
      expect(caretOn(up.after, row(6))).toBe(true)

      await reach(page, row(4), n)
      await caretSettledAtEnd(page, row(4))
      const tick = await firstFrameAndAfter(page, 'ControlOrMeta+Enter')
      expect(tick.first[lineOf(tick.first, row(4))]).toMatch(/\[done\] /)
      expect(bare(near(tick.after, row(4)))).toEqual(bare(near(tick.first, row(4))))
      expect(caretOn(tick.after, row(4))).toBe(true)

      expect(new Set(await channels(ws))).toEqual(new Set(['apply_outline_edit']))
    })
  })
}

for (const n of [400, 1_200]) {
  test(`Enter right after the row takes a tag lands at the key after the caret has settled in 17 rows (${n} rows)`, async () => {
    await withLongPage(n, async (page, ws) => {
      // One more row than a tag change reads again (`REREAD`, 16,
      // src/lib/child-tags.ts), each settled in after the page's own read.
      for (let i = n - 17; i < n; i++) {
        await reach(page, `Row ${i}`, n)
        await caretSettledAtEnd(page, `Row ${i}`, 150)
      }
      await reach(page, `Row ${n}`, n)
      await caretSettledAtEnd(page, `Row ${n}`)
      // A tag made and put on the row: every read is forgotten, and the
      // caret's row and its page are read again.
      await page.keyboard.type(' #ide', { delay: 40 })
      await page.waitForTimeout(300)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(800)
      await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', ...SLOW_WAYS] })
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = lineOf(first, `Row ${n}`)
      expect([shown(first[at]), shown(first[at + 1])]).toEqual([`Row ${n}`, '[caret]'])
      expect(near(after, `Row ${n}`)).toEqual(near(first, `Row ${n}`))
      expect(await channels(ws)).toEqual(['apply_outline_edit'])
    })
  })
}

test('Enter at the end of row 100, the view scrolled to the page’s end, makes the row right under row 100, on screen and in the files (1,200 rows)', async () => {
  const n = 1_200
  await withLongPage(n, async (page, ws) => {
    await reachDown(page, 'Row 100')
    await caretSettledAtEnd(page, 'Row 100')
    // The view goes to the page's end, the caret left in row 100.
    await expect
      .poll(
        async () => {
          await main(page).evaluate((el) => {
            el.scrollTo({ top: el.scrollHeight })
          })
          return editor(page, `Row ${n}`).isVisible()
        },
        { timeout: 20_000 },
      )
      .toBe(true)
    await page.waitForTimeout(800)
    await expect(editor(page, 'Row 100')).toBeFocused()
    await tapInvokes(ws.app, 'calls', { record: ['apply_outline_edit', ...SLOW_WAYS] })
    await page.keyboard.press('Enter')
    await page.waitForTimeout(800)
    const made = present(await page.evaluate(() => document.activeElement?.closest<HTMLElement>('.outline-item-row')?.dataset.rowBlockId ?? null))
    // On screen: the view back at the caret, the empty row between rows 100 and 101.
    await expect
      .poll(async () => near(await page.evaluate(readPage), 'Row 100').map(shown))
      .toEqual(['Row 98', 'Row 99', 'Row 100', '[caret]', 'Row 101', 'Row 102'])
    // In the files: the row's heading right after row 100's.
    const idsNear = () => {
      const ids = [...workspaceText(ws.dir).matchAll(/:ID: +(\S+)/g)].map((m) => m[1])
      const at = ids.indexOf(rowId(100))
      return ids.slice(at - 1, at + 3)
    }
    await expect.poll(idsNear, { timeout: 10_000 }).toEqual([rowId(99), rowId(100), made, rowId(101)])
    // At the key: the window holds the rows around the caret's row.
    expect(await channels(ws)).toEqual(['apply_outline_edit'])
  })
})
