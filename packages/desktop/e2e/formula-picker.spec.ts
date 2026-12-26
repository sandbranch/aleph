// The formula picker and the signature (FX3 step 7,
// docs/plans/fx3-picking-and-pointing.md 2.5 to 2.7 and 2.11), in the
// packaged app, on an invented page.
//
// A word typed in a formula opens a list under it: the functions and words
// that fit the place, then the nodes, each node with the value it would bring.
// ↓ and ↑ move the highlight, Enter and Tab put it in, Esc closes the list and
// keeps the word. `@` opens it for nodes alone, with a search that spans
// words. The formula being edited, and every formula that reads it, is never
// offered. While the caret is inside a function's parentheses, a label above
// the line shows its signature, the argument under the caret in bold. The
// editor's ARIA follows both. The values stand on their titles' capitals
// within 0.75 px, and the signature's inks stand off the glass and off each
// other, from the pixels, in both themes.
//
// Nodes and lists (FX6 step 8, docs/plans/fx6-nodes-and-lists.md): where a
// function takes a node the list offers THIS, PARENT and ANCESTOR, and nodes
// by a word or an `@`, each as its link; a `[` after `REFS(node,` lists
// every property by name, and a pick writes its link with no `@`; SIBLINGS
// and ANCESTORS are offered where CHILDREN is; the list functions come with
// their words and their arguments. A `[` after a list worked out as the
// formula runs (`SIBLINGS[`, `REFS(node)[`) lists every property too, and a
// pick, or a `]` typed on a name, links it, so the formula reads the
// property across that list; after a name LET binds to a list it does the
// same (#1709).

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchOn, workspaceText, type Workspace } from './workspace.js'
import { colourDistance, mainColour, pixelsIn, textInk, type Ink, type Rgb } from './ink.js'
import { drawer } from '../test-support/org-headings.js'
import { present } from '@aleph/shared'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const GROCERIES = 'f3000000-0000-4000-a000-000000000001'
const TOTAL = 'f3000000-0000-4000-a000-000000000008'
const DOUBLE = 'f3000000-0000-4000-a000-000000000009'
const FORMULA = ':KIND: formula\n'

const TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Groceries
${drawer(GROCERIES)}**** 12.40
${drawer('f3000000-0000-4000-a000-000000000002')}**** 8.15
${drawer('f3000000-0000-4000-a000-000000000003')}**** 23.00
${drawer('f3000000-0000-4000-a000-000000000004')}*** Groceries for the weekend
${drawer('f3000000-0000-4000-a000-000000000005')}*** Summer trip
${drawer('f3000000-0000-4000-a000-000000000006')}*** Rent =800
${drawer('f3000000-0000-4000-a000-000000000007', FORMULA)}*** Total =SUM(ABOVE)
${drawer(TOTAL, FORMULA)}*** Double =[[id:${TOTAL}][Total]]*2
${drawer(DOUBLE, FORMULA)}*** a plain line
${drawer('f3000000-0000-4000-a000-000000000010')}`

const exactly = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\u200B?$`)
const picker = (page: Page) => page.locator('.formula-picker')
const options = (page: Page) => page.locator('.formula-picker [role="option"]')
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The picker's row whose title is `title`: a function's title is followed by its signature, in the same line. */
const option = (page: Page, title: string) =>
  options(page).filter({ has: page.locator('.suggestion-row-title', { hasText: new RegExp(`^${escaped(title)}\u200B?(${escaped(title)}\\(.*)?$`) }) })
const signature = (page: Page) => page.locator('.formula-signature')
const focusedText = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement).textContent.replace(/\u200B/g, ''))
const focused = (page: Page) => page.locator('.app-main .block-editor-input:focus')
const row = (page: Page, id: string) => page.locator(`.app-main .outline-item-row[data-row-block-id="${id}"]`).first()
const rest = (page: Page, id: string) => row(page, id).locator('.formula-rest')

