// A formula's list under its row (FX6 step 7, docs/plans/fx6-nodes-and-lists.md
// D24 to D29, section 8), in the packaged app.
//
// A formula whose value is a list shows it in words on its row, and its items
// under the row, after the rows typed there, a line between the two. A node
// item is the node: ticked, edited and opened in place, and the file keeps the
// formula's text and no item. A plain value is a read-only row with a small
// dot: no caret on a press, no stop for the arrows. The first 50 items show,
// then `Show N more`. The row's own fold opens and closes the list, and a row
// whose value becomes a list as its editor closes opens once. An item that
// stops belonging while the caret is in the list stays until the caret leaves
// it. An empty list reads `None` and an error its token, with nothing under
// either. When the list is worked out again its items change in place: no row
// travels. A value's dot stands on its text's line and on the bullets' column
// within 0.75 px, from the pixels, in both themes.
//
// `E2E_SHOTS=<folder>` writes the lists as they draw, in both themes.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { join } from 'node:path'
import { gotoSection, launchWith, tapInvokes, workspaceText, type Workspace } from './workspace.js'
import { colourDistance, elementInk, mainColour, pixelsIn, textInk, type Ink, type Rgb } from './ink.js'
import { drawer } from '../test-support/org-headings.js'
import { present } from '@aleph/shared'

const id = (n: number) => `f6000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const FORMULA = ':KIND: formula\n'

const WORKSHOP = id(1)
const J12 = id(2)
const J8 = id(3)
const J30 = id(4)
const J45 = id(5)
const LONG = id(6)
const NOTE = id(7)
const COUNTER = id(8)
const DOUBLED = id(9)
const BENCH = id(10)
const PLANE = id(11)
const CHISEL = id(12)
const BEVEL = id(13)
const TOOLS = id(14)
const LINKED = id(15)
const BROKEN = id(16)
const STOCK = id(17)
const ALL_STOCK = id(18)
const LAST = id(19)
const SPLIT = id(20)
const SORTED = id(21)
const S3 = id(22)
const S9 = id(23)
const S5 = id(24)
const BELOW = id(25)
/** The stock's rows: 60 lengths, 11 to 70. */
const stockId = (n: number) => id(100 + n)
const STOCK_ROWS = Array.from({ length: 60 }, (_, i) => `**** ${i + 11}\n${drawer(stockId(i + 11))}`).join('')

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Workshop
${drawer(WORKSHOP)}**** 12
${drawer(J12)}**** 8
${drawer(J8)}**** 30
${drawer(J30)}**** 45
${drawer(J45)}**** Long jobs =FILTER(SIBLINGS; SIBLINGS > 10)
${drawer(LONG, FORMULA)}***** a note typed under it
${drawer(NOTE)}*** Counter
${drawer(COUNTER)}**** Doubled =[[id:${LONG}][Long jobs]] * 2
${drawer(DOUBLED, FORMULA)}*** Bench
${drawer(BENCH)}**** plane
${drawer(PLANE)}**** chisel
${drawer(CHISEL)}***** bevel at 25
${drawer(BEVEL)}**** Tools =SIBLINGS
${drawer(TOOLS, FORMULA)}*** Linked =REFS(THIS)
${drawer(LINKED, FORMULA)}*** Broken =1/0
${drawer(BROKEN, FORMULA)}*** Stock
${drawer(STOCK)}${STOCK_ROWS}**** All stock =SIBLINGS
${drawer(ALL_STOCK, FORMULA)}*** after everything
${drawer(LAST)}**** Colours =TEXTSPLIT("red, green, blue"; ", ")
${drawer(SPLIT, FORMULA)}`

/** A formula that lists its own typed rows, and a row after it. */
const OWN_ROWS = `*** Sorted =SORT(CHILDREN; 1; -1)
${drawer(SORTED, FORMULA)}**** 3
${drawer(S3)}**** 9
${drawer(S9)}**** 5
${drawer(S5)}*** below the sorted rows
${drawer(BELOW)}`

/** The workspace's headings, in order. */
const headings = (dir: string) =>
  workspaceText(dir)
    .split('\n')
    .filter((l) => l.startsWith('*'))

