// A formula's references to properties drawn as chips (backlog #1562,
// docs/plans/formula-field-chips.md step 6), in the packaged app. The file
// keeps `[@[[id:…][price]]]`; the window shows one chip, its brackets
// hidden in it, THIS before this node's property and the list before a
// list's. A pick or a typed `]` makes the chip; ← and → against it select
// it as an image's chip is selected, a further arrow passes it, Backspace
// and Delete take it whole, undo brings it back (#1642); a
// selection's band covers it once; a copy carries the text form and a paste
// draws chips again; a rename follows into its label. PARENT and
// `ANCESTOR(…)` own a chip as THIS does (#1576), each taken whole by
// Backspace. A formula's text is drawn as typed, its stars kept. The chip's label stands on the row's
// baseline, its THIS on its capitals, the row keeps its height, and its
// ground is --accent-wash, in both themes. A double press on a chip, or
// Enter with it selected, opens it in place as its text with the picker on
// it; a pick swaps the property in one undo step, Esc keeps it as it was, a
// single press selects it and opens no node (#1640, #1642), in a formula's
// row, a sentence and a page's title; open, its label keeps the row's
// baseline and the row its height; selected, its ring is centred on it.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, workspaceText, type Workspace } from './workspace.js'
import { colourDistance, inkIn, mainColour, pixelsIn, textInk, type Ink, type Pixels } from './ink.js'
import { bandAt, bandGaps, gapRuns } from './selection-band.js'
import { heading } from '../test-support/org-headings.js'
import {
  SALE_A,
  SALE_B,
  SALE_FORMULA,
  SALE_PRICE,
  SALE_QTY,
  SALE_TAG,
  SALE_TOTAL,
  SALES,
  computedOn,
  file,
  focusedText,
  id,
  openDefinition,
  openOnHome,
  option,
  pickSetBy,
  typedText,
} from './formula-sales.js'
import { present } from '@aleph/shared'

const PRICE_LINK = `[[id:${SALE_PRICE}][price]]`
const QTY_LINK = `[[id:${SALE_QTY}][quantity]]`
const TOTAL_DEF = heading(3, 'total', SALE_TOTAL, ':TYPE: number\n:MULTI: false\n')
/** SALES with Total set by `formula`. */
const withTotal = (formula: string) =>
  SALES.replace(
    TOTAL_DEF,
    heading(3, 'total', SALE_TOTAL, ':TYPE: number\n:MULTI: false\n:SET_BY: formula\n') + heading(4, formula, id(60), ':KIND: formula\n'),
  )
const TOTAL_FORMULA = `=[@${PRICE_LINK}]*[@${QTY_LINK}]`

/** The property's own formula row's editor, under its settings. */
const formulaEditor = (page: Page) => page.locator('.app-main .settings-row-children .block-editor-input').first()
const chipsIn = (page: Page) => formulaEditor(page).locator(':scope > .formula-field')
const focusedChips = (page: Page) => page.evaluate(() => document.activeElement?.querySelectorAll('.formula-field').length ?? 0)

/** The text before the caret in the focused editor, zero-width spaces left out. */
const beforeCaret = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const sel = window.getSelection()
    if (sel === null || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(range.startContainer, range.startOffset)
    return before.toString().replace(/\u200B/gu, '')
  })

/** The caret in the focused editor just before (`before`) or after its `n`th chip. */
async function caretBesideChip(page: Page, n: number, side: 'before' | 'after'): Promise<void> {
  await page.evaluate(
    ({ n, side }) => {
      const chip = document.activeElement?.querySelectorAll('.formula-field')[n]
      if (chip === undefined) throw new Error('no such chip')
      const range = document.createRange()
      if (side === 'before') range.setStartBefore(chip)
      else range.setStartAfter(chip)
      range.collapse(true)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    },
    { n, side },
  )
}

async function withWorkspace(source: string, fn: (page: Page, ws: Workspace) => Promise<void>): Promise<void> {
  const ws = await launchWith(source)
  try {
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** Total's formula, open and focused, the caret at its end. */
async function editTotal(page: Page): Promise<void> {
  await openDefinition(page, 'total')
  await formulaEditor(page).click()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
}

test('a property’s formula at rest shows its references as chips, their brackets hidden, and the file keeps the text form', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    expect(workspaceText(ws.dir)).toContain(`**** ${TOTAL_FORMULA}\n`)
    await openDefinition(page, 'total')
    await expect(chipsIn(page)).toHaveCount(2)
    await expect(formulaEditor(page).locator('.formula-field[data-field-of="this"]')).toHaveCount(2)
    await expect(formulaEditor(page).locator('.formula-field .inline-link')).toHaveText(['price', 'quantity'])
    // The brackets are in the text and take no room.
    const widths = await formulaEditor(page)
      .locator('.formula-field-mark')
      .evaluateAll((marks) => marks.map((m) => m.getBoundingClientRect().width))
    expect(widths).toEqual([0, 0, 0, 0])
    await expect(formulaEditor(page)).toHaveText(/^=\[@price\]\*\[@quantity\]\u200B?$/u)
    await page.waitForTimeout(500)
    expect(workspaceText(ws.dir)).toContain(`**** ${TOTAL_FORMULA}\n`)
  })
})

