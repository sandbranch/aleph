// Cmd+Shift+Backspace and the row menu's Delete take a row nothing else
// holds at the key (#1951): the first frame after the key or the click shows
// the row gone and the caret on the stop above, as ↑ finds it, at its end.
// That stop is the row above's text, a pill row's right slot, or the title of
// a hoisted node, as Backspace on an empty row lands it (#1941). The caret
// went up a frame after the main process's answer, and only to a row with an
// editor, so a pill or the title above waited for the focus keeper.
//
// A row with rows under it goes at the key with them, on a short page and on a
// page of 1,200 rows, and its undo brings it back with its rows in the undo's
// first frame (#1958). Both waited for the main process. A row under it typed
// into just before comes back with every letter in that frame too (#1967),
// where its list still held the text from before the typing's save. A row
// with a clone under it still waits for the main process's delete. A formula
// row comes back from its stored form, its decimal comma kept, in the first
// frame (#1987).

import { expect, test, type Page } from '@playwright/test'
import { caretAtEnd, drawer, firstFrameAndAfter, firstFrameAndAfterClick, focusMark, editorOf, readCaret, withHome, withPills } from './at-key-frames.js'
import { gotoSection, invokedCalls, launchWith, tapInvokes, type Workspace } from './workspace.js'

const DELETE_KEY = 'ControlOrMeta+Shift+Backspace'
const UNDO_KEY = 'ControlOrMeta+z'
/** The calls a delete and its undo make: the edit at the key, or the main process's own ways. */
const DELETE_WAYS = ['apply_outline_edit', 'delete_rendering', 'trash_block', 'restore_block']

/** The rows' texts in a `readCaret` read, the caret's and the focus's marks left out. */
const texts = (lines: string[]) => lines.map((l) => l.replace(/ \[(caret \d+ of \d+|pill \w*)\]$/, '').trim())
/** The lines from the one reading `text` to the `n` after it, the marks left out and each indented from the first. */
const from = (lines: string[], text: string, n: number) => {
  const bare = lines.map((l) => l.replace(/ \[(caret \d+ of \d+|pill \w*)\]$/, ''))
  const at = bare.findIndex((l) => l.trim() === text)
  const pad = at < 0 ? 0 : (bare[at] ?? '').length - (bare[at] ?? '').trimStart().length
  return at < 0 ? [] : bare.slice(at, at + n + 1).map((l) => l.slice(pad))
}

test.describe('a row deleted at its key', () => {
  test('Cmd+Shift+Backspace takes the row, the caret at the end of the row above in the same frame', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Delta')
      const gone = await firstFrameAndAfter(page, DELETE_KEY, readCaret)
      expect(texts(gone.first)).not.toContain('Delta')
      expect(gone.first.filter(focusMark)).toEqual(['Charlie [caret 7 of 7]'])
      expect(gone.after).toEqual(gone.first)
    })
  })

  test('Cmd+Shift+Backspace under a pill takes the row, the pill at its right slot in the same frame', async () => {
    await withPills('Alpha', async (page) => {
      await caretAtEnd(page, 'Alpha')
      const gone = await firstFrameAndAfter(page, DELETE_KEY, readCaret)
      expect(texts(gone.first)).not.toContain('Alpha')
      expect(gone.first.filter(focusMark)).toEqual(['Pinned [pill caretRight]'])
      expect(gone.after).toEqual(gone.first)
    })
  })

  test('Cmd+Shift+Backspace on the first row under the title takes the row, the title at its end in the same frame', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Bravo')
      await page.keyboard.press('ControlOrMeta+.')
      await expect(page.locator('.hoist-title')).toHaveText(['Bravo'])
      await caretAtEnd(page, 'b1')
      const gone = await firstFrameAndAfter(page, DELETE_KEY, readCaret)
      expect(texts(gone.first)).not.toContain('b1')
      expect(gone.first.filter(focusMark)).toEqual(['title Bravo [caret 5 of 5]'])
      expect(gone.after).toEqual(gone.first)
    })
  })

  test("the row menu's Delete takes the row, the caret at the end of the row above in the same frame", async () => {
    await withHome(async (page) => {
      await editorOf(page, 'Delta').click({ button: 'right' })
      await expect(page.locator('.block-context-menu')).toBeVisible()
      const gone = await firstFrameAndAfterClick(page, page.locator('.block-context-menu-item', { hasText: 'Delete block' }), readCaret)
      expect(texts(gone.first)).not.toContain('Delta')
      expect(gone.first.filter(focusMark)).toEqual(['Charlie [caret 7 of 7]'])
      expect(gone.after).toEqual(gone.first)
    })
  })
})

/** The calls recorded since `tapInvokes(…, 'calls', …)`, by channel, each once. */
const channels = async (ws: Workspace) => new Set((await invokedCalls(ws.app, 'calls')).map((call) => call.channel))

