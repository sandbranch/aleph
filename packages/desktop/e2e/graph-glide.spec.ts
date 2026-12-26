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
// The last cases (#2084): what a switch hides fades out over `quick`, 120 ms,
// its rings and lines read on the GPU's canvas and its labels above it; before,
// they were gone on the switch's frame. On its way out a node is drawn and
// nothing else: with the fade slowed to four seconds, the pointer over one
// lights nothing and a click selects nothing. Turned back on mid-fade, it comes back
// from the opacity it had reached.
//
// The fourth case: one movement (#2066). The run on the GPU held a small
// graph to about half the spread the finish holds it at, so a switch drew
// the graph in, nearly stopped while the run's last steps cooled, and spread
// it out again in the finish: smooth on every frame, and two moves to the
// eye. Now the run's repulsion grows as the graph shrinks
// (`repulsionBySize`, lib/graph-tuning.ts) and a gliding run takes up to 12
// steps a frame (lib/graph-layout.ts). Through each flip, from its first
// move to its last:
//
// - The spread (the blocks' mean distance from their centre; a tag isn't
//   always shown) goes one way. What it travels back, its total travel less
//   its net change, halved, is at most `TURN_MOST`, 10% of the spread it
//   started at. Before, showing the tags drew it in and spread it out 25% of
//   its start (hiding them, 3%); after, 2.5% at most.
// - The movement doesn't stop and start again. The middle node's move a
//   frame (`stepOfSpread`, per 16.7 ms, over three frames), once past 1% of
//   the spread, never falls under `DIP_LEAST`, a quarter of its peak so far,
//   and then climbs back over half of it. Before, it fell to 1% of its peak
//   on both flips (the run's tail cooling) before the finish moved the graph
//   again; after, it falls to 58% at the least.
// - It lasts at most `MOTION_FRAMES_MOST`, 90 frames: the run's data loads in
//   about 8, its 185 steps take 16 at 12 a frame, and the glide lands the
//   finish's places in about 50 more (0.85 s to come within 0.05 world
//   units). Before, 103 and 104 frames; after, 71 and 72. A loaded machine
//   gives a run fewer steps a frame, and the glide's 0.85 s fewer frames.
//
// The second case runs under reduced motion, where the run's places land as
// they come, no glide, and refuses the drawing its copy of the layout's
// places, as a GPU that can't draw into a float texture would: the drawing
// then takes the scene's places each frame, so it and the labels still move
// on the same frames, whatever the load.

import { expect, test, type Page } from '@playwright/test'
import { graphScene, waitForGraph, waitForSettled } from './graph.js'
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

/** What the spread may travel back through a flip, as a share of where it started (module comment). */
const TURN_MOST = 0.1
/** The least the speed may fall to, against its peak so far, and pick up again (module comment). */
const DIP_LEAST = 0.25
/** A flip's frames from its first move to its last, at most (module comment). */
const MOTION_FRAMES_MOST = 90

/**
 * One movement, through a flip (module comment): how far the blocks' spread
 * travelled back against its net change, as a share of where it started;
 * the deepest the middle node's move a frame fell, against its peak so far,
 * before it climbed back over half that peak (1 where it never did); and the
 * frames from the first move to the last.
 */
