import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { chromeInset } from '../lib/chrome.js'
import { popFrom } from '../lib/overlay-motion.js'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import type { FLUENT_ICONS } from '../assets/icons/fluent-icons.js'
import { Icon, type IconName } from './Icon.js'
import { Button } from './buttons/Button.js'

/** An icon Fluent draws at 16, the size a toolbar's buttons take. */
export type ToolbarIcon = { [K in IconName]: 16 extends keyof (typeof FLUENT_ICONS)[K] ? K : never }[IconName]

// The toolbar that floats over what it acts on (design-system D86): one row
// of icon buttons on the overlay floor (D15, D38's glass), centred above its
// anchor, flipping below near the top of the view, following it as the page
// scrolls. Three toolbars stand on it: the formatting one over a mouse
// selection (`SelectionToolbar`), a web link's over its pill
// (`LinkToolbar`, docs/plans/web-link-pill.md) and the rows' over a
// selection of rows (`RowsToolbar`, docs/plans/rows-toolbar.md). It appears with the
// overlays' pop. It leaves at once, since a press on its button or a key
// already moved on, unless its owner says it fades (`fadesOut`): the rows'
// toolbar does when its selection is let go (D148). Its buttons never take the focus, so what they act on
// stays selected through a press.

// Between the anchor and the toolbar, and from the window's edges.
const GAP = 8
const EDGE = 8

/** What the toolbar stands over: a box read live, as it moves. */
export interface ToolbarAnchor {
  contextElement: Element
  getBoundingClientRect: () => DOMRect
}

export function FloatingToolbar({
  anchor,
  label,
  moveEvent,
  onGone,
  fadesOut,
  children,
}: {
  anchor: ToolbarAnchor
  /** Its name for a screen reader: "Format", "Link". */
  label: string
  /** A window event that moves the anchor without a scroll or a resize. */
  moveEvent?: string
  /** The anchor left the page: the toolbar's owner takes it away. */
  onGone?: () => void
  /**
   * Asked as it unmounts: whether it leaves as a menu does, its copy fading
   * over `quick` (D29). Without it, it goes at once (D86), as the formatting
   * and link toolbars do, where a key or a click already moved on.
   */
  fadesOut?: () => boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const onGoneRef = useRef(onGone)
  onGoneRef.current = onGone
  const fadesOutRef = useRef(fadesOut)
  fadesOutRef.current = fadesOut
  useOverlayLeave(ref, () => fadesOutRef.current?.() === true)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const padding = { top: chromeInset(), right: EDGE, bottom: EDGE, left: EDGE }
    let first = true
    const update = () => {
      if (!anchor.contextElement.isConnected) {
        onGoneRef.current?.()
        return
      }
      void computePosition(anchor, el, {
        strategy: 'fixed',
        placement: 'top',
        middleware: [offset(GAP), flip({ padding }), shift({ padding })],
      }).then(({ x, y, placement }) => {
        el.style.left = `${x}px`
        el.style.top = `${y}px`
        if (first) {
          // It grows from the anchor's edge it stands on.
          first = false
          const at = anchor.getBoundingClientRect()
          const from = { x: at.left + at.width / 2, y: placement.startsWith('top') ? at.top : at.bottom }
          const { transformOrigin, popDy } = popFrom(from, { left: x, top: y, height: el.offsetHeight })
          el.style.transformOrigin = transformOrigin
          el.style.setProperty('--pop-dy', popDy)
          el.style.visibility = 'visible'
        }
      })
    }
    const stop = autoUpdate(anchor, el, update)
    if (moveEvent !== undefined) window.addEventListener(moveEvent, update)
    return () => {
      stop()
      if (moveEvent !== undefined) window.removeEventListener(moveEvent, update)
    }
  }, [anchor, moveEvent])

  return createPortal(
    <div
      ref={ref}
      className="overlay-surface floating-toolbar"
      role="toolbar"
      aria-label={label}
      style={{ position: 'fixed', top: 0, left: 0, visibility: 'hidden' }}
    >
      {children}
    </div>,
    document.body,
  )
}

/** One of its buttons: an icon, its name and keys in the tooltip. */
export function ToolbarButton({
  icon,
  name,
  keys,
  pressed,
  action,
  onRun,
}: {
  icon: ToolbarIcon
  name: string
  /** The keys that run it, as the tooltip names them. */
  keys?: string | undefined
  /** On while what it acts on has it (bold over bold text). */
  pressed?: boolean | undefined
  /** The palette's action it runs, for tests and Settings › Shortcuts. */
  action?: string
  onRun: () => void
}) {
  return (
    <Button
      variant="ghost"
      className="floating-toolbar-btn"
      data-action={action}
      aria-label={name}
      pressed={pressed}
      title={keys === undefined ? name : `${name} ${keys}`}
      // What it acts on stays selected: the press never takes the focus.
      onMouseDown={(e) => {
        e.preventDefault()
      }}
      onClick={onRun}
    >
      <Icon name={icon} size={16} />
    </Button>
  )
}

/** The rule between two groups of buttons. */
export function ToolbarRule() {
  return <span className="floating-toolbar-rule" aria-hidden />
}
