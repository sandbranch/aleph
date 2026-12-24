// A filter puts the rows in place without travel (design-system motion rule
// 2, D125): a criterion typed or cleared in View…'s Filter row, Completed
// set to Hide, and the undo of a filter move no row on the spring, and show
// no frame between the list as it was and the list as it is. The rows that
// stay, and the rows below the list, are painted at their old place or at
// their new one. Until 2026-12-23 the filter's landing let rows travel, and
// a list given its first filter showed no rows for one commit while it read
// them again, so the rows below sprang from that empty list's place (U4,
// drift 5). A sort, which orders the rows the list keeps, still travels.
// Each frame is read after layout, just before paint.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith } from './workspace.js'
import { editorWithText, rowOf } from './rows.js'
import { madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-11-01 Sun 09:00]')
const WEEK = 'vm000000-0000-4000-a000-000000000001'
const TALK = 'vm000000-0000-4000-a000-000000000002'
const BOOK = 'vm000000-0000-4000-a000-000000000003'
const MILK = 'vm000000-0000-4000-a000-000000000004'
const DETAIL = 'vm000000-0000-4000-a000-000000000005'
const STRIPES = 'vm000000-0000-4000-a000-000000000006'
const ZEBRA = 'vm000000-0000-4000-a000-000000000007'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting
${drawer('vm000000-0000-4000-a000-000000000010')}*** Week
${drawer(WEEK)}**** Talk about the budget
${drawer(TALK)}**** Book the room
${drawer(BOOK)}**** DONE Buy milk
${drawer(MILK)}**** The budget's detail
${drawer(DETAIL)}*** Stripes
${drawer(STRIPES)}*** zebra one
${drawer(ZEBRA)}`

const MAIN = '.app-main:not(.app-main--side)'

/** One painted frame: each row's top and the y of its item's transform, by block id. */
interface Frame {
  t: number
  rows: Record<string, { top: number; shift: number; opacity: number }>
}

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    rowFrames: Promise<Frame[]>
  }
}

/**
 * Starts reading every painted frame for `ms`: each row's top in the main
 * column, the y of its item's transform and its item's opacity. A 1 px probe
 * changes width on every animation frame, and a ResizeObserver made last
 * reads the rows when it sees the change.
 */
async function startFrames(page: Page, ms: number): Promise<void> {
  await page.evaluate((ms) => {
    window.rowFrames = new Promise<Frame[]>((resolve) => {
      const frames: Frame[] = []
      const start = performance.now()
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
      document.body.appendChild(probe)
      const ro = new ResizeObserver(() => {
        const now = performance.now()
        const rows: Frame['rows'] = {}
        for (const row of document.querySelectorAll<HTMLElement>('.app-main .outline-item-row[data-row-block-id]')) {
          const item = row.closest('.outline-item') ?? row
          const style = getComputedStyle(item)
          rows[row.dataset['rowBlockId'] ?? ''] = {
            top: row.getBoundingClientRect().top,
            shift: new DOMMatrixReadOnly(style.transform).m42,
            opacity: Number(style.opacity),
          }
        }
        frames.push({ t: now - start, rows })
        if (now - start > ms) {
          ro.disconnect()
          probe.remove()
          resolve(frames)
        }
      })
      ro.observe(probe)
      const flip = () => {
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
        if (performance.now() - start < ms + 50) requestAnimationFrame(flip)
      }
      requestAnimationFrame(flip)
    })
  }, ms)
}

const readFrames = (page: Page) => page.evaluate(() => window.rowFrames)

/** Each row's top now, by block id. */
const tops = (page: Page) =>
  page.evaluate(() => {
    const out: Record<string, number> = {}
    for (const row of document.querySelectorAll<HTMLElement>('.app-main .outline-item-row[data-row-block-id]'))
      out[row.dataset['rowBlockId'] ?? ''] = row.getBoundingClientRect().top
    return out
  })

/** The rows under Week, in the order shown. */
const shownUnderWeek = (page: Page) =>
  page.evaluate((week) => {
    const item = document.querySelector(`.app-main .outline-item-row[data-row-block-id="${week}"]`)?.parentElement
    return [...(item?.querySelectorAll(':scope > .outline-item-children .outline-item-row .block-editor-input') ?? [])].map((el) => el.textContent)
  }, WEEK)

/** Week's own rows when Week is the page, in the order shown. */
const pageRows = (page: Page) =>
  page.evaluate(
    (week) => [...document.querySelectorAll(`.app-main .outline-item-row[data-parent-block-id="${week}"] .block-editor-input`)].map((el) => el.textContent),
    WEEK,
  )

/** No row in the main column carries a transform: every row at rest. */
const atRest = (page: Page) =>
  page.locator('.app-main .outline-item').evaluateAll((els) => els.every((el) => Math.abs(new DOMMatrixReadOnly(getComputedStyle(el).transform).m42) < 0.5))

/**
 * Each row named was painted at its place before or its place after in every
 * frame that shows it, and moved by no transform: a filter puts rows in
 * place (motion rule 2). The rows the gesture keeps show in every frame.
 */
function expectInPlace(frames: Frame[], before: Record<string, number>, after: Record<string, number>, ids: string[]) {
  expect(frames.length).toBeGreaterThan(10)
  for (const id of ids) {
    const was = present(before[id])
    const now = present(after[id])
    for (const f of frames) {
      const row = f.rows[id]
      expect(row, `${id} at ${f.t.toFixed(0)} ms`).toBeDefined()
      const top = present(row).top
      expect(Math.min(Math.abs(top - was), Math.abs(top - now)), `${id} at ${f.t.toFixed(0)} ms: ${top}, between ${was} and ${now}`).toBeLessThan(0.5)
      expect(Math.abs(present(row).shift), `${id}'s transform at ${f.t.toFixed(0)} ms`).toBeLessThan(0.5)
    }
  }
}

