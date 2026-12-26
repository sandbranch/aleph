// A node's history in the packaged app (H2, docs/plans/history.md): History
// on a row's menu shows its page as it was, under a bar; the version marks
// what it changed and puts back what it removed, struck through; the past
// page takes no edits; Restore brings the page back inside itself, one undo
// step.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'
import { rowWithText } from './rows.js'
import { textInk } from './ink.js'
import { present } from '@aleph/shared'

const STAMP = '[2026-10-08 Thu 09:00]'
const { drawer } = madeAt(STAMP, STAMP)
const PROJECT = 'h2000000-0000-4000-a000-000000000001'
const KICKOFF = 'h2000000-0000-4000-a000-000000000002'
const BUDGET = 'h2000000-0000-4000-a000-000000000003'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer(PROJECT)}**** Kickoff
${drawer(KICKOFF)}**** Budget
${drawer(BUDGET)}`

const org = (ws: Workspace) => workspaceText(ws.dir)

/**
 * The bar's date and the line under it, from their ink, against Older beside
 * them (the user's ask, 2026-12-22): the pair's middle within 0.75px of the
 * button's, the pair no taller than the button. The time is digits and the
 * line has no descender, so each run's ink is its capitals' and baseline's.
 */
async function pairOnButtons(page: Page): Promise<{ off: number; pair: number; button: number }> {
  const when = page.locator('.history-bar-when')
  const time = present(/\d\d:\d\d/.exec(await page.locator('.history-bar-date').innerText()))[0]
  const date = await textInk(page, when, time)
  const detail = await textInk(page, when, 'This node')
  const older = present(await page.locator('.history-bar .btn', { hasText: 'Older' }).boundingBox())
  const off = (date.top + detail.bottom) / 2 - (older.y + older.height / 2)
  return { off, pair: detail.bottom - date.top, button: older.height }
}

/**
 * One press of a button of History's bar, waited out: the bar holds its
 * buttons while the version it goes to is read, so Close back on says that
 * version is in view. Two versions can read alike in the bar. Press it only
 * once a version is in view: the first one arriving mounts a new bar, whose
 * buttons are on while the press is still waiting its turn.
 */
async function step(page: Page, name: 'Older' | 'Newer'): Promise<void> {
  await page.locator('.history-bar .btn', { hasText: name }).click()
  await expect(page.locator('.history-bar .btn', { hasText: 'Close' })).toBeEnabled()
}

/** How many versions History holds of `id`. Asking commits what the saves wrote, as opening History does. */
const versionCount = (page: Page, id: string) =>
  page.evaluate(async (blockId) => (await window.aleph.invoke<unknown[]>('history_versions', { blockId })).length, id)

async function openProject(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  await rowWithText(page, 'Project').locator('.outline-item-bullet').first().dblclick()
  await expect(page.locator('.hoist-title')).toContainText('Project')
}

test('a page as it was, read-only, and Restore inside it', async () => {
  const ws = await launchWith(SOURCE)
  try {
    let page = ws.page
    // Edit, then quit: the quit commits the version.
    await openProject(page)
    await rowWithText(page, 'Budget').locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' for Q4')
    await rowWithText(page, 'Kickoff').locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect(rowWithText(page, 'Kickoff')).toHaveCount(0)
    await page.waitForTimeout(1_500)
    page = await ws.relaunch()

    // The relaunch opens on the page left (backlog #141): History from its title's menu.
    await expect(page.locator('.hoist-title')).toContainText('Project')
    await page.locator('.hoist-title').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    await expect(page.locator('.history-bar')).toBeVisible()
    await expect(page.locator('.hoist-title')).toContainText('Project')

    // The newest version: Budget changed, Kickoff removed and put back struck through.
    await expect(rowWithText(page, 'Budget for Q4')).toHaveClass(/is-history-changed/)
    await expect(rowWithText(page, 'Kickoff')).toHaveClass(/is-history-removed/)
    // The bar says what the version changed, a whole phrase.
    await expect(page.locator('.history-bar-detail')).toHaveText('This node and 1 under it')
    // The date and its line stand as one pair on Older and Newer, in both themes.
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      const { off, pair, button } = await pairOnButtons(page)
      console.log(`${theme}: the pair ${pair.toFixed(2)}px on Older's ${button}px, its middle ${off.toFixed(2)}px off`)
      expect(Math.abs(off), `${theme}: the pair's middle is ${off.toFixed(2)}px off Older's`).toBeLessThanOrEqual(0.75)
      expect(pair, `${theme}: the pair's ink is ${pair.toFixed(1)}px, Older ${button}px`).toBeLessThanOrEqual(button)
    }

    // Older: the page before the edits.
    await page.locator('.history-bar .btn', { hasText: 'Older' }).click()
    await expect(rowWithText(page, 'Budget')).toBeVisible()
    await expect(rowWithText(page, 'Kickoff')).not.toHaveClass(/is-history-removed/)

    // Read-only: typing and Enter change nothing.
    const before = org(ws)
    await rowWithText(page, 'Budget').locator('.block-editor-input').click()
    await page.keyboard.type('zz')
    await page.keyboard.press('Enter')
    await expect(rowWithText(page, 'Budget')).toBeVisible()
    await page.waitForTimeout(1_500)
    expect(org(ws)).toBe(before)

    // The list holds every version, by day.
    await page.locator('.history-bar-when').click()
    await expect(page.locator('.history-menu .app-menu-label').first()).toHaveText('Today')
    await page.keyboard.press('Escape')

    // Restore: today's page takes the version back, and the bar goes.
    await page.locator('.history-bar .btn', { hasText: 'Restore' }).click()
    await expect(page.locator('.history-bar')).toHaveCount(0)
    await expect(rowWithText(page, 'Budget')).toBeVisible()
    await expect(rowWithText(page, 'Kickoff')).toBeVisible()
    await expect.poll(() => org(ws), { timeout: 10_000 }).toContain(`**** Budget\n:PROPERTIES:\n:ID: ${BUDGET}`)
    expect(org(ws)).toContain(`:ID: ${KICKOFF}`)

    // One undo step takes it all back.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(rowWithText(page, 'Budget for Q4')).toBeVisible()
    await expect(rowWithText(page, 'Kickoff')).toHaveCount(0)
    await expect.poll(() => org(ws), { timeout: 10_000 }).toContain('Budget for Q4')
  } finally {
    await ws.close()
  }
})

