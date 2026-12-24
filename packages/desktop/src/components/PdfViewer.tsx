import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import { createPortal } from 'react-dom'
import { AnnotationMode, type PDFDocumentProxy } from 'pdfjs-dist'
import { EventBus, PDFFindController, PDFLinkService, PDFViewer as PdfJsViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import '../assets/pdfjs/pdf-viewer-vendor.css'
import { formatNoterPage, passageText, type Clipping, type NoterPlace, present } from '@aleph/shared'
import { useEscapeLayer } from '../hooks/useEscapeLayer.js'
import { usePdfRail } from '../hooks/usePdfRail.js'
import { usePdfZoom } from '../hooks/usePdfZoom.js'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import { effectiveKeys, eventMatches } from '../lib/keymap.js'
import { isQuickLookSpace } from '../lib/quick-look.js'
import { popFrom } from '../lib/overlay-motion.js'
import { TextInput } from './buttons/TextInput.js'
import { drawPage, loadPdf } from '../lib/pdf.js'
import { findPassage } from '../lib/pdf-passage.js'
import { paneCentre } from '../lib/pdf-motion.js'
import { assetUrl } from '../lib/render-links.js'
import { bridgeBump } from '../services/data-version-bridge.js'
import { localDataService } from '../services/local-data-service.js'
import { EmptyState } from './EmptyState.js'
import { Icon } from './Icon.js'
import { ZoomControls } from './ZoomControls.js'
import { Button } from './buttons/Button.js'

// Aleph's PDF viewer (MD2, MD2b, docs/plans/media-figures.md), in the
// lightbox's place for a PDF: pdf.js's component viewer (the pages drawn as
// they scroll into view, the text layer for selection and search, the
// annotation layer for a PDF's own links) under Aleph's chrome: a toolbar
// with the thumbnails toggle, the find field, the page and the zoom; a rail
// of thumbnails Aleph draws itself; and, on a selection, one button that
// clips the passage as a quote block under the host row. Every clipping of
// the PDF, wherever it is, is marked on its page as the page draws, its
// passage found in the text layer; opened at a clipping, the viewer scrolls
// there and pulses its mark.

/** How long the Clip button shows its tick. */
const CLIPPED_MS = 1200
/** How long the clipping the viewer opened on pulses. */
const PULSE_MS = 1800
/** A thumbnail's width, in the rail. */
const THUMB_WIDTH = 148
/** The viewer's scale preset that fits a page to the width. */
const PAGE_WIDTH = 'page-width'
/** Pinch steps once this much wheel delta adds up. */
const PINCH_STEP = 24
/** The Clip button's height, and its gap from the selection. */
const CLIP_BUTTON_HEIGHT = 28
const CLIP_BUTTON_GAP = 8

/** pdf.js's find states (`FindState`). */
const FIND_NOT_FOUND = 1
const FIND_PENDING = 3

interface Selected {
  text: string
  place: NoterPlace
  /** Where the button pops. */
  x: number
  y: number
  /** The selection's edge the button stands by: its bottom when the button is below it, its top when above. */
  edgeY: number
}

interface PdfViewerProps {
  path: string
  label: string
  /** The row whose PDF this is: a clipping lands under it. */
  hostId: string
  /** Open there, scrolled to the place; with `passage`, the passage's mark pulses. */
  place?: NoterPlace | undefined
  passage?: string | undefined
  /** A passage was clipped under the host: the host's row shows its children. */
  onClipped?: (() => void) | undefined
  /** Opened by Space on a selected row (Quick Look, #146): Space closes it too. */
  spaceCloses?: boolean | undefined
  onClose: () => void
}

/** Scroll `place` into view: the page, at the height down it, in the page's own units. */
async function scrollTo(viewer: PdfJsViewer, pdf: PDFDocumentProxy, place: NoterPlace): Promise<void> {
  const pageNumber = Math.min(Math.max(1, place.page), pdf.numPages)
  const page = await pdf.getPage(pageNumber)
  const [x0, y0, x1, y1] = page.view as [number, number, number, number]
  const top = y1 - (place.top ?? 0) * (y1 - y0)
  const left = place.left === null ? null : x0 + place.left * (x1 - x0)
  viewer.scrollPageIntoView({ pageNumber, destArray: [null, { name: 'XYZ' }, left, top, null] })
}

/** The point `offset` characters into `el`'s text, walking its text nodes. */
function pointAt(el: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let left = offset
  let last: Text | null = null
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    const length = node.data.length
    if (left <= length) return [node, left]
    left -= length
    last = node
  }
  return last === null ? [el, 0] : [last, last.data.length]
}

