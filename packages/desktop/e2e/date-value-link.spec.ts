// A date property's value (docs/plans/datetime.md, DT1): an active Org
// timestamp in the file, a pill on screen that opens the day it starts on.
// A day link written before DT1 reads as the day; a pick with a time and an
// end is one stamp, `<2026-09-24 Thu 14:00-15:30>`.

import { expect, test, type Locator } from '@playwright/test'
import { graphNode, waitForSettled } from './graph.js'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { propertyTexts } from '../test-support/org-text.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const MEETING = 'dv000000-0000-4000-a000-000000000001'
const WHEN = 'dv000000-0000-4000-a000-000000000002'
const DAY = 'dv000000-0000-4000-a000-000000000003'

const source = (definition: string) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting
${drawer(MEETING, ':when: <2026-09-24 Thu>\n')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** 2026
**** 2026-09 September
***** 2026-09-24 Thursday
${drawer(DAY)}****** breakfast with Ana
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, definition)}`

const readOrg = (ws: Workspace) => workspaceText(ws.dir)

async function openMeeting(ws: Workspace) {
  const { page } = ws
  await gotoSection(page, 'Notebook')
  const meeting = page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first()
  await meeting.locator('.outline-item-bullet').first().click()
  return meeting.locator('.outline-item-row[data-property-value-id]').first()
}

/**
 * A press in the widget's room right of the date, 8px from its end. The
 * value row comes in as Meeting's fold grows, clipped until the fold reaches
 * it, so a press read off its box at once could land under the fold's edge,
 * and did once + Add property stood above the table and the row sat lower
 * (2026-12-20). The locator's click waits until the point takes the press.
 */
async function pressRightOf(widget: Locator) {
  const box = present(await widget.boundingBox())
  await widget.click({ position: { x: box.width - 8, y: box.height / 2 } })
}

test('a Date value is its day: a pill, and its diamond opens it', async () => {
  const ws = await launchWith(source(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    const value = await openMeeting(ws)
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 24 September')
    // The value stands for its day: the diamond (the fifth look, 2026-10-11).
    await expect(value.locator('.outline-item-bullet')).toHaveAttribute('data-glyph', 'diamond')

    // The day's rows never open under the value.
    await expect(page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first().getByText('breakfast with Ana')).toHaveCount(0)

    // A press on the pill selects it, and opens nothing.
    await value.locator('.pill-widget .clone-pill').click()
    await expect(value.locator('.pill-widget')).toBeFocused()
    await expect(value.locator('.pill-widget')).toHaveAttribute('data-slot', 'selected')
    await page.waitForTimeout(300)
    await expect(page.getByText('breakfast with Ana')).toHaveCount(0)

    // A double press on its diamond opens the day, as hoisting a row does:
    // the value's own block holds only the stamp.
    await value.locator('.outline-item-bullet').dblclick()
    await expect(page.getByText('breakfast with Ana')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('a press beside a date places the caret; two Backspaces take the value; typing does nothing; Enter opens the picker', async () => {
  const ws = await launchWith(source(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    await expect.poll(() => propertyTexts(readOrg(ws), 'when')).toContain('<2026-09-24 Thu>')
    const value = await openMeeting(ws)
    const widget = value.locator('.pill-widget')
    const pill = widget.locator('.clone-pill')

    // The room right of the date, past the calendar icon: the caret after the pill.
    await pressRightOf(widget)
    await expect(widget).toBeFocused()
    await expect(widget).toHaveAttribute('data-slot', 'caretRight')
    // The calendar icon is attached to the pill: the caret stands after it,
    // never between the two (2026-10-11).
    const order = await widget.evaluate((w) => Array.from(w.children).map((c) => c.className))
    expect(order).toEqual(['clone-pill', 'pill-widget-after', 'caret-slot'])
    const gap = await widget.evaluate((w) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; return inPage(w.querySelector('.pill-widget-after')).getBoundingClientRect().left - inPage(w.querySelector('.clone-pill')).getBoundingClientRect().right })
    expect(Math.abs(gap)).toBeLessThan(1)

    // A key typed there does nothing.
    await page.keyboard.type('x')
    await expect(pill).toHaveText('Thursday, 24 September')
    await expect(widget).toHaveAttribute('data-slot', 'caretRight')

    // Enter on the selected pill opens the picker; Escape hands the caret back.
    await page.keyboard.press('ArrowLeft')
    await expect(widget).toHaveAttribute('data-slot', 'selected')
    await page.keyboard.press('Enter')
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(widget).toBeFocused()
    await expect(widget).toHaveAttribute('data-slot', 'selected')

    // Backspace from the caret selects the pill; a second takes the value.
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Backspace')
    await expect(widget).toHaveAttribute('data-slot', 'selected')
    await page.keyboard.press('Backspace')
    await expect(value).toHaveCount(0)
    await expect.poll(() => propertyTexts(readOrg(ws), 'when')).toEqual([])

    // One undo step brings it back.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.outline-item-row[data-property-value-id] .pill-widget .clone-pill')).toHaveText('Thursday, 24 September')
  } finally {
    await ws.close()
  }
})

test("Tab and Shift+Tab on a Date value's pill ring; ← from its left goes to the field's name", async () => {
  const ws = await launchWith(source(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    const value = await openMeeting(ws)
    const widget = value.locator('.pill-widget')
    await pressRightOf(widget)
    await expect(widget).toBeFocused()
    for (const key of ['Shift+Tab', 'Tab']) {
      await page.keyboard.press(key)
      await expect(value).toHaveAttribute('data-bell', '')
      await expect(widget).toBeFocused()
      await expect(value).not.toHaveAttribute('data-bell', '')
    }
    await page.keyboard.press('ArrowLeft')
    await expect(widget).toHaveAttribute('data-slot', 'selected')
    await page.keyboard.press('ArrowLeft')
    await expect(widget).toHaveAttribute('data-slot', 'caretLeft')
    await page.keyboard.press('ArrowLeft')
    const name = page.locator('.property-table-key [data-pill-widget]').first()
    await expect(name).toBeFocused()
  } finally {
    await ws.close()
  }
})

test('a day click holds the picker, the caret in its time field; a start, an end and their times make one stamp', async () => {
  const ws = await launchWith(source(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    const value = await openMeeting(ws)
    await value.locator('.date-property-trigger').click()
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    // A day click holds the draft, and a time is the next thing typed
    // (the fourth look, 2026-10-11: it used to pick and close at once).
    await picker.locator('.calendar-date-picker-cell', { hasText: /^24$/ }).click()
    await expect(picker).toBeVisible()
    await expect(picker.getByLabel('Start time')).toBeFocused()
    await page.keyboard.type('14')
    await picker.getByText('+ End').click()
    await expect(picker.getByLabel('End time')).toBeFocused()
    await picker.getByLabel('End time').fill('15h30')
    await picker.getByLabel('End time').press('Enter')
    await expect(picker).toHaveCount(0)

    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 24 September, 14:00–15:30')
    await expect.poll(() => propertyTexts(readOrg(ws), 'when')).toContain('<2026-09-24 Thu 14:00-15:30>')

    // Escape leaves the value as it was.
    await value.locator('.date-property-trigger').click()
    await picker.locator('.calendar-date-picker-cell', { hasText: /^25$/ }).click()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 24 September, 14:00–15:30')

    // One undo step takes the pick back.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 24 September')

    // Done writes the draft, as Enter and a press outside do.
    await value.locator('.date-property-trigger').click()
    await picker.locator('.calendar-date-picker-cell', { hasText: /^25$/ }).click()
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(picker).toHaveCount(0)
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Friday, 25 September')
    await expect.poll(() => propertyTexts(readOrg(ws), 'when')).toContain('<2026-09-25 Fri>')
  } finally {
    await ws.close()
  }
})

const WHEN_TAG = 'dv000000-0000-4000-a000-000000000004'
// #reuniao binds `when`; Meeting has no value yet, so the field waits in the tray.
const tagged = (definition: string) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting  :reuniao:
${drawer(MEETING)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** reuniao
${drawer(WHEN_TAG)}**** Fields
${drawer('dv000000-0000-4000-a000-000000000005', ':KIND: fields\n')}***** [[ref:${WHEN}][when]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, definition)}`