// A row left is a version (the answer, 2026-10-18): two rows edited one
// after the other are two versions, there as soon as History opens, with no
// quit and no thirty seconds of quiet.
test('Tab from a row reaches the bar, and Shift+Tab goes back to the row', async () => {
  const ws = await launchWith(SOURCE)
  try {
    let page = ws.page
    await openProject(page)
    const budget = () => page.locator(`.app-main .outline-item-row[data-row-block-id="${BUDGET}"] .block-editor-input`)
    for (const typed of [' one', ' two']) {
      await budget().click()
      await page.keyboard.press('ControlOrMeta+ArrowRight')
      await page.keyboard.type(typed)
      await page.waitForTimeout(1_500)
      page = await ws.relaunch()
      await expect(page.locator('.hoist-title')).toContainText('Project')
    }
    await page.locator('.hoist-title').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    await expect(rowWithText(page, 'Budget one two')).toHaveClass(/is-history-changed/)
    const older = page.locator('.history-bar .btn', { hasText: 'Older' })
    const newer = page.locator('.history-bar .btn', { hasText: 'Newer' })

    await budget().click()
    await expect(budget()).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(older).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(budget()).toBeFocused()

    // The bar works from the keyboard: Older shows the version before, and Tab goes on along it.
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(rowWithText(page, 'Budget one two')).toHaveCount(0)
    await expect(rowWithText(page, 'Budget one')).toBeVisible()
    await expect(newer).toBeEnabled()
    await budget().click()
    await page.keyboard.press('Tab')
    await expect(page.locator('.history-bar button:focus')).toHaveCount(1)
    // Nothing moved: Tab indented no row.
    expect(org(ws)).toMatch(/^\*{4} Budget one two$/mu)
  } finally {
    await ws.close()
  }
})

test('each row left is a version of its own, there when History opens', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await openProject(page)
    await rowWithText(page, 'Budget').locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' for Q4')
    // Leaving Budget for Kickoff cuts Budget's version at the save after it.
    await rowWithText(page, 'Kickoff').locator('.block-editor-input').click()
    await page.waitForTimeout(1_500)
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' call')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1_500)

    // History from the title's menu, on the page still open.
    await page.locator('.hoist-title').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    await expect(page.locator('.history-bar')).toBeVisible()
    // The newest version changed Kickoff alone; the one before it, Budget.
    await expect(rowWithText(page, 'Kickoff call')).toHaveClass(/is-history-changed/)
    await expect(rowWithText(page, 'Budget for Q4')).not.toHaveClass(/is-history-changed/)
    await page.locator('.history-bar .btn', { hasText: 'Older' }).click()
    await expect(rowWithText(page, 'Kickoff')).toBeVisible()
    await expect(rowWithText(page, 'Budget for Q4')).toHaveClass(/is-history-changed/)
  } finally {
    await ws.close()
  }
})

