// The frame sampler for the window's tab strips: every painted frame from
// the next click, each read after layout and just before paint, so a frame
// motion resets, or a title not yet arrived, is seen as it is painted.

import type { Page } from 'playwright'

export interface Frame {
  /** Milliseconds from the press. */
  t: number
  tabs: Array<{ name: string; x: number; shift: number }>
  /** The +'s left edge. */
  plus: number
  /** The x of the +'s transform. */
  plusShift: number
}

/** What the sampler reads: the strip's tabs and the button that follows them. */
export interface Selectors {
  tabs: string
  plus: string
}

export const WINDOW_BAR: Selectors = { tabs: '.titlebar-tabs .titlebar-tab', plus: '.titlebar-tab-new' }
export const PAGE_TABS: Selectors = { tabs: '.node-tabs-strip .titlebar-tab', plus: '.node-tabs-add' }

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    tabFrames: Promise<Frame[]>
  }
}

/**
 * Starts reading every painted frame for `ms`: each tab's name, left edge and
 * the x of its transform, and the +'s left edge. A 1 px probe changes width
 * on every animation frame, and a ResizeObserver made last reads the bar when
 * it sees the change. Times count from the next click.
 */
export async function startFrames(page: Page, ms: number, sel: Selectors = WINDOW_BAR): Promise<void> {
  await page.evaluate(
    ([ms, sel]) => {
      const w = window
      w.tabFrames = new Promise<Frame[]>((resolve) => {
        const frames: Frame[] = []
        let pressAt = Infinity
        document.addEventListener(
          'click',
          () => {
            pressAt = performance.now()
          },
          { capture: true, once: true },
        )
        const start = performance.now()
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          if (now > pressAt) {
            frames.push({
              t: now - pressAt,
              tabs: [...document.querySelectorAll<HTMLElement>(sel.tabs)].map((e) => ({
                name: e.textContent.trim(),
                x: e.getBoundingClientRect().x,
                shift: new DOMMatrixReadOnly(getComputedStyle(e).transform).m41,
              })),
              plus: document.querySelector(sel.plus)?.getBoundingClientRect().x ?? NaN,
              plusShift: new DOMMatrixReadOnly(getComputedStyle(document.querySelector(sel.plus) ?? document.body).transform).m41,
            })
          }
          if (now - start > ms) {
            ro.disconnect()
            probe.remove()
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
    },
    [ms, sel] as const,
  )
}

export const readFrames = (page: Page) => page.evaluate(() => window.tabFrames)
