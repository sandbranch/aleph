// A link to a named value in a formula draws as a pill (backlog #1653,
// docs/plans/formula-name-pills.md, design-system D166), in the packaged app.
// The file keeps `[[id:…][Isto]]`; the window shows one pill on a reference
// chip's ground, the node's name in the pill's ink and, while the formula is
// edited, its value in the muted ink inside it. A link to a page holds its name alone,
// and so does a formula's page title. The pill's value stands on the row's
// digits, its ground is --accent-wash and the row keeps its height, in both
// themes. Hover draws the link's line under the name alone; a press opens the
// named value. A range selection across a formula is one even band, the
// line's height, on one line and wrapped, in both themes. The caret crosses a
// pill in one key, Backspace takes it whole and undo brings it back with its
// value, a copy carries the link, a dead-key accent beside it keeps it, and a
// rename of the named value renames its label.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, workspaceText, type Workspace } from './workspace.js'
import { colourDistance, inkIn, mainColour, pixelsIn, textInk, type Ink, type Rgb } from './ink.js'
import { bandAt, bandGaps, gapRuns } from './selection-band.js'
import { drawer } from '../test-support/org-headings.js'
import { present } from '@aleph/shared'

const at = (n: number) => `f7000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const ISTO = at(1)
const AQUILO = at(2)
const AQUELOUTRO = at(3)
const FEES = at(4)
const TOTAL = at(7)
const DOUBLE = at(8)
const FEES_TOTAL = at(9)
const WIDE = at(10)
const SENTENCE = at(11)
const PLAIN = at(12)

const FORMULA = ':KIND: formula\n'
const ISTO_LINK = `[[id:${ISTO}][Isto]]`
const THREE = `${ISTO_LINK}+[[id:${AQUILO}][Aquilo]]+[[id:${AQUELOUTRO}][Aqueloutro]]`

/** Invented rows: three named values, a page of two numbers, four formulas reading them, a sentence, a plain line. */
const TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Isto=20
${drawer(ISTO, FORMULA)}*** Aquilo=30
${drawer(AQUILO, FORMULA)}*** Aqueloutro=40
${drawer(AQUELOUTRO, FORMULA)}*** Fees
${drawer(FEES)}**** 12
${drawer(at(5))}**** 30
${drawer(at(6))}*** total=${ISTO_LINK}*[[id:${AQUILO}][Aquilo]]/[[id:${AQUELOUTRO}][Aqueloutro]]
${drawer(TOTAL, FORMULA)}*** double=${ISTO_LINK}*2
${drawer(DOUBLE, FORMULA)}*** fees=SUM([[id:${FEES}][Fees]])
${drawer(FEES_TOTAL, FORMULA)}*** wide=${Array(5).fill(THREE).join('+')}
${drawer(WIDE, FORMULA)}*** we have {=${ISTO_LINK}*2} left
${drawer(SENTENCE)}*** a plain line
${drawer(PLAIN)}`

const THEMES = ['light', 'dark'] as const

/** A row on the page, by its block. */
const row = (page: Page, id: string) => page.locator(`.app-main .outline-item-row[data-row-block-id="${id}"]`).first()
const editorOf = (page: Page, id: string) => row(page, id).locator('.block-editor-input')
const linksOf = (page: Page, id: string) => editorOf(page, id).locator('.inline-link')
const lines = (ws: Workspace) => workspaceText(ws.dir).replace(/\u200B/gu, '')