test('[ then Enter on a property makes its chip, the caret after it; [@, a name and ] make the next, and the value works out', async () => {
  await withWorkspace(SALES, async (page, ws) => {
    await openDefinition(page, 'total')
    await pickSetBy(page, 'Formula')
    await expect.poll(() => focusedText(page)).toBe('=')
    await page.keyboard.type('[')
    await expect(option(page, 'Price')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedChips(page)).toBe(1)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]')
    await page.keyboard.type('*')
    await expect.poll(() => typedText(page)).toBe('=[@price]*')
    // A `]` typed on a whole name puts that property in.
    await page.keyboard.type('[@quantity')
    await expect(option(page, 'Quantity')).toHaveCount(1)
    await page.keyboard.type(']')
    await expect.poll(() => focusedChips(page)).toBe(2)
    await expect.poll(() => typedText(page)).toBe('=[@price]*[@quantity]')
    await page.keyboard.press('Escape')
    await expect.poll(() => file(ws.dir)).toContain(SALE_FORMULA)
    await openOnHome(page, SALE_A)
    await expect(computedOn(page, SALE_A, SALE_TOTAL)).toHaveText('20')
  })
})

const UNDER = id(61)
const CHECK = id(62)
/** Total set by its formula, a sentence summing its children's Totals, and a formula row reading this node's properties. */
const SENTENCES = withTotal(TOTAL_FORMULA).replace(
  heading(2, 'Tags', '00000000-0000-0000-0000-000000000004'),
  heading(3, `Under {=SUM(CHILDREN[[[id:${SALE_TOTAL}][total]]])}`, UNDER) +
    heading(3, `Check ${TOTAL_FORMULA}`, CHECK, ':KIND: formula\n') +
    heading(2, 'Tags', '00000000-0000-0000-0000-000000000004'),
)

test('in a sentence, a list’s property and CHILDREN’s are one chip in two parts, and the sum shows once it closes', async () => {
  await withWorkspace(SENTENCES, async (page) => {
    await gotoSection(page, 'Notebook')
    await page.locator(`.app-main .outline-item-row[data-row-block-id="${SALE_B}"] .block-editor-input`).first().click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.press('Enter')
    await page.keyboard.type('All invoices {=SUM(invo')
    await expect(option(page, '#invoice')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await page.keyboard.type('[')
    await expect(option(page, 'Total')).toHaveCount(1)
    await page.keyboard.press('Enter')
    const editor = page.locator('.app-main .block-editor-input:focus')
    await expect(editor.locator('.inline-formula .formula-field[data-field-of="list"]')).toHaveCount(1)
    await expect(editor.locator('.formula-field[data-field-of="list"] > .formula-field-of .inline-link')).toHaveText('invoice')
    await page.keyboard.type(')')
    await page.keyboard.press('Enter')
    const sentence = page.locator('.app-main .outline-item-row', { hasText: 'All invoices' }).first().locator('.inline-formula').first()
    await expect.poll(() => sentence.getAttribute('data-formula-value')).toBe('56')

    // CHILDREN's property, as the file holds it: the word, then the property.
    await expect(
      page.locator(`.app-main .outline-item-row[data-row-block-id="${UNDER}"] .inline-formula .formula-field[data-field-of="children"] > .formula-field-of`),
    ).toHaveText('CHILDREN')
  })
})

const selectedChips = (page: Page) => page.locator('.app-main .formula-field[data-selected="true"]')
/** The focused editor's caret, native and drawn: hidden while a chip is the selection. */
const caretShown = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const drawn = el.parentElement?.querySelector(':scope > .drawn-caret')
    return drawn ? getComputedStyle(drawn).display !== 'none' : false
  })

