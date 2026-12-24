// The continuous calendar (VZ2, docs/plans/virtualization.md): with
// Settings › Calendar › Continuous scrolling on, the Calendar is every day in
// one list, newest first, today's heading at the trail's line. Each day is
// its row, open as a heading, with its rows, a + row and its References; a
// date with no day shows its heading and a + row, and writing there makes
// the day. The day controls sit on the trail's line.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchOn, workspaceText } from './workspace.js'
import { present } from '@aleph/shared'
import { drawer, STAMP } from '../test-support/org-headings.js'
import { DAYS, MONTHS, continuous, dated, datetree, dayAtLine, dayName, headings, pad, press, CALENDAR_NOW as NOW } from './calendar-days.js'

// The app's clock starts on the day the calendar helpers name (docs/plans/app-clock.md).
const launch = launchOn(NOW)

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${datetree([
  { offset: 0, rows: ['today one', 'today two'] },
  { offset: -1, rows: ['yesterday one'] },
  { offset: -5, rows: ['five days ago'] },
  { offset: 1, rows: ['tomorrow one'] },
  { offset: 30, rows: ['a month ahead'] },
])}`

/** The workspace's settings file, as it is now, but for what an open records beside them: the home time zone
 * (docs/plans/home-time-zone.md) and the numbers' marks (docs/plans/fx2-formula-rows.md). */
const settingsFile = (dir: string): unknown => {
  const settings = JSON.parse(readFileSync(join(dir, '.aleph', 'settings.json'), 'utf8')) as Record<string, unknown>
  delete settings['timeZone']
  delete settings['numbers']
  return settings
}

test('the setting turns the Calendar into one list of days, newest first, today at the line', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    // Paged, as before: today's own page.
    await expect(page.locator('.section-title')).toHaveText(dayName(0))
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
    await page.getByRole('switch', { name: 'Continuous scrolling' }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
    // The workspace's, kept in its folder (docs/plans/v2-self-contained-workspace.md).
    await expect.poll(() => settingsFile(ws.dir)).toEqual({ calendar: { continuous: true } })
    // Tomorrow above today, yesterday below, each day's rows under its heading.
    const names = await headings(page)
    const at = names.indexOf(dayName(0))
    expect(names[at - 1]).toBe(dayName(1))
    expect(names[at + 1]).toBe(dayName(-1))
    const today = page.locator('.outline-item.is-day-heading', { has: page.locator('.day-heading-label', { hasText: dayName(0) }) })
    await expect(today.locator('.block-editor-input')).toHaveText(['today one', 'today two'])
    // Today's heading is its date, its marker beside it, and no other day's has one (D109).
    await expect(today.locator('.day-heading-label').first()).toHaveText(dayName(0))
    await expect(today.locator('.today-marker')).toHaveText('Today')
    await expect(page.locator('.day-stream .today-marker')).toHaveCount(1)
    // A day with nothing written shows its heading, muted, and a + row.
    await expect(page.locator('.day-stream-day.is-empty .day-heading-label', { hasText: dayName(-2) })).toBeVisible()

    // Off again: today's page.
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
    await page.getByRole('switch', { name: 'Continuous scrolling' }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.day-stream')).toHaveCount(0)
    await expect(page.locator('.section-title')).toHaveText(dayName(0))
    await expect.poll(() => settingsFile(ws.dir)).toEqual({})
  } finally {
    await ws.close()
  }
})

test('writing under a day with nothing in it makes the day, as its datetree heading', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    const empty = page.locator('.day-stream-day.is-empty', { has: page.locator('.day-heading-label', { hasText: dayName(-2) }) })
    await empty.locator('.outline-item-add-row').click()
    await page.keyboard.type('written on an empty day')
    await expect(page.locator('.outline-item.is-day-heading', { has: page.locator('.day-heading-label', { hasText: dayName(-2) }) })
      .locator('.block-editor-input')).toHaveText(['written on an empty day'])
    const t = dated(-2)
    const heading = `***** ${t.y}-${pad(t.m)}-${pad(t.d)} ${t.weekday}`
    await expect.poll(() => {
      const text = workspaceText(ws.dir)
      const at = text.indexOf(heading)
      return at >= 0 && text.slice(at).split('\n').slice(0, 8).some((l) => l === '****** written on an empty day')
    }, { timeout: 5000 }).toBe(true)
    // Scrolling past days makes none.
    const before = workspaceText(ws.dir).match(/^\*{5} \d{4}-/gmu)?.length
    await page.evaluate(() => {
                                const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop += 3000 })
    await page.waitForTimeout(1500)
    expect(workspaceText(ws.dir).match(/^\*{5} \d{4}-/gmu)?.length).toBe(before)
  } finally {
    await ws.close()
  }
})

test('Previous day, Next day and Today move the day at the line, and the trail names the day', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    // Previous and Next show their chevrons alone, named by their words.
    const trail = page.locator('.sticky-trail')
    for (const name of ['Previous day', 'Next day']) {
      await expect(trail.getByRole('button', { name, exact: true })).toHaveText('')
      await expect(trail.getByRole('button', { name, exact: true })).toHaveAttribute('title', name)
    }
    await press(page, 'Previous day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    await press(page, 'Previous day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-2))
    await press(page, 'Next day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    await press(page, 'Next day')
    await press(page, 'Next day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(1))
    // Far down, then Today. A scroll set from a script is no user's, so it
    // waits for the glide to end; a wheel or a press would end it.
    await page.waitForTimeout(600)
    await page.evaluate(() => {
                                const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop += 6000 })
    await expect.poll(() => dayAtLine(page)).not.toBe(dayName(1))
    await press(page, 'Today')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
    // Into today's rows, its heading gone under the trail: the trail names the day.
    await page.waitForTimeout(600)
    await page.evaluate(() => {
                                const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop += 110 })
    await expect(page.locator('.sticky-trail .crumbs')).toHaveText(dayName(0))
    // The band takes the room under the controls, the path centred on them.
    const fit = await page.evaluate(() => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const band = parseFloat(getComputedStyle(inPage(document.querySelector('.main-titlebar')), '::before').height)
      const today = inPage(document.querySelector('.sticky-trail .calendar-nav-today')).getBoundingClientRect()
      const crumbs = inPage(document.querySelector('.sticky-trail .crumbs')).getBoundingClientRect()
      return { under: band - today.bottom, off: (crumbs.top + crumbs.bottom) / 2 - (today.top + today.bottom) / 2 }
    })
    expect(fit.under).toBe(8)
    expect(Math.abs(fit.off)).toBeLessThanOrEqual(0.5)
  } finally {
    await ws.close()
  }
})

test('ahead, every day for a week, then the days that exist under how far ahead they are', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    // At the list's top, once the list has settled on today.
    await page.waitForTimeout(800)
    await page.evaluate(() => {
                                const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop = 0 })
    await page.waitForTimeout(600)
    const names = await page.locator('.day-stream .outline-window-item .day-heading-label').allTextContents()
    // The day a month ahead, then the seventh day ahead, with nothing between.
    const far = names.indexOf(dayName(30))
    expect(far).toBeGreaterThanOrEqual(0)
    expect(names[far + 1]).toBe(dayName(7))
    expect(names).not.toContain(dayName(8))
    await expect(page.locator('.day-stream-ahead')).toHaveText(['In 4 weeks'])
    await expect(page.locator('.day-stream-later-btn')).toHaveText('Pick a later day…')
  } finally {
    await ws.close()
  }
})

test('a date picked past the week takes its place among the days ahead, in the list', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    const box = present(await page.locator('.sticky-trail .calendar-nav-pick').boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const picker = page.locator('.calendar-date-picker')
    await expect(picker).toBeVisible()
    for (let i = 0; i < 3; i++) await picker.getByRole('button', { name: 'Next month' }).click()
    await picker.locator('.calendar-date-picker-cell', { hasText: /^1$/ }).first().click()
    const target = new Date(NOW)
    target.setDate(1)
    target.setMonth(target.getMonth() + 3)
    await expect(page.locator('.day-stream')).toBeVisible()
    // A day of next year names its year (the answer, 2026-10-28).
    const year = target.getFullYear() === new Date(NOW).getFullYear() ? '' : ` ${target.getFullYear()}`
    await expect.poll(() => dayAtLine(page)).toBe(`${String(DAYS[target.getDay()])}, 1 ${String(MONTHS[target.getMonth()])}${year}`)
    await expect(page.locator('.day-stream-ahead', { hasText: /months/ })).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('every way to a day opens it in the list: a link, a crumb, its name, a link in the list', async () => {
  const YESTERDAY = 'dd000000-0000-4000-a000-000000000001'
  const FIVE = 'dd000000-0000-4000-a000-000000000005'
  const y = dated(-1)
  const f = dated(-5)
  const ws = await launch(ORG
    .replace(`***** ${y.y}-${pad(y.m)}-${pad(y.d)} ${y.weekday}\n`, `***** ${y.y}-${pad(y.m)}-${pad(y.d)} ${y.weekday}\n${drawer(YESTERDAY)}`)
    .replace(`***** ${f.y}-${pad(f.m)}-${pad(f.d)} ${f.weekday}\n`, `***** ${f.y}-${pad(f.m)}-${pad(f.d)} ${f.weekday}\n${drawer(FIVE)}`)
    .replace('*** a home row\n', `*** a home row\n*** see [[id:${YESTERDAY}][${dayName(-1)}]]\n`)
    .replace('****** today two\n', `****** today two\n****** back to [[id:${YESTERDAY}][yesterday]]\n****** further to [[id:${FIVE}][five days ago]]\n`))
  const { page } = ws
  try {
    await page.evaluate(() => window.aleph.setWorkspaceSettings({ calendar: { continuous: true } }))
    await page.reload()
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    // A link from Home.
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
    await page.locator(`.inline-link[data-link-id="${YESTERDAY}"]`).first().click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    // A crumb: a row's page, then the day above it.
    await press(page, 'Today')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
    await page.locator('.block-editor-input', { hasText: 'yesterday one' }).click()
    await page.keyboard.press('ControlOrMeta+Period')
    await expect(page.locator('.hoist-title')).toHaveText('yesterday one')
    await page.locator('.breadcrumb-bar .crumb', { hasText: dayName(-1) }).click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    // Its name in the list keeps it there.
    await page.locator('.day-heading-label', { hasText: dayName(-5) }).click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-5))
    // A link in a row of the list: the list moves to the day.
    await press(page, 'Today')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
    await page.locator('.day-stream .block-editor-input', { hasText: 'back to' }).first()
      .locator(`.inline-link[data-link-id="${YESTERDAY}"]`).click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    await expect(page.locator('.hoist-title')).toHaveCount(0)
    // And to another day than the one the view names.
    await press(page, 'Today')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
    await page.locator('.day-stream .block-editor-input', { hasText: 'further to' }).first()
      .locator(`.inline-link[data-link-id="${FIVE}"]`).click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-5))
    await expect(page.locator('.hoist-title')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Next day from the week’s last day shows the day after it', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    for (let i = 0; i < 7; i++) await press(page, 'Next day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(7))
    await page.waitForTimeout(500)
    await press(page, 'Next day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(8))
    await expect(page.locator('.day-stream')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('a row opened from a day walks the calendar path, and Back lands on the day', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    await press(page, 'Previous day')
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    await page.locator('.block-editor-input', { hasText: 'yesterday one' }).click()
    await page.keyboard.press('ControlOrMeta+Period')
    await expect(page.locator('.hoist-title')).toHaveText('yesterday one')
    const t = dated(-1)
    await expect(page.locator('.breadcrumb-bar .crumb')).toHaveText(['Calendar', String(t.y), present(MONTHS[t.m - 1]), dayName(-1)])
    const back = present(await page.locator('button[aria-label="Back"]').first().boundingBox())
    await page.mouse.click(back.x + back.width / 2, back.y + back.height / 2)
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
  } finally {
    await ws.close()
  }
})

test('↓ walks from a day’s last row into the day below', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    await page.locator('.block-editor-input', { hasText: 'today two' }).click()
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('.block-editor-input:focus')).toHaveText('yesterday one')
    // A row there stays the day's: Shift+Tab leaves it where it is.
    await page.keyboard.press('Shift+Tab')
    await expect(page.locator('.outline-item.is-day-heading', { has: page.locator('.day-heading-label', { hasText: dayName(-1) }) })
      .locator('.block-editor-input')).toHaveText(['yesterday one'])
  } finally {
    await ws.close()
  }
})

/**
 * Notes where today's heading is in every frame, as it is painted: an
 * intersection observer's first answer holds the boxes of the frame being
 * drawn, where a read between frames meets places no frame shows.
 */
async function watchToday(page: Page): Promise<void> {
  await page.addInitScript((today) => {
    const tops: number[] = []
    Object.assign(window, { todayTops: () => tops.splice(0) })
    const tick = () => {
      const label = [...document.querySelectorAll('.day-stream .day-heading-label')].find((el) => el.textContent.includes(today))
      if (label !== undefined) {
        const seen = new IntersectionObserver((entries) => {
          seen.disconnect()
          for (const entry of entries) if (entry.boundingClientRect.height > 0) tops.push(Math.round(entry.boundingClientRect.top))
        })
        seen.observe(label)
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, dayName(0))
}
/** The places noted since the last read. */
const todayTops = (page: Page) => page.evaluate<number[]>('todayTops()')

// The list and its window both followed a day growing above the view, and the
// trail's line was read before the trail held: the days showed up to a few
// rows off for a frame, and a press in it took the row above (backlog #36).
test('the list opens with today in its place, and no frame shows it anywhere else', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await watchToday(page)
    await continuous(page)
    for (let opening = 0; opening < 6; opening++) {
      await expect(page.locator('.day-stream .block-editor-input', { hasText: 'today two' })).toBeVisible()
      await page.waitForTimeout(500)
      const tops = await todayTops(page)
      expect(tops.length).toBeGreaterThan(5)
      expect([...new Set(tops)], `opening ${opening}`).toHaveLength(1)
      await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
      await expect(page.locator('.day-stream')).toHaveCount(0)
      await todayTops(page)
      await page.locator('.sidebar-item-label', { hasText: 'Calendar' }).first().click()
    }
  } finally {
    await ws.close()
  }
})

test('a row dragged into another day moves there; between two days it stays', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    const rowOf = (text: string) => page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: text }) }).first()
    const dayRows = (offset: number) =>
      page.locator('.outline-item.is-day-heading', { has: page.locator('.day-heading-label', { hasText: dayName(offset) }) }).locator('.block-editor-input')

    // At the rows' own depth, after yesterday's row: it moves into yesterday.
    // The hover waits for the bullet to hold still, and lands on it.
    await rowOf('today two').locator('.outline-item-bullet').first().hover()
    let bullet = present(await rowOf('today two').locator('.outline-item-bullet').first().boundingBox())
    let target = present(await rowOf('yesterday one').boundingBox())
    await page.mouse.down()
    await page.mouse.move(bullet.x + bullet.width / 2, target.y + target.height - 2, { steps: 10 })
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await page.mouse.up()
    await expect(dayRows(-1)).toHaveText(['yesterday one', 'today two'])
    await expect(dayRows(0)).toHaveText(['today one'])
    // Left of the rows' bullets, between today and yesterday: under Calendar itself, refused.
    bullet = present(await rowOf('today one').locator('.outline-item-bullet').first().boundingBox())
    target = present(await rowOf('yesterday one').boundingBox())
    await page.mouse.move(bullet.x + bullet.width / 2, bullet.y + bullet.height / 2)
    await page.mouse.down()
    await page.mouse.move(bullet.x - 40, target.y + target.height - 2, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    await expect(dayRows(0)).toHaveText(['today one'])
    await expect(dayRows(-1)).toHaveText(['yesterday one', 'today two'])

  } finally {
    await ws.close()
  }
})

test('turned on from a day’s page, the list opens on that day; the sidebar’s Calendar opens the list after', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    // Paged: a step to yesterday's page, which the section remembers.
    await page.locator('.calendar-nav-btn', { hasText: 'Previous day' }).click()
    await expect(page.locator('.section-title')).toHaveText(dayName(-1))
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
    await page.getByRole('switch', { name: 'Continuous scrolling' }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-1))
    // Away and back by the sidebar: the list, at today.
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
    await expect(page.locator('.day-stream')).toHaveCount(0)
    await page.locator('.sidebar-item-label', { hasText: 'Calendar' }).first().click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
  } finally {
    await ws.close()
  }
})

test('the wheel climbs through days whose rows load as they mount, never pulled back', async () => {
  // A recording of 2026-10-16: scrolling up stalled at a day, each day
  // mounting above the view at its name alone, then its rows, pulling the
  // view back down.
  const days = Array.from({ length: 20 }, (_, i) => ({
    offset: -i,
    rows: Array.from({ length: 4 }, (_, k) => `day ${i} row ${k}`),
  }))
  const ws = await launch(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${datetree(days)}`)
  const { page } = ws
  try {
    await continuous(page)
    // From the oldest day, up.
    const box = present(await page.locator('.sticky-trail .calendar-nav-pick').boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const t = dated(-19)
    if (t.m !== new Date(NOW).getMonth() + 1) await page.locator('.calendar-date-picker').getByRole('button', { name: 'Previous month' }).click()
    await page.locator('.calendar-date-picker-cell', { hasText: new RegExp(`^${t.d}$`) }).first().click()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(-19))
    await page.waitForTimeout(800)
    const scroller = present(await page.locator('.app-main').boundingBox())
    await page.mouse.move(scroller.x + scroller.width / 2, scroller.y + scroller.height / 2)
    const seen: string[] = []
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, -150)
      await page.waitForTimeout(80)
      seen.push((await dayAtLine(page)) ?? '')
    }
    // Each step's day is the same as the last or newer; never an older one.
    const offsets = seen.map((name) => Array.from({ length: 40 }, (_, k) => k - 20).find((o) => name.endsWith(dayName(o))) ?? NaN)
    for (let i = 1; i < offsets.length; i++) expect(offsets[i], seen.join(' | ')).toBeGreaterThanOrEqual(present(offsets[i - 1]))
    expect(present(offsets[offsets.length - 1]) - present(offsets[0]), seen.join(' | ')).toBeGreaterThan(8)
  } finally {
    await ws.close()
  }
})

