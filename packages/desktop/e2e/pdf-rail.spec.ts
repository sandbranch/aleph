// The PDF viewer's thumbnails rail slides in and out on the row spring, and the
// pages re-fit to the pane's width on the same move (design-system D94, motion
// rules 2, 3 and 5; U4 drift 9, Step 25c).
//
// The rail, the pane and the pages' boxes are read in every painted frame,
// just before paint. At the fit, the paper keeps the gap it has from the
// pane's left edge at rest, and its width is the pane's width less that gap on
// both sides, in every frame. Every size expected is read at rest.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { pdfOf, waitForText } from './pdf-fixture.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const PAPER = 'u4d00000-0000-4000-a000-000000000002'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** [[file:assets/paper.pdf][paper.pdf]]
${drawer(PAPER)}`

/** `.pdf-viewer-rail`'s width, the distance the pane's edge travels. */
const RAIL_PX = 180
/** The most one frame may move the pane's edge: 40% of the travel. */
const MAX_STEP_PX = 72
/** The fewest painted frames the move takes. */
const MIN_FRAMES = 6
/** How far page 1's edges may move at the landing: pdf.js's rounding of the fit (half a pixel), with float noise. */
const LANDING_PX = 0.51

interface Box {
  left: number
  top: number
  width: number
  height: number
}

interface Frame {
  /** Milliseconds from the first click; negative before it. */
  t: number
  /** `performance.now()` when it was read. */
  at: number
  /** The viewer's body, which the pane and the rail stand in. */
  body: number
  rail: Box | null
  pane: Box
  /** The pane's `clientWidth` and its scrollbars' thickness. */
  client: number
  vbar: number
  hbar: number
  /** The pane's inline `left`. */
  inline: string
  /** Pages 1 and 2's paper, as drawn. */
  p1: Box
  p2: Box
  /** The percentage in the toolbar. */
  pct: string
  /** An id for page 1's canvas, which changes when pdf.js swaps it. */
  canvas: number
  /** The animations running on `.pdfViewer` (a zoom step's tween). */
  anims: number
}

interface Read {
  clicks: number[]
  frames: Array<Omit<Frame, 't'>>
}

/** What the viewer shows at rest. */
interface Rest {
  /** The pane's left edge from the body's. */
  offset: number
  client: number
  p1: Box
  /** Page 1's paper's left edge from the pane's. */
  gap: number
  pct: string
}

declare global {
  interface Window {
    /** The frames `startFrames` is reading. */
    railFrames?: Promise<Read>
  }
}

const SELECTORS = {
  body: '.pdf-viewer-body',
  rail: '.pdf-viewer-rail',
  pane: '.pdf-viewer-pane',
  viewer: '.pdf-viewer-pane .pdfViewer',
  pct: '.zoom-controls-value',
  page1: '.pdf-viewer-pane .page[data-page-number="1"]',
  page2: '.pdf-viewer-pane .page[data-page-number="2"]',
}

/** The app with the viewer open on the three-page PDF. */
async function openViewer(reduced: boolean) {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  const assets = join(ws.dir, 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'paper.pdf'), pdfOf([['Hello from the first page', 'Near the bottom of page one'], ['Page two words'], ['Third page words']]))
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
  await gotoSection(page, 'Notebook')
  await page.locator('.file-chip[data-file-path="assets/paper.pdf"]').first().click()
  const figure = page.locator('.attachment-figure--pdf canvas').first()
  await expect(figure).toBeVisible()
  await figure.click()
  await expect(page.locator('.pdf-viewer')).toBeVisible()
  await expect(page.locator('.pdf-viewer-page-count')).toHaveText('/ 3')
  await waitForText(page, 2, 'Page two words')
  return ws
}

/** Waits for the rail's move (400 ms to rest) and pdf.js's drawing. */
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(900)
}

/** What the viewer shows now, read at rest. */
function readRest(page: Page): Promise<Rest> {
  return page.evaluate((sel) => {
    const body = document.querySelector<HTMLElement>(sel.body)
    const pane = document.querySelector<HTMLElement>(sel.pane)
    const one = document.querySelector<HTMLElement>(sel.page1)
    if (!body || !pane || !one) throw new Error('no viewer')
    const p = pane.getBoundingClientRect()
    const r = one.getBoundingClientRect()
    const p1 = { left: r.left + one.clientLeft, top: r.top + one.clientTop, width: one.clientWidth, height: one.clientHeight }
    return {
      offset: p.left - body.getBoundingClientRect().left,
      client: pane.clientWidth,
      p1,
      gap: p1.left - p.left,
      pct: document.querySelector(sel.pct)?.textContent.trim() ?? '',
    }
  }, SELECTORS)
}

/**
 * Reads every painted frame for `ms`, just before paint: a 1 px probe changes
 * width on every animation frame, and a ResizeObserver made last reads the
 * viewer when it sees the change. Each click from now on is noted by a capture
 * listener on the window.
 */
async function startFrames(page: Page, ms = 900): Promise<void> {
  await page.evaluate(
    ([sel, ms]) => {
      // A page's paper in client coordinates, a transform of an ancestor in it.
      const paper = (el: HTMLElement): Box => {
        const r = el.getBoundingClientRect()
        const k = el.offsetWidth === 0 ? 1 : r.width / el.offsetWidth
        return { left: r.left + el.clientLeft * k, top: r.top + el.clientTop * k, width: el.clientWidth * k, height: el.clientHeight * k }
      }
      const boxOf = (el: Element): Box => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      }
      const ids = new WeakMap<object, number>()
      let made = 0
      const idOf = (el: object): number => {
        const known = ids.get(el)
        if (known !== undefined) return known
        made += 1
        ids.set(el, made)
        return made
      }
      window.railFrames = new Promise((resolve) => {
        const frames: Read['frames'] = []
        const clicks: number[] = []
        const note = () => {
          clicks.push(performance.now())
        }
        window.addEventListener('click', note, true)
        const start = performance.now()
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          const body = document.querySelector<HTMLElement>(sel.body)
          const pane = document.querySelector<HTMLElement>(sel.pane)
          const viewer = document.querySelector<HTMLElement>(sel.viewer)
          const one = document.querySelector<HTMLElement>(sel.page1)
          const two = document.querySelector<HTMLElement>(sel.page2)
          const canvas = document.querySelector<HTMLCanvasElement>(`${sel.page1} canvas`)
          const rail = document.querySelector<HTMLElement>(sel.rail)
          if (body && pane && viewer && one && two && canvas) {
            frames.push({
              at: now,
              body: body.getBoundingClientRect().left,
              rail: rail === null ? null : boxOf(rail),
              pane: boxOf(pane),
              client: pane.clientWidth,
              vbar: pane.offsetWidth - pane.clientWidth,
              hbar: pane.offsetHeight - pane.clientHeight,
              inline: pane.style.left,
              p1: paper(one),
              p2: paper(two),
              pct: document.querySelector(sel.pct)?.textContent.trim() ?? '',
              canvas: idOf(canvas),
              anims: viewer.getAnimations().length,
            })
          }
          if (now - start > ms) {
            ro.disconnect()
            probe.remove()
            window.removeEventListener('click', note, true)
            resolve({ clicks, frames })
          }
        })
        ro.observe(probe)
        const flip = () => {
          probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
          if (performance.now() - start < ms + 50) requestAnimationFrame(flip)
        }
        requestAnimationFrame(flip)
      })
    },
    [SELECTORS, ms] as const,
  )
  // A few frames in place before the click.
  await page.waitForTimeout(80)
}

async function readFrames(page: Page): Promise<{ frames: Frame[]; clicks: number[] }> {
  const read = await page.evaluate(() => window.railFrames)
  if (read === undefined) throw new Error('no frames were read')
  const zero = read.clicks[0] ?? Infinity
  return { frames: read.frames.map((f) => ({ t: f.at - zero, ...f })), clicks: read.clicks.map((c) => c - zero) }
}

const round = (n: number) => Math.round(n * 10) / 10
/** The pane's left edge from the body's. */
const offsetOf = (f: Frame) => f.pane.left - f.body
/** The frames as JSON: time, the pane's offset, the rail's right edge, page 1's left and width, page 2's top, the percentage, the canvas. */
const detailOf = (frames: Frame[]) =>
  JSON.stringify(
    frames.map((f) => [
      Math.round(f.t),
      round(offsetOf(f)),
      f.rail === null ? null : round(f.rail.left + f.rail.width - f.body),
      round(f.p1.left - f.body),
      round(f.p1.width),
      round(f.p2.top),
      f.pct,
      f.canvas,
    ]),
  )

/** Clicks the button named `name` now, and `then` (if given) `after` ms later, timed in the page. */
function clickIn(page: Page, name: string, then?: { name: string; after: number }): Promise<void> {
  return page.evaluate(
    ([name, then]) =>
      new Promise<void>((resolve) => {
        const button = (label: string) => {
          const el = document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)
          if (!el) throw new Error(`no ${label} button`)
          return el
        }
        button(name).click()
        if (then === undefined) {
          resolve()
          return
        }
        setTimeout(() => {
          button(then.name).click()
          resolve()
        }, then.after)
      }),
    [name, then] as const,
  )
}

/** Clicks Thumbnails with the frames read, and returns them and the rest before and after. */
async function toggleRead(page: Page, ms = 900) {
  const before = await readRest(page)
  await startFrames(page, ms)
  await clickIn(page, 'Thumbnails')
  const { frames } = await readFrames(page)
  await settle(page)
  const after = await readRest(page)
  return { before, after, frames, detail: detailOf(frames) }
}

/**
 * The pane's edge travels from `from` to `to` (offsets from the body) over at
 * least six frames, never more than 40% of the way in one, and never back.
 */
function expectTravel(frames: Frame[], from: number, to: number, detail: string): void {
  const moving = frames.filter((f) => Math.min(from, to) + 0.5 < offsetOf(f) && offsetOf(f) < Math.max(from, to) - 0.5)
  expect(moving.length, `fewer than ${MIN_FRAMES} frames between the edges: ${detail}`).toBeGreaterThanOrEqual(MIN_FRAMES)
  const sign = Math.sign(to - from)
  for (let i = 1; i < frames.length; i++) {
    const step = (offsetOf(present(frames[i])) - offsetOf(present(frames[i - 1]))) * sign
    const t = Math.round(present(frames[i]).t)
    expect(step, `the pane's edge jumped at ${t} ms: ${detail}`).toBeLessThanOrEqual(MAX_STEP_PX)
    expect(step, `the pane's edge went back at ${t} ms: ${detail}`).toBeGreaterThanOrEqual(-0.5)
  }
  expect(Math.abs(offsetOf(present(frames[frames.length - 1])) - to), detail).toBeLessThanOrEqual(0.5)
}

