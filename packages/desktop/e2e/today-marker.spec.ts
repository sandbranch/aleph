// Today's marker stands centred on its date's line, on the page's title and
// on the Calendar's heading (design system D109), read from the pixels: its
// ink's middle against the digits' middle of the day's number. The title's
// marker sat 3.65px low, centred on the title's box with the margin under it
// (the note of 2026-10-28). Since 2026-11-14 it sits a quarter of the face's
// cap height less its x-height below the digits' middle, where the line reads
// as centred (the Inbox: 1px down); the Calendar's heading keeps the digits'
// middle.
//
// The digits' middle is the figures' own, the same on every day: half a 7's
// height above the baseline. The ink of today's number alone moved with the
// day, since a round figure's curve and a 1's flag reach past the flat lines
// a 5 and a 7 keep: the 5th read 1px off where the 6th read 0.75 (backlog
// #1371, checked on every day of a month with the clock set).

import { expect, test, type Page } from '@playwright/test'
import { launchWith, type Workspace } from './workspace.js'
import { elementInk, textInk, type Ink } from './ink.js'
import { madeAt } from '../test-support/org-headings.js'

interface FaceMeasures {
  /** How far below its digits' middle the line reads as centred. */
  drop: number
  /** How far the middle of `digits`' ink sits above the digits' middle. */
  shift: number
}

/**
 * The face's heights for `el`'s line and `digits` in it, read from the cut
 * the line draws: a face with an optical-size axis picks its cut by the
 * size it is set at, and the title pins its own (D141, Source Serif at opsz
 * 18), so the canvas is set at that size. At 100px it read the display cut,
 * a drop of 0.052em where the title draws 0.045em.
 *
 * `drop`: a quarter of the cap height less the x-height. `shift`: the run
 * against a 7, which stands on the baseline and reaches the figures' flat
 * top, so the digits' middle is the same on every day.
 */
function faceMeasures(el: ReturnType<Page['locator']>, digits: string): Promise<FaceMeasures> {
  return el.evaluate((node, digits) => {
    const style = getComputedStyle(node)
    const pinned = /"opsz" ([\d.]+)/.exec(style.fontVariationSettings)
    const opsz = pinned?.[1]
    const size = opsz === undefined ? parseFloat(style.fontSize) : parseFloat(opsz)
    const c = document.createElement('canvas').getContext('2d')
    if (c === null) throw new Error('no canvas')
    c.font = `${style.fontWeight} ${String(size)}px ${style.fontFamily}`
    const em = parseFloat(style.fontSize) / size
    const cap = c.measureText('H').actualBoundingBoxAscent
    const x = c.measureText('x').actualBoundingBoxAscent
    const middle = (run: string) => {
      const m = c.measureText(run)
      return (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2
    }
    return { drop: ((cap - x) / 4) * em, shift: (middle(digits) - middle('7')) * em }
  }, digits)
}

/** The digits' middle of `digits` inside `el`, on the page, from their ink. */
async function digitsMiddle(page: Page, el: ReturnType<Page['locator']>, digits: string): Promise<number> {
  const ink = await textInk(page, el, digits)
  return (ink.top + ink.bottom) / 2 - (await faceMeasures(el, digits)).shift
}

/** How far `ink`'s middle sits below `y`. */
const middleBelow = (ink: Ink, y: number): number => (ink.top + ink.bottom) / 2 - y

const STAMP = '[2026-10-28 Wed 09:00]'
const { drawer } = madeAt(STAMP)
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

/**
 * Today's marker against its date, on the title and then on the continuous
 * Calendar's heading, in both themes.
 */
async function markerOnItsDate(ws: Workspace, day: string): Promise<void> {
  const { page } = ws
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    const marker = page.locator('.section-title-wrapper .today-marker')
    await expect(marker).toBeVisible()
    await page.waitForTimeout(300)
    const { drop } = await faceMeasures(page.locator('.section-title'), day)
    expect(drop).toBeGreaterThan(0.8)
    const off = middleBelow(await elementInk(page, marker), await digitsMiddle(page, page.locator('.section-title'), day))
    expect(Math.abs(off - drop), `the title's marker ${off.toFixed(2)}px below its date, ${drop.toFixed(2)} wanted (${scheme})`).toBeLessThanOrEqual(0.75)
  }

  // The continuous Calendar: today's heading, with a row so the day is made.
  await page.locator('.outline-item-add-row').first().click()
  await page.keyboard.type('a row on today')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+,')
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
  await page.getByRole('switch', { name: 'Continuous scrolling' }).click()
  await page.keyboard.press('Escape')
  const marker = page.locator('.day-stream .today-marker')
  await expect(marker).toBeVisible()
  await page.waitForTimeout(600)
  const label = page.locator('.day-heading-line:has(.today-marker) .day-heading-label')
  await expect(label).toContainText(day)
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(300)
    const off = middleBelow(await elementInk(page, marker), await digitsMiddle(page, label, day))
    expect(Math.abs(off), `the heading's marker ${off.toFixed(2)}px below its date (${scheme})`).toBeLessThanOrEqual(0.75)
  }
}

// The app's clock starts on the 18th (docs/plans/app-clock.md), so the day's
// number the marker is read against is fixed.
test("today's marker stands centred on its date's line, on the page and on the Calendar's heading", async () => {
  const ws = await launchWith(ORG, { now: '2026-03-18T12:00:00' })
  try {
    await markerOnItsDate(ws, '18')
  } finally {
    await ws.close()
  }
})

// The 15th: a 5's flat top and round foot put its ink's middle lowest of the
// figures, where the heading's marker, centred on its line, read 1px above
// the ink and 0.85px above the digits' middle (backlog #1371).
test("today's marker stands centred on its date on the 15th, whose figures' ink sits lowest", async () => {
  const ws = await launchWith(ORG, { now: '2026-03-15T12:00:00' })
  try {
    await expect(ws.page.locator('.section-title')).toContainText('15')
    await markerOnItsDate(ws, '15')
  } finally {
    await ws.close()
  }
})
