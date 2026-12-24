// The continuous calendar's reach (backlog #1351, docs/plans/continuous-calendar-reach.md):
// the list ends at its oldest day, a run of three or more empty dates before
// the last week folds into one line, a date the list doesn't show is revealed
// as a day never made (nothing written until a row is), and a step to another
// day never cross-fades (#1502's continuous half).

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { dayBlockId, present } from '@aleph/shared'
import { invokedCalls, launchOn, tapInvokes, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { MONTHS, continuous, dated, datetree, dayAtLine, dayName, madeDay, neverMade, pad, press, CALENDAR_NOW as NOW } from './calendar-days.js'
import { centreBelow, elementInk, textInk } from './ink.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on the day the calendar helpers name (docs/plans/app-clock.md).
const launch = launchOn(NOW)

const HOME = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

/** Today, 10, 30 and 31 days back: the list below the week back is two empty dates, a day, a fold of 19, two days, the end. */
const REACH = `${HOME}${datetree([
  { offset: 0, rows: ['today one'] },
  { offset: -10, rows: ['ten days back'] },
  { offset: -30, rows: ['thirty days back'] },
  { offset: -31, rows: ['thirty-one days back'] },
])}`

/** Today with a hundred rows, and one row on each of the three days before. */
const STEPS = `${HOME}${datetree([
  { offset: 0, rows: Array.from({ length: 100 }, (_, i) => `row ${i}`) },
  { offset: -1, rows: ['one back'] },
  { offset: -2, rows: ['two back'] },
  { offset: -3, rows: ['three back'] },
])}`

const CALLS = ['get_or_create_date', 'create_block']

/** Scrolled to the list's end, once the landing on today has settled and the end's room is measured. */
const scrollToEnd = async (page: Page) => {
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.app-main')
    if (el === null) throw new Error('no scroller')
    el.scrollTop = 1e9
  })
  await page.waitForTimeout(800)
}

/** The date picker open on its button, stepped to the month of `offset` and a day picked. */
async function pickIn(page: Page, offset: number) {
  const picker = page.locator('.calendar-date-picker')
  await expect(picker).toBeVisible()
  const t = dated(offset)
  const title = `${String(MONTHS[t.m - 1])} ${t.y}`
  for (let i = 0; i < 24; i++) {
    if ((await picker.locator('.calendar-date-picker-title').textContent()) === title) break
    await picker.getByRole('button', { name: 'Previous month' }).click()
  }
  await expect(picker.locator('.calendar-date-picker-title')).toHaveText(title)
  await picker
    .locator('.calendar-date-picker-cell:not(.is-empty)', { hasText: new RegExp(`^${t.d}$`) })
    .first()
    .click()
}

const folds = (page: Page) => page.locator('.day-stream-fold')

test('past the week back, the list holds the days that exist and folds a run of empty dates into one line', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await scrollToEnd(page)
    await expect(neverMade(page, -8)).toBeVisible()
    await expect(neverMade(page, -9)).toBeVisible()
    await expect(folds(page)).toHaveCount(1)
    const first = dated(-11)
    await expect(folds(page)).toContainText(`${first.d} ${String(MONTHS[first.m - 1])}`)
    expect(present(await folds(page).locator('.day-stream-fold-text').textContent()).startsWith('19 days with nothing written, ')).toBe(true)
    await expect(page.locator('.day-heading-label', { hasText: dayName(-20) })).toHaveCount(0)
    await expect(page.locator('.day-heading-label', { hasText: dayName(-32) })).toHaveCount(0)
    await expect(page.locator('.day-stream-earlier-btn')).toHaveText('Pick an earlier day…')
  } finally {
    await ws.close()
  }
})

test('the scroll ends with the oldest day under the trail, ‘Pick an earlier day…’ under its rows', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await scrollToEnd(page)
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-31))
    const row = present(await page.locator('.block-editor-input', { hasText: 'thirty-one days back' }).boundingBox())
    const end = present(await page.locator('.day-stream-earlier-btn').boundingBox())
    expect(end.y).toBeGreaterThan(row.y + row.height)
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.app-main')
      if (el === null) throw new Error('no scroller')
      el.scrollTop += 500
    })
    await page.waitForTimeout(500)
    expect(await dayAtLine(page)).toBe(dayName(-31))
  } finally {
    await ws.close()
  }
})