async function withTree(fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launch(TREE)
  try {
    await gotoSection(ws.page, 'Notebook')
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** A new formula row after the line `after` (the last line by default), its `=` typed, the caret after it. */
async function newFormula(page: Page, after = 'a plain line'): Promise<void> {
  await page
    .locator('.app-main .block-editor-input', { hasText: exactly(after) })
    .first()
    .click()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
  await page.keyboard.press('Enter')
  await expect.poll(() => focusedText(page)).toBe('')
  await page.keyboard.type('=')
  await expect(page.locator('.app-main .outline-item-row:has(.block-editor-input:focus) [data-glyph]')).toHaveAttribute('data-glyph', 'formula')
}

/** Moves the highlight down onto the row titled `title`. */
async function highlight(page: Page, title: string): Promise<void> {
  await expect(option(page, title)).toBeVisible()
  // Each row's title alone, without a function's signature beside it.
  const titles = await options(page).evaluateAll((els) => els.map((el) => el.querySelector('.suggestion-row-title')?.firstChild?.textContent ?? ''))
  const at = titles.findIndex((t) => t.replace(/\u200B/g, '') === title)
  expect(at, `"${title}" among ${titles.join(', ')}`).toBeGreaterThanOrEqual(0)
  const now = await options(page).evaluateAll((els) => els.findIndex((el) => el.getAttribute('aria-selected') === 'true'))
  for (let i = now; i < at; i++) await page.keyboard.press('ArrowDown')
  await expect(option(page, title)).toHaveAttribute('aria-selected', 'true')
}

test('=SUM lists SUM and SUMIF under Functions with their descriptions; Enter types SUM( and the signature marks number', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM')
    await expect(option(page, 'SUM')).toContainText('Adds up numbers and lists')
    await expect(option(page, 'SUMIF')).toContainText('Adds up the nodes in a list that meet a criterion')
    // The node found for the word comes after the pause, under its own label.
    await expect(option(page, 'Summer trip')).toBeVisible()
    await expect(picker(page).locator('.global-search-group-label')).toHaveText(['Functions', 'Nodes'])
    await expect(options(page).first()).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=SUM(')
    await expect(picker(page)).toHaveCount(0)
    await expect(signature(page)).toHaveText('SUM(number, …)')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('number')
    await page.keyboard.type('1)')
    await expect(signature(page)).toHaveCount(0)
  })
})

test('a number place lists SUM(Groceries) and the numbers under it with their values, never the prose row; an any place lists it', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('1+Gro')
    await expect(option(page, 'SUM(Groceries)')).toBeVisible()
    await expect(option(page, '12.40').locator('.suggestion-row-value')).toHaveText('12.4')
    await expect(option(page, '23.00').locator('.suggestion-row-value')).toHaveText('23')
    // A value that repeats the title is left out.
    await expect(option(page, '8.15')).toBeVisible()
    await expect(option(page, '8.15').locator('.suggestion-row-value')).toHaveCount(0)
    await expect(option(page, 'Groceries for the weekend')).toHaveCount(0)
    // The list's count, and its sum once highlighted.
    await expect(option(page, 'SUM(Groceries)').locator('.suggestion-row-value')).toHaveText(/^3 nodes/)
    await highlight(page, 'SUM(Groceries)')
    await expect(option(page, 'SUM(Groceries)').locator('.suggestion-row-value')).toHaveText('3 nodes · 43.55')

    // ↓ onto a number, then Enter: its link goes in, and at rest the formula shows its value.
    await highlight(page, '23.00')
    await page.keyboard.press('Enter')
    await expect(focused(page).locator('.inline-link')).toHaveText('23.00')
    await expect.poll(() => focusedText(page)).toBe('=1+23.00')
    await page.keyboard.press('Escape')
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('24') })).toHaveCount(1)

    await newFormula(page)
    await page.keyboard.type('Gro')
    await expect(option(page, 'Groceries for the weekend')).toBeVisible()
  })
})

