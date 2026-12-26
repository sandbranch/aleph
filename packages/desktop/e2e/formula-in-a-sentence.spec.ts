// A formula in a sentence (FX5, docs/plans/fx5-formulas-in-a-sentence.md), in
// the packaged app.
//
// At rest (step 8, 2.20 and 2.25): the row's text holds `{=…}`, and its chip
// shows the value in its place, drawn by CSS, so the file and the editor keep
// the formula alone. A focus and a blur of the row write nothing. A number the
// formula reads, typed, changes the value with no reload. The value's digits
// stand on the line of the words beside them within 0.75 px, from the pixels,
// and an error's token is drawn in --danger, in both themes.
//
// Under the caret (step 9, 2.21 to 2.23): each key of 2.21's table and a
// press open and close a chip where the caret stands; `{` then `=` makes
// one; an empty one goes at Backspace and a full one rings the bell; a plain
// paste of a formula makes a chip; a copy carries the value as plain text and
// the formula into another row; undo and redo cross the making and the
// editing; Enter beside a closed chip splits the row with the chip whole;
// typing beside one lands outside it; a range selection lays its band over it.
//
// The picker, the signature, pointing and the live result (step 10, 2.16 and
// 2.24): a word typed in an open formula lists what fits, Enter puts it in
// and the signature shows; a node picked stands as a pill with its value
// faint inside it; a press on another row links it; the result after the
// formula follows the typing once it pauses; Esc closes the picker, then the
// chip. The live result and a pill's value stand on the body's line within
// 0.75 px, in both themes.
//
// A page's title (step 11): a page whose title holds a formula shows its value
// there, on the title's line within 0.75 px in both themes, opens on a press,
// and the file keeps the formula.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, workspaceText, type Workspace } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { colourDistance, elementInk, inkIn, mainColour, pixelsIn, textInk, type Ink } from './ink.js'
import { drawer, heading } from '../test-support/org-headings.js'
import { present } from '@aleph/shared'

const NUMBER = 'f5000000-0000-4000-a000-000000000001'
const SENTENCE = 'f5000000-0000-4000-a000-000000000002'
const BROKEN = 'f5000000-0000-4000-a000-000000000003'
const PLAIN = 'f5000000-0000-4000-a000-000000000004'

/** Invented rows, as every fixture is: a number, a sentence reading it, a sentence dividing by zero, a plain line. */
const TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** 1240
${drawer(NUMBER)}*** we have {=[[id:${NUMBER}][1240]]} left of 5000
${drawer(SENTENCE)}*** the share {=1/0} of 30
${drawer(BROKEN)}*** a plain line
${drawer(PLAIN)}`

const THEMES = ['light', 'dark'] as const

/** A row on the page, by its block. */
const row = (page: Page, id: string) => page.locator(`.app-main .outline-item-row[data-row-block-id="${id}"]`).first()
const editorOf = (page: Page, id: string) => row(page, id).locator('.block-editor-input')
const chipOf = (page: Page, id: string) => row(page, id).locator('.inline-formula').first()
/** What a chip draws in its place, its spaces plain. */
const drawn = (chip: Locator) => chip.evaluate((el) => (el.getAttribute('data-formula-value') ?? '').replace(/\s/gu, ' '))

async function withTree(fn: (page: Page, ws: Workspace) => Promise<void>, tree = TREE) {
  const ws = await launchWith(tree)
  try {
    await gotoSection(ws.page, 'Notebook')
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(500)
}

const centre = (ink: Ink) => (ink.top + ink.bottom) / 2

test('at rest a sentence shows its formula’s value in place, and the file and the editor keep the formula', async () => {
  await withTree(async (page) => {
    const chip = chipOf(page, SENTENCE)
    await expect.poll(() => drawn(chip)).toBe('1 240')
    await expect(chip).toHaveAttribute('data-formula-state', 'value')
    // The value is drawn by CSS, in the chip's place: its own text hides and stays the formula's.
    const look = await chip.evaluate((el) => ({
      after: getComputedStyle(el, '::after').content,
      kids: [...el.children].map((c) => getComputedStyle(c).display),
      text: el.textContent,
    }))
    expect(look.after.replace(/\s/gu, ' ')).toBe('"1 240"')
    expect(look.kids).toEqual(['none', 'none', 'none'])
    expect(look.text).toBe('{=​1240​}')
    await expect(editorOf(page, SENTENCE)).toHaveText('we have {=​1240​} left of 5000')
  })
})

test('a focus and a blur of the row write nothing to the file', async () => {
  await withTree(async (page, ws) => {
    await expect.poll(() => drawn(chipOf(page, SENTENCE))).toBe('1 240')
    const before = workspaceText(ws.dir)
    // Into the words after the chip, then away.
    await editorOf(page, SENTENCE).click({ position: { x: 4, y: 8 } })
    await page.keyboard.press(lineEndKey)
    await expect(editorOf(page, SENTENCE)).toBeFocused()
    await editorOf(page, PLAIN).click()
    await expect(editorOf(page, PLAIN)).toBeFocused()
    await page.waitForTimeout(1500)
    expect(workspaceText(ws.dir)).toBe(before)
    expect(before).toContain(`*** we have {=[[id:${NUMBER}][1240]]} left of 5000\n`)
  })
})

test('the number the formula reads, typed, changes the sentence’s value with no reload', async () => {
  await withTree(async (page) => {
    await expect.poll(() => drawn(chipOf(page, SENTENCE))).toBe('1 240')
    await editorOf(page, NUMBER).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('5')
    await expect.poll(() => drawn(chipOf(page, SENTENCE))).toBe('1 245')
  })
})

test('the value’s digits stand on the words’ line within 0.75 px, and an error’s token is drawn in --danger, in both themes', async () => {
  await withTree(async (page) => {
    await expect.poll(() => drawn(chipOf(page, SENTENCE))).toBe('1 240')
    await expect.poll(() => drawn(chipOf(page, BROKEN))).toBe('#DIV/0!')
    await expect(chipOf(page, BROKEN)).toHaveAttribute('data-formula-state', 'error')
    for (const theme of THEMES) {
      await setTheme(page, theme)
      // The dotted line under the value is no glyph: left out while the digits' ink is read.
      await page.evaluate(() => {
        const style = document.createElement('style')
        style.dataset['probe'] = ''
        style.textContent = '.inline-formula::after { text-decoration-line: none !important }'
        document.head.appendChild(style)
      })
      const value = await elementInk(page, chipOf(page, SENTENCE), 0)
      const words = await textInk(page, editorOf(page, SENTENCE), '5000')
      await page.evaluate(() => document.querySelector('style[data-probe]')?.remove())
      const dy = centre(value) - centre(words)
      console.log(`the value against the words’ digits, ${theme}: ${dy.toFixed(2)} px`)
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      // The token's colour is the theme's --danger, compared resolved.
      const colours = await chipOf(page, BROKEN).evaluate((el) => {
        const probe = document.createElement('span')
        probe.style.color = 'var(--danger)'
        el.parentElement?.appendChild(probe)
        const danger = getComputedStyle(probe).color
        probe.remove()
        return { token: getComputedStyle(el, '::after').color, danger }
      })
      expect(colours.token, theme).toBe(colours.danger)
    }
  })
})

const EDIT = 'f5000000-0000-4000-a000-000000000011'
const OTHER = 'f5000000-0000-4000-a000-000000000012'

/** Invented rows: a sentence with a formula, and a plain line to type and paste into. */
const EDITING = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** we have {=1+2} left
${drawer(EDIT)}*** a plain line
${drawer(OTHER)}`