/**
 * Draw the marks of `clippings` on page `pageNumber`: a layer under the
 * page's text layer, one box per rectangle of each passage found in the
 * page's text (`findPassage`). The clipping whose passage is `current`
 * takes the pulse. Returns the first box of the current clipping.
 */
function paintPage(container: HTMLElement, pageNumber: number, clippings: readonly Clipping[], current: string | null): HTMLElement | null {
  const pageEl = container.querySelector<HTMLElement>(`.page[data-page-number="${pageNumber}"]`)
  const textLayer = pageEl?.querySelector<HTMLElement>('.textLayer') ?? null
  if (pageEl === null || textLayer === null) return null
  let layer = pageEl.querySelector<HTMLElement>('.pdf-clip-layer')
  if (layer === null) {
    layer = document.createElement('div')
    layer.className = 'pdf-clip-layer'
    pageEl.insertBefore(layer, textLayer)
  } else {
    layer.replaceChildren()
  }
  const onPage = clippings.filter(c => c.place.page === pageNumber)
  if (onPage.length === 0) return null
  // The page's text, the spans joined by line breaks, each span's span of it.
  const spans = [...textLayer.querySelectorAll<HTMLElement>(':scope > span')]
  let text = ''
  const bounds: Array<[number, number]> = []
  for (const span of spans) {
    const t = span.textContent
    bounds.push([text.length, text.length + t.length])
    text += `${t}\n`
  }
  // The layer fills the page's padding box, inside pdf.js's transparent
  // border, so the boxes are measured from there.
  const outer = pageEl.getBoundingClientRect()
  const pageBox = {
    left: outer.left + pageEl.clientLeft,
    top: outer.top + pageEl.clientTop,
    width: pageEl.clientWidth,
    height: pageEl.clientHeight,
  }
  let firstCurrent: HTMLElement | null = null
  for (const clipping of onPage) {
    const found = findPassage(text, clipping.passage)
    if (found === null) continue
    const [start, end] = found
    const isCurrent = current !== null && clipping.passage === current
    for (const [i, [from, to]] of bounds.entries()) {
      if (to <= start || from >= end) continue
      const span = present(spans[i])
      const range = document.createRange()
      const [sn, so] = pointAt(span, Math.max(0, start - from))
      const [en, eo] = pointAt(span, Math.min(to - from, end - from))
      range.setStart(sn, so)
      range.setEnd(en, eo)
      for (const r of range.getClientRects()) {
        if (r.width === 0 || r.height === 0) continue
        const box = document.createElement('div')
        box.className = isCurrent ? 'pdf-clip-box is-current' : 'pdf-clip-box'
        box.dataset['clipId'] = clipping.id
        box.style.left = `${((r.left - pageBox.left) / pageBox.width) * 100}%`
        box.style.top = `${((r.top - pageBox.top) / pageBox.height) * 100}%`
        box.style.width = `${(r.width / pageBox.width) * 100}%`
        box.style.height = `${(r.height / pageBox.height) * 100}%`
        layer.appendChild(box)
        if (isCurrent && firstCurrent === null) firstCurrent = box
      }
    }
  }
  return firstCurrent
}

/**
 * The Clip button, at the end of its selection. It grows from that point and,
 * when the selection is let go (`letGo`, set by the viewer), leaves as a menu
 * does over `quick` (D29); with the viewer it goes at once, `letGo` being
 * cleared as the button mounts.
 */