test('a formula typed as a row of Groceries counts the list without itself, as its sum adds the rows (backlog #1507)', async () => {
  await withTree(async (page) => {
    // A node with children loads folded: Groceries opened first.
    await row(page, GROCERIES).locator('.outline-item-bullet').click()
    await expect(page.locator('.app-main .block-editor-input', { hasText: exactly('23.00') })).toBeVisible()
    await newFormula(page, '23.00')
    await page.keyboard.type('1+Gro')
    await highlight(page, 'SUM(Groceries)')
    await expect(option(page, 'SUM(Groceries)').locator('.suggestion-row-value')).toHaveText('3 nodes · 43.55')
  })
})

test('while editing, a link to a list shows its name once; a link to a number shows the value it reads (backlog #1508)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM(Gro')
    await highlight(page, 'Groceries')
    await page.keyboard.press('Enter')
    await page.keyboard.type(',@12.40')
    await highlight(page, '12.40')
    await page.keyboard.press('Enter')
    const links = focused(page).locator('.inline-link')
    await expect(links).toHaveText(['Groceries', '12.40'])
    // Both values are read in one answer: once 12.40 shows 12.4, Groceries has been answered too.
    await expect(links.nth(1)).toHaveAttribute('data-formula-value', '12.4')
    await expect(links.nth(0)).not.toHaveAttribute('data-formula-value')
  })
})

test('a formula with no name is offered and linked by its text after the =, never ==12*3 (backlog #1509)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('12*3')
    // Enter makes a plain row below the formula; = makes it a formula.
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('')
    await page.keyboard.type('=@')
    await highlight(page, '12*3')
    await page.keyboard.press('Enter')
    await expect(focused(page).locator('.inline-link')).toHaveText('12*3')
    await expect.poll(() => focusedText(page)).toBe('=12*3')
  })
})

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Today and another day of this month in the Calendar, today holding Groceries with its rows and a plain line. */
function calendarTree(): string {
  const now = new Date(NOW)
  const y = now.getFullYear()
  const m = now.getMonth() + 1
  const pad = (n: number) => String(n).padStart(2, '0')
  const heading = (d: number) => `***** ${y}-${pad(m)}-${pad(d)} ${present(WEEKDAYS[new Date(y, m - 1, d).getDay()])}\n`
  const today = now.getDate()
  const other = today === 1 ? 2 : 1
  const days = [
    { d: other, rows: '****** a row of another day\n' },
    { d: today, rows: '****** Groceries\n******* 12.40\n******* 8.15\n****** a plain line\n' },
  ].sort((a, b) => a.d - b.d)
  return `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${y}
**** ${y}-${pad(m)} ${present(MONTH_NAMES[m - 1])}
${days.map((x) => heading(x.d) + x.rows).join('')}`
}

test('in a day, @ with nothing typed lists the day’s rows and stops, never the days beside it (backlog #1510)', async () => {
  const ws = await launch(calendarTree())
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    await newFormula(page)
    await page.keyboard.type('@')
    await expect(option(page, 'Groceries')).toBeVisible()
    // Past the pause every row has been asked for and answered.
    await page.waitForTimeout(800)
    const titles = await options(page).evaluateAll((els) =>
      els.map((el) => (el.querySelector('.suggestion-row-title')?.firstChild?.textContent ?? '').replace(/\u200B/g, '')),
    )
    expect(titles).toEqual(['a plain line', 'Groceries'])
  } finally {
    await ws.close()
  }
})

