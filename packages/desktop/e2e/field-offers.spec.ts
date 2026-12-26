// An empty property filled from the links in its node's text (backlog
// #1784, docs/plans/fill-from-links.md): a mark on the property's chip and
// on its empty row. A click fills it when there is one way to, or opens a
// picker of the nodes; one undo step each, and the caret stays in the text.
// A value's list puts the nodes first while nothing is typed.
//
// The mark is set beside text, so it is measured from pixels in both themes
// (docs/testing.md): its ink's centre within 0.75 px of the chip's capitals
// and of the row's + bullet. `FIELD_OFFER_SHOTS=<folder>` writes a
// screenshot of each state in both themes, for a look.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith, openFieldFromTray, type Workspace, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { PICKER_PADDING, pickerFit } from './picker-geometry.js'
import { inkIn, textInk, type Ink } from './ink.js'
import { valueLinks } from '../test-support/org-text.js'
import { heading } from '../test-support/org-headings.js'

const THEMES = ['light', 'dark'] as const
const SHOTS = process.env['FIELD_OFFER_SHOTS']
if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true })

const id = (n: number) => `fo000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const ROW = id(1)
const REVIEW = id(2)
const ADA = id(3)
const BEA = id(4)
const MERIDIAN = id(5)
const POLARIS = id(6)
const OTTO = id(7)
const VERA = id(8)
const PROJECT = id(10)
const ATTENDEES = id(12)
const ORGANIZER = id(14)

const people = (n: number) => heading(4, 'People', id(n), ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["person"]}}\n')

// The text names Vera, then Otto. The file holds Otto, Ada, Bea, Vera: in
// its order, in the reverse and by name, a list starts elsewhere, so a list
// that starts with Vera and Otto was put so.
const SOURCE =
  heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  heading(3, `Preparing the [[id:${MERIDIAN}][Meridian]] kickoff with [[id:${VERA}][Vera]] and [[id:${OTTO}][Otto]]`, ROW) +
  heading(3, `Review with [[id:${VERA}][Vera]] and [[id:${OTTO}][Otto]]`, REVIEW) +
  heading(3, 'Meridian  :project:', MERIDIAN) +
  heading(3, 'Polaris  :project:', POLARIS) +
  heading(3, 'Otto  :person:', OTTO) +
  heading(3, 'Ada  :person:', ADA) +
  heading(3, 'Bea  :person:', BEA) +
  heading(3, 'Vera  :person:', VERA) +
  heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  heading(3, 'meeting', id(20)) +
  heading(4, 'Fields', id(21), ':KIND: fields\n') +
  `***** [[ref:${PROJECT}][project]]\n` +
  `***** [[ref:${ATTENDEES}][attendees]]\n` +
  heading(3, 'review', id(22)) +
  heading(4, 'Fields', id(23), ':KIND: fields\n') +
  `***** [[ref:${ORGANIZER}][organizer]]\n` +
  `***** [[ref:${ATTENDEES}][attendees]]\n` +
  heading(3, 'person', id(24)) +
  heading(3, 'project', id(25)) +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  heading(3, 'project', PROJECT, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n') +
  heading(4, 'Projects', id(11), ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["project"]}}\n') +
  heading(3, 'attendees', ATTENDEES, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n') +
  people(13) +
  heading(3, 'organizer', ORGANIZER, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n') +
  people(15)

const valuesOf = (ws: Workspace, blockId: string) => valueLinks(workspaceText(ws.dir), blockId)
const link = (nodeId: string, label: string) => `[[id:${nodeId}][${label}]]`

const editorOf = (page: Page, text: RegExp) => page.locator('.block-editor-input', { hasText: text }).first()
/** A field's chip in the tray, with a mark or without. */
const chip = (page: Page, name: string) => page.locator('.property-tray .dashed-add-button', { hasText: new RegExp(`^\\+ ${name}$`) }).first()
// By its name, which is its hover's words: a hover takes the title away while it shows.
const markOf = (page: Page, words: string) => page.locator(`.field-offer-mark[aria-label^="${words}"]`)
const pickerRows = (page: Page) => page.locator('.picker-popover .picker-item')
const listRows = (page: Page) => page.locator('.mention-autocomplete .mention-autocomplete-item')
const focusedBlock = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['blockId'] ?? null)

/** Types `#<start>` at the end of the row's text and picks the tag the list highlights. */
async function addTag(page: Page, editor: Locator, start: string, tag: string) {
  // At the text's first word: a click on a link would open its node.
  await editor.click({ position: { x: 4, y: 8 } })
  await page.keyboard.press(lineEndKey)
  await page.keyboard.type(` #${start}`, { delay: 40 })
  await expect(page.locator('.mention-autocomplete-item--selected')).toContainText(tag)
  await page.keyboard.press('Enter')
}

