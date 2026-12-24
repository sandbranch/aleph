// The Graph's settings panel is frosted from the first frame of its opening
// (TASKS.md, Graph, 01a200e2; a recording of 2026-11-22: the dots showed
// sharp behind the panel's rows, and the blur landed 283 ms later). Then an
// opacity on the whole view, for its first build's fade, kept its glass
// from the scene, and the panel drew a flat frost of its own through every
// fade. Since the first build fades the canvases alone (backlog 74), the
// live glass frosts the scene through every fade, as the Map's panels'
// does, and the flat frost, 3.4 levels off the live one in the dark theme,
// read as the frost arriving after the section (your recording of
// 2026-12-07); it went.
//
// Read from pixels with every animation paused in the fade: the panel's
// rows hidden, so what shows inside its box is the glass alone, and how
// much it varies from pixel to pixel says whether the scene's dots come
// through sharp. Measured on 2026-11-22 before the first fix: 0.9 to 1.4
// inside a fade, 0.00 at rest, 1.9 with no filter at all. The scene under
// the panel is checked to be there, so a pass is never an empty canvas.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { waitForGraph, zoomTo } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-11-22 Sun 09:00]'
const { drawer } = madeAt(STAMP)
const id = (n: number) => `gg000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const N = 400
let rows = ''
for (let i = 1; i <= N; i++) {
  const a = (i % N) + 1
  const b = ((i * 7) % N) + 1
  rows += `*** Node ${i} [[id:${id(a)}][Node ${a}]] [[id:${id(b)}][Node ${b}]]\n${drawer(id(i))}`
}
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}${rows}`

/** How much a screenshot varies: the mean step, over every channel, between each pixel and the one to its left. */
async function grain(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = canvas.getContext('2d')
    if (g === null) throw new Error('no 2d context')
    g.drawImage(bitmap, 0, 0)
    const d = g.getImageData(0, 0, bitmap.width, bitmap.height).data
    let sum = 0
    let n = 0
    for (let y = 0; y < bitmap.height; y++) {
      for (let x = 1; x < bitmap.width; x++) {
        const i = (y * bitmap.width + x) * 4
        for (let c = 0; c < 3; c++) sum += Math.abs((d[i + c] ?? 0) - (d[i + c - 4] ?? 0))
        n++
      }
    }
    return sum / n
  }, png.toString('base64'))
}

const probeCss = (page: Page, text: string) => page.evaluate((text) => {
  let el = document.getElementById('glass-probe')
  if (el === null) { el = document.createElement('style'); el.id = 'glass-probe'; document.head.appendChild(el) }
  el.textContent = text
}, text)

/** Waits for the view's fade, or the graph's first build's, and pauses every animation `at` ms into it. */
async function pauseInFade(page: Page, which: 'view' | 'first build', at = 100): Promise<void> {
  await page.waitForFunction((which) => document.getAnimations().some((a) => {
    const e = a.effect as KeyframeEffect | null
    return which === 'view'
      ? e?.pseudoElement === '::view-transition-group(main-view)'
      : (a as CSSAnimation).animationName === 'aleph-fade-in' && (e?.target as Element | null)?.classList.contains('graph-canvas') === true
  }), which, { polling: 'raf', timeout: 15_000 })
  await page.evaluate((at) => {
    for (const a of document.getAnimations()) {
      // A scroll-driven animation keeps no time to set.
      if (!(a.timeline instanceof DocumentTimeline)) continue
      a.pause()
      a.currentTime = at
    }
  }, at)
}

/** The panel's glass, its rows hidden, and the scene under it with the panel gone. */
async function panel(page: Page): Promise<{ glass: number; scene: number }> {
  const box = present((await page.locator('.graph-controls').boundingBox()))
  const clip = { x: box.x + 8, y: box.y + 8, width: box.width - 16, height: Math.min(box.height - 16, 200) }
  await probeCss(page, '.graph-controls > * { visibility: hidden !important; }')
  await page.waitForTimeout(50)
  const glass = await grain(page, await page.screenshot({ clip }))
  await probeCss(page, '.graph-controls { visibility: hidden !important; }')
  await page.waitForTimeout(50)
  const scene = await grain(page, await page.screenshot({ clip }))
  await probeCss(page, '')
  return { glass, scene }
}

