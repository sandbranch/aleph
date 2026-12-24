// The day page's Previous day and Next day (backlog #1502, docs/plans/day-page-steps.md):
// a step lands the day it asks for at once, a press counts from the day the
// last press asked for, and a fade never holds the next press back. A single
// step still fades whole (D45); a chain shows one fade at most. The
// millisecond bound holds on the Mac alone (`onTheMac`): the counts, the days
// landed and the calls' order hold everywhere.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { dayName, datetree, CALENDAR_NOW as NOW } from './calendar-days.js'
import { gotoSection, invokedCalls, launchWith, tapInvokes, launchOn } from './workspace.js'
import { onTheMac } from '../test-support/on-the-mac.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on the day the calendar helpers name (docs/plans/app-clock.md).
const launch = launchOn(NOW)

const HOME = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

/** Today with a row, and one row on each of the four days before. */
const STEPS = `${HOME}${datetree([
  { offset: 0, rows: ['a row today'] },
  { offset: -1, rows: ['a row one day back'] },
  { offset: -2, rows: ['a row two days back'] },
  { offset: -3, rows: ['a row three days back'] },
  { offset: -4, rows: ['a row four days back'] },
])}`

interface Frame {
  at: number
  title: string
  fading: boolean
  rows: number
}

interface Recorded {
  frames: Frame[]
  /** Each pointerdown's time, stamped in the capture phase. */
  downs: number[]
}

const nav = (page: Page, label: string) => page.locator('.calendar-nav .calendar-nav-btn', { hasText: label })

