// The PDF viewer's zoom step eases the pages over `base` round the point under
// the zoom (design-system D94 and D130, motion rule 2; U4 drift 9, Step 25b).
//
// pdf.js lays the new scale out at once, so the pages' boxes are read in every
// painted frame, just before paint, with the tween's transform in them. The
// point under the zoom is a place on one page's paper (a fraction across it
// and down it) taken before the gesture, and it must be drawn at the same
// client point in every frame. Every size expected is read at rest.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { pdfOf, waitForText } from './pdf-fixture.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const PAPER = 'u4d00000-0000-4000-a000-000000000001'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** [[file:assets/paper.pdf][paper.pdf]]
${drawer(PAPER)}`

/** The length of `--motion-base`. */
const BASE_MS = 180
/** `--ease-out`. */
const EASE_OUT = 'cubic-bezier(0.16, 0.84, 0.28, 1)'
/** How far the point under the zoom may be drawn from where it was. */
const HOLD_PX = 1

interface Box {
  left: number
  top: number
  width: number
  height: number
}

interface Point {
  x: number
  y: number
}

interface Frame {
  /** Milliseconds from the gesture's event; negative before it. */
  t: number
  /** `performance.now()` when it was read. */
  at: number
  /** The document timeline's time, the frame's own. */
  timeline: number
  /** The page the point is on, its paper's box as drawn. */
  page: Box
  /** Where that page point is drawn. */
  anchor: Point
  /** The animations running on `.pdfViewer`. */
  anims: Array<{ duration: number; easing: string }>
  /** The percentage in the toolbar. */
  pct: string
  scrollTop: number
  /** An id for page 1's canvas, which changes when pdf.js swaps it. */
  canvas: number
  /** That canvas's drawing width (its attribute). */
  canvasPx: number
  /** Page 1's paper width in CSS px, its transform left out. */
  paperCss: number
}

interface Read {
  pressAt: number
  frames: Array<Omit<Frame, 't'>>
}

/** What a click finds, before the viewer handles it. */
interface Click {
  at: number
  /** The tween running on `.pdfViewer`, if one is: its time, the scale it starts at, and the paper's height it ends at. */
  tween: { currentTime: number; startTime: number; scale: number; height: number } | null
  /** The pane's middle then, and where it falls in the followed page's paper, as fractions of its box. */
  middle: Point & { fx: number; fy: number }
}

declare global {
  interface Window {
    /** The place under the zoom, taken before the gesture: a page, and fractions of its paper. */
    zoomAnchor?: { pageNumber: number; fx: number; fy: number }
    /** The frames `startFrames` is reading. */
    zoomFrames?: Promise<Read>
    /** What each click since `noteClicks` found. */
    zoomClicks?: Click[]
  }
}

const SELECTORS = {
  pane: '.pdf-viewer-pane',
  viewer: '.pdf-viewer-pane .pdfViewer',
  pct: '.zoom-controls-value',
  page1: '.pdf-viewer-pane .page[data-page-number="1"]',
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

/** Scrolls the pane so that page 2's top stands a quarter of the pane's height above the pane's middle, so the middle falls in page 2. */
async function scrollToPageTwo(page: Page): Promise<void> {
  await page.evaluate((sel) => {
    const pane = document.querySelector<HTMLElement>(sel.pane)
    const two = document.querySelector<HTMLElement>('.pdf-viewer-pane .page[data-page-number="2"]')
    if (!pane || !two) throw new Error('no pane or page')
    const box = pane.getBoundingClientRect()
    const middle = box.top + pane.clientHeight / 2
    pane.scrollTop += two.getBoundingClientRect().top - (middle - pane.clientHeight / 4)
  }, SELECTORS)
  await settle(page)
}

/** Waits for the zoom's tween to end and pdf.js to draw. */
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(700)
}

/** The pane's middle, in client coordinates, the scrollbar left out. */
function paneCentre(page: Page): Promise<Point> {
  return page.evaluate((sel) => {
    const pane = document.querySelector<HTMLElement>(sel.pane)
    if (!pane) throw new Error('no pane')
    const r = pane.getBoundingClientRect()
    return { x: r.left + pane.clientWidth / 2, y: r.top + pane.clientHeight / 2 }
  }, SELECTORS)
}

/** A point inside the pane, off its middle, for a pinch. */
async function pointerPoint(page: Page): Promise<Point> {
  const c = await paneCentre(page)
  return { x: c.x + 160, y: c.y - 40 }
}

/**
 * Reads every painted frame for `ms`, just before paint, with the page point
 * under `at` followed through them: a 1 px probe changes width on every
 * animation frame, and a ResizeObserver made last reads the pages when it sees
 * the change. Times count from the next `gesture` event, noted by a capture
 * listener on the window.
 */
async function startFrames(page: Page, gesture: 'click' | 'keydown' | 'wheel', at: Point, ms = 700): Promise<void> {
  await page.evaluate(
    ([sel, gesture, at, ms]) => {
      // The page's paper in client coordinates, a transform of an ancestor in it.
      const paper = (el: HTMLElement): Box => {
        const r = el.getBoundingClientRect()
        const k = el.offsetWidth === 0 ? 1 : r.width / el.offsetWidth
        return { left: r.left + el.clientLeft * k, top: r.top + el.clientTop * k, width: el.clientWidth * k, height: el.clientHeight * k }
      }
      const pages = [...document.querySelectorAll<HTMLElement>(`${sel.viewer} > .page`)]
      const hit = pages.find((p) => paper(p).top + paper(p).height > at.y) ?? pages[pages.length - 1]
      if (hit === undefined) throw new Error('no page')
      const box = paper(hit)
      window.zoomAnchor = { pageNumber: Number(hit.dataset['pageNumber']), fx: (at.x - box.left) / box.width, fy: (at.y - box.top) / box.height }
      const anchor = window.zoomAnchor
      const ids = new WeakMap<object, number>()
      let made = 0
      const idOf = (el: object): number => {
        const known = ids.get(el)
        if (known !== undefined) return known
        made += 1
        ids.set(el, made)
        return made
      }
      window.zoomFrames = new Promise((resolve) => {
        const frames: Read['frames'] = []
        let pressAt = Infinity
        // A modifier going down on its own is not the gesture.
        const note = (e: Event) => {
          if (e instanceof KeyboardEvent && (e.key === 'Meta' || e.key === 'Control')) return
          pressAt = performance.now()
          window.removeEventListener(gesture, note, true)
        }
        window.addEventListener(gesture, note, true)
        const start = performance.now()
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          const el = document.querySelector<HTMLElement>(`${sel.viewer} > .page[data-page-number="${anchor.pageNumber}"]`)
          const viewer = document.querySelector<HTMLElement>(sel.viewer)
          const pane = document.querySelector<HTMLElement>(sel.pane)
          const canvas = document.querySelector<HTMLCanvasElement>(`${sel.page1} canvas`)
          const one = document.querySelector<HTMLElement>(sel.page1)
          if (el && viewer && pane && canvas && one) {
            const b = paper(el)
            frames.push({
              at: now,
              timeline: Number(document.timeline.currentTime),
              page: b,
              anchor: { x: b.left + anchor.fx * b.width, y: b.top + anchor.fy * b.height },
              anims: viewer.getAnimations().map((a) => {
                const timing = a.effect?.getTiming()
                return { duration: Number(timing?.duration ?? 0), easing: timing?.easing ?? '' }
              }),
              pct: document.querySelector(sel.pct)?.textContent.trim() ?? '',
              scrollTop: pane.scrollTop,
              canvas: idOf(canvas),
              canvasPx: canvas.width,
              paperCss: one.clientWidth,
            })
          }
          if (now - start > ms) {
            ro.disconnect()
            probe.remove()
            resolve({ pressAt, frames })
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
    [SELECTORS, gesture, at, ms] as const,
  )
  // A few frames in place before the gesture.
  await page.waitForTimeout(80)
}

async function readFrames(page: Page): Promise<Frame[]> {
  const read = await page.evaluate(() => window.zoomFrames)
  if (read === undefined) throw new Error('no frames were read')
  return read.frames.map((f) => ({ t: f.at - read.pressAt, ...f }))
}

const round = (n: number) => Math.round(n * 10) / 10
const detailOf = (frames: Frame[]) =>
  JSON.stringify(
    frames.map((f) => [
      Math.round(f.t),
      round(f.page.width),
      round(f.page.height),
      round(f.anchor.x),
      round(f.anchor.y),
      f.anims.length,
      f.pct,
      Math.round(f.scrollTop),
    ]),
  )

/** What a gesture left in the frames: the page's box before it and at rest, and the frames from it on. */
function split(frames: Frame[]): { before: Frame; rest: Frame; after: Frame[]; detail: string } {
  const detail = detailOf(frames)
  const before = frames.filter((f) => f.t < 0).pop()
  expect(before, `no frame before the gesture: ${detail}`).toBeDefined()
  const after = frames.filter((f) => f.t >= 0)
  expect(after.length, `no frame after the gesture: ${detail}`).toBeGreaterThan(5)
  return { before: present(before), rest: present(after[after.length - 1]), after, detail }
}

/** The page point under the zoom is drawn where it was, in every frame. */
function expectHeld(after: Frame[], at: Point, detail: string): void {
  for (const f of after) {
    expect(Math.abs(f.anchor.x - at.x), `x at ${Math.round(f.t)} ms (want ${round(at.x)}): ${detail}`).toBeLessThanOrEqual(HOLD_PX)
    expect(Math.abs(f.anchor.y - at.y), `y at ${Math.round(f.t)} ms (want ${round(at.y)}): ${detail}`).toBeLessThanOrEqual(HOLD_PX)
  }
}

/**
 * The tween a step made: the page starts at the size it had, in the first
 * frame after the gesture, and reaches the size at rest over several frames
 * between the two, never going back, with one animation of `base` on
 * `.pdfViewer`, and no jump when it ends.
 */
function expectEased(frames: Frame[], dim: 'width' | 'height' = 'height'): ReturnType<typeof split> {
  const s = split(frames)
  const first = present(s.after[0])
  const from = s.before.page[dim]
  const to = s.rest.page[dim]
  expect(Math.abs(to - from), `the step changed nothing: ${s.detail}`).toBeGreaterThan(10)
  expect(Math.abs(first.page[dim] - from), `the first frame jumped: ${s.detail}`).toBeLessThanOrEqual(1)
  const between = s.after.filter((f) => Math.min(from, to) + 2 < f.page[dim] && f.page[dim] < Math.max(from, to) - 2)
  expect(between.length, `fewer than 5 frames between the sizes: ${s.detail}`).toBeGreaterThanOrEqual(5)
  // It moves one way.
  const sign = Math.sign(to - from)
  for (let i = 1; i < s.after.length; i++) {
    const step = (present(s.after[i]).page[dim] - present(s.after[i - 1]).page[dim]) * sign
    expect(step, `the page went back at ${Math.round(present(s.after[i]).t)} ms: ${s.detail}`).toBeGreaterThanOrEqual(-0.5)
  }
  const running = s.after.filter((f) => f.anims.length > 0)
  expect(running.length, `no animation on .pdfViewer: ${s.detail}`).toBeGreaterThan(0)
  for (const f of running) {
    expect(
      f.anims.map((a) => [a.duration, a.easing]),
      s.detail,
    ).toEqual([[BASE_MS, EASE_OUT]])
  }
  // The frame after the tween's last is the size at rest.
  const ended = s.after.find((f) => f.anims.length === 0 && f.t > present(running[0]).t)
  expect(ended, `the animation never ended: ${s.detail}`).toBeDefined()
  expect(Math.abs(present(ended).page[dim] - to), `the end jumped: ${s.detail}`).toBeLessThanOrEqual(0.5)
  return s
}

/** The toolbar's percentage is a number. */
const percent = (f: Frame) => Number.parseInt(f.pct, 10)

for (const [name, button, key, grows] of [
  ['Zoom in by the button', 'Zoom in', null, true],
  ['Zoom out by the button', 'Zoom out', null, false],
  ['Cmd+= by the key', null, 'Meta+=', true],
  ['Cmd+- by the key', null, 'Meta+-', false],
] as const) {
  test(`${name} eases the page over base and holds the pane's middle`, async () => {
    const ws = await openViewer(false)
    try {
      const { page } = ws
      await scrollToPageTwo(page)
      const at = await paneCentre(page)
      await startFrames(page, button === null ? 'keydown' : 'click', at)
      if (button === null) await page.keyboard.press(key)
      else await page.getByRole('button', { name: button }).click()
      const frames = await readFrames(page)
      const s = expectEased(frames)
      expect(s.rest.page.height > s.before.page.height, s.detail).toBe(grows)
      expect(percent(s.rest) > percent(s.before), s.detail).toBe(grows)
      expectHeld(s.after, at, s.detail)
    } finally {
      await ws.close()
    }
  })
}

