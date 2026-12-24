// The Graph's tuning sliders (GraphView's TUNING_SLIDERS). A drawing slider
// (Link thickness) redraws on the spot: the links grow thicker on the canvas
// and no layout runs. A force slider (Repel force) starts a layout run that
// ends. Both values are kept on this computer and come back after a
// relaunch. Held before GraphView.tsx is split.

import { expect, test, type Page } from '@playwright/test'
import { waitForGraph, waitForSettled, worldPositions } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `ac000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const name = (n: number) => String(n)
const N = 80
let rows = ''
for (let i = 1; i <= N; i++) {
  const a = (i % N) + 1
  const b = ((i * 7) % N) + 1
  rows += `*** Field ${name(i)} [[id:${id(a)}][Field ${name(a)}]] [[id:${id(b)}][Field ${name(b)}]]\n${drawer(id(i))}`
}
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}${rows}`

const slider = (page: Page, label: string) => page.locator('.graph-tuning-row', { hasText: label }).locator('input[type="range"]')
const shownValue = (page: Page, label: string) => page.locator('.graph-tuning-row', { hasText: label }).locator('.graph-tuning-value')

async function openTuning(page: Page): Promise<void> {
  const body = page.locator('.graph-tuning-body')
  if (!(await body.isVisible())) await page.getByRole('button', { name: 'Tuning' }).click()
  await expect(body).toBeVisible()
  // The body grows on the disclosure's tween: wait for it to end before reading a slider.
  await expect.poll(() => body.evaluate((e) => e.getAnimations({ subtree: true }).length)).toBe(0)
}

/** The pixels of the graph's left part that differ from its corner, the background. */
async function inkCount(page: Page): Promise<number> {
  const view = await page.locator('canvas.graph-canvas').boundingBox()
  if (view === null) throw new Error('the graph has no canvas')
  // Leaves the card, on the right, out.
  const clip = { x: Math.ceil(view.x), y: Math.ceil(view.y) + 80, width: Math.floor(view.width) - 460, height: Math.floor(view.height) - 160 }
  const png = await page.screenshot({ clip, scale: 'device', animations: 'disabled' })
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = canvas.getContext('2d')
    if (g === null) return 0
    g.drawImage(bitmap, 0, 0)
    const d = g.getImageData(0, 0, bitmap.width, bitmap.height).data
    let count = 0
    for (let p = 0; p < d.length; p += 4) {
      const off = Math.abs((d[p] ?? 0) - (d[0] ?? 0)) + Math.abs((d[p + 1] ?? 0) - (d[1] ?? 0)) + Math.abs((d[p + 2] ?? 0) - (d[2] ?? 0))
      if (off > 24) count++
    }
    return count
  }, png.toString('base64'))
}

/** Starts watching the scene's `settling` on every frame; `ran()` says whether it was ever true. */
async function watchRuns(page: Page): Promise<void> {
  await page.evaluate(() => {
    Reflect.set(window, '__ran', false)
    const view = document.querySelector<HTMLElement & { __graphNow?: () => { settling: boolean } }>('.graph-view')
    const tick = () => {
      if (view?.__graphNow?.().settling) Reflect.set(window, '__ran', true)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
const ran = (page: Page) => page.evaluate(() => Reflect.get(window, '__ran') === true)
const settling = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector<HTMLElement & { __graphNow?: () => { settling: boolean } }>('.graph-view')
    return view?.__graphNow?.().settling ?? false
  })

test('a drawing slider redraws with no layout run, a force slider runs one that ends, and both values come back after a relaunch', async () => {
  const ws = await launchWith(ORG)
  let { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await waitForSettled(page)
    await expect.poll(() => settling(page), { timeout: 20_000 }).toBe(false)
    await openTuning(page)
    await expect(shownValue(page, 'Link thickness')).toHaveText('1.00')
    await expect(shownValue(page, 'Repel force')).toHaveText('7.30')

    // A drawing slider: thicker links, the same places, no run.
    const places = await worldPositions(page)
    const thin = await inkCount(page)
    await watchRuns(page)
    await slider(page, 'Link thickness').fill('3')
    await expect(shownValue(page, 'Link thickness')).toHaveText('3.00')
    await expect.poll(() => inkCount(page), { timeout: 5_000 }).toBeGreaterThan(thin * 1.05)
    await page.waitForTimeout(1500)
    expect(await ran(page)).toBe(false)
    expect(await worldPositions(page)).toEqual(places)

    // A force slider: a run starts, moves the nodes, and ends.
    await slider(page, 'Repel force').fill('15')
    await expect(shownValue(page, 'Repel force')).toHaveText('15.00')
    await expect.poll(() => ran(page), { timeout: 5_000 }).toBe(true)
    await expect.poll(() => settling(page), { timeout: 30_000 }).toBe(false)
    const after = await worldPositions(page)
    const moved = Object.entries(after).filter(([key, [x, y]]) => {
      const was = places[key]
      return was === undefined || Math.hypot(x - was[0], y - was[1]) > 0.5
    })
    expect(moved.length).toBeGreaterThan(0)

    // Kept across a relaunch.
    page = await ws.relaunch()
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await openTuning(page)
    await expect(shownValue(page, 'Link thickness')).toHaveText('3.00')
    await expect(shownValue(page, 'Repel force')).toHaveText('15.00')
    await expect(slider(page, 'Link thickness')).toHaveValue('3')
    await expect(slider(page, 'Repel force')).toHaveValue('15')
  } finally {
    await ws.close()
  }
})