interface Frame {
  chips: number
  marks: number
}
type Recorder = Window & { __offerStop?: () => Frame[] }

/**
 * Starts a record of every frame and every change to the page: how many
 * field chips show, and how many marks. A chip shows once its box has
 * height and the body holding it is opaque; the tray's own "+ Add property" is
 * no field's chip. A change is read as it lands, before the frame paints it.
 */
async function recordFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as Recorder
    const frames: Frame[] = []
    let stopped = false
    const shown = (el: Element) => {
      const body = el.closest('.block-properties-item > .outline-item-children')
      return el.getBoundingClientRect().height > 0 && (body === null || Number(getComputedStyle(body).opacity) > 0)
    }
    const read = () => {
      const chips = [...document.querySelectorAll('.property-tray .dashed-add-button')].filter((c) => !c.textContent.includes('Add property') && shown(c))
      const marks = [...document.querySelectorAll('.property-tray .field-offer-mark')].filter(shown)
      frames.push({ chips: chips.length, marks: marks.length })
    }
    const seen = new MutationObserver(read)
    seen.observe(document.body, { subtree: true, childList: true, attributes: true })
    const tick = () => {
      if (stopped) return
      read()
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    w.__offerStop = () => {
      // A window out of sight paints no frames: the last read is the page as it stands.
      read()
      stopped = true
      seen.disconnect()
      return frames
    }
  })
}

async function framesRecorded(page: Page): Promise<Frame[]> {
  return page.evaluate(() => (window as Recorder).__offerStop?.() ?? [])
}

async function setTheme(page: Page, theme: string) {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(450)
}

async function shot(page: Page, el: Locator, name: string) {
  if (SHOTS === undefined) return
  const b = present(await el.boundingBox())
  const pad = 16
  const png = await page.screenshot({
    clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + 2 * pad, height: b.height + 2 * pad },
    scale: 'device',
    animations: 'disabled',
  })
  writeFileSync(join(SHOTS, `${name}.png`), png)
}

const centre = (ink: Ink) => (ink.top + ink.bottom) / 2

/** The ink of a mark's glyph, read inside its button's box. */
async function glyphInk(page: Page, mark: Locator): Promise<Ink> {
  const b = present(await mark.boundingBox())
  return present(await inkIn(page, { x: b.x + 1, y: b.y + 1, width: b.width - 2, height: b.height - 2 }, 40))
}