async function withTree(fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launchWith(TREE)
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

/** A formula row opened for editing by a press on its rest view, the caret at its end. */
async function edit(page: Page, id: string): Promise<void> {
  await row(page, id).locator('.formula-rest').click()
  await expect(editorOf(page, id)).toBeFocused()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
}

/** A token resolved as a colour, the way the page resolves it (never `getPropertyValue`). */
const resolved = (page: Page, token: string) =>
  page.evaluate((t) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${t})`
    document.body.appendChild(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  }, token)

/** A token's colour as the screen draws it, read from a probe square at the window's corner. */
async function drawnToken(page: Page, token: string): Promise<Rgb> {
  await page.evaluate((t) => {
    const probe = document.createElement('div')
    probe.id = 'token-probe-1653'
    probe.style.cssText = `position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;background:var(${t})`
    document.body.appendChild(probe)
  }, token)
  const colour = await mainColour(page, { x: 4, y: 4, width: 8, height: 8 })
  await page.evaluate(() => document.getElementById('token-probe-1653')?.remove())
  return colour
}

/** A link's look: its ground, its line, its value's content, display and ink, and its text. */
const lookOf = (link: Locator) =>
  link.evaluate((el) => {
    const s = getComputedStyle(el)
    const after = getComputedStyle(el, '::after')
    return {
      ground: s.backgroundColor,
      line: s.borderBottomStyle,
      after: after.content,
      afterDisplay: after.display,
      afterInk: after.color,
      text: el.textContent,
    }
  })

/** The whole editor selected, as one range, then a pause for the band's marks. */
async function selectAll(page: Page, editor: Locator): Promise<void> {
  await editor.evaluate((el) => {
    getSelection()?.setBaseAndExtent(el, 0, el, el.childNodes.length)
  })
  await page.waitForTimeout(400)
}

/** The right edge of a link's own text: its label, before the value drawn after it. */
const labelRight = (link: Locator) =>
  link.evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().right
  })

const centre = (ink: Ink) => (ink.top + ink.bottom) / 2

test('a range selection across a formula washes each pill whole, in one even band the line’s height, on one line and wrapped, in both themes', async () => {
  await withTree(async (page) => {
    for (const id of [TOTAL, WIDE]) {
      await edit(page, id)
      const editor = editorOf(page, id)
      const links = linksOf(page, id)
      await expect.poll(() => links.evaluateAll((all) => all.every((l) => l.hasAttribute('data-formula-value')))).toBe(true)
      if (id === WIDE) {
        const { cell, lineHeight } = await editor.evaluate((el) => ({
          cell: el.closest('.block-title-cell')?.getBoundingClientRect().height ?? 0,
          lineHeight: parseFloat(getComputedStyle(el).lineHeight),
        }))
        expect(cell, 'the wide formula wraps').toBeGreaterThanOrEqual(2 * lineHeight)
      }
      await selectAll(page, editor)
      for (const theme of THEMES) {
        await setTheme(page, theme)
        const reading = await bandGaps(page, editor)
        const pill = present(await links.first().boundingBox())
        const text = present(await editor.boundingBox())
        const inPill = await bandAt(page, editor, pill.x + pill.width / 2)
        const onText = await bandAt(page, editor, text.x + 3)
        const px = await pixelsIn(page, { x: text.x, y: pill.y, width: pill.x + pill.width - text.x, height: pill.height })
        const name = id === TOTAL ? 'total' : 'wide'
        console.log(
          `${name}, ${theme}: ${reading.lines} line(s), ${reading.columns} columns, ${reading.gaps.length} gaps` +
            `${reading.gaps.length > 0 ? ` (${gapRuns(reading.gaps).join('; ')})` : ''}; ` +
            `the band in a pill's column from ${inPill.top.toFixed(2)} px, ${inPill.height.toFixed(2)} px high, ` +
            `on its text from ${onText.top.toFixed(2)} px, ${onText.height.toFixed(2)} px high, on a ${reading.lineHeight} px line; ` +
            `its colour in the pill ${px.at(pill.x + 2, pill.y + 1).join(',')}, on the text ${px.at(text.x + 1, pill.y + 1).join(',')}`,
        )
        expect(gapRuns(reading.gaps), `${name}, ${theme}`).toEqual([])
      }
      await setTheme(page, 'light')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    }
  })
})

test('a link to a named value in a formula row is one pill holding its name and value; a link to a page holds its name alone', async () => {
  await withTree(async (page, ws) => {
    const before = workspaceText(ws.dir)
    await edit(page, TOTAL)
    const links = linksOf(page, TOTAL)
    await expect(links).toHaveCount(3)
    const values = ['20', '30', '40']
    for (const [i, value] of values.entries()) await expect(links.nth(i)).toHaveAttribute('data-formula-value', value)
    const wash = await resolved(page, '--accent-wash')
    const quiet = await resolved(page, '--ink-muted')
    for (const [i, [name, value]] of (
      [
        ['Isto', '20'],
        ['Aquilo', '30'],
        ['Aqueloutro', '40'],
      ] as const
    ).entries()) {
      const look = await lookOf(links.nth(i))
      expect(look.ground, name).toBe(wash)
      expect(look.line, name).toBe('none')
      expect(look.after, name).toBe(`"${value}"`)
      expect(look.afterDisplay, name).toBe('inline-block')
      expect(look.afterInk, name).toBe(quiet)
      expect(look.text, name).toBe(name)
    }
    expect((await editorOf(page, TOTAL).textContent())?.replace(/\u200B/gu, '')).toBe('total=Isto*Aquilo/Aqueloutro')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await edit(page, FEES_TOTAL)
    const fees = linksOf(page, FEES_TOTAL)
    await expect(fees).toHaveCount(1)
    await page.waitForTimeout(800)
    await expect(fees).not.toHaveAttribute('data-formula-value')
    expect((await lookOf(fees)).ground).toBe(wash)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(800)
    expect(workspaceText(ws.dir)).toBe(before)
  })
})