function ClipButton({ selected, clipped, letGo, onClip }: { selected: Selected; clipped: boolean; letGo: MutableRefObject<boolean>; onClip: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  useOverlayLeave(ref, () => letGo.current)
  useLayoutEffect(() => {
    letGo.current = false
  }, [letGo])
  // Its right edge stands at the selection's end (`translate: -100% 0`).
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { transformOrigin, popDy } = popFrom({ x: selected.x, y: selected.edgeY }, { left: selected.x - el.offsetWidth, top: selected.y, height: el.offsetHeight })
    el.style.transformOrigin = transformOrigin
    el.style.setProperty('--pop-dy', popDy)
  }, [selected.x, selected.y, selected.edgeY])
  return (
    <button
      ref={ref}
      type="button"
      className="overlay-surface pdf-clip-button"
      style={{ left: selected.x, top: selected.y }}
      title="Clip as a quote under the row"
      // The selection stays.
      onMouseDown={(e) => { e.preventDefault() }}
      onClick={onClip}
    >
      <Icon name={clipped ? 'checkmark' : 'text_quote'} size={16} />
      {clipped ? 'Clipped' : 'Clip'}
    </button>
  )
}

/** One thumbnail in the rail, drawn once it scrolls into view and the rail is not moving (`drawing`). */
function Thumb({ url, page, current, drawing, onClick }: { url: string; page: number; current: boolean; drawing: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawn = useRef(false)
  useEffect(() => {
    const el = ref.current
    const canvas = canvasRef.current
    if (!el || !canvas || !drawing) return
    const observer = new IntersectionObserver(entries => {
      if (drawn.current || !entries.some(e => e.isIntersecting)) return
      drawn.current = true
      void drawPage(url, page, canvas, THUMB_WIDTH).catch(() => { /* why: a thumbnail that won't draw stays blank; the page opens in the viewer. */ })
      observer.disconnect()
    })
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [url, page, drawing])
  useEffect(() => {
    if (current) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [current])
  return (
    <button
      ref={ref}
      type="button"
      className={current ? 'pdf-viewer-thumb is-current' : 'pdf-viewer-thumb'}
      aria-label={`Page ${page}`}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
    >
      <canvas ref={canvasRef} />
      <span>{page}</span>
    </button>
  )
}

export function PdfViewer({ path, label, hostId, place, passage, onClipped, spaceCloses, onClose }: PdfViewerProps) {
  const url = assetUrl(path)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<PdfJsViewer | null>(null)
  const busRef = useRef<EventBus | null>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  // Where to open, read once: the viewer is made anew each time it opens.
  const openAt = useRef<{ place: NoterPlace; passage: string | undefined } | null>(place ? { place, passage } : null)
  const [pageCount, setPageCount] = useState(0)
  const [currentPage, setCurrentPage] = useState(place?.page ?? 1)
  const [pageInput, setPageInput] = useState(String(place?.page ?? 1))
  const [scale, setScale] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<{ current: number; total: number } | null>(null)
  const [findState, setFindState] = useState<number | null>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  const [clipped, setClipped] = useState(false)
  // The file is gone from the assets folder: the pane says so in place of a blank page.
  const [missing, setMissing] = useState(false)
  const pointerDown = useRef(false)
  // Whether the selection was let go, which the Clip button reads as it leaves.
  const letGo = useRef(false)
  const backdropPress = useRef(false)
  // Whether the zoom is the fit to the pane's width, which the rail and a
  // resize change; a stepped zoom stays as stepped.
  const fitsWidth = useRef(true)
  // The clippings of this PDF, wherever they are, marked on their pages.
  const [clippings, setClippings] = useState<Clipping[]>([])
  const clippingsRef = useRef<Clipping[]>([])
  clippingsRef.current = clippings
  // The passage the viewer opened on, pulsed once its page draws.
  const pulse = useRef<string | null>(passage ?? null)
  // A zoom step eases the pages round the pane's middle, or round `at`.
  const zoom = usePdfZoom(containerRef)
  // The thumbnails rail slides on the row spring, and the pages re-fit with it.
  const railRef = useRef<HTMLDivElement>(null)
  const getViewer = useCallback(() => viewerRef.current, [])
  const rail = usePdfRail({ paneRef: containerRef, railRef, viewer: getViewer, fitsWidth, beforeTravel: zoom.land })
  const landRail = rail.land
  const railMoving = rail.moving
  const railLanded = rail.landedWidth
  const zoomStep = useCallback(
    (change: (viewer: PdfJsViewer) => void, at?: { x: number; y: number }) => {
      // A rail on the move lands first.
      landRail()
      const viewer = viewerRef.current
      const pane = containerRef.current
      if (viewer && pane) zoom.step(() => { change(viewer) }, at ?? paneCentre(pane))
    },
    [zoom, landRail],
  )

  // The marks to draw: the clippings, and the passage the viewer opened on
  // when it is none of them (a quote made by hand, say).
  const marksOf = useCallback((list: readonly Clipping[]): Clipping[] => {
    const at = openAt.current
    if (at?.passage === undefined) return [...list]
    const named = at.passage
    if (list.some(c => c.passage === named && c.place.page === at.place.page)) return [...list]
    return [...list, { id: 'opened', passage: named, place: at.place }]
  }, [])

  const paint = useCallback((pageNumber: number) => {
    const container = containerRef.current
    if (!container) return
    const first = paintPage(container, pageNumber, marksOf(clippingsRef.current), pulse.current)
    if (first !== null) {
      pulse.current = null
      first.scrollIntoView({ block: 'center' })
      const boxes = [...container.querySelectorAll<HTMLElement>('.pdf-clip-box.is-current')]
      setTimeout(() => {
        for (const box of boxes) box.classList.remove('is-current')
      }, PULSE_MS)
    }
  }, [marksOf])

  useEffect(() => {
    let cancelled = false
    void localDataService
      .listClippings(path, hostId)
      .then(list => {
        if (!cancelled) setClippings(list)
      })
      .catch((e: unknown) => { console.error('[pdf] the clippings of a file could not be listed', e) })
    return () => {
      cancelled = true
    }
  }, [path, hostId])

  // The marks follow the list: every page drawn so far paints again.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    for (const el of container.querySelectorAll<HTMLElement>('.page[data-page-number]')) {
      if (el.querySelector('.textLayer > span') !== null) paint(Number(el.dataset['pageNumber']))
    }
  }, [clippings, paint])

  // pdf.js's viewer, wired to the pane; the document comes from the figure's load.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const eventBus = new EventBus()
    const linkService = new PDFLinkService({ eventBus })
    const findController = new PDFFindController({ eventBus, linkService })
    // Annotations drawn on the page, a PDF's own links as a layer over it; no
    // form widgets, whose chrome the vendor sheet leaves out.
    const viewer = new PdfJsViewer({ container, eventBus, linkService, findController, textLayerMode: 1, annotationMode: AnnotationMode.ENABLE })
    linkService.setViewer(viewer)
    viewerRef.current = viewer
    busRef.current = eventBus
    let cancelled = false
    const onPagesInit = () => {
      viewer.currentScaleValue = PAGE_WIDTH
      const at = openAt.current
      const pdf = docRef.current
      if (at && pdf) void scrollTo(viewer, pdf, at.place).catch(() => { /* why: a page that can't be scrolled to leaves the document where it opened. */ })
    }
    const onPage = (e: { pageNumber: number }) => {
      setCurrentPage(e.pageNumber)
      setPageInput(String(e.pageNumber))
    }
    const onScale = (e: { scale: number; presetValue?: string | undefined }) => {
      setScale(e.scale)
      fitsWidth.current = e.presetValue === PAGE_WIDTH
    }
    const onCount = (e: { matchesCount: { current: number; total: number } }) => { setMatches(e.matchesCount) }
    const onFindState = (e: { state: number; matchesCount: { current: number; total: number } }) => {
      setFindState(e.state)
      setMatches(e.matchesCount)
    }
    const onTextLayer = (e: { pageNumber: number }) => { paint(e.pageNumber) }
    eventBus.on('pagesinit', onPagesInit)
    eventBus.on('pagechanging', onPage)
    eventBus.on('scalechanging', onScale)
    eventBus.on('updatefindmatchescount', onCount)
    eventBus.on('updatefindcontrolstate', onFindState)
    eventBus.on('textlayerrendered', onTextLayer)
    void loadPdf(url)
      .then(pdf => {
        if (cancelled) return
        docRef.current = pdf
        setPageCount(pdf.numPages)
        viewer.setDocument(pdf)
        linkService.setDocument(pdf, null)
      })
      .catch((e: unknown) => {
        // The asset protocol answers 404 for a file that is not there, which pdf.js marks `missing`.
        if (!cancelled && e instanceof Error && 'missing' in e && e.missing === true) setMissing(true)
        console.error('[pdf] the document could not be opened', e)
      })
    return () => {
      cancelled = true
      eventBus.off('pagesinit', onPagesInit)
      eventBus.off('pagechanging', onPage)
      eventBus.off('scalechanging', onScale)
      eventBus.off('updatefindmatchescount', onCount)
      eventBus.off('updatefindcontrolstate', onFindState)
      eventBus.off('textlayerrendered', onTextLayer)
      viewer.setDocument(null)
      linkService.setDocument(null)
      viewerRef.current = null
      busRef.current = null
      docRef.current = null
    }
  }, [url, paint])

  // A selection in the pages: the Clip button at its end, once the pointer is up.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const dismiss = () => {
      letGo.current = true
      setSelected(null)
    }
    const read = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        dismiss()
        return
      }
      const range = sel.getRangeAt(0)
      if (!container.contains(range.commonAncestorContainer)) {
        dismiss()
        return
      }
      // A selection being drawn pops nothing until the release.
      if (pointerDown.current) return
      const text = passageText(sel.toString())
      const rects = range.getClientRects()
      const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
      const pageEl = startEl?.closest<HTMLElement>('.page') ?? null
      if (text === '' || rects.length === 0 || pageEl === null) {
        dismiss()
        return
      }
      const first = present(rects[0])
      const last = present(rects[rects.length - 1])
      // The paper itself, inside pdf.js's transparent border.
      const outer = pageEl.getBoundingClientRect()
      const box = { top: outer.top + pageEl.clientTop, height: pageEl.clientHeight }
      const page = Number(pageEl.dataset['pageNumber'])
      // The button stands under the selection's end, where the pointer
      // let go, and above the selection's top near the pane's bottom; on
      // screen when a dragged selection ends past the pane's edge. The
      // place is the page and the height down it, org-noter's
      // `(page . top)`; the passage's own text finds the spot again.
      const pane = container.getBoundingClientRect()
      const below = last.bottom + CLIP_BUTTON_GAP
      const above = first.top - CLIP_BUTTON_GAP - CLIP_BUTTON_HEIGHT
      const stoodBelow = below + CLIP_BUTTON_HEIGHT <= pane.bottom - 8
      setSelected({
        text,
        place: { page, top: (first.top - box.top) / box.height, left: null },
        x: Math.min(Math.max(last.right, pane.left + 96), pane.right - 8),
        y: stoodBelow ? below : Math.max(above, pane.top + 4),
        edgeY: stoodBelow ? last.bottom : first.top,
      })
    }
    const down = () => {
      pointerDown.current = true
    }
    const up = () => {
      pointerDown.current = false
      read()
    }
    document.addEventListener('selectionchange', read)
    container.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    return () => {
      document.removeEventListener('selectionchange', read)
      container.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up)
    }
  }, [])

  // The fit to the pane's width follows the pane: the rail opening or
  // closing, the window resizing. A stepped zoom is left as it is.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let width = container.clientWidth
    const observer = new ResizeObserver(() => {
      if (container.clientWidth === width) return
      width = container.clientWidth
      // The rail's move re-fits the pages when it lands, so the resize its
      // landing made needs no refit (and no landing of a zoom step since).
      if (railMoving.current) return
      if (railLanded.current === width) return
      railLanded.current = null
      // A running step lands first: the window's resize follows with no tween.
      zoom.land()
      const viewer = viewerRef.current
      if (viewer && fitsWidth.current && viewer.pdfDocument) viewer.currentScaleValue = PAGE_WIDTH
    })
    observer.observe(container)
    return () => { observer.disconnect() }
  }, [zoom, railMoving, railLanded])

  // Pinch (Ctrl+wheel) steps the zoom; a passive listener could not stop the page's own zoom.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let acc = 0
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      acc += e.deltaY
      // A notch holds the point under the pointer.
      const at = { x: e.clientX, y: e.clientY }
      if (acc <= -PINCH_STEP) {
        zoomStep(viewer => { viewer.increaseScale({ steps: 1 }) }, at)
        acc = 0
      } else if (acc >= PINCH_STEP) {
        zoomStep(viewer => { viewer.decreaseScale({ steps: 1 }) }, at)
        acc = 0
      }
    }
    container.addEventListener('wheel', onWheel, { passive: false })
    return () => { container.removeEventListener('wheel', onWheel) }
  }, [zoomStep])

  const dispatchFind = useCallback((type: '' | 'again', findPrevious = false) => {
    busRef.current?.dispatch('find', {
      source: null,
      type,
      query: findInputRef.current?.value ?? '',
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious,
      matchDiacritics: false,
    })
  }, [])

  const clearFind = useCallback(() => {
    if (findInputRef.current) findInputRef.current.value = ''
    setQuery('')
    setMatches(null)
    setFindState(null)
    busRef.current?.dispatch('findbarclose', { source: null })
  }, [])

  // Escape goes to the topmost overlay alone, through the stack, so a dialog
  // or menu opened over the viewer closes first. In the find field with text:
  // the field clears and the pages take the keys again; the next Escape closes.
  useEscapeLayer(() => {
    const find = findInputRef.current
    if (find !== null && document.activeElement === find && find.value !== '') {
      clearFind()
      containerRef.current?.focus()
      return
    }
    onClose()
  })

  // Keys while it is open, captured at the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const viewer = viewerRef.current
      const find = findInputRef.current
      if (spaceCloses === true && isQuickLookSpace(e)) {
        e.stopPropagation()
        e.preventDefault()
        onClose()
        return
      }
      if (eventMatches(effectiveKeys('go.search') ?? 'Mod+F', e)) {
        e.stopPropagation()
        e.preventDefault()
        find?.focus()
        find?.select()
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && viewer) {
        if (e.key === '=' || e.key === '+') {
          e.stopPropagation()
          e.preventDefault()
          zoomStep(v => { v.increaseScale() })
        } else if (e.key === '-') {
          e.stopPropagation()
          e.preventDefault()
          zoomStep(v => { v.decreaseScale() })
        } else if (e.key === '0') {
          e.stopPropagation()
          e.preventDefault()
          zoomStep(v => { v.currentScaleValue = PAGE_WIDTH })
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [onClose, clearFind, spaceCloses, zoomStep])

  const clip = useCallback(async () => {
    if (selected === null) return
    let made
    try {
      made = await localDataService.clipPassage(hostId, selected.text, formatNoterPage(selected.place), path)
    } catch (e) {
      console.error('[pdf] a passage could not be clipped', e)
      return
    }
    // The host opens to show it: its list mounts with the landing.
    bridgeBump([`children:${hostId}`])
    onClipped?.()
    // Its mark, at once.
    setClippings(prev => [...prev, { id: made.block.id, passage: made.block.content, place: selected.place }])
    setClipped(true)
    setTimeout(() => { setClipped(false) }, CLIPPED_MS)
  }, [selected, hostId, path, onClipped])

  const goToPage = (n: number) => {
    const viewer = viewerRef.current
    if (!viewer || !Number.isFinite(n)) return
    viewer.currentPageNumber = Math.min(Math.max(1, Math.round(n)), pageCount || 1)
  }

  const countLabel =
    query === '' || matches === null
      ? ''
      : findState === FIND_NOT_FOUND || (matches.total === 0 && findState !== FIND_PENDING)
        ? 'No matches'
        : matches.total === 0
          ? ''
          : `${matches.current} of ${matches.total}`

  return createPortal(
    <div
      className="attachment-lightbox attachment-lightbox--pdf"
      role="dialog"
      aria-label={label}
      // A click beside the sheet closes; a selection dragged out of the
      // pages ends on the backdrop too, and must not.
      onMouseDown={(e) => {
        backdropPress.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPress.current) onClose()
        backdropPress.current = false
      }}
    >
      <div className="pdf-viewer">
        <div className="pdf-viewer-toolbar">
          <Button
            variant="ghost"
            className="pdf-viewer-btn"
            pressed={rail.shown}
            title="Thumbnails"
            aria-label="Thumbnails"
            onClick={rail.toggle}
          >
            <Icon name="document_multiple" size={16} />
          </Button>
          <div className="pdf-viewer-find">
            <TextInput
              ref={findInputRef}
              search
              clearable
              boxClassName="pdf-viewer-find-box"
              className="pdf-viewer-find-input"
              type="text"
              placeholder="Find in the PDF"
              aria-label="Find in the PDF"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                if (e.target.value === '') clearFind()
                else dispatchFind('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  dispatchFind('again', e.shiftKey)
                }
              }}
            />
            <span className={countLabel === 'No matches' ? 'pdf-viewer-find-count is-none' : 'pdf-viewer-find-count'} aria-live="polite">
              {countLabel}
            </span>
            <Button
              variant="ghost"
              className="pdf-viewer-btn"
              title="Previous match"
              aria-label="Previous match"
              disabled={query === ''}
              onClick={() => { dispatchFind('again', true) }}
            >
              <Icon name="chevron_up" size={16} />
            </Button>
            <Button
              variant="ghost"
              className="pdf-viewer-btn"
              title="Next match"
              aria-label="Next match"
              disabled={query === ''}
              onClick={() => { dispatchFind('again') }}
            >
              <Icon name="chevron_down" size={16} />
            </Button>
          </div>
          <div className="pdf-viewer-pages">
            <TextInput
              className="pdf-viewer-page-input"
              type="text"
              inputMode="numeric"
              aria-label="Page"
              value={pageInput}
              onChange={(e) => { setPageInput(e.target.value) }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  goToPage(Number(pageInput))
                  containerRef.current?.focus()
                }
              }}
              onBlur={() => { setPageInput(String(currentPage)) }}
            />
            <span className="pdf-viewer-page-count">/ {pageCount}</span>
          </div>
          <ZoomControls
            scale={scale}
            onZoomOut={() => { zoomStep(v => { v.decreaseScale() }) }}
            onZoomIn={() => { zoomStep(v => { v.increaseScale() }) }}
            onFit={() => { zoomStep(v => { v.currentScaleValue = PAGE_WIDTH }) }}
            fitTitle="Fit the width"
          />
        </div>
        <div className="pdf-viewer-body">
          {rail.mounted && (
            <div ref={railRef} className="pdf-viewer-rail" role="list" aria-label="Pages">
              {Array.from({ length: pageCount }, (_, i) => (
                <Thumb key={i + 1} url={url} page={i + 1} current={i + 1 === currentPage} drawing={rail.drawing} onClick={() => { goToPage(i + 1) }} />
              ))}
            </div>
          )}
          <div ref={containerRef} className={rail.shown ? 'pdf-viewer-pane has-rail' : 'pdf-viewer-pane'} tabIndex={-1}>
            <div className="pdfViewer" />
          </div>
          {missing && (
            <EmptyState className="pdf-viewer-missing" role="alert">
              <strong>Aleph can’t find this PDF.</strong>
              <span>Its file is no longer in the assets folder. If it’s in your Trash, put it back.</span>
            </EmptyState>
          )}
        </div>
      </div>
      {selected !== null && (
        <ClipButton selected={selected} clipped={clipped} letGo={letGo} onClip={() => void clip()} />
      )}
      <Button variant="ghost" size="chrome" iconOnly className="attachment-lightbox-close titlebar-btn" aria-label="Close" title="Close" onClick={onClose}>
        <Icon name="dismiss" size={16} />
      </Button>
    </div>,
    document.body,
  )
}
