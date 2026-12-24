// "This day" in a search clause (#1587, docs/plans/day-search-clause.md): a
// search on a day lists what is due that day; the same search in the
// Template of the tag for every day lists each day its own; a search on no
// day lists nothing and says why. The picker offers This day beside Today
// and Now on one line, its width held to its month's, each button's capital
// centred with the others' in both themes.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchOn, workspaceText } from './workspace.js'
import { editorWithText, rowWithText } from './rows.js'
import { chooseDayTag } from './day-tag.js'
import { searchResults } from './search-panel.js'
import { textInk, type Ink } from './ink.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')
const dayOf = (offset: number) => {
  const now = new Date(NOW)
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
}
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const stamp = (d: Date) => `<${iso(d)} ${present(SHORT[d.getDay()])}>`

const DAY_SEARCH = 'dt000000-0000-4000-a000-000000000001'
const TEMPLATE_SEARCH = 'dt000000-0000-4000-a000-000000000002'
const DAILY = 'dt000000-0000-4000-a000-000000000003'
const DUE = 'dt000000-0000-4000-a000-000000000004'

const dueIs = (value: object) => JSON.stringify({ filter: { kind: 'property', key: 'due', op: 'eq', values: [{ type: 'date', raw: '', ...value }] } })

/**
 * The Calendar with yesterday and today, by year and month, so it holds at a
 * month's or a year's turn; each day a row, and today a search of its own.
 */
function calendar(): string {
  const days = [dayOf(-1), dayOf(0)]
  let out = ''
  let year = -1
  let month = -1
  for (const d of days) {
    if (d.getFullYear() !== year) out += `*** ${d.getFullYear()}\n`
    if (d.getFullYear() !== year || d.getMonth() !== month) out += `**** ${d.getFullYear()}-${pad(d.getMonth() + 1)} ${present(MONTHS[d.getMonth()])}\n`
    year = d.getFullYear()
    month = d.getMonth()
    out += `***** ${iso(d)} ${present(WEEKDAYS[d.getDay()])}\n`
    out +=
      d === days[1]
        ? `****** Due on this day\n${drawer(DAY_SEARCH, `:KIND: search\n:QUERY: ${dueIs({ dateConstant: 'today' })}\n`)}****** written today\n`
        : '****** written yesterday\n'
  }
  return out
}

