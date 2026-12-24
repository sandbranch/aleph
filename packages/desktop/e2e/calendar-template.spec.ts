// The Template rows a day draws from no block (backlog #1586,
// docs/plans/calendar-tags.md, part 3): with a tag for every day, a day
// shows the rows of the tag's Template where their copies would stand, and
// its file holds none of them. Typing in one makes its copy, with the rows
// above it, as one undo step; a drawn row deleted is kept out of the day in
// `:TEMPLATE_DELETED:`.

import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { dayBlockId, present } from '@aleph/shared'
import { fileHolding, gotoSection, launchOn, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { editorWithText } from './rows.js'
import { chooseDayTag } from './day-tag.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')

const ENTRY_TAG = 'ca000000-0000-4000-a000-000000000001'
const HIGHLIGHTS = 'cd000000-0000-4000-a000-000000000001'
const WHO = 'cd000000-0000-4000-a000-000000000002'
const TOMORROW = 'cd000000-0000-4000-a000-000000000003'

/** Today's day, by its id. */
function today(): string {
  const d = new Date(NOW)
  return dayBlockId(d.getFullYear(), d.getMonth() + 1, d.getDate())
}

/** A datetree holding one row today. */
function calendar(): string {
  const d = new Date(NOW)
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${present(DAYS[d.getDay()])}`
  return `*** ${d.getFullYear()}\n**** ${d.getFullYear()}-${pad(d.getMonth() + 1)} ${present(MONTHS[d.getMonth()])}\n***** ${day}\n****** written today\n`
}

// #entry's Template: Highlights, with Who was there under it, then Tomorrow.
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${calendar()}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** entry
${drawer(ENTRY_TAG)}**** Template
${drawer('cc000000-0000-4000-a000-000000000002', ':KIND: template\n')}***** Highlights
${drawer(HIGHLIGHTS)}****** Who was there
${drawer(WHO)}***** Tomorrow
${drawer(TOMORROW)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

/** The texts of the page's rows, in order. */
const rowTexts = (page: Page) => page.locator('.app-main .outline-item-row .block-editor-input').allInnerTexts()

test('a day draws its tag’s Template rows, writes none, and makes a copy of the row you type in as one undo step', async () => {
  const ws = await launch(ORG)
  let page = ws.page
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    const before = workspaceText(ws.dir)
    await chooseDayTag(page, 'entry')

    // The Template's rows, ahead of the day's own, with no chip, and nothing written.
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])
    await expect(page.locator('.app-main .block-tag')).toHaveCount(0)
    expect(workspaceText(ws.dir)).toBe(before)

    // A drawn row opens on the rows under it, drawn too.
    await editorWithText(page, 'Highlights').click()
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Who was there', 'Tomorrow', 'written today'])
    expect(workspaceText(ws.dir)).toBe(before)

    // Typing in the second row makes its copy, and the row above it; the row under that one stays drawn.
    await editorWithText(page, 'Tomorrow').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(': call the plumber')
    await expect.poll(() => workspaceText(ws.dir)).toContain('Tomorrow: call the plumber')
    const written = workspaceText(ws.dir)
    expect(written).toContain(`:TEMPLATE_SOURCE: ${TOMORROW}`)
    expect(written).toContain(`:TEMPLATE_SOURCE: ${HIGHLIGHTS}`)
    expect(written).not.toContain(`:TEMPLATE_SOURCE: ${WHO}`)
    expect(written).not.toContain(':entry:')
    // The row kept its caret and every letter typed.
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Who was there', 'Tomorrow: call the plumber', 'written today'])
    await page.keyboard.type('!')
    await expect.poll(() => workspaceText(ws.dir)).toContain('Tomorrow: call the plumber!')

    // One undo takes the typing and the copies back, and the day's file with them.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => workspaceText(ws.dir)).toBe(before)
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Who was there', 'Tomorrow', 'written today'])
    // And a redo writes them again.
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => workspaceText(ws.dir)).toContain('Tomorrow: call the plumber!')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Who was there', 'Tomorrow: call the plumber!', 'written today'])

    // Across a launch on the kept index: the copies stand, and the row under Highlights is still drawn.
    const kept = workspaceText(ws.dir)
    page = await ws.relaunch()
    await gotoSection(page, 'Calendar')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Who was there', 'Tomorrow: call the plumber!', 'written today'])
    expect(workspaceText(ws.dir)).toBe(kept)
  } finally {
    await ws.close()
  }
})

test('a drawn row takes Enter, a tick and a delete: each writes the day, and the deleted row stays out', async () => {
  const ws = await launch(ORG)
  let page = ws.page
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    const before = workspaceText(ws.dir)
    await chooseDayTag(page, 'entry')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])

    // Enter at the end of a drawn row: the new row stands between it and the next one, both written.
    await editorWithText(page, 'Highlights').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Enter')
    await page.keyboard.type('a row of my own')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'a row of my own', 'Tomorrow', 'written today'])
    await expect.poll(() => workspaceText(ws.dir)).toContain('a row of my own')
    const afterEnter = readFileSync(fileHolding(ws.dir, today()), 'utf8')
    expect(afterEnter.indexOf('* Highlights')).toBeLessThan(afterEnter.indexOf('* a row of my own'))
    expect(afterEnter.indexOf('* a row of my own')).toBeLessThan(afterEnter.indexOf('* Tomorrow'))

    // Undo of the typing, then of Enter: nothing of the day's Template is left written.
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => workspaceText(ws.dir)).toBe(before)
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])

    // A tick on a drawn row makes it a task, written with the row above it.
    await editorWithText(page, 'Tomorrow').click()
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/\* TODO Tomorrow/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => workspaceText(ws.dir)).toBe(before)

    // A drawn row deleted: the day keeps it out, and only that is written.
    await editorWithText(page, 'Tomorrow').click()
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'written today'])
    await expect.poll(() => workspaceText(ws.dir)).toContain(':TEMPLATE_DELETED:')
    const deleted = workspaceText(ws.dir)
    expect(deleted).toContain(`[[id:${TOMORROW}][Tomorrow]]`)
    expect(deleted).not.toContain(`:TEMPLATE_SOURCE: ${HIGHLIGHTS}`)

    // A load of the files draws what the window drew.
    page = await ws.reopen()
    await gotoSection(page, 'Calendar')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'written today'])

    // Undo is gone with the launch; the tag taken off the level takes the drawn rows away.
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
    const row = page.locator('.settings-item', { has: page.locator('.settings-item-label', { hasText: 'Tag for every day' }) })
    await row.locator('.settings-default-tag').click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await page.locator('.picker-item', { hasText: /^None$/ }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
    await expect.poll(() => rowTexts(page)).toEqual(['written today'])
  } finally {
    await ws.close()
  }
})

test('opening a drawn row makes its copy first: the page has a block to show', async () => {
  const ws = await launch(ORG)
  const page = ws.page
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    await chooseDayTag(page, 'entry')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])

    await editorWithText(page, 'Tomorrow').click()
    await page.keyboard.press('ControlOrMeta+.')
    await expect(page.locator('.app-main .hoist-title').last()).toHaveText(/Tomorrow/)
    await expect.poll(() => workspaceText(ws.dir)).toContain(`:TEMPLATE_SOURCE: ${TOMORROW}`)
    expect(workspaceText(ws.dir)).toContain(`:TEMPLATE_SOURCE: ${HIGHLIGHTS}`)

    // Back on the day, the copies stand where the rows were drawn.
    await page.keyboard.press('ControlOrMeta+Shift+.')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])
  } finally {
    await ws.close()
  }
})

test('a deleted drawn row comes back with undo, drawn again, and the file as it was', async () => {
  const ws = await launch(ORG)
  const page = ws.page
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    const before = workspaceText(ws.dir)
    await chooseDayTag(page, 'entry')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])

    await editorWithText(page, 'Highlights').click()
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect.poll(() => rowTexts(page)).toEqual(['Tomorrow', 'written today'])
    await expect.poll(() => workspaceText(ws.dir)).toContain(`[[id:${HIGHLIGHTS}][Highlights]]`)

    // One undo takes back the delete and the copy it made: nothing of it is left.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => workspaceText(ws.dir)).toBe(before)
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'written today'])
  } finally {
    await ws.close()
  }
})

// Part 4: a search in the day's Template is drawn like its other rows, and
// runs for the day while the day is on screen.
const SEARCH = 'cd000000-0000-4000-a000-000000000004'
const QUERY = '{"filter":{"kind":"text","text":"plumber"}}'
const ORG_WITH_SEARCH = ORG.replace('*** a home row\n', '*** a home row\n*** Call the plumber\n*** Water the plants\n').replace(
  `***** Tomorrow\n${drawer(TOMORROW)}`,
  `***** Tomorrow\n${drawer(TOMORROW)}***** Plumbing\n${drawer(SEARCH, `:KIND: search\n:QUERY: ${QUERY}\n`)}`,
)

test('a search in the day’s Template is drawn, lists its results while the day shows, and becomes the day’s own when changed', async () => {
  const ws = await launch(ORG_WITH_SEARCH)
  const page = ws.page
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    const before = workspaceText(ws.dir)
    await chooseDayTag(page, 'entry')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'Plumbing', 'written today'])

    // Opened, it lists what its query finds, and nothing is written.
    await editorWithText(page, 'Plumbing').click()
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect.poll(() => rowTexts(page)).toEqual(['Highlights', 'Tomorrow', 'Plumbing', 'Call the plumber', 'written today'])
    expect(workspaceText(ws.dir)).toBe(before)

    // A row written that the query finds joins the results once writing pauses, with no result kept for the day.
    await editorWithText(page, 'written today').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Enter')
    await page.keyboard.type('the plumber came')
    await expect.poll(async () => (await rowTexts(page)).filter((t) => t === 'the plumber came').length, { timeout: 8000 }).toBe(2)
    await expect.poll(() => workspaceText(ws.dir)).toContain('the plumber came')
    // The day's own row is written, and the Template's rows stay drawn.
    const typed = workspaceText(ws.dir)
    expect(typed).not.toContain(':TEMPLATE_SOURCE:')

    // Renamed, it is a search node of the day's own, written with its query, and still lists its results.
    await editorWithText(page, 'Plumbing').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' today')
    await expect.poll(() => workspaceText(ws.dir)).toContain('Plumbing today')
    const day = readFileSync(fileHolding(ws.dir, today()), 'utf8')
    expect(day).toContain(`:TEMPLATE_SOURCE: ${SEARCH}`)
    expect(day).toContain(':KIND: search')
    expect(day).toContain(`:QUERY: ${QUERY}`)
    await expect.poll(() => rowTexts(page)).toEqual(expect.arrayContaining(['Plumbing today', 'Call the plumber']))
    await expect.poll(async () => (await rowTexts(page)).filter((t) => t === 'the plumber came').length).toBe(2)
    // The Template's search keeps its name.
    expect(workspaceText(ws.dir)).toMatch(/\*{5} Plumbing\n/)
  } finally {
    await ws.close()
  }
})
