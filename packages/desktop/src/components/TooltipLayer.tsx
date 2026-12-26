import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ASKED_LINK, formulaLinkTip } from '../lib/formula-link-tip.js'

// How long the pointer rests on something before its tooltip shows, and how
// soon after one closes the next one shows at once (moving along a toolbar,
// as macOS does).
const SHOW_DELAY_MS = 600
const WARM_MS = 400
// Space between the element and its tooltip, and from the window's edges.
const GAP = 6
const EDGE = 8

interface Tip {
  text: string
  anchor: DOMRect
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * Whether a title only repeats what the element already shows in full: its
 * own text, with nothing clipped, inside it or by the few boxes around it that
 * hide overflow. Such a tooltip adds nothing.
 */
function repeatsOwnText(el: HTMLElement, title: string): boolean {
  let shown = ''
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    shown += node.textContent ?? ''
  }
  if (squash(shown) !== squash(title)) return false
  for (const box of [el, ...el.querySelectorAll<HTMLElement>('*')]) {
    if (box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight) return false
  }
  let box = el.parentElement
  for (let i = 0; box && i < 3; i++, box = box.parentElement) {
    const { overflowX } = getComputedStyle(box)
    const hides = overflowX === 'hidden' || overflowX === 'clip'
    if (hides && box.scrollWidth > box.clientWidth) return false
  }
  return true
}

/**
 * Says what the elements under the pointer say (`chain`, innermost first)
 * through `draw`: a titled element's title at once; a link to a node once its
 * tip is answered, unless the pointer has moved on (`stale`), and the titled
 * element around it where the link has none.
 */
function sayTip(chain: readonly HTMLElement[], stale: () => boolean, draw: (anchor: HTMLElement, text: string) => void): void {
  const sayTitle = () => {
    const anchor = chain.find((el) => el.dataset.tip !== undefined)
    const text = anchor?.dataset.tip
    if (!anchor || !text || text.trim() === '' || !anchor.isConnected) return
    if (!repeatsOwnText(anchor, text)) draw(anchor, text)
  }
  const link = chain[0]
  if (!link?.matches(ASKED_LINK) || link.dataset.tip !== undefined) {
    sayTitle()
    return
  }
  void formulaLinkTip(link).then((text) => {
    if (stale() || !link.isConnected) return
    if (text === null) sayTitle()
    else draw(link, text)
  })
}

/**
 * Every `title` in the app, drawn in the app's own tooltip (design-system
 * D26), mounted once.
 *
 * Chromium shows a `title` natively whenever the pointer rests on an element
 * that carries one, so while the pointer is over a titled element (and over
 * every titled element around it: the browser falls back to the nearest one
 * up the tree) the attribute moves to `data-tip`, and it comes back when the
 * pointer leaves. A `title` React sets again meanwhile wins over the stored
 * one. No call site changes: a component keeps writing `title=`. A title
 * that repeats text the element shows in full (a breadcrumb crumb that fits)
 * is not shown.
 *
 * A link to a node carries no title, and its tip is asked for when it would
 * show (`formulaLinkTip`): a formula's value. A link to any other node has
 * none, and the titled element around it says its own, as before.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // The titled elements under the pointer, innermost first.
    let chain: HTMLElement[] = []
    let timer: number | undefined
    let warmUntil = 0
    let showing = false
    // One more at each close: an answer that arrives after it shows nothing.
    let closed = 0

    const suppress = (el: HTMLElement) => {
      const title = el.getAttribute('title')
      if (title === null) return
      el.dataset.tip = title
      el.removeAttribute('title')
    }
    const restore = (el: HTMLElement) => {
      const stored = el.dataset.tip
      delete el.dataset.tip
      if (stored !== undefined && !el.hasAttribute('title')) el.setAttribute('title', stored)
    }
    const close = () => {
      window.clearTimeout(timer)
      closed++
      if (showing) warmUntil = performance.now() + WARM_MS
      showing = false
      setTip(null)
    }
    const draw = (anchor: HTMLElement, text: string) => {
      showing = true
      setTip({ text, anchor: anchor.getBoundingClientRect() })
    }
    const show = () => {
      const asked = closed
      sayTip(chain, () => asked !== closed, draw)
    }

    const onOver = (e: PointerEvent) => {
      if (e.buttons !== 0) return
      const next: HTMLElement[] = []
      for (let el = e.target instanceof Element ? e.target : null; el; el = el.parentElement) {
        if (el instanceof HTMLElement && (el.hasAttribute('title') || el.dataset.tip !== undefined || el.matches(ASKED_LINK))) next.push(el)
      }
      const sameAnchor = next[0] !== undefined && next[0] === chain[0]
      for (const el of chain) if (!next.includes(el)) restore(el)
      for (const el of next) suppress(el)
      chain = next
      if (sameAnchor) return
      close()
      if (chain.length === 0) return
      timer = window.setTimeout(show, performance.now() < warmUntil ? 0 : SHOW_DELAY_MS)
    }
    const onOut = (e: PointerEvent) => {
      // Leaving the window: nothing will report where the pointer went.
      if (e.relatedTarget === null) {
        for (const el of chain) restore(el)
        chain = []
        close()
      }
    }
    // A press, a key or a scroll closes the tooltip, and the title stays
    // off until the pointer moves to something else.
    const dismiss = () => {
      close()
    }

    document.addEventListener('pointerover', onOver, true)
    document.addEventListener('pointerout', onOut, true)
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', dismiss, true)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('blur', dismiss)
    return () => {
      document.removeEventListener('pointerover', onOver, true)
      document.removeEventListener('pointerout', onOut, true)
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', dismiss, true)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('blur', dismiss)
      window.clearTimeout(timer)
      for (const el of chain) restore(el)
    }
  }, [])

  // Below the element, centred, kept inside the window; above it when
  // there is no room below.
  useLayoutEffect(() => {
    const el = tipRef.current
    if (!el || !tip) return
    const { anchor } = tip
    const left = Math.max(EDGE, Math.min(anchor.left + anchor.width / 2 - el.offsetWidth / 2, window.innerWidth - el.offsetWidth - EDGE))
    const below = anchor.bottom + GAP
    const top = below + el.offsetHeight > window.innerHeight - EDGE ? anchor.top - GAP - el.offsetHeight : below
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }, [tip])

  if (!tip) return null
  return createPortal(
    <div ref={tipRef} className="app-tooltip" role="tooltip">
      {tip.text}
    </div>,
    document.body,
  )
}
