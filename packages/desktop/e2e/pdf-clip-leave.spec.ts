// The PDF viewer's Clip button grows from the end of its selection and leaves
// over `quick` when that selection is let go (design-system D94 and D29,
// motion rule 4; U4 drift 9, Step 25a).
//
// A leaving overlay plays its fade in a copy inside a closed shadow root under
// <body> (lib/overlay-motion.ts). The button is `position: fixed`, so its copy
// sits where it was drawn. Every painted frame is read just before paint, and
// each copy's box (its leave's transform taken out) must match the live
// button's last box within 0.5 px. Closing the viewer takes the button with it
// and leaves no copy.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { pdfOf, selectText, waitForText } from './pdf-fixture.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const PAPER = 'u4c00000-0000-4000-a000-000000000001'
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** [[file:assets/paper.pdf][paper.pdf]]
${drawer(PAPER)}`

/** The length of `--motion-quick`, which every leave takes. */
const QUICK_MS = 120
/** How far a copy's box may sit from the button's last box. */
const BOX_PX = 0.5
/** The gap `PdfViewer` leaves between the selection and the button. */
const GAP_PX = 8
const BUTTON = '.pdf-clip-button'
const FIRST = 'Hello from the first page'
const NEAR_BOTTOM = 'Near the bottom of page one'

interface Box {
  left: number
  top: number
  width: number
  height: number
}

interface Copy {
  /** The copy's box with its leave's transform taken out. */
  box: Box
  opacity: number
  transform: string
  anims: Array<{ name: string; duration: number }>
}

interface Frame {
  /** Milliseconds from the gesture's first event; negative before it. */
  t: number
  live: Box | null
  copies: Copy[]
}

interface Read {
  pressAt: number
  upAt: number
  frames: Array<Omit<Frame, 't'> & { at: number }>
}

declare global {
  interface Window {
    /** Every shadow root made since `keepRoots`: the leaving copies play in one of them. */
    clipLeaveRoots?: ShadowRoot[]
    /** The frames `startFrames` is reading. */
    clipLeaveFrames?: Promise<Read>
  }
}

/** Keeps every shadow root made from now on, so the copies' layer is among them. */
async function keepRoots(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (window.clipLeaveRoots !== undefined) return
    const roots: ShadowRoot[] = []
    window.clipLeaveRoots = roots
    const attach = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init)
      roots.push(root)
      return root
    }
  })
}

/**
 * Reads every painted frame for `ms`, just before paint: the live button's
 * box and each leaving copy of it. A 1 px probe changes width on every
 * animation frame, and a ResizeObserver made last reads the page when it sees
 * the change. Times count from the next `gesture` event, and the mouseup's
 * time is kept, both noted by capture listeners on the window.
 */
async function startFrames(page: Page, gesture: 'click' | 'keydown' | 'mousedown', ms = 700): Promise<void> {
  await page.evaluate(
    ([selector, gesture, ms]) => {
      window.clipLeaveFrames = new Promise((resolve) => {
        const frames: Read['frames'] = []
        let pressAt = Infinity
        let upAt = Infinity
        window.addEventListener(
          gesture,
          () => {
            pressAt = performance.now()
          },
          { capture: true, once: true },
        )
        window.addEventListener(
          'mouseup',
          () => {
            upAt = performance.now()
          },
          { capture: true, once: true },
        )
        // The box `el` is laid out in, its own transform (the leave's scale
        // and drop, about its transform-origin) taken out.
        const untransformed = (el: HTMLElement): Box => {
          const r = el.getBoundingClientRect()
          const cs = getComputedStyle(el)
          const m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform)
          const [ox = 0, oy = 0] = cs.transformOrigin.split(' ').map(parseFloat)
          return {
            left: r.left - m.e - ox * (1 - m.a),
            top: r.top - m.f - oy * (1 - m.d),
            width: r.width / m.a,
            height: r.height / m.d,
          }
        }
        const start = performance.now()
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          const live = document.querySelector<HTMLElement>(selector)
          const copies: Copy[] = []
          for (const root of window.clipLeaveRoots ?? []) {
            if (!(root.host as HTMLElement).inert) continue
            for (const child of root.children) {
              if (!(child instanceof HTMLElement) || !child.matches(selector)) continue
              const cs = getComputedStyle(child)
              copies.push({
                box: untransformed(child),
                opacity: Number(cs.opacity),
                transform: cs.transform,
                anims: child.getAnimations().map((a) => ({
                  name: a instanceof CSSAnimation ? a.animationName : '',
                  duration: Number(a.effect?.getTiming().duration ?? 0),
                })),
              })
            }
          }
          frames.push({ at: now, live: live === null ? null : untransformed(live), copies })
          if (now - start > ms) {
            ro.disconnect()
            probe.remove()
            resolve({ pressAt, upAt, frames })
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
    [BUTTON, gesture, ms] as const,
  )
  // A few frames of the button in place before the gesture.
  await page.waitForTimeout(80)
}

async function readFrames(page: Page): Promise<{ frames: Frame[]; upT: number }> {
  const read = await page.evaluate(() => window.clipLeaveFrames)
  if (read === undefined) throw new Error('no frames were read')
  return { frames: read.frames.map(({ at, ...rest }) => ({ t: at - read.pressAt, ...rest })), upT: read.upAt - read.pressAt }
}

const brief = (b: Box | null | undefined) => (b == null ? null : [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 100) / 100))
const detailOf = (frames: Frame[]) =>
  JSON.stringify(frames.map((f) => [Math.round(f.t), brief(f.live), f.copies.map((c) => [brief(c.box), c.opacity, c.anims])]))

/**
 * The button left by a copy that plays `aleph-leave` over `quick`, at the box
 * the live button was last drawn in, its opacity falling over several frames,
 * and gone once the fade has ended. Under reduced motion the leave is the fade
 * alone. The live button is gone within `frameBudget` frames of the gesture.
 */
function expectLeftInPlace(frames: Frame[], reduced = false, frameBudget = 2, goneByMs = Infinity): void {
  const detail = detailOf(frames)
  const lastLive = [...frames].reverse().find((f) => f.live !== null)?.live ?? null
  expect(lastLive, `the live button was never seen: ${detail}`).not.toBeNull()
  const afterGesture = frames.filter((f) => f.t >= 0)
  const goneAt = afterGesture.findIndex((f) => f.live === null)
  expect(goneAt, `the button never went: ${detail}`).toBeGreaterThanOrEqual(0)
  expect(goneAt, `the button took more than ${frameBudget} frames to go: ${detail}`).toBeLessThanOrEqual(frameBudget)
  expect(present(afterGesture[goneAt]).t, `the button went late: ${detail}`).toBeLessThanOrEqual(goneByMs)
  expect(present(afterGesture[goneAt]).copies.length, `no copy in the frame the button goes: ${detail}`).toBe(1)
  const withCopy = frames.filter((f) => f.copies.length > 0)
  const first = present(withCopy[0])
  for (const f of withCopy) {
    const copy = present(f.copies[0])
    expect(
      copy.anims.map((a) => [a.name, a.duration]),
      detail,
    ).toEqual([['aleph-leave', QUICK_MS]])
    if (reduced) expect(copy.transform, detail).toBe('none')
    if (lastLive === null) continue
    for (const side of ['left', 'top', 'width', 'height'] as const) {
      expect(Math.abs(copy.box[side] - lastLive[side]), `${side} at ${Math.round(f.t)} ms: ${detail}`).toBeLessThanOrEqual(BOX_PX)
    }
  }
  // It fades over at least three frames, and is gone once the fade has ended.
  expect(withCopy.filter((f) => present(f.copies[0]).opacity < 0.95).length, detail).toBeGreaterThanOrEqual(3)
  for (const f of frames.filter((f) => f.t > 250)) expect(f.copies, detail).toHaveLength(0)
  for (const f of frames.filter((f) => f.t > first.t + QUICK_MS + 150)) expect(f.copies, detail).toHaveLength(0)
}

/** The app with the viewer open on the three-page PDF and the Clip button shown at the end of a selection. */
async function openViewer(reduced: boolean) {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  const assets = join(ws.dir, 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'paper.pdf'), pdfOf([[FIRST, NEAR_BOTTOM], ['Page two words'], ['Third page words']]))
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
  await keepRoots(page)
  await gotoSection(page, 'Notebook')
  await page.locator('.file-chip[data-file-path="assets/paper.pdf"]').first().click()
  const figure = page.locator('.attachment-figure--pdf canvas').first()
  await expect(figure).toBeVisible()
  await figure.click()
  await expect(page.locator('.pdf-viewer')).toBeVisible()
  await expect(page.locator('.pdf-viewer-page-count')).toHaveText('/ 3')
  return ws
}

/**
 * Scrolls the pane so that the last line of page 1 stands near its top, with
 * page 2's first line in view below it, selects that line, and waits for the
 * Clip button's pop to end.
 */
async function showButton(page: Page): Promise<void> {
  await waitForText(page, 1, NEAR_BOTTOM)
  await scrollLineTo(page, NEAR_BOTTOM, 40)
  await selectText(page, 1, NEAR_BOTTOM, false)
  await expect(page.locator(BUTTON)).toBeVisible()
  await page.waitForTimeout(300)
}

/** Scrolls the pane so that the line's bottom stands `fromEdge` px from the pane's top (or, when negative, from its bottom). */
async function scrollLineTo(page: Page, text: string, fromEdge: number): Promise<void> {
  await page.evaluate(
    ([text, fromEdge]) => {
      const pane = document.querySelector<HTMLElement>('.pdf-viewer-pane')
      const span = [...document.querySelectorAll<HTMLElement>('.pdf-viewer-pane .page[data-page-number="1"] .textLayer span')].find((s) =>
        s.textContent.includes(text),
      )
      if (!pane || !span) throw new Error('no pane or span')
      const box = pane.getBoundingClientRect()
      const target = fromEdge >= 0 ? box.top + fromEdge : box.bottom + fromEdge
      pane.scrollTop += span.getBoundingClientRect().bottom - target
    },
    [text, fromEdge] as const,
  )
  await page.waitForTimeout(200)
}

/** A point in page 2's first line, which is not selected: a press there puts the caret in it and lets the selection go at once. (A press on the empty paper or the gutter leaves the selection as it is, and one on the selected text waits for the release.) */
async function onOtherText(page: Page): Promise<{ x: number; y: number }> {
  const span = present(await page.locator('.pdf-viewer-pane .page[data-page-number="2"] .textLayer span', { hasText: 'Page two words' }).first().boundingBox())
  const pane = present(await page.locator('.pdf-viewer-pane').boundingBox())
  expect(span.y + span.height / 2, 'page 2 text is not in the pane').toBeLessThan(pane.y + pane.height - 4)
  return { x: span.x + span.width / 3, y: span.y + span.height / 2 }
}

for (const reduced of [false, true]) {
  const motion = reduced ? ' (reduced motion)' : ''

  test(`a press in other text lets the selection go and the Clip button leaves in place over quick${motion}`, async () => {
    const ws = await openViewer(reduced)
    try {
      const { page } = ws
      await showButton(page)
      const at = await onOtherText(page)
      await startFrames(page, 'mousedown')
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      await page.mouse.up()
      expectLeftInPlace((await readFrames(page)).frames, reduced)
    } finally {
      await ws.close()
    }
  })
}

test('the button leaves from the press, not from the release', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await showButton(page)
    const at = await onOtherText(page)
    await startFrames(page, 'mousedown', 900)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.waitForTimeout(300)
    await page.mouse.up()
    const { frames, upT } = await readFrames(page)
    const detail = detailOf(frames)
    expect(upT, detail).toBeGreaterThan(250)
    const goneAt = present(frames.find((f) => f.t >= 0 && f.live === null))
    expect(goneAt.t, `the button went at ${goneAt.t} ms: ${detail}`).toBeLessThan(60)
    expect(goneAt.copies, detail).toHaveLength(1)
    expect(goneAt.t, detail).toBeLessThan(upT)
    for (const f of frames.filter((f) => f.t > goneAt.t)) expect(f.live, `a button came back at ${f.t} ms: ${detail}`).toBeNull()
    expectLeftInPlace(frames.filter((f) => f.t < upT))
  } finally {
    await ws.close()
  }
})

test('a zoom step lets the selection go and the Clip button leaves in place over quick', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await showButton(page)
    await startFrames(page, 'click')
    await page.getByRole('button', { name: 'Zoom in' }).click()
    // pdf.js clears the selection as it changes scale, in the click's own task, which lays out three pages: its frames are long, so this reads the frame the button goes in, within 200 ms.
    expectLeftInPlace((await readFrames(page)).frames, false, Infinity, 200)
  } finally {
    await ws.close()
  }
})

test('closing the viewer takes the button with it, with no copy', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    await showButton(page)
    await startFrames(page, 'keydown', 400)
    await page.keyboard.press('Escape')
    await expect(page.locator('.pdf-viewer')).toHaveCount(0)
    const { frames } = await readFrames(page)
    const detail = detailOf(frames)
    for (const f of frames) expect(f.copies, `a copy at ${f.t} ms: ${detail}`).toHaveLength(0)
    await expect(page.locator(BUTTON)).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('the button grows from the selection it stands by: below it from its top right, above it from its bottom right', async () => {
  const ws = await openViewer(false)
  try {
    const { page } = ws
    const origin = () =>
      page.locator(BUTTON).evaluate((el) => {
        const [x = NaN, y = NaN] = getComputedStyle(el).transformOrigin.split(' ').map(parseFloat)
        return { x, y, width: (el as HTMLElement).offsetWidth, height: (el as HTMLElement).offsetHeight }
      })
    // Below the selection: its right edge is at the selection's end, and the
    // selection's bottom is GAP_PX above the button's top.
    await showButton(page)
    const below = await origin()
    expect(Math.abs(below.x - below.width), JSON.stringify(below)).toBeLessThanOrEqual(1)
    expect(Math.abs(below.y + GAP_PX), JSON.stringify(below)).toBeLessThanOrEqual(1)
    // Near the pane's bottom: the button stands above the selection.
    await scrollLineTo(page, NEAR_BOTTOM, -20)
    await selectText(page, 1, NEAR_BOTTOM, false)
    await expect(page.locator(BUTTON)).toBeVisible()
    await page.waitForTimeout(300)
    const above = await origin()
    expect(Math.abs(above.x - above.width), JSON.stringify(above)).toBeLessThanOrEqual(1)
    expect(Math.abs(above.y - (above.height + GAP_PX)), JSON.stringify(above)).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})
