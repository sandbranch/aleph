import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ANCHOR_BLOCK_IDS } from '@aleph/shared'
import { useBlock } from '../../hooks/useBlock.js'
import { useCoverActions } from '../../hooks/useCoverActions.js'
import { useCoverPosition } from '../../hooks/useCoverPosition.js'
import { useDismiss } from '../../hooks/useDismiss.js'
import { COVER_CENTRE, coverOverflow, draggedCoverY, keptCoverY } from '../../lib/cover-position.js'
import { useHistoryInView } from '../../contexts/HistoryContext.js'
import { useInSidePane } from '../../contexts/SidePaneContext.js'
import { useProvideActions } from '../../lib/action-registry.js'
import { assetUrl } from '../../lib/render-links.js'
import { MOTION, tween } from '../../lib/motion.js'
import { Button } from '../buttons/Button.js'
import { Icon } from '../Icon.js'

// A page's cover (docs/plans/page-icons-and-covers.md, design-system D164):
// a band at the page's top, flush against the title bar's bottom edge and
// never under it, across the main column from the sidebar's edge to the
// window's, the picture cropped to fill it; the page's path and title under
// it. Under the pointer, Change cover, Reposition and Remove at its bottom
// right; Reposition lets the picture be dragged up or down (or moved with the
// arrow keys), with Save position and Cancel, Esc or a press outside
// cancelling, and the place kept per picture (`useCoverPosition`). Its
// place takes the room from the bar's edge to the page's first line whether
// or not there is a cover, so the page below sits where it always does; the place grows by the band's height
// when a cover comes and shrinks when it goes (a CSS transition, at once
// when the page opens). The picture fades in once decoded, the band holding
// its tint until then, and a new one cross-fades over the old. An image
// dropped on the band or the title sets it (`useFileDrop`, `data-cover-drop`).

/**
 * Bleeds the band out of the page's column to the main column's width: from
 * the sidebar's edge, or the pane's own, to the scrollbar's gutter. Kept as
 * the sidebar, the pane or the page's width changes.
 */