/** Rent and Fuel, named formulas, two levels down a folded Budget; a plain line beside it. */
const FAR_TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Budget
${drawer('f3100000-0000-4000-a000-000000000001')}**** Housing
${drawer('f3100000-0000-4000-a000-000000000002')}***** Rent =800
${drawer('f3100000-0000-4000-a000-000000000003', FORMULA)}***** Fuel =40
${drawer('f3100000-0000-4000-a000-000000000004', FORMULA)}*** a plain line
${drawer('f3100000-0000-4000-a000-000000000005')}`

test('a named formula out of sight is found by part of its name, and listed by @ with nothing typed after the rows beside (backlog #1513)', async () => {
  const ws = await launch(FAR_TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await expect(page.locator('.app-main .block-editor-input', { hasText: exactly('Rent =800') })).toHaveCount(0)
    await newFormula(page)
    await page.keyboard.type('@')
    await expect(option(page, 'Rent')).toBeVisible()
    await expect(option(page, 'Fuel')).toBeVisible()
    await expect(option(page, 'Rent').locator('.suggestion-row-value')).toHaveText('800')
    const titles = await options(page).evaluateAll((els) =>
      els.map((el) => (el.querySelector('.suggestion-row-title')?.firstChild?.textContent ?? '').replace(/\u200B/g, '')),
    )
    // The rows beside the formula first, then the named formulas.
    expect(titles.indexOf('a plain line')).toBe(0)
    expect(titles.indexOf('Rent')).toBeGreaterThan(titles.indexOf('Budget'))
    expect(titles.indexOf('Fuel')).toBeGreaterThan(titles.indexOf('Budget'))
    // Part of the name finds it too, and its link goes in.
    await page.keyboard.press('Backspace')
    await page.keyboard.type('1+Ren')
    await expect(option(page, 'Rent').locator('.suggestion-row-value')).toHaveText('800')
    await highlight(page, 'Rent')
    await page.keyboard.press('Enter')
    await expect(focused(page).locator('.inline-link')).toHaveText('Rent')
    await page.keyboard.press('Escape')
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('801') })).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('a pick made in the middle of a word replaces the whole word, never keeping the letters after the caret (backlog #1506)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM')
    await expect(option(page, 'SUM')).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    // The list is now SU's: SUBSTITUTE comes first, and SUM one step down (#1995).
    await expect(option(page, 'SUBSTITUTE')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=SUM(')
  })
})

test('Tab puts the highlighted one in', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM')
    await expect(option(page, 'SUM')).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(option(page, 'SUMIF')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Tab')
    await expect.poll(() => focusedText(page)).toBe('=SUMIF(')
    // The row stayed where it was: Tab didn't indent it.
    await expect(page.locator('.app-main .outline-item-row:has(.block-editor-input:focus)')).toHaveCount(1)
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('list')
  })
})

test('@ opens the formula picker for nodes alone, its search spanning words; no mention menu opens in a formula', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('@')
    // The rows nearest the formula, at once.
    await expect(option(page, 'a plain line')).toBeVisible()
    await expect(picker(page).locator('.global-search-group-label')).toHaveCount(0)
    await page.keyboard.type('Groceries for')
    await expect(option(page, 'Groceries for the weekend')).toBeVisible()
    await expect(page.locator('.mention-autocomplete:not(.formula-picker)')).toHaveCount(0)
    await highlight(page, 'Groceries for the weekend')
    await page.keyboard.press('Enter')
    await expect(focused(page).locator('.inline-link')).toHaveText('Groceries for the weekend')
    await expect.poll(() => focusedText(page)).toBe('=Groceries for the weekend')
  })
})

test('Esc closes the picker and keeps the word; a second Esc shows the rest view', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SU')
    await expect(picker(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker(page)).toHaveCount(0)
    expect(await focusedText(page)).toBe('=SU')
    // Shut until the next input: Enter is the row's again.
    await page.keyboard.press('Escape')
    await expect(focused(page)).toHaveCount(0)
    await expect(page.locator('.app-main .formula-rest')).toHaveCount(4)
  })
})

test('editing Total, a formula that reads it is never offered', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('Dou')
    await expect(option(page, 'Double')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await rest(page, TOTAL).click()
    await expect.poll(() => focusedText(page)).toBe('Total =SUM(ABOVE)')
    await page.keyboard.type('+Dou')
    // Past the pause the nodes have been asked for and answered.
    await page.waitForTimeout(800)
    await expect(option(page, 'Double')).toHaveCount(0)
    await expect(option(page, 'Total')).toHaveCount(0)
  })
})

test('the signature marks the argument under the caret, and goes after the closing parenthesis', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('IF(1,')
    await expect(signature(page)).toHaveText('IF(test, then, [else])')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('then')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('test')
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type('2,3')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('[else]')
    await page.keyboard.type(')')
    await expect(signature(page)).toHaveCount(0)
  })
})

test('the editor’s ARIA follows the picker and the signature', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    const editor = focused(page)
    await page.keyboard.type('IF(1,Su')
    await expect(option(page, 'Summer trip')).toBeVisible()
    await expect(editor).toHaveAttribute('aria-expanded', 'true')
    await expect(editor).toHaveAttribute('aria-autocomplete', 'list')
    const listbox = present(await picker(page).locator('[role="listbox"]').getAttribute('id'))
    await expect(picker(page).locator('[role="listbox"]')).toHaveAttribute('aria-label', 'Formula suggestions')
    await expect(editor).toHaveAttribute('aria-controls', listbox)
    const selected = present(await options(page).first().getAttribute('id'))
    await expect(editor).toHaveAttribute('aria-activedescendant', selected)
    const tip = present(await signature(page).locator('[role="tooltip"]').getAttribute('id'))
    await expect(editor).toHaveAttribute('aria-describedby', new RegExp(`(^| )${tip.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`))
    await page.keyboard.press('Escape')
    await expect(editor).not.toHaveAttribute('aria-expanded', /.*/)
    await expect(editor).not.toHaveAttribute('aria-activedescendant', /.*/)
    await page.keyboard.type(')')
    await expect(signature(page)).toHaveCount(0)
    await expect(editor).not.toHaveAttribute('aria-describedby', new RegExp(tip.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  })
})

const THEMES = ['light', 'dark'] as const
const centre = (ink: Ink) => (ink.top + ink.bottom) / 2

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(500)
}

/** The pixel of `el` farthest from `ground`, in OKLab, and its colour: the ink at its core. */
async function farthestInk(page: Page, el: Locator, ground: Rgb): Promise<{ distance: number; colour: Rgb }> {
  const box = present(await el.boundingBox())
  const px = await pixelsIn(page, box)
  let far = 0
  let colour: Rgb = ground
  for (let y = box.y; y < box.y + box.height; y += 1 / px.scale) {
    for (let x = box.x; x < box.x + box.width; x += 1 / px.scale) {
      const c = px.at(x, y)
      const d = colourDistance(c, ground)
      if (d > far) [far, colour] = [d, c]
    }
  }
  return { distance: far, colour }
}

test('the values stand on their titles’ capitals within 0.75 px; the value column and the signature’s inks stand off their grounds and each other, in both themes', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM(1)+Gro')
    await highlight(page, 'SUM(Groceries)')
    const sum = option(page, 'SUM(Groceries)')
    await expect(sum.locator('.suggestion-row-value')).toHaveText('3 nodes · 43.55')
    for (const theme of THEMES) {
      await setTheme(page, theme)
      const offsets = {
        'a list’s sum against its title':
          centre(await textInk(page, sum.locator('.suggestion-row-value'), '43')) - centre(await textInk(page, sum.locator('.suggestion-row-title'), 'SUM')),
        'a number’s value against its title':
          centre(await textInk(page, option(page, '12.40').locator('.suggestion-row-value'), '12')) -
          centre(await textInk(page, option(page, '12.40').locator('.suggestion-row-title'), '12')),
      }
      for (const [what, dy] of Object.entries(offsets)) {
        console.log(`${what}, ${theme}: ${dy.toFixed(2)} px`)
        expect(Math.abs(dy), `${what}, ${theme}: ${dy.toFixed(2)} px`).toBeLessThanOrEqual(0.75)
      }
      // The value column against the picker's ground, on a row that isn't highlighted.
      const plain = option(page, '12.40')
      const plainBox = present(await plain.boundingBox())
      const pickerGround = await mainColour(page, plainBox)
      const value = await farthestInk(page, plain.locator('.suggestion-row-value'), pickerGround)
      // The signature: its current argument and its other text against the glass, and against each other.
      // Into SUM(1|): five steps back from the word's end.
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
      await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('number')
      const glass = await mainColour(page, present(await signature(page).boundingBox()))
      const current = await farthestInk(page, signature(page).locator('.formula-signature-arg.is-current'), glass)
      const other = await farthestInk(
        page,
        signature(page)
          .locator('span', { hasText: exactly('SUM') })
          .last(),
        glass,
      )
      const colours = {
        'the value column off the picker’s ground': value.distance,
        'the signature’s current argument off the glass': current.distance,
        'the signature’s other text off the glass': other.distance,
        'the current argument off the other text': colourDistance(current.colour, other.colour),
      }
      for (const [what, d] of Object.entries(colours)) {
        console.log(`${what}, ${theme}: ${d.toFixed(3)} OKLab`)
        expect(d, `${what}, ${theme}`).toBeGreaterThanOrEqual(0.07)
      }
      // Back to the word's end, the picker open again for the next theme.
      await page.keyboard.press('ControlOrMeta+ArrowRight')
      await page.keyboard.press('Backspace')
      await page.keyboard.type('o')
      await highlight(page, 'SUM(Groceries)')
      await expect(sum.locator('.suggestion-row-value')).toHaveText('3 nodes · 43.55')
    }
  })
})

test('a text function is offered with its description, and a text formula shows its result at rest (#1695)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('TEXTJ')
    await expect(option(page, 'TEXTJOIN')).toContainText('Joins texts and lists into one text, with a separator between them')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=TEXTJOIN(')
    await page.keyboard.type('"-"; TRUE; UPPER("ada"); LEFT("lovelace"; 4))')
    await page.keyboard.press('Escape')
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: 'ADA-love' })).toHaveCount(1)
  })
})

const ANA = 'f3200000-0000-4000-a000-000000000001'
const ATTENDEES = 'f3200000-0000-4000-a000-000000000010'
const HOURS = 'f3200000-0000-4000-a000-000000000011'

/** Ana Lima, a row that links her, a survey that names her in Attendees, and two properties. */
const PEOPLE_TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Ana Lima
${drawer(ANA)}*** Call notes with [[id:${ANA}][Ana Lima]]
${drawer('f3200000-0000-4000-a000-000000000002')}*** Roof survey
${drawer('f3200000-0000-4000-a000-000000000003', `:attendees: [[id:${ANA}][Ana Lima]]\n`)}*** a plain line
${drawer('f3200000-0000-4000-a000-000000000004')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** hours
${drawer(HOURS, ':TYPE: number\n:MULTI: false\n')}*** attendees
${drawer(ATTENDEES, ':TYPE: free\n:VALUES: nodes\n')}`

test('where a node goes the list offers THIS and a node by @; [ after REFS(node, lists every property by name, and its pick goes in with no @ (FX6)', async () => {
  const ws = await launch(PEOPLE_TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await newFormula(page)
    await page.keyboard.type('COUNTA(REFS(')
    await expect(signature(page)).toHaveText('REFS(node, [property])')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('node')
    // A word: the formula's own node, by its word.
    await page.keyboard.type('TH')
    await expect(option(page, 'THIS')).toContainText('This formula’s node')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('PA')
    await expect(option(page, 'PARENT')).toContainText('This formula’s parent')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    // A node, which a number's place would leave out: its link goes in.
    await page.keyboard.type('@Ana')
    await highlight(page, 'Ana Lima')
    await page.keyboard.press('Enter')
    await expect(focused(page).locator('.inline-link')).toHaveText('Ana Lima')
    await expect.poll(() => focusedText(page)).toBe('=COUNTA(REFS(Ana Lima')
    await page.keyboard.type(',')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('[property]')
    // Every property, by name, under Properties, none with a value: the brackets read no node.
    await page.keyboard.type('[')
    await expect(options(page)).toHaveCount(2)
    await expect(options(page).locator('.suggestion-row-title')).toHaveText(['Attendees', 'Hours'])
    await expect(picker(page).locator('.formula-picker-label')).toHaveText(['Properties'])
    await expect(options(page).locator('.suggestion-row-value')).toHaveCount(0)
    await page.keyboard.type('att')
    await expect(options(page)).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=COUNTA(REFS(Ana Lima,[attendees]')
    await expect(picker(page)).toHaveCount(0)
    await page.keyboard.type('))')
    await page.keyboard.press('Escape')
    // The survey names her in Attendees; the row that links her in its text does not.
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('1') })).toHaveCount(1)
    await expect.poll(() => workspaceText(ws.dir)).toContain(`=COUNTA(REFS([[id:${ANA}][Ana Lima]];[[[id:${ATTENDEES}][attendees]]]))`)
  } finally {
    await ws.close()
  }
})

