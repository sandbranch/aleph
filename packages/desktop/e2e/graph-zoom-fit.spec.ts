// Zoom to fit glides to the fit the way a local graph's camera frames itself
// (`frameStep`, graph-view/focus.ts), where it jumped in one frame (U4 item H,
// design-system D120). Each painted frame's camera is read after layout, just
// before paint, with the sampler of tab-frames.ts: a 1 px probe resized on
// every animation frame and a ResizeObserver made last.

import { expect, test, type Page } from '@playwright/test'
import { present } from '@aleph/shared'
import { graphNode, graphScene, waitForSettled, worldPositions, zoomTo } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-12-23 Wed 09:00]')
const id = (n: number) => `f7000000-0000-4000-a000-00000000000${n}`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Orchard plan
${drawer(id(1))}*** Pear trees [[id:${id(1)}][Orchard plan]]
${drawer(id(2))}*** Fence
${drawer(id(3))}*** Gate [[id:${id(3)}][Fence]]
${drawer(id(4))}*** Well
${drawer(id(5))}*** Bucket [[id:${id(5)}][Well]]
${drawer(id(6))}`

interface Frame {
  /** Milliseconds from the click. */
  t: number
  k: number
}

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    fitFrames: Promise<Frame[]>
  }
}

type GraphView = HTMLElement & { __graphNow?: () => { camera: { k: number; x: number; y: number } } }

/** Starts reading every painted frame's camera for `ms`, counted from the next click. */
async function startFrames(page: Page, ms: number): Promise<void> {
  await page.evaluate((ms) => {
    window.fitFrames = new Promise<Frame[]>((resolve) => {
      const frames: Frame[] = []
      let pressAt = Infinity
      document.addEventListener(
        'click',
        () => {
          pressAt = performance.now()
        },
        { capture: true, once: true },
      )
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
      document.body.appendChild(probe)
      const ro = new ResizeObserver(() => {
        const now = performance.now()
        if (now > pressAt) {
          const camera = document.querySelector<GraphView>('.graph-view')?.__graphNow?.().camera
          frames.push({ t: now - pressAt, k: camera?.k ?? NaN })
        }
        if (pressAt !== Infinity && now - pressAt > ms) {
          ro.disconnect()
          probe.remove()
          resolve(frames)
        }
      })
      ro.observe(probe)
      const flip = () => {
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
        if (!probe.isConnected) return
        requestAnimationFrame(flip)
      }
      requestAnimationFrame(flip)
    })
  }, ms)
}

/** Opens the Graph, lets the layout rest and zooms in on Pear trees, so a fit has a way to go. */
async function setUp(page: Page) {
  await gotoSection(page, 'Graph')
  await waitForSettled(page)
  const pear = await graphNode(page, id(2))
  await page.mouse.move(pear.sx, pear.sy)
  await zoomTo(page, 12)
  await waitForSettled(page)
}

const fitButton = (page: Page) => page.getByRole('button', { name: 'Zoom to fit' })

test('Zoom to fit glides to the fit over many frames', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await setUp(page)
    const kStart = (await graphScene(page)).camera.k
    const before = await worldPositions(page)
    await startFrames(page, 1500)
    await fitButton(page).click()
    const frames = await page.evaluate(() => window.fitFrames)
    const ln = frames.map((f) => Math.log(f.k))
    const lnFit = present(ln[ln.length - 1])
    const lnStart = Math.log(kStart)
    expect(frames.length).toBeGreaterThan(5)
    expect(Math.abs(present(ln[0]) - lnFit)).toBeGreaterThan(0.1)
    for (let i = 1; i < ln.length; i++) {
      expect(Math.abs(present(ln[i]) - lnFit) - Math.abs(present(ln[i - 1]) - lnFit)).toBeLessThanOrEqual(0.002)
    }
    const span = Math.abs(lnFit - lnStart)
    expect(ln.some((v) => Math.abs(v - lnStart) > 0.15 * span && Math.abs(v - lnFit) > 0.15 * span)).toBe(true)
    expect(Math.abs(present(frames[frames.length - 1]).k / Math.exp(lnFit) - 1)).toBeLessThan(0.005)
    const after = await worldPositions(page)
    for (const [key, [x, y]] of Object.entries(before)) {
      expect(Math.abs(present(after[key])[0] - x)).toBeLessThan(0.01)
      expect(Math.abs(present(after[key])[1] - y)).toBeLessThan(0.01)
    }
  } finally {
    await ws.close()
  }
})

test('under reduced motion Zoom to fit lands in the first frame', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await setUp(page)
    await startFrames(page, 1500)
    await fitButton(page).click()
    const frames = await page.evaluate(() => window.fitFrames)
    const kFit = present(frames[frames.length - 1]).k
    expect(frames.length).toBeGreaterThan(1)
    for (const f of frames) expect(Math.abs(f.k / kFit - 1)).toBeLessThan(0.005)
  } finally {
    await ws.close()
  }
})

test('a pan of yours lets go of the glide', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await setUp(page)
    await startFrames(page, 1500)
    await fitButton(page).click()
    const frames = await page.evaluate(() => window.fitFrames)
    const kFit = present(frames[frames.length - 1]).k

    // A second glide, cut short by a drag on empty canvas.
    const pear = await graphNode(page, id(2))
    await page.mouse.move(pear.sx, pear.sy)
    await zoomTo(page, 12)
    await fitButton(page).click()
    await page.waitForTimeout(100)
    expect(Math.abs(Math.log((await graphScene(page)).camera.k / kFit))).toBeGreaterThan(0.1)
    const scene = await graphScene(page)
    const box = await page.locator('.graph-view canvas').first().boundingBox()
    if (!box) throw new Error('no canvas')
    let from: { x: number; y: number } | null = null
    for (let gx = 0.2; gx <= 0.8 && !from; gx += 0.05) {
      for (let gy = 0.2; gy <= 0.8 && !from; gy += 0.05) {
        const x = box.x + box.width * gx
        const y = box.y + box.height * gy
        if (scene.nodes.every((n) => Math.hypot(n.sx - x, n.sy - y) >= 40)) from = { x, y }
      }
    }
    if (!from) throw new Error('no empty canvas point')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 80, from.y, { steps: 5 })
    await page.mouse.up()
    const kRelease = (await graphScene(page)).camera.k
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(50)
      const k = (await graphScene(page)).camera.k
      expect(Math.abs(k / kRelease - 1)).toBeLessThan(0.001)
      expect(Math.abs(Math.log(k / kFit))).toBeGreaterThan(0.001)
    }
  } finally {
    await ws.close()
  }
})