test('an empty Date field says "Pick a date" from the start, and one click opens the picker', async () => {
  const ws = await launchWith(tagged(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const meeting = page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first()
    await meeting.locator('.outline-item-bullet').first().click()
    await page.locator('button', { hasText: '+ When' }).first().click()
    const addRow = page.locator('.property-field-add-row')
    await expect(addRow).toContainText('Pick a date')
    await expect(addRow.locator('.date-property-trigger .icon')).toHaveCount(1)
    await addRow.click()
    await expect(page.locator('.date-value-picker-typed')).toBeVisible()
    await expect(page.locator('.date-property-cell .date-property-empty')).toHaveText('Pick a date')
  } finally {
    await ws.close()
  }
})

test('the time field beside the day is there from the start, masked as it is typed', async () => {
  const ws = await launchWith(source(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    const value = await openMeeting(ws)
    await value.locator('.date-property-trigger').click()
    // No "+ Time" (third look, 2026-10-09): the field is there, empty.
    await expect(page.getByRole('button', { name: '+ Time' })).toHaveCount(0)
    const time = page.getByLabel('Start time')
    await expect(time).toHaveValue('')
    await time.click()
    await page.keyboard.type('1330')
    await expect(time).toHaveValue('13:30')
    // A backspace takes the colon with it; the hour typed again puts it back.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
    await expect(time).toHaveValue('13')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('3')
    await expect(time).toHaveValue('13:')
    // Left with the hour alone, it is the whole hour.
    await time.press('Enter')
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 24 September, 13:00')
    await expect.poll(() => propertyTexts(readOrg(ws), 'when')).toContain('<2026-09-24 Thu 13:00>')
    // The words still read, and what isn't a time is dropped as typed.
    await value.locator('.date-property-trigger').click()
    const again = page.getByLabel('Start time')
    await expect(again).toHaveValue('13:00')
    await again.fill('')
    await page.keyboard.type('2xpm')
    await expect(again).toHaveValue('2pm')
    await again.press('Enter')
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 24 September, 14:00')
  } finally {
    await ws.close()
  }
})

test('a key typed on an empty Date field goes to the picker, which opens with the value', async () => {
  const ws = await launchWith(tagged(':TYPE: date\n:MULTI: false\n'))
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const meeting = page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first()
    await meeting.locator('.outline-item-bullet').first().click()
    // The chip's click leaves the + row focused: typing starts there.
    await page.locator('button', { hasText: '+ When' }).first().click()
    await page.keyboard.type('13:00', { delay: 120 })
    const field = page.getByLabel('Type a date')
    await expect(field).toHaveValue('13:00')
    await expect(field).toBeFocused()
    await field.press('Enter')
    await expect(page.locator('.outline-item-row[data-property-value-id] .pill-widget .clone-pill')).toContainText('13:00')
    await expect.poll(() => propertyTexts(readOrg(ws), 'when').join('\n')).toMatch(/^<\d{4}-\d{2}-\d{2} \w+ 13:00>$/mu)
  } finally {
    await ws.close()
  }
})

// A Date value's own block, the one holding the stamp, draws no node (your
// answer, 2026-11-12, docs/plans/graph-values.md): its row's line reaches
// the day, and no node reads `<2026-06-22 Mon>` (filed 2026-10-15, in chat,
// with screenshots: the graph's node and tooltip read the stamp).
test("a Date value's block draws no node: its row's line reaches the day", async () => {
  const ws = await launchWith(source(':TYPE: date\n:MULTI: false\n'))
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    const scene = await waitForSettled(page)
    expect(scene.nodes.map(n => n.id).sort()).toEqual([DAY, MEETING].sort())
    expect(scene.edges.some(e => e.source === MEETING && e.target === DAY)).toBe(true)
    expect(scene.nodes.some(n => n.label.lines.join(' ').includes('<2026'))).toBe(false)
    // The day's tooltip names it as the cell does.
    const day = await graphNode(page, DAY)
    await page.mouse.move(day.sx, day.sy, { steps: 3 })
    await expect(page.locator('.graph-tooltip-label')).toHaveText('Thursday, 24 September')
  } finally {
    await ws.close()
  }
})