test('Cmd+0 eases back to the fit', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await scrollToPageTwo(page)
    const fit = (await readBoxAt(page)).width
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await settle(page)
    const at = await paneCentre(page)
    await startFrames(page, 'keydown', at)
    await page.keyboard.press('Meta+0')
    const s = expectEased(await readFrames(page), 'width')
    expect(Math.abs(s.rest.page.width - fit), `the fit was ${fit}: ${s.detail}`).toBeLessThanOrEqual(1)
    expect(s.before.page.width, s.detail).toBeGreaterThan(fit + 10)
    expectHeld(s.after, at, s.detail)
  } finally {
    await ws.close()
  }
})

/** Page 2's paper box now. */
function readBoxAt(page: Page): Promise<Box> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.pdf-viewer-pane .page[data-page-number="2"]')
    if (!el) throw new Error('no page')
    const r = el.getBoundingClientRect()
    return { left: r.left + el.clientLeft, top: r.top + el.clientTop, width: el.clientWidth, height: el.clientHeight }
  })
}

/**
 * Notes, at each click from now on and before the viewer handles it, the tween
 * running on `.pdfViewer`: what it has reached is where the pages are.
 */
async function noteClicks(page: Page): Promise<void> {
  await page.evaluate((sel) => {
    const clicks: Click[] = []
    window.zoomClicks = clicks
    window.addEventListener(
      'click',
      () => {
        const pane = document.querySelector<HTMLElement>(sel.pane)
        const viewer = document.querySelector<HTMLElement>(sel.viewer)
        const el = viewer?.querySelector<HTMLElement>(`:scope > .page[data-page-number="${String(window.zoomAnchor?.pageNumber)}"]`)
        if (!pane || !viewer || !el) throw new Error('no pane or page')
        const anim = viewer.getAnimations()[0]
        const effect = anim?.effect
        const from = effect instanceof KeyframeEffect ? effect.getKeyframes()[0]?.['transform'] : undefined
        const scale = /scale\(([^)]+)\)/.exec(String(from))?.[1]
        const r = el.getBoundingClientRect()
        const k = r.width / el.offsetWidth
        const p = pane.getBoundingClientRect()
        const middle = { x: p.left + pane.clientWidth / 2, y: p.top + pane.clientHeight / 2 }
        clicks.push({
          at: performance.now(),
          tween:
            anim === undefined || scale === undefined
              ? null
              : {
                  currentTime: Number(anim.currentTime),
                  startTime: Number(anim.startTime),
                  scale: Number(scale),
                  height: parseFloat(getComputedStyle(el).height),
                },
          middle: {
            ...middle,
            fx: (middle.x - r.left - el.clientLeft * k) / (el.clientWidth * k),
            fy: (middle.y - r.top - el.clientTop * k) / (el.clientHeight * k),
          },
        })
      },
      { capture: true },
    )
  }, SELECTORS)
}

