import { TODAY_PAGE, takesDrop } from './drop-page.js'

// The tabs as a drag's target (docs/plans/drag-to-a-tab.md). The pointer is
// read against the elements under it, as rows are: a strip's tabs carry what
// they take (`dropAttributes`, lib/drop-page.ts), so the strip knows nothing
// of the drag. The tab that takes the drop is lit by an attribute set here,
// with no React state, and a strip too narrow for its tabs scrolls while the
// pointer is near one of its ends.

/** A tab the rows would go to. */
export interface TabTarget {
  kind: 'tab'
  tabId: string
  /** The node the rows go under, or `TODAY_PAGE`. */
  parentId: string
  /** The page's name, as the tab says it. */
  pageName: string
  /** A tab that takes no drop is no target, so a tab target is never refused here. */
  invalid: false
}

const STRIP = '.titlebar-tabs'
const LIT = 'data-drop-over'
const SCROLL_ZONE = 32
const SCROLL_STEP = 8

export interface TabDrag {
  /**
   * The pointer at (`x`, `y`): a target over a tab that takes the rows, null
   * elsewhere on a strip, and undefined away from any strip this pane answers
   * for. A pane answers for the strips on its own page, and the pane the drag
   * began in (`own`) for the strips outside every page.
   */
  over: (at: { x: number; y: number }, pane: HTMLElement, own: boolean, dragged: readonly string[]) => TabTarget | null | undefined
  /** The drag ends: no tab lit, and a scrolled window bar back where it was. */
  end: () => void
}

export function createTabDrag(): TabDrag {
  let lit: Element | null = null
  let scrolling: { strip: HTMLElement; step: number; raf: number } | null = null
  const kept = new Map<HTMLElement, number>()

  function light(tab: Element | null): void {
    if (tab === lit) return
    lit?.removeAttribute(LIT)
    tab?.setAttribute(LIT, '')
    lit = tab
  }

  function stopScroll(): void {
    if (scrolling !== null) cancelAnimationFrame(scrolling.raf)
    scrolling = null
  }

  function tick(): void {
    if (scrolling === null) return
    scrolling.strip.scrollLeft += scrolling.step
    scrolling.raf = requestAnimationFrame(tick)
  }

  function scrollStrip(strip: HTMLElement, x: number): void {
    const box = strip.getBoundingClientRect()
    let step = 0
    if (x < box.left + SCROLL_ZONE) step = -SCROLL_STEP
    else if (x > box.right - SCROLL_ZONE) step = SCROLL_STEP
    if (step === 0 || strip.scrollWidth <= strip.clientWidth) {
      stopScroll()
      return
    }
    // The window bar has no scroll of its own to bring it back.
    if (!kept.has(strip) && getComputedStyle(strip).overflowX === 'hidden') kept.set(strip, strip.scrollLeft)
    if (scrolling?.strip === strip) scrolling.step = step
    else {
      stopScroll()
      scrolling = { strip, step, raf: requestAnimationFrame(tick) }
    }
  }

  function targetOf(tab: HTMLElement | null, dragged: readonly string[]): TabTarget | null {
    const { tabId, dropPage, dropPath } = tab?.dataset ?? {}
    if (tabId === undefined || dropPage === undefined) return null
    const path = dropPath === undefined || dropPath === '' ? [] : dropPath.split(' ')
    if (!takesDrop({ page: dropPage, path }, dragged)) return null
    const name = dropPage === TODAY_PAGE ? 'Today' : (tab?.querySelector('.titlebar-tab-title')?.textContent ?? '')
    return { kind: 'tab', tabId, parentId: dropPage, pageName: name, invalid: false }
  }

  return {
    over({ x, y }, pane, own, dragged) {
      const el = document.elementFromPoint(x, y)
      const strip = el?.closest<HTMLElement>(STRIP) ?? null
      const mine = strip !== null && (pane.contains(strip) || (own && strip.closest('[data-page-id]') === null))
      if (!mine) {
        light(null)
        stopScroll()
        return undefined
      }
      const tab = el?.closest<HTMLElement>('[data-tab-id]') ?? null
      const target = targetOf(tab, dragged)
      light(target === null ? null : tab)
      scrollStrip(strip, x)
      return target
    },
    end() {
      light(null)
      stopScroll()
      for (const [strip, left] of kept) strip.scrollLeft = left
      kept.clear()
    },
  }
}