test('a date picked in a fold shows as never made and writes nothing; writing there makes the day with its date’s id', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await tapInvokes(ws.app, 'reach', { record: CALLS })
    await page.locator('.day-heading-label', { hasText: dayName(-10) }).click()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-10))
    await page.locator('.day-stream-fold-btn').click()
    await pickIn(page, -20)
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-20))
    await expect(neverMade(page, -20)).toBeVisible()
    await expect(folds(page)).toHaveCount(2)
    for (const text of await folds(page).locator('.day-stream-fold-text').allTextContents()) expect(text.startsWith('9 days')).toBe(true)
    expect(await invokedCalls(ws.app, 'reach')).toEqual([])
    const t = dated(-20)
    const heading = `***** ${t.y}-${pad(t.m)}-${pad(t.d)} ${t.weekday}`
    expect(workspaceText(ws.dir)).not.toContain(heading)
    await neverMade(page, -20).locator('.outline-item-add-row').click()
    await page.keyboard.type('written on a picked day')
    await expect(madeDay(page, -20).locator('.block-editor-input')).toHaveText(['written on a picked day'])
    await expect
      .poll(
        () => {
          const text = workspaceText(ws.dir)
          const at = text.indexOf(heading)
          return (
            at >= 0 &&
            text
              .slice(at)
              .split('\n')
              .slice(0, 6)
              .includes(`:ID: ${dayBlockId(t.y, t.m, t.d)}`)
          )
        },
        { timeout: 5000 },
      )
      .toBe(true)
  } finally {
    await ws.close()
  }
})

test('‘Pick an earlier day…’ opens a date before the oldest day as never made, and the list ends under it', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await tapInvokes(ws.app, 'reach', { record: CALLS })
    await scrollToEnd(page)
    await page.locator('.day-stream-earlier-btn').click()
    await pickIn(page, -45)
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-45))
    await expect(neverMade(page, -45)).toBeVisible()
    await expect(folds(page).last().locator('.day-stream-fold-text')).toContainText('13 days with nothing written')
    await scrollToEnd(page)
    expect(await dayAtLine(page)).toBe(dayName(-45))
    expect((await invokedCalls(ws.app, 'reach')).filter((c) => c.channel === 'get_or_create_date')).toEqual([])
  } finally {
    await ws.close()
  }
})

test('a date picked and left unwritten drops out when the next date is revealed', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await page.locator('.day-heading-label', { hasText: dayName(-10) }).click()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-10))
    await page.waitForTimeout(500)
    await page.locator('.day-stream-fold-btn').click()
    await pickIn(page, -20)
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-20))
    await expect(neverMade(page, -20)).toBeVisible()
    await page.waitForTimeout(1000)
    await press(page, 'Previous day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-21))
    await expect(neverMade(page, -21)).toBeVisible()
    await expect(neverMade(page, -20)).toHaveCount(0)
    await expect(neverMade(page, -22)).toHaveCount(0)
    await expect(folds(page)).toHaveCount(2)
    expect(workspaceText(ws.dir)).not.toContain(`${dated(-20).y}-${pad(dated(-20).m)}-${pad(dated(-20).d)}`)
  } finally {
    await ws.close()
  }
})

test('Previous day steps into a fold one date at a time, and Next day comes back', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await page.locator('.day-heading-label', { hasText: dayName(-10) }).click()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-10))
    await press(page, 'Previous day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-11))
    await expect(neverMade(page, -11)).toBeVisible()
    await expect(folds(page).last().locator('.day-stream-fold-text')).toContainText('18 days')
    await press(page, 'Next day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-10))
  } finally {
    await ws.close()
  }
})

test('a date picked past the week ahead shows among the days ahead and makes no day', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await tapInvokes(ws.app, 'reach', { record: CALLS })
    const box = present(await page.locator('.sticky-trail .calendar-nav-pick').boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    for (let i = 0; i < 3; i++) await picker.getByRole('button', { name: 'Next month' }).click()
    await picker.locator('.calendar-date-picker-cell', { hasText: /^1$/ }).first().click()
    const target = new Date(NOW)
    target.setDate(1)
    target.setMonth(target.getMonth() + 3)
    const year = target.getFullYear() === new Date(NOW).getFullYear() ? '' : ` ${target.getFullYear()}`
    const name = `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][target.getDay()] ?? ''}, 1 ${String(MONTHS[target.getMonth()])}${year}`
    await expect.poll(() => dayAtLine(page)).toBe(name)
    await expect(page.locator('.day-stream-day.is-empty .day-heading-label', { hasText: name })).toBeVisible()
    await expect(page.locator('.day-stream-ahead', { hasText: /months/ })).toHaveCount(1)
    expect((await invokedCalls(ws.app, 'reach')).filter((c) => c.channel === 'get_or_create_date')).toEqual([])
  } finally {
    await ws.close()
  }
})