/** `--ease-out`'s progress at the fraction `x` of its duration. */
function easeOut(x: number): number {
  const [x1, y1, x2, y2] = [0.16, 0.84, 0.28, 1]
  const bezier = (u: number, a: number, b: number) => 3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u ** 2 * b + u ** 3
  let low = 0
  let high = 1
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2
    if (bezier(mid, x1, x2) < x) low = mid
    else high = mid
  }
  return bezier(low, y1, y2)
}

/** The paper's height `ms` into a tween that starts `scale` times its end `height`. */
const heightAt = (tween: { scale: number; height: number }, ms: number) =>
  tween.height * (tween.scale + (1 - tween.scale) * easeOut(Math.min(1, Math.max(0, ms / BASE_MS))))

test('a second step during the first starts from where the pages are', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await scrollToPageTwo(page)
    const at = await paneCentre(page)
    await startFrames(page, 'click', at, 900)
    await noteClicks(page)
    // Both clicks are made in the page, the second timed from the first tween's start, so it lands while that tween runs whatever the Mac's load.
    await page.evaluate(async () => {
      const zoomIn = document.querySelector<HTMLElement>('.zoom-controls-btn[aria-label="Zoom in"]')
      if (!zoomIn) throw new Error('no Zoom in button')
      zoomIn.click()
      await document.querySelector('.pdf-viewer-pane .pdfViewer')?.getAnimations()[0]?.ready
      setTimeout(() => {
        zoomIn.click()
      }, 30)
    })
    const s = split(await readFrames(page))
    const clicks = await page.evaluate(() => window.zoomClicks ?? [])
    const detail = `clicks ${JSON.stringify(clicks)} frames ${s.detail}`
    expect(clicks, detail).toHaveLength(2)
    const second = present(clicks[1])
    const tween = present(second.tween)
    expect(tween.currentTime, `the second click did not come during the first tween: ${detail}`).toBeGreaterThan(0)
    expect(tween.currentTime, `the second click did not come during the first tween: ${detail}`).toBeLessThan(BASE_MS)
    // Both tweens are read on one clock. At the click the first had the pages at
    // `from`; the second leaves from there at that same time, so every frame
    // after it is the second curve at the frame's own time, and none is behind
    // where the first would have been.
    const from = heightAt(tween, tween.currentTime)
    const t0 = tween.startTime + tween.currentTime
    const rest = s.rest.page.height
    const next = s.after.findIndex((f) => f.at > second.at)
    expect(next, detail).toBeGreaterThanOrEqual(0)
    for (const f of s.after.slice(next)) {
      const due = from + (rest - from) * easeOut(Math.min(1, Math.max(0, (f.timeline - t0) / BASE_MS)))
      expect(
        Math.abs(f.page.height - due),
        `at ${Math.round(f.t)} ms the page is ${round(f.page.height)}, the second step is due at ${round(due)}: ${detail}`,
      ).toBeLessThanOrEqual(1)
      expect(f.page.height, `behind the first tween at ${Math.round(f.t)} ms: ${detail}`).toBeGreaterThanOrEqual(
        heightAt(tween, f.timeline - tween.startTime) - 1,
      )
    }
    const first = present(s.after[next])
    test.info().annotations.push({
      type: 'second step',
      description: `first tween ${round(tween.currentTime)} ms in (${round(from)} px) at the click; first frame after it ${round(first.timeline - t0)} ms on the clock later, drawn at ${round(first.page.height)} px; the first tween would have been at ${round(heightAt(tween, first.timeline - tween.startTime))} px`,
    })
    // And move on toward the second step's size, never going back.
    for (let i = 1; i < s.after.length; i++) {
      const step = present(s.after[i]).page.height - present(s.after[i - 1]).page.height
      expect(step, `the page went back at ${Math.round(present(s.after[i]).t)} ms: ${detail}`).toBeGreaterThanOrEqual(-0.5)
    }
    const between = s.after.slice(next).filter((f) => from + 2 < f.page.height && f.page.height < rest - 2)
    expect(between.length, `no tween from there: ${detail}`).toBeGreaterThanOrEqual(3)
    // Both steps were made: the percentage is the second's.
    expect(percent(s.rest), detail).toBeGreaterThan(percent(s.before) * 1.15)
    // Each step holds the point under the pane's middle as it was at its click:
    // the first step widens the pages past the pane, whose horizontal scrollbar
    // then takes some of its height, so the second click finds the middle higher.
    expectHeld(s.after.slice(0, next), at, detail)
    const { x, y, fx, fy } = second.middle
    const followed = s.after.slice(next).map((f) => ({ ...f, anchor: { x: f.page.left + fx * f.page.width, y: f.page.top + fy * f.page.height } }))
    expectHeld(followed, { x, y }, detail)
  } finally {
    await ws.close()
  }
})

