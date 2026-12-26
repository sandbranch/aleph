// Enter on a page of 100,000 rows (backlog #1955). Fifty times, Enter at the
// end of a row near the page's top, then a letter: the 1st and the 50th Enter
// are held to how long the app takes the next key, and to the main process's
// longest hold from the Enter until a second and a half after it, where the
// devices document's translation of the write lands. Measured once the
// document's seed has ended: before it, no write is translated, which is why
// the stalls grew with the session's age. The translator once searched the
// page's list from its start for every row (37 s and more a write).
//
// The checks the harness turns on (`ALEPH_VERIFY_*`) read every table whole
// at each write: they stay off here, so the spec measures the app's own work.

import { expect, test } from '@playwright/test'
import { launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const ROWS = 100_000
const ENTERS = 50
const rowId = (i: number) => `a1955000-0000-4000-a000-${String(i).padStart(12, '0')}`
const LONG = 'a1955000-0000-4000-b000-000000000001'

/**
 * The page's budget (docs/efficiency-audit.md, EA15: every gesture a quarter of a second or less): 250 ms from
 * Enter to the next key taken, 250 ms for the main process's longest hold, and 250 ms of each save on the main
 * process. #1955, #1978 and #1976 took the translator's and Related's whole-list reads away, and #1977 the save's:
 * a save copies the rows a write didn't name from the text it last wrote (`docs/plans/save-long-lists.md`).
 */
const ANSWER_MS = 250
const HOLD_MS = 250
/**
 * The 1st Enter after an open does once what the 50th doesn't: the first save into a file reads its last text
 * (`HeadingCut` scans it, about 0.8 microseconds a heading). Three runs on a build (2026-12-25) answered in 281, 242
 * and 277 ms with holds of 229, 207 and 223 ms; these are the largest of them times 1.3, rounded up to the next 50.
 * The 50th Enter holds the page's budget.
 */
const FIRST_ANSWER_MS = 400
const FIRST_HOLD_MS = 300
const SAVE_MS = 250
/** A save's line in the app's log, with its time on the main process. */
const SAVED = /\[org\] saved \d+ files? in \d+ ms, (\d+) ms of it on the main process/u

function source(n: number): string {
  const parts = [`* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`]
  parts.push(`*** See [[id:${LONG}][The long page]]\n${drawer(rowId(0))}*** The long page\n${drawer(LONG)}`)
  for (let i = 1; i <= n; i++) parts.push(`**** Row ${i}\n${drawer(rowId(i))}`)
  return parts.join('')
}

const OFF = { ALEPH_VERIFY_ORG_WRITES: '0', ALEPH_VERIFY_CHANGES: '0', ALEPH_VERIFY_RELOAD: '0' }
const main = '.app-main:not(.app-main--side)'

test('Enter on a page of 100,000 rows takes the next key and lets the main process go within its bounds, at the 1st and the 50th Enter', async () => {
  test.setTimeout(15 * 60_000)
  const ws = await launchWith(source(ROWS), { env: OFF })
  const { app, page } = ws
  try {
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
    await page.locator('.inline-link', { hasText: 'The long page' }).click()
    const row = page.locator(`${main} .block-editor-input`, { hasText: /^Row 3$/ }).first()
    await expect(row).toBeVisible({ timeout: 120_000 })
    const box = await row.boundingBox()
    await row.click({ position: { x: (box?.width ?? 10) - 2, y: (box?.height ?? 10) / 2 } })
    await expect(row).toBeFocused()
    await expect.poll(() => ws.lines.some((line) => line.includes('seeded its document')), { timeout: 10 * 60_000, intervals: [1000] }).toBe(true)
    await page.waitForTimeout(3000)
    // The main process's holds: the gaps in a timer of 5 ms.
    await app.evaluate(() => {
      const g = globalThis as typeof globalThis & { __holds1955: number[] }
      g.__holds1955 = []
      let last = performance.now()
      setInterval(() => {
        const now = performance.now()
        g.__holds1955.push(Math.round(now - last - 5))
        last = now
      }, 5)
    })
    const longestHold = () =>
      app.evaluate(() => {
        const g = globalThis as typeof globalThis & { __holds1955: number[] }
        const longest = Math.max(0, ...g.__holds1955)
        g.__holds1955 = []
        return longest
      })
    // The saves the Enters make: the log's lines from here on.
    const before = ws.lines.length
    const measured: Array<{ enter: number; answered: number; held: number }> = []
    for (let i = 1; i <= ENTERS; i++) {
      await longestHold()
      const start = Date.now()
      await page.keyboard.press('Enter')
      await page.keyboard.press('x')
      const answered = Date.now() - start
      await page.keyboard.type('yz')
      await page.waitForTimeout(1500)
      const held = await longestHold()
      if (i === 1 || i === ENTERS) measured.push({ enter: i, answered, held })
    }
    console.log(`[#1955] ${JSON.stringify(measured)}`)
    for (const m of measured) {
      const first = m.enter === 1
      expect(m.answered, `Enter ${String(m.enter)}: from Enter to the next key taken`).toBeLessThan(first ? FIRST_ANSWER_MS : ANSWER_MS)
      expect(m.held, `Enter ${String(m.enter)}: the main process's longest hold`).toBeLessThan(first ? FIRST_HOLD_MS : HOLD_MS)
    }
    const saves = ws.lines.slice(before).flatMap((line) => {
      const m = SAVED.exec(line)
      return m === null ? [] : [Number(m[1])]
    })
    console.log(`[#1977] saves on the main process (ms): ${JSON.stringify(saves)}`)
    expect(saves.length, 'the saves the Enters made').toBeGreaterThan(0)
    expect(Math.max(...saves), "a save's time on the main process").toBeLessThan(SAVE_MS)
  } finally {
    await ws.close()
  }
})