/** Where the caret stands in `id`'s editor (in "we have {=1+2} left": 8 before the chip, its body 10 to 13, 14 after it): its offset in the text without zero-width spaces, whether it is in an open chip's body, whether the editor has the focus, and whether the chip is open. */
const caretIn = (page: Page, id: string) =>
  editorOf(page, id).evaluate((el) => {
    const sel = getSelection()
    if (sel === null || sel.rangeCount === 0) return null
    const r = sel.getRangeAt(0)
    const pre = document.createRange()
    pre.selectNodeContents(el)
    pre.setEnd(r.startContainer, r.startOffset)
    const at = r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement
    return {
      offset: pre.toString().replace(/\u200B/gu, '').length,
      inBody: at?.closest('.inline-formula.is-open > .formula-body') != null,
      focused: document.activeElement === el,
      open: el.querySelector('.inline-formula.is-open') !== null,
    }
  })

/** The caret beside `id`'s first chip, on `side`. */
const caretBeside = (page: Page, id: string, side: 'before' | 'after') =>
  editorOf(page, id).evaluate((el, side) => {
    const chip = el.querySelector('.inline-formula')
    if (chip === null) throw new Error('no chip')
    el.focus()
    const r = document.createRange()
    if (side === 'before') r.setStartBefore(chip)
    else r.setStartAfter(chip)
    r.collapse(true)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(r)
  }, side)

const rowCount = (page: Page) => page.locator('.app-main .outline-item-row').count()
const bell = (page: Page, id: string) => row(page, id).evaluate((el) => el.hasAttribute('data-bell'))

test('each key of 2.21 and a press open and close a chip where the caret stands', async () => {
  await withTree(async (page) => {
    await expect.poll(() => drawn(chipOf(page, EDIT))).toBe('3')
    const rows = await rowCount(page)
    await caretBeside(page, EDIT, 'before')
    await page.keyboard.press('ArrowRight')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 10, inBody: true, focused: true, open: true })
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 13, inBody: true, focused: true, open: true })
    await page.keyboard.press('ArrowRight')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 14, inBody: false, focused: true, open: false })
    await page.keyboard.press('ArrowLeft')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 13, inBody: true, focused: true, open: true })
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 10, inBody: true, focused: true, open: true })
    await page.keyboard.press('ArrowLeft')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 8, inBody: false, focused: true, open: false })
    // Delete before it opens it at its start; Esc closes it, the caret after.
    await page.keyboard.press('Delete')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 10, inBody: true, focused: true, open: true })
    await page.keyboard.press('Escape')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 14, inBody: false, focused: true, open: false })
    // Backspace after it opens it at its end; Enter closes it and makes no row.
    await page.keyboard.press('Backspace')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 13, inBody: true, focused: true, open: true })
    await page.keyboard.press('Enter')
    expect(await caretIn(page, EDIT)).toEqual({ offset: 14, inBody: false, focused: true, open: false })
    expect(await rowCount(page)).toBe(rows)
    // Shift with an arrow takes the chip whole, closed.
    await page.keyboard.press('Shift+ArrowLeft')
    expect(await caretIn(page, EDIT)).toMatchObject({ open: false })
    expect(
      await page.evaluate(() =>
        getSelection()
          ?.getRangeAt(0)
          .toString()
          .replace(/\u200B/gu, ''),
      ),
    ).toBe('{=1+2}')
    // A press on it opens it, the caret at its body's end.
    const box = await chipOf(page, EDIT).boundingBox()
    if (box === null) throw new Error('no box')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    expect(await caretIn(page, EDIT)).toEqual({ offset: 13, inBody: true, focused: true, open: true })
    // A press elsewhere closes it.
    await editorOf(page, OTHER).click()
    expect(await caretIn(page, EDIT)).toMatchObject({ focused: false, open: false })
    await expect(chipOf(page, EDIT)).not.toHaveClass(/is-open/u)
    await expect(chipOf(page, EDIT)).toHaveAttribute('contenteditable', 'false')
    // Tab closes it, then indents the row, as the row's own Tab does.
    await caretBeside(page, EDIT, 'before')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Tab')
    await expect(chipOf(page, EDIT)).not.toHaveClass(/is-open/u)
    expect(await editorOf(page, EDIT).textContent()).toContain('{=')
  }, EDITING)
})