test('a pill’s ground, name and value stand on the line within 0.75 px, its ground is --accent-wash, and the row keeps its height, in both themes', async () => {
  await withTree(async (page) => {
    await edit(page, DOUBLE)
    const editor = editorOf(page, DOUBLE)
    const link = linksOf(page, DOUBLE)
    await expect(link).toHaveAttribute('data-formula-value', '20')
    for (const theme of THEMES) {
      await setTheme(page, theme)
      const box = present(await link.boundingBox())
      const digits = await textInk(page, editor, '2')
      // The value's ink, inside the pill: the clip's corner is the pill's ground.
      const right = await labelRight(link)
      const valueClip = { x: right + 1, y: box.y + 1, width: box.x + box.width - 4 - (right + 1), height: box.height - 2 }
      const value = present(await inkIn(page, valueClip))
      const dValue = centre(value) - centre(digits)
      // The ground's extent in the pill's left room.
      const cell = present(await row(page, DOUBLE).locator('.block-title-cell').boundingBox())
      const px = await pixelsIn(page, { x: cell.x, y: cell.y, width: cell.width, height: cell.height })
      const rowGround = px.at(cell.x + cell.width - 4, box.y + box.height / 2)
      const step = 1 / px.scale
      let top = Infinity
      let bottom = -Infinity
      for (let y = cell.y; y < cell.y + cell.height; y += step) {
        if (colourDistance(px.at(box.x + 2, y + step / 2), rowGround) < 0.03) continue
        top = Math.min(top, y)
        bottom = Math.max(bottom, y + step)
      }
      const dGround = (top + bottom) / 2 - centre(digits)
      const room = await mainColour(page, { x: box.x + 1, y: box.y + box.height / 2 - 2, width: 2, height: 4 })
      const wash = await drawnToken(page, '--accent-wash')
      // The value's ink: its pixel standing furthest from the pill's ground.
      const ink = await pixelsIn(page, valueClip)
      let inkFromGround = 0
      for (let x = valueClip.x; x < valueClip.x + valueClip.width; x += step) {
        for (let y = valueClip.y; y < valueClip.y + valueClip.height; y += step) inkFromGround = Math.max(inkFromGround, colourDistance(ink.at(x, y), room))
      }
      console.log(
        `${theme}: the value against the digits ${dValue.toFixed(2)} px; the ground (${top.toFixed(2)} to ${bottom.toFixed(2)}, ${(bottom - top).toFixed(2)} px) against them ${dGround.toFixed(2)} px; ` +
          `the ground ${colourDistance(room, wash).toFixed(3)} from --accent-wash and ${colourDistance(room, rowGround).toFixed(3)} OKLab from the row's; the value's ink ${inkFromGround.toFixed(3)} from the pill's ground`,
      )
      expect(colourDistance(room, wash), `${theme}: ${room.join(',')} against ${wash.join(',')}`).toBeLessThan(0.02)
      expect(Math.abs(dValue), `${theme}: the value ${dValue.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(dGround), `${theme}: the ground ${dGround.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      expect(inkFromGround, theme).toBeGreaterThanOrEqual(0.2)
      const height = await row(page, DOUBLE)
        .locator('.block-title-cell')
        .evaluate((el) => {
          const editorEl = el.querySelector('.block-editor-input')
          if (editorEl === null) throw new Error('no editor')
          return {
            cell: el.getBoundingClientRect().height,
            line: parseFloat(getComputedStyle(editorEl).lineHeight),
            pad: parseFloat(getComputedStyle(el).paddingTop),
          }
        })
      console.log(`${theme}: the cell ${height.cell.toFixed(2)} px on a ${height.line} px line, padded ${height.pad} px`)
      expect(Math.abs(height.cell - (height.line + 2 * height.pad))).toBeLessThanOrEqual(0.5)
    }
  })
})

test('hover draws a line under a pill’s name alone; a press opens the named value', async () => {
  await withTree(async (page) => {
    await edit(page, DOUBLE)
    const link = linksOf(page, DOUBLE)
    await expect(link).toHaveAttribute('data-formula-value', '20')
    await link.hover()
    const accent = await resolved(page, '--accent')
    const look = await link.evaluate((el) => ({
      line: getComputedStyle(el).textDecorationLine,
      colour: getComputedStyle(el).textDecorationColor,
      after: getComputedStyle(el, '::after').textDecorationLine,
    }))
    expect(look.line).toBe('underline')
    expect(look.colour).toBe(accent)
    expect(look.after).toBe('none')
    const box = present(await link.boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.locator('.app-main:not(.app-main--side) .hoist-title')).toHaveText([/Isto/u])
  })
})

test('a sentence’s open formula and a formula’s page title draw the same pill', async () => {
  await withTree(async (page) => {
    const wash = await resolved(page, '--accent-wash')
    const chip = row(page, SENTENCE).locator('.inline-formula').first()
    await chip.click()
    await expect(chip).toHaveClass(/is-open/u)
    const pill = chip.locator('.formula-body .inline-link')
    await expect(pill).toHaveAttribute('data-formula-value', '20')
    expect((await lookOf(pill)).ground).toBe(wash)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await row(page, DOUBLE).locator('.outline-item-bullet').first().dblclick()
    const title = page.locator('.app-main:not(.app-main--side) .hoist-title')
    // The pill shows once the caret is in the title; at rest the title is the name and value.
    await page.locator('.app-main:not(.app-main--side) .hoist-title-wrapper .formula-rest').click()
    const titlePill = title.locator('.inline-link')
    await expect(titlePill).toHaveCount(1)
    await expect(titlePill).toHaveAttribute('data-formula-value', '20')
    expect((await lookOf(titlePill)).ground).toBe(wash)
  })
})

/** The text before the caret in `editor`, zero-width spaces left out. */
const beforeCaret = (editor: Locator) =>
  editor.evaluate((el) => {
    const sel = getSelection()
    if (sel === null || sel.rangeCount === 0) return null
    const before = document.createRange()
    before.selectNodeContents(el)
    const r = sel.getRangeAt(0)
    before.setEnd(r.startContainer, r.startOffset)
    return before.toString().replace(/\u200B/gu, '')
  })

test('the caret crosses a pill in one key; Backspace after it takes it whole, and undo brings it back with its value; a copy carries the link', async () => {
  await withTree(async (page, ws) => {
    await edit(page, DOUBLE)
    const editor = editorOf(page, DOUBLE)
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => beforeCaret(editor)).toBe('double=Isto')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => beforeCaret(editor)).toBe('double=')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => beforeCaret(editor)).toBe('double=Isto')
    await page.keyboard.press('Backspace')
    await expect(editor.locator('.inline-link')).toHaveCount(0)
    await expect.poll(() => lines(ws)).toContain('*** double=*2\n')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(editor.locator('.inline-link')).toHaveAttribute('data-formula-value', '20')
    await expect.poll(() => lines(ws)).toContain(`*** double=${ISTO_LINK}*2\n`)
    await selectAll(page, editor)
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => ws.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`double=${ISTO_LINK}*2`)
  })
})

