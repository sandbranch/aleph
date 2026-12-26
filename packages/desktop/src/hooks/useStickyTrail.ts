import { useLayoutEffect, useState, type RefObject } from 'react'

// The sticky trail (ST1, docs/plans/sticky-trail.md): what has scrolled under
// the page's path once it holds at the top of the view. The title joins it
// as it scrolls out, then each row of the page's outline whose own line has
// gone under it while its children are still in view, outermost first.

/** A row the trail names: its block, and the row itself, to scroll back to. */
interface TrailRow {
  blockId: string
  rowKey: string
}

export interface StickyTrail {
  /** The path is held at the top of the view. */
  stuck: boolean
  /** The page's title has scrolled under it. */
  titleOut: boolean
  rows: TrailRow[]
}

const AT_REST: StickyTrail = { stuck: false, titleOut: false, rows: [] }

/**
 * Where the trail holds, in window pixels: its top, and the line its bottom
 * edge draws. A sticky offset counts from inside the scroller's padding. A
 * floating trail takes no room, and its path one line.
 */
export function trailLine(wrap: HTMLElement, scroller: HTMLElement): { top: number; line: number } {
  const top =
    scroller.getBoundingClientRect().top +
    (parseFloat(getComputedStyle(scroller).paddingTop) || 0) +
    (parseFloat(getComputedStyle(wrap).top) || 0)
  const height =
    wrap.offsetHeight || parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--trail-height')) || 0
  return { top, line: top + height }
}

/** Whether the outermost row found sits in the page's own outline. */
function inOutline(outermost: HTMLElement | null, page: HTMLElement): boolean {
  const above = outermost?.parentElement ?? null
  const windowHost = above?.classList.contains('outline-window-item') === true ? above.parentElement?.parentElement ?? null : null
  return (
    above === page ||
    windowHost === page ||
    (windowHost?.classList.contains('day-stream') === true && windowHost.parentElement === page)
  )
}

/** The rows of the page's outline open around the line, outermost first. */
function rowsUnder(page: HTMLElement, line: number): TrailRow[] {
  const box = page.getBoundingClientRect()
  // A row runs the column's width, so its middle meets the deepest row at
  // the line. A gap between rows is tried a little lower.
  let item: HTMLElement | null = null
  for (const dy of [2, 8]) {
    const hit = document
      .elementsFromPoint(box.left + box.width / 2, line + dy)
      .find((el) => el !== page && page.contains(el))
    item = hit?.closest<HTMLElement>('.outline-item') ?? null
    if (item) break
  }
  const rows: TrailRow[] = []
  let outermost: HTMLElement | null = null
  while (item && page.contains(item)) {
    const row = item.querySelector<HTMLElement>(':scope > .outline-item-row')
    const blockId = row?.dataset.rowBlockId
    const rowKey = row?.dataset.rowKey
    // A row listed in References or the walks under a row (a day's, in the
    // continuous calendar) is no place in the outline: the row they sit
    // under is.
    const listed = item.parentElement?.closest('.references-section') != null
    if (row && blockId && rowKey && !listed && row.getBoundingClientRect().bottom <= line + 1) {
      rows.unshift({ blockId, rowKey })
    }
    outermost = item
    item = item.parentElement?.closest<HTMLElement>('.outline-item') ?? null
  }
  // Only the page's own outline: its top rows sit straight in the page, or
  // in the window's wrappers on a windowed page (VZ1, stage 3), the
  // continuous calendar's days among them (VZ2). References, the day's
  // walks and the fields aren't under the title.
  return inOutline(outermost, page) ? rows : []
}

function read(wrap: HTMLElement, page: HTMLElement, scroller: HTMLElement, titleless: boolean): StickyTrail {
  const { top, line } = trailLine(wrap, scroller)
  const stuck = scroller.scrollTop > 0 && wrap.getBoundingClientRect().top <= top + 0.5
  if (!stuck) return AT_REST
  // A page with no title (the continuous calendar) reads its rows at once.
  if (titleless) return { stuck, titleOut: false, rows: rowsUnder(page, line) }
  // A formula's title at rest is its morph's run, the editor out of sight at its top (#1493).
  const title = page.querySelector<HTMLElement>('.hoist-title-morph.is-formula-rest, .hoist-title, .section-title')
  const titleOut = title !== null && title.getBoundingClientRect().bottom <= line
  return { stuck, titleOut, rows: titleOut ? rowsUnder(page, line) : [] }
}

function same(a: StickyTrail, b: StickyTrail): boolean {
  return (
    a.stuck === b.stuck &&
    a.titleOut === b.titleOut &&
    a.rows.length === b.rows.length &&
    a.rows.every((r, i) => r.rowKey === b.rows[i]?.rowKey)
  )
}

/**
 * Reads the trail at each scroll, and whenever the page's height changes (a
 * branch opened or closed under it). `ref` is the trail's own element, the
 * page's first child; `page` names the page, so a new one reads afresh.
 */
export function useStickyTrail(ref: RefObject<HTMLElement | null>, page: string, titleless = false): StickyTrail {
  const [trail, setTrail] = useState<StickyTrail>(AT_REST)
  useLayoutEffect(() => {
    const wrap = ref.current
    const pageEl = wrap?.parentElement
    const scroller = wrap?.closest<HTMLElement>('.app-main')
    if (!wrap || !pageEl || !scroller) return
    let frame = 0
    const measure = () => {
      frame = 0
      const next = read(wrap, pageEl, scroller, titleless)
      setTrail((prev) => (same(prev, next) ? prev : next))
    }
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure)
    }
    scroller.addEventListener('scroll', schedule, { passive: true })
    const observer = new ResizeObserver(schedule)
    observer.observe(pageEl)
    measure()
    return () => {
      scroller.removeEventListener('scroll', schedule)
      observer.disconnect()
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [ref, page, titleless])
  return trail
}

const reducedMotion =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

const scrollBehavior = (): ScrollBehavior => (reducedMotion?.matches === true ? 'auto' : 'smooth')

/**
 * The title's crumb: back to the top of the page, by the smooth scroll. The
 * crumb leaves the trail as the title scrolls back in, and a pressed crumb
 * holds focus: removed while it does, the browser stops the scroll where it
 * is (10.5 px short of the top, 2026-11-20). The press hands focus back
 * first.
 */
export function scrollToPageTop(from: HTMLElement | null): void {
  const held = document.activeElement
  if (held instanceof HTMLElement && from?.contains(held)) held.blur()
  from?.closest<HTMLElement>('.app-main')?.scrollTo({ top: 0, behavior: scrollBehavior() })
}

/** A row's crumb: the row, just under the trail (the scroller's padding). */
export function scrollToRow(from: HTMLElement | null, rowKey: string): void {
  const page = from?.parentElement
  page
    ?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(rowKey)}"]`)
    ?.scrollIntoView({ block: 'start', behavior: scrollBehavior() })
}