/** In every frame the rail's right edge is the pane's left, and page 1's paper is the fit for the pane's width that frame. */
function expectFitEveryFrame(frames: Frame[], gap: number, detail: string): void {
  for (const f of frames) {
    const t = Math.round(f.t)
    if (f.rail !== null)
      expect(Math.abs(f.rail.left + f.rail.width - f.pane.left), `the rail's edge left the pane's at ${t} ms: ${detail}`).toBeLessThanOrEqual(1)
    expect(Math.abs(f.p1.left - (f.pane.left + gap)), `page 1 left its gap from the pane at ${t} ms: ${detail}`).toBeLessThanOrEqual(1)
    expect(Math.abs(f.p1.width - (f.client - 2 * gap)), `page 1 is not the fit at ${t} ms: ${detail}`).toBeLessThanOrEqual(1.5)
  }
}

/** No scrollbar comes or goes during the move. */
function expectScrollbarsKept(frames: Frame[], detail: string): void {
  const first = present(frames[0])
  for (const f of frames) {
    expect([f.vbar, f.hbar], `a scrollbar came or went at ${Math.round(f.t)} ms: ${detail}`).toEqual([first.vbar, first.hbar])
  }
}

/** The frames from the click on, which must be several. */
function afterClick(frames: Frame[], detail: string): Frame[] {
  const after = frames.filter((f) => f.t >= 0)
  expect(after.length, `no frame after the click: ${detail}`).toBeGreaterThan(5)
  return after
}