/** Week's list open and its View… panel up, with a Text criterion ready to type in. */
async function openFilter(page: Page) {
  await gotoSection(page, 'Notebook')
  await rowOf(page, WEEK).locator('.outline-item-bullet').first().click()
  await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', 'Book the room', 'Buy milk', "The budget's detail"])
  await editorWithText(page, 'Week').click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'View…' }).click()
  const panel = page.locator('.view-panel')
  await expect(panel).toBeVisible()
  await panel.locator('.search-setup-actions button', { hasText: '+ Text' }).click()
  await expect.poll(() => atRest(page)).toBe(true)
  return panel
}

test('a criterion typed and then cleared puts the rows in place, with no frame between', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const panel = await openFilter(page)
    const input = panel.locator('.search-clause-row').last().locator('input')

    const before = await tops(page)
    await startFrames(page, 1200)
    await input.fill('budget')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', "The budget's detail"])
    const typed = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    const filtered = await tops(page)
    expect(Math.abs(present(filtered[STRIPES]) - present(before[STRIPES]))).toBeGreaterThan(10)
    expectInPlace(typed, before, filtered, [TALK, DETAIL, STRIPES, ZEBRA])

    await startFrames(page, 1200)
    await input.fill('')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', 'Book the room', 'Buy milk', "The budget's detail"])
    const cleared = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    const all = await tops(page)
    expectInPlace(cleared, filtered, all, [TALK, DETAIL, STRIPES, ZEBRA])
    // The rows that come back land at their places, at full strength, in the
    // frame the rows that stayed reach theirs.
    for (const f of cleared) {
      for (const id of [BOOK, MILK]) {
        const row = f.rows[id]
        if (row === undefined) continue
        expect(Math.abs(row.top - present(all[id])), `${id} at ${f.t.toFixed(0)} ms`).toBeLessThan(0.5)
        expect(row.opacity).toBe(1)
        expect(Math.abs(present(f.rows[TALK]).top - present(all[TALK])), `Talk about the budget beside ${id} at ${f.t.toFixed(0)} ms`).toBeLessThan(0.5)
      }
    }
  } finally {
    await ws.close()
  }
})

test('Completed set to Hide puts the rows in place, as a filter', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const panel = await openFilter(page)
    const before = await tops(page)
    await startFrames(page, 1200)
    await panel.getByRole('radio', { name: 'Hide' }).click()
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', 'Book the room', "The budget's detail"])
    const frames = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    expectInPlace(frames, before, await tops(page), [TALK, BOOK, DETAIL, STRIPES, ZEBRA])
  } finally {
    await ws.close()
  }
})