/** What three clicks in one task, on Zoom in, found and made. */
interface Burst {
  /** Page 1's paper height after each click. */
  heights: number[]
  /** When each tween was made. */
  made: number[]
  /** The first tween: the scale it starts at, the paper's height it ends at, and, once it has one, its start time. */
  first: { scale: number; height: number; startTime: number }
}

test('a step before the first tween has started waits for it, and the steps meanwhile are made as one', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await scrollToPageTwo(page)
    const at = await paneCentre(page)
    await startFrames(page, 'click', at, 900)
    await noteClicks(page)
    const burst = await page.evaluate(async (sel): Promise<Burst> => {
      const zoomIn = document.querySelector<HTMLElement>('.zoom-controls-btn[aria-label="Zoom in"]')
      const viewer = document.querySelector<HTMLElement>(sel.viewer)
      const one = document.querySelector<HTMLElement>(sel.page1)
      if (!zoomIn || !viewer || !one) throw new Error('no button or page')
      const made: number[] = []
      const animate = viewer.animate.bind(viewer)
      viewer.animate = (frames, options) => {
        made.push(performance.now())
        return animate(frames, options)
      }
      const heights: number[] = []
      zoomIn.click()
      heights.push(one.clientHeight)
      const anim = viewer.getAnimations()[0]
      const effect = anim?.effect
      if (!anim || !(effect instanceof KeyframeEffect)) throw new Error('no tween')
      const scale = Number(/scale\(([^)]+)\)/.exec(String(effect.getKeyframes()[0]?.['transform']))?.[1])
      const el = viewer.querySelector<HTMLElement>(`:scope > .page[data-page-number="${String(window.zoomAnchor?.pageNumber)}"]`)
      if (!el) throw new Error('no page')
      const height = parseFloat(getComputedStyle(el).height)
      // Its start time, read once it has one, before anything can end it; none for a tween a click ended at once.
      const started = anim.ready.then(
        () => Number(anim.startTime),
        () => -1,
      )
      zoomIn.click()
      heights.push(one.clientHeight)
      zoomIn.click()
      heights.push(one.clientHeight)
      return { heights, made, first: { scale, height, startTime: await started } }
    }, SELECTORS)
    const s = split(await readFrames(page))
    const clicks = await page.evaluate(() => window.zoomClicks ?? [])
    const detail = `burst ${JSON.stringify(burst)} clicks ${JSON.stringify(clicks)} frames ${s.detail}`
    // The second and third clicks changed nothing until the first tween had started.
    expect(burst.heights[1], detail).toBe(burst.heights[0])
    expect(burst.heights[2], detail).toBe(burst.heights[0])
    expect(burst.made, `the two steps were not made as one: ${detail}`).toHaveLength(2)
    // Three steps were made in all.
    expect(percent(s.rest), detail).toBeGreaterThan(percent(s.before) * 1.3)
    // The pages only grow, and are never behind the first tween.
    for (let i = 1; i < s.after.length; i++) {
      const step = present(s.after[i]).page.height - present(s.after[i - 1]).page.height
      expect(step, `the page went back at ${Math.round(present(s.after[i]).t)} ms: ${detail}`).toBeGreaterThanOrEqual(-0.5)
    }
    for (const f of s.after.filter((f) => f.timeline > burst.first.startTime)) {
      expect(f.page.height, `behind the first tween at ${Math.round(f.t)} ms: ${detail}`).toBeGreaterThanOrEqual(
        heightAt(burst.first, f.timeline - burst.first.startTime) - 1,
      )
    }
    // From the moment the held steps are made, the point under the latest click's middle holds.
    const { x, y } = present(clicks[2]).middle
    const after = s.after.filter((f) => f.at > present(burst.made[1]))
    const origin = present(after[0]).page
    const fx = (x - origin.left) / origin.width
    const fy = (y - origin.top) / origin.height
    expectHeld(
      after.map((f) => ({ ...f, anchor: { x: f.page.left + fx * f.page.width, y: f.page.top + fy * f.page.height } })),
      { x, y },
      detail,
    )
  } finally {
    await ws.close()
  }
})