function oneMovement(samples: Sample[], blocks: number[]): { turn: number; dip: number; frames: number } {
  const spreadOf = (places: number[]) => {
    let cx = 0
    let cy = 0
    for (const i of blocks) {
      cx += (places[2 * i] ?? 0) / blocks.length
      cy += (places[2 * i + 1] ?? 0) / blocks.length
    }
    let spread = 0
    for (const i of blocks) spread += Math.hypot((places[2 * i] ?? 0) - cx, (places[2 * i + 1] ?? 0) - cy) / blocks.length
    return spread
  }
  const moves = samples.map((_, i) => i).filter((i) => i > 0 && !same(samples[i]?.places ?? [], samples[i - 1]?.places ?? []))
  const first = moves[0] ?? 1
  const last = moves[moves.length - 1] ?? 1
  const spreads: number[] = []
  for (let i = first - 1; i <= last; i++) spreads.push(spreadOf(samples[i]?.places ?? []))
  let travel = 0
  for (let k = 1; k < spreads.length; k++) travel += Math.abs((spreads[k] ?? 0) - (spreads[k - 1] ?? 0))
  const start = spreads[0] ?? 1
  const turn = (travel - Math.abs((spreads[spreads.length - 1] ?? 0) - start)) / 2 / Math.max(start, 1)
  // The middle node's move a frame, per FRAME_MS of the frame's time, over three frames.
  const speed: number[] = []
  for (let i = first; i <= last; i++) {
    const ms = Math.max((samples[i]?.at ?? 0) - (samples[i - 1]?.at ?? 0), FRAME_MS)
    speed.push((stepOfSpread(samples[i - 1]?.places ?? [], samples[i]?.places ?? []) * FRAME_MS) / ms)
  }
  const smooth = speed.map((_, k) => ((speed[k - 1] ?? speed[k] ?? 0) + (speed[k] ?? 0) + (speed[k + 1] ?? speed[k] ?? 0)) / 3)
  // The deepest the speed fell, against its peak so far, at a frame after which it climbed back over half that peak.
  const later = smooth.map((_, k) => Math.max(0, ...smooth.slice(k + 1)))
  let peak = 0
  let dip = 1
  smooth.forEach((v, k) => {
    peak = Math.max(peak, v)
    if (peak >= 0.01 && (later[k] ?? 0) > peak / 2) dip = Math.min(dip, v / peak)
  })
  return { turn, dip, frames: last - first + 1 }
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

test('a switch flipped moves the graph in one movement: its spread goes one way, and it never stops to start again', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await atRest(page)
    const blocks = (await graphScene(page)).nodes.flatMap((n, i) => (n.kind === 'block' ? [i] : []))
    for (let flip = 0; flip < 2; flip++) {
      const m = oneMovement(await flipShowTags(page), blocks)
      const said = `flip ${flip + 1}: the spread travelled back ${(100 * m.turn).toFixed(1)}% of its start; the speed fell to ${(100 * m.dip).toFixed(0)}% of its peak before it picked up again; ${m.frames} frames`
      expect(m.turn, said).toBeLessThanOrEqual(TURN_MOST)
      expect(m.dip, said).toBeGreaterThanOrEqual(DIP_LEAST)
      expect(m.frames, said).toBeLessThanOrEqual(MOTION_FRAMES_MOST)
    }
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

interface FadeSample {
  at: number
  hidden: boolean
  /** Each tag's label, its most opaque pixel; its ring, the middle one of 16 points round it. 0 to 255. */
  labels: number[]
  rings: number[]
  /** The tags' lines: how opaque their dashes are, on average over the lines. */
  lines: number
}

/** Records, each frame, how opaque the tags' labels, rings and lines are on the two canvases, as they are about to be shown. */
async function recordFades(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface Node {
      id: string
      kind: string
      hidden: boolean
      sx: number
      sy: number
      sr: number
      label: { left: number; top: number; px: number; width: number }
    }
    interface Edge {
      source: string
      target: string
      kind: string
    }
    const view = document.querySelector<HTMLElement & { __graphNow?: () => { nodes: Node[]; edges: Edge[] } }>('.graph-view')
    const read = view?.__graphNow
    const above = document.querySelector<HTMLCanvasElement>('.graph-canvas')?.getContext('2d')
    const gl = document.querySelector<HTMLCanvasElement>('.graph-gl')?.getContext('webgl2')
    if (read === undefined || !above || !gl) throw new Error('the graph is not built')
    const dpr = window.devicePixelRatio || 1
    let pixels = new Uint8Array(0)
    // The GPU's canvas keeps its picture until the frame is shown.
    const readGpu = () => {
      const { drawingBufferWidth: w, drawingBufferHeight: h } = gl
      if (pixels.length !== 4 * w * h) pixels = new Uint8Array(4 * w * h)
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      return (x: number, y: number) => pixels[4 * ((h - 1 - Math.round(y * dpr)) * w + Math.round(x * dpr)) + 3] ?? 0
    }
    const middle = (of: number[]) => [...of].sort((a, b) => a - b)[Math.floor(of.length / 2)] ?? 0
    const samples: FadeSample[] = []
    Reflect.set(window, '__fades', samples)
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;left:0;top:0;height:1px;width:1px;pointer-events:none'
    document.body.appendChild(probe)
    new ResizeObserver(() => {
      const { nodes, edges } = read()
      const tags = nodes.filter((n) => n.kind === 'tag')
      const labels = tags.map(({ label }) => {
        const { data } = above.getImageData(
          Math.round(label.left * dpr),
          Math.round(label.top * dpr),
          Math.ceil(label.width * dpr),
          Math.ceil(1.2 * label.px * dpr),
        )
        let most = 0
        for (let k = 3; k < data.length; k += 4) most = Math.max(most, data[k] ?? 0)
        return most
      })
      const drawn = readGpu()
      const rings = tags.map((n) =>
        middle(Array.from({ length: 16 }, (_, k) => drawn(n.sx + n.sr * Math.cos((k * Math.PI) / 8), n.sy + n.sr * Math.sin((k * Math.PI) / 8)))),
      )
      const byId = new Map(nodes.map((n) => [n.id, n]))
      const lines = edges
        .filter((e) => e.kind === 'supertag')
        .flatMap((e) => {
          const a = byId.get(e.source)
          const b = byId.get(e.target)
          if (a === undefined || b === undefined) return []
          // Along the bent line's middle third (`GRAPH_BEND`, 0.1), its dashes the upper quarter.
          const along = Array.from({ length: 48 }, (_, k) => {
            const t = 0.35 + (0.3 * k) / 47
            const off = 0.4 * t * (1 - t)
            return drawn(a.sx + (b.sx - a.sx) * t - (b.sy - a.sy) * off, a.sy + (b.sy - a.sy) * t + (b.sx - a.sx) * off)
          })
          return [along.sort((p, q) => p - q)[36] ?? 0]
        })
      samples.push({
        at: performance.now(),
        hidden: tags.every((n) => n.hidden),
        labels,
        rings,
        lines: lines.reduce((p, q) => p + q, 0) / Math.max(1, lines.length),
      })
    }).observe(probe)
    let wide = false
    const tick = () => {
      wide = !wide
      probe.style.width = wide ? '2px' : '1px'
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

const fadesSeen = (page: Page) => page.evaluate(() => Reflect.get(window, '__fades') as FadeSample[])
const showTags = (page: Page) => page.locator('.graph-control-row', { hasText: 'Show tags' })

/** The Graph open with its tags shown, at rest. */
async function openWithTags(page: Page): Promise<void> {
  await gotoSection(page, 'Graph')
  await waitForGraph(page)
  await atRest(page)
  await flipShowTags(page)
  await atRest(page)
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`the tags a switch hides fade out with their lines and labels, where they went in a frame (reduced motion: ${reducedMotion})`, async () => {
    const ws = await launchWith(ORG)
    const { page } = ws
    try {
      await page.emulateMedia({ reducedMotion })
      await openWithTags(page)
      await recordFades(page)
      await showTags(page).click()
      await expect.poll(async () => (await fadesSeen(page)).filter((s) => s.hidden).length, { timeout: 10_000 }).toBeGreaterThan(30)
      const samples = await fadesSeen(page)
      const gone = samples.findIndex((s) => s.hidden)
      const before = samples[gone - 1]
      const after = samples.slice(gone)
      const rows: Array<[string, (s: FadeSample) => number]> = [
        ...(before?.labels ?? []).map((_, t): [string, (s: FadeSample) => number] => [`label ${t}`, (s) => s.labels[t] ?? 0]),
        ...(before?.rings ?? []).map((_, t): [string, (s: FadeSample) => number] => [`ring ${t}`, (s) => s.rings[t] ?? 0]),
        ['lines', (s) => s.lines],
      ]
      // A label with no room at this zoom isn't drawn; the rings and the lines always are.
      const labelled = rows.filter(([name, of]) => name.startsWith('label') && before !== undefined && of(before) > 60)
      expect(labelled.length).toBeGreaterThan(0)
      for (const [name, of] of rows) {
        // The GPU's canvas is read on frames it draws: at rest before the switch it draws none, and the switch's frame is still whole.
        const whole = Math.max(...[before, after[0]].map((s) => (s === undefined ? 0 : of(s))))
        if (name.startsWith('label') && whole <= 60) continue
        const said = `${name}: ${whole.toFixed(0)}, then ${JSON.stringify(after.slice(0, 14).map((s) => [Math.round(s.at - (after[0]?.at ?? 0)), Math.round(of(s))]))}`
        expect(whole, said).toBeGreaterThan(60)
        // Partly drawn for frames after the switch: neither whole nor gone.
        const partly = after.slice(0, 14).filter((s) => of(s) > 0.02 * whole && of(s) < 0.9 * whole).length
        expect(partly, said).toBeGreaterThanOrEqual(2)
      }
    } finally {
      await ws.close()
    }
  })
}

test('the lines of the tags a switch shows fade in with them, where they came whole in a frame', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await atRest(page)
    await recordFades(page)
    await showTags(page).click()
    await expect.poll(async () => (await fadesSeen(page)).filter((s) => !s.hidden).length, { timeout: 10_000 }).toBeGreaterThan(30)
    const lines = (await fadesSeen(page)).filter((s) => !s.hidden).map((s) => s.lines)
    const said = JSON.stringify(lines.slice(0, 20).map(Math.round))
    // Against the eighth frame, before the glide has brought more of them into the window: they came whole on the first.
    expect(lines[7] ?? 0, said).toBeGreaterThan(20)
    expect(lines[0] ?? 0, said).toBeLessThan(0.5 * (lines[7] ?? 0))
  } finally {
    await ws.close()
  }
})

/** `quick` made long enough for a pointer to reach what is on its way out. The Graph reads its tokens again when the root's style changes. */
const slowQuick = (page: Page, ms: number) =>
  page.evaluate((to) => {
    document.documentElement.style.setProperty('--motion-quick', `${to}ms`)
  }, ms)

test('a tag on its way out is drawn and takes no pointer, and turned back on it comes back from where it was', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await openWithTags(page)
    await slowQuick(page, 4_000)
    await recordFades(page)
    const at = await page.locator('.graph-canvas').boundingBox()
    if (at === null) throw new Error('the graph has no canvas')
    const spot = async () => {
      const scene = await graphScene(page)
      // A tag no block stands over, clear of the card.
      const clear = scene.nodes.filter(
        (n) => n.kind === 'tag' && n.sx < at.width - 420 && scene.nodes.every((o) => o === n || Math.hypot(o.sx - n.sx, o.sy - n.sy) > n.sr + o.sr + 4),
      )
      const tag = clear[0]
      if (tag === undefined) throw new Error('no tag stands clear')
      return { tag, x: at.x + tag.sx, y: at.y + tag.sy }
    }
    // Shown, the pointer finds it.
    const shown = await spot()
    await page.mouse.move(shown.x, shown.y)
    await expect.poll(async () => (await graphScene(page)).hovered).toBe(shown.tag.id)
    await page.mouse.move(at.x + 5, at.y + at.height - 5)
    await expect.poll(async () => (await graphScene(page)).dim).toBe(0)

    const order = (await graphScene(page)).nodes.filter((n) => n.kind === 'tag').map((n) => n.id)
    await showTags(page).click()
    await expect.poll(async () => (await fadesSeen(page)).at(-1)?.hidden).toBe(true)
    const { tag, x, y } = await spot()
    await page.mouse.move(x, y)
    await page.mouse.click(x, y)
    // The hover's delay, and a click's wait for a second one.
    await page.waitForTimeout(350)
    const scene = await graphScene(page)
    const t = order.indexOf(tag.id)
    const ring = (await fadesSeen(page)).at(-1)?.rings[t] ?? 0
    expect(ring, 'still drawn').toBeGreaterThan(0)
    expect(scene.hovered).not.toBe(tag.id)
    expect(scene.nodes.filter((n) => n.kind === 'tag' && (n.lit || n.raised))).toEqual([])
    await expect(page.locator('.graph-tooltip')).toHaveCount(0)

    // Turned back on: from the opacity it had, never down to nothing and never whole at once.
    const from = (await fadesSeen(page)).length
    await showTags(page).click()
    await expect.poll(async () => (await fadesSeen(page)).slice(from).filter((s) => !s.hidden).length).toBeGreaterThan(20)
    const samples = (await fadesSeen(page)).slice(from)
    const back = samples.findIndex((s) => !s.hidden)
    const was = samples[back - 1]?.rings[t] ?? 0
    const rings = samples.slice(back).map((s) => s.rings[t] ?? 0)
    const said = `${was}, then ${JSON.stringify(rings.slice(0, 20))}`
    expect(Math.abs((rings[0] ?? 0) - was), said).toBeLessThan(40)
    expect(Math.max(...rings), said).toBeGreaterThan(200)
  } finally {
    await ws.close()
  }
})