test('`{` then `=` makes a chip; `1+2` then → shows 3; undo and redo cross it', async () => {
  await withTree(async (page, ws) => {
    await editorOf(page, OTHER).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' {')
    await page.keyboard.type('=')
    expect(await caretIn(page, OTHER)).toEqual({ offset: 15, inBody: true, focused: true, open: true })
    await page.keyboard.type('1+2')
    await page.keyboard.press('ArrowRight')
    expect(await caretIn(page, OTHER)).toEqual({ offset: 19, inBody: false, focused: true, open: false })
    await expect.poll(() => drawn(chipOf(page, OTHER))).toBe('3')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line {=1+2}\n')
    // Undo takes the formula out, typing and all; redo brings it back, a chip.
    for (let i = 0; i < 6 && (await editorOf(page, OTHER).textContent())?.replace(/\u200B/gu, '') !== 'a plain line'; i++)
      await page.keyboard.press('ControlOrMeta+z')
    await expect(editorOf(page, OTHER)).toHaveText(/^a plain line\u200B?$/u)
    await expect(chipOf(page, OTHER)).toHaveCount(0)
    for (let i = 0; i < 6 && (await chipOf(page, OTHER).count()) === 0; i++) await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(chipOf(page, OTHER)).toHaveCount(1)
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line {=1+2}\n')
  }, EDITING)
})

test('a `}` typed at the end of the formula closes it, with one brace in the file (backlog #1566)', async () => {
  await withTree(async (page, ws) => {
    await editorOf(page, OTHER).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    // Key by key, as a person types it, the closing brace included.
    await page.keyboard.type(' we have {=1200*2}')
    expect(await caretIn(page, OTHER)).toEqual({ offset: 30, inBody: false, focused: true, open: false })
    await page.keyboard.type(' left')
    await expect.poll(() => drawn(chipOf(page, OTHER))).toBe('2 400')
    await expect(chipOf(page, OTHER)).toHaveAttribute('contenteditable', 'false')
    expect((await editorOf(page, OTHER).textContent())?.replace(/\u200B/gu, '')).toBe('a plain line we have {=1200*2} left')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line we have {=1200*2} left\n')
    // A function's arguments, typed with the comma the workspace shows, stored with `;`.
    await page.keyboard.type(' and {=SUM(1,2)}')
    await expect.poll(() => drawn(row(page, OTHER).locator('.inline-formula').nth(1))).toBe('3')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line we have {=1200*2} left and {=SUM(1;2)}\n')
    expect(workspaceText(ws.dir)).not.toContain('}}')
  }, EDITING)
})

test('Backspace takes an empty one out, and rings the bell at a full one’s start', async () => {
  await withTree(async (page) => {
    await caretBeside(page, EDIT, 'before')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Backspace')
    expect(await bell(page, EDIT)).toBe(true)
    await expect(editorOf(page, EDIT)).toHaveText(/^we have \{=1\+2\} left\u200B?$/u)
    expect(await caretIn(page, EDIT)).toMatchObject({ offset: 10, inBody: true, open: true })
    await editorOf(page, OTHER).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' {=')
    await page.keyboard.press('Backspace')
    await expect(chipOf(page, OTHER)).toHaveCount(0)
    expect((await editorOf(page, OTHER).textContent())?.replace(/\u200B/gu, '')).toBe('a plain line ')
  }, EDITING)
})

test('a formula pasted as plain text is a chip; a copy carries the value as plain text and the formula into another row', async () => {
  await withTree(async (page, ws) => {
    await expect.poll(() => drawn(chipOf(page, EDIT))).toBe('3')
    // Copy the sentence: other apps take its value, Aleph its formula.
    await editorOf(page, EDIT).click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+Shift+ArrowRight')
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => ws.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('we have 3 left')
    await editorOf(page, OTHER).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' ')
    await page.keyboard.press('ControlOrMeta+v')
    await expect(chipOf(page, OTHER)).toHaveCount(1)
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line we have {=1+2} left\n')
    // A formula on the clipboard as text alone lands as a chip.
    await page.evaluate(() => navigator.clipboard.writeText('a {=2*5} b'))
    await page.keyboard.press('ControlOrMeta+v')
    await expect(row(page, OTHER).locator('.inline-formula')).toHaveCount(2)
    await expect.poll(() => drawn(row(page, OTHER).locator('.inline-formula').nth(1))).toBe('10')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line we have {=1+2} lefta {=2*5} b\n')
  }, EDITING)
})

test('Enter beside a closed chip splits the row with the chip whole; typing beside one lands outside it', async () => {
  await withTree(async (page, ws) => {
    await caretBeside(page, EDIT, 'before')
    await page.keyboard.type('X')
    await caretBeside(page, EDIT, 'after')
    await page.keyboard.type('Y')
    await expect(chipOf(page, EDIT)).toHaveAttribute('contenteditable', 'false')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** we have X{=1+2}Y left\n')
    await caretBeside(page, EDIT, 'after')
    await page.keyboard.press('Enter')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** we have X{=1+2}\n')
    expect(workspaceText(ws.dir)).toContain('*** Y left\n')
  }, EDITING)
})