function useMainBleed() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const main = el?.closest<HTMLElement>('.app-main')
    const parent = el?.parentElement
    if (!el || !main || !parent) return
    const place = () => {
      const style = getComputedStyle(main)
      // `.app-main`'s padding is the sidebar's width and the gutter beside it.
      const sidebar = Math.max(0, parseFloat(style.paddingLeft) - parseFloat(style.getPropertyValue('--main-gutter') || '0'))
      const box = main.getBoundingClientRect()
      const left = box.left + main.clientLeft + sidebar
      const right = box.left + main.clientLeft + main.clientWidth
      el.style.marginLeft = `${left - parent.getBoundingClientRect().left}px`
      el.style.width = `${right - left}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(main)
    observer.observe(parent)
    return () => {
      observer.disconnect()
    }
  }, [])
  return ref
}

/** The picture at its place, faded in once decoded and its place read; at once when both already are. */
function CoverPicture({ path, y }: { path: string; y: number | undefined }) {
  const [decoded, setDecoded] = useState(false)
  return (
    <motion.img
      className="page-cover-picture"
      src={assetUrl(path)}
      alt=""
      draggable={false}
      decoding="async"
      style={{ objectPosition: `50% ${String(y ?? COVER_CENTRE)}%` }}
      ref={(img: HTMLImageElement | null) => {
        if (img !== null && img.complete && img.naturalWidth > 0 && !decoded) setDecoded(true)
      }}
      onLoad={() => {
        setDecoded(true)
      }}
      initial={false}
      animate={{ opacity: decoded && y !== undefined ? 1 : 0 }}
      exit={{ opacity: 0 }}
      transition={tween(MOTION.base)}
    />
  )
}

/** The step of an arrow key while repositioning, in percent of the picture's height; Shift takes ten. */
const KEY_STEP = 1

/**
 * Reposition at work (part 3b): the band takes the drag, the picture
 * following the pointer with no animation (motion rule 1), and Save position
 * and Cancel stand where the tools were. The arrow keys move it too, Home and
 * End to its top and bottom, Enter saves; Esc or a press outside the band
 * cancels, putting it back at once.
 */
function CoverReposition({ y, onMove, onSave, onCancel }: { y: number; onMove: (y: number) => void; onSave: () => void; onCancel: () => void }) {
  const own = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; startY: number; from: number; overflow: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  useDismiss(own, onCancel)
  useEffect(() => {
    surface.current?.focus({ preventScroll: true })
  }, [])
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    // The picture shown last: a cover changed mid-fade has two.
    const pictures = e.currentTarget.parentElement?.parentElement?.querySelectorAll<HTMLImageElement>('.page-cover-picture')
    const picture = pictures?.[pictures.length - 1]
    if (picture === undefined) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const box = picture.getBoundingClientRect()
    drag.current = {
      pointer: e.pointerId,
      startY: e.clientY,
      from: y,
      overflow: coverOverflow({ width: picture.naturalWidth, height: picture.naturalHeight }, { width: box.width, height: box.height }),
    }
    setDragging(true)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const at = drag.current
    if (at?.pointer !== e.pointerId) return
    onMove(draggedCoverY(at.from, e.clientY - at.startY, at.overflow))
  }
  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== e.pointerId) return
    drag.current = null
    setDragging(false)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP * 10 : KEY_STEP
    // Up moves the picture up, showing more of its bottom, as a drag up does.
    const next = e.key === 'ArrowUp' ? y + step : e.key === 'ArrowDown' ? y - step : e.key === 'Home' ? 0 : e.key === 'End' ? 100 : null
    if (next !== null) {
      e.preventDefault()
      onMove(keptCoverY(next))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      onSave()
    }
  }
  return (
    <div ref={own} className="page-cover-repositioning">
      <div
        ref={surface}
        className="page-cover-drag"
        data-dragging={dragging ? '' : undefined}
        role="slider"
        tabIndex={0}
        aria-label="Cover position"
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={y}
        aria-valuetext={`${String(Math.round(y))}% down the picture`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <span className="overlay-surface page-cover-hint">Drag the picture to reposition it</span>
      </div>
      <div className="overlay-surface page-cover-tools">
        <Button variant="ghost" onClick={onSave}>
          Save position
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

/** Whether the page's cover is the user's to change; a past version in view takes no change (#1904): no tools, no drag, no drop. */
function useCoverEditable(blockId: string, kind: string | null | undefined): boolean {
  const inPast = useHistoryInView()
  return !ANCHOR_BLOCK_IDS.has(blockId) && kind !== 'code' && !inPast
}

/** The cover at a page's top, when it has one; its place, the room above the page's first line, when it has none. */
export function PageCover({ blockId }: { blockId: string }) {
  const { block } = useBlock(blockId)
  const actions = useCoverActions()
  const bleed = useMainBleed()
  const path = block?.cover?.path ?? null
  const editable = useCoverEditable(blockId, block?.kind)
  const position = useCoverPosition(blockId, path)
  // Reposition's place while it works, for the picture it began on: another picture ends it.
  const [moving, setMoving] = useState<{ path: string; y: number } | null>(null)
  const repositioning = moving !== null && moving.path === path ? moving : null
  const shownY = repositioning?.y ?? (position.y === undefined ? undefined : (position.y ?? COVER_CENTRE))
  // The place moves only once the page has shown with its block: a cover there when the page opens is there at once.
  const read = block !== null
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (read) setSettled(true)
  }, [read])
  return (
    <div ref={bleed} className="page-cover-place" data-open={path !== null ? '' : undefined} data-settled={settled ? '' : undefined}>
      <AnimatePresence initial={false}>
        {path !== null && (
          <motion.div
            key="cover"
            className="page-cover"
            data-cover-drop={editable ? blockId : undefined}
            data-cover-path={path}
            exit={{ opacity: 0 }}
            transition={tween(MOTION.quick)}
          >
            <AnimatePresence initial={false}>
              <CoverPicture key={path} path={path} y={shownY} />
            </AnimatePresence>
            {editable && repositioning !== null && (
              <CoverReposition
                y={repositioning.y}
                onMove={(y) => {
                  setMoving({ path, y })
                }}
                onSave={() => {
                  setMoving(null)
                  void position.save(repositioning.y)
                }}
                onCancel={() => {
                  setMoving(null)
                }}
              />
            )}
            {editable && repositioning === null && (
              <div className="overlay-surface page-cover-tools">
                <Button variant="ghost" onClick={() => void actions.choose(blockId)}>
                  Change cover
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setMoving({ path, y: position.y ?? COVER_CENTRE })
                  }}
                >
                  Reposition
                </Button>
                <Button variant="ghost" onClick={() => void actions.remove(blockId)}>
                  Remove
                </Button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/**
 * Add cover beside Add icon at the title's top right while the page has
 * none, and the palette's entries for the main pane's page: "Add cover…",
 * or "Change cover…" and "Remove cover" once it has one.
 */
export function AddCoverButton({ blockId, cover }: { blockId: string; cover: boolean }) {
  const actions = useCoverActions()
  const inSidePane = useInSidePane()
  useProvideActions('page-cover', () => {
    if (inSidePane) return []
    const choose = { id: 'app.page-cover', name: cover ? 'Change cover…' : 'Add cover…', group: 'App' as const, run: () => void actions.choose(blockId) }
    return cover ? [choose, { id: 'app.page-cover-remove', name: 'Remove cover', group: 'App' as const, run: () => void actions.remove(blockId) }] : [choose]
  })
  if (cover) return null
  return (
    <Button
      variant="ghost"
      size="chrome"
      iconOnly
      className="page-add-cover"
      title="Add cover"
      aria-label="Add cover"
      // The caret stays where it was, and the title's wrapper takes no press.
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onClick={() => void actions.choose(blockId)}
    >
      <Icon name="image" size={16} />
    </Button>
  )
}