test('a dead-key accent after a pill keeps the pill and its value, and the file holds the link', async () => {
  await withTree(async (page, ws) => {
    await edit(page, DOUBLE)
    await page.keyboard.type('&"')
    await page.waitForTimeout(800)
    const link = linksOf(page, DOUBLE)
    // `~` then `a`, as the Portuguese layout sends them: a composition, ended by the commit.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: '~', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.imeSetComposition', { text: 'ã', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.insertText', { text: 'ã' })
    // Before the values' next read, 300 ms after a pause.
    await expect(link).toHaveAttribute('data-formula-value', '20', { timeout: 100 })
    await expect(link).toHaveCount(1)
    await page.keyboard.type('"')
    await page.keyboard.press('Escape')
    await expect.poll(() => lines(ws)).toContain(`*** double=${ISTO_LINK}*2&"ã"\n`)
  })
})

test('renaming the named value renames its pill, and the file follows', async () => {
  await withTree(async (page, ws) => {
    await row(page, ISTO).locator('.formula-rest').click()
    await expect(editorOf(page, ISTO)).toBeFocused()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.press('Delete')
    await page.keyboard.type('E')
    await expect.poll(() => editorOf(page, ISTO).textContent()).toMatch(/^Esto=20\u200B?$/u)
    await page.keyboard.press('Escape')
    await edit(page, TOTAL)
    await expect(linksOf(page, TOTAL).first()).toHaveText('Esto')
    await expect.poll(() => lines(ws)).toContain(`[[id:${ISTO}][Esto]]`)
  })
})