test('a row ending in a formula: a click past its end and Cmd+→ put the caret after it, and Enter there opens an empty row below (backlog #1564)', async () => {
  await withTree(async (page, ws) => {
    const end = 'a plain line {=1+2}'.length
    await editorOf(page, OTHER).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' {=1+2')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => drawn(chipOf(page, OTHER))).toBe('3')
    // Away, then back with a click past the row's end, and just right of the figure.
    await editorOf(page, EDIT).click()
    const box = present(await editorOf(page, OTHER).boundingBox())
    await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2)
    expect(await caretIn(page, OTHER)).toEqual({ offset: end, inBody: false, focused: true, open: false })
    await editorOf(page, EDIT).click()
    const chip = present(await chipOf(page, OTHER).boundingBox())
    await page.mouse.click(chip.x + chip.width + 3, chip.y + chip.height / 2)
    expect(await caretIn(page, OTHER)).toEqual({ offset: end, inBody: false, focused: true, open: false })
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    expect(await caretIn(page, OTHER)).toEqual({ offset: end, inBody: false, focused: true, open: false })
    // End moves no caret on a Mac (it scrolls): the caret stays after the formula.
    await page.keyboard.press('End')
    expect(await caretIn(page, OTHER)).toEqual({ offset: end, inBody: false, focused: true, open: false })
    // Backspace there opens the formula at its end (2.21); Esc closes it, the caret after it again.
    await page.keyboard.press('Backspace')
    expect(await caretIn(page, OTHER)).toEqual({ offset: end - 1, inBody: true, focused: true, open: true })
    await page.keyboard.press('Escape')
    expect(await caretIn(page, OTHER)).toEqual({ offset: end, inBody: false, focused: true, open: false })
    // Delete at the row's end, with no row below to join, changes nothing.
    await page.keyboard.press('Delete')
    expect(await caretIn(page, OTHER)).toEqual({ offset: end, inBody: false, focused: true, open: false })
    // Enter: the formula stays in its row, and the new row below is empty.
    const rows = await rowCount(page)
    await page.keyboard.press('Enter')
    await expect.poll(() => rowCount(page)).toBe(rows + 1)
    await expect(editorOf(page, OTHER)).not.toBeFocused()
    expect((await editorOf(page, OTHER).textContent())?.replace(/\u200B/gu, '')).toBe('a plain line {=1+2}')
    const focused = page.locator('.app-main .block-editor-input:focus')
    expect(((await focused.textContent()) ?? '').replace(/\u200B/gu, '')).toBe('')
    await page.keyboard.type('next')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line {=1+2}\n')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/\*\*\* next\n/u)
  }, EDITING)
})

test('a range selection across a chip lays its band over the value, as over the words, in both themes', async () => {
  await withTree(async (page) => {
    await expect.poll(() => drawn(chipOf(page, EDIT))).toBe('3')
    await editorOf(page, EDIT).click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+Shift+ArrowRight')
    await expect(chipOf(page, EDIT)).toHaveAttribute('data-in-selection', '')
    // The dotted line under the value lies over the band's foot: left out while the band is read.
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = '.inline-formula::after { text-decoration-line: none !important }'
      document.head.appendChild(style)
    })
    for (const theme of THEMES) {
      await setTheme(page, theme)
      // A selection made from the keyboard shows no selection toolbar, whose
      // shadow would lie over the band's top (backlog #1550: the click's late
      // frame once brought it, and the bands read 20 px on a 22.5 px line).
      await expect(page.locator('.floating-toolbar')).toHaveCount(0)
      const chip = await chipOf(page, EDIT).boundingBox()
      const line = await editorOf(page, EDIT).boundingBox()
      if (chip === null || line === null) throw new Error('no box')
      // The band's colour and extent in a column left of the value's figures, and in the space after "we".
      const space = await editorOf(page, EDIT).evaluate((el) => {
        const text = el.firstChild
        const r = document.createRange()
        r.setStart(text as Text, 2)
        r.setEnd(text as Text, 3)
        const b = r.getBoundingClientRect()
        return b.x + b.width / 2
      })
      const area = { x: line.x, y: line.y - 4, width: line.width, height: line.height + 8 }
      const px = await pixelsIn(page, area)
      const band = await mainColour(page, { x: space - 1, y: chip.y + chip.height / 2 - 2, width: 2, height: 4 })
      const extent = (x: number) => {
        let top = Number.NaN
        let bottom = Number.NaN
        for (let y = area.y; y < area.y + area.height; y += 1 / px.scale) {
          if (colourDistance(px.at(x, y), band) > 0.02) continue
          if (Number.isNaN(top)) top = y
          bottom = y
        }
        return { top, bottom }
      }
      const words = extent(space)
      const value = extent(chip.x + 0.5)
      const lineHeight = await editorOf(page, EDIT).evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
      const height = value.bottom - value.top + 1 / px.scale
      // The value's band is the line's, as a link's and a chip's are (D56): from the words' band's top, the line's height.
      // The words' own band runs on past the last line into the editor's padding, as it does beside a link.
      console.log(
        `the band over the value, ${theme}: top ${(value.top - words.top).toFixed(2)} px from the words’, ${height.toFixed(2)} px tall on a ${lineHeight} px line; the words’ ${(words.bottom - words.top + 1 / px.scale).toFixed(2)} px`,
      )
      expect(colourDistance(px.at(chip.x + chip.width / 2, chip.y + 1), band), theme).toBeLessThanOrEqual(0.02)
      expect(Math.abs(value.top - words.top), theme).toBeLessThanOrEqual(0.75)
      expect(Math.abs(height - lineHeight), theme).toBeLessThanOrEqual(0.75)
    }
  }, EDITING)
})

test('an open chip shows its formula, then its value after it on the line, within 0.75 px, in both themes', async () => {
  await withTree(async (page) => {
    await expect.poll(() => drawn(chipOf(page, EDIT))).toBe('3')
    await caretBeside(page, EDIT, 'after')
    await page.keyboard.press('ArrowLeft')
    await expect(chipOf(page, EDIT)).toHaveClass(/is-open/u)
    const close = chipOf(page, EDIT).locator('.formula-mark').last()
    await expect(close).toHaveAttribute('data-formula-value', '3')
    // The arrow is a symbol, set on no line of digits: the value alone is read, beside the body's digits.
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = '.inline-formula.is-open > .formula-mark:last-child::after { content: attr(data-formula-value) !important }'
      document.head.appendChild(style)
    })
    for (const theme of THEMES) {
      await setTheme(page, theme)
      const clip = await close.evaluate((mark) => {
        const box = mark.getBoundingClientRect()
        const r = document.createRange()
        r.selectNodeContents(mark)
        const brace = r.getBoundingClientRect()
        return { x: brace.right + 1, y: box.y - 2, width: box.right - brace.right - 1, height: box.height + 4 }
      })
      const value = await inkIn(page, clip)
      if (value === null) throw new Error('the value draws nothing')
      const digits = await textInk(page, chipOf(page, EDIT).locator('.formula-body'), '1')
      const dy = centre(value) - centre(digits)
      console.log(`an open chip's value against its body's digits, ${theme}: ${dy.toFixed(2)} px`)
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
    }
    await page.locator('.app-main').screenshot({ path: test.info().outputPath('open-chip.png') })
  }, EDITING)
})