test('← against a chip selects it and a further ← passes it, → the same; Backspace on it and Delete before it take it whole, and undo brings it back', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    await editTotal(page)
    await caretBesideChip(page, 1, 'after')
    await expect.poll(() => caretShown(page)).toBe(true)
    await page.keyboard.press('ArrowLeft')
    await expect(selectedChips(page)).toHaveCount(1)
    await expect(selectedChips(page).locator('.inline-link')).toHaveText('quantity')
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@quantity]')
    // The chip is the selection: no caret beside it.
    await expect.poll(() => caretShown(page)).toBe(false)
    await page.keyboard.press('ArrowLeft')
    await expect(selectedChips(page)).toHaveCount(0)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*')
    await expect.poll(() => caretShown(page)).toBe(true)
    await page.keyboard.press('ArrowRight')
    await expect(selectedChips(page)).toHaveCount(1)
    await page.keyboard.press('ArrowRight')
    await expect(selectedChips(page)).toHaveCount(0)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@quantity]')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Backspace')
    await expect(selectedChips(page)).toHaveCount(0)
    await expect.poll(() => typedText(page)).toBe('=[@price]*')
    await expect.poll(() => file(ws.dir)).toContain(`**** =[@${PRICE_LINK}]*\n`)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => focusedChips(page)).toBe(2)
    await expect.poll(() => file(ws.dir)).toContain(`**** ${TOTAL_FORMULA}\n`)
    await caretBesideChip(page, 0, 'before')
    await page.keyboard.press('Delete')
    await expect.poll(() => typedText(page)).toBe('=*[@quantity]')
    await expect.poll(() => file(ws.dir)).toContain(`**** =*[@${QTY_LINK}]\n`)
  })
})

test('a selected chip: Enter opens it, Esc steps out, a letter goes in beside it, and a press elsewhere clears it', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    await editTotal(page)
    await caretBesideChip(page, 1, 'before')
    await page.keyboard.press('ArrowRight')
    await expect(selectedChips(page)).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(openChip(page)).toHaveCount(1)
    await expect(selectedChips(page)).toHaveCount(0)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@')
    await expect(option(page, 'Quantity')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(openChip(page)).toHaveCount(0)
    // Esc on a selected chip steps out, the caret after it, the row still edited.
    await page.keyboard.press('ArrowLeft')
    await expect(selectedChips(page)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(selectedChips(page)).toHaveCount(0)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@quantity]')
    await expect.poll(() => focusedChips(page)).toBe(2)
    // A letter steps out and goes in where the caret was parked.
    await caretBesideChip(page, 1, 'before')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('2')
    await expect(selectedChips(page)).toHaveCount(0)
    await expect.poll(() => typedText(page)).toBe('=[@price]*2[@quantity]')
    await page.keyboard.press('Backspace')
    await expect.poll(() => typedText(page)).toBe('=[@price]*[@quantity]')
    // A single press selects the chip, the editor focused; a press on the text clears it.
    await chipsIn(page).first().click()
    await expect(selectedChips(page)).toHaveCount(1)
    await expect.poll(() => focusedChips(page)).toBe(2)
    await formulaEditor(page).click({ position: { x: 2, y: 4 } })
    await expect(selectedChips(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    expect(workspaceText(ws.dir)).toContain(`**** ${TOTAL_FORMULA}\n`)
  })
})

test('a selection’s band covers a chip once; a copy carries its text form, and a paste draws it as a chip', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    await editTotal(page)
    await caretBesideChip(page, 0, 'before')
    await page.keyboard.press('Shift+ArrowRight')
    await expect(formulaEditor(page).locator('.formula-field[data-in-selection]')).toHaveCount(1)
    await expect(formulaEditor(page).locator('.formula-field [data-in-selection]')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => ws.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`[@${PRICE_LINK}]`)
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type('+')
    await page.keyboard.press('ControlOrMeta+v')
    await expect.poll(() => focusedChips(page)).toBe(3)
    await expect.poll(() => typedText(page)).toBe('=[@price]*[@quantity]+[@price]')
    await page.keyboard.press('Escape')
    await expect.poll(() => file(ws.dir)).toContain(`**** ${TOTAL_FORMULA}+[@${PRICE_LINK}]\n`)
  })
})

test('a range selection across a formula with reference chips is one even band, the line’s height, in both themes', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page) => {
    await editTotal(page)
    const editor = formulaEditor(page)
    await editor.evaluate((el) => {
      getSelection()?.setBaseAndExtent(el, 0, el, el.childNodes.length)
    })
    await page.waitForTimeout(400)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      const reading = await bandGaps(page, editor)
      const chip = present(await chipsIn(page).first().boundingBox())
      const inChip = await bandAt(page, editor, chip.x + chip.width / 2)
      console.log(
        `${theme}: ${reading.columns} columns, ${reading.gaps.length} gaps${reading.gaps.length > 0 ? ` (${gapRuns(reading.gaps).join('; ')})` : ''}; ` +
          `the band in a chip's column from ${inChip.top.toFixed(2)} px, ${inChip.height.toFixed(2)} px high, on a ${reading.lineHeight} px line`,
      )
      expect(gapRuns(reading.gaps), theme).toEqual([])
    }
  })
})

