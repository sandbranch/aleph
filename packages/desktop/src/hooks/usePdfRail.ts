import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import { animate } from 'motion/react'
import type { PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { SPRING, prefersReducedMotion } from '../lib/motion.js'
import { holdExtent, holdPagePoint, pagePointAt, paperBox, railFrame, type RailPlan } from '../lib/pdf-motion.js'

// The PDF viewer's thumbnails rail (design-system D94, U4 drift 9, Step 25c):
// it slides in from the sheet's left edge and back out on the row spring, as
// the app's sidebar does (motion rule 5), and pushes the pane's left edge with
// it. At the fit, the pages re-fit on the same move: `.pdfViewer` is pinned to
// its starting width and scaled each frame to the fit for the pane's width
// then, round the paper's left edge and the view's top, so the gap between the
// rail and the paper holds. One spring writes the rail, the pane's edge and the
// pages, so they can't drift apart by a frame. pdf.js re-fits, and draws, once,
// when the move lands; the thumbnails wait for it too, since both draw on the
// main thread that drives the move. A press during the move lands it first
// (rule 2), and under reduced motion the rail and the pages change in one frame.

/** `.pdf-viewer-rail`'s width (pdf-viewer.css): how far the pane's left edge travels. */
const RAIL_WIDTH = 180
/** pdf.js's scale preset that fits a page to the width. */
const PAGE_WIDTH = 'page-width'
/** The move's spring comes to rest this close to its end, in px, so the landing adds nothing to pdf.js's own rounding of the fit. */
const REST_PX = 0.01

/** Whether the rail shows, remembered while the app runs. */
let railShown = false

/** A move under way. */
interface Move {
  plan: RailPlan
  /** The pane's `clientWidth` at the press, which `.pdfViewer` is pinned to at the fit. */
  width: number
  /** Whether its first frame was set. */
  started: boolean
  controls: { stop: () => void } | null
  /** The frame request that starts the spring, until it has run. */
  frame: number | null
  /** Removes the box that holds the pane's scrollable area. */
  release: (() => void) | null
}

/** The move from where the viewer is now: the pane's edge from and to, and, when the pages fit, the scale they end at and the point they scale round. */
function planOf(pane: HTMLElement, viewer: PDFViewer | null, fits: boolean, opening: boolean): RailPlan {
  const from = opening ? 0 : RAIL_WIDTH
  const to = opening ? RAIL_WIDTH : 0
  const sheet = pane.querySelector<HTMLElement>('.pdfViewer')
  const page = viewer === null || sheet === null ? null : sheet.querySelector<HTMLElement>(`:scope > .page[data-page-number="${viewer.currentPageNumber}"]`)
  if (!fits || sheet === null || page === null) return { from, to, opening, fits: false, ox: 0, oy: 0, scale: 1 }
  const paper = paperBox(page)
  const v = sheet.getBoundingClientRect()
  // The fit's gap is the same at both widths, so the new paper is the old one plus the rail's width, or less it.
  const delta = opening ? -RAIL_WIDTH : RAIL_WIDTH
  return { from, to, opening, fits: true, ox: paper.left - v.left, oy: pane.getBoundingClientRect().top - v.top, scale: 1 + delta / paper.width }
}

/** Set what the move shows with the pane's left edge at `left`. */
function frameAt(pane: HTMLElement, rail: HTMLElement | null, plan: RailPlan, left: number): void {
  const f = railFrame(plan, left)
  pane.style.left = `${left}px`
  if (rail !== null) rail.style.translate = `${f.railTranslate}%`
  const sheet = pane.querySelector<HTMLElement>('.pdfViewer')
  if (f.transform !== null && sheet !== null) sheet.style.transform = f.transform
}

/**
 * The move's end, in one synchronous block so the next painted frame shows the
 * picture the last one did: the page point at the pane's top centre is read
 * while the pages are still drawn scaled, every inline style goes, pdf.js
 * re-fits to the final width at the fit, and the point is scrolled back.
 */
function settle(pane: HTMLElement, rail: HTMLElement | null, move: Move, viewer: PDFViewer | null): number {
  const r = pane.getBoundingClientRect()
  const at = { x: r.left + pane.clientWidth / 2, y: r.top + 1 }
  const point = pagePointAt(pane, at)
  pane.style.left = ''
  pane.style.overflowX = ''
  // A rail that slid out stays out until it unmounts, a render later.
  if (rail !== null) rail.style.translate = move.plan.opening ? '' : '-100%'
  const sheet = pane.querySelector<HTMLElement>('.pdfViewer')
  if (sheet !== null) {
    sheet.style.transform = ''
    sheet.style.width = ''
  }
  move.release?.()
  if (move.plan.fits && viewer?.pdfDocument) viewer.currentScaleValue = PAGE_WIDTH
  if (point !== null) holdPagePoint(pane, point, at)
  return pane.clientWidth
}

export interface PdfRailOptions {
  paneRef: RefObject<HTMLElement | null>
  railRef: RefObject<HTMLElement | null>
  /** pdf.js's viewer, once made. */
  viewer: () => PDFViewer | null
  /** Whether the zoom is the fit to the pane's width. */
  fitsWidth: MutableRefObject<boolean>
  /** Lands what else moves the pages (the zoom step's tween) before the rail moves. */
  beforeTravel: () => void
}

export interface PdfRail {
  /** The rail's target: it drives the pane's `.has-rail` and the button's pressed look. */
  shown: boolean
  /** Whether the rail is in the page, held through its leave. */
  mounted: boolean
  /** Whether the thumbnails may draw: false during a move. */
  drawing: boolean
  /** True while a move runs: the pane's resizes are the move's. */
  moving: MutableRefObject<boolean>
  /**
   * The pane's width the last landing left, which it re-fit the pages to: a
   * resize to it is the landing's, and needs no refit. Cleared when a move
   * starts; the viewer clears it when it sees another width.
   */
  landedWidth: MutableRefObject<number | null>
  toggle: () => void
  /** Finish a running move now. */
  land: () => void
}

export function usePdfRail({ paneRef, railRef, viewer, fitsWidth, beforeTravel }: PdfRailOptions): PdfRail {
  const [shown, setShown] = useState(railShown)
  const [mounted, setMounted] = useState(railShown)
  const [drawing, setDrawing] = useState(true)
  // Raised at each planned move, so its first frame is set before paint.
  const [travel, setTravel] = useState(0)
  const moving = useRef(false)
  const landedWidth = useRef<number | null>(null)
  const move = useRef<Move | null>(null)

  const land = useCallback(() => {
    const current = move.current
    if (current === null) return
    move.current = null
    if (current.frame !== null) cancelAnimationFrame(current.frame)
    current.controls?.stop()
    const pane = paneRef.current
    if (pane !== null && current.started) landedWidth.current = settle(pane, railRef.current, current, viewer())
    moving.current = false
    setDrawing(true)
    if (!current.plan.opening) setMounted(false)
  }, [paneRef, railRef, viewer])

  const toggle = useCallback(() => {
    beforeTravel()
    land()
    const target = !shown
    railShown = target
    landedWidth.current = null
    const pane = paneRef.current
    if (pane === null || prefersReducedMotion()) {
      setShown(target)
      setMounted(target)
      setDrawing(true)
      return
    }
    const pdf = viewer()
    const plan = planOf(pane, pdf, fitsWidth.current && Boolean(pdf?.pdfDocument), target)
    // The refit clears the selection, as it did in this same frame before the move.
    if (plan.fits) window.getSelection()?.removeAllRanges()
    move.current = { plan, width: pane.clientWidth, started: false, controls: null, frame: null, release: null }
    moving.current = true
    setShown(target)
    setMounted(true)
    setDrawing(false)
    setTravel((n) => n + 1)
  }, [beforeTravel, land, shown, paneRef, viewer, fitsWidth])

  // The move's first frame, before paint, so no frame shows its end early; then the spring.
  useLayoutEffect(() => {
    const current = move.current
    const pane = paneRef.current
    if (current === null || current.started || pane === null) return
    current.started = true
    const { plan } = current
    const rail = railRef.current
    frameAt(pane, rail, plan, plan.from)
    const sheet = pane.querySelector<HTMLElement>('.pdfViewer')
    if (plan.fits && sheet !== null) {
      // The scaled pages can overhang the pane by a few px while it widens.
      pane.style.overflowX = 'hidden'
      sheet.style.width = `${current.width}px`
      current.release = holdExtent(pane)
    }
    // The spring's clock starts at the first frame it paints, that frame's time
    // its zero, so the first frame after a press shows where the move starts.
    current.frame = requestAnimationFrame((zero) => {
      current.frame = null
      if (move.current !== current) return
      const controls = animate(plan.from, plan.to, {
        ...SPRING.row,
        restDelta: REST_PX,
        onUpdate: (left: number) => {
          if (move.current === current) frameAt(pane, rail, plan, left)
        },
        onComplete: () => {
          if (move.current === current) land()
        },
      })
      controls.time = Math.max(0, performance.now() - zero) / 1000
      current.controls = controls
    })
  }, [travel, paneRef, railRef, land])

  // Closing the viewer stops the spring; nothing writes to the page after that.
  useEffect(
    () => () => {
      const current = move.current
      move.current = null
      if (current?.frame != null) cancelAnimationFrame(current.frame)
      current?.controls?.stop()
    },
    [],
  )

  return useMemo(() => ({ shown, mounted, drawing, moving, landedWidth, toggle, land }), [shown, mounted, drawing, toggle, land])
}