const RENT = 'f5000000-0000-4000-a000-000000000021'
const COUNT = 'f5000000-0000-4000-a000-000000000022'
const LINE = 'f5000000-0000-4000-a000-000000000023'

/** Invented rows: a formula row with a name, a number, and a plain line to type a formula into. */
const ASSIST = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Rent =800
${drawer(RENT, ':KIND: formula\n')}*** 1240
${drawer(COUNT)}*** a plain line
${drawer(LINE)}`

const picker = (page: Page) => page.locator('.formula-picker')
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The picker's row whose title is `title`, a function's signature beside it or not. */
const option = (page: Page, title: string) =>
  page
    .locator('.formula-picker [role="option"]')
    .filter({ has: page.locator('.suggestion-row-title', { hasText: new RegExp(`^${escaped(title)}\u200B?(${escaped(title)}\\(.*)?$`) }) })
const signature = (page: Page) => page.locator('.formula-signature')
/** What an open chip draws after `→`, its spaces plain. */
const openValue = (page: Page, id: string) =>
  chipOf(page, id)
    .locator('.formula-mark')
    .last()
    .evaluate((el) => (el.getAttribute('data-formula-value') ?? '').replace(/\s/gu, ' '))
/** The open body's text, zero-width spaces aside. */
const bodyText = async (page: Page, id: string) => ((await chipOf(page, id).locator('.formula-body').textContent()) ?? '').replace(/\u200B/gu, '')

/** A new formula at the end of the plain line: ` {` then `=`, the chip open. */
async function newFormula(page: Page): Promise<void> {
  await editorOf(page, LINE).click()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
  await page.keyboard.type(' {')
  await page.keyboard.type('=')
  await expect(chipOf(page, LINE)).toHaveClass(/is-open/u)
}

test('{=su offers SUM; Enter puts it in and the signature shows; Esc closes the picker, then the chip', async () => {
  await withTree(async (page, ws) => {
    await newFormula(page)
    await page.keyboard.type('su')
    await expect(option(page, 'SUM')).toBeVisible()
    // The picker stands under the word, in the row's editor.
    const word = present(await chipOf(page, LINE).locator('.formula-body').boundingBox())
    const list = present(await picker(page).boundingBox())
    expect(Math.abs(list.x - word.x), 'the picker at the word').toBeLessThanOrEqual(24)
    expect(list.y).toBeGreaterThan(word.y)
    await expect(editorOf(page, LINE)).toHaveAttribute('aria-expanded', 'true')
    // The list is alphabetical, and SUBSTITUTE (a text function) comes before SUM: one step down.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect.poll(() => bodyText(page, LINE)).toBe('SUM(')
    await expect(chipOf(page, LINE)).toHaveClass(/is-open/u)
    await expect(signature(page)).toHaveText('SUM(number, …)')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('number')
    await page.keyboard.type('1,2)')
    await expect(signature(page)).toHaveCount(0)
    await expect.poll(() => openValue(page, LINE)).toBe('3')
    await page.keyboard.type('+su')
    await expect(picker(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker(page)).toHaveCount(0)
    await expect(chipOf(page, LINE)).toHaveClass(/is-open/u)
    await expect(editorOf(page, LINE)).not.toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    await expect(chipOf(page, LINE)).not.toHaveClass(/is-open/u)
    await expect.poll(() => drawn(chipOf(page, LINE))).toBe('3')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line {=SUM(1;2)}\n')
  }, ASSIST)
})

test('a pick made in the middle of a word in a chip replaces the whole word (backlog #1506)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM')
    await expect(option(page, 'SUM')).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    // The list is now SU's: SUBSTITUTE comes first, and SUM one step down (#1995).
    await expect(option(page, 'SUBSTITUTE')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect.poll(() => bodyText(page, LINE)).toBe('SUM(')
  }, ASSIST)
})

test('a node picked stands in the body as a pill with its value faint after it; the result follows', async () => {
  await withTree(async (page, ws) => {
    await newFormula(page)
    await page.keyboard.type('Ren')
    await expect(option(page, 'Rent')).toBeVisible()
    await page.keyboard.press('Enter')
    const pill = chipOf(page, LINE).locator('.formula-body .inline-link')
    await expect(pill).toHaveText('Rent')
    await expect(pill).toHaveAttribute('data-link-id', RENT)
    await expect(pill).toHaveAttribute('data-formula-value', '800')
    await page.keyboard.type('*2')
    await expect.poll(() => bodyText(page, LINE)).toBe('Rent*2')
    await expect.poll(() => openValue(page, LINE)).toBe('1 600')
    await page.keyboard.press('ArrowRight')
    await expect(chipOf(page, LINE)).not.toHaveClass(/is-open/u)
    // Closed, the pill keeps no value of its own.
    await expect(pill).not.toHaveAttribute('data-formula-value')
    await expect.poll(() => drawn(chipOf(page, LINE))).toBe('1 600')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** a plain line {=[[id:${RENT}][Rent]]*2}\n`)
  }, ASSIST)
})

