// The Graph glides after a switch (your report of 2026-12-25: "toggling
// options in the graph view options causes the graph to adjust in 3 or 4
// jumps, instead of with a smooth continuous transition").
//
// A switch moves the whole graph: a run on the GPU (lib/graph-layout.ts),
// then a finish of today's forces. The labels, the line names and the hover
// read the window's copy of the places, which came back every 250 ms, so the
// labels jumped four times a second; the run's first frame took the graph
// most of the way to cosmos.gl's spread, about half the finish's, and the
// finish spread it again in one frame. Now the layout's places are a glide's
// targets (lib/graph-glide.ts) and the scene's places follow them on one
// critically damped spring from the switch to rest: the drawing and the
// labels both take the scene's places, on the same frame.
//
// Each frame is sampled after the page's own frame callbacks (a
// ResizeObserver runs after them): the places the labels are drawn at
// (`__graphNow().nodes`), and how many times the places the GPU draws from
// have changed (`placesDrawn`). From the first move after the switch to the
// last, what the design promises, whatever the machine's load:
//
// - The places move on every frame. The glide moves them each frame until
//   they land; a first read that differs from the places by a float's
//   rounding lands at once and leaves one frame still before the run's first
//   step is read (measured at 100 and 488 nodes). So at most `STILL_FRAMES`,
//   3 frames, go by without a move, 50 ms at 60 Hz (a frame is 16.7 ms).
//   Counted in frames, since a frame under load takes longer and the glide
//   moves on the frame's time. Before the fix the labels stood still for
//   250 to 267 ms, 15 frames, and 5 of 48 frames moved.
// - The drawing and the labels move on the same frames, always: both draw
//   the scene's places, and no read stands between them.
// - No frame moves the middle node more than `LURCH_MOST`, 12% of the
//   graph's spread (the nodes' mean distance from their centre), per 16.7 ms
//   of the frame's time. A critically damped spring's top speed across a
//   gap G is G × rate ÷ e, its rate 4.74 ÷ 0.4 s: 7.3% of the gap a frame.
//   A switch takes a node about 1.1 times the graph's spread (measured), so
//   8% of the spread a frame, measured 5.6 to 8.0% at 26, 100 and 488 nodes;
//   12% leaves room for the spread itself changing as the graph draws in.
//   Before the fix the run's first frame moved it 79% (26 nodes) to 112%
//   (488), and the finish's 46 to 87%.
//
// The third case: what a switch shows fades in over `base`, 180 ms (motion
// rule 4), from where it stands; before, a tag and its label appeared whole
// in one frame. The labels' ink is read on the canvas above the GPU's.
//
// The second case runs under reduced motion, where the run's places land as
// they come, no glide, and refuses the drawing its copy of the layout's
// places, as a GPU that can't draw into a float texture would: the drawing
// then takes the scene's places each frame, so it and the labels still move
// on the same frames, whatever the load.