test('a pinch notch eases the pages round the pointer', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await scrollToPageTwo(page)
    const at = await pointerPoint(page)
    await startFrames(page, 'wheel', at)
    await page.evaluate(({ x, y }) => {
      const pane = document.querySelector('.pdf-viewer-pane')
      if (!pane) throw new Error('no pane')
      pane.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -30, clientX: x, clientY: y, bubbles: true, cancelable: true }))
    }, at)
    const s = expectEased(await readFrames(page))
    expect(s.rest.page.height, s.detail).toBeGreaterThan(s.before.page.height)
    expectHeld(s.after, at, s.detail)
  } finally {
    await ws.close()
  }
})

test("a step at the end of the document holds the pane's middle", async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('.pdf-viewer-pane')
      if (!pane) throw new Error('no pane')
      pane.scrollTop = pane.scrollHeight
    })
    await settle(page)
    const at = await paneCentre(page)
    await startFrames(page, 'click', at)
    await page.getByRole('button', { name: 'Zoom in' }).click()
    const s = expectEased(await readFrames(page))
    expectHeld(s.after, at, s.detail)
  } finally {
    await ws.close()
  }
})

test('under reduced motion a step lands in one frame, the middle held', async () => {
  const ws = await openViewer(true)
  try {
    const { page } = ws
    await scrollToPageTwo(page)
    const at = await paneCentre(page)
    await startFrames(page, 'click', at)
    await page.getByRole('button', { name: 'Zoom in' }).click()
    const s = split(await readFrames(page))
    const first = present(s.after[0])
    expect(Math.abs(first.page.height - s.rest.page.height), `the first frame is not the new size: ${s.detail}`).toBeLessThanOrEqual(0.5)
    expect(s.rest.page.height, s.detail).toBeGreaterThan(s.before.page.height + 10)
    for (const f of s.after) expect(f.anims, `an animation at ${Math.round(f.t)} ms: ${s.detail}`).toHaveLength(0)
    expectHeld(s.after, at, s.detail)
  } finally {
    await ws.close()
  }
})