test('a press on another row links it in the open formula, which keeps the caret', async () => {
  await withTree(async (page, ws) => {
    await newFormula(page)
    await page.keyboard.type('1+')
    const target = row(page, COUNT).locator('.block-title-cell')
    await editorOf(page, COUNT).hover()
    await expect(target).toHaveClass(/(^| )is-pointing-target( |$)/u)
    await editorOf(page, COUNT).click()
    await expect(chipOf(page, LINE).locator('.formula-body .inline-link')).toHaveAttribute('data-link-id', COUNT)
    await expect(editorOf(page, LINE)).toBeFocused()
    await expect(chipOf(page, LINE)).toHaveClass(/is-open/u)
    await expect.poll(() => openValue(page, LINE)).toBe('1 241')
    await page.keyboard.press('Escape')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** a plain line {=1+[[id:${COUNT}][1240]]}\n`)
  }, ASSIST)
})

test('the result follows the typing once it pauses, and stands on the body’s line with a pill’s value within 0.75 px, in both themes', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('Ren')
    await expect(option(page, 'Rent')).toBeVisible()
    await page.keyboard.press('Enter')
    await page.keyboard.type('+1+2')
    const typed = Date.now()
    // Asked once the typing has paused for 300 ms: not at the last key.
    expect(await openValue(page, LINE)).not.toBe('803')
    await expect.poll(() => openValue(page, LINE)).toBe('803')
    const waited = Date.now() - typed
    console.log(`the result after the last key: ${waited} ms`)
    expect(waited).toBeGreaterThanOrEqual(250)
    // The pill's value moved the words after it: the drawn caret follows, after the `2` typed last.
    const caretGap = () =>
      page.evaluate(() => {
        const caret = document.querySelector('.drawn-caret')?.getBoundingClientRect()
        const sel = getSelection()
        if (caret === undefined || sel === null || sel.rangeCount === 0) return null
        const r = sel.getRangeAt(0).cloneRange()
        r.setStart(r.startContainer, Math.max(0, r.startOffset - 1))
        return caret.x - r.getBoundingClientRect().right
      })
    await expect.poll(async () => Math.abs((await caretGap()) ?? 99)).toBeLessThanOrEqual(2)
    // Each faint value set on no line of digits but its own: the arrow is a symbol, left out.
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = '.inline-formula.is-open > .formula-mark:last-child::after { content: attr(data-formula-value) !important }'
      document.head.appendChild(style)
    })
    const close = chipOf(page, LINE).locator('.formula-mark').last()
    const pill = chipOf(page, LINE).locator('.formula-body .inline-link')
    await expect(pill).toHaveAttribute('data-formula-value', '800')
    /** The box a CSS value drawn after `el`'s own text takes. */
    const after = (el: Locator) =>
      el.evaluate((node) => {
        const box = node.getBoundingClientRect()
        const r = document.createRange()
        r.selectNodeContents(node)
        const own = r.getBoundingClientRect()
        return { x: own.right + 1, y: box.y - 2, width: box.right - own.right - 1, height: box.height + 4 }
      })
    /** The box a pill's value takes inside it: right of its label, inside its ground and its room (D166). */
    const inPill = (el: Locator) =>
      el.evaluate((node) => {
        const box = node.getBoundingClientRect()
        const r = document.createRange()
        r.selectNodeContents(node)
        const own = r.getBoundingClientRect()
        return { x: own.right + 1, y: box.y + 1, width: box.right - 4 - own.right - 1, height: box.height - 2 }
      })
    for (const theme of THEMES) {
      await setTheme(page, theme)
      const digits = await textInk(page, chipOf(page, LINE).locator('.formula-body'), '1')
      const result = await inkIn(page, await after(close))
      const value = await inkIn(page, await inPill(pill))
      if (result === null || value === null) throw new Error('a value draws nothing')
      const dyResult = centre(result) - centre(digits)
      const dyValue = centre(value) - centre(digits)
      console.log(`the live result against the body's digits, ${theme}: ${dyResult.toFixed(2)} px; the pill's value: ${dyValue.toFixed(2)} px`)
      expect(Math.abs(dyResult), `${theme}: ${dyResult.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(dyValue), `${theme}: ${dyValue.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      await page.locator('.app-main').screenshot({ path: test.info().outputPath(`live-${theme}.png`) })
    }
  }, ASSIST)
})

const TAG = 'f5000000-0000-4000-a000-000000000031'
const INVOICES = 'f5000000-0000-4000-a000-000000000032'
const PRICE = 'f5000000-0000-4000-a000-000000000033'
const QTY = 'f5000000-0000-4000-a000-000000000034'
const TOTAL = 'f5000000-0000-4000-a000-000000000035'
const TOTALLED = 'f5000000-0000-4000-a000-000000000036'
/** A tagged node with its Price and Qty, whose Total its tag's formula works out. */
const invoice = (title: string, at: string, price: string, qty: string) =>
  heading(4, `${title}  :invoice:`, at) +
  '***** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n' +
  `****** [[id:${PRICE}][Price]]\n******* ${price}\n****** [[id:${QTY}][Qty]]\n******* ${qty}\n`

/** Invented rows: a page of two invoices tagged #invoice, Totals 48 and 20, and a line to total them in. */
const TAGGED =
  heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  heading(3, 'invoices', INVOICES) +
  invoice('Invoice 1', 'f5000000-0000-4000-a000-000000000037', '12', '4') +
  invoice('Invoice 2', 'f5000000-0000-4000-a000-000000000038', '10', '2') +
  heading(4, 'the invoices total', TOTALLED) +
  heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  heading(3, 'invoice', TAG) +
  heading(4, 'Fields', 'f5000000-0000-4000-a000-000000000039', ':KIND: fields\n') +
  `***** [[ref:${PRICE}][Price]]\n***** [[ref:${QTY}][Qty]]\n***** [[ref:${TOTAL}][Total]]\n` +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  heading(3, 'Price', PRICE, ':TYPE: number\n') +
  heading(3, 'Qty', QTY, ':TYPE: number\n') +
  heading(3, 'Total', TOTAL, ':TYPE: number\n:SET_BY: formula\n') +
  heading(4, `=[@[[id:${PRICE}][Price]]]*[@[[id:${QTY}][Qty]]]`, 'f5000000-0000-4000-a000-000000000040', ':KIND: formula\n')

/** A new formula at the end of the invoices' line, the page opened: ` {` then `=`. */
async function totalFormula(page: Page): Promise<void> {
  await row(page, INVOICES).locator('.outline-item-bullet').first().dblclick()
  await editorOf(page, TOTALLED).click()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
  await page.keyboard.type(' {')
  await page.keyboard.type('=')
  await expect(chipOf(page, TOTALLED)).toHaveClass(/is-open/u)
}

test('a word typed before [ with no link says how to link a list (backlog #1563)', async () => {
  await withTree(async (page, ws) => {
    await totalFormula(page)
    await page.keyboard.type('SUM(invoice[Total])}')
    const chip = chipOf(page, TOTALLED)
    await expect(chip).not.toHaveClass(/is-open/u)
    await expect(chip).toHaveAttribute('data-formula-state', 'error')
    await expect(chip).toHaveAttribute('data-formula-words', '“invoice” isn’t linked to a node or a tag. Type @ and pick it from the list.')
    await expect.poll(() => workspaceText(ws.dir)).toContain('**** the invoices total {=SUM(invoice[Total])}\n')
  }, TAGGED)
})

test('an open formula over a tag previews what it shows closed, whichever row is picked; the tag is listed once, first (backlog #1567)', async () => {
  for (const pick of ['#invoice', 'invoices']) {
    await withTree(async (page, ws) => {
      await totalFormula(page)
      await page.keyboard.type('SUM(invoice', { delay: 40 })
      await expect(option(page, '#invoice')).toBeVisible()
      // The tag's own block is no row of its own beside its tag row, which stands first, highlighted, its nodes counted.
      await expect(option(page, 'invoice')).toHaveCount(0)
      await expect(option(page, '#invoice')).toContainText('2 nodes')
      const options = page.locator('.formula-picker [role="option"]')
      await expect(options.first()).toHaveAttribute('aria-selected', 'true')
      await expect(options.first().locator('.suggestion-row-title')).toHaveText(/^#invoice\u200B?$/u)
      const at = await options.evaluateAll(
        (els, title) => els.findIndex((el) => (el.querySelector('.suggestion-row-title')?.textContent ?? '').replace(/\u200B/gu, '') === title),
        pick,
      )
      for (let i = 0; i < at; i++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.keyboard.type('[Tot', { delay: 40 })
      await expect(option(page, 'Total')).toBeVisible()
      await page.keyboard.press('Enter')
      await page.keyboard.type(')')
      await expect.poll(() => openValue(page, TOTALLED), pick).toBe('68')
      await page.keyboard.type('}')
      await expect(chipOf(page, TOTALLED)).not.toHaveClass(/is-open/u)
      await expect.poll(() => drawn(chipOf(page, TOTALLED)), pick).toBe('68')
      const linked = pick === '#invoice' ? `[[id:${TAG}][invoice]]` : `[[id:${INVOICES}][invoices]]`
      await expect.poll(() => workspaceText(ws.dir)).toContain(`**** the invoices total {=SUM(${linked}[[[id:${TOTAL}][Total]]])}\n`)
    }, TAGGED)
  }
})

test('a page whose title holds a formula shows its value there, opens on a press, and the file keeps the formula', async () => {
  await withTree(async (page, ws) => {
    await row(page, SENTENCE).locator('.outline-item-bullet').dblclick()
    const title = page.locator('.app-main .hoist-title')
    await expect(title).toHaveCount(1)
    const chip = title.locator('.inline-formula')
    await expect.poll(() => drawn(chip)).toBe('1 240')
    await expect(chip).toHaveAttribute('data-formula-state', 'value')
    for (const theme of THEMES) {
      await setTheme(page, theme)
      await page.evaluate(() => {
        const style = document.createElement('style')
        style.dataset['probe'] = ''
        style.textContent = '.inline-formula::after { text-decoration-line: none !important }'
        document.head.appendChild(style)
      })
      const value = await elementInk(page, chip, 0)
      const words = await textInk(page, title, '5000')
      await page.evaluate(() => document.querySelector('style[data-probe]')?.remove())
      const dy = centre(value) - centre(words)
      console.log(`the title's value against its digits, ${theme}: ${dy.toFixed(2)} px`)
      expect(Math.abs(dy), `${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      await page.locator('.app-main').screenshot({ path: test.info().outputPath(`title-${theme}.png`) })
    }
    const box = present(await chip.boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(chip).toHaveClass(/is-open/u)
    await expect(title).toBeFocused()
    await expect
      .poll(() =>
        chip
          .locator('.formula-mark')
          .last()
          .evaluate((el) => (el.getAttribute('data-formula-value') ?? '').replace(/\s/gu, ' ')),
      )
      .toBe('1 240')
    // No picker in a title (a non-goal): a word typed opens none.
    await page.keyboard.type('*2')
    await expect(page.locator('.formula-picker')).toHaveCount(0)
    await page.keyboard.press('ArrowRight')
    await expect(chip).not.toHaveClass(/is-open/u)
    await expect.poll(() => drawn(chip)).toBe('2 480')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** we have {=[[id:${NUMBER}][1240]]*2} left of 5000\n`)
  })
})

test('in a page’s title, `{` then `=` opens a formula as in a row: its result shows as it is typed, and the file never holds it half-typed (backlog #1565)', async () => {
  await withTree(async (page, ws) => {
    await row(page, OTHER).locator('.outline-item-bullet').dblclick()
    const title = page.locator('.app-main .hoist-title')
    await expect(title).toHaveCount(1)
    await title.click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(', budget {')
    await page.keyboard.type('=')
    const chip = title.locator('.inline-formula')
    await expect(chip).toHaveClass(/is-open/u)
    await expect(title).toBeFocused()
    expect(await page.evaluate(() => getSelection()?.anchorNode?.parentElement?.closest('.inline-formula.is-open > .formula-body') != null)).toBe(true)
    await page.keyboard.type('1200*2')
    await expect
      .poll(() =>
        chip
          .locator('.formula-mark')
          .last()
          .evaluate((el) => (el.getAttribute('data-formula-value') ?? '').replace(/\s/gu, ' ')),
      )
      .toBe('2 400')
    // Saved as a formula while open: the file never holds `{=1200*2` as text.
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line, budget {=1200*2}\n')
    await page.keyboard.type('}')
    await expect(chip).not.toHaveClass(/is-open/u)
    await expect.poll(() => drawn(chip)).toBe('2 400')
    await expect(title.locator('.inline-formula')).toHaveCount(1)
    expect(await page.evaluate(() => getSelection()?.anchorNode?.parentElement?.closest('.inline-formula') == null)).toBe(true)
    await page.waitForTimeout(800)
    expect(workspaceText(ws.dir)).toContain('*** a plain line, budget {=1200*2}\n')
  }, EDITING)
})

test('text of several lines pasted from outside keeps each line’s formula, as chips and in the file (backlog #1570)', async () => {
  await withTree(async (page, ws) => {
    const rowsOf = () => page.locator('.app-main .outline-item-row .block-editor-input')
    // Two lines into the end of a row: the first joins it, the second makes a row.
    await ws.app.evaluate(({ clipboard }) => clipboard.writeText(' third {=3+4} plums\nfourth {=5*5} figs'))
    await editorOf(page, OTHER).click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.press('ControlOrMeta+v')
    await expect(chipOf(page, OTHER)).toHaveCount(1)
    await expect.poll(() => drawn(chipOf(page, OTHER))).toBe('7')
    const fourth = rowsOf().filter({ hasText: /^fourth/u })
    await expect(fourth.locator('.inline-formula')).toHaveCount(1)
    await expect.poll(() => fourth.locator('.inline-formula').evaluate((el) => el.getAttribute('data-formula-value'))).toBe('25')
    // An indented outline into an empty row: each row its formula, at its depth.
    await page.keyboard.press('Escape')
    await fourth.click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.press('Enter')
    await ws.app.evaluate(({ clipboard }) => clipboard.writeText('- fifth {=6+6} kiwis\n  - sixth {=7*7} limes'))
    await page.keyboard.press('ControlOrMeta+v')
    const sixth = rowsOf().filter({ hasText: /^sixth/u })
    await expect(sixth.locator('.inline-formula')).toHaveCount(1)
    await expect.poll(() => sixth.locator('.inline-formula').evaluate((el) => el.getAttribute('data-formula-value'))).toBe('49')
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** a plain line third {=3+4} plums\n')
    const text = workspaceText(ws.dir)
    expect(text).toContain('*** fourth {=5*5} figs\n')
    expect(text).toContain('*** fifth {=6+6} kiwis\n')
    expect(text).toContain('**** sixth {=7*7} limes\n')
    expect(text).not.toContain('{​=')
  }, EDITING)
})

const ONLY = 'f5000000-0000-4000-a000-000000000051'
const HOLDER = 'f5000000-0000-4000-a000-000000000052'
const NESTED_ONLY = 'f5000000-0000-4000-a000-000000000053'
/** Invented rows: a row holding only a formula, and the same inside a row of its own. */
const FORMULA_ONLY = `${EDITING}*** {=1+2}
${drawer(ONLY)}*** a holder
${drawer(HOLDER)}**** {=1+2}
${drawer(NESTED_ONLY)}`

test('a press right of a row holding only a formula puts the caret after it, nested too (backlog #1574)', async () => {
  await withTree(async (page) => {
    await row(page, HOLDER).locator('.outline-item-bullet').first().click()
    for (const id of [ONLY, NESTED_ONLY]) {
      await expect.poll(() => drawn(chipOf(page, id))).toBe('3')
      const chip = present(await chipOf(page, id).boundingBox())
      const box = present(await editorOf(page, id).boundingBox())
      for (const x of [chip.x + chip.width + 3, chip.x + chip.width + 60, box.x + box.width - 20]) {
        await editorOf(page, OTHER).click()
        await page.mouse.click(x, chip.y + chip.height / 2)
        expect(await caretIn(page, id)).toEqual({ offset: '{=1+2}'.length, inBody: false, focused: true, open: false })
      }
    }
  }, FORMULA_ONLY)
})

test('a half-typed [@ shows … while typed; closed, and opened by a press, its words name where it stops (backlog #1575)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('[@')
    // The row holds no property: the list says so.
    await expect(picker(page)).toContainText('This node has no properties.')
    await expect.poll(() => openValue(page, LINE)).toBe('…')
    await page.waitForTimeout(600)
    expect(await openValue(page, LINE)).toBe('…')
    await expect(chipOf(page, LINE)).not.toHaveAttribute('data-formula-words')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    const chip = chipOf(page, LINE)
    await expect(chip).not.toHaveClass(/is-open/u)
    await expect(chip).toHaveAttribute('data-formula-state', 'error')
    await expect(chip).toHaveAttribute('data-formula-words', 'This formula stops after “[@”. Finish it there.')
    // A press on its token opens it, showing the error and its words.
    await chip.click()
    await expect(chip).toHaveClass(/is-open/u)
    await expect.poll(() => openValue(page, LINE)).toBe('#ERROR!')
    await expect(chip).toHaveAttribute('data-formula-words', 'This formula stops after “[@”. Finish it there.')
  }, ASSIST)
})

test('an accent made by a dead key inside an open formula keeps the chip, and the rest of the formula lands inside it', async () => {
  await withTree(async (page, ws) => {
    const plain = editorOf(page, PLAIN)
    await plain.click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' diz {=IF(1="hey","sim","n')
    // `~` then `a`, as the Portuguese layout sends them: a composition, ended by the commit.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: '~', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.imeSetComposition', { text: 'ã', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.insertText', { text: 'ã' })
    await expect(page.locator('.app-main .inline-formula.is-open')).toHaveCount(1)
    await page.keyboard.type('o")')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(chipOf(page, PLAIN)).toHaveCount(1)
    expect(await drawn(chipOf(page, PLAIN))).toBe('não')
    // The stored form's zero-width escapes are no part of the formula.
    await expect.poll(() => workspaceText(ws.dir).replace(/\u200b/gu, '')).toContain('a plain line diz {=IF(1="hey";"sim";"não")}')
  })
})
