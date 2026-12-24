// The Mac's text keys reach the text (2026-09-28).
//
// Cmd+Backspace deletes to the start of the line, and Cmd+Shift+Backspace
// deletes the row. ↑/↓ move a line at a time through a wrapped row, keeping
// the caret's x, and leave it from its first or last line. Shift+↑/↓ select
// text, then rows; Opt+↑/↓ go by paragraph, a row being one. On the Mac,
// Ctrl keeps its Emacs-style keys.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import type { Page } from 'playwright'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-09-28 Mon 09:00]'
const { drawer } = madeAt(STAMP)

const LONG = `Wrapped ${'words that run on '.repeat(24)}end`

const TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
*** Bravo
*** ${LONG}
*** Delta
`

const org = (dir: string) => workspaceText(dir)

const text = (page: Page, start: string) =>
  page.locator('.block-editor-input', { hasText: new RegExp(`^${start}`) }).first()

/** The focused editor's text, the caret's offset, and its line among the editor's lines. */
async function caret(page: Page) {
  return page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const el = document.activeElement as HTMLElement
    const sel = inPage(window.getSelection())
    const pre = document.createRange()
    pre.selectNodeContents(el)
    pre.setEnd(inPage(sel.focusNode), sel.focusOffset)
    const all = document.createRange()
    all.selectNodeContents(el)
    const tops: number[] = []
    for (const r of all.getClientRects()) {
      if (r.height > 0 && !tops.some((t) => Math.abs(t - r.top) < 2)) tops.push(r.top)
    }
    tops.sort((a, b) => a - b)
    // Measured by the character after the caret: at a soft wrap, a collapsed
    // range reports the end of the line above.
    const node = inPage(sel.focusNode)
    const probe = document.createRange()
    if (node.nodeType === Node.TEXT_NODE && sel.focusOffset < (node as Text).length) {
      probe.setStart(node, sel.focusOffset)
      probe.setEnd(node, sel.focusOffset + 1)
    } else {
      probe.setStart(node, sel.focusOffset)
    }
    const box = probe.getClientRects()[0] ?? el.getBoundingClientRect()
    return {
      text: el.isContentEditable ? el.textContent : null,
      offset: pre.toString().length,
      line: tops.filter((t) => t <= box.top + 2).length - 1,
      lines: tops.length,
      x: box.left,
      selection: sel.toString(),
    }
  })
}

async function selectedRows(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.outline-item-row.is-selected .block-editor-input')]
      .map((el) => el.textContent.trim()),
  )
}

test('Cmd+Backspace deletes to the start of the line; Cmd+Shift+Backspace deletes the row', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Bravo').click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ControlOrMeta+Backspace')
    await expect(text(page, 'vo$')).toBeVisible()
    await expect.poll(() => org(ws.dir)).toContain('*** vo\n')

    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect(text(page, 'vo$')).toHaveCount(0)
    await expect.poll(() => org(ws.dir)).not.toContain('*** vo\n')
    await expect(text(page, 'Alpha$')).toBeVisible()
  } finally {
    await ws.close()
  }
})

// Filed 2026-10-24, from the Inbox: at the end of a wrapped row's first
// line, ↓ jumped to the row below. The end of a line and the start of the
// next are one place in the text, and measured by the character after it,
// the caret read as on the second line, the last of a two-line row.
const TWO = `Two lines ${'words that run on '.repeat(8)}end`

test("↓ at the end of a two-line row's first line goes to its second line, and ↑ from there leaves it", async () => {
  const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Above
*** ${TWO}
*** Below
`)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Two lines').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    expect((await caret(page)).lines).toBe(2)
    // Cmd+→: the caret at the end of the first line, where the second starts.
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await caret(page)).text).toBe(TWO)
    expect((await caret(page)).line).toBe(1)

    // Back at the first line's end, ↑ leaves the row: it is the first line.
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    expect((await caret(page)).text).toBe(TWO)
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => (await caret(page)).text).toBe('Above')
  } finally {
    await ws.close()
  }
})

test('Cmd+Backspace at the start of a row joins it to the row above', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Bravo').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+Backspace')
    await expect(text(page, 'AlphaBravo$')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('↑/↓ go through a wrapped row a line at a time and keep the x', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Bravo').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    // Keys pressed faster than a frame: each one moves on from where the
    // last left the caret, the landing on a new row included.
    await page.keyboard.press('ArrowDown')
    const top = await caret(page)
    expect(top.text).toBe(LONG)
    expect(top.line).toBe(0)
    expect(top.lines).toBeGreaterThan(2)

    for (let i = 1; i < top.lines; i++) {
      await page.keyboard.press('ArrowDown')
      const at = await caret(page)
      expect(at.text).toBe(LONG)
      expect(at.line).toBe(i)
    }
    await page.keyboard.press('ArrowDown')
    expect((await caret(page)).text).toBe('Delta')

    // From "D|elta", ↑ lands on the wrapped row's last line, above the caret.
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('ArrowRight')
    const from = await caret(page)
    await page.keyboard.press('ArrowUp')
    // The caret is placed a frame after focus, once the row is in view.
    await expect.poll(async () => (await caret(page)).line).toBe(top.lines - 1)
    const landed = await caret(page)
    expect(landed.text).toBe(LONG)
    expect(Math.abs(landed.x - from.x)).toBeLessThan(10)
  } finally {
    await ws.close()
  }
})

