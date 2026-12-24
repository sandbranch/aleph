// A theme switch with no cross-fade (reduced motion, or a window following
// another) changes every colour in the same frame (design-system D116): the
// recording of 2026-12-24 found 20 elements (the sidebar's workspace
// trigger, the buttons, the bullets, the segmented options, the switches)
// easing to their new colours over 120 ms, from 90 to 202 ms after the
// press, the staggered switch D116 was written to remove. Frames are read
// after layout and just before paint.

import { test, expect, type Page } from '@playwright/test'
import { launchWith, ONE_PROPERTY_ONE_TAG, type Workspace } from './workspace.js'
import { present } from '@aleph/shared'

// The painted frames of a switch with no fade, each read after layout and
// just before paint (the 1 px probe and a ResizeObserver made last, as
// `tab-frames.ts` reads a tab strip).
interface PaintedFrame {
  theme: string | null
  /** Every running CSS transition. */
  transitions: number
  /** The running transitions of anything but the sidebar's veil, which eases live beneath the cross-fade. */
  outsideVeil: number
  switching: boolean
  /** The duration of the root's cross-fade, while one runs. */
  rootFade: number | null
  colours: string[]
}

declare global {
  interface Window {
    /** The frames the at-once sampler read, set by `sampleAtOnce`; `done` ends it. */
    atOnce: { frames: PaintedFrame[]; done: () => void }
  }
}

/** The five elements of the recording: the ones that eased under reduced motion. */
const WATCHED = ['.sidebar-workspace-trigger', '.btn', '.outline-item-bullet', '.segmented-option', '.switch'] as const

/**
 * Every painted frame from now: the theme attribute, the running CSS transitions
 * and the watched elements' colours. A 1 px probe changes width on every animation
 * frame and a ResizeObserver made last reads the page after layout, just before
 * paint. With `beforePaint` off the read is in the animation frame itself, which is
 * how the cross-fade's frames are counted (the observer sees few of them while a
 * view transition holds the page).
 */
