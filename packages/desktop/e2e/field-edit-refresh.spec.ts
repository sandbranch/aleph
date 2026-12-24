// A keystroke in a property's value refreshes only what reads it (backlog #1910,
// docs/plans/field-edit-refresh.md). The keystroke writes the holder's Date
// edited (#1664). Before the fix the write named the holder as a changed block,
// so every reader of that block read again: the page under it rendered again,
// Recent and Unlinked mentions read again, every kept search holding it ran
// again. Now the change set names the time apart (`edited`, `editedLists`),
// and a list whose view reads the time still moves its row.
//
// Test A: a list sorted by Date edited moves the row of a node whose Pages
// value is typed in the side pane, and the bullet's title says the new edited
// date. Test B: the same keystroke on the node's own page renders fewer rows
// than the page has children, and makes no `get_block` call for the node and no
// `list_recent_nodes` call.
// Test C: a search pinned in the sidebar, which the keystroke reorders, lets
// only the sidebar's rows travel. The travel moved every pane's rows before
// (`contexts/RowTravel.tsx`), which drew the whole page again on the budget
// gesture "type a digit in a value a property's formula reads".
//
// Test B at HEAD before the fix (2026-12-24, a scratch build of 15e828521, the
// harness's check of what the window shows on): OutlineItemRow rendered 7
// times, `get_block` was called 13 to 25 times with the node's id across four
// runs, and `list_recent_nodes` twice. After the fix it renders 5 times (the
// five rows, once each), reads Recent once and never reads the node. Test B
// turns that check off (`ALEPH_VERIFY_CHANGES=0`): it reads every block on
// screen again after a landing, 12 `get_block` calls for the node here, which
// are no part of what the window asks for. Test A keeps it on, and holds the
// fix from losing the list's reorder, which the regression happened to cause.
// A keystroke saved by the editor moves no row on its way (`travel: false` in
// `useBlockEditor`), so Test A holds the order and not the travel.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, invokedCalls, launchOn, tapInvokes, type Workspace } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { madeAt } from '../test-support/org-headings.js'
import type { AuditRenderer } from '@aleph/shared'