test("a filter's undo and redo put the rows in place", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const panel = await openFilter(page)
    const all = await tops(page)
    await panel.locator('.search-clause-row').last().locator('input').fill('budget')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', "The budget's detail"])
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect.poll(() => atRest(page)).toBe(true)
    const filtered = await tops(page)
    await startFrames(page, 1200)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', 'Book the room', 'Buy milk', "The budget's detail"])
    const frames = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    expect(await tops(page)).toEqual(all)
    expectInPlace(frames, filtered, all, [TALK, DETAIL, STRIPES, ZEBRA])
    // Redo filters again, in place.
    await startFrames(page, 1200)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', "The budget's detail"])
    const redone = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    expectInPlace(redone, all, filtered, [TALK, DETAIL, STRIPES, ZEBRA])
  } finally {
    await ws.close()
  }
})

test('a sort still moves the rows the list keeps on the row spring', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await openFilter(page)
    const before = await tops(page)
    await startFrames(page, 1200)
    await page.locator('.view-panel [aria-label="Sort by"]').selectOption('text')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Book the room', 'Buy milk', 'Talk about the budget', "The budget's detail"])
    const frames = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    const after = await tops(page)
    // Talk about the budget goes two rows down, and some frame paints it on its way.
    const way = present(after[TALK]) - present(before[TALK])
    expect(way).toBeGreaterThan(40)
    expect(
      frames.some((f) => {
        const top = f.rows[TALK]?.top
        return top !== undefined && Math.abs(top - present(before[TALK])) > 10 && Math.abs(top - present(after[TALK])) > 10
      }),
    ).toBe(true)
  } finally {
    await ws.close()
  }
})

test("Clear on the list's line brings the rows back in place", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const panel = await openFilter(page)
    const all = await tops(page)
    await panel.locator('.search-clause-row').last().locator('input').fill('budget')
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', "The budget's detail"])
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect.poll(() => atRest(page)).toBe(true)
    const filtered = await tops(page)
    await startFrames(page, 1200)
    await page.locator('.app-main .view-chip-clear').first().click()
    await expect.poll(() => shownUnderWeek(page)).toEqual(['Talk about the budget', 'Book the room', 'Buy milk', "The budget's detail"])
    const frames = await readFrames(page)
    await expect.poll(() => atRest(page)).toBe(true)
    expect(await tops(page)).toEqual(all)
    expectInPlace(frames, filtered, all, [TALK, DETAIL, STRIPES, ZEBRA])
  } finally {
    await ws.close()
  }
})

test("a page's own filter, typed in its card, moves no row on the spring and shows no frame without its rows", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowOf(page, WEEK).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator(`${MAIN} .hoist-title`)).toHaveText(['Week'])
    await expect.poll(() => pageRows(page)).toEqual(['Talk about the budget', 'Book the room', 'Buy milk', "The budget's detail"])
    await page.locator(`${MAIN} .hoist-title-wrapper`).hover()
    await page.locator(`${MAIN} .hoist-title-wrapper .page-view-button`).click()
    const card = page.locator(`${MAIN} .page-view-options .view-panel`)
    await expect(card).toBeVisible()
    await card.locator('.search-setup-actions button', { hasText: '+ Text' }).click()
    await page.waitForTimeout(400)
    await expect.poll(() => atRest(page)).toBe(true)
    await startFrames(page, 1200)
    await card.locator('.search-clause-row').last().locator('input').fill('budget')
    await expect.poll(() => pageRows(page)).toEqual(['Talk about the budget', "The budget's detail"])
    const frames = await readFrames(page)
    expect(frames.length).toBeGreaterThan(10)
    // The card may change height as the filter lands, which moves the rows
    // by layout. So this reads the transform and the rows' presence, and
    // leaves their tops to the tests above.
    for (const f of frames) {
      for (const id of [TALK, DETAIL]) {
        expect(f.rows[id], `${id} at ${f.t.toFixed(0)} ms`).toBeDefined()
        expect(Math.abs(present(f.rows[id]).shift), `${id}'s transform at ${f.t.toFixed(0)} ms`).toBeLessThan(0.5)
      }
    }
  } finally {
    await ws.close()
  }
})