/** A row on the page that stands in the tree, by its block: the first, since a list's copy of it comes after. */
const row = (page: Page, block: string) => page.locator(`.app-main .outline-item-row[data-row-block-id="${block}"]`).first()
/** A row's bullet: a press folds or opens it. */
const bullet = (page: Page, block: string) => row(page, block).locator('.outline-item-bullet').first()
/** A formula's rest view. */
const rest = (page: Page, block: string) => row(page, block).locator('.formula-rest')
/** The list under a formula's row. */
const listOf = (page: Page, formula: string) =>
  page.locator(`.app-main .outline-item:has(> .outline-item-row[data-row-block-id="${formula}"]) > .outline-item-children > .formula-list`)
/** A node item of a formula's list, by its block. */
const item = (page: Page, formula: string, block: string) => listOf(page, formula).locator(`> .outline-item > .outline-item-row[data-row-block-id="${block}"]`)
/** The texts of a list's items, in order: each item's own row, not the rows under it. */
const itemTexts = (page: Page, formula: string) =>
  listOf(page, formula)
    .locator('> .outline-item > .outline-item-row')
    .evaluateAll((rows) => rows.map((r) => (r.querySelector('.block-editor-input')?.textContent ?? '').replace(/\u200B/g, '')))
/** The block the caret is in, and whether it stands in a formula's list. */
const caretAt = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!(el instanceof HTMLElement)) return null
    return { block: el.dataset['blockId'] ?? null, inList: el.closest('.formula-list') !== null }
  })

/** Presses each row's bullet, which opens a folded row and folds an open one. */
async function open(page: Page, ...blocks: string[]) {
  for (const block of blocks) {
    await bullet(page, block).click()
    // A second press on a bullet within a quarter of a second is a double click, which opens the row as a page.
    await page.waitForTimeout(300)
  }
}

async function withLists(fn: (page: Page, ws: Workspace) => Promise<void>, more = '') {
  const ws = await launchWith(ORG + more)
  try {
    await gotoSection(ws.page, 'Notebook')
    await expect(row(ws.page, WORKSHOP)).toBeVisible()
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** Puts the caret at the end of an editor's text. */
async function caretAtEnd(page: Page, editor: Locator) {
  await editor.click()
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const s = window.getSelection()
    s?.removeAllRanges()
    s?.addRange(r)
  })
}