// A link in a past page opens its node at the same version, and the bar
// takes that node's versions: Older and Newer step the page in view, where
// they took you back to the node History opened on (the Inbox, 2026-10-18).
const OTHER = 'h2000000-0000-4000-a000-000000000010'
const LINKED = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer(PROJECT)}**** see [[id:${OTHER}][Other]]
${drawer('h2000000-0000-4000-a000-000000000011')}*** Other
${drawer(OTHER)}**** a note
${drawer('h2000000-0000-4000-a000-000000000012')}`

test('a link followed in a past page: Older and Newer step the page it opened', async () => {
  const ws = await launchWith(LINKED)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Other').locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toContainText('Other')
    // Two versions of Other, each its row left, and each in History before the
    // next edit begins.
    let held = await versionCount(page, OTHER)
    for (const [row, typed] of [
      ['a note', ' one'],
      ['a note one', ' two'],
    ] as const) {
      await rowWithText(page, row).locator('.block-editor-input').click()
      await page.keyboard.press('ControlOrMeta+ArrowRight')
      await page.keyboard.type(typed)
      await page.keyboard.press('Escape')
      await expect.poll(() => org(ws)).toContain(`**** ${row}${typed}\n`)
      await expect.poll(() => versionCount(page, OTHER)).toBeGreaterThan(held)
      held = await versionCount(page, OTHER)
    }

    // History on Project, then its link to Other.
    await page.locator('.breadcrumb-bar .crumb', { hasText: 'Notebook' }).first().click()
    await rowWithText(page, 'Project').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    await expect(page.locator('.history-bar')).toBeVisible()
    await expect(page.locator('.hoist-title')).toContainText('Project')
    // Other as it was at Project's version, from before its two edits.
    await page.locator('.inline-link', { hasText: 'Other' }).first().click()
    const title = page.locator('.hoist-title').last()
    await expect(title).toHaveText('Other')
    await expect(rowWithText(page, 'a note')).toBeVisible()

    // Newer and Older now walk Other's own versions (the open's rewrite of
    // the file among them), and stay on Other.
    const newer = page.locator('.history-bar .btn', { hasText: 'Newer' })
    const newest = rowWithText(page, 'a note one two')
    // Other's list comes a moment after its page: Project's had no newer.
    await expect(newer).toBeEnabled()
    while (await newer.isEnabled()) {
      await step(page, 'Newer')
      await expect(title).toHaveText('Other')
    }
    await expect(newest).toBeVisible()
    await page.locator('.history-bar .btn', { hasText: 'Older' }).click()
    await expect(rowWithText(page, 'a note one')).toBeVisible()
    await expect(title).toHaveText('Other')
  } finally {
    await ws.close()
  }
})

// A past version's days (the answers, 2026-10-18): its path names an
// ancestor it doesn't hold by its name today, faded and leading nowhere; on
// a day's page Previous day, Next day, Today and the picker reach only the
// days it holds, the rest greyed out, and none is made; Close lands on a
// live page.
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad2 = (n: number) => String(n).padStart(2, '0')
const dayAt = (now: string, offset: number) => {
  const d = new Date(now)
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + offset)
  return d
}
const dayHeading = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${String(DAY_NAMES[d.getDay()])}`
const dayLabel = (d: Date) => `${String(DAY_NAMES[d.getDay()])}, ${d.getDate()} ${String(MONTH_NAMES[d.getMonth()])}`

