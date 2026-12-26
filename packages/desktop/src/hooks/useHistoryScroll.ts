// Back, Forward and a return to a tab give a view back its scroll position,
// as a browser does. Each view's last offset is kept as the main column
// scrolls, keyed by the view itself, which is what the back and forward
// stacks and the tabs hold. Arriving by one of them, the offset is put back
// once the rows below it have loaded, and held while the rows above it
// finish loading; a new navigation leaves the column as it is.

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useNavigationContext, type AppView } from '../contexts/NavigationContext.js'
import { SCROLL_WANTED_EVENT } from '../lib/scroll-wanted.js'

/** How long a restore waits for the rows to reach the offset, in frames. */
const RESTORE_FRAMES = 60

/**
 * How long the offset is held once put back, in frames, unless you scroll,
 * press or type first. Rows above it still arriving (an open row's children,
 * a row's References, as late as the page's last read) grew the page, and
 * the browser, keeping what was on screen in place, moved the offset on: a
 * tab came back 159 px further down than it was left (2026-10-18).
 */
const HOLD_FRAMES = 180

/** Keep and restore the scroll of `scroller`, the main column. */
export function useHistoryScroll(scroller: RefObject<HTMLElement | null>): void {
  const { view, lastMove } = useNavigationContext()
  const offsets = useRef(new WeakMap<AppView, number>())
  const current = useRef<AppView>(view)

  useLayoutEffect(() => {
    // From the commit on, a scroll belongs to the view on screen: the clamp
    // a shorter page causes is the new view's, not the old one's.
    current.current = view
    if (lastMove === 'push') return
    const top = offsets.current.get(view)
    const el = scroller.current
    if (top === undefined || el === null) return
    let frames = 0
    let held = 0
    let raf = 0
    // The browser's scroll anchoring is what moves the offset as rows arrive
    // above it: off while the offset is held.
    const anchoring = el.style.overflowAnchor
    el.style.overflowAnchor = 'none'
    const stop = () => {
      cancelAnimationFrame(raf)
      el.style.overflowAnchor = anchoring
      el.removeEventListener('wheel', stop)
      el.removeEventListener('pointerdown', stop)
      el.removeEventListener(SCROLL_WANTED_EVENT, stop)
      window.removeEventListener('keydown', stop, true)
    }
    // The page loads its rows after it mounts: wait for them to reach the
    // offset, and give up at the deepest it allows; then hold it while the
    // rows above it arrive. Anything the user does meanwhile wins.
    const step = () => {
      frames += 1
      const room = el.scrollHeight - el.clientHeight
      if (room >= top) {
        if (Math.abs(el.scrollTop - top) >= 1) el.scrollTop = top
        held += 1
        if (held >= HOLD_FRAMES) {
          stop()
          return
        }
      } else if (frames >= RESTORE_FRAMES) {
        el.scrollTop = room
        stop()
        return
      }
      raf = requestAnimationFrame(step)
    }
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('pointerdown', stop)
    el.addEventListener(SCROLL_WANTED_EVENT, stop)
    window.addEventListener('keydown', stop, true)
    raf = requestAnimationFrame(step)
    return stop
  }, [view, lastMove, scroller])

  useEffect(() => {
    const el = scroller.current
    if (el === null) return
    const onScroll = () => offsets.current.set(current.current, el.scrollTop)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
    }
  }, [scroller])
}