// A date of another year than this one names its year (the answer,
// 2026-10-28): a Date value, the day's title; a crumb under its year's
// crumb names the day alone.
const LAST_DECADE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting
${drawer(MEETING, ':when: <2012-12-27 Thu>\n')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** 2012
**** 2012-12 December
***** 2012-12-27 Thursday
${drawer(DAY)}****** breakfast with Ana
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, ':TYPE: date\n:MULTI: false\n')}`

test('a date of another year names its year, but a crumb under its year', async () => {
  const ws = await launchWith(LAST_DECADE)
  const { page } = ws
  try {
    const value = await openMeeting(ws)
    await expect(value.locator('.pill-widget .clone-pill')).toHaveText('Thursday, 27 December 2012')
    await value.locator('.outline-item-bullet').dblclick()
    await expect(page.locator('.hoist-title, .section-title').first()).toHaveText('Thursday, 27 December 2012')
    const crumbs = page.locator('.breadcrumb-bar .crumb')
    await expect(crumbs).toHaveText(['Calendar', '2012', 'December'])
    // A row under the day: its crumb follows the year's, the day alone.
    await page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: /^breakfast with Ana$/ }) })
      .first().locator('.outline-item-bullet').dblclick()
    await expect(page.locator('.hoist-title')).toHaveText('breakfast with Ana')
    await expect(crumbs).toHaveText(['Calendar', '2012', 'December', 'Thursday, 27 December'])
  } finally {
    await ws.close()
  }
})