test('SIBLINGS and ANCESTORS are offered where a list goes, a list function with its words and arguments, and an empty property list says so (FX6)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SUM(SI')
    await expect(option(page, 'SIBLINGS')).toContainText('The nodes beside this formula')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=SUM(SIBLINGS')
    // Where one value goes the word is not offered, as CHILDREN is not.
    await page.keyboard.type(')+SI')
    await page.waitForTimeout(400)
    await expect(option(page, 'SIBLINGS')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await newFormula(page)
    await page.keyboard.type('COUNTA(ANCESTOR')
    await expect(option(page, 'ANCESTOR')).toBeVisible()
    await expect(option(page, 'ANCESTORS')).toContainText('Every node above this formula, nearest first')
    await highlight(page, 'ANCESTORS')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=COUNTA(ANCESTORS')
    await page.keyboard.type(')')
    await page.keyboard.press('Escape')
    // Home alone is above a row of Home.
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('1') })).toHaveCount(1)

    await newFormula(page)
    await page.keyboard.type('FIL')
    await expect(option(page, 'FILTER')).toContainText('Keeps the items of a list that pass a test')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=FILTER(')
    await expect(signature(page)).toHaveText('FILTER(list, test, [fallback])')
    await page.keyboard.type('CHILDREN,')
    await expect(signature(page).locator('.formula-signature-arg.is-current')).toHaveText('test')
    await page.keyboard.type('SORTBY(')
    await expect(signature(page)).toHaveText('SORTBY(list, by, [order], …)')
    // This page has no property: the list of them all says so.
    await page.keyboard.type('REFS(THIS,[')
    await expect(picker(page)).toContainText('No properties yet. Add one to a node or a tag, and it appears here.')
  })
})