test('a property renamed on its own page: the chip’s label follows, and the file holds the new name', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    await gotoSection(page, 'Properties')
    const name = page
      .locator('.app-main .outline-item-row')
      .filter({ has: page.locator('.block-editor-input', { hasText: /^quantity$/u }) })
      .first()
      .locator('.block-editor-input')
    await name.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('count')
    await page.keyboard.press('Escape')
    await expect.poll(() => file(ws.dir)).toContain(`**** =[@${PRICE_LINK}]*[@[[id:${SALE_QTY}][count]]]\n`)
    await openDefinition(page, 'total')
    await expect(formulaEditor(page).locator('.formula-field .inline-link')).toHaveText(['price', 'count'])
  })
})

const TAG_LINK = `[[id:${SALE_TAG}][invoice]]`
const ABOVE_FORMULA = `=PARENT[@${PRICE_LINK}]+ANCESTOR(${TAG_LINK})[@${QTY_LINK}]`

test('PARENT[@price] and ANCESTOR(invoice)[@quantity] are one chip each, their owners drawn, and Backspace takes each whole', async () => {
  await withWorkspace(withTotal(ABOVE_FORMULA), async (page, ws) => {
    await openDefinition(page, 'total')
    await expect(chipsIn(page)).toHaveCount(2)
    const parent = formulaEditor(page).locator('.formula-field[data-field-of="parent"]')
    const ancestor = formulaEditor(page).locator('.formula-field[data-field-of="ancestor"]')
    await expect(parent).toHaveAttribute('data-field-own', '')
    await expect(ancestor).toHaveAttribute('data-field-own', '')
    await expect(parent.locator('.formula-field-of')).toHaveText('PARENT')
    await expect(ancestor.locator('.formula-field-of')).toHaveText(/^ANCESTOR\(invoice\)$/u)
    await expect(formulaEditor(page)).toHaveText(/^=PARENT\[@price\]\+ANCESTOR\(invoice\)\[@quantity\]\u200B?$/u)
    await editTotal(page)
    await page.keyboard.press('Backspace')
    await expect.poll(() => typedText(page)).toBe('=PARENT[@price]+')
    await expect.poll(() => file(ws.dir)).toContain(`**** =PARENT[@${PRICE_LINK}]+\n`)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await expect.poll(() => typedText(page)).toBe('=')
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => focusedChips(page)).toBe(2)
    await expect.poll(() => file(ws.dir)).toContain(`**** ${ABOVE_FORMULA}\n`)
  })
})

test('a formula’s text is drawn as typed: stars around a reference stay, with no emphasis', async () => {
  await withWorkspace(withTotal(`=[@${PRICE_LINK}] *[@${QTY_LINK}]* [@${PRICE_LINK}]`), async (page) => {
    await openDefinition(page, 'total')
    await expect(chipsIn(page)).toHaveCount(3)
    await expect(formulaEditor(page)).toHaveText(/^=\[@price\] \*\[@quantity\]\* \[@price\]\u200B?$/u)
    await expect(formulaEditor(page).locator('.em')).toHaveCount(0)
    await formulaEditor(page).click()
    await page.keyboard.press('Escape')
    await expect(formulaEditor(page)).toHaveText(/^=\[@price\] \*\[@quantity\]\* \[@price\]\u200B?$/u)
    await expect(formulaEditor(page).locator('.em')).toHaveCount(0)
  })
})

test('a formula’s page title shows its references as chips', async () => {
  await withWorkspace(SENTENCES, async (page) => {
    await gotoSection(page, 'Notebook')
    await page.locator(`.app-main .outline-item-row[data-row-block-id="${CHECK}"] .outline-item-bullet`).first().dblclick()
    const title = page.locator('.app-main:not(.app-main--side) .hoist-title')
    // At rest the title is the name and value; a press shows the formula with its chips.
    await page.locator('.app-main:not(.app-main--side) .hoist-title-wrapper .formula-rest').click()
    await expect(title.locator('.formula-field[data-field-of="this"]')).toHaveCount(2)
    await expect(title).toHaveText(/^Check =\[@price\]\*\[@quantity\]\u200B?$/u)
  })
})

// A property named with capitals and digits, its ink measured against the digits after it.
const X10 = id(70)
const INKED = id(71)
const PIXELS =
  heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  heading(3, 'X10', X10, ':TYPE: number\n:MULTI: false\n') +
  heading(3, 'total', INKED, ':TYPE: number\n:MULTI: false\n:SET_BY: formula\n') +
  heading(4, `=[@[[id:${X10}][X10]]]+10`, id(72), ':KIND: formula\n')