const ORG = () => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Renew the library card
${drawer('dt000000-0000-4000-a000-000000000010', `:due: ${stamp(dayOf(0))}\n`)}*** Water the ferns
${drawer('dt000000-0000-4000-a000-000000000011', `:due: ${stamp(dayOf(1))}\n`)}*** Post the parcel
${drawer('dt000000-0000-4000-a000-000000000012', `:due: ${stamp(dayOf(-1))}\n`)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${calendar()}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** daily
${drawer(DAILY)}**** Template
${drawer('dt000000-0000-4000-a000-000000000005', ':KIND: template\n')}***** Due today
${drawer(TEMPLATE_SEARCH, `:KIND: search\n:QUERY: ${dueIs({ dateConstant: 'this-day' })}\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** due
${drawer(DUE, ':TYPE: date\n:MULTI: false\n')}`

const NOTE = '“This day” reads the date of the day a search sits on. This one sits on no day, so it lists nothing until it, or a copy of it, sits on one.'

/** Opens the search row titled `title` on the page, its results and its panel. */
async function openSearch(page: Page, title: string): Promise<Locator> {
  await editorWithText(page, title).click()
  await page.keyboard.press('ControlOrMeta+ArrowDown')
  const item = page.locator('.app-main .outline-item', { has: page.locator('.block-editor-input', { hasText: title }) }).first()
  await expect(item.locator('.search-setup-panel')).toBeVisible()
  return item
}

const centre = (ink: Ink) => (ink.top + ink.bottom) / 2

/** The picker's content width against its month grid's, and where its live buttons and Done sit. */
async function pickerLayout(picker: Locator) {
  return picker.evaluate((el) => {
    const inPage = <T>(v: T | null | undefined): T => {
      if (v === null || v === undefined) throw new Error('expected a value')
      return v
    }
    const cs = getComputedStyle(el)
    const inner =
      el.getBoundingClientRect().width - [cs.paddingLeft, cs.paddingRight, cs.borderLeftWidth, cs.borderRightWidth].reduce((s, v) => s + parseFloat(v), 0)
    const grid = inPage(el.querySelector('.calendar-date-picker-grid')).getBoundingClientRect().width
    const live = [...el.querySelectorAll('.date-value-picker-live')].map((b) => b.getBoundingClientRect())
    const done = inPage(el.querySelector('.date-value-picker-done')).getBoundingClientRect()
    const actions = inPage(el.querySelector('.date-value-picker-actions')).getBoundingClientRect()
    return {
      width: el.getBoundingClientRect().width,
      inner,
      grid,
      liveTops: live.map((r) => r.top),
      liveBottom: Math.max(...live.map((r) => r.bottom)),
      doneTop: done.top,
      doneRight: done.right,
      actionsRight: actions.right,
    }
  })
}

test('a search on a day lists the nodes due that day, and its picker offers This day on one line with Today and Now', async () => {
  const ws = await launch(ORG())
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    const item = await openSearch(page, 'Due on this day')
    expect(await searchResults(page, 'Due on this day')).toEqual(['Renew the library card'])

    const clause = item.locator('.search-clause-row').first()
    await clause.locator('.date-property-trigger').click()
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    const live = picker.locator('.date-value-picker-live')
    await expect(live).toHaveText(['Today', 'Now', 'This day'])

    // Each button's capital sits on the others' line, in both themes.
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(200)
      const marks = [await textInk(page, live.nth(0), 'T'), await textInk(page, live.nth(1), 'N'), await textInk(page, live.nth(2), 'T')]
      const centres = marks.map(centre)
      expect(Math.max(...centres) - Math.min(...centres), `${theme}: ${centres.join(', ')}`).toBeLessThanOrEqual(0.75)
    }

    // As wide as its month, the three live buttons on one line, Done below them at the right.
    const before = await pickerLayout(picker)
    expect(Math.abs(before.inner - before.grid), JSON.stringify(before)).toBeLessThanOrEqual(1)
    expect(Math.max(...before.liveTops) - Math.min(...before.liveTops)).toBeLessThanOrEqual(0.5)
    expect(before.doneTop).toBeGreaterThanOrEqual(before.liveBottom - 0.5)
    expect(Math.abs(before.doneRight - before.actionsRight)).toBeLessThanOrEqual(1)

    // The words typed: the guess names it, and the picker keeps its width.
    await picker.getByLabel('Type a date').fill('este dia')
    await expect(picker.locator('.date-value-picker-guess')).toHaveText('This day, where the search sits')
    expect((await pickerLayout(picker)).width).toBeCloseTo(before.width, 0)
    await picker.getByLabel('Type a date').press('Enter')
    await expect(clause.locator('.search-clause-chip')).toHaveText('this day')
    await expect.poll(() => workspaceText(ws.dir)).toContain('"dateConstant":"this-day"')
    expect(await searchResults(page, 'Due on this day')).toEqual(['Renew the library card'])
    // On a day, the panel says nothing of a missing day.
    await expect(item.locator('.search-setup-this-day')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('the Template search of the tag for every day lists each day its own', async () => {
  const ws = await launch(ORG())
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    await chooseDayTag(page, 'daily')
    await expect(page.locator('.app-main .block-editor-input', { hasText: /^Due today/ })).toBeVisible()
    await openSearch(page, 'Due today')
    await expect.poll(() => searchResults(page, 'Due today')).toEqual(['Renew the library card'])

    await page.locator('.calendar-nav .calendar-nav-btn', { hasText: 'Previous day' }).click()
    await expect(page.locator('.block-editor-input', { hasText: 'written yesterday' })).toBeVisible()
    await openSearch(page, 'Due today')
    await expect.poll(() => searchResults(page, 'Due today')).toEqual(['Post the parcel'])
    expect(workspaceText(ws.dir)).not.toContain(':TEMPLATE_SOURCE:')
  } finally {
    await ws.close()
  }
})

test('a search on no day lists nothing and says why', async () => {
  const ws = await launch(ORG())
  const { page } = ws
  try {
    await gotoSection(page, 'Tags')
    await rowWithText(page, 'daily').locator('.outline-item-bullet').first().click()
    await rowWithText(page, 'Template').locator('.outline-item-bullet').first().click()
    await expect(page.locator('.app-main .block-editor-input', { hasText: /^Due today/ })).toBeVisible()
    const item = await openSearch(page, 'Due today')
    await expect(item.locator('.search-setup-this-day')).toHaveText(NOTE)
    expect(await searchResults(page, 'Due today')).toEqual([])
  } finally {
    await ws.close()
  }
})