const resume = (page: Page) => page.evaluate(() => { for (const a of document.getAnimations()) if (a.timeline instanceof DocumentTimeline) a.play() })
const sidebar = (page: Page, label: string) => page.locator('.sidebar-item-label', { hasText: label }).first()

for (const theme of ['light', 'dark'] as const) {
  test(`the graph's panel is frosted from the first frame of each opening, in the ${theme} theme`, async () => {
    const ws = await launchWith(ORG)
    const { page } = ws
    try {
      await gotoSection(page, 'Notebook')
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await page.waitForTimeout(300)

      // The first open: the first build fades in. The layout runs on while
      // the fades are paused, so the scene spreads under the panel.
      await sidebar(page, 'Graph').click()
      await pauseInFade(page, 'first build')
      await waitForGraph(page)
      await page.waitForTimeout(2000)
      const first = await panel(page)
      await resume(page)
      await page.waitForTimeout(1500)

      // At rest: the live glass, the reference.
      const rest = await panel(page)
      const box = await page.locator('.graph-controls').boundingBox()
      if (box === null) throw new Error('no panel')
      const clip = { x: box.x + 8, y: box.y + 8, width: box.width - 16, height: Math.min(box.height - 16, 200) }
      // The panel's rows hidden, and the Notebook's reference counts, the one
      // text that crosses the panel's box on the way out: since they read in
      // the muted ink (#1807), their frosted figures alone varied 0.33 where
      // the frost over the dots reads 0.14 (backlog #1996).
      const glassOnly = '.graph-controls > *, .block-reference-count { visibility: hidden !important; }'
      await probeCss(page, glassOnly)
      await page.waitForTimeout(50)
      const restShot = await page.screenshot({ clip })

      // Out of the graph, then back into the kept scene, every 20 ms: the
      // view's fade pictures the panel each way. Its rows are hidden before
      // the old picture is fixed, so only the glass is read.
      const series = async (to: string) => {
        await sidebar(page, to).click()
        await pauseInFade(page, 'view', 0)
        const steps: Array<{ at: number; glass: number; fromRest: number }> = []
        for (let at = 0; at <= 260; at += 20) {
          await page.evaluate((at) => {
            for (const a of document.getAnimations()) if (a.timeline instanceof DocumentTimeline) a.currentTime = at
          }, at)
          await page.waitForTimeout(50)
          const shot = await page.screenshot({ clip })
          steps.push({ at, glass: +(await grain(page, shot)).toFixed(3), fromRest: +(await difference(page, shot, restShot)).toFixed(2) })
        }
        await resume(page)
        await page.waitForTimeout(800)
        return steps
      }
      const out = await series('Notebook')
      const into = await series('Graph')
      await probeCss(page, glassOnly)
      await page.waitForTimeout(800)
      const after = await difference(page, await page.screenshot({ clip }), restShot)
      await probeCss(page, '')

      const report = JSON.stringify({ first, rest, out, into, after })
      if (process.env.GLASS_REPORT) console.log(theme, report)
      expect(rest.scene, `the scene reaches under the panel: ${report}`).toBeGreaterThan(1)
      expect(first.scene, report).toBeGreaterThan(0.5)
      expect(rest.glass, report).toBeLessThan(0.1)
      expect(first.glass, report).toBeLessThan(0.3)
      // Every step of both ways the glass, never the dots: under 0.15
      // (measured 0.14 at most; the dots sharp read 0.9 to 1.4).
      for (const step of [...out, ...into]) expect(step.glass, report).toBeLessThan(0.15)
      // Into the graph, once its picture is mostly in, the panel is the
      // frost it rests on: nothing for the fade's end to change. Measured
      // 0.4 levels off, 1.3 on alternate samples in the dark theme; the
      // flat frost it drew was 3.4 off there, a step as the fade ended.
      for (const step of into.filter((s) => s.at >= 140)) expect(step.fromRest, report).toBeLessThan(2)
      expect(after, report).toBeLessThan(0.5)
    } finally {
      await ws.close()
    }
  })
}