/** The same, its reference owned by PARENT (#1576). */
const PARENT_PIXELS = PIXELS.replace(`=[@[[id:${X10}][X10]]]+10`, `=PARENT[@[[id:${X10}][X10]]]+10`)

const centre = (ink: Ink) => (ink.top + ink.bottom) / 2

test('a chip’s label stands on the row’s baseline, its THIS on its capitals, the row keeps its height, and its ground is --accent-wash, in both themes', async () => {
  await withWorkspace(PIXELS, async (page) => {
    await openDefinition(page, 'total')
    const chip = chipsIn(page).first()
    await expect(chip).toBeVisible()
    const pill = chip.locator('.inline-link')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      // The label's digits on the digits' baseline after the chip.
      const label = await textInk(page, pill, '10')
      const after = await textInk(page, formulaEditor(page), '+10')
      const dy = label.bottom - after.bottom
      console.log(`the chip's label against the row's digits, ${theme}: ${dy.toFixed(2)} px`)
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      // THIS, the mark, on the label's capitals: its ink between the chip's side room and the thin line.
      const c = present(await chip.boundingBox())
      const p = present(await pill.boundingBox())
      const mark = present(await inkIn(page, { x: c.x + 4, y: c.y, width: p.x - 9 - (c.x + 4), height: c.height }))
      const caps = await textInk(page, pill, 'X10')
      const dm = centre(mark) - centre(caps)
      console.log(`THIS against the label's capitals, ${theme}: ${dm.toFixed(2)} px`)
      expect(Math.abs(dm), `${theme}: ${dm.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      // The ground in the chip's side room is --accent-wash.
      const ground = await mainColour(page, { x: c.x + 1, y: c.y + c.height / 2 - 2, width: 2, height: 4 })
      await page.evaluate(() => {
        const probe = document.createElement('div')
        probe.id = 'wash-probe-1562'
        probe.style.cssText = 'position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;background:var(--accent-wash)'
        document.body.appendChild(probe)
      })
      const expected = await mainColour(page, { x: 4, y: 4, width: 8, height: 8 })
      await page.evaluate(() => document.getElementById('wash-probe-1562')?.remove())
      const row = await mainColour(page, { x: c.x - 12, y: c.y + c.height / 2 - 2, width: 4, height: 4 })
      console.log(`the chip's ground from the row's, ${theme}: ${colourDistance(ground, row).toFixed(3)} OKLab`)
      expect(colourDistance(ground, expected), `${theme}: ${ground.join(',')} against ${expected.join(',')}`).toBeLessThan(0.01)
    }
    // The row's height with the reference drawn as plain text.
    const row = page.locator('.app-main .settings-row-children .outline-item-row').first()
    const withChip = present(await row.boundingBox()).height
    await formulaEditor(page).evaluate((el) => {
      for (const chip of el.querySelectorAll('.formula-field')) chip.replaceWith(chip.textContent)
    })
    const asText = present(await row.boundingBox()).height
    console.log(`the row's height with a chip, and with text: ${withChip.toFixed(2)}, ${asText.toFixed(2)} px`)
    expect(Math.abs(withChip - asText)).toBeLessThanOrEqual(0.5)
  })
})

test('a PARENT chip’s label stands on the row’s baseline and PARENT on its capitals, in both themes', async () => {
  await withWorkspace(PARENT_PIXELS, async (page) => {
    await openDefinition(page, 'total')
    const chip = formulaEditor(page).locator('.formula-field[data-field-of="parent"]')
    await expect(chip).toBeVisible()
    const pill = chip.locator('.inline-link')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      const dy = (await textInk(page, pill, '10')).bottom - (await textInk(page, formulaEditor(page), '+10')).bottom
      console.log(`a PARENT chip's label against the row's digits, ${theme}: ${dy.toFixed(2)} px`)
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      const owner = await textInk(page, chip.locator('.formula-field-of'), 'PARENT')
      const caps = await textInk(page, pill, 'X10')
      const dm = centre(owner) - centre(caps)
      console.log(`PARENT against the label's capitals, ${theme}: ${dm.toFixed(2)} px`)
      expect(Math.abs(dm), `${theme}: ${dm.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
    }
  })
})

// A reference's chip opened in place (backlog #1640).

const openChip = (page: Page) => page.locator('.app-main .formula-field.is-open')

/** The picker's row `title` highlighted by the pointer, then Enter. */
async function pickOption(page: Page, title: string): Promise<void> {
  await expect(option(page, title)).toHaveCount(1)
  await option(page, title).hover()
  await page.keyboard.press('Enter')
}

test('a double press on a chip opens it as its text with the picker on it; a pick swaps the property in one undo step', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    await openDefinition(page, 'total')
    await chipsIn(page).nth(1).dblclick()
    await expect(openChip(page)).toHaveCount(1)
    await expect(openChip(page)).toHaveAttribute('data-field-of', 'this')
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@')
    // The brackets show while it is open.
    const widths = await openChip(page)
      .locator('.formula-field-mark')
      .evaluateAll((marks) => marks.map((m) => m.getBoundingClientRect().width))
    expect(widths.every((w) => w > 0)).toBe(true)
    await expect(option(page, 'Price')).toHaveCount(1)
    await expect(option(page, 'Quantity')).toHaveCount(1)
    await pickOption(page, 'Price')
    await expect(openChip(page)).toHaveCount(0)
    await expect.poll(() => focusedChips(page)).toBe(2)
    await expect(formulaEditor(page).locator('.formula-field .inline-link')).toHaveText(['price', 'price'])
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@price]')
    await expect.poll(() => file(ws.dir)).toContain(`**** =[@${PRICE_LINK}]*[@${PRICE_LINK}]\n`)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => file(ws.dir)).toContain(`**** ${TOTAL_FORMULA}\n`)
    await expect(formulaEditor(page).locator('.formula-field .inline-link')).toHaveText(['price', 'quantity'])
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => file(ws.dir)).toContain(`**** =[@${PRICE_LINK}]*[@${PRICE_LINK}]\n`)
    await page.keyboard.press('Escape')
    await openOnHome(page, SALE_A)
    await expect(computedOn(page, SALE_A, SALE_TOTAL)).toHaveText('100')
  })
})

test('Esc keeps an open chip as it was; Enter with a chip selected opens it; a single press selects it and opens no node', async () => {
  await withWorkspace(withTotal(TOTAL_FORMULA), async (page, ws) => {
    await openDefinition(page, 'total')
    // A single press on the property's name opens no node.
    // Its pills take no pointer: the press lands on the chip where the name is drawn.
    // The chip's place settled first: a forced press skips the stable check, and one read while the
    // settings were still laid out landed on the editor's start, beside the chip (the 1-in-6 miss of #1640).
    await chipsIn(page).first().click({ trial: true })
    await chipsIn(page).first().locator('.inline-link').click({ force: true })
    await page.waitForTimeout(400)
    // Still on the property's settings, its formula as it was, the chip selected in the focused editor (#1642).
    await expect(chipsIn(page)).toHaveCount(2)
    await expect(openChip(page)).toHaveCount(0)
    await expect(selectedChips(page)).toHaveCount(1)
    await expect.poll(() => focusedChips(page)).toBe(2)
    await chipsIn(page).first().dblclick()
    await expect(openChip(page)).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(openChip(page)).toHaveCount(0)
    await expect(page.locator('.formula-picker')).toHaveCount(0)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]')
    await expect.poll(() => typedText(page)).toBe('=[@price]*[@quantity]')
    // Enter with the chip selected opens it, as a clone's Enter does.
    await caretBesideChip(page, 1, 'before')
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Enter')
    await expect(openChip(page)).toHaveCount(1)
    await expect.poll(() => beforeCaret(page)).toBe('=[@price]*[@')
    await expect(option(page, 'Quantity')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(openChip(page)).toHaveCount(0)
    await expect.poll(() => typedText(page)).toBe('=[@price]*[@quantity]')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    expect(workspaceText(ws.dir)).toContain(`**** ${TOTAL_FORMULA}\n`)
  })
})

const LIST_ROW = id(63)
const TAG_PRICE = `[[id:${SALE_TAG}][invoice]][${PRICE_LINK}]`
/** A sentence summing a list's property. */
const LIST_SUM = SALES.replace(
  heading(2, 'Tags', '00000000-0000-0000-0000-000000000004'),
  heading(3, `All {=SUM(${TAG_PRICE})}`, LIST_ROW) + heading(2, 'Tags', '00000000-0000-0000-0000-000000000004'),
)

test('in a sentence’s open formula a list’s chip opens on a double press and a pick swaps its property', async () => {
  await withWorkspace(LIST_SUM, async (page, ws) => {
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.app-main .outline-item-row[data-row-block-id="${LIST_ROW}"]`).first()
    const sentence = row.locator('.inline-formula').first()
    await expect.poll(() => sentence.getAttribute('data-formula-value')).toBe('22')
    await sentence.click()
    await expect(row.locator('.inline-formula.is-open')).toHaveCount(1)
    await row.locator('.formula-field').dblclick()
    await expect(openChip(page)).toHaveAttribute('data-field-of', 'list')
    await expect.poll(() => beforeCaret(page)).toBe('All {=SUM(invoice[')
    await pickOption(page, 'Quantity')
    await expect(openChip(page)).toHaveCount(0)
    await expect(row.locator('.formula-field .formula-field-of + .formula-field-mark + .inline-link')).toHaveText('quantity')
    await expect.poll(() => file(ws.dir)).toContain(`All {=SUM([[id:${SALE_TAG}][invoice]][${QTY_LINK}])}`)
    await page.keyboard.press('Escape')
    await expect.poll(() => sentence.getAttribute('data-formula-value')).toBe('5')
  })
})

test('in a sentence’s open formula an arrow selects a chip, Enter opens it, and Backspace on it takes it in one undo step', async () => {
  await withWorkspace(LIST_SUM, async (page, ws) => {
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.app-main .outline-item-row[data-row-block-id="${LIST_ROW}"]`).first()
    await row.locator('.inline-formula').first().click()
    await expect(row.locator('.inline-formula.is-open')).toHaveCount(1)
    await caretBesideChip(page, 0, 'after')
    await page.keyboard.press('ArrowLeft')
    await expect(row.locator('.formula-field[data-selected="true"]')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(openChip(page)).toHaveAttribute('data-field-of', 'list')
    await expect.poll(() => beforeCaret(page)).toBe('All {=SUM(invoice[')
    await page.keyboard.press('Escape')
    await expect(openChip(page)).toHaveCount(0)
    await page.keyboard.press('ArrowLeft')
    await expect(row.locator('.formula-field[data-selected="true"]')).toHaveCount(1)
    await page.keyboard.press('Backspace')
    await expect(row.locator('.formula-field')).toHaveCount(0)
    await expect.poll(() => file(ws.dir)).toContain('All {=SUM()}')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(row.locator('.formula-field')).toHaveCount(1)
    await expect.poll(() => file(ws.dir)).toContain(`All {=SUM(${TAG_PRICE})}`)
  })
})

test('a formula’s page title opens a chip on a double press, and Esc keeps it as it was', async () => {
  await withWorkspace(SENTENCES, async (page, ws) => {
    await gotoSection(page, 'Notebook')
    await page.locator(`.app-main .outline-item-row[data-row-block-id="${CHECK}"] .outline-item-bullet`).first().dblclick()
    const title = page.locator('.app-main:not(.app-main--side) .hoist-title')
    await page.locator('.app-main:not(.app-main--side) .hoist-title-wrapper .formula-rest').click()
    await title.locator('.formula-field').nth(1).dblclick()
    await expect(title.locator('.formula-field.is-open')).toHaveCount(1)
    await expect.poll(() => beforeCaret(page)).toBe('Check =[@price]*[@')
    await page.keyboard.press('Escape')
    await expect(title.locator('.formula-field.is-open')).toHaveCount(0)
    await expect(title.locator('.formula-field')).toHaveCount(2)
    await expect(title).toHaveText(/^Check =\[@price\]\*\[@quantity\]\u200B?$/u)
    await page.waitForTimeout(500)
    expect(workspaceText(ws.dir)).toContain(`Check ${TOTAL_FORMULA}\n`)
  })
})

test('in a formula’s page title an arrow selects a chip, a further arrow passes it, Enter opens it and Esc keeps it', async () => {
  await withWorkspace(SENTENCES, async (page, ws) => {
    await gotoSection(page, 'Notebook')
    await page.locator(`.app-main .outline-item-row[data-row-block-id="${CHECK}"] .outline-item-bullet`).first().dblclick()
    const title = page.locator('.app-main:not(.app-main--side) .hoist-title')
    await page.locator('.app-main:not(.app-main--side) .hoist-title-wrapper .formula-rest').click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await expect(title.locator('.formula-field[data-selected="true"]')).toHaveCount(1)
    await expect.poll(() => caretShown(page)).toBe(false)
    await page.keyboard.press('ArrowLeft')
    await expect(title.locator('.formula-field[data-selected="true"]')).toHaveCount(0)
    await expect.poll(() => beforeCaret(page)).toBe('Check =[@price]*')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await expect(title.locator('.formula-field.is-open')).toHaveCount(1)
    await expect.poll(() => beforeCaret(page)).toBe('Check =[@price]*[@')
    await page.keyboard.press('Escape')
    await expect(title.locator('.formula-field.is-open')).toHaveCount(0)
    await expect(title).toHaveText(/^Check =\[@price\]\*\[@quantity\]\u200B?$/u)
    await page.waitForTimeout(500)
    expect(workspaceText(ws.dir)).toContain(`Check ${TOTAL_FORMULA}\n`)
  })
})

/** The ink `after` holds where `before` held none in `area`: a mark that came, read at the device's scale. */
function inkThatCame(before: Pixels, after: Pixels, area: { x: number; y: number; width: number; height: number }): Ink {
  const step = 1 / after.scale
  const ink = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity }
  for (let y = area.y; y < area.y + area.height; y += step) {
    for (let x = area.x; x < area.x + area.width; x += step) {
      const [a, b] = [before.at(x, y), after.at(x, y)]
      if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 60) continue
      ink.top = Math.min(ink.top, y)
      ink.bottom = Math.max(ink.bottom, y + step)
      ink.left = Math.min(ink.left, x)
      ink.right = Math.max(ink.right, x + step)
    }
  }
  return ink
}

test('a selected chip’s ring stands centred on its label and its sides, in both themes', async () => {
  await withWorkspace(PIXELS, async (page) => {
    await openDefinition(page, 'total')
    await formulaEditor(page).click()
    const chip = chipsIn(page).first()
    const pill = chip.locator('.inline-link')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      // The caret at the row's end, clear of the chip, and the text read with no ring.
      await page.keyboard.press('ControlOrMeta+ArrowRight')
      await page.waitForTimeout(300)
      await expect(chip).not.toHaveAttribute('data-selected', 'true')
      const c = present(await chip.boundingBox())
      const area = { x: c.x - 8, y: c.y - 8, width: c.width + 16, height: c.height + 16 }
      const before = await pixelsIn(page, area)
      const caps = await textInk(page, pill, 'X10')
      const digits = await textInk(page, formulaEditor(page), '+10')
      await page.keyboard.press('ControlOrMeta+ArrowLeft')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await expect(chip).toHaveAttribute('data-selected', 'true')
      await page.waitForTimeout(100)
      const ring = inkThatCame(before, await pixelsIn(page, area), area)
      const dy = centre(ring) - centre(caps)
      const dd = centre(ring) - centre(digits)
      const dx = (ring.left + ring.right) / 2 - (c.x + c.width / 2)
      console.log(
        `the selected ring against the label's capitals, the row's digits and the chip's sides, ${theme}: ${dy.toFixed(2)}, ${dd.toFixed(2)}, ${dx.toFixed(2)} px`,
      )
      console.log(
        `the ring's ink, ${theme}: ${(ring.right - ring.left).toFixed(2)} by ${(ring.bottom - ring.top).toFixed(2)} px around a chip of ${c.width.toFixed(2)} by ${c.height.toFixed(2)}`,
      )
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(dd), `${theme}: ${dd.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(dx), `${theme}: ${dx.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      // A 2px ring a hairline off the chip on every side.
      expect(Math.abs(ring.right - ring.left - (c.width + 6))).toBeLessThanOrEqual(1)
      expect(Math.abs(ring.bottom - ring.top - (c.height + 6))).toBeLessThanOrEqual(1)
      // The ring is the accent.
      const edge = await mainColour(page, { x: c.x + c.width / 2 - 4, y: ring.top, width: 8, height: 1.5 })
      await page.evaluate(() => {
        const probe = document.createElement('div')
        probe.id = 'accent-probe-1642'
        probe.style.cssText = 'position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;background:var(--accent)'
        document.body.appendChild(probe)
      })
      const accent = await mainColour(page, { x: 4, y: 4, width: 8, height: 8 })
      await page.evaluate(() => document.getElementById('accent-probe-1642')?.remove())
      expect(colourDistance(edge, accent), `${theme}: ${edge.join(',')} against ${accent.join(',')}`).toBeLessThan(0.02)
    }
  })
})

