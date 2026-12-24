// The rows' toolbar fades out when its selection is let go (design-system
// D148, D29, U4 item B). Let go by Escape, a click on blank space, a press into
// a row's text or a narrowing to one row, it leaves as a menu does: a copy of
// it fades over `quick`. An action on its rows (Delete), a picker in its place
// (Move to…), a sweep once drawn, and the formatting toolbar (D86) take it at
// once. Each painted frame is read after layout and before paint, so a copy
// that shows for one frame, or never, is seen as it is.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'
import { rowWithText } from './rows.js'

const { drawer } = madeAt('[2026-12-23 Wed 09:00]')

const ID = (n: number) => `u4b00000-0000-4000-a000-00000000000${n}`

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Lantern
${drawer(ID(1))}*** Mooring
${drawer(ID(2))}*** Rigging
${drawer(ID(3))}*** Tiller
${drawer(ID(4))}*** Wharf
${drawer(ID(5))}`

/** What one painted frame shows of the rows' toolbar. */
interface Frame {
  /** Milliseconds from the keydown or mousedown. */
  t: number
  /** Toolbars live in the document. */
  live: number
  /** Toolbar copies in the leave layer's roots whose host is inert. */
  copies: number
  /** The first copy's computed opacity and transform. */
  opacity: number
  transform: string
}

declare global {
  interface Window {
    /** The shadow roots made since `keepRoots`. */
    __leaveRoots?: ShadowRoot[]
    /** The frames the sampler is reading. */
    toolbarFrames: Promise<Frame[]>
  }
}

const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Rows' })
const text = (page: Page, title: string) => rowWithText(page, title).locator('.block-editor-input').first()

/** Runs before any overlay opens: keeps every shadow root made. */
async function keepRoots(page: Page) {
  await page.evaluate(() => {
    if (window.__leaveRoots) return
    window.__leaveRoots = []
    const attach = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init)
      window.__leaveRoots?.push(root)
      return root
    }
  })
}

/**
 * Starts reading every painted frame for `ms`: a 1 px probe changes width on
 * every animation frame, and a ResizeObserver made last reads the page when it
 * sees the change. Times count from the next keydown or mousedown.
 */
async function startFrames(page: Page, ms: number) {
  await page.evaluate((ms) => {
    window.toolbarFrames = new Promise<Frame[]>((resolve) => {
      const frames: Frame[] = []
      let pressAt = Infinity
      const note = () => {
        if (pressAt === Infinity) pressAt = performance.now()
      }
      window.addEventListener('keydown', note, { capture: true })
      window.addEventListener('mousedown', note, { capture: true })
      const start = performance.now()
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
      document.body.appendChild(probe)
      const ro = new ResizeObserver(() => {
        const now = performance.now()
        if (now > pressAt) {
          const copies: Element[] = []
          for (const root of window.__leaveRoots ?? []) {
            if (!(root.host as HTMLElement).inert) continue
            copies.push(...root.querySelectorAll('.floating-toolbar'))
          }
          const first = copies[0]
          const style = first === undefined ? null : getComputedStyle(first)
          frames.push({
            t: now - pressAt,
            live: document.querySelectorAll('.floating-toolbar').length,
            copies: copies.length,
            opacity: style === null ? NaN : Number(style.opacity),
            transform: style === null ? '' : style.transform,
          })
        }
        if (now - start > ms) {
          ro.disconnect()
          probe.remove()
          window.removeEventListener('keydown', note, { capture: true })
          window.removeEventListener('mousedown', note, { capture: true })
          resolve(frames)
        }
      })
      ro.observe(probe)
      const flip = () => {
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
        if (performance.now() - start < ms + 50) requestAnimationFrame(flip)
      }
      requestAnimationFrame(flip)
    })
  }, ms)
}

const readFrames = (page: Page) => page.evaluate(() => window.toolbarFrames)

/** Two rows selected, the toolbar up and settled, the page ready to be read. */
async function selectTwo(page: Page) {
  await gotoSection(page, 'Notebook')
  await keepRoots(page)
  await text(page, 'Mooring').click({ modifiers: ['ControlOrMeta'] })
  await text(page, 'Rigging').click({ modifiers: ['ControlOrMeta'] })
  await expect(toolbar(page)).toBeVisible()
  await page.waitForTimeout(400)
}

/** Runs `gesture` while the frames are read for 600 ms, and returns them. */
async function framesOf(page: Page, gesture: () => Promise<void>): Promise<Frame[]> {
  await startFrames(page, 600)
  await gesture()
  return readFrames(page)
}

const brief = (frames: Frame[]) => JSON.stringify(frames.map((f) => [Math.round(f.t), f.live, f.copies, Number(f.opacity.toFixed(2)), f.transform]))

/** A leave: no live toolbar, a copy mid-fade early, and none after 250 ms. */
function expectFades(frames: Frame[]) {
  const detail = brief(frames)
  expect(frames.length, detail).toBeGreaterThan(10)
  for (const f of frames) expect(f.live, detail).toBe(0)
  expect(
    frames.some((f) => f.t < 100 && f.copies === 1 && f.opacity > 0.05 && f.opacity < 0.95),
    detail,
  ).toBe(true)
  for (const f of frames.filter((f) => f.t > 250)) expect(f.copies, detail).toBe(0)
}

/** An action, a picker, a sweep or the formatting toolbar: no copy in any frame. */
function expectAtOnce(frames: Frame[]) {
  const detail = brief(frames)
  expect(frames.length, detail).toBeGreaterThan(10)
  for (const f of frames) expect(f.copies, detail).toBe(0)
}

test('Escape lets the selection go and the toolbar fades out', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    expectFades(await framesOf(page, () => page.keyboard.press('Escape')))
  } finally {
    await ws.close()
  }
})

test("a press into another row's text lets the selection go and the toolbar fades out", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    expectFades(await framesOf(page, () => text(page, 'Wharf').click()))
  } finally {
    await ws.close()
  }
})

test("a click on the page's blank space lets the selection go and the toolbar fades out", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    expectFades(await framesOf(page, () => page.mouse.click(1200, 880)))
  } finally {
    await ws.close()
  }
})

test('a narrowing to one row fades the toolbar out', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    // Cmd+click on a selected row takes it out of the selection.
    expectFades(await framesOf(page, () => text(page, 'Rigging').click({ modifiers: ['ControlOrMeta'] })))
  } finally {
    await ws.close()
  }
})

test('Delete takes the toolbar at once', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    expectAtOnce(await framesOf(page, () => toolbar(page).locator('[data-action="row.delete"]').click()))
  } finally {
    await ws.close()
  }
})

test('Move to… gives the toolbar’s place to the picker at once', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    const frames = await framesOf(page, () => toolbar(page).locator('[data-action="row.move-to"]').click())
    expectAtOnce(frames)
    await expect(page.locator('.picker-search')).toBeFocused()
  } finally {
    await ws.close()
  }
})

test('a sweep once drawn takes the toolbar at once', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await selectTwo(page)
    const first = present(await rowWithText(page, 'Lantern').boundingBox())
    const x = first.x + first.width - 4
    const frames = await framesOf(page, async () => {
      await page.mouse.move(x, first.y + first.height / 2)
      await page.mouse.down()
      await page.mouse.move(x - 10, first.y + first.height / 2 + 80, { steps: 8 })
      await page.mouse.up()
    })
    expectAtOnce(frames)
  } finally {
    await ws.close()
  }
})

test('under reduced motion the toolbar still fades out, and does not scale', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await selectTwo(page)
    const frames = await framesOf(page, () => page.keyboard.press('Escape'))
    expectFades(frames)
    for (const f of frames.filter((f) => f.copies > 0)) expect(f.transform, brief(frames)).toBe('none')
  } finally {
    await ws.close()
  }
})

test('the formatting toolbar goes at once on Escape (D86)', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await keepRoots(page)
    await text(page, 'Lantern').dblclick({ position: { x: 20, y: 10 } })
    const format = page.locator('.floating-toolbar[aria-label="Format"]')
    await expect(format).toBeVisible()
    await page.waitForTimeout(400)
    expectAtOnce(await framesOf(page, () => page.keyboard.press('Escape')))
    await expect(format).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