import { expect, test, type Page } from '@playwright/test'
import { waitForGraph, waitForSettled } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-09-30 Wed 09:00]')
const id = (n: number) => `ab100000-0000-4000-a000-${String(n).padStart(12, '0')}`
const TAGS = ['fern', 'moss', 'reed', 'sedge']
const N = 26
let rows = ''
for (let i = 1; i <= N; i++) {
  const link = i % 3 === 0 ? '' : ` [[id:${id((i % N) + 1)}][Pebble ${(i % N) + 1}]]`
  const tag = i % 4 === 0 ? '' : `  :${TAGS[i % TAGS.length] ?? ''}:`
  rows += `*** Pebble ${i}${link}${tag}\n${drawer(id(i))}`
}
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}${rows}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}${TAGS.map((t) => `*** ${t}\n`).join('')}`

interface Sample {
  at: number
  places: number[]
  drawn: number
  settling: boolean
  /** Each tag's label: its most opaque pixel on the canvas the labels are drawn on, 0 to 255; -1 while the tag is hidden. */
  inks: number[]
}

/** Starts sampling every frame, after the page's own frame callbacks: the places the labels read, the drawing's, and the tags' labels' ink. */
async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface Node {
      x: number
      y: number
      kind: string
      hidden: boolean
      label: { left: number; top: number; px: number }
    }
    const view = document.querySelector<HTMLElement & { __graphNow?: () => { settling: boolean; placesDrawn: number; nodes: Node[] } }>('.graph-view')
    const read = view?.__graphNow
    const ctx = document.querySelector<HTMLCanvasElement>('.graph-canvas')?.getContext('2d')
    if (read === undefined || !ctx) throw new Error('the graph is not built')
    const dpr = window.devicePixelRatio || 1
    const inkOf = (n: Node): number => {
      if (n.hidden) return -1
      const { left, top, px } = n.label
      const d = ctx.getImageData(Math.round(left * dpr), Math.round(top * dpr), Math.round(40 * dpr), Math.round(1.4 * px * dpr)).data
      let most = 0
      for (let k = 3; k < d.length; k += 4) most = Math.max(most, d[k] ?? 0)
      return most
    }
    const samples: Sample[] = []
    Reflect.set(window, '__samples', samples)
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;left:0;top:0;height:1px;width:1px;pointer-events:none'
    document.body.appendChild(probe)
    new ResizeObserver(() => {
      const now = read()
      const inks = now.nodes.filter((n) => n.kind === 'tag').map(inkOf)
      samples.push({ at: performance.now(), places: now.nodes.flatMap((n) => [n.x, n.y]), drawn: now.placesDrawn, settling: now.settling, inks })
    }).observe(probe)
    let wide = false
    const tick = () => {
      if (Reflect.get(window, '__sampling') !== true) return
      wide = !wide
      probe.style.width = wide ? '2px' : '1px'
      requestAnimationFrame(tick)
    }
    Reflect.set(window, '__sampling', true)
    requestAnimationFrame(tick)
  })
}

async function stopSampling(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    Reflect.set(window, '__sampling', false)
    return Reflect.get(window, '__samples') as Sample[]
  })
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, k) => v === b[k])

/** A frame's move against the graph's size: the middle node's step over the nodes' mean distance from their centre. */
function stepOfSpread(was: number[], now: number[]): number {
  const n = now.length / 2
  const steps: number[] = []
  let cx = 0
  let cy = 0
  for (let i = 0; i < n; i++) {
    steps.push(Math.hypot((now[2 * i] ?? 0) - (was[2 * i] ?? 0), (now[2 * i + 1] ?? 0) - (was[2 * i + 1] ?? 0)))
    cx += (now[2 * i] ?? 0) / n
    cy += (now[2 * i + 1] ?? 0) / n
  }
  let spread = 0
  for (let i = 0; i < n; i++) spread += Math.hypot((now[2 * i] ?? 0) - cx, (now[2 * i + 1] ?? 0) - cy) / n
  steps.sort((a, b) => a - b)
  return (steps[Math.floor(n / 2)] ?? 0) / Math.max(spread, 1)
}

/** A frame's time at 60 Hz, in ms. */
const FRAME_MS = 1000 / 60
/** Frames in a row that may pass without a move inside the motion (module comment). */
const STILL_FRAMES = 3
/** The most a frame may move the middle node, per `FRAME_MS` of its time, as a share of the graph's spread (module comment). */
const LURCH_MOST = 0.12

/**
 * The motion a switch set off, from its first move to its last: the frames
 * that moved, the most frames in a row and the longest time the places
 * stood still within it, the frames on which only one of the drawing and
 * the labels moved, and the largest move of a frame per `FRAME_MS` of its
 * time, against the graph's spread.
 */
function motion(samples: Sample[]): { frames: number; moved: number; stillFrames: number; stillMs: number; apart: number[]; lurch: number } {
  const changed = (i: number) => i > 0 && !same(samples[i]?.places ?? [], samples[i - 1]?.places ?? [])
  const moves = samples.map((_, i) => i).filter(changed)
  const first = moves[0] ?? 0
  const last = moves[moves.length - 1] ?? 0
  let stillFrames = 0
  let stillMs = 0
  for (let k = 1; k < moves.length; k++) {
    stillFrames = Math.max(stillFrames, (moves[k] ?? 0) - (moves[k - 1] ?? 0) - 1)
    stillMs = Math.max(stillMs, (samples[moves[k] ?? 0]?.at ?? 0) - (samples[moves[k - 1] ?? 0]?.at ?? 0))
  }
  const apart: number[] = []
  for (let i = first; i <= last; i++) {
    const drawnMoved = (samples[i]?.drawn ?? 0) !== (samples[i - 1]?.drawn ?? 0)
    if (drawnMoved !== changed(i)) apart.push(i - first)
  }
  let lurch = 0
  for (const i of moves) {
    const ms = Math.max((samples[i]?.at ?? 0) - (samples[i - 1]?.at ?? 0), FRAME_MS)
    lurch = Math.max(lurch, (stepOfSpread(samples[i - 1]?.places ?? [], samples[i]?.places ?? []) * FRAME_MS) / ms)
  }
  return { frames: last - first + 1, moved: moves.length, stillFrames, stillMs, apart, lurch }
}

/** The first layout at rest: no node moving, and no movement under way (its glide's tail moves less than `waitForSettled` sees). */
async function atRest(page: Page): Promise<void> {
  await waitForSettled(page)
  const settling = () =>
    page.evaluate(() => document.querySelector<HTMLElement & { __graphNow?: () => { settling: boolean } }>('.graph-view')?.__graphNow?.().settling ?? true)
  await expect.poll(settling, { timeout: 15_000 }).toBe(false)
}

/** Show tags, flipped, and the frames until the layout rests. */
async function flipShowTags(page: Page): Promise<Sample[]> {
  await startSampling(page)
  await page.locator('.graph-control-row', { hasText: 'Show tags' }).click()
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, '__samples') as Sample[]).some((s) => s.settling)), { timeout: 5_000 }).toBe(true)
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, '__samples') as Sample[]).at(-1)?.settling ?? true), { timeout: 15_000 }).toBe(false)
  return stopSampling(page)
}

async function expectGlides(page: Page): Promise<void> {
  for (let flip = 0; flip < 2; flip++) {
    const m = motion(await flipShowTags(page))
    const said = `flip ${flip + 1}: ${m.moved} of ${m.frames} frames moved, still for ${m.stillFrames} frames (${m.stillMs.toFixed(1)} ms) at most, apart on frames ${JSON.stringify(m.apart)}, a frame's largest move ${(100 * m.lurch).toFixed(1)}% of the spread`
    // A run and its finish: dozens of frames, not three or four jumps.
    expect(m.moved, said).toBeGreaterThan(20)
    expect(m.stillFrames, said).toBeLessThanOrEqual(STILL_FRAMES)
    expect(m.apart, said).toEqual([])
    expect(m.lurch, said).toBeLessThan(LURCH_MOST)
  }
}

