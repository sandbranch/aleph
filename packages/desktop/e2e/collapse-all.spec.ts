// Collapse All (TASKS.md, Outliner, the answers of 2026-10-18): the
// palette's command, no keys of its own, folds every row of the view in
// front, mounted or not; a row opened after shows its own rows closed. Rows
// on another page of the section keep their state, and the continuous
// calendar's days stay open.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchOn } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'
import { editorWithText, rowWithText } from './rows.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const STAMP = '[2026-10-18 Sun 09:00]'
const { drawer } = madeAt(STAMP)
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')

const bullet = (page: Page, text: string) => rowWithText(page, text).locator('.outline-item-bullet').first()

async function runCollapseAll(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Actions' })
  await expect(palette).toBeVisible()
  await page.keyboard.type('Collapse all')
  await expect(palette.locator('.palette-item', { hasText: 'Collapse all' }).first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(palette).toHaveCount(0)
}

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
${drawer('ca000000-0000-4000-a000-000000000001')}**** Alpha one
${drawer('ca000000-0000-4000-a000-000000000002')}***** Alpha one deep
${drawer('ca000000-0000-4000-a000-000000000003')}*** Bravo
${drawer('ca000000-0000-4000-a000-000000000004')}**** Bravo one
${drawer('ca000000-0000-4000-a000-000000000005')}***** Bravo one deep
${drawer('ca000000-0000-4000-a000-000000000006')}*** Charlie
${drawer('ca000000-0000-4000-a000-000000000007')}`

test('Collapse all folds every row of the page, the deeper ones too, and leaves another page alone', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await bullet(page, 'Alpha').click()
    await bullet(page, 'Alpha one').click()
    await expect(editorWithText(page, 'Alpha one deep')).toBeVisible()
    await bullet(page, 'Bravo').click()
    await expect(editorWithText(page, 'Bravo one')).toBeVisible()

    await editorWithText(page, 'Charlie').click()
    await runCollapseAll(page)
    await expect(editorWithText(page, 'Alpha one')).toHaveCount(0)
    await expect(editorWithText(page, 'Bravo one')).toHaveCount(0)
    // Alpha opened again: Alpha one is closed too.
    await bullet(page, 'Alpha').click()
    await expect(editorWithText(page, 'Alpha one')).toBeVisible()
    await expect(editorWithText(page, 'Alpha one deep')).toHaveCount(0)

    // On Bravo's own page, Collapse all folds Bravo's rows alone: Alpha,
    // open on Home's page, stays open.
    await bullet(page, 'Bravo').dblclick()
    await expect(page.locator('.hoist-title')).toHaveText('Bravo')
    await bullet(page, 'Bravo one').click()
    await expect(editorWithText(page, 'Bravo one deep')).toBeVisible()
    await editorWithText(page, 'Bravo one').click()
    await runCollapseAll(page)
    await expect(editorWithText(page, 'Bravo one deep')).toHaveCount(0)
    await expect(editorWithText(page, 'Bravo one')).toBeFocused()
    await page.keyboard.press('ControlOrMeta+Shift+.')
    await expect(editorWithText(page, 'Alpha one')).toBeVisible()
  } finally {
    await ws.close()
  }
})

const MANY = Array.from({ length: 260 }, (_, i) =>
  `*** r${i}\n${drawer(`cb000000-0000-4000-a000-${String(i).padStart(12, '0')}`)}${i === 250 ? `**** r${i} child\n${drawer('cc000000-0000-4000-a000-000000000001')}` : ''}`,
).join('')

test('on a windowed page, a row the window has left unmounted folds too', async () => {
  const ws = await launch(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}${MANY}`)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const toBottom = () => page.evaluate(() => {
                                                 const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop = 1e9 })
    const toTop = () => page.evaluate(() => {
                                              const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; inPage(document.querySelector<HTMLElement>('.app-main')).scrollTop = 0 })
    await toBottom()
    await expect(editorWithText(page, 'r250')).toBeVisible()
    await bullet(page, 'r250').click()
    await expect(editorWithText(page, 'r250 child')).toBeVisible()
    await toTop()
    await expect(editorWithText(page, 'r250')).toHaveCount(0)
    await editorWithText(page, 'r0').click()
    await runCollapseAll(page)
    // One jump can stop short of the end: in 2 runs of 6 the view stood
    // near r215, the window mounting r193 to r237, so it jumps until r250 is in.
    await expect.poll(async () => { await toBottom(); return editorWithText(page, 'r250').isVisible() }).toBe(true)
    await expect(editorWithText(page, 'r250 child')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('in the continuous calendar, the days stay open and the rows in them fold', async () => {
  const d = new Date(NOW)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  const ws = await launch(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${y}
**** ${y}-${pad(m)} ${String(MONTHS[m - 1])}
***** ${y}-${pad(m)}-${pad(d.getDate())} ${String(DAYS[d.getDay()])}
****** today one
${drawer('cd000000-0000-4000-a000-000000000001')}******* under today one
${drawer('cd000000-0000-4000-a000-000000000002')}****** today two
${drawer('cd000000-0000-4000-a000-000000000003')}`)
  const { page } = ws
  try {
    await page.evaluate(() => window.aleph.setWorkspaceSettings({ calendar: { continuous: true } }))
    await page.reload()
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    await expect(page.locator('.day-stream')).toBeVisible()
    await bullet(page, 'today one').click()
    await expect(editorWithText(page, 'under today one')).toBeVisible()
    await editorWithText(page, 'today two').click()
    await runCollapseAll(page)
    await expect(editorWithText(page, 'under today one')).toHaveCount(0)
    await expect(editorWithText(page, 'today one')).toBeVisible()
    await expect(editorWithText(page, 'today two')).toBeVisible()
  } finally {
    await ws.close()
  }
})