async function sampleAtOnce(page: Page, beforePaint = true): Promise<() => Promise<PaintedFrame[]>> {
  await page.evaluate(
    ([watched, beforePaint]) => {
      const frames: PaintedFrame[] = []
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
      document.body.appendChild(probe)
      let stop = false
      const read = () => {
        const root = document.documentElement
        const animations = document.getAnimations()
        const fade = animations.find((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').includes('view-transition-new(root)'))
        frames.push({
          theme: root.getAttribute('data-theme'),
          transitions: animations.filter((a) => a instanceof CSSTransition).length,
          outsideVeil: animations.filter(
            (a) => a instanceof CSSTransition && !((a.effect as KeyframeEffect | null)?.target as Element | null)?.classList.contains('sidebar-backdrop'),
          ).length,
          switching: root.classList.contains('theme-switching'),
          rootFade: fade === undefined ? null : Number(fade.effect?.getComputedTiming().duration),
          colours: watched.map((selector) => {
            const el = document.querySelector(selector)
            if (el === null) return 'missing'
            const style = getComputedStyle(el)
            return `${style.color}|${style.backgroundColor}`
          }),
        })
      }
      const ro = new ResizeObserver(() => {
        if (beforePaint) read()
      })
      ro.observe(probe)
      const flip = () => {
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
        if (!beforePaint) read()
        if (!stop) requestAnimationFrame(flip)
      }
      requestAnimationFrame(flip)
      window.atOnce = {
        frames,
        done: () => {
          stop = true
          ro.disconnect()
          probe.remove()
        },
      }
    },
    [WATCHED, beforePaint] as const,
  )
  return () =>
    page.evaluate(() => {
      window.atOnce.done()
      return window.atOnce.frames
    })
}

/** The watched elements' colours now, read as the sampler reads them. */
function coloursNow(page: Page): Promise<string[]> {
  return page.evaluate(
    (watched) =>
      watched.map((selector) => {
        const el = document.querySelector(selector)
        if (el === null) return 'missing'
        const style = getComputedStyle(el)
        return `${style.color}|${style.backgroundColor}`
      }),
    WATCHED,
  )
}

/**
 * From the first frame with the new theme on the page, no element runs a
 * transition and the five watched ones show the colours they settle on.
 * Before D116's revision under reduced motion, 20 elements eased over 120 ms.
 */
async function expectOneFrame(page: Page, frames: PaintedFrame[], to: string): Promise<void> {
  const final = await coloursNow(page)
  expect(
    final.every((c) => c !== 'missing'),
    final.join(' '),
  ).toBe(true)
  const from = frames.findIndex((f) => f.theme === to)
  expect(from, 'a frame with the new theme').toBeGreaterThanOrEqual(0)
  const after = frames.slice(from)
  expect(
    after.map((f) => f.transitions),
    'running transitions from the first new frame',
  ).toEqual(after.map(() => 0))
  expect(present(after[0]).colours, 'the colours in the first new frame').toEqual(final)
  for (const f of after) expect(f.colours).toEqual(final)
}

async function openAppearance(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Appearance' }).click()
}

test('under reduced motion a theme switch changes every colour in one frame, with no element easing', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openAppearance(page)
    await page.getByRole('radio', { name: 'Light' }).click()
    await settled(ws, 'light')
    await page.waitForTimeout(400)
    for (const [label, to] of [
      ['Dark', 'dark'],
      ['Light', 'light'],
    ] as const) {
      const read = await sampleAtOnce(page)
      await page.getByRole('radio', { name: label }).click()
      await settled(ws, to)
      await page.waitForTimeout(400)
      await expectOneFrame(page, await read(), to)
      // No cross-fade runs: reduced motion switches at once.
      await expect(page.locator('html')).not.toHaveClass(/theme-(switching|at-once)/)
    }
  } finally {
    await ws.close()
  }
})

test('a window following another one under reduced motion changes every colour in one frame too', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openAppearance(page)
    await page.getByRole('radio', { name: 'Light' }).click()
    await settled(ws, 'light')
    await page.waitForTimeout(400)
    const read = await sampleAtOnce(page)
    // The main process tells this window another one chose Dark (W1).
    await ws.app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:theme-changed', 'dark')
    })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.waitForTimeout(400)
    await expectOneFrame(page, await read(), 'dark')
  } finally {
    await ws.close()
  }
})

test('with motion on, the cross-fade still runs over the theme duration and no element eases meanwhile', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openAppearance(page)
    await page.getByRole('radio', { name: 'Light' }).click()
    await settled(ws, 'light')
    await page.waitForTimeout(400)
    const read = await sampleAtOnce(page, false)
    await page.getByRole('radio', { name: 'Dark' }).click()
    await settled(ws, 'dark')
    const frames = await read()
    const fading = frames.filter((f) => f.rootFade !== null)
    expect(fading.length, 'frames of the root fade').toBeGreaterThan(5)
    expect(present(fading[0]).rootFade).toBeGreaterThanOrEqual(300)
    const meanwhile = frames.filter((f) => f.switching)
    expect(meanwhile.length, 'frames of the switch').toBeGreaterThan(5)
    expect(meanwhile.map((f) => f.outsideVeil)).toEqual(meanwhile.map(() => 0))
    // The no-fade class belongs to the other path alone.
    await expect(page.locator('html')).not.toHaveClass(/theme-at-once/)
  } finally {
    await ws.close()
  }
})

/** The switch has ended: the native theme set, the classes gone. */
async function settled(ws: Workspace, source: string): Promise<void> {
  await expect.poll(() => ws.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(source)
  await expect
    .poll(() => ws.page.evaluate(() => ['theme-switching', 'theme-cover', 'theme-at-once'].some((c) => document.documentElement.classList.contains(c))))
    .toBe(false)
}