test('the arrows reach a fold’s button; Enter opens its picker on a day, Escape brings the focus back', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await page.locator('.day-heading-label', { hasText: dayName(-10) }).click()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-10))
    await page.waitForTimeout(800)
    await page.locator('.block-editor-input', { hasText: 'ten days back' }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('ArrowDown')
    const focused = (cls: string) => page.evaluate((c) => document.activeElement?.classList.contains(c) === true, cls)
    await expect.poll(() => focused('day-stream-fold-btn')).toBe(true)
    // The list's own settling after the landing scrolls, and a scroll closes a picker.
    await page.waitForTimeout(800)
    await page.keyboard.press('Enter')
    await expect(page.locator('.calendar-date-picker')).toBeVisible()
    await expect.poll(() => focused('calendar-date-picker-cell')).toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.locator('.calendar-date-picker')).toHaveCount(0)
    await expect.poll(() => focused('day-stream-fold-btn')).toBe(true)
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.activeElement
          return (
            el?.classList.contains('block-editor-input') === true &&
            el.closest('.outline-item.is-day-heading')?.querySelector('.day-heading-label')?.textContent !== undefined
          )
        }),
      )
      .toBe(true)
    await expect(madeDay(page, -30).locator('.block-editor-input:focus')).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('Previous day never fades, and three quick presses land on the third day back (#1502)', async () => {
  const ws = await launch(STEPS)
  const { page } = ws
  try {
    await continuous(page)
    await page.waitForTimeout(600)
    await page.evaluate(() => {
      const root = document.documentElement
      root.dataset['fades'] = '0'
      let had = root.classList.contains('view-fading')
      new MutationObserver(() => {
        const has = root.classList.contains('view-fading')
        if (has && !had) root.dataset['fades'] = String(Number(root.dataset['fades']) + 1)
        had = has
      }).observe(root, { attributes: true, attributeFilter: ['class'] })
    })
    for (let i = 0; i < 3; i++) {
      await press(page, 'Previous day')
      await page.waitForTimeout(40)
    }
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-3))
    expect(await page.evaluate(() => document.documentElement.dataset['fades'])).toBe('0')
  } finally {
    await ws.close()
  }
})

/** The fold's line, its button and the end's button, standing on one line from the pixels, in both themes. */
async function standOnOneLine(page: Page, scheme: 'light' | 'dark', shot: (name: string) => Promise<void>) {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
  await page.waitForTimeout(300)
  const centred = async (el: Locator) => {
    await el.evaluate((e) => {
      e.scrollIntoView({ block: 'center' })
    })
  }
  const text = page.locator('.day-stream-fold-text')
  const button = page.locator('.day-stream-fold-btn')
  await centred(text)
  await page.waitForTimeout(300)
  const capital = await textInk(page, button, 'P')
  const measures = {
    count: centreBelow(await textInk(page, text, '19'), capital),
    foldGlyph: centreBelow(await elementInk(page, button.locator('svg')), capital),
  }
  await shot(`fold-${scheme}`)
  await button.click()
  await expect(page.locator('.calendar-date-picker')).toBeVisible()
  await shot(`fold-picker-${scheme}`)
  await page.keyboard.press('Escape')
  await expect(page.locator('.calendar-date-picker')).toHaveCount(0)
  const end = page.locator('.day-stream-earlier-btn')
  await scrollToEnd(page)
  const endCapital = await textInk(page, end, 'P')
  const endGlyph = centreBelow(await elementInk(page, end.locator('svg')), endCapital)
  await shot(`end-${scheme}`)
  return { ...measures, endGlyph }
}

test('a fold’s line, its button and the end’s button stand on one line, from the pixels, in both themes', async () => {
  const ws = await launch(REACH)
  const { page } = ws
  try {
    await continuous(page)
    await scrollToEnd(page)
    for (const scheme of ['light', 'dark'] as const) {
      const m = await standOnOneLine(page, scheme, async (name) => {
        await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
      })
      test.info().annotations.push({ type: 'ink', description: `${scheme}: ${JSON.stringify(m)}` })
      expect(Math.abs(m.count)).toBeLessThanOrEqual(0.75)
      expect(Math.abs(m.foldGlyph)).toBeLessThanOrEqual(0.75)
      expect(Math.abs(m.endGlyph)).toBeLessThanOrEqual(0.75)
    }
  } finally {
    await ws.close()
  }
})