test('opening at the fit slides the rail in and the pages shrink beside it, frame by frame', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    const { before, after, frames, detail } = await toggleRead(page)
    test.info().annotations.push({ type: 'frames', description: detail })
    const moved = afterClick(frames, detail)
    expect(Math.abs(before.offset), detail).toBeLessThanOrEqual(0.5)
    expect(Math.abs(after.offset - RAIL_PX), detail).toBeLessThanOrEqual(0.5)
    expectTravel(moved, before.offset, after.offset, detail)
    for (const f of moved) expect(f.rail, `no rail at ${Math.round(f.t)} ms: ${detail}`).not.toBeNull()
    expectFitEveryFrame(moved, before.gap, detail)
    expectScrollbarsKept(frames, detail)
    const last = present(moved[moved.length - 1])
    expect(Math.abs(last.p1.width - after.p1.width), detail).toBeLessThanOrEqual(0.5)
    expect(last.pct, detail).toBe(after.pct)
    expect(after.p1.width, detail).toBeLessThan(before.p1.width - 100)
  } finally {
    await ws.close()
  }
})

test('the landing moves page 1 by half a pixel at most and page 2 by two', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    const { frames, detail } = await toggleRead(page)
    const moved = afterClick(frames, detail)
    const last = moved.reduce((found, f, i) => (f.inline !== '' ? i : found), -1)
    expect(last, `the pane had no inline left during a move: ${detail}`).toBeGreaterThanOrEqual(0)
    const a = present(moved[last])
    const b = moved[last + 1]
    expect(b, `no frame after the landing: ${detail}`).toBeDefined()
    const next = present(b)
    const shift = (x: Box, y: Box) =>
      Math.max(Math.abs(x.left - y.left), Math.abs(x.top - y.top), Math.abs(x.left + x.width - y.left - y.width), Math.abs(x.top + x.height - y.top - y.height))
    const one = shift(a.p1, next.p1)
    const two = shift(a.p2, next.p2)
    test.info().annotations.push({
      type: 'landing',
      description: `page 1 moved ${one.toFixed(3)} px, page 2 ${two.toFixed(3)} px, at ${Math.round(next.t)} ms; page 1 ${JSON.stringify([a.p1, next.p1])}, page 2 ${JSON.stringify([a.p2, next.p2])}, the pane's offset ${offsetOf(a).toFixed(3)} then ${offsetOf(next).toFixed(3)}`,
    })
    // pdf.js rounds the fit's width down in CSS (`round(down, …)`), and a
    // floating-point error can take it one pixel below the old paper less the
    // rail, so each edge of the centred paper can shift half a CSS pixel (one
    // device pixel at 2x) at the landing. Predicting that would mean copying
    // the browser's rounding.
    expect(one, `page 1 moved at the landing: ${detail}`).toBeLessThanOrEqual(LANDING_PX)
    expect(two, `page 2 moved at the landing: ${detail}`).toBeLessThanOrEqual(2)
  } finally {
    await ws.close()
  }
})