test.describe('a row with rows deleted at its key', () => {
  test('Cmd+Shift+Backspace takes the row with its rows, and the undo brings them back, each in its first frame', async () => {
    await withHome(async (page, ws) => {
      await caretAtEnd(page, 'Bravo')
      await tapInvokes(ws.app, 'calls', { record: DELETE_WAYS })
      const gone = await firstFrameAndAfter(page, DELETE_KEY, readCaret)
      expect(from(gone.first, 'Alpha', 1)).toEqual(['Alpha', 'Charlie'])
      expect(texts(gone.first).filter((t) => t === 'b1' || t === 'b2')).toEqual([])
      expect(gone.first.filter(focusMark)).toEqual(['Alpha [caret 5 of 5]'])
      expect(gone.after).toEqual(gone.first)
      const back = await firstFrameAndAfter(page, UNDO_KEY, readCaret)
      expect(from(back.first, 'Alpha', 4)).toEqual(['Alpha', 'Bravo', '  b1', '  b2', 'Charlie'])
      expect(texts(back.after)).toEqual(texts(back.first))
      expect(await channels(ws)).toEqual(new Set(['apply_outline_edit']))
    })
  })

  test("the row menu's Delete takes the row with its rows, and the undo brings them back, each in its first frame", async () => {
    await withHome(async (page, ws) => {
      await editorOf(page, 'Bravo').click({ button: 'right' })
      await expect(page.locator('.block-context-menu')).toBeVisible()
      await tapInvokes(ws.app, 'calls', { record: DELETE_WAYS })
      const gone = await firstFrameAndAfterClick(page, page.locator('.block-context-menu-item', { hasText: 'Delete block' }), readCaret)
      expect(from(gone.first, 'Alpha', 1)).toEqual(['Alpha', 'Charlie'])
      expect(texts(gone.first).filter((t) => t === 'b1' || t === 'b2')).toEqual([])
      expect(gone.first.filter(focusMark)).toEqual(['Alpha [caret 5 of 5]'])
      expect(gone.after).toEqual(gone.first)
      const back = await firstFrameAndAfter(page, UNDO_KEY, readCaret)
      expect(from(back.first, 'Alpha', 4)).toEqual(['Alpha', 'Bravo', '  b1', '  b2', 'Charlie'])
      expect(texts(back.after)).toEqual(texts(back.first))
      expect(await channels(ws)).toEqual(new Set(['apply_outline_edit']))
    })
  })

  test('a row typed into just before its parent goes at the key comes back with every letter, in the undo’s first frame and after', async () => {
    await withHome(async (page, ws) => {
      await caretAtEnd(page, 'b1')
      // The row and the lists read again after the typing's save come late,
      // as on a busy Mac: the window still holds the row's text from before
      // when the key comes.
      await tapInvokes(ws.app, 'calls', { record: DELETE_WAYS, delay: { channels: ['get_child_under', 'get_children', 'read_children_windows'], ms: 250 } })
      await page.keyboard.type(' typed')
      await page.keyboard.press('ArrowUp')
      const gone = await firstFrameAndAfter(page, DELETE_KEY, readCaret)
      expect(from(gone.first, 'Alpha', 1)).toEqual(['Alpha', 'Charlie'])
      const back = await firstFrameAndAfter(page, UNDO_KEY, readCaret)
      expect({ first: from(back.first, 'Alpha', 4), after: from(back.after, 'Alpha', 4) }).toEqual({
        first: ['Alpha', 'Bravo', '  b1 typed', '  b2', 'Charlie'],
        after: ['Alpha', 'Bravo', '  b1 typed', '  b2', 'Charlie'],
      })
      expect(await channels(ws)).toEqual(new Set(['apply_outline_edit']))
    })
  })

  test('a formula row typed into just before it goes at the key comes back with its decimal comma, in the undo’s first frame and after', async () => {
    const ws = await launchWith(FORMULA_ROW)
    try {
      await gotoSection(ws.page, 'Notebook')
      // A decimal comma: a number the editor holds as typed, taken for the
      // stored form, draws its comma as the separator between arguments.
      await ws.page.evaluate(() => window.aleph.setWorkspaceSettings({ numbers: { decimalMark: ',', separator: ';' } }))
      await ws.page.locator(`.app-main .outline-item-row[data-row-block-id="${TOTAL}"] .formula-rest`).click()
      await ws.page.keyboard.press('End')
      await tapInvokes(ws.app, 'calls', { record: DELETE_WAYS })
      await ws.page.keyboard.type('+1,5')
      const gone = await firstFrameAndAfter(ws.page, DELETE_KEY, readCaret)
      expect(texts(gone.first)).toEqual(['Alpha', 'Charlie'])
      const back = await firstFrameAndAfter(ws.page, UNDO_KEY, readCaret)
      expect({ first: texts(back.first), after: texts(back.after) }).toEqual({
        first: ['Alpha', '=SUM(1;2)+1,5', 'Charlie'],
        after: ['Alpha', '=SUM(1;2)+1,5', 'Charlie'],
      })
      expect(await channels(ws)).toEqual(new Set(['apply_outline_edit']))
    } finally {
      await ws.close()
    }
  })

  for (const by of ['key', 'menu'] as const) {
    test(`on a page of 1,200 rows, ${by === 'key' ? 'Cmd+Shift+Backspace' : "the row menu's Delete"} takes the row with its rows, and the undo brings them back, each in its first frame`, async () => {
      await withLongPage(async (page, ws) => {
        await editorOf(page, 'Row 1195').click()
        await page.keyboard.press('ControlOrMeta+ArrowDown')
        await expect(editorOf(page, 'Sub two')).toBeVisible()
        await caretAtEnd(page, 'Row 1195')
        if (by === 'menu') {
          await editorOf(page, 'Row 1195').click({ button: 'right' })
          await expect(page.locator('.block-context-menu')).toBeVisible()
        }
        await tapInvokes(ws.app, 'calls', { record: DELETE_WAYS })
        const gone =
          by === 'key'
            ? await firstFrameAndAfter(page, DELETE_KEY, readCaret)
            : await firstFrameAndAfterClick(page, page.locator('.block-context-menu-item', { hasText: 'Delete block' }), readCaret)
        expect(from(gone.first, 'Row 1194', 1)).toEqual(['Row 1194', 'Row 1196'])
        expect(texts(gone.first).filter((t) => t.startsWith('Sub '))).toEqual([])
        expect(gone.first.filter(focusMark)).toEqual([expect.stringMatching(/Row 1194 \[caret 8 of 8\]$/)])
        expect(from(gone.after, 'Row 1194', 1)).toEqual(['Row 1194', 'Row 1196'])
        const back = await firstFrameAndAfter(page, UNDO_KEY, readCaret)
        expect(from(back.first, 'Row 1194', 4)).toEqual(['Row 1194', 'Row 1195', '  Sub one', '  Sub two', 'Row 1196'])
        expect(from(back.after, 'Row 1194', 4)).toEqual(from(back.first, 'Row 1194', 4))
        expect(await channels(ws)).toEqual(new Set(['apply_outline_edit']))
      })
    })
  }

  test('a row with a clone under it waits for the main process’s delete', async () => {
    const ws = await launchWith(CLONE_UNDER)
    try {
      await gotoSection(ws.page, 'Notebook')
      await editorOf(ws.page, 'Bravo').click()
      await ws.page.keyboard.press('ControlOrMeta+ArrowDown')
      await expect(editorOf(ws.page, 'b2')).toBeVisible()
      await caretAtEnd(ws.page, 'Bravo')
      await tapInvokes(ws.app, 'calls', { record: DELETE_WAYS })
      await ws.page.keyboard.press(DELETE_KEY)
      await expect(editorOf(ws.page, 'Bravo')).toHaveCount(0)
      expect(await channels(ws)).toEqual(new Set(['delete_rendering']))
    } finally {
      await ws.close()
    }
  })
})