test('the example: a tag typed shows both marks, each click fills its property, one undo each, and the caret stays in the text', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    const editor = editorOf(page, /^Preparing the/u)
    await recordFrames(page)
    await addTag(page, editor, 'meet', 'meeting')
    const project = markOf(page, 'Fill Project with Meridian, linked in this node’s text')
    const attendees = markOf(page, 'Fill Attendees with Vera and Otto, linked in this node’s text')
    await expect(project).toBeVisible()
    await expect(attendees).toBeVisible()
    await expect(chip(page, 'Project')).toBeVisible()
    await page.waitForTimeout(300)
    const frames = await framesRecorded(page)
    const opened = frames.findIndex((f) => f.chips > 0)
    console.log(
      `reads from the tag: ${frames.length}, chips first shown in read ${opened}, ${JSON.stringify(frames.slice(Math.max(0, opened - 1), opened + 3))}`,
    )
    expect(opened, 'the chips were seen').toBeGreaterThanOrEqual(0)
    expect(
      frames.filter((f) => f.chips > 0 && f.marks < 2),
      'the marks show in the frame their chips do',
    ).toEqual([])
    await expect(project).toHaveAttribute('title', 'Fill Project with Meridian, linked in this node’s text')
    expect(await focusedBlock(page)).toBe(ROW)

    await project.click()
    await expect.poll(() => valuesOf(ws, ROW)).toBe(`:project: ${link(MERIDIAN, 'Meridian')}\n`)
    expect(await focusedBlock(page), 'the caret stays in the text').toBe(ROW)
    await attendees.click()
    await expect
      .poll(() => valuesOf(ws, ROW))
      .toBe(`:project: ${link(MERIDIAN, 'Meridian')}\n:attendees: ${link(VERA, 'Vera')}\n:attendees: ${link(OTTO, 'Otto')}\n`)
    expect(await focusedBlock(page)).toBe(ROW)
    // The links stay in the text, and the marks are gone.
    await expect(editor.locator(`.inline-link[data-link-id="${VERA}"]`)).toBeVisible()
    await expect(page.locator('.field-offer-mark')).toHaveCount(0)

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => valuesOf(ws, ROW)).toBe(`:project: ${link(MERIDIAN, 'Meridian')}\n`)
    await expect(attendees).toBeVisible()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => valuesOf(ws, ROW)).toBe('')
    await expect(project).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('two properties over one tag open the picker, and its first row takes both', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await addTag(page, editorOf(page, /^Review with/u), 'revi', 'review')
    const organizer = markOf(page, 'Choose Organizer from Vera and Otto, linked in this node’s text…')
    const attendees = markOf(page, 'Choose Attendees from Vera and Otto, linked in this node’s text…')
    await expect(organizer).toBeVisible()
    await expect(attendees).toBeVisible()

    await attendees.click()
    await expect(pickerRows(page)).toHaveText(['Both: Vera and Otto', 'Vera', 'Otto'])
    await expect(attendees).toHaveAttribute('aria-expanded', 'true')
    await expect(attendees).toHaveClass(/btn--pressed/u)
    // Three rows: the popover is as tall as they are (#1938).
    const fit = await pickerFit(page)
    expect(fit.below, 'the last row ends within the popover padding of its bottom edge').toBeLessThanOrEqual(PICKER_PADDING + 1)
    expect(fit.popover.height).toBeLessThan(300)
    await shot(page, page.locator('.picker-popover'), 'picker')
    await pickerRows(page).first().click()
    await expect.poll(() => valuesOf(ws, REVIEW)).toBe(`:attendees: ${link(VERA, 'Vera')}\n:attendees: ${link(OTTO, 'Otto')}\n`)

    // Attendees holds them, and still takes them: Organizer opens the picker, with no first row.
    await expect(organizer).toBeVisible()
    await organizer.click()
    await expect(pickerRows(page)).toHaveText(['Vera', 'Otto'])
    await pickerRows(page).filter({ hasText: 'Otto' }).click()
    await expect.poll(() => valuesOf(ws, REVIEW)).toContain(`:organizer: ${link(OTTO, 'Otto')}\n`)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => valuesOf(ws, REVIEW)).not.toContain(':organizer:')
  } finally {
    await ws.close()
  }
})