// The app's clock starts on the month's second day, where two days ago sits in
// the month before, and then on its 15th (docs/plans/app-clock.md).
const pastDays = (now: string) => async () => {
  const dayOf = (offset: number) => dayAt(now, offset)
  // Two days ago, and today's month: today's day is made as the Calendar
  // opens, after history starts, as yours was (two days ago may sit in the
  // month before).
  const before = dayOf(-2)
  const today = dayOf(0)
  const year = (d: Date) => `*** ${d.getFullYear()}\n${drawer(`h3000000-0000-4000-a000-00000000${d.getFullYear()}`)}`
  const month = (d: Date, id: string) => `**** ${d.getFullYear()}-${pad2(d.getMonth() + 1)} ${String(MONTH_NAMES[d.getMonth()])}\n${drawer(id)}`
  const sameMonth = before.getMonth() === today.getMonth()
  const CAL = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${year(today)}${sameMonth ? '' : month(before, 'h3000000-0000-4000-a000-000000000020')}${sameMonth ? '' : `***** ${dayHeading(before)}\n${drawer('h3000000-0000-4000-a000-000000000021')}****** two days ago\n${drawer('h3000000-0000-4000-a000-000000000022')}`}${month(today, 'h3000000-0000-4000-a000-000000000010')}${sameMonth ? `***** ${dayHeading(before)}\n${drawer('h3000000-0000-4000-a000-000000000021')}****** two days ago\n${drawer('h3000000-0000-4000-a000-000000000022')}` : ''}`
  const ws = await launchWith(CAL, { now })
  try {
    const { page } = ws
    await expect(page.locator('.section-title')).toHaveText(dayLabel(today))
    // A row made now: no version before this one holds it.
    await page.locator('.outline-item-add-row').last().click()
    await page.keyboard.type('made now')
    // The keys wait for the new row; leaving it saves its version.
    await expect(page.locator('.block-editor-input:focus')).toHaveText('made now')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1_500)
    await rowWithText(page, 'made now').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    // The first version is in view: Restore waits for it.
    await expect(page.locator('.history-bar .btn', { hasText: 'Restore' })).toBeEnabled()
    const older = page.locator('.history-bar .btn', { hasText: 'Older' })
    while (await older.isEnabled()) await step(page, 'Older')
    await expect(page.locator('.history-bar-note')).toHaveText('Not in this version')

    // History starts: today's day isn't in it yet. Its crumb keeps its name.
    const absent = page.locator('.breadcrumb-bar .crumb--absent')
    await expect(absent).toHaveText(dayLabel(today))
    await expect(page.locator('.breadcrumb-bar button.crumb', { hasText: dayLabel(today) })).toHaveCount(0)

    // A version that holds today's day: its page, its days.
    while (await page.locator('.history-bar-note').count()) await step(page, 'Newer')
    await page.locator('.breadcrumb-bar button.crumb').last().click()
    await expect(page.locator('.section-title')).toHaveText(dayLabel(today))
    const nav = (label: string) => page.locator('.calendar-nav .calendar-nav-btn', { hasText: label })
    await expect(nav('Next day')).toBeDisabled()
    await expect(nav('Today')).toBeDisabled()
    // Previous day passes over yesterday, which the version doesn't hold.
    await nav('Previous day').click()
    await expect(page.locator('.section-title')).toHaveText(dayLabel(before))
    await expect(nav('Previous day')).toBeDisabled()
    await page.locator('.calendar-nav-pick').click()
    // Yesterday's cell is greyed out whichever month it sits in: the picker opens
    // on the month of the page it is on, so when yesterday is in the month after
    // (today is a month's second day) it pages forward first.
    const yesterday = dayOf(-1)
    if (yesterday.getMonth() !== before.getMonth()) await page.locator('.calendar-date-picker').getByRole('button', { name: 'Next month' }).click()
    await expect(page.locator('.calendar-date-picker-cell:not(.is-empty)', { hasText: new RegExp(`^${yesterday.getDate()}$`) })).toHaveClass(/is-absent/)
    await page.keyboard.press('Escape')

    // Close: a live page, its title there.
    await page.locator('.history-bar .btn', { hasText: 'Close' }).click()
    await expect(page.locator('.history-bar')).toHaveCount(0)
    await expect(page.locator('.section-title')).toHaveText(dayLabel(before))
    await expect(page.locator('.outliner .block-editor-input', { hasText: 'two days ago' })).toBeVisible()
  } finally {
    await ws.close()
  }
}

test(
  'a past version reaches only its own days, names what it lacks by today’s name, and Close lands on a live page, on the 2nd',
  pastDays('2026-03-02T10:00:00'),
)
test(
  'a past version reaches only its own days, names what it lacks by today’s name, and Close lands on a live page, on the 15th',
  pastDays('2026-03-15T10:00:00'),
)
