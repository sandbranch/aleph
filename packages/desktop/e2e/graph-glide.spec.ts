// The Graph glides after a switch (your report of 2026-12-25: "toggling
// options in the graph view options causes the graph to adjust in 3 or 4
// jumps, instead of with a smooth continuous transition").
//
// The layout runs on the GPU (lib/graph-layout.ts) and the nodes were drawn
// from it every frame, while the window's copy of the places, which the
// labels, the line names and the hover read, came back every 250 ms: the
// labels jumped to their nodes four times a second. Then the finish of
// today's forces moved every node in one frame: the run leaves a small
// graph packed to about half the spread the finish holds, and all its
// ticks fit in a frame's time. Now a read follows every frame that moved
// the places, the drawing shows the places a read carries as it lands (at
// once, while a read is late), and the drawing reaches the finish's places
// on a spring (lib/graph-glide.ts). Each frame is sampled after the page's
// own frame callbacks (a ResizeObserver runs after them): the places the
// labels are drawn at (`__graphNow().nodes`), and how many times the places
// the GPU draws from have changed (`placesDrawn`). From the first move after the
// switch to the last, no 50 ms pass without the places moving, the drawing
// and the labels move on the same frames, and past the run's first five
// frames no frame moves the middle node more than 15% of the graph's spread
// (the finish's frame moved it 87% of it; on the spring, 6%). The second
// case refuses the drawing its copy of the layout's places, as a GPU that
// can't draw into a float texture would, so the drawing takes the window's
// copy each frame instead, and glides the same.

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
}

/** Starts sampling every frame, after the page's own frame callbacks: the places the labels read, and the drawing's. */
async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const view = document.querySelector<
      HTMLElement & { __graphNow?: () => { settling: boolean; placesDrawn: number; nodes: Array<{ x: number; y: number }> } }
    >('.graph-view')
    const read = view?.__graphNow
    if (read === undefined) throw new Error('the graph is not built')
    const samples: Sample[] = []
    Reflect.set(window, '__samples', samples)
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;left:0;top:0;height:1px;width:1px;pointer-events:none'
    document.body.appendChild(probe)
    new ResizeObserver(() => {
      const now = read()
      samples.push({ at: performance.now(), places: now.nodes.flatMap((n) => [n.x, n.y]), drawn: now.placesDrawn, settling: now.settling })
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

/**
 * The motion a switch set off, from its first move to its last: the longest
 * time the places stood still within it, the frames that moved, the frames
 * on which only one of the drawing and the labels moved, and the largest
 * move of a frame, against the graph's spread, past the run's first five.
 */
function motion(samples: Sample[]): { frames: number; moved: number; stillMs: number; apart: number[]; lurch: number } {
  const changed = (i: number) => i > 0 && !same(samples[i]?.places ?? [], samples[i - 1]?.places ?? [])
  const moves = samples.map((_, i) => i).filter(changed)
  const first = moves[0] ?? 0
  const last = moves[moves.length - 1] ?? 0
  let stillMs = 0
  for (let k = 1; k < moves.length; k++) {
    stillMs = Math.max(stillMs, (samples[moves[k] ?? 0]?.at ?? 0) - (samples[moves[k - 1] ?? 0]?.at ?? 0))
  }
  const apart: number[] = []
  for (let i = first; i <= last; i++) {
    const drawnMoved = (samples[i]?.drawn ?? 0) !== (samples[i - 1]?.drawn ?? 0)
    if (drawnMoved !== changed(i)) apart.push(i - first)
  }
  let lurch = 0
  for (const i of moves.slice(5)) lurch = Math.max(lurch, stepOfSpread(samples[i - 1]?.places ?? [], samples[i]?.places ?? []))
  return { frames: last - first + 1, moved: moves.length, stillMs, apart, lurch }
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
    const said = `flip ${flip + 1}: ${m.moved} of ${m.frames} frames moved, still for ${m.stillMs.toFixed(1)} ms at most, apart on frames ${JSON.stringify(m.apart)}, a frame's largest move ${(100 * m.lurch).toFixed(1)}% of the spread`
    // A run and its finish: dozens of frames, not three or four jumps.
    expect(m.moved, said).toBeGreaterThan(20)
    expect(m.stillMs, said).toBeLessThan(50)
    expect(m.apart, said).toEqual([])
    expect(m.lurch, said).toBeLessThan(0.15)
  }
}

test('a switch flipped moves the nodes and their labels together on every frame until the graph rests', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await waitForSettled(page)
    await expectGlides(page)
  } finally {
    await ws.close()
  }
})

test('a GPU whose layout places the drawing cannot copy glides the same, the drawing taking the window’s copy', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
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
    await waitForSettled(page)
    await expectGlides(page)
    expect(await page.evaluate(() => Number(Reflect.get(window, '__refused')))).toBeGreaterThan(0)
  } finally {
    await ws.close()
  }
})
