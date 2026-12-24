// A row dragged onto a collapsed row that holds children nests as that row's
// last child, as onto a childless row (backlog #1572): the line stands one
// indent right of the collapsed row, the row stays collapsed, and one undo
// takes the drop back. The folded row takes undo's wash once, so the drop
// shows where it went (design-system D44, U4 item F); a drop into a row that
// isn't folded marks nothing.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { rowWithText } from './rows.js'
import { withoutPropertyDrawers } from '../test-support/org-text.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Ferry times
${drawer('cf157200-0000-4000-a000-000000000001')}*** Packing list
${drawer('cf157200-0000-4000-a000-000000000002')}**** Rain jacket
${drawer('cf157200-0000-4000-a000-000000000003')}**** Walking boots
${drawer('cf157200-0000-4000-a000-000000000004')}*** Tide tables
${drawer('cf157200-0000-4000-a000-000000000005')}`

const PACKING_LIST = 'cf157200-0000-4000-a000-000000000002'
const FERRY_TIMES = 'cf157200-0000-4000-a000-000000000001'

/** One painted frame after the release. */
interface MarkFrame {
  /** Milliseconds from the mouseup. */
  t: number
  /** The block ids of the rows holding undo's mark. */
  marked: string[]
  /** Packing list's row background. */
  bg: string
  /** Ferry times' row is still drawn. */
  ferry: boolean
}

declare global {
  interface Window {
    /** The frames `startMarks` is reading. */
    foldMarkFrames: Promise<MarkFrame[]>
  }
}

/**
 * Reads every painted frame for `ms` from the next mouseup: the rows that hold
 * undo's mark and Packing list's background. A 1 px probe changes width on
 * every animation frame, and a ResizeObserver made last reads the page when it
 * sees the change, after layout and just before paint (`e2e/tab-frames.ts`).
 */
async function startMarks(page: Page, ms: number): Promise<void> {
  await page.evaluate(
    ([ms, packing, ferry]) => {
      window.foldMarkFrames = new Promise<MarkFrame[]>((resolve) => {
        const frames: MarkFrame[] = []
        let upAt = Infinity
        document.addEventListener(
          'mouseup',
          () => {
            upAt = performance.now()
          },
          { capture: true, once: true },
        )
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          if (now < upAt) return
          const row = document.querySelector<HTMLElement>(`.outline-item-row[data-row-block-id="${packing}"]`)
          frames.push({
            t: now - upAt,
            marked: [...document.querySelectorAll<HTMLElement>('.outline-item-row[data-undo-mark]')].map((e) => e.dataset.rowBlockId ?? '?'),
            bg: row === null ? '' : getComputedStyle(row).backgroundColor,
            ferry: document.querySelector(`.outline-item-row[data-row-block-id="${ferry}"]`) !== null,
          })
          if (now - upAt > ms) {
            ro.disconnect()
            probe.remove()
            resolve(frames)
          }
        })
        ro.observe(probe)
        const flip = () => {
          probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
          if (performance.now() - upAt < ms + 50) requestAnimationFrame(flip)
        }
        requestAnimationFrame(flip)
      })
    },
    [ms, PACKING_LIST, FERRY_TIMES] as const,
  )
}

const readMarks = (page: Page) => page.evaluate(() => window.foldMarkFrames)

const packingRow = (page: Page) => page.locator(`.outline-item-row[data-row-block-id="${PACKING_LIST}"]`)

/**
 * Drops Ferry times into Packing list, folded, and returns the frames of the
 * 1,200 ms after the release and the row's rest colour. With no caret, Packing
 * list's rows are unread, so the drop goes through the main process
 * (`movePlacements`). With the caret settled in Tide tables, the read ahead
 * holds the closed row above it, and the drop goes at the key (`dropAtKey`).
 */
async function dropIntoFolded(page: Page, { caretBelow = false } = {}): Promise<{ frames: MarkFrame[]; rest: string }> {
  await gotoSection(page, 'Notebook')
  if (caretBelow) {
    await rowWithText(page, 'Tide tables').locator('[contenteditable]').first().click()
    // The read ahead waits 60 ms for the caret to settle, then reads.
    await page.waitForTimeout(500)
  }
  await expect(bulletOf(page, 'Packing list')).toHaveAttribute('data-collapsed', /.*/)
  const rest = await packingRow(page).evaluate((e) => getComputedStyle(e).backgroundColor)
  await dragToNestLine(page)
  await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
  await startMarks(page, 1_200)
  await page.mouse.up()
  const frames = await readMarks(page)
  return { frames, rest }
}

/** The marked frames: each lists Packing list alone, and none comes before Ferry times has gone. */
function markedFrames(frames: MarkFrame[]): MarkFrame[] {
  const marked = frames.filter((f) => f.marked.length > 0)
  for (const f of marked) {
    expect(f.marked, `frame at ${f.t.toFixed(0)} ms`).toEqual([PACKING_LIST])
    expect(f.ferry, `Ferry times still drawn at ${f.t.toFixed(0)} ms, under the mark`).toBe(false)
  }
  return marked
}

const org = (dir: string) => withoutPropertyDrawers(workspaceText(dir))
const bulletOf = (page: Page, title: string) => rowWithText(page, title).locator('.outline-item-bullet').first()

/** Press on Ferry times' bullet and move to one indent right of Packing list's bullet, in its lower half. */
async function dragToNestLine(page: Page): Promise<void> {
  const from = present(await bulletOf(page, 'Ferry times').boundingBox())
  const to = present(await bulletOf(page, 'Packing list').boundingBox())
  const row = present(await rowWithText(page, 'Packing list').boundingBox())
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2 + 24, row.y + row.height * 0.75, { steps: 12 })
}

test('a row dropped one indent right of a collapsed row lands as its last child, the row stays collapsed, and undo takes it back', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await expect(rowWithText(page, 'Rain jacket')).toHaveCount(0)
    await expect(bulletOf(page, 'Packing list')).toHaveAttribute('data-collapsed', /.*/)
    const before = org(ws.dir)

    await dragToNestLine(page)
    // The line shows, valid, as it does over any row; no box wraps the row.
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await expect(page.locator('.outliner-dnd-drop-on')).toHaveCount(0)
    await page.mouse.up()

    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Packing list\n\*\*\*\* Rain jacket\n\*\*\*\* Walking boots\n\*\*\*\* Ferry times\n\*\*\* Tide tables/)
    // Still collapsed: its children stay out of sight, and Ferry times left the list.
    await expect(bulletOf(page, 'Packing list')).toHaveAttribute('data-collapsed', /.*/)
    await expect(rowWithText(page, 'Ferry times')).toHaveCount(0)
    await expect(rowWithText(page, 'Rain jacket')).toHaveCount(0)

    await page.mouse.click(1200, 880)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => org(ws.dir)).toBe(before)
    await expect(rowWithText(page, 'Ferry times')).toBeVisible()
  } finally {
    await ws.close()
  }
})

test("the folded row takes undo's wash once when a row is dropped into it, and stays folded", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const { frames, rest } = await dropIntoFolded(page)
    const marked = markedFrames(frames)
    const first = marked[0]
    const last = marked.at(-1)
    expect(first, `no frame marked: ${JSON.stringify(frames.slice(0, 5))}`).toBeDefined()
    // The wash is in the first marked frame, at full strength: a frame that has already faded would still differ from rest.
    expect(present(first).bg, 'the first marked frame shows the wash').not.toBe(rest)
    const span = present(last).t - present(first).t
    expect(span).toBeGreaterThanOrEqual(500)
    expect(span).toBeLessThanOrEqual(750)
    for (const f of frames.filter((f) => f.t > present(last).t)) expect(f.bg, `frame at ${f.t.toFixed(0)} ms`).toBe(rest)
    await expect(bulletOf(page, 'Packing list')).toHaveAttribute('data-collapsed', /.*/)
    await expect(rowWithText(page, 'Rain jacket')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('under reduced motion the folded row keeps the whole wash', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { frames } = await dropIntoFolded(page)
    const marked = markedFrames(frames)
    expect(marked.length, 'no frame marked').toBeGreaterThan(0)
    expect(present(marked.at(-1)).t - present(marked[0]).t).toBeGreaterThanOrEqual(500)
  } finally {
    await ws.close()
  }
})

test('a drop at the key into a folded row, the caret settled below it, marks the folded row alone', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const { frames, rest } = await dropIntoFolded(page, { caretBelow: true })
    const marked = markedFrames(frames)
    expect(marked.length, 'no frame marked').toBeGreaterThan(0)
    expect(present(marked[0]).t).toBeLessThan(400)
    expect(marked.some((f) => f.t < 400 && f.bg !== rest)).toBe(true)
    await expect(bulletOf(page, 'Packing list')).toHaveAttribute('data-collapsed', /.*/)
  } finally {
    await ws.close()
  }
})

test('a drop into a row that is not folded marks nothing', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const from = present(await bulletOf(page, 'Ferry times').boundingBox())
    const to = present(await bulletOf(page, 'Tide tables').boundingBox())
    const row = present(await rowWithText(page, 'Tide tables').boundingBox())
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2 + 24, row.y + row.height * 0.75, { steps: 12 })
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await startMarks(page, 1_000)
    await page.mouse.up()
    const frames = await readMarks(page)
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.filter((f) => f.marked.length > 0)).toEqual([])
    await expect.poll(() => org(ws.dir)).toMatch(/\*\*\* Tide tables\n\*\*\*\* Ferry times/)
    await expect(rowWithText(page, 'Ferry times')).toBeVisible()
  } finally {
    await ws.close()
  }
})