test('back from the Graph, the Calendar opens on today', async () => {
  // Your steps of 2026-10-16: Calendar, Today, Graph, Calendar opened at the
  // list's top, a year past the newest day. A switch out of the Graph runs
  // no fade, and the list placed itself before its window could answer.
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await continuous(page)
    await press(page, 'Today')
    await page.locator('.sidebar-item-label', { hasText: 'Graph' }).first().click()
    await expect(page.locator('.graph-view')).toBeVisible()
    await page.locator('.sidebar-item-label', { hasText: 'Calendar' }).first().click()
    await expect(page.locator('.day-stream')).toBeVisible()
    await expect.poll(() => dayAtLine(page)).toBe(dayName(0))
  } finally {
    await ws.close()
  }
})

test('a day’s heading draws no guide and no thread to the active row; its rows do', async () => {
  // Your screenshot of 2026-10-16: the caret in a day's first row drew the
  // thread's start under the heading, which has no bullet for it to leave.
  const t = dated(0)
  const ws = await launch(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${t.y}
**** ${t.y}-${pad(t.m)} ${String(MONTHS[t.m - 1])}
***** ${t.y}-${pad(t.m)}-${pad(t.d)} ${t.weekday}
${drawer('cc000000-0000-4000-a000-000000000001')}A note on the day.
****** today one
****** today two
${drawer('cc000000-0000-4000-a000-000000000002')}******* under two
`)
  const { page } = ws
  try {
    await continuous(page)
    const day = page.locator('.outline-item.is-day-heading', { has: page.locator('.day-heading-label', { hasText: dayName(0) }) })
    const row = (text: string) => page.locator('.outline-item', { has: page.locator(':scope > .outline-item-row .block-editor-input', { hasText: new RegExp(`^${text}$`) }) }).first()
    /** What the row draws of the thread and the guide, past its text. */
    const drawn = (el: Element) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const r = inPage(el.querySelector(':scope > .outline-item-row'))
      const note = r.querySelector(':scope > .block-note--row')
      return {
        thread: getComputedStyle(r, '::after').display !== 'none',
        noteGuide: note === null ? null : getComputedStyle(note).backgroundImage !== 'none',
      }
    }
    await day.locator('.block-editor-input', { hasText: /^today one$/ }).click()
    expect(await day.evaluate(drawn)).toEqual({ thread: false, noteGuide: false })

    // Under a row of the day, the thread runs as anywhere.
    await row('today two').locator('.outline-item-bullet').first().click()
    await expect(row('under two')).toBeVisible()
    await row('under two').locator('.block-editor-input').first().click()
    expect(await row('today two').evaluate(drawn)).toMatchObject({ thread: true })
    expect(await day.evaluate(drawn)).toEqual({ thread: false, noteGuide: false })
  } finally {
    await ws.close()
  }
})

test('a day mounts at its full height from its first frame, scrolling either way', async () => {
  // Filed 2026-10-16, from a recording of scrolling up: a day mounted at
  // its name alone, then grew as its rows, fields and References arrived,
  // and one growing across the top of the view stepped the view back. The
  // days a few past the mounted ones are read ahead (`useDayPreload`).
  const dayId = (n: number) => `dd000000-0000-4000-a000-0000000000${pad(n)}`
  const STATUS = 'dd000000-0000-4000-a000-0000000000a1'
  const VALUE = 'dd000000-0000-4000-a000-0000000000a2'
  const days = Array.from({ length: 40 }, (_, i) => ({
    offset: -i,
    id: dayId(i),
    rows: Array.from({ length: 1 + (i % 4) }, (_, k) => `day ${i} row ${k}`),
  }))
  // A row with rows under it, three days back; a row whose tag gives it a
  // field, six back. Home mentions two days, for their References.
  present(days[3]).rows.push(`an open row\n${drawer('dd000000-0000-4000-a000-0000000000b1')}******* under it\n******* and again`)
  present(days[6]).rows.push(`a task  :task:\n:PROPERTIES:\n:ID: dd000000-0000-4000-a000-0000000000b2\n:CREATED: ${STAMP}\n:status: [[id:${VALUE}][doing]]\n:END:`)
  const ws = await launch(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** see [[id:${dayId(12)}][that day]]
*** and [[id:${dayId(25)}][another]]
** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** doing
${drawer(VALUE)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${datetree(days)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** task
**** Fields
:PROPERTIES:
:ID: dd000000-0000-4000-a000-0000000000c1
:CREATED: ${STAMP}
:KIND: fields
:END:
***** [[ref:${STATUS}][status]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** status
:PROPERTIES:
:ID: ${STATUS}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: false
:END:
`)
  const { page } = ws
  try {
    await continuous(page)
    // Both rows opened: a row's fields show under it, as its rows do.
    const row = (text: string) => page.locator('.outline-item', { has: page.locator(':scope > .outline-item-row .block-editor-input', { hasText: new RegExp(`^${text}$`) }) }).first()
    await row('an open row').locator('.outline-item-bullet').first().click()
    await expect(page.locator('.block-editor-input', { hasText: /^under it$/ })).toBeVisible()
    await row('a task').locator('.outline-item-bullet').first().click()
    await expect(row('a task').locator('.property-table')).toBeVisible()
    // Each day as it mounts: its height in its first frame, and 400 ms on.
    await page.evaluate(() => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const w = window as unknown as { __mounts: Array<Record<string, unknown>> }
      w.__mounts = []
      new MutationObserver((changes) => {
        for (const change of changes) for (const n of change.addedNodes) {
          if (!(n instanceof HTMLElement) || !n.classList.contains('outline-window-item')) continue
          const has = (sel: string) => n.querySelector(sel) !== null
          const at = {
            name: n.querySelector('.day-heading-label')?.textContent ?? '',
            first: Math.round(n.getBoundingClientRect().height),
            references: has('.references-section'),
            field: has('.block-properties-item'),
            open: [...n.querySelectorAll('.block-editor-input')].some((e) => e.textContent === 'under it'),
          } as Record<string, unknown>
          setTimeout(() => { at.later = n.isConnected ? Math.round(n.getBoundingClientRect().height) : null }, 400)
          w.__mounts.push(at)
        }
      }).observe(inPage(document.querySelector('.day-stream .outline-window')), { childList: true })
    })
    const step = async (by: number) => {
      for (let k = 0; k < 30; k++) {
        await page.evaluate((d) => {
                                     const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop += d }, by)
        await page.waitForTimeout(100)
      }
    }
    await step(400)
    await page.waitForTimeout(500)
    await step(-400)
    await page.waitForTimeout(600)
    interface Mount { name: string; first: number; later: number | null; references: boolean; field: boolean; open: boolean }
    const mounts = await page.evaluate(() => (window as unknown as { __mounts: Mount[] }).__mounts)
    expect(mounts.length).toBeGreaterThan(40)
    expect(mounts.filter((m) => m.later !== null && m.later !== m.first)).toEqual([])
    // Once drawn, a day off screen skips its layout and paint, at its height.
    const skips = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.day-stream .outline-window-item')]
      .map((el) => ({ drawn: el.dataset.drawn !== undefined, visibility: getComputedStyle(el).contentVisibility })))
    expect(skips.length).toBeGreaterThan(0)
    expect(skips.every((d) => d.drawn && d.visibility === 'auto')).toBe(true)
    // The cases came by, each whole in its first frame.
    expect(mounts.some((m) => m.references)).toBe(true)
    expect(mounts.some((m) => m.field)).toBe(true)
    expect(mounts.some((m) => m.open)).toBe(true)
  } finally {
    await ws.close()
  }
})