test('a switch flipped moves the nodes and their labels together on every frame until the graph rests', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await atRest(page)
    await expectGlides(page)
  } finally {
    await ws.close()
  }
})

test('under reduced motion, on a GPU whose layout places the drawing cannot copy, the run lands with its labels on every frame', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // The layer's copy needs float targets: refused to it alone, before the Graph's first layout asks.
    await page.evaluate(() => {
      const own = WebGL2RenderingContext.prototype.getExtension
      Reflect.set(window, '__refused', 0)
      WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string) {
        const ext: unknown = own.call(this, name)
        if (name === 'EXT_color_buffer_float' && (new Error('who asks').stack ?? '').includes('makeLayoutCopy')) {
          Reflect.set(window, '__refused', Number(Reflect.get(window, '__refused')) + 1)
          return null
        }
        return ext
      } as typeof own
    })
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await atRest(page)
    for (let flip = 0; flip < 2; flip++) {
      const m = motion(await flipShowTags(page))
      const said = `flip ${flip + 1}: ${m.moved} of ${m.frames} frames moved, apart on frames ${JSON.stringify(m.apart)}`
      expect(m.moved, said).toBeGreaterThan(0)
      expect(m.apart, said).toEqual([])
    }
    expect(await page.evaluate(() => Number(Reflect.get(window, '__refused')))).toBeGreaterThan(0)
  } finally {
    await ws.close()
  }
})

test('the tags a switch shows fade in with their labels, where they appeared whole in a frame', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await atRest(page)
    const inks = (await flipShowTags(page)).map((sample) => sample.inks)
    // Each tag's label: the frames from its first ink to its full ink. A fade
    // of 180 ms spans several frames, however long a frame takes; a label
    // that appears whole has its full ink on its first frame.
    const tags = inks[0]?.length ?? 0
    expect(tags).toBeGreaterThan(0)
    for (let t = 0; t < tags; t++) {
      const ink = inks.map((row) => row[t] ?? -1)
      const first = ink.findIndex((a) => a > 0)
      const full = ink.findIndex((a) => a >= 250)
      const said = `tag ${t}: ${JSON.stringify(ink.filter((a) => a >= 0).slice(0, 14))}`
      expect(first, said).toBeGreaterThan(-1)
      expect(Number(ink[first]), said).toBeLessThan(200)
      expect(full - first, said).toBeGreaterThanOrEqual(2)
      for (let k = first + 1; k <= full; k++) expect(Number(ink[k]), said).toBeGreaterThanOrEqual(Number(ink[k - 1]) - 8)
    }
  } finally {
    await ws.close()
  }
})
