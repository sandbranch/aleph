// A dropped row starts its travel from the ghost (U4 item D, design-system
// motion rule 3): at the release the ghost goes, and the row it stood for
// starts where the ghost was, its bullet on the ghost's dot, then settles
// into its slot on the row spring while the rows between spring aside. The
// same holds for a drop into another list and a drop back into its own slot.
// Under reduced motion it lands at once, and a cancelled drag leaves the row
// where it was. This holds for a drop that lands at the key; a card's drop
// goes through the main process, and travels from its old place with no jump
// until every drop lands in its release's frame (#1924).

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { rowOf } from './rows.js'
import { withoutPropertyDrawers } from '../test-support/org-text.js'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `u4d00000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const ALPHA = id(1)
const BRAVO = id(2)
const CHARLIE = id(3)
const DELTA = id(4)
const ECHO = id(5)
const CUPBOARD = id(10)
const KETTLE = id(11)
const TEAPOT = id(12)
const SAUCER = id(13)

const HOME = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}`

const SOURCE = `${HOME}*** Alpha one
${drawer(ALPHA)}*** Bravo two
${drawer(BRAVO)}*** Charlie three
${drawer(CHARLIE)}*** Delta four
${drawer(DELTA)}*** Echo five
${drawer(ECHO)}`

const CARDS = `${HOME}*** Cupboard
${drawer(CUPBOARD, ':LAYOUT: cards\n')}**** Kettle
${drawer(KETTLE)}**** Teapot
${drawer(TEAPOT)}**** Saucer
${drawer(SAUCER)}`

interface Point {
  x: number
  y: number
}

/** One painted frame after the release. */
interface DropFrame {
  /** Milliseconds from the mouseup. */
  t: number
  /** Each named row's bullet centre, or null while the row isn't drawn. */
  rows: Record<string, Point | null>
  /** How many drag ghosts are drawn. */
  ghosts: number
}

declare global {
  interface Window {
    /** The frames `startFrames` is reading. */
    dropFrames: Promise<DropFrame[]>
  }
}

/**
 * Reads every painted frame for `ms` from the next mouseup: each named row's
 * bullet centre and the ghosts drawn. A 1 px probe changes width on every
 * animation frame, and a ResizeObserver made last reads the page when it sees
 * the change, after layout and just before paint (`e2e/tab-frames.ts`).
 */