test('closing at the fit slides the rail out and the pages grow back', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    const closed = await readRest(page)
    await clickIn(page, 'Thumbnails')
    await settle(page)
    const { before, after, frames, detail } = await toggleRead(page)
    test.info().annotations.push({ type: 'frames', description: detail })
    const moved = afterClick(frames, detail)
    expect(Math.abs(before.offset - RAIL_PX), detail).toBeLessThanOrEqual(0.5)
    expectTravel(moved, before.offset, after.offset, detail)
    expectFitEveryFrame(moved, before.gap, detail)
    expectScrollbarsKept(frames, detail)
    await expect(page.locator(SELECTORS.rail)).toHaveCount(0)
    expect(Math.abs(after.offset), detail).toBeLessThanOrEqual(0.5)
    expect(Math.abs(after.p1.width - closed.p1.width), detail).toBeLessThanOrEqual(0.5)
    expect(after.pct, detail).toBe(closed.pct)
  } finally {
    await ws.close()
  }
})

test('pdf.js draws page 1 once, after the landing', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    const { frames, detail } = await toggleRead(page, 2200)
    const moved = afterClick(frames, detail)
    const first = present(frames.filter((f) => f.t < 0).pop())
    const last = moved.reduce((found, f, i) => (f.inline !== '' ? i : found), -1)
    expect(last, `no move to land: ${detail}`).toBeGreaterThanOrEqual(0)
    const landed = present(moved[last + 1])
    for (const f of moved.slice(0, last + 1)) expect(f.canvas, `page 1 was drawn during the move, at ${Math.round(f.t)} ms: ${detail}`).toBe(first.canvas)
    const ids = [...new Set(moved.map((f) => f.canvas))]
    expect(ids, `page 1's canvas was swapped ${ids.length - 1} times: ${detail}`).toHaveLength(2)
    const swapped = present(moved.find((f) => f.canvas !== first.canvas))
    test.info().annotations.push({
      type: 'drawing',
      description: `${Math.round(swapped.t - landed.t)} ms from the landing (${Math.round(landed.t)} ms) to the swap of page 1's canvas`,
    })
    expect(swapped.t - landed.t, detail).toBeLessThan(1500)
  } finally {
    await ws.close()
  }
})

test('with a stepped zoom the pages keep their size and the pane travels', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await settle(page)
    const { before, after, frames, detail } = await toggleRead(page)
    test.info().annotations.push({ type: 'frames', description: detail })
    const moved = afterClick(frames, detail)
    expectTravel(moved, before.offset, after.offset, detail)
    expectScrollbarsKept(frames, detail)
    for (const f of moved) {
      expect(Math.abs(f.p1.width - before.p1.width), `page 1's size changed at ${Math.round(f.t)} ms: ${detail}`).toBeLessThanOrEqual(0.5)
      expect(f.pct, detail).toBe(before.pct)
    }
  } finally {
    await ws.close()
  }
})