test('an open chip’s label stands on the row’s baseline and the row keeps its height, in both themes', async () => {
  await withWorkspace(PIXELS, async (page) => {
    await openDefinition(page, 'total')
    const chip = chipsIn(page).first()
    await expect(chip).toBeVisible()
    const row = page.locator('.app-main .settings-row-children .outline-item-row').first()
    const closed = present(await row.boundingBox()).height
    await chip.dblclick()
    await expect(chip).toHaveClass(/is-open/u)
    const pill = chip.locator('.inline-link')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      const dy = (await textInk(page, pill, '10')).bottom - (await textInk(page, formulaEditor(page), '+10')).bottom
      console.log(`an open chip's label against the row's digits, ${theme}: ${dy.toFixed(2)} px`)
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      const brackets = await textInk(page, chip.locator('.formula-field-mark').first(), '[@')
      const caps = await textInk(page, pill, 'X10')
      const db = centre(brackets) - centre(caps)
      console.log(`the open chip's [@ against the label's capitals, ${theme}: ${db.toFixed(2)} px`)
      expect(Math.abs(db), `${theme}: ${db.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
    }
    const open = present(await row.boundingBox()).height
    console.log(`the row's height closed and open: ${closed.toFixed(2)}, ${open.toFixed(2)} px`)
    expect(Math.abs(open - closed)).toBeLessThanOrEqual(0.5)
  })
})