// Select All on the continuous calendar (TASKS.md, Outliner, the answer of
// 2026-10-18; docs/plans/select-all-windowed.md): it covers the day the
// caret is in, every row of it, and no other day; with no caret, nothing.
test('Select All covers the caret’s day and no other; with no caret it selects nothing', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  const selectAll = () =>
    ws.app.evaluate(({ Menu }) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
        for (const item of items) {
          if (item.label === 'Select All') return item
          const inner = item.submenu ? find(item.submenu.items) : undefined
          if (inner) return inner
        }
        return undefined
      }
      const item = inPage(find(Menu.getApplicationMenu()?.items ?? []))
      item.click.call(item)
    })
  const selected = () => page.locator('.day-stream .outline-item-row.is-selected .block-editor-input').allTextContents()
  try {
    await continuous(page)
    const one = page.locator('.block-editor-input', { hasText: /^today one$/ })
    const box = present(await one.boundingBox())
    await one.click({ position: { x: box.width - 2, y: box.height / 2 } })
    await selectAll()
    await selectAll()
    await expect.poll(selected).toEqual(['today one', 'today two'])
    await selectAll()
    await page.waitForTimeout(200)
    expect(await selected()).toEqual(['today one', 'today two'])

    await page.keyboard.press('Escape')
    await expect.poll(selected).toEqual([])
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await selectAll()
    await page.waitForTimeout(200)
    expect(await page.locator('.outline-item-row.is-selected').count()).toBe(0)
  } finally {
    await ws.close()
  }
})