/** The mean step, over every channel, between two screenshots of one size, pixel by pixel. */
async function difference(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(async ([a64, b64]) => {
    const read = async (b64: string) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const g = canvas.getContext('2d')
      if (g === null) throw new Error('no 2d context')
      g.drawImage(bitmap, 0, 0)
      return g.getImageData(0, 0, bitmap.width, bitmap.height).data
    }
    const [da, db] = [await read(a64), await read(b64)]
    let sum = 0
    let n = 0
    for (let i = 0; i < da.length; i += 4) {
      for (let c = 0; c < 3; c++) sum += Math.abs((da[i + c] ?? 0) - (db[i + c] ?? 0))
      n++
    }
    return sum / n
  }, [a.toString('base64'), b.toString('base64')] as const)
}

// The top bar and the sidebar frost what lies behind them. While a view's
// fade carries a full-window view in or out, the main column is a picture
// cut at both bars (D45), so behind them the live window shows the view's
// backdrop alone: a flat colour, and the bars took the graph's look only as
// the fade ended, into the graph, or at once on the way out (backlog 74,
// your recording: 250 to 283 ms late). The backdrop holds the view's frame,
// the Graph's and the Map's alike (`BackdropMirror`), frosted with the
// glass's own filter under the bars alone: the glass frosts nothing over a
// fading backdrop, and an unfrosted copy showed sharp behind both bars on
// every way out, the Map's included (your recordings of 2026-12-07). Read
// from pixels: each bar at the fade's last frame into the view and at its
// first out of it, against the bar over the view at rest, and every step of
// the way out. Measured before the fix: 9 to 11 levels off in both themes,
// the bars over the Notebook's ground. The sidebar's native material can't
// show in a hidden window; the web glass over it can.

/** Opens the Graph, close in, with the scene under both bars. */
async function openGraph(page: Page): Promise<void> {
  await sidebar(page, 'Graph').click()
  await waitForGraph(page)
  await page.waitForTimeout(3000)
  const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  await page.mouse.move(view.width / 2, view.height / 2)
  await zoomTo(page, 2.5)
  // The pointer off the scene, where the sidebar's clicks leave it: a node
  // under it dims the rest.
  await sidebar(page, 'Graph').hover()
  await page.waitForTimeout(800)
}

type MapHandle = HTMLElement & { __map: { loaded(): boolean; jumpTo(o: object): void; addSource(id: string, s: object): void; addLayer(l: object): void; once(e: string, f: () => void): void; triggerRepaint(): void } }

/** Opens the Map, offline, with a grid of lines drawn on it: the built-in world is a plain ground at this size, which would hide a sharp copy. */
async function openMap(page: Page): Promise<void> {
  await gotoSection(page, 'Map')
  await page.waitForFunction(() => document.querySelector<MapHandle>('.map-canvas')?.__map.loaded() === true, undefined, { timeout: 20_000 })
  await page.locator('.map-ask').getByRole('button', { name: 'Keep it offline' }).click()
  await page.evaluate(async () => {
    const canvas = document.querySelector<MapHandle>('.map-canvas')
    if (canvas === null) throw new Error('no map')
    const map = canvas.__map
    const lines: object[] = []
    for (let k = -40; k <= 40; k++) {
      lines.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[k * 0.25, -10], [k * 0.25, 10]] } })
      lines.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[-10, k * 0.25], [10, k * 0.25]] } })
    }
    map.addSource('glass-grid', { type: 'geojson', data: { type: 'FeatureCollection', features: lines } })
    map.addLayer({ id: 'glass-grid', type: 'line', source: 'glass-grid', paint: { 'line-color': '#c0392b', 'line-width': 2 } })
    map.jumpTo({ center: [0, 0], zoom: 7 })
    await new Promise<void>((done) => { map.once('idle', done); map.triggerRepaint() })
  })
  await sidebar(page, 'Map').hover()
  await page.waitForTimeout(800)
}