test('at a formula’s start, where its value may be a list, SIBLINGS and ANCESTORS are offered with their words (#1747)', async () => {
  await withTree(async (page) => {
    await newFormula(page)
    await page.keyboard.type('SIB')
    await expect(option(page, 'SIBLINGS')).toContainText('The nodes beside this formula')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=SIBLINGS')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await newFormula(page)
    await page.keyboard.type('ANCESTOR')
    await expect(option(page, 'ANCESTOR')).toBeVisible()
    await expect(option(page, 'ANCESTORS')).toContainText('Every node above this formula, nearest first')
    await highlight(page, 'ANCESTORS')
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=ANCESTORS')
  })
})

/** Two jobs that each hold Hours, a plain line beside them, and two properties. */
const JOBS_TREE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Felt for the roof
${drawer('f3300000-0000-4000-a000-000000000001', ':hours: 3\n')}*** A door for the shed
${drawer('f3300000-0000-4000-a000-000000000002', ':hours: 4.5\n')}*** a plain line
${drawer('f3300000-0000-4000-a000-000000000003')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** hours
${drawer(HOURS, ':TYPE: number\n:MULTI: false\n')}*** attendees
${drawer(ATTENDEES, ':TYPE: free\n:VALUES: nodes\n')}`

test('[ after SIBLINGS, and after a call that gives a list, lists every property by name; a pick or a ] on a name links it with no @, and the formula reads it across the list (FX6)', async () => {
  const ws = await launch(JOBS_TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await newFormula(page)
    await page.keyboard.type('SUM(SIBLINGS[')
    // Every property, by name, under Properties, none with a value: the rows beside aren't known while typing.
    await expect(options(page).locator('.suggestion-row-title')).toHaveText(['Attendees', 'Hours'])
    await expect(picker(page).locator('.formula-picker-label')).toHaveText(['Properties'])
    await expect(options(page).locator('.suggestion-row-value')).toHaveCount(0)
    await page.keyboard.type('ho')
    await expect(options(page)).toHaveCount(1)
    await page.keyboard.press('Enter')
    // Its link and the closing bracket, no `@` before it.
    await expect.poll(() => focusedText(page)).toBe('=SUM(SIBLINGS[hours]')
    await expect(focused(page).locator('.inline-link')).toHaveText('hours')
    await expect(picker(page)).toHaveCount(0)
    await page.keyboard.type(')')
    await page.keyboard.press('Escape')
    // The two jobs beside it: 3 + 4.5.
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('7.5') })).toHaveCount(1)
    await expect.poll(() => workspaceText(ws.dir)).toContain(`=SUM(SIBLINGS[[[id:${HOURS}][hours]]])`)

    // After a call that gives a list, a name typed whole: its `]` picks the property the list holds by that name.
    await newFormula(page)
    await page.keyboard.type('SUM(DESCENDANTS(PARENT)[')
    await expect(options(page).locator('.suggestion-row-title')).toHaveText(['Attendees', 'Hours'])
    await page.keyboard.type('hours]')
    await expect.poll(() => focusedText(page)).toBe('=SUM(DESCENDANTS(PARENT)[hours]')
    await expect(focused(page).locator('.inline-link')).toHaveText('hours')
    await page.keyboard.type(')')
    await page.keyboard.press('Escape')
    // Everything under Home but the formula itself: the same two jobs.
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('7.5') })).toHaveCount(2)
    await expect.poll(() => workspaceText(ws.dir)).toContain(`=SUM(DESCENDANTS(PARENT)[[[id:${HOURS}][hours]]])`)
  } finally {
    await ws.close()
  }
})

test('[ after a name LET binds to a list lists every property by name; a pick links it with no @, and the formula reads it across the list (#1709)', async () => {
  const ws = await launch(JOBS_TREE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await newFormula(page)
    await page.keyboard.type('LET(jobs,SIBLINGS,SUM(jobs[')
    await expect(options(page).locator('.suggestion-row-title')).toHaveText(['Attendees', 'Hours'])
    await page.keyboard.type('ho')
    await expect(options(page)).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect.poll(() => focusedText(page)).toBe('=LET(jobs,SIBLINGS,SUM(jobs[hours]')
    await expect(focused(page).locator('.inline-link')).toHaveText('hours')
    await expect(picker(page)).toHaveCount(0)
    await page.keyboard.type('))')
    await page.keyboard.press('Escape')
    // The two jobs beside it: 3 + 4.5.
    await expect(page.locator('.app-main .formula-rest .formula-value', { hasText: exactly('7.5') })).toHaveCount(1)
    await expect.poll(() => workspaceText(ws.dir)).toContain(`=LET(jobs;SIBLINGS;SUM(jobs[[[id:${HOURS}][hours]]]))`)
  } finally {
    await ws.close()
  }
})