test('a list of nodes shows in words on its row, and its items under the typed rows, a line between; the fold is the row’s own', async () => {
  await withLists(async (page) => {
    await open(page, WORKSHOP)
    // At rest, folded: the name, the list in words, and the mark that says the row hides something.
    await expect(rest(page, LONG).locator('.formula-name')).toHaveText('Long jobs')
    await expect(rest(page, LONG).locator('.formula-value')).toHaveText('12, 30 and 45')
    await expect(bullet(page, LONG)).toHaveAttribute('data-collapsed', '')
    await expect(listOf(page, LONG)).toHaveCount(0)

    await open(page, LONG)
    const list = listOf(page, LONG)
    await expect(list).toHaveAttribute('role', 'group')
    await expect(list).toHaveAttribute('aria-label', 'Items of Long jobs')
    await expect.poll(() => itemTexts(page, LONG)).toEqual(['12', '30', '45'])
    // The typed row first, then the items, in one column.
    const under = page.locator(
      `.app-main .outline-item:has(> .outline-item-row[data-row-block-id="${LONG}"]) > .outline-item-children .outline-item-row[data-row-block-id]`,
    )
    expect(await under.evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset['rowBlockId']))).toEqual([NOTE, J12, J30, J45])
    const noteBox = present(await row(page, NOTE).boundingBox())
    const itemBox = present(await item(page, LONG, J12).boundingBox())
    expect(itemBox.x).toBeCloseTo(noteBox.x, 1)
    // The line between what was typed and what the formula found: 1 px of --rule, from the rows' left edge.
    await expect(list).toHaveClass(/is-ruled/)
    const line = await list.evaluate((el) => {
      const probe = document.createElement('div')
      probe.style.color = 'var(--rule)'
      el.append(probe)
      const rule = getComputedStyle(probe).color
      probe.remove()
      const s = getComputedStyle(el)
      return { width: s.borderTopWidth, style: s.borderTopStyle, colour: s.borderTopColor, rule, left: el.getBoundingClientRect().left }
    })
    expect(line).toMatchObject({ width: '1px', style: 'solid', colour: line.rule })
    expect(line.left).toBeCloseTo(noteBox.x, 1)
    expect(present(await list.boundingBox()).y).toBeGreaterThanOrEqual(noteBox.y + noteBox.height)

    // Folded: the list goes with the row's other rows, and the row still says it in words.
    await open(page, LONG)
    await expect(listOf(page, LONG)).toHaveCount(0)
    await expect(row(page, NOTE)).toHaveCount(0)
    await expect(rest(page, LONG).locator('.formula-value')).toHaveText('12, 30 and 45')
    await open(page, LONG)
    await expect.poll(() => itemTexts(page, LONG)).toEqual(['12', '30', '45'])

    // A list with no typed row above it takes no line.
    await open(page, BENCH, TOOLS)
    await expect(listOf(page, TOOLS)).toHaveAttribute('aria-label', 'Items of Tools')
    await expect(listOf(page, TOOLS)).not.toHaveClass(/is-ruled/)
    await expect.poll(() => itemTexts(page, TOOLS)).toEqual(['plane', 'chisel'])

    // With the list alone under it, the row's body still closes and opens as any row's does: it shrinks and grows, frame by frame.
    for (const way of ['closes', 'opens']) {
      const heights = page.evaluate(
        (formula) =>
          new Promise<number[]>((resolve) => {
            const seen: number[] = []
            const start = performance.now()
            const tick = () => {
              const body = document.querySelector(`.app-main .outline-item:has(> .outline-item-row[data-row-block-id="${formula}"]) > .outline-item-children`)
              seen.push(body === null ? 0 : Math.round(body.getBoundingClientRect().height))
              if (performance.now() - start < 1200) requestAnimationFrame(tick)
              else resolve(seen)
            }
            requestAnimationFrame(tick)
          }),
        TOOLS,
      )
      await page.waitForTimeout(30)
      await open(page, TOOLS)
      const seen = [...new Set(await heights)]
      const full = Math.max(...seen)
      expect(seen.filter((h) => h > 0 && h < full).length, `the body ${way}: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(3)
    }
    await expect.poll(() => itemTexts(page, TOOLS)).toEqual(['plane', 'chisel'])
  })
})

test('a node item is the node: ticked, edited and opened in place, and the file keeps the formula’s text and no item', async () => {
  await withLists(async (page, ws) => {
    const before = headings(ws.dir)
    await open(page, BENCH, TOOLS)
    await expect(item(page, TOOLS, PLANE)).toBeVisible()

    // Edited in the list: the node's own text, in the file and on its row in the tree.
    await caretAtEnd(page, item(page, TOOLS, PLANE).locator('.block-editor-input'))
    expect(await caretAt(page)).toEqual({ block: PLANE, inList: true })
    await page.keyboard.type(', sharp')
    await expect.poll(() => headings(ws.dir)).toContain('**** plane, sharp')
    await expect(row(page, PLANE).locator('.block-editor-input')).toHaveText('plane, sharp')

    // Ticked in the list.
    await item(page, TOOLS, CHISEL).locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(() => headings(ws.dir)).toContain('**** TODO chisel')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(() => headings(ws.dir)).toContain('**** DONE chisel')

    // Opened in place: its own row shows under it, in the list.
    await item(page, TOOLS, CHISEL).locator('.outline-item-bullet').first().click()
    await expect(listOf(page, TOOLS).locator(`.outline-item-row[data-row-block-id="${BEVEL}"]`)).toBeVisible()

    // A tree gesture on an item changes nothing: its place is elsewhere.
    await item(page, TOOLS, CHISEL).locator('.block-editor-input').click()
    await page.keyboard.press('Tab')
    await page.waitForTimeout(400)

    // The file: the formula's own text, and the headings it had, with the two edits.
    const after = headings(ws.dir)
    expect(after).toContain('**** Tools =SIBLINGS')
    expect(after).toEqual(before.map((h) => (h === '**** plane' ? '**** plane, sharp' : h === '**** chisel' ? '**** DONE chisel' : h)))
  })
})

test('an item that stops passing stays while the caret is in the list, and leaves once it is out', async () => {
  await withLists(async (page, ws) => {
    await open(page, WORKSHOP, LONG)
    await expect.poll(() => itemTexts(page, LONG)).toEqual(['12', '30', '45'])

    // 45 becomes 4 under the hand: it passes the test no more.
    await caretAtEnd(page, item(page, LONG, J45).locator('.block-editor-input'))
    await page.keyboard.press('Backspace')
    await expect.poll(() => headings(ws.dir)).toContain('**** 4')
    // The row says what the formula now gives; the item stands where it was, as it is now.
    await expect(rest(page, LONG).locator('.formula-value')).toHaveText('12 and 30')
    expect(await itemTexts(page, LONG)).toEqual(['12', '30', '4'])

    // The caret moves inside the list: it still stands.
    await page.keyboard.press('ArrowUp')
    expect(await caretAt(page)).toEqual({ block: J30, inList: true })
    await page.waitForTimeout(600)
    expect(await itemTexts(page, LONG)).toEqual(['12', '30', '4'])

    // The caret leaves the list: so does the item, as a removed row does, its space closing under a picture of it.
    await listOf(page, LONG).evaluate((list) => {
      const seen = document.body.dataset
      delete seen['itemLeft']
      new MutationObserver((records, watch) => {
        for (const r of records) {
          for (const added of r.addedNodes) {
            if (!(added instanceof HTMLElement) || !added.classList.contains('row-leave')) continue
            seen['itemLeft'] = String(added.getBoundingClientRect().height)
            watch.disconnect()
          }
        }
      }).observe(list, { childList: true })
    })
    const itemHeight = present(await item(page, LONG, J45).boundingBox()).height
    await row(page, NOTE).locator('.block-editor-input').click()
    await expect.poll(() => itemTexts(page, LONG)).toEqual(['12', '30'])
    // The stand-in takes the item's height in whole pixels.
    expect(Math.abs(Number(await page.evaluate(() => document.body.dataset['itemLeft'])) - itemHeight)).toBeLessThanOrEqual(1)
    // Nothing of it is left behind once its leave is over.
    await expect(listOf(page, LONG).locator('> *')).toHaveCount(2)
    expect(headings(ws.dir)).toContain('**** 4')
  })
})

test('a list of values: read-only rows with a dot, no caret on a press and no stop for the arrows', async () => {
  await withLists(async (page, ws) => {
    const before = workspaceText(ws.dir)
    await open(page, COUNTER)
    await expect(rest(page, DOUBLED).locator('.formula-value')).toHaveText('24, 60 and 90')
    await open(page, DOUBLED)
    const values = listOf(page, DOUBLED).locator('.formula-value-row')
    await expect(values).toHaveCount(3)
    await expect(values.locator('.formula-value-text')).toHaveText(['24', '60', '90'])
    await expect(listOf(page, DOUBLED)).toHaveAttribute('aria-label', 'Items of Doubled')
    await expect(listOf(page, DOUBLED)).not.toHaveClass(/is-ruled/)

    // A press on a value puts no caret there: nothing in the row takes focus or typing.
    await row(page, LAST).locator('.block-editor-input').click()
    await values.nth(1).locator('.formula-value-text').click()
    const focus = await page.evaluate(() => {
      const el = document.activeElement
      return {
        inValue: el?.closest('.formula-value-row') !== null && el?.closest('.formula-value-row') !== undefined,
        editable: document.querySelectorAll('.formula-value-row [contenteditable]').length,
      }
    })
    expect(focus).toEqual({ inValue: false, editable: 0 })
    await page.keyboard.type('x')
    await expect(values.locator('.formula-value-text')).toHaveText(['24', '60', '90'])
    // Its text is plain text a pointer can select; the pointer over it changes nothing.
    expect(
      await values
        .nth(1)
        .locator('.formula-value-text')
        .evaluate((el) => getComputedStyle(el).userSelect),
    ).toBe('text')
    const dot = values.nth(1).locator('.outline-item-bullet')
    const resting = await dot.evaluate((el) => getComputedStyle(el).color)
    await dot.hover()
    await page.waitForTimeout(250)
    expect(await dot.evaluate((el) => getComputedStyle(el).color)).toBe(resting)
    expect(await values.nth(1).evaluate((el) => (el as HTMLElement).dataset['rowKey'] ?? null)).toBeNull()

    // The arrows pass the values by: from the formula's row to the row after its list, and back.
    await rest(page, DOUBLED).click()
    expect(await caretAt(page)).toEqual({ block: DOUBLED, inList: false })
    // While the formula is edited its list stays under it.
    await expect(values).toHaveCount(3)
    await page.keyboard.press('ArrowDown')
    expect(await caretAt(page)).toEqual({ block: BENCH, inList: false })
    await page.keyboard.press('ArrowUp')
    expect(await caretAt(page)).toEqual({ block: DOUBLED, inList: false })
    await page.keyboard.press('Escape')
    expect(workspaceText(ws.dir)).toBe(before)
  })
})

test('a text cut by TEXTSPLIT shows its pieces under the row, as read-only values (#1695)', async () => {
  await withLists(async (page) => {
    await open(page, LAST)
    await expect(rest(page, SPLIT).locator('.formula-value')).toHaveText('red, green and blue')
    await open(page, SPLIT)
    await expect(listOf(page, SPLIT).locator('.formula-value-row .formula-value-text')).toHaveText(['red', 'green', 'blue'])
  })
})

test('the first 50 items show, then Show N more brings the rest in place', async () => {
  await withLists(async (page) => {
    await open(page, STOCK)
    await expect(rest(page, ALL_STOCK).locator('.formula-value')).toHaveText('11, 12 and 58 more')
    await open(page, ALL_STOCK)
    const rows = listOf(page, ALL_STOCK).locator('> .outline-item > .outline-item-row[data-row-block-id]')
    await expect(rows).toHaveCount(50)
    const more = listOf(page, ALL_STOCK).locator('.outline-show-more')
    await expect(more).toHaveText('Show 10 more')
    // Where the first item stands in its list: the press scrolls the page to its button.
    const within = async () => present(await rows.first().boundingBox()).y - present(await listOf(page, ALL_STOCK).boundingBox()).y
    const first = await within()
    await more.click()
    await expect(rows).toHaveCount(60)
    await expect(listOf(page, ALL_STOCK).locator('.outline-show-more')).toHaveCount(0)
    const texts = await itemTexts(page, ALL_STOCK)
    expect(texts.slice(0, 2)).toEqual(['11', '12'])
    expect(texts.slice(48)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 59)))
    // The items shown before stand where they stood.
    expect(await within()).toBeCloseTo(first, 0)
  })
})

/** Closes the open editor as Escape does: a picker first, when one is open, then the row's editor. */
async function closeEditor(page: Page) {
  for (let i = 0; i < 3; i++) {
    const editing = await page.evaluate(
      () => document.activeElement?.closest('.block-editor-input') !== null && document.activeElement?.closest('.block-editor-input') !== undefined,
    )
    if (!editing) return
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
  }
}

// With what the page gives a new row not read yet, Enter's row comes a round
// trip after the key, and what is typed meanwhile is held (backlog #1753).
test('= typed at once after an Enter whose row is still on its way makes a formula', async () => {
  await withLists(async (page, ws) => {
    await tapInvokes(ws.app, 'late', { delay: { channels: ['made_under', 'create_block'], ms: 400 } })
    await caretAtEnd(page, row(page, LAST).locator('.block-editor-input'))
    await page.keyboard.press('Enter')
    await page.keyboard.type('=siblings')
    // The construction held: the caret was still in the row being left.
    expect((await caretAt(page))?.block).toBe(LAST)
    await expect.poll(() => headings(ws.dir)).toContain('*** =SIBLINGS')
  })
})

test('a row whose value becomes a list as its editor closes opens once; folded by hand, it stays folded', async () => {
  await withLists(async (page, ws) => {
    await caretAtEnd(page, row(page, LAST).locator('.block-editor-input'))
    await page.keyboard.press('Enter')
    // The `=` makes a formula only typed in the new row. Typed while Enter's
    // row is still on its way, it is held and put in with the rest as plain
    // text (`lib/enter-hold.ts`), and the row stays plain: the full run of
    // 2026-12-22 typed ahead of a row that came a round trip after the key.
    await expect.poll(async () => (await caretAt(page))?.block ?? LAST).not.toBe(LAST)
    await page.keyboard.type('=siblings')
    await expect.poll(() => headings(ws.dir)).toContain('*** =SIBLINGS')
    const formula = present((await caretAt(page))?.block)
    // While it is edited, nothing opens under it.
    await page.waitForTimeout(1000)
    await expect(listOf(page, formula)).toHaveCount(0)

    // The editor closes: the row opens on its list, the rows beside it.
    await closeEditor(page)
    await expect(listOf(page, formula)).toHaveCount(1)
    await expect(listOf(page, formula)).toHaveAttribute('aria-label', 'Items of this formula')
    const items = listOf(page, formula).locator('> .outline-item > .outline-item-row[data-row-block-id]')
    expect(await items.evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset['rowBlockId']))).toEqual([
      WORKSHOP,
      COUNTER,
      BENCH,
      LINKED,
      BROKEN,
      STOCK,
      LAST,
    ])

    // Folded by hand, it stays folded: through its editor opened and closed, and through its list worked out again.
    await open(page, formula)
    await expect(listOf(page, formula)).toHaveCount(0)
    await rest(page, formula).click()
    expect((await caretAt(page))?.block).toBe(formula)
    await closeEditor(page)
    await caretAtEnd(page, row(page, LAST).locator('.block-editor-input'))
    await page.keyboard.type(', and more')
    await expect.poll(() => headings(ws.dir)).toContain('*** after everything, and more')
    await page.waitForTimeout(2500)
    await expect(listOf(page, formula)).toHaveCount(0)
    await expect(bullet(page, formula)).toHaveAttribute('data-collapsed', '')
  })
})

test('the arrows cross from the typed rows into the node items, and out past the list', async () => {
  await withLists(async (page) => {
    await open(page, WORKSHOP, LONG, COUNTER, DOUBLED)
    await expect(listOf(page, DOUBLED).locator('.formula-value-row')).toHaveCount(3)
    await row(page, NOTE).locator('.block-editor-input').click()
    const down: Array<{ block: string | null; inList: boolean } | null> = []
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowDown')
      down.push(await caretAt(page))
    }
    expect(down).toEqual([
      { block: J12, inList: true },
      { block: J30, inList: true },
      { block: J45, inList: true },
      { block: COUNTER, inList: false },
      { block: DOUBLED, inList: false },
      // Past the three values under Doubled.
      { block: BENCH, inList: false },
    ])
    // The thread to the active row runs to a node item as it does to a typed row.
    const threadTo = (formula: string) =>
      page.locator(`.app-main .outline-item:has(> .outline-item-row[data-row-block-id="${formula}"]) > .outline-item-children`).evaluate((el) => {
        const s = getComputedStyle(el, '::after')
        return s.content === 'none' ? null : s.borderLeftWidth
      })
    expect(await threadTo(LONG)).toBeNull()
    const up: Array<{ block: string | null; inList: boolean } | null> = []
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowUp')
      up.push(await caretAt(page))
    }
    expect(up).toEqual([
      { block: DOUBLED, inList: false },
      { block: COUNTER, inList: false },
      { block: J45, inList: true },
      { block: J30, inList: true },
      { block: J12, inList: true },
      { block: NOTE, inList: false },
    ])
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    expect(await caretAt(page)).toEqual({ block: J30, inList: true })
    expect(await threadTo(LONG)).toBe('1px')
  })
})

test('a formula listing its own typed rows: the arrows stop at each row and at its copy, and Shift+↓ goes past the list', async () => {
  await withLists(async (page) => {
    await open(page, SORTED)
    await expect.poll(() => itemTexts(page, SORTED)).toEqual(['9', '5', '3'])
    await row(page, S3).locator('.block-editor-input').click()
    expect(await caretAt(page)).toEqual({ block: S3, inList: false })
    const stops = [
      { block: S9, inList: false },
      { block: S5, inList: false },
      { block: S9, inList: true },
      { block: S5, inList: true },
      { block: S3, inList: true },
      { block: BELOW, inList: false },
    ]
    for (const stop of stops) {
      await page.keyboard.press('ArrowDown')
      expect(await caretAt(page)).toEqual(stop)
    }
    for (const stop of [...stops.slice(0, -1).reverse(), { block: S3, inList: false }]) {
      await page.keyboard.press('ArrowUp')
      expect(await caretAt(page)).toEqual(stop)
    }
    // A copy is its row for a selection, which goes from the last typed row to the row after the list.
    await row(page, S5).locator('.block-editor-input').click()
    await page.keyboard.press('Shift+ArrowDown')
    await expect(row(page, S5)).toHaveClass(/is-selected/)
    await page.keyboard.press('Shift+ArrowDown')
    await expect(row(page, BELOW)).toHaveClass(/is-selected/)
  }, OWN_ROWS)
})

test('an empty list reads None and an error its token: nothing under either, and no fold mark', async () => {
  await withLists(async (page) => {
    await expect(rest(page, LINKED).locator('.formula-value')).toHaveText('None')
    await expect(bullet(page, LINKED)).not.toHaveAttribute('data-collapsed')
    await expect(rest(page, BROKEN).locator('.formula-error')).toHaveText('#DIV/0!')
    await expect(bullet(page, BROKEN)).not.toHaveAttribute('data-collapsed')
    await open(page, LINKED, BROKEN)
    await page.waitForTimeout(400)
    await expect(page.locator('.app-main .formula-list')).toHaveCount(0)
    await expect(rest(page, LINKED).locator('.formula-value')).toHaveText('None')
  })
})

const THEMES = ['light', 'dark'] as const

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(500)
}

const centreY = (ink: Ink) => (ink.top + ink.bottom) / 2
const centreX = (ink: Ink) => (ink.left + ink.right) / 2

/** How far the ink of `el` stands from the ground it is drawn on, in OKLab: the pixel farthest from the area's main colour. */
async function standsOff(page: Page, el: Locator): Promise<number> {
  const box = present(await el.boundingBox())
  const ground: Rgb = await mainColour(page, { x: box.x - 4, y: box.y, width: box.width + 8, height: box.height })
  const px = await pixelsIn(page, box)
  let far = 0
  for (let y = box.y; y < box.y + box.height; y += 1 / px.scale) {
    for (let x = box.x; x < box.x + box.width; x += 1 / px.scale) far = Math.max(far, colourDistance(px.at(x, y), ground))
  }
  return far
}

test('a value’s dot stands on its text’s line and on the bullets’ column within 0.75 px, and off the ground, in both themes', async () => {
  await withLists(async (page) => {
    await open(page, WORKSHOP, LONG, COUNTER, DOUBLED)
    const values = listOf(page, DOUBLED).locator('.formula-value-row')
    await expect(values).toHaveCount(3)
    await expect(item(page, LONG, J45)).toBeVisible()
    await row(page, LAST).locator('.block-editor-input').click()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    for (const theme of THEMES) {
      await setTheme(page, theme)
      const shots = process.env['E2E_SHOTS']
      if (shots !== undefined) {
        const top = present(await row(page, WORKSHOP).boundingBox())
        const end = present(await values.last().boundingBox())
        await page.screenshot({
          path: join(shots, `formula-lists-${theme}.png`),
          scale: 'device',
          clip: { x: top.x - 24, y: top.y - 12, width: 520, height: end.y + end.height - top.y + 24 },
        })
      }
      for (const n of [0, 2]) {
        const value = values.nth(n)
        const dot = await elementInk(page, value.locator('[data-glyph] svg'), 0)
        const text = await textInk(page, value.locator('.formula-value-text'), n === 0 ? '24' : '90')
        // A node item above it, in the same column: the two lists stand at one depth.
        const nodeBullet = await elementInk(page, item(page, LONG, J45).locator('[data-glyph] svg'), 0)
        const nodeText = await textInk(page, item(page, LONG, J45).locator('.block-editor-input'), '45')
        const offsets = {
          'the dot against its value’s digits': centreY(dot) - centreY(text),
          'the dot against the node bullets’ column': centreX(dot) - centreX(nodeBullet),
          'a node item’s bullet against its digits': centreY(nodeBullet) - centreY(nodeText),
        }
        for (const [what, d] of Object.entries(offsets)) {
          console.log(`${what}, value ${n + 1}, ${theme}: ${d.toFixed(2)} px`)
          expect(Math.abs(d), `${what}, value ${n + 1}, ${theme}: ${d.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
        }
        // The value's text starts where a node item's does.
        const textLeft = present(await value.locator('.formula-value-text').boundingBox()).x
        expect(textLeft).toBeCloseTo(present(await item(page, LONG, J45).locator('.block-editor-input').boundingBox()).x, 1)
        // The dot is the smaller of the two marks.
        expect(dot.right - dot.left).toBeLessThan(nodeBullet.right - nodeBullet.left)
      }
      const off = await standsOff(page, values.first().locator('[data-glyph] svg'))
      console.log(`a value’s dot off its ground, ${theme}: ${off.toFixed(3)} OKLab`)
      expect(off, `a value’s dot off its ground, ${theme}`).toBeGreaterThanOrEqual(0.07)
    }
  })
})

