// The image viewer zooms and pans (2026-11-17: zoom and pan the images in the
// viewer; `AttachmentLightbox`, `useZoomPan`,
// `lib/zoom-pan.ts`): whole at its fit, a long page's picture fitted to the
// width; Cmd+=, the bar, a double-click and a pinch zoom; a drag and the
// wheel pan; a click on the image keeps it open, one beside it closes.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-09-28 Mon 09:00]'
const { drawer } = madeAt(STAMP, STAMP)
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
${drawer('iv000000-0000-4000-a000-000000000001')}`

const MARGIN = 24

/** Within a pixel: a mouse event's position reaches the page in whole pixels. */
const near = (a: number, b: number) => { expect(Math.abs(a - b)).toBeLessThan(1.5) }

/** Pastes a PNG of `width` × `height`, drawn on a canvas, onto a new row of Home. */
async function pasteImage(page: Page, name: string, width: number, height: number): Promise<void> {
  await gotoSection(page, 'Notebook')
  await page.locator('.outline-item-add-row').first().click()
  await page.locator('.block-editor-input:focus').waitFor()
  await page.waitForTimeout(400)
  await page.evaluate(
    async ({ name, width, height }) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const g = inPage(canvas.getContext('2d'))
      const grad = g.createLinearGradient(0, 0, width, height)
      grad.addColorStop(0, '#2a6')
      grad.addColorStop(1, '#a26')
      g.fillStyle = grad
      g.fillRect(0, 0, width, height)
      const blob = await new Promise<Blob>((resolve) => { canvas.toBlob((b) => { resolve(inPage(b)) }, 'image/png') })
      const dt = new DataTransfer()
      dt.items.add(new File([blob], name, { type: 'image/png' }))
      inPage(document.activeElement).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    },
    { name, width, height },
  )
}

const box = async (page: Page) => present(await page.locator('.attachment-lightbox-image').boundingBox())
const percent = (page: Page) => page.locator('.attachment-lightbox .zoom-controls-value')
/**
 * The image at rest: every ease on it has ended and a frame has passed. Two
 * equal readings said so before, and a frame held up by the first draw of a
 * large picture read as rest in the middle of a step.
 */
const settled = (page: Page) =>
  page.locator('.attachment-lightbox-image').evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((a) => a.finished))
    await new Promise((frame) => requestAnimationFrame(frame))
  })

test('an image zooms and pans in the viewer, and closes from beside it', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await pasteImage(page, 'photo.png', 3000, 2000)
    const figure = page.locator('.attachment-image img')
    await expect.poll(() => figure.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(3000)
    await page.keyboard.press('Escape')
    await figure.click()
    const image = page.locator('.attachment-lightbox-image')
    await expect(image).toBeVisible()
    const frame = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))

    // Whole at its fit, centred, a margin round it.
    const fit = Math.min((frame.width - 2 * MARGIN) / 3000, (frame.height - 2 * MARGIN) / 2000, 1)
    await settled(page)
    let b = await box(page)
    expect(b.width).toBeCloseTo(3000 * fit, 0)
    expect(b.x + b.width / 2).toBeCloseTo(frame.width / 2, 0)
    expect(b.y + b.height / 2).toBeCloseTo(frame.height / 2, 0)
    await expect(percent(page)).toHaveText(`${Math.round(fit * 100)}%`)

    // Cmd+= steps in by a quarter, round the window's centre.
    await page.keyboard.press('ControlOrMeta+Equal')
    await settled(page)
    b = await box(page)
    expect(b.width).toBeCloseTo(3000 * fit * 1.25, 0)
    expect(b.x + b.width / 2).toBeCloseTo(frame.width / 2, 0)
    // Cmd+0 fits again; the bar's Zoom in does what Cmd+= does.
    await page.keyboard.press('ControlOrMeta+Digit0')
    await settled(page)
    expect((await box(page)).width).toBeCloseTo(3000 * fit, 0)
    await page.locator('.attachment-lightbox .zoom-controls-btn[aria-label="Zoom in"]').click()
    await settled(page)
    expect((await box(page)).width).toBeCloseTo(3000 * fit * 1.25, 0)
    await percent(page).click()
    await settled(page)

    // A double-click goes to 100%, the pixel under the pointer staying under it.
    b = await box(page)
    const at = { x: b.x + b.width * 0.3, y: b.y + b.height * 0.6 }
    await page.mouse.dblclick(at.x, at.y)
    await settled(page)
    b = await box(page)
    expect(b.width).toBeCloseTo(3000, 0)
    near(b.x + 3000 * 0.3, at.x)
    near(b.y + 2000 * 0.6, at.y)
    await expect(percent(page)).toHaveText('100%')
    await expect(page.locator('.attachment-lightbox')).toHaveCount(1)

    // A drag pans it, and its release closes nothing.
    const before = await box(page)
    await page.mouse.move(frame.width / 2, frame.height / 2)
    await page.mouse.down()
    await page.mouse.move(frame.width / 2 - 120, frame.height / 2 - 80, { steps: 6 })
    await page.mouse.up()
    b = await box(page)
    expect(b.x).toBeCloseTo(before.x - 120, 0)
    expect(b.y).toBeCloseTo(before.y - 80, 0)
    await expect(page.locator('.attachment-lightbox')).toHaveCount(1)

    // The wheel pans too.
    await page.mouse.wheel(0, 100)
    await expect.poll(async () => Math.round((await box(page)).y)).toBe(Math.round(b.y - 100))

    // A pinch (the wheel with Ctrl) zooms round the pointer.
    b = await box(page)
    const pointer = { x: frame.width / 2 + 100, y: frame.height / 2 }
    const pixel = { x: (pointer.x - b.x) / b.width, y: (pointer.y - b.y) / b.height }
    await page.evaluate(({ x, y }) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      inPage(document.querySelector('.attachment-lightbox')).dispatchEvent(
        new WheelEvent('wheel', { deltaY: -20, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }),
      )
    }, pointer)
    await expect.poll(async () => Math.round((await box(page)).width)).toBe(Math.round(3000 * Math.exp(0.2)))
    b = await box(page)
    near(b.x + b.width * pixel.x, pointer.x)
    near(b.y + b.height * pixel.y, pointer.y)

    // A click on the image keeps it open; one beside it closes.
    await page.keyboard.press('ControlOrMeta+Digit0')
    await settled(page)
    b = await box(page)
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    await page.waitForTimeout(400)
    await expect(page.locator('.attachment-lightbox')).toHaveCount(1)
    await page.mouse.click(8, frame.height / 2)
    await expect(page.locator('.attachment-lightbox')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('a long page’s picture opens fitted to the width, its top first', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await pasteImage(page, 'long.png', 600, 9000)
    const figure = page.locator('.attachment-image img')
    await expect.poll(() => figure.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(600)
    await page.keyboard.press('Escape')
    await figure.click()
    await expect(page.locator('.attachment-lightbox-image')).toBeVisible()
    await settled(page)
    const b = await box(page)
    expect(b.width).toBeCloseTo(600, 0)
    expect(b.y).toBeCloseTo(MARGIN, 0)
    // The wheel reads down the page; the × closes.
    await page.mouse.move(b.x + b.width / 2, 400)
    await page.mouse.wheel(0, 500)
    await expect.poll(async () => Math.round((await box(page)).y)).toBe(MARGIN - 500)
    await page.locator('.attachment-lightbox-close').click()
    await expect(page.locator('.attachment-lightbox')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

/**
 * Runs `press` in the page and reads the image in every frame of the next
 * 400 ms, before each is painted: its left edge and width, one a frame.
 */
async function framesOf(page: Page, press: 'in' | 'fit' | 'double'): Promise<string[]> {
  return page.evaluate(async (what) => {
    const image = document.querySelector<HTMLElement>('.attachment-lightbox-image')
    const zoomIn = document.querySelector<HTMLElement>('.attachment-lightbox .zoom-controls-btn[aria-label="Zoom in"]')
    if (image === null || zoomIn === null) throw new Error('the viewer is not open')
    if (what === 'in') zoomIn.click()
    else if (what === 'fit') window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, bubbles: true, cancelable: true }))
    else image.dispatchEvent(new MouseEvent('dblclick', { clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true, cancelable: true }))
    const seen: string[] = []
    const end = performance.now() + 400
    while (performance.now() < end) {
      await new Promise((frame) => requestAnimationFrame(frame))
      const b = image.getBoundingClientRect()
      seen.push(`${b.left.toFixed(1)} ${b.width.toFixed(1)}`)
    }
    return seen
  }, press)
}

// Motion rule 7: a change of scale lands at once under reduced motion (backlog #1953).
test('a zoom step eases, and lands in the frame of the press under reduced motion', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await pasteImage(page, 'photo.png', 3000, 2000)
    const figure = page.locator('.attachment-image img')
    await expect.poll(() => figure.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(3000)
    await page.keyboard.press('Escape')
    await figure.click()
    await expect(page.locator('.attachment-lightbox-image')).toBeVisible()
    await settled(page)
    for (const reducedMotion of ['reduce', 'no-preference'] as const) {
      await page.emulateMedia({ reducedMotion })
      for (const press of ['in', 'fit', 'double', 'fit'] as const) {
        const before = await box(page)
        const seen = await framesOf(page, press)
        const places = new Set(seen)
        expect(seen.at(-1), `${press} changes the picture`).not.toBe(`${before.x.toFixed(1)} ${before.width.toFixed(1)}`)
        if (reducedMotion === 'reduce') expect([...places], `${press} lands at once`).toHaveLength(1)
        else expect(places.size, `${press} eases`).toBeGreaterThan(3)
      }
    }
  } finally {
    await ws.close()
  }
})