// The app's clock starts on a day of this spec's own (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const MADE = '[2026-03-01 Sun 09:00]'
const id = (n: number) => `fe000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const LIST = id(1)
const ALPHA = id(2)
const BETA = id(3)
const GAMMA = id(4)
const PAGES = id(10)
const BOOK = id(11)

/** A block whose drawer says it was last edited at `edited`. */
const at = (edited: string) => madeAt(MADE, edited)
const plain = madeAt(MADE)
const CHILDREN = 5

const SOURCE =
  plain.heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  plain.heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  plain.heading(3, 'Reading list', LIST, ':SORT: edited desc\n') +
  at('[2026-03-17 Tue 09:00]').heading(4, 'Alpha', ALPHA) +
  at('[2026-03-16 Mon 09:00]').heading(4, 'Beta', BETA) +
  at('[2026-03-10 Tue 09:00]').heading(4, 'Gamma  :book:', GAMMA, ':pages: 12\n') +
  Array.from({ length: CHILDREN }, (_, i) => at('[2026-03-10 Tue 09:00]').heading(5, `Gamma note ${i + 1}`, id(20 + i))).join('') +
  plain.heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  plain.heading(3, 'book', BOOK) +
  plain.heading(4, 'Fields', id(12), ':KIND: fields\n') +
  `***** [[ref:${PAGES}][Pages]]\n` +
  plain.heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  plain.heading(3, 'Pages', PAGES, ':TYPE: number\n:MULTI: false\n')

// Test C's workspace: a search for #book pinned in the sidebar, which lists
// the newest edit first: Delta, then Gamma, until Gamma's value is typed.
const SHELF = id(5)
const DELTA = id(6)
const ROOT = plain.heading(1, 'Root', '00000000-0000-0000-0000-000000000001')
const HOME = plain.heading(2, 'Home', '00000000-0000-0000-0000-000000000008')
const PINNED_SOURCE = SOURCE.replace(
  ROOT + HOME,
  ROOT +
    plain.heading(2, 'Favorites', '00000000-0000-0000-0000-000000000006') +
    `*** [[id:${SHELF}][Books lately]]\n` +
    HOME +
    plain.heading(3, 'Books lately', SHELF, ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["book"]}}\n') +
    at('[2026-03-15 Sun 09:00]').heading(3, 'Delta  :book:', DELTA),
)

declare global {
  interface Window {
    /** The window's counters (`ALEPH_AUDIT=1`, src/lib/audit.ts). */
    __alephAudit?: { quietFor: () => number; reset: () => void; take: () => AuditRenderer }
  }
}

const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const side = (page: Page) => page.locator('.side-pane')
const bulletOf = (page: Page, block: string) => main(page).locator(`.outline-item-row[data-row-block-id="${block}"] .outline-item-toggle`).first()

/** The list's rows shown: a node with rows under it starts folded, and a press on its bullet unfolds it. */
async function unfoldList(page: Page): Promise<void> {
  await main(page).locator(`.outline-item-row[data-row-block-id="${LIST}"] .outline-item-bullet[data-collapsed]`).first().click()
}

/** The three list rows' blocks in the order the main pane shows them. */
const listOrder = (page: Page): Promise<string[]> =>
  main(page).evaluate(
    (root, ids) => {
      const seen = [...root.querySelectorAll('.outline-item-row[data-row-block-id]')].map((el) => el.getAttribute('data-row-block-id') ?? '')
      return seen.filter((block) => ids.includes(block))
    },
    [ALPHA, BETA, GAMMA],
  )

/** The caret at the end of Pages's value in `scope`, then one digit typed. */
async function typeDigitInPages(page: Page, scope: ReturnType<typeof main>): Promise<void> {
  const value = scope.locator(`.property-field-values[data-field-property-id="${PAGES}"] .block-editor-input`).first()
  await expect(value).toHaveText('12')
  await value.click()
  await page.keyboard.press(lineEndKey)
  await page.keyboard.type('4')
}

test('a list sorted by Date edited moves the row of a node whose value is typed, and its bullet says the new date', async () => {
  const ws = await launch(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await unfoldList(page)
    await expect.poll(() => listOrder(page)).toEqual([ALPHA, BETA, GAMMA])
    await expect(bulletOf(page, GAMMA)).toHaveAttribute('title', /Edited 10 Mar, 09:00/u)

    await main(page).locator(`.outline-item-row[data-row-block-id="${GAMMA}"]`).first().click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await side(page).waitFor()
    await typeDigitInPages(page, side(page))
    await expect(side(page).locator(`.property-field-values[data-field-property-id="${PAGES}"] .block-editor-input`).first()).toHaveText('124')

    // Gamma is the newest edit now, so the list shows it first.
    await expect.poll(() => listOrder(page)).toEqual([GAMMA, ALPHA, BETA])
    await expect(bulletOf(page, GAMMA)).toHaveAttribute('title', /Edited 18 Mar, \d\d:\d\d/u)
    // The rows it did not touch keep their times.
    await expect(bulletOf(page, ALPHA)).toHaveAttribute('title', /Edited 17 Mar, 09:00/u)
  } finally {
    await ws.close()
  }
})

/** What a keystroke in Gamma's own page drew and asked for, as the window and the main process counted it; `ready` runs once the page shows. */
async function typedOnGammasPage(
  ws: Workspace,
  ready: () => Promise<void> = async () => {},
): Promise<{ renders: AuditRenderer; calls: Array<{ channel: string; args: unknown }> }> {
  const { app, page } = ws
  await gotoSection(page, 'Notebook')
  // The node opens as a page from Cmd+F: its fields, then its rows.
  await page.keyboard.press('ControlOrMeta+f')
  await page.locator('.global-search-input').fill('Gamma')
  await page.locator('.global-search-item', { hasText: 'Gamma' }).filter({ hasNotText: 'Gamma note' }).first().click()
  await expect(page.locator('.hoist-title')).toHaveText(['Gamma'])
  const value = main(page).locator(`.property-field-values[data-field-property-id="${PAGES}"] .block-editor-input`).first()
  await expect(value).toHaveText('12')
  await expect(main(page).locator('.outline-item-row[data-row-block-id^="fe000000-0000-4000-a000-00000000002"]')).toHaveCount(CHILDREN)
  await ready()
  await tapInvokes(app, 'fieldEditCalls', { record: ['get_block', 'list_recent_nodes', 'execute_search_query'] })
  await value.click()
  await page.keyboard.press(lineEndKey)
  // Let the page settle before counting: the click and its focus draw too.
  await page.waitForFunction(() => (window.__alephAudit?.quietFor() ?? 0) > 500)
  await page.evaluate(() => {
    window.__alephAudit?.reset()
  })
  await page.keyboard.type('4')
  await expect(value).toHaveText('124')
  // The save lands in the file, then its change set reaches the window.
  await page.waitForFunction(() => (window.__alephAudit?.quietFor() ?? 0) > 1500)
  const renders = await page.evaluate(() => window.__alephAudit?.take() ?? null)
  if (renders === null) throw new Error('the window is not counting: ALEPH_AUDIT=1 did not reach the launch')
  const calls = await invokedCalls(app, 'fieldEditCalls')
  return { renders, calls }
}

test("a keystroke in a value doesn't render the page's other rows again or read the node again", async () => {
  // The harness's check of what the window shows reads every block on screen again after a landing: its `get_block` calls would be counted here.
  const ws = await launch(SOURCE, { env: { ALEPH_AUDIT: '1', ALEPH_VERIFY_CHANGES: '0' } })
  try {
    const { renders, calls } = await typedOnGammasPage(ws)
    const rowRenders = renders.commits.byComponent['OutlineItemRow'] ?? 0
    const reads = calls.filter((call) => call.channel === 'get_block' && JSON.stringify(call.args).includes(GAMMA))
    const recent = calls.filter((call) => call.channel === 'list_recent_nodes')
    const summary = `OutlineItemRow renders ${rowRenders}, get_block calls for the node ${reads.length}, list_recent_nodes calls ${recent.length}, all calls ${calls.map((c) => c.channel).join(',')}`
    console.log(summary)
    // The keystroke's change set names the value's block and the node's edited time, and no topic of the node: the
    // node is not read again. The five rows draw once and Recent reads once whatever the change set says (the editor's
    // own save, measured with the node's landing notifying only the value's block); before the fix the rows drew
    // 7 times and Recent read twice.
    expect(rowRenders, summary).toBeLessThanOrEqual(CHILDREN)
    expect(reads, summary).toHaveLength(0)
    expect(recent.length, summary).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

/** The pinned search's results in the order the sidebar shows them. */
const shelfOrder = (page: Page): Promise<string[]> =>
  page
    .locator('.sidebar-pin', { has: page.locator(`.outline-item-row[data-row-block-id="${SHELF}"]`) })
    .evaluate(
      (root, ids) =>
        [...root.querySelectorAll('.outline-item-row[data-row-block-id]')]
          .map((el) => el.getAttribute('data-row-block-id') ?? '')
          .filter((block) => ids.includes(block)),
      [DELTA, GAMMA],
    )

test("a pinned search the keystroke reorders lets the sidebar's rows travel, and the page's rows don't draw again", async () => {
  const ws = await launch(PINNED_SOURCE, { env: { ALEPH_AUDIT: '1', ALEPH_VERIFY_CHANGES: '0' } })
  try {
    const { page } = ws
    const { renders } = await typedOnGammasPage(ws, async () => {
      await page.locator(`.sidebar-pin .outline-item-row[data-row-block-id="${SHELF}"] .outline-item-bullet`).first().click()
      await expect.poll(() => shelfOrder(page)).toEqual([DELTA, GAMMA])
    })
    // Gamma is the newest edit now, so the search lists it first: its rows travel in the sidebar.
    await expect.poll(() => shelfOrder(page)).toEqual([GAMMA, DELTA])
    // The travel reaches the sidebar's rows alone (Recent's among them). With the travel moving every pane, as before
    // this fix, 15 rows heard it where the sidebar held 4.
    const sidebarRows = await page.locator('.sidebar .outline-item').count()
    const heard = (renders.notified['row-travel'] ?? 0) + (renders.notified['row-travel:'] ?? 0)
    const summary = `travel heard by ${heard} rows, sidebar rows ${sidebarRows}`
    console.log(summary)
    expect(heard, summary).toBeGreaterThan(0)
    expect(heard, summary).toBeLessThanOrEqual(sidebarRows)
  } finally {
    await ws.close()
  }
})
