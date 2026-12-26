import { useEffect, useLayoutEffect, useRef } from 'react'
import { beforeWritingModeChange, useWritingMode } from '../contexts/WritingModeContext.js'
import { caretRect } from '../lib/caret-lines.js'
import { tokenMs } from '../lib/css-tokens.js'
import { scrollOutlineTo, settleOutline } from '../lib/outline-scroll.js'

// Writing mode's typewriter scrolling (docs/plans/writing-mode.md, part 2).
// The line with the caret sits at 45% of the window's height, and the page
// moves under it. It follows the keyboard: a key's change to the caret, a new
// line, Enter, an arrow, a paste, an undo. It leaves the pointer alone: a
// click puts the caret where it lands, a scroll by hand goes anywhere, and the
// next key brings the line back to its height. The page has room above and
// below in the mode (styles/writing-mode.css), so its first line and its last
// row reach that height too.
//
// The move lands in the frame of the change, with no slide: a measure is
// asked for once the code that moved the caret has run (a microtask, then a
// frame), so it reads the caret after a row's landing and the drawn caret's
// own measure, both asked for earlier in that frame; and the page's column
// changing size (a row made or gone) measures again after that frame's
// layout, before it paints. It reads the caret's box, and
// moves the scroll through `scrollOutlineTo`, so a row window on the page
// keeps the move in its own corrections. The window's corrections come first
// (`settleOutline`): two answers to one shift moved the line twice.

/** How far down the window the caret's line sits, as a share of its height. */
export const TYPEWRITER_LINE = 0.45

/** What took the page's hold or gave it back: a key, a wheel, a press. */
export type HoldSignal = 'key' | 'wheel' | 'pointer'

const holdListeners = new Set<(signal: HoldSignal, event: Event) => void>()

/**
 * Hear what the hold hears: a key that brings the line back, and the wheel or
 * a press that lets the page go. The dimming (`useWritingDim`) follows the
 * same signal, so the two never disagree on when the person is reading.
 * Returns the way to stop.
 */
export function onHoldSignal(fn: (signal: HoldSignal, event: Event) => void): () => void {
  holdListeners.add(fn)
  return () => {
    holdListeners.delete(fn)
  }
}

/** Keys that move nothing alone. */
const MODIFIERS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn'])

/** A line on screen: its top and its height, in client pixels. */
interface LineBox {
  top: number
  height: number
}

/** The page's scroller: the main column, never the side pane's. */
function pageScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
}

/**
 * The line the caret is on in the page, or null when the page holds none: in
 * a row's text or the title's, the line the selection's moving end shows (a
 * wrapped row's own line, not its first); a row that takes the caret with no
 * text (a pill row, the add row) is one line.
 */
function caretLineIn(scroller: HTMLElement): LineBox | null {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || !scroller.contains(el)) return null
  if (el.isContentEditable) {
    const sel = window.getSelection()
    const node = sel?.focusNode
    if (!sel || !node || !el.contains(node)) return null
    // An empty row has no character on either side: its box is its one line.
    const box = caretRect(el, node, sel.focusOffset) ?? el.getBoundingClientRect()
    return { top: box.top, height: box.height }
  }
  if (el.matches('.pill-widget, .outline-item-add-row')) {
    const box = el.getBoundingClientRect()
    return { top: box.top, height: box.height }
  }
  return null
}

/** Where a line's middle has to be, in client pixels, in a window `windowHeight` tall. */
function typewriterY(windowHeight: number): number {
  return windowHeight * TYPEWRITER_LINE
}

/** The scroll offset that puts `line`'s middle at `y`; null when it is there within half a pixel. */
function scrollToPlace(scrollTop: number, line: LineBox, y: number): number | null {
  const delta = line.top + line.height / 2 - y
  return Math.abs(delta) < 0.5 ? null : scrollTop + delta
}

/** What a change of mode keeps on screen: the caret's line, else the row at the caret's height. */
interface Kept {
  /** The row or title kept, when the page held no caret. */
  el: Element | null
  /** Where its middle (the caret's line) or its top (a row) stood, in client pixels. */
  y: number
}

/** The thing to keep on screen through a change of mode, and where it stands now. */
function keptNow(): Kept | null {
  const scroller = pageScroller()
  if (scroller === null) return null
  const caret = caretLineIn(scroller)
  if (caret !== null) return { el: null, y: caret.top + caret.height / 2 }
  const column = scroller.firstElementChild?.getBoundingClientRect()
  if (column === undefined) return null
  const y = typewriterY(window.innerHeight)
  // Every element at the point, top first: a dialog over the page (the palette) is passed over.
  for (const hit of document.elementsFromPoint(column.left + column.width / 2, y)) {
    if (!scroller.contains(hit)) continue
    const row = hit.closest('.outline-item-row, .hoist-title-wrapper')
    if (row !== null) return { el: row, y: row.getBoundingClientRect().top }
  }
  return null
}

/**
 * Keep a line at `y` now, and each frame while the page's column travels to
 * its place, until the person takes over (a key, a click, a scroll by hand, a
 * focus): going out, where nothing holds the line, and going in with no caret
 * in the page. `find` reads where the line stands now, or null. Returns the
 * way to stop.
 */
function settle(scroller: HTMLElement, find: () => number | null, y: number): () => void {
  const keep = () => {
    const at = find()
    if (at !== null && Math.abs(at - y) >= 0.5) scrollOutlineTo(scroller, scroller.scrollTop + at - y)
  }
  keep()
  const until = performance.now() + tokenMs('--motion-travel')
  let raf = 0
  const stop = () => {
    cancelAnimationFrame(raf)
    for (const type of TAKEOVERS) document.removeEventListener(type, stop, true)
  }
  const step = () => {
    settleOutline(scroller)
    keep()
    if (performance.now() < until) raf = requestAnimationFrame(step)
    else stop()
  }
  for (const type of TAKEOVERS) document.addEventListener(type, stop, { capture: true, passive: true })
  raf = requestAnimationFrame(step)
  return stop
}

