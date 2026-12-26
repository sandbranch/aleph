// The weekly review (docs/plans/weekly-review.md): a week's tasks finished and
// nodes made, each name the node's own row, found in the palette and from the
// Calendar, a week back and Back again, kept through a relaunch.

import { expect, test, type Page } from '@playwright/test'
import { centreBelow, elementInk, textInk } from './ink.js'
import { gotoSection, launchOn } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

// A Wednesday: the week is 14 to 20 September.
const launch = launchOn('2026-09-16T12:00:00')

const { drawer: before } = madeAt('[2026-08-20 Thu 09:00]')
const { drawer } = madeAt('[2026-09-15 Tue 09:00]')
const id = (n: number) => `bf000000-0000-4000-a000-${String(n).padStart(12, '0')}`

const WEEK = `* Root
${before('00000000-0000-0000-0000-000000000001')}** Home
${before('00000000-0000-0000-0000-000000000008')}*** TODO Book the van :task:
${drawer(id(1))}*** DONE Renew the card
CLOSED: [2026-09-15 Tue 10:00]
${before(id(2))}*** DONE Pay the rent
CLOSED: [2026-09-09 Wed 10:00]
${before(id(3))}*** Moving house
${drawer(id(4))}**** Call the movers
${drawer(id(5))}*** A loose line
${drawer(id(6))}** Calendar
${before('00000000-0000-0000-0000-000000000003')}** Tags
${before('00000000-0000-0000-0000-000000000004')}*** task
${before(id(9))}`

const title = (page: Page) => page.locator('.app-main .week-review .section-title')
const list = (page: Page, name: string) => page.locator(`.app-main .week-review-list[aria-label="${name}"]`)
const row = (page: Page, name: string, text: string) => list(page, name).locator('.outline-item-row', { hasText: text })

async function openReview(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('weekly review')
  await page.keyboard.press('Enter')
  await expect(title(page)).toHaveText('This week')
}

test('the palette opens the week, its arrows go a week back, and Back returns from a node to it', async () => {
  const ws = await launch(WEEK)
  const { page } = ws
  try {
    await openReview(page)
    await expect(row(page, 'Finished', 'Renew the card')).toHaveCount(1)
    await expect(row(page, 'Finished', 'Pay the rent')).toHaveCount(0)
    await expect(list(page, 'Made').locator('.week-review-count')).toHaveText('2 nodes, and 2 rows')
    await expect(row(page, 'Made', 'Book the van')).toHaveCount(1)
    await expect(row(page, 'Made', 'Moving house')).toHaveCount(1)
    await expect(list(page, 'Made').locator('.view-group-label')).toHaveText(['#task', 'No tag'])
    await expect(list(page, 'Made').locator('.week-review-day')).toHaveText(['Tue 2'])
    await expect(list(page, 'Went back to')).toContainText('No page was opened on two different days on this computer.')
    await expect(page.getByRole('button', { name: 'Week after' })).toBeDisabled()

    await page.getByRole('button', { name: 'Week before' }).click()
    await expect(title(page)).toHaveText('Week of 7 September')
    await expect(row(page, 'Finished', 'Pay the rent')).toHaveCount(1)
    await expect(row(page, 'Finished', 'Renew the card')).toHaveCount(0)

    // A row opens its node's page, and Back comes to the week left.
    await row(page, 'Finished', 'Pay the rent').locator('.outline-item-bullet').dblclick()
    await expect(page.locator('.app-main .hoist-title')).toContainText('Pay the rent')
    await page.keyboard.press('ControlOrMeta+[')
    await expect(title(page)).toHaveText('Week of 7 September')

    await page.getByRole('button', { name: 'Week after' }).click()
    await expect(title(page)).toHaveText('This week')
  } finally {
    await ws.close()
  }
})

test('a task ticked here is finished once writing pauses, and a relaunch opens on the week left', async () => {
  const ws = await launch(WEEK)
  const { page } = ws
  try {
    await openReview(page)
    const box = row(page, 'Made', 'Book the van').locator(':scope > .task-checkbox')
    await box.click()
    await expect(box).toHaveAttribute('aria-checked', 'true')
    await expect(row(page, 'Finished', 'Book the van')).toHaveCount(1)
    await expect(list(page, 'Finished').locator('.week-review-count')).toHaveText('2')

    await page.getByRole('button', { name: 'Week before' }).click()
    await expect(title(page)).toHaveText('Week of 7 September')
    const again = await ws.relaunch()
    await expect(title(again)).toHaveText('Week of 7 September')
  } finally {
    await ws.close()
  }
})

test('the Calendar’s button opens the week of the day shown', async () => {
  const ws = await launch(WEEK)
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    await page.locator('.app-main .calendar-nav-btn', { hasText: 'Previous day' }).click()
    await expect(page.locator('.app-main .section-title')).toHaveText('Tuesday, 15 September')
    await page.locator('.app-main').getByRole('button', { name: 'Weekly review' }).click()
    await expect(title(page)).toHaveText('This week')
  } finally {
    await ws.close()
  }
})

test('the date picker’s weeks start on Monday, as the review’s do', async () => {
  const ws = await launch(WEEK)
  const { page } = ws
  try {
    await gotoSection(page, 'Calendar')
    await page.locator('.app-main').getByRole('button', { name: 'Pick a date' }).click()
    const picker = page.locator('.calendar-date-picker')
    await expect(picker.locator('.calendar-date-picker-weekday')).toHaveText(['M', 'T', 'W', 'T', 'F', 'S', 'S'])
    // 1 September 2026 is a Tuesday: one blank before it, and Monday the 7th starts the next line.
    const cells = picker.locator('.calendar-date-picker-grid > .calendar-date-picker-cell')
    await expect(cells.nth(1)).toHaveText('1')
    await expect(cells.nth(7)).toHaveText('7')
  } finally {
    await ws.close()
  }
})

test('the arrows stand on the title’s line, the one that is off draws no box, and an empty list’s line is indented as the rows’ labels are', async () => {
  const ws = await launch(WEEK)
  const { page } = ws
  try {
    await openReview(page)
    const root = page.locator('.app-main .week-review')
    const after = page.getByRole('button', { name: 'Week after' })
    await expect(after).toBeDisabled()
    await expect(after).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
    await expect(after).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

    const onTheLine = async (capital: string) => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => {
          document.documentElement.setAttribute('data-theme', t)
        }, theme)
        const cap = await textInk(page, title(page), capital)
        for (const name of ['Week before', 'Week after']) {
          const arrow = await elementInk(page, root.getByRole('button', { name }).locator('svg'), 0)
          expect(Math.abs(centreBelow(arrow, cap)), `${theme}: ${name}`).toBeLessThanOrEqual(0.75)
        }
      }
    }
    await onTheLine('T')
    for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Week before' }).click()
    await expect(title(page)).toHaveText('Week of 31 August')
    await onTheLine('W')

    // The line's first letter starts where a group's label does, 24px in.
    const left = async (selector: string) =>
      root
        .locator(selector)
        .first()
        .evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return range.getBoundingClientRect().x
        })
    const heading = await left('.week-review-heading')
    expect((await left('.week-review-none')) - heading).toBeCloseTo(24, 0)
  } finally {
    await ws.close()
  }
})