test('a value typed takes the mark away, and clearing it brings the mark back', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await addTag(page, editorOf(page, /^Preparing the/u), 'meet', 'meeting')
    await expect(markOf(page, 'Fill Project')).toBeVisible()
    await openFieldFromTray(page, 'Project')
    // In the table now, the mark is on the empty row.
    const rowMark = page.locator('.property-table-values .field-offer-mark--row[aria-label^="Fill Project"]')
    await expect(rowMark).toBeVisible()
    await page.keyboard.type('Pola')
    await expect(listRows(page).first()).toHaveText('Polaris')
    await page.keyboard.press('Enter')
    await expect.poll(() => valuesOf(ws, ROW)).toBe(`:project: ${link(POLARIS, 'Polaris')}\n`)
    await expect(markOf(page, 'Fill Project')).toHaveCount(0)

    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await expect.poll(() => valuesOf(ws, ROW)).toBe('')
    await expect(rowMark).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('by keyboard, a value’s list starts with the linked nodes, and the next value’s with those left', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await addTag(page, editorOf(page, /^Preparing the/u), 'meet', 'meeting')
    await expect(markOf(page, 'Fill Attendees')).toBeVisible()
    await openFieldFromTray(page, 'Attendees')
    await page.keyboard.press('Enter')
    await expect(listRows(page)).toHaveCount(4)
    await expect(listRows(page).nth(0)).toHaveText('Vera')
    await expect(listRows(page).nth(1)).toHaveText('Otto')
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('.mention-autocomplete-item--selected')).toHaveText('Otto')
    await page.keyboard.press('Enter')
    await expect.poll(() => valuesOf(ws, ROW)).toBe(`:attendees: ${link(OTTO, 'Otto')}\n`)

    await page.keyboard.press('Enter')
    await expect(listRows(page).first()).toHaveText('Vera')
    // Typing filters as before.
    await page.keyboard.type('Be')
    await expect(listRows(page)).toHaveText(['Bea'])
  } finally {
    await ws.close()
  }
})

for (const theme of THEMES) {
  test(`the mark lines up with its chip's capitals and its row's + bullet (${theme})`, async () => {
    const ws = await launchWith(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      await addTag(page, editorOf(page, /^Preparing the/u), 'meet', 'meeting')
      await page.addStyleTag({ content: '.drawn-caret { visibility: hidden !important } * { caret-color: transparent !important }' })
      await setTheme(page, theme)
      await page.mouse.move(1, 1)
      const onChip = markOf(page, 'Fill Project')
      await expect(onChip).toBeVisible()
      await page.waitForTimeout(400)

      const name = chip(page, 'Project')
      const capitals = await textInk(page, name, 'P')
      const glyph = await glyphInk(page, onChip)
      const b = present(await onChip.boundingBox())
      console.log(
        `${theme}, chip: the mark's ink centre ${centre(glyph).toFixed(2)}, the capital's ${centre(capitals).toFixed(2)} (${(centre(glyph) - centre(capitals)).toFixed(2)} px), its button's ${(b.y + b.height / 2).toFixed(2)}`,
      )
      expect(Math.abs(centre(glyph) - centre(capitals)), `${theme}: the chip's mark against its capitals`).toBeLessThanOrEqual(0.75)
      await shot(page, page.locator('.property-tray'), `chip-${theme}`)
      await onChip.hover()
      await page.waitForTimeout(300)
      await shot(page, page.locator('.property-tray'), `chip-hover-${theme}`)
      await page.mouse.move(1, 1)

      await openFieldFromTray(page, 'Project')
      await page.keyboard.press('Escape')
      await page.mouse.move(1, 1)
      const onRow = page.locator('.property-table-values .field-offer-mark--row').first()
      await expect(onRow).toBeVisible()
      await page.waitForTimeout(400)
      const row = page.locator('.property-table-values .outline-item-add-ends').first()
      const bullet = await inkIn(page, present(await row.locator('.outline-item-add-bullet').boundingBox()), 40)
      const rowGlyph = await glyphInk(page, onRow)
      console.log(
        `${theme}, row: the mark's ink centre ${centre(rowGlyph).toFixed(2)}, the + bullet's ${centre(present(bullet)).toFixed(2)} (${(centre(rowGlyph) - centre(present(bullet))).toFixed(2)} px)`,
      )
      expect(Math.abs(centre(rowGlyph) - centre(present(bullet))), `${theme}: the row's mark against its + bullet`).toBeLessThanOrEqual(0.75)
      await shot(page, page.locator('.block-properties-item').first(), `row-${theme}`)
    } finally {
      await ws.close()
    }
  })
}