test('pdf.js draws the page once for a step, and it ends sharp', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await scrollToPageTwo(page)
    const at = await paneCentre(page)
    await startFrames(page, 'click', at, 1700)
    await page.getByRole('button', { name: 'Zoom in' }).click()
    const s = split(await readFrames(page))
    const ids = [...new Set(s.after.map((f) => f.canvas))]
    expect(ids, `page 1's canvas was swapped ${ids.length - 1} times: ${s.detail}`).toHaveLength(1 + 1)
    const swapped = present(s.after.find((f) => f.canvas !== present(s.before).canvas))
    test.info().annotations.push({ type: 'soft time', description: `${Math.round(swapped.t)} ms from the click to the swap of page 1's canvas` })
    expect(swapped.t, s.detail).toBeLessThan(1500)
    const dpr = await page.evaluate(() => window.devicePixelRatio)
    for (const [when, f] of [
      ['before', s.before],
      ['after', s.rest],
    ] as const) {
      expect(Math.abs(f.canvasPx - f.paperCss * dpr), `${when}: canvas ${f.canvasPx} px for a paper of ${f.paperCss} css px at ${dpr}x`).toBeLessThanOrEqual(2)
    }
    // The gaps between the frames of the tween, from the first after the click; none without a tween.
    const lastRunning = s.after.reduce((found, f, i) => (f.anims.length > 0 ? i : found), 0)
    const gaps = s.after.slice(1, lastRunning + 1).map((f, i) => f.t - present(s.after[i]).t)
    test.info().annotations.push({ type: 'frame gaps', description: `${gaps.map(Math.round).join(', ')} ms between the frames of the tween` })
  } finally {
    await ws.close()
  }
})