for (const [label, open] of [['Graph', openGraph], ['Map', openMap]] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`the bars frost the ${label} from the first frame of a fade into it and out of it, and every step of the way out, in the ${theme} theme`, async () => {
      const ws = await launchWith(ORG, label === 'Map' ? { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } } : undefined)
      const { page } = ws
      try {
        await gotoSection(page, 'Notebook')
        await page.evaluate((t) => {
          document.documentElement.setAttribute('data-theme', t)
        }, theme)
        await open(page)

        const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
        const side = await page.locator('aside.sidebar').boundingBox()
        if (side === null) throw new Error('no sidebar')
        const band = await page.evaluate(() => document.querySelector('.main-titlebar')?.getBoundingClientRect().bottom ?? 0)
        const edge = Math.ceil(side.x + side.width)
        // The top bar past its buttons, short of the panel; the sidebar's
        // lower half, which holds no rows.
        const regions = {
          top: { x: edge + 8, y: 2, width: view.width - edge - 300, height: Math.floor(band) - 4 },
          side: { x: 8, y: Math.floor(view.height / 2), width: Math.floor(side.width) - 16, height: Math.floor(view.height / 2) - 60 },
        }
        const shoot = async () => ({ top: await page.screenshot({ clip: regions.top }), side: await page.screenshot({ clip: regions.side }) })
        const pause = async (at: number) => {
          await pauseInFade(page, 'view', at)
          await page.waitForTimeout(50)
        }

        const rest = await shoot()
        await sidebar(page, 'Notebook').click()
        await pause(1)
        const out = await shoot()
        const leaving: Array<{ top: Buffer; side: Buffer }> = []
        for (const at of [20, 60, 100, 140, 180, 220, 260]) {
          await page.evaluate((at) => {
            for (const a of document.getAnimations()) if (a.timeline instanceof DocumentTimeline) a.currentTime = at
          }, at)
          await page.waitForTimeout(50)
          leaving.push(await shoot())
        }
        await resume(page)
        await page.waitForTimeout(1200)
        const notebook = await shoot()
        await sidebar(page, label).click()
        await pause(279)
        const into = await shoot()
        await resume(page)

        const report: Record<string, unknown> = {}
        const bars: Record<string, { scene: number; out: number; into: number }> = {}
        for (const bar of ['top', 'side'] as const) {
          bars[bar] = {
            scene: await difference(page, notebook[bar], rest[bar]),
            out: await difference(page, out[bar], rest[bar]),
            into: await difference(page, into[bar], rest[bar]),
          }
          // Each step out: its grain, and how far it stands from where the
          // fade ends, against how far the bar at rest stood.
          const restGrain = await grain(page, rest[bar])
          const start = await difference(page, rest[bar], notebook[bar])
          const steps: Array<{ grain: number; fromEnd: number }> = []
          for (const shot of leaving) steps.push({ grain: +(await grain(page, shot[bar])).toFixed(2), fromEnd: +(await difference(page, shot[bar], notebook[bar])).toFixed(2) })
          report[bar] = { ...bars[bar], restGrain: +restGrain.toFixed(2), start: +start.toFixed(2), steps }
        }
        const text = JSON.stringify(report)
        if (process.env.GLASS_REPORT) console.log(label, theme, text)
        for (const bar of ['top', 'side'] as const) {
          const r = report[bar] as { scene: number; out: number; into: number; restGrain: number; start: number; steps: Array<{ grain: number; fromEnd: number }> }
          expect(r.scene, `the ${label} shows under the ${bar} bar: ${text}`).toBeGreaterThan(3)
          // The bar over the view's own frame, against the bar over the
          // view at rest: a small part of what the view shows there (the
          // copy's blur against the glass's), where before the fix it was
          // the whole of it, 9 to 12 levels on a scene of 10 to 12. Measured:
          // 1.5 to 2.8 levels on the Graph, a quarter of its scene at most;
          // 0.9 to 5.2 on the Map's grid, a scene of 15 to 35.
          expect(r.out, text).toBeLessThan(r.scene * 0.3)
          expect(r.into, text).toBeLessThan(r.scene * 0.3)
          for (const step of r.steps) {
            // Never sharper than its glass at rest: your recordings showed
            // the view sharp behind the bars as it left.
            expect(step.grain, `the ${bar} bar shows the ${label} sharp as it leaves: ${text}`).toBeLessThan(r.restGrain * 1.5 + 0.05)
            // Never further from where the fade ends than where it began:
            // a step past the rest look is a flash. The band's tint going
            // before the frost under it read so (your recordings of
            // 2026-12-07): measured at 20 ms, 11.5 to 12.5 levels from the
            // end against 10.5 at rest on the Graph, 21 to 24 against 15 to
            // 18 on the Map; now 6.6 to 13 against those.
            expect(step.fromEnd, `the ${bar} bar flashes as the ${label} leaves: ${text}`).toBeLessThan(r.start + 0.75)
          }
        }
      } finally {
        await ws.close()
      }
    })
  }
}