/** A press by where the button is, as a hand's: no scroll, no wait for the page to settle. */
async function pressAt(page: Page, label: string) {
  const box = present(await nav(page, label).boundingBox())
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

/** The fade has ended: no picture of the old page is left over the new one. */
const faded = (page: Page) => page.waitForFunction(() => !document.documentElement.classList.contains('view-fading'))

const title = (page: Page) => page.locator('.app-main .section-title').first().innerText()

/** Counts the calls to `document.startViewTransition`, one for each fade. */
async function countFades(page: Page) {
  await page.evaluate(() => {
    const w = window as Window & { fades?: number }
    w.fades = 0
    const start = document.startViewTransition.bind(document)
    document.startViewTransition = ((callback?: ViewTransitionUpdateCallback) => {
      w.fades = (w.fades ?? 0) + 1
      return start(callback)
    }) as typeof document.startViewTransition
  })
}

const fades = (page: Page) => page.evaluate(() => (window as Window & { fades?: number }).fades ?? 0)

/** Records the main view on every frame for `ms`, and each press's time, while the gesture runs. */
async function recordFrames(page: Page, ms: number): Promise<{ done: Promise<Recorded> }> {
  const recorded = page.evaluate(
    (ms) =>
      new Promise<Recorded>((resolve) => {
        const frames: Frame[] = []
        const downs: number[] = []
        const stamp = () => downs.push(performance.now())
        window.addEventListener('pointerdown', stamp, true)
        const start = performance.now()
        const tick = () => {
          const at = performance.now()
          frames.push({
            at,
            title: (document.querySelector('.app-main .section-title')?.textContent ?? '').trim(),
            fading: document.documentElement.classList.contains('view-fading'),
            rows: document.querySelectorAll('.app-main .outline-item-row[data-placement-id]').length,
          })
          if (at - start < ms) requestAnimationFrame(tick)
          else {
            window.removeEventListener('pointerdown', stamp, true)
            resolve({ frames, downs })
          }
        }
        requestAnimationFrame(tick)
      }),
    ms,
  )
  await page.waitForTimeout(30)
  return { done: recorded }
}

/** The calls to get_or_create_date, as the days they asked for. */
async function asked(ws: Awaited<ReturnType<typeof launchWith>>): Promise<string[]> {
  return (await invokedCalls(ws.app, 'steps'))
    .filter((c) => c.channel === 'get_or_create_date')
    .map((c) => {
      const { year, month, day } = c.args as { year: number; month: number; day: number }
      return `${year}-${month}-${day}`
    })
}

const dayKey = (offset: number) => {
  const d = new Date(NOW)
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/** The Calendar open on today's page, once its row shows. */
async function openToday() {
  const ws = await launch(STEPS)
  await gotoSection(ws.page, 'Calendar')
  await expect(ws.page.locator('.block-editor-input', { hasText: 'a row today' })).toBeVisible()
  return ws
}

test('three quick presses of Previous day land three days back, with one fade at most', async () => {
  const ws = await openToday()
  try {
    const { page } = ws
    await countFades(page)
    const recording = await recordFrames(page, 1500)
    for (let i = 0; i < 3; i++) {
      await pressAt(page, 'Previous day')
      if (i < 2) await page.waitForTimeout(60)
    }
    await expect.poll(() => title(page)).toContain(dayName(-3))
    await expect(page.locator('.block-editor-input', { hasText: 'a row three days back' })).toBeVisible()
    const { frames, downs } = await recording.done
    expect(await fades(page)).toBeLessThanOrEqual(1)
    const lastPress = present(downs[2])
    const landed = frames.find((f) => f.at >= lastPress && f.title.includes(dayName(-3)) && !f.fading)
    expect(landed, JSON.stringify(frames.map((f) => [Math.round(f.at - lastPress), f.title, f.fading, f.rows]))).toBeDefined()
    // The Mac's bound; the counts above hold everywhere.
    expect(present(landed).at - lastPress).toBeLessThanOrEqual(onTheMac(200))
  } finally {
    await ws.close()
  }
})

test('presses count from the day the last one asked for, while the main process is slow to answer', async () => {
  const ws = await openToday()
  try {
    const { page } = ws
    await tapInvokes(ws.app, 'steps', { record: ['get_or_create_date'], delay: { channels: ['get_or_create_date'], ms: 150 } })
    const recording = await recordFrames(page, 1500)
    for (let i = 0; i < 3; i++) {
      await pressAt(page, 'Previous day')
      if (i < 2) await page.waitForTimeout(40)
    }
    await expect.poll(() => title(page)).toContain(dayName(-3))
    const { frames } = await recording.done
    const shown = frames.map((f) => f.title)
    expect(shown.some((t) => t.includes(dayName(-1)))).toBe(false)
    expect(shown.some((t) => t.includes(dayName(-2)))).toBe(false)
    expect(await asked(ws)).toEqual([dayKey(-1), dayKey(-2), dayKey(-3)])
  } finally {
    await ws.close()
  }
})

test('Today after a step still waiting stays on today', async () => {
  const ws = await openToday()
  try {
    const { page } = ws
    await pressAt(page, 'Previous day')
    await expect.poll(() => title(page)).toContain(dayName(-1))
    await faded(page)
    await pressAt(page, 'Previous day')
    await expect.poll(() => title(page)).toContain(dayName(-2))
    await faded(page)
    await tapInvokes(ws.app, 'steps', { record: ['get_or_create_date'], delay: { channels: ['get_or_create_date'], ms: 150 } })
    await pressAt(page, 'Previous day')
    await page.waitForTimeout(40)
    await pressAt(page, 'Today')
    await expect.poll(() => title(page)).toContain(dayName(0))
    await page.waitForTimeout(500)
    expect(await title(page)).toContain(dayName(0))
  } finally {
    await ws.close()
  }
})

test('a single press still fades, and the day arrives whole', async () => {
  const ws = await openToday()
  try {
    const { page } = ws
    await countFades(page)
    const recording = await recordFrames(page, 700)
    await pressAt(page, 'Previous day')
    const { frames } = await recording.done
    expect(await fades(page)).toBe(1)
    for (const f of frames) {
      expect(f.title, JSON.stringify(frames.map((x) => [x.title, x.rows]))).not.toBe('')
      expect(f.rows, `${f.title}: ${JSON.stringify(frames.map((x) => [x.title, x.rows]))}`).toBeGreaterThan(0)
    }
    const last = present(frames[frames.length - 1])
    expect(last.title).toContain(dayName(-1))
    expect(last.fading).toBe(false)
    expect(await page.evaluate(() => document.activeElement?.textContent ?? '')).toContain('Previous day')
  } finally {
    await ws.close()
  }
})

test('with a side pane open, three presses 100 ms apart still land three days back (#1618)', async () => {
  const ws = await openToday()
  try {
    const { page } = ws
    await tapInvokes(ws.app, 'steps', { record: ['get_or_create_date'] })
    await page.locator('.block-editor-input', { hasText: 'a row today' }).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(page.locator('.app-main--side')).toBeVisible()
    for (let i = 0; i < 3; i++) {
      await pressAt(page, 'Previous day')
      if (i < 2) await page.waitForTimeout(100)
    }
    await expect.poll(() => title(page)).toContain(dayName(-3))
    expect(await asked(ws)).toEqual([dayKey(-1), dayKey(-2), dayKey(-3)])
  } finally {
    await ws.close()
  }
})