test('a press during the move lands it, and the rail slides back from there', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    const closed = await readRest(page)
    await clickIn(page, 'Thumbnails')
    await settle(page)
    const open = await readRest(page)
    await clickIn(page, 'Thumbnails')
    await settle(page)
    await startFrames(page, 1100)
    await clickIn(page, 'Thumbnails', { name: 'Thumbnails', after: 100 })
    const { frames, clicks } = await readFrames(page)
    await settle(page)
    const rest = await readRest(page)
    const detail = `clicks ${JSON.stringify(clicks.map(Math.round))} frames ${detailOf(frames)}`
    test.info().annotations.push({ type: 'frames', description: detail })
    expect(clicks, detail).toHaveLength(2)
    const second = present(clicks[1])
    const during = frames.filter((f) => f.t >= 0 && f.t < second)
    expect(
      during.some((f) => 0.5 < offsetOf(f) && offsetOf(f) < RAIL_PX - 0.5),
      `the rail was not moving at the second click: ${detail}`,
    ).toBe(true)
    const next = frames.filter((f) => f.t > second)
    const first = present(next[0])
    expect(Math.abs(offsetOf(first) - open.offset), `the move did not land at the press: ${detail}`).toBeLessThanOrEqual(1)
    expect(Math.abs(first.p1.width - open.p1.width), `the pages are not the open fit at the press: ${detail}`).toBeLessThanOrEqual(1.5)
    expectTravel(next, open.offset, closed.offset, detail)
    await expect(page.locator(SELECTORS.rail)).toHaveCount(0)
    expect(Math.abs(rest.p1.width - closed.p1.width), detail).toBeLessThanOrEqual(0.5)
  } finally {
    await ws.close()
  }
})

test("a zoom step during the move lands it, and the step's tween runs from there", async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await clickIn(page, 'Thumbnails')
    await settle(page)
    const open = await readRest(page)
    await clickIn(page, 'Thumbnails')
    await settle(page)
    await startFrames(page, 1100)
    await clickIn(page, 'Thumbnails', { name: 'Zoom in', after: 100 })
    const { frames, clicks } = await readFrames(page)
    await settle(page)
    const rest = await readRest(page)
    const detail = `clicks ${JSON.stringify(clicks.map(Math.round))} frames ${detailOf(frames)}`
    test.info().annotations.push({ type: 'frames', description: detail })
    expect(clicks, detail).toHaveLength(2)
    const second = present(clicks[1])
    const during = frames.filter((f) => f.t >= 0 && f.t < second)
    expect(
      during.some((f) => 0.5 < offsetOf(f) && offsetOf(f) < RAIL_PX - 0.5),
      `the rail was not moving at the zoom step: ${detail}`,
    ).toBe(true)
    const next = frames.filter((f) => f.t > second)
    const first = present(next[0])
    expect(Math.abs(offsetOf(first) - open.offset), `the move did not land at the zoom step: ${detail}`).toBeLessThanOrEqual(1)
    expect(Math.abs(first.p1.width - open.p1.width), `the zoom's tween did not start from the open fit: ${detail}`).toBeLessThanOrEqual(1.5)
    expect(
      next.some((f) => f.anims > 0),
      `no zoom tween ran: ${detail}`,
    ).toBe(true)
    expect(rest.p1.width, detail).toBeGreaterThan(open.p1.width + 10)
    for (const f of next)
      expect(Math.abs(offsetOf(f) - open.offset), `the pane moved after the zoom step at ${Math.round(f.t)} ms: ${detail}`).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

test('under reduced motion the rail, the pane and the pages change in one frame', async () => {
  const ws = await openViewer(true)
  try {
    const { page } = ws
    const { before, after, frames, detail } = await toggleRead(page)
    const moved = afterClick(frames, detail)
    expect(after.p1.width, detail).toBeLessThan(before.p1.width - 100)
    for (const f of moved) {
      const t = Math.round(f.t)
      expect(Math.abs(offsetOf(f) - after.offset), `the pane is not at its end at ${t} ms: ${detail}`).toBeLessThanOrEqual(0.5)
      expect(f.rail, `no rail at ${t} ms: ${detail}`).not.toBeNull()
      expect(Math.abs(present(f.rail).left + present(f.rail).width - f.body - RAIL_PX), `the rail is not at its end at ${t} ms: ${detail}`).toBeLessThanOrEqual(
        0.5,
      )
      expect(Math.abs(f.p1.width - after.p1.width), `the pages are not at their end at ${t} ms: ${detail}`).toBeLessThanOrEqual(1)
    }
  } finally {
    await ws.close()
  }
})