interface Frame {
  tops: Array<number | null>
}

/** Runs in the page: on every frame for `ms`, the top of each of the rows asked for (a list's item, or a row in the tree). */
function recordTops(page: Page, ms: number, rows: Array<{ block: string; inList: boolean }>) {
  return page.evaluate(
    ({ ms, rows }) =>
      new Promise<Frame[]>((resolve) => {
        const frames: Frame[] = []
        const start = performance.now()
        const tick = () => {
          frames.push({
            tops: rows.map(({ block, inList }) => {
              for (const el of document.querySelectorAll(`.app-main .outline-item-row[data-row-block-id="${block}"]`)) {
                if ((el.closest('.formula-list') !== null) === inList) return Math.round(el.getBoundingClientRect().top * 10) / 10
              }
              return null
            }),
          })
          if (performance.now() - start < ms) requestAnimationFrame(tick)
          else resolve(frames)
        }
        requestAnimationFrame(tick)
      }),
    { ms, rows },
  )
}

test('when the list is worked out again its items change in place: no row travels', async () => {
  await withLists(async (page, ws) => {
    await open(page, WORKSHOP, LONG)
    await expect.poll(() => itemTexts(page, LONG)).toEqual(['12', '30', '45'])
    await page.waitForTimeout(500)
    const watched = [
      { block: J30, inList: true },
      { block: J45, inList: true },
      { block: COUNTER, inList: false },
    ]

    // A number under the bar changes: the same items, worked out again. Nothing moves.
    let recording = recordTops(page, 2500, watched)
    await caretAtEnd(page, row(page, J8).locator('.block-editor-input'))
    await page.keyboard.press('Backspace')
    await page.keyboard.type('9')
    await expect.poll(() => headings(ws.dir)).toContain('**** 9')
    let frames = await recording
    expect(await itemTexts(page, LONG)).toEqual(['12', '30', '45'])
    for (const [i, name] of ['30', '45', 'the row after the list'].entries()) {
      const tops = new Set(frames.map((f) => f.tops[i]))
      expect([...tops], `${name}: ${JSON.stringify([...tops])}`).toHaveLength(1)
    }

    // It grows past the bar: its item arrives in its place, and the rows after it stand lower at once, with no frame between.
    recording = recordTops(page, 3000, watched)
    await page.keyboard.type('0')
    await expect.poll(() => itemTexts(page, LONG)).toEqual(['12', '90', '30', '45'])
    frames = await recording
    const rowHeight = present(await item(page, LONG, J30).boundingBox()).height
    for (const [i, name] of ['30', '45', 'the row after the list'].entries()) {
      const tops = [...new Set(frames.map((f) => f.tops[i]))]
      expect(tops, `${name}: ${JSON.stringify(tops)}`).toHaveLength(2)
      expect(Math.abs(present(tops[1]) - present(tops[0]) - rowHeight), `${name}: ${JSON.stringify(tops)}`).toBeLessThanOrEqual(1)
    }
  })
})
