// How overlays arrive and leave (docs/design-system.md, D29).
//
// An overlay grows from the point it was summoned from and leaves back
// towards it: `popFrom` gives that point as a `transform-origin`, with the
// direction of the 2px drop that `aleph-pop` and `aleph-leave` run
// (primitives.css).
//
// Leaving is the harder half. Every overlay is conditionally mounted by its
// caller, often a level or two above the primitive that paints it, and some
// callers unmount by returning null, so an exit can't wait on React. Holding
// the live overlay mounted through its exit would also keep its listeners,
// its focus and its outside-click handling alive for that time. So the live
// overlay goes at once, as it always has, and `leaveAsCopy` shows a copy of
// it that plays the leave animation and removes itself.
//
// The copies live in one closed shadow root, so no lookup finds them:
// `document.querySelector`, a Playwright locator (strict mode failed on a
// picker reopened while its copy faded) and the focus keeper all see the
// document as though the overlay were gone. The root carries the page's own
// rules, so a copy computes the same styles. A `position: fixed` overlay's
// copy sits where the overlay sat by those rules alone (measured: no
// difference but the live one's focus ring). An overlay positioned any other
// way, from an ancestor or a transform (the Map's search list under its
// field, a world place's card on its marker), would lay out from the window's
// corner, so its copy is pinned, fixed, at the box the overlay was drawn in.
// The layer is inert and hidden from assistive tech.

import { pageSheet } from './page-sheet.js'

/** Where an overlay grows from: `anchor` (the click, the caret, the trigger)
 *  in the overlay's own box, and which way its 2px drop runs. An overlay
 *  whose anchor is below its middle flipped above it, so it rises. */
export function popFrom(
  anchor: { x: number; y: number },
  box: { left: number; top: number; height: number },
): { transformOrigin: string; popDy: string } {
  const flipped = anchor.y > box.top + box.height / 2
  return {
    transformOrigin: `${Math.round(anchor.x - box.left)}px ${Math.round(anchor.y - box.top)}px`,
    popDy: flipped ? '2px' : '-2px',
  }
}

// The longest leave is `--motion-quick`. The copy goes when its animations
// end, or after this at the latest, should they never run (a window macOS
// reports as covered stops producing frames).
const LEAVE_FALLBACK_MS = 1000

/**
 * Shows an inert copy of `el` that plays the leave animation, then removes
 * itself. Call it while React is removing the overlay (a layout effect's
 * cleanup), when the element is still whole and in place.
 */
export function leaveAsCopy(el: HTMLElement): void {
  // Nothing to play where nothing animates (jsdom).
  if (typeof el.getAnimations !== 'function') return
  // Copied now, while the overlay is intact. A clone keeps inputs' values
  // but no scroll offsets, which are read here and put back below.
  const copy = el.cloneNode(true) as HTMLElement
  const scrolled = scrollOffsets(el)
  const pin = pinnedBox(el)

  // After the commit that removes the overlay. If it is still in place, the
  // unmount was StrictMode's rehearsal, which mounts it again at once.
  queueMicrotask(() => {
    if (el.isConnected) return
    copy.setAttribute('data-leaving', '')
    for (const [property, value] of pin) copy.style.setProperty(property, value)
    leaveLayer().append(copy)
    if (scrolled.length > 0) {
      const nodes = [copy, ...copy.querySelectorAll('*')]
      for (const { index, top, left } of scrolled) {
        const node = nodes[index]
        if (node === undefined) continue
        node.scrollTop = top
        node.scrollLeft = left
      }
    }

    let removed = false
    const remove = () => {
      if (removed) return
      removed = true
      copy.remove()
    }
    // Only the leave's own clock counts. A scrolling list's edge fade
    // (`overlay-scroll-fade`, D87) runs on its scroll, which a copy never moves, so it never ends.
    const leaving = copy
      .getAnimations({ subtree: true })
      .filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().endTime !== Infinity)
    if (leaving.length === 0) {
      remove()
      return
    }
    void Promise.allSettled(leaving.map((a) => a.finished)).then(remove)
    window.setTimeout(remove, LEAVE_FALLBACK_MS)
  })
}

/**
 * The inline style that holds a copy of `el` at the box it is drawn in, read
 * while it is still in place; none for a fixed overlay, whose own rules place
 * its copy. The box already holds any `translate` (Places here's -50%), so the
 * copy takes none.
 */
function pinnedBox(el: HTMLElement): Array<[string, string]> {
  if (getComputedStyle(el).position === 'fixed') return []
  const box = el.getBoundingClientRect()
  return [
    ['inset', 'auto'],
    ['position', 'fixed'],
    ['left', `${box.left}px`],
    ['top', `${box.top}px`],
    ['width', `${box.width}px`],
    ['height', `${box.height}px`],
    ['margin', '0'],
    ['translate', 'none'],
    ['box-sizing', 'border-box'],
  ]
}

let layer: { host: HTMLElement; root: ShadowRoot } | null = null

/** The closed shadow root the copies play in, carrying the page's rules. */
function leaveLayer(): ShadowRoot {
  if (!layer?.host.isConnected) {
    const host = document.createElement('div')
    // No box of its own: the copies lay out as children of <body>.
    host.style.display = 'contents'
    host.inert = true
    host.setAttribute('aria-hidden', 'true')
    document.body.append(host)
    layer = { host, root: host.attachShadow({ mode: 'closed' }) }
  }
  const sheet = pageSheet()
  if (layer.root.adoptedStyleSheets[0] !== sheet) layer.root.adoptedStyleSheets = [sheet]
  return layer.root
}

/** The scroll offsets inside `el`, by position in document order. */
function scrollOffsets(el: HTMLElement): Array<{ index: number; top: number; left: number }> {
  const out: Array<{ index: number; top: number; left: number }> = []
  const nodes = [el, ...el.querySelectorAll('*')]
  nodes.forEach((node, index) => {
    if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
      out.push({ index, top: node.scrollTop, left: node.scrollLeft })
    }
  })
  return out
}