/** What ends a change of mode's settling: the person takes over. */
const TAKEOVERS = ['keydown', 'pointerdown', 'wheel', 'focusin'] as const

/**
 * How long after a change the line is read again each frame, in ms. A row
 * window's rows can move a frame or two after the change with no key and no
 * change in the column's size (a long page's rows placed again once the rows
 * the move brought in are drawn): read once, the line stayed a few pixels off
 * until the next key.
 */
const RECHECK_MS = 300

/**
 * Hold the caret's line at its height while the window is in writing mode.
 * Returns the way to stop.
 */
function holdTheLine(): () => void {
  // The page follows the caret: from the start and from each key, until a
  // click or a scroll by hand.
  let follow = true
  let frame = 0
  let asking = false
  let recheckUntil = 0

  const measure = () => {
    frame = 0
    if (!follow) return
    const scroller = pageScroller()
    if (scroller === null) return
    settleOutline(scroller)
    const line = caretLineIn(scroller)
    if (line !== null) {
      const top = scrollToPlace(scroller.scrollTop, line, typewriterY(window.innerHeight))
      if (top !== null) scrollOutlineTo(scroller, top)
    }
    if (performance.now() < recheckUntil) frame = requestAnimationFrame(measure)
  }
  const schedule = () => {
    if (!follow) return
    recheckUntil = performance.now() + RECHECK_MS
    if (frame !== 0 || asking) return
    asking = true
    queueMicrotask(() => {
      asking = false
      if (follow && frame === 0) frame = requestAnimationFrame(measure)
    })
  }
  const drop = () => {
    if (frame !== 0) cancelAnimationFrame(frame)
    frame = 0
  }

  // A key: follow again. A frame asked for by an earlier change waits for
  // this key's own work (a landing asked for in its handler), so it is asked
  // for again after it.
  const onKeyDown = (e: KeyboardEvent) => {
    if (MODIFIERS.has(e.key)) return
    follow = true
    drop()
    for (const fn of holdListeners) fn('key', e)
  }
  // After the key's handlers: a key that moved no caret (after a scroll by
  // hand, an arrow at the text's end) still brings the line back.
  const onKeyDone = (e: KeyboardEvent) => {
    if (!MODIFIERS.has(e.key)) schedule()
  }
  const leave = (e: Event) => {
    follow = false
    drop()
    for (const fn of holdListeners) fn(e.type === 'wheel' ? 'wheel' : 'pointer', e)
  }
  // The page's column changing size moves the caret's line with no key: a
  // row made or gone, a row window's rows mounting at heights it had only
  // estimated, the room the mode adds, rows wrapping again as the column
  // widens. The observer reports after the frame's layout and before its
  // paint, after every frame callback, so the line holds in the frame of the
  // change, a caret placed by a frame callback (a row's focus) included.
  const resizes = new ResizeObserver(() => {
    if (!follow) return
    recheckUntil = performance.now() + RECHECK_MS
    drop()
    measure()
  })
  const column = pageScroller()?.firstElementChild
  if (column) resizes.observe(column)

  const doc: Array<[string, EventListener]> = [
    ['keydown', onKeyDown as EventListener],
    ['pointerdown', leave],
    ['wheel', leave],
    ['selectionchange', schedule],
    ['input', schedule],
    ['focusin', schedule],
    ['compositionupdate', schedule],
  ]
  for (const [type, fn] of doc) document.addEventListener(type, fn, { capture: true, passive: true })
  window.addEventListener('keydown', onKeyDone)
  window.addEventListener('resize', schedule)
  // The column travels and its rows wrap again as the mode comes in.
  schedule()
  return () => {
    for (const [type, fn] of doc) document.removeEventListener(type, fn, { capture: true })
    window.removeEventListener('keydown', onKeyDone)
    window.removeEventListener('resize', schedule)
    resizes.disconnect()
    drop()
  }
}

/**
 * Writing mode's typewriter scrolling, mounted once for the window. Going in
 * brings the caret's line to its height; going out keeps it where it stands
 * on screen, if the page can scroll there. With no caret in the page, the row
 * at the caret's height stays where it was.
 */
export function useTypewriterScroll(): void {
  const { on } = useWritingMode()
  const kept = useRef<Kept | null>(null)
  useEffect(
    () =>
      beforeWritingModeChange(() => {
        kept.current = keptNow()
      }),
    [],
  )

  const was = useRef(on)
  useLayoutEffect(() => {
    if (was.current === on) return
    was.current = on
    const before = kept.current
    kept.current = null
    const scroller = pageScroller()
    if (scroller === null) return
    const line = caretLineIn(scroller)
    if (on && line !== null) {
      // In the frame the mode comes in; the hold keeps it there as the column travels.
      const top = scrollToPlace(scroller.scrollTop, line, typewriterY(window.innerHeight))
      if (top !== null) scrollOutlineTo(scroller, top)
      return
    }
    if (before === null) return
    const caret = () => {
      const now = caretLineIn(scroller)
      return now === null ? null : now.top + now.height / 2
    }
    const row = before.el
    if (row === null) return settle(scroller, caret, before.y)
    return settle(scroller, () => (row.isConnected ? row.getBoundingClientRect().top : null), before.y)
  }, [on])

  useEffect(() => (on ? holdTheLine() : undefined), [on])
}