const TOTAL = 'c1987000-0000-4000-a000-000000000001'
const FORMULA_ROW = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
*** =SUM(1;2)
${drawer(TOTAL, ':KIND: formula\n')}*** Charlie
`

// Bravo's first row has a second place in Home, so it is a clone (decision 9).
const B1 = 'c1958000-0000-4000-a000-000000000001'
const CLONE_UNDER = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
*** Bravo
**** b1
${drawer(B1)}**** b2
*** Charlie
*** [[id:${B1}][b1]]
${drawer('c1958000-0000-4000-a000-000000000002')}`

/** Home with a link to a page of 1,200 rows, Row 1195 holding two rows. */
function longSource(): string {
  const id = (i: number) => `c1958000-0000-4000-b000-${String(i).padStart(12, '0')}`
  let out = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`
  out += `*** See [[id:${id(0)}][The long page]]\n${drawer(id(5000))}*** The long page\n${drawer(id(0))}`
  for (let i = 1; i <= 1_200; i++) {
    out += `**** Row ${i}\n${drawer(id(i))}`
    if (i === 1_195) out += `***** Sub one\n${drawer(id(3001))}***** Sub two\n${drawer(id(3002))}`
  }
  return out
}

const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')

/** The page of 1,200 rows, opened from Home's link and scrolled to its end, its reads landed. */
async function withLongPage(fn: (page: Page, ws: Workspace) => Promise<void>): Promise<void> {
  const ws = await launchWith(longSource())
  try {
    await gotoSection(ws.page, 'Notebook')
    await ws.page.locator('.inline-link', { hasText: 'The long page' }).click()
    await expect(main(ws.page).locator('.hoist-title')).toHaveText(['The long page'])
    await expect
      .poll(
        async () => {
          await main(ws.page).evaluate((el) => {
            el.scrollTo({ top: el.scrollHeight })
          })
          return editorOf(ws.page, 'Row 1200').isVisible()
        },
        { timeout: 20_000 },
      )
      .toBe(true)
    await ws.page.waitForTimeout(500)
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}