test('Shift+↑/↓ select the text, then rows', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Alpha').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('Shift+ArrowDown')
    expect((await caret(page)).selection).toBe('Alpha')
    expect(await selectedRows(page)).toEqual([])

    await page.keyboard.press('Shift+ArrowDown')
    expect(await selectedRows(page)).toEqual(['Alpha'])
    await page.keyboard.press('Shift+ArrowDown')
    expect(await selectedRows(page)).toEqual(['Alpha', 'Bravo'])
    await page.keyboard.press('Shift+ArrowUp')
    expect(await selectedRows(page)).toEqual(['Alpha'])

    // The selection holds the keyboard: focus is not handed back to a row.
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Shift+ArrowDown')
    expect(await selectedRows(page)).toEqual(['Alpha', 'Bravo', LONG])
  } finally {
    await ws.close()
  }
})

test('the caret going back into a row ends the row selection', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Alpha').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown')
    expect(await selectedRows(page)).toEqual(['Alpha', 'Bravo'])
    // The text the first press selected is gone with the hand-off.
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')

    // ↑ resumes on the row the selection started from, and ends it.
    await page.keyboard.press('ArrowUp')
    expect((await caret(page)).text).toBe('Alpha')
    expect(await selectedRows(page)).toEqual([])
    // So Backspace edits the text, and typing adds to it.
    await page.keyboard.press('Backspace')
    await page.keyboard.type('x')
    await expect(text(page, 'Alphx$')).toBeVisible()
    await expect(text(page, 'Bravo$')).toBeVisible()
  } finally {
    await ws.close()
  }
})

// Two selected rows show the rows' toolbar, which stands on the popovers'
// surface and owns no key. Read as a popover, it held ↑, ↓ and Enter from
// 2026-12-10 (backlog #1746).
test('with the rows toolbar over the selection, ↓ and Enter put the caret back too', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const select = async () => {
      await text(page, 'Alpha').click()
      await page.keyboard.press('ControlOrMeta+ArrowLeft')
      for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown')
      expect(await selectedRows(page)).toEqual(['Alpha', 'Bravo'])
      await expect(page.locator('.floating-toolbar')).toBeVisible()
    }
    const rows = await page.locator('.block-editor-input').count()
    for (const key of ['ArrowDown', 'Enter']) {
      await select()
      await page.keyboard.press(key)
      await expect.poll(() => caret(page)).toMatchObject({ text: 'Alpha' })
      expect(await selectedRows(page)).toEqual([])
      await expect(page.locator('.floating-toolbar')).toHaveCount(0)
    }
    // Enter put the caret back and made no row.
    await expect(page.locator('.block-editor-input')).toHaveCount(rows)
  } finally {
    await ws.close()
  }
})

// After a selection the mouse made, ↑ puts the caret in its top row and ↓ in
// its bottom row, since the row last typed in can be far away. A selection
// made from the keyboard goes back to the row it came from (backlog #1767).
test('after a mouse selection, ↑ lands in its top row and ↓ in its bottom row', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const dragAcross = async () => {
      // Last typed in the row below the drag, so the old target is far from it.
      await text(page, 'Delta').click()
      const a = await text(page, 'Alpha').boundingBox()
      const w = await text(page, 'Wrapped').boundingBox()
      if (a === null || w === null) throw new Error('rows not shown')
      await page.mouse.move(a.x + a.width - 4, a.y + a.height / 2)
      await page.mouse.down()
      await page.mouse.move(a.x + a.width - 30, w.y + w.height - 2, { steps: 10 })
      await page.mouse.up()
      expect(await selectedRows(page)).toHaveLength(3)
    }
    await dragAcross()
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => caret(page)).toMatchObject({ text: 'Alpha' })
    await expect.poll(() => selectedRows(page)).toEqual([])
    await dragAcross()
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => caret(page)).toMatchObject({ text: LONG })
    await expect.poll(() => selectedRows(page)).toEqual([])
  } finally {
    await ws.close()
  }
})

test('after a keyboard selection, ↑ still goes back to the row it came from', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Bravo').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown')
    expect(await selectedRows(page)).toHaveLength(2)
    await page.keyboard.press('ArrowUp')
    await expect.poll(() => caret(page)).toMatchObject({ text: 'Bravo' })
    expect(await selectedRows(page)).toEqual([])
  } finally {
    await ws.close()
  }
})

test('Opt+↑/↓ go by paragraph, a row being one', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Alpha').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    // A row reached is given its caret a frame after focus: poll.
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(() => caret(page)).toMatchObject({ text: 'Alpha', offset: 5 })
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(() => caret(page)).toMatchObject({ text: 'Bravo', offset: 5 })
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => caret(page)).toMatchObject({ text: 'Bravo', offset: 0 })
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => caret(page)).toMatchObject({ text: 'Alpha', offset: 0 })
  } finally {
    await ws.close()
  }
})

test('Ctrl keeps the Mac text keys: Ctrl+F moves the caret, Ctrl+K and Ctrl+Y cut and paste back', async () => {
  const ws = await launchWith(TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await text(page, 'Alpha').click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('Control+f')
    expect(await caret(page)).toMatchObject({ text: 'Alpha', offset: 1 })
    await expect(page.locator('.global-search-modal')).toHaveCount(0)

    await page.keyboard.press('Control+k')
    await expect(text(page, 'A$')).toBeVisible()
    await page.keyboard.press('Control+y')
    await expect(text(page, 'Alpha$')).toBeVisible()
  } finally {
    await ws.close()
  }
})