async function startFrames(page: Page, ids: readonly string[], ms = 900): Promise<void> {
  await page.evaluate(
    ([ids, ms]) => {
      window.dropFrames = new Promise<DropFrame[]>((resolve) => {
        const frames: DropFrame[] = []
        let upAt = Infinity
        window.addEventListener(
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
          const rows: Record<string, Point | null> = {}
          for (const rowId of ids) {
            const bullet = document.querySelector(`.app-main .outline-item-row[data-row-block-id="${rowId}"] .outline-item-bullet`)
            const box = bullet?.getBoundingClientRect()
            rows[rowId] = box === undefined ? null : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
          }
          frames.push({ t: now - upAt, rows, ghosts: document.querySelectorAll('.outliner-dnd-ghost').length })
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
    [ids, ms] as const,
  )
}

const readFrames = (page: Page) => page.evaluate(() => window.dropFrames)

const org = (ws: Workspace) => withoutPropertyDrawers(workspaceText(ws.dir))
const bulletOf = (page: Page, blockId: string) => rowOf(page, blockId).locator('.outline-item-bullet').first()
const centre = (box: { x: number; y: number; width: number; height: number }): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const shown = (p: Point) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`

async function bulletCentre(page: Page, blockId: string): Promise<Point> {
  return centre(present(await bulletOf(page, blockId).boundingBox()))
}

/** Presses on the row's bullet and moves in 12 steps to `to`, then waits for the ghost to settle there. */
async function dragTo(page: Page, blockId: string, to: Point): Promise<void> {
  const from = await bulletCentre(page, blockId)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.waitForTimeout(100)
}

/** The ghost's dot centre, read before the release. */
async function ghostDot(page: Page): Promise<Point> {
  return centre(present(await page.locator('.outliner-dnd-ghost-bullet').boundingBox()))
}

/** Starts the sampler, releases, and returns the frames and each named row's slot, read a second after the release. */
async function release(page: Page, ids: readonly string[]): Promise<{ frames: DropFrame[]; slots: Record<string, Point> }> {
  await startFrames(page, ids)
  await page.mouse.up()
  const frames = await readFrames(page)
  await page.waitForTimeout(150)
  const slots: Record<string, Point> = {}
  for (const rowId of ids) slots[rowId] = await bulletCentre(page, rowId)
  return { frames, slots }
}

/** The row's bullet in each frame that draws it. */
function pathOf(frames: DropFrame[], rowId: string): Array<{ t: number; p: Point }> {
  return frames.flatMap((f) => {
    const p = f.rows[rowId]
    return p === null || p === undefined ? [] : [{ t: f.t, p }]
  })
}

/** The row starts on the ghost's dot and settles into its slot on the row spring, with no bounce. */
function expectFromGhost(frames: DropFrame[], rowId: string, ghost: Point, slot: Point): void {
  const points = pathOf(frames, rowId)
  const trace = points.map(({ t, p }) => `${t.toFixed(0)} ms ${shown(p)}`).join(', ')
  expect(points.length, `frames: ${trace}`).toBeGreaterThan(3)
  const first = present(points[0])
  expect(distance(first.p, ghost), `first frame ${shown(first.p)} at ${first.t.toFixed(0)} ms, ghost ${shown(ghost)}: ${trace}`).toBeLessThanOrEqual(2)
  const last = present(points.at(-1))
  expect(distance(last.p, slot), `last frame ${shown(last.p)}, slot ${shown(slot)}`).toBeLessThanOrEqual(1)
  if (distance(ghost, slot) > 30) {
    expect(
      points.some(({ p }) => distance(p, ghost) > 10 && distance(p, slot) > 10),
      `no frame between the ghost ${shown(ghost)} and the slot ${shown(slot)}: ${trace}`,
    ).toBe(true)
  }
  for (let i = 1; i < points.length; i++) {
    const before = distance(present(points[i - 1]).p, slot)
    const now = distance(present(points[i]).p, slot)
    expect(now - before, `frame at ${present(points[i]).t.toFixed(0)} ms moved away from the slot: ${trace}`).toBeLessThanOrEqual(1)
  }
}

/** The row stays within `tolerance` px of `at` in every frame that draws it. */
function expectStill(frames: DropFrame[], rowId: string, at: Point, tolerance: number): void {
  const points = pathOf(frames, rowId)
  expect(points.length).toBeGreaterThan(3)
  for (const { t, p } of points) expect(distance(p, at), `frame at ${t.toFixed(0)} ms ${shown(p)}, place ${shown(at)}`).toBeLessThanOrEqual(tolerance)
}

/** A row between the drag and its slot moves up one row: every frame between its start and end, rising steadily. */
function expectStepsUp(frames: DropFrame[], rowId: string, start: Point, end: Point): void {
  const points = pathOf(frames, rowId)
  expect(points.length).toBeGreaterThan(3)
  const top = Math.min(start.y, end.y) - 1
  const bottom = Math.max(start.y, end.y) + 1
  for (let i = 0; i < points.length; i++) {
    const { t, p } = present(points[i])
    expect(p.y, `frame at ${t.toFixed(0)} ms`).toBeGreaterThanOrEqual(top)
    expect(p.y, `frame at ${t.toFixed(0)} ms`).toBeLessThanOrEqual(bottom)
    if (i > 0) expect(p.y - present(points[i - 1]).p.y, `frame at ${t.toFixed(0)} ms went back down`).toBeLessThanOrEqual(1)
  }
}

/** Alpha one dragged to the lower half of Delta four's row. */
async function dragAlphaBelowDelta(page: Page): Promise<void> {
  const alpha = await bulletCentre(page, ALPHA)
  const delta = present(await rowOf(page, DELTA).boundingBox())
  await dragTo(page, ALPHA, { x: alpha.x, y: delta.y + delta.height * 0.75 })
}

async function openHome(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  await expect(rowOf(page, ECHO)).toBeVisible()
}

test('a row dropped further down its list starts from the ghost, and the rows between step up', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openHome(page)
    const ids = [ALPHA, BRAVO, CHARLIE, DELTA, ECHO]
    const start: Record<string, Point> = {}
    for (const rowId of ids) start[rowId] = await bulletCentre(page, rowId)
    await dragAlphaBelowDelta(page)
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    const ghost = await ghostDot(page)
    const { frames, slots } = await release(page, ids)

    await expect.poll(() => org(ws)).toMatch(/\*\*\* Bravo two\n\*\*\* Charlie three\n\*\*\* Delta four\n\*\*\* Alpha one\n\*\*\* Echo five/)
    expectFromGhost(frames, ALPHA, ghost, present(slots[ALPHA]))
    for (const rowId of [BRAVO, CHARLIE, DELTA]) expectStepsUp(frames, rowId, present(start[rowId]), present(slots[rowId]))
    expectStill(frames, ECHO, present(start[ECHO]), 0.5)
  } finally {
    await ws.close()
  }
})

test('a row dropped into another list starts from the ghost', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openHome(page)
    const charlie = await bulletCentre(page, CHARLIE)
    const row = present(await rowOf(page, CHARLIE).boundingBox())
    await dragTo(page, ALPHA, { x: charlie.x + 24, y: row.y + row.height * 0.75 })
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    const ghost = await ghostDot(page)
    const { frames, slots } = await release(page, [ALPHA])

    await expect.poll(() => org(ws)).toMatch(/\*\*\* Bravo two\n\*\*\* Charlie three\n\*\*\*\* Alpha one\n\*\*\* Delta four/)
    expectFromGhost(frames, ALPHA, ghost, present(slots[ALPHA]))
  } finally {
    await ws.close()
  }
})

test('a row dropped back into its own slot comes home from the ghost', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openHome(page)
    const before = org(ws)
    const bravo = await bulletCentre(page, BRAVO)
    const alpha = present(await rowOf(page, ALPHA).boundingBox())
    await page.mouse.move(bravo.x, bravo.y)
    await page.mouse.down()
    await page.mouse.move(bravo.x, bravo.y + 60, { steps: 12 })
    await page.mouse.move(bravo.x, alpha.y + alpha.height * 0.75, { steps: 12 })
    await page.waitForTimeout(100)
    const ghost = await ghostDot(page)
    const { frames, slots } = await release(page, [BRAVO])

    await page.waitForTimeout(300)
    expect(org(ws)).toBe(before)
    expectFromGhost(frames, BRAVO, ghost, present(slots[BRAVO]))
  } finally {
    await ws.close()
  }
})

test('under reduced motion a dropped row lands in its slot at once', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openHome(page)
    await dragAlphaBelowDelta(page)
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    const { frames, slots } = await release(page, [ALPHA])

    await expect.poll(() => org(ws)).toMatch(/\*\*\* Delta four\n\*\*\* Alpha one\n\*\*\* Echo five/)
    expectStill(frames, ALPHA, present(slots[ALPHA]), 1)
  } finally {
    await ws.close()
  }
})

test('a cancelled drag leaves the row where it was', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openHome(page)
    const before = org(ws)
    const place = await bulletCentre(page, ALPHA)
    await dragAlphaBelowDelta(page)
    await expect(page.locator('.outliner-dnd-indicator:not(.is-invalid)')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.outliner-dnd-ghost')).toHaveCount(0)
    const { frames } = await release(page, [ALPHA])

    expect(org(ws)).toBe(before)
    expectStill(frames, ALPHA, place, 0.5)
  } finally {
    await ws.close()
  }
})

/** Kettle dragged onto Teapot's right half and let go: its place before the drag, the ghost's dot, the frames and its slot. */
async function dropKettleAfterTeapot(page: Page): Promise<{ old: Point; ghost: Point; frames: DropFrame[]; slot: Point }> {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await gotoSection(page, 'Notebook')
  await bulletOf(page, CUPBOARD).dblclick()
  const cards = page.locator('.app-main:not(.app-main--side) .card-grid > .outline-item.card-row')
  await expect(cards).toHaveCount(3)
  const old = await bulletCentre(page, KETTLE)
  const to = present(await cards.nth(1).boundingBox())
  await dragTo(page, KETTLE, { x: to.x + to.width * 0.75, y: to.y + to.height / 2 })
  await expect(page.locator('.outliner-dnd-indicator.is-upright')).toHaveCount(1)
  const ghost = await ghostDot(page)
  const { frames, slots } = await release(page, [KETTLE])
  return { old, ghost, frames, slot: present(slots[KETTLE]) }
}

const KETTLE_AFTER_TEAPOT = /\*\*\*\* Teapot\n\*\*\*\* Kettle\n\*\*\*\* Saucer/

// A card's drop goes through the main process and lands a frame or two after
// the release, so the card stands at its old place first: until every drop
// lands in its release's frame (macedotavares/aleph-backlog#1924), a card
// travels from its old place, with no jump, which the case below holds. Once
// #1924 lands, this case becomes "a card dropped among the others starts from
// the ghost": `expectFromGhost(frames, KETTLE, ghost, slot)` on the frames of
// `dropKettleAfterTeapot`, as tests 1 to 3 hold a row.
//
// The row spring (`SPRING.row`, visualDuration 0.18 s, no bounce) is
// critically damped with ω = 2π / (0.18 × 1.2) ≈ 29.1 per second (motion-dom's
// spring.mjs), so a travel of D px is fastest at t = 1/ω, D·ω/e ≈ 10.7·D px
// a second: 61 px a frame for the card's 342 px, as the build before item D
// measured (61.2 px). A step may count up to 8 ms more than the frames'
// spacing, since motion steps on the frame's timestamp, not the sampler's.
const SPRING_OMEGA = (2 * Math.PI) / (0.18 * 1.2)
const STEP_SLACK_MS = 8

test('a card dropped among the others travels to its slot from where it was, with no jump', async () => {
  const ws = await launchWith(CARDS)
  try {
    const { old, ghost, frames, slot } = await dropKettleAfterTeapot(ws.page)
    await expect.poll(() => org(ws)).toMatch(KETTLE_AFTER_TEAPOT)
    expect(distance(ghost, slot), 'the ghost stands apart from the slot').toBeGreaterThan(30)
    const points = pathOf(frames, KETTLE)
    const trace = points.map(({ t, p }) => `${t.toFixed(0)} ms ${shown(p)}`).join(', ')
    expect(points.length, trace).toBeGreaterThan(3)
    expect(distance(present(points.at(-1)).p, slot), trace).toBeLessThanOrEqual(1)
    const fastest = (distance(old, slot) * SPRING_OMEGA) / Math.E / 1000
    let seenOld = false
    for (let i = 0; i < points.length; i++) {
      const { t, p } = present(points[i])
      if (i > 0) {
        const prev = present(points[i - 1])
        const bound = fastest * (t - prev.t + STEP_SLACK_MS) + 1
        expect(distance(p, prev.p), `step to ${t.toFixed(0)} ms over ${bound.toFixed(1)} px: ${trace}`).toBeLessThanOrEqual(bound)
      }
      if (distance(p, old) <= 2) seenOld = true
      if (seenOld) expect(distance(p, ghost), `at the ghost at ${t.toFixed(0)} ms after the old place: ${trace}`).toBeGreaterThan(10)
    }
  } finally {
    await ws.close()
  }
})
