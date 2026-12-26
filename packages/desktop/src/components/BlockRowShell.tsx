import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TaskState } from '@aleph/shared'
import { useHistoryInView, useHistoryMark } from '../contexts/HistoryContext.js'
import type { MouseEvent, ReactNode, Ref } from 'react'
import { rowKeyFor } from '../lib/row-key.js'
import { motion } from 'motion/react'
import { useSelectionContext } from '../contexts/SelectionContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { RowParentContext, RowScopeContext, useListedKey, useRowInstance } from '../contexts/RowsModelContext.js'
import { DataVersionContext } from '../contexts/DataVersion.js'
import { useRowTravel } from '../contexts/RowTravel.js'
import { MOTION, SPRING, tween } from '../lib/motion.js'
import { leaveAsSpace } from '../lib/row-leave.js'
import { CollapsibleBody } from './CollapsibleBody.js'
import { useNewResultMark } from '../hooks/useNewResultsLook.js'
import { clearNewResult } from '../lib/new-results.js'

/** A travel's progress, of motion's 1000, past which its row reads as landed: the thread to it comes back. */
const LANDED = 990

interface BlockRowShellProps {
  // 28px ellipsis/actions column. Pass `null` to render an empty column for
  // alignment with sibling rows that DO have actions. Omit to suppress the
  // column entirely (property-value rows, placeholders).
  actions?: ReactNode | null

  // The bullet column. Typically <BlockBullet/> or an ad-hoc toggle.
  bullet: ReactNode

  // Block content. contentEditable div, static HTML, or plain text.
  content: ReactNode

  // Tags, tag input, autocomplete popups — rendered inside .outline-item-row
  // after the content, so they flow into the row and wrap naturally.
  rowExtras?: ReactNode

  // The block's note (O6), under the text on a line of its own. Inside the
  // row, so it shows when the row is collapsed and belongs to the row for
  // hover, selection, the marquee and the right-click menu.
  note?: ReactNode

  // Above the row, outside it: a search result's path, as a References
  // entry has one (docs/plans/views.md, `:SHOW:`).
  above?: ReactNode

  // Rendered inside .outline-item-children when !collapsed. If undefined or
  // null, no children container is rendered (no guide line).
  below?: ReactNode

  collapsed?: boolean

  // Ref on the .outline-item wrapper — used as an anchor by mention/tag
  // autocomplete popups positioned via the OutlinerContext.
  itemRef?: Ref<HTMLDivElement>

  // When provided, the row participates in marquee selection — it is stamped
  // with `data-row-block-id` (so the marquee hit-test can find it) and gains
  // the `is-selected` class when this block is in the selection set.
  blockId?: string

  // Stamped on the row so multi-selection actions (move up/down) can locate
  // the placement and its parent without a service round-trip per row.
  placementId?: string | undefined
  /** The key its children fold under, for the keyboard's folds: `OutlineItem`'s, a definition's `propdef:` among them. */
  collapseKey?: string | undefined
  parentBlockId?: string
  // What the row tells the visible-rows model about itself besides its
  // identity (`lib/visible-rows.ts`): the selection's task cycle reads the
  // state, a delete's inverse and the dissolve dialog read the text, and
  // an outdent leaves a calendar day's rows where they are.
  task?: TaskState | null | undefined
  text?: string | undefined
  calendar?: boolean | undefined
  /** Open whatever `collapsed` says, as a day in the continuous calendar is: the outline's levels leave it be. */
  stayOpen?: boolean | undefined
  /** False for a row open whatever its state: a fold doesn't reach it (`RowFacts.foldable`). */
  foldable?: boolean | undefined
  /** Its open fold shows something besides rows (`RowFacts.foldShows`). */
  foldShows?: boolean | undefined
  /** A fold of it hides something (`RowFacts.holds`). */
  holds?: boolean | undefined
  /** The row is a listing of its block (a search result, a References
   *  entry, a value), not a position in the tree: a neighbour's merge
   *  must not join it. */
  notTreePosition?: boolean
  /** A tree position it can't leave: a year, a month or a day (`RowFacts.placeFixed`). */
  placeFixed?: boolean | undefined
  /** A year or a month, which no delete takes (`RowFacts.frame`, #1871). */
  frame?: boolean | undefined

  // The row's placement is the block's Library entry (O7), wherever the row
  // renders it (a search result can show a node by that entry). Stamped so
  // marquee Delete deletes the node, as a Library row's delete does, where
  // any other row only has its rendering deleted.
  libraryEntry?: boolean

  // The row makes its gestures at the key (P4, docs/plans/p4-instant-row-move.md):
  // a row of the outline, where the window places what a gesture makes. Stamped
  // so a selection's paste and Duplicate know it too.
  atKey?: boolean

  // Property-value rows pass these so marquee Delete can remove the value
  // (via removePropertyValue) instead of trashing the underlying block —
  // value blocks are orphan and trashing them doesn't clear the field.
  propertyValueId?: string | undefined
  propertyId?: string | undefined

  // Escape hatches for caller-specific styling hooks.
  itemClassName?: string
  /** A click on the item outside what takes its own: a card opens its node (docs/plans/page-layouts.md). */
  onItemClick?: ((e: MouseEvent) => unknown) | undefined
  rowClassName?: string

  // Right-click handler bound to the row element so callers can open a
  // contextual menu from anywhere on the row (bullet, content, tags).
  // Callers must call e.preventDefault() to suppress the system menu.
  onRowContextMenu?: (e: MouseEvent<HTMLDivElement>) => void

  // Click handler bound to the row element. Lets callers react when the
  // user clicks anywhere on the row that isn't a more specific interactive
  // child (bullet, content cell, chip in rowExtras). Used by pill rows to
  // reify the placement into a wrapper block on a side-click — see
  // OutlineItem's `handleRowClick`.
  onRowClick?: (e: MouseEvent<HTMLDivElement>) => void

  // Stable id for motion's shared layout transitions. When the row
  // unmounts in one place and another row with the same id mounts
  // elsewhere (Tab indent / Shift+Tab dedent), motion captures the old
  // bounding box and animates the new mount from there. Pass
  // `placement.id` for outliner rows. Omit on rows that don't move and
  // don't need same-mount layout animation.
  layoutId?: string | undefined

  // Skip the children-container's entrance height animation. Set when
  // `below` content resizes asynchronously (e.g. the PortalView's
  // loading → loaded swap), where the entrance animation otherwise
  // locks in at the loading-state height and the rest of the panel
  // pops in afterwards.
  asyncBelow?: boolean

  // What the row still reads for `below`, its own rows: an opening body
  // grows once they are in (backlog #1523).
  belowWaiting?: boolean | undefined

  // Suppresses DnD initiation on the row's bullet (useOutlinerDnD's
  // mousedown handler bails when this is set). Informational rows
  // mirror a block whose canonical placement is elsewhere; dragging
  // would yank the canonical placement under the drop target, which
  // is never what the user intends. Also blocks Tab/indent nesting
  // via the same gate.
  dndDisabled?: boolean | undefined

  // When true, the row renders in "pill mode": the content cell is
  // visually compact (accent background, rounded) and starts out
  // non-editable. The row owner is expected to toggle the content's
  // `contentEditable` and place a double-click gesture to enter edit
  // mode. Bullet, children container, and rowExtras render unchanged.
  //
  // Rule §10: this is a decoration on the existing row primitive, not a
  // parallel "pill component". Pill mode is the visual treatment for a
  // clone: a place outside the Library of a node with two or more such
  // places (docs/plans/library-home-clones.md, D4).
  pillMode?: boolean | undefined
}

// Canonical layout primitive for any "block row" in the UI.
// Owns the `.outline-item` / `.outline-item-row` / `.outline-item-children`
// structure so callers don't re-implement it (or drift from it).

export function BlockRowShell({
  actions,
  bullet,
  content,
  rowExtras,
  above,
  note,
  below,
  collapsed = false,
  itemRef,
  blockId,
  placementId,
  collapseKey,
  parentBlockId,
  task = null,
  text = '',
  calendar = false,
  stayOpen = false,
  foldable = true,
  foldShows = false,
  holds = false,
  notTreePosition = false,
  placeFixed = false,
  frame = false,
  libraryEntry = false,
  atKey = false,
  propertyValueId,
  propertyId,
  itemClassName,
  onItemClick,
  rowClassName,
  onRowContextMenu,
  onRowClick,
  layoutId,
  asyncBelow = false,
  belowWaiting,
  dndDisabled = false,
  pillMode = false,
}: BlockRowShellProps) {
  const hasActionsColumn = actions !== undefined
  const hasBelow = below != null
  const showBelow = hasBelow && !collapsed
  const { isSelected } = useSelectionContext()
  const travel = useRowTravel()
  const { isArriving, isLeaving } = useContext(DataVersionContext)
  // A row an edit brings fades in over `base` while the rows below spring
  // aside; one it takes away leaves a space that closes and a picture that
  // fades (docs/plans/u3b-rows-undo-views.md, item 2; design-system D43).
  // Decided where the edit lands (`lib/row-presence.ts`), so a row that
  // mounts for any other reason (a view, a collapse, a Tab's morph) appears
  // in place, and one that unmounts for any other reason just goes.
  const [arriving] = useState(() => placementId !== undefined && isArriving(placementId))
  const element = useRef<HTMLDivElement | null>(null)
  const setElement = useCallback((el: HTMLDivElement | null) => {
    element.current = el
    if (typeof itemRef === 'function') itemRef(el)
    else if (itemRef) (itemRef as { current: HTMLDivElement | null }).current = el
  }, [itemRef])
  // The thread to the active row (D90) ends where the row's layout puts it,
  // which a travel's transform doesn't move, so the thread to a row on its
  // way is hidden (`styles/outliner.css`). It comes back once the row is a
  // hundredth of its way from its place (`data-landed`), before the
  // spring's tail; the mark goes at each edit's commit, the frame before a
  // next travel's first.
  useLayoutEffect(() => {
    element.current?.removeAttribute('data-landed')
  }, [travel])
  const layoutTransition = useMemo(() => ({
    ...SPRING.row,
    onUpdate: (progress: number) => {
      const el = element.current
      if (progress >= LANDED && el !== null && !el.hasAttribute('data-landed')) el.setAttribute('data-landed', '')
    },
  }), [])
  // The row as of the last commit, and the placement it showed. A layout
  // effect's cleanup runs while React removes the row, before its element
  // leaves the document.
  const last = useRef<{ el: HTMLDivElement | null; placementId: string | undefined }>({ el: null, placementId })
  useLayoutEffect(() => {
    last.current = { el: element.current, placementId }
  })
  useLayoutEffect(() => () => {
    const { el, placementId: id } = last.current
    if (el !== null && id !== undefined && isLeaving(id)) leaveAsSpace(el)
  }, [isLeaving])
  // Per-row selection identity. A clone block has the same blockId at
  // multiple visible rows; keying selection by blockId would highlight
  // (and act on) every rendering of it. placementId / propertyValueId
  // are unique per row, so we key on those instead.
  const rowKey = rowKeyFor({ placementId, propertyValueId })
  const selected = rowKey !== undefined && isSelected(rowKey)

  // The row in the visible-rows model (`lib/visible-rows.ts`, VZ1 stage 2):
  // its facts, its element, and the row it sits under, which the shell
  // around this one provides; this shell provides itself to its body. A
  // scope above may mark the row hidden (a table's key cell).
  const { rows } = useOutlinerContext()
  const parentRow = useContext(RowParentContext)
  const { hidden } = useContext(RowScopeContext)
  const rowId = useRowInstance()
  const listedKey = useListedKey(rowKey)
  const rowEl = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (rowKey === undefined || listedKey === undefined) return
    rows.setEntry(rowId, parentRow, listedKey, rowEl.current, {
      key: rowKey,
      blockId: blockId ?? null,
      placementId: placementId ?? null,
      collapseKey: collapseKey ?? null,
      parentBlockId: parentBlockId ?? null,
      propertyValueId: propertyValueId ?? null,
      propertyId: propertyId ?? null,
      libraryEntry,
      notTreePosition,
      hidden,
      calendar,
      placeFixed,
      frame,
      stayOpen,
      foldable,
      foldShows,
      holds,
      task,
      content: text,
    })
  }, [rows, rowId, parentRow, listedKey, rowKey, blockId, placementId, collapseKey, parentBlockId, propertyValueId, propertyId, libraryEntry, notTreePosition, hidden, calendar, placeFixed, frame, stayOpen, foldable, foldShows, holds, task, text])
  useLayoutEffect(() => () => { rows.removeEntry(rowId) }, [rows, rowId])

  // A node's history in view (H2): what the version added, changed or
  // removed, marked on the row itself, and no row moves.
  const historyMark = useHistoryMark(parentBlockId, blockId)
  // A search's result that joined it since its last look (#132).
  const newResult = useNewResultMark(parentBlockId, blockId)
  // A new result's wash goes at a click into the row or at its focus, which an edit needs first (#132).
  const clearMark = newResult
    ? () => {
        clearNewResult(parentBlockId, blockId)
      }
    : undefined
  const inHistory = useHistoryInView()
  const rowClasses = ['outline-item-row']
  if (rowClassName) rowClasses.push(rowClassName)
  if (historyMark !== null) rowClasses.push(`is-history-${historyMark}`)
  if (newResult) rowClasses.push('is-new-result')
  if (selected) rowClasses.push('is-selected')
  if (pillMode) rowClasses.push('is-pill-mode')

  // Animations live on the row wrapper, not on the children container.
  // - `layout="position"` animates only position changes (Y/X), never size.
  //   Size-animating a wrapper that contains text makes motion fall back
  //   to `transform: scale()`, which visibly stretches the text glyphs
  //   during the transition. We don't want that. A new position animates:
  //   a row that moved, and the rows an inserted or removed row shifts.
  //   The rows below a collapse aren't among them; the children body's
  //   tween pushes them.
  // - `layoutId` (when caller supplies it) lets motion treat an unmounted
  //   row and a freshly-mounted row with the same id as the SAME element,
  //   capturing the unmounted row's last bounding box and animating the
  //   new mount from there. Tab indent / Shift+Tab dedent get a clean
  //   "row slides to its new home" effect this way, without the
  //   duplicate / flicker bugs that AnimatePresence on the children
  //   container caused.
  // - `layoutDependency` limits both to the commits of an edit
  //   (`useRowTravel`). Without it motion measured a row at every
  //   render and animated whatever had moved it: a list arriving after its
  //   rows, a header mounting above them, a filter dropping the rows around
  //   one (measured 2026-09-29: 37 px, 86 px, 757 px).
  return (
    <motion.div
      ref={setElement}
      className={itemClassName ? `outline-item ${itemClassName}` : 'outline-item'}
      {...(onItemClick !== undefined ? { onClick: onItemClick } : {})}
      {...(layoutId !== undefined ? { layoutId } : {})}
      layout="position"
      layoutDependency={travel}
      {...(arriving ? { initial: { opacity: 0 }, animate: { opacity: 1 } } : {})}
      // Travel springs (motion rule 5): a held Tab or Cmd+Shift+↓ flows from
      // one move into the next. An arrival fades on the tokens.
      transition={{ layout: layoutTransition, opacity: tween() }}
    >
      {above}
      <div
        ref={rowEl}
        className={rowClasses.join(' ')}
        data-row-key={rowKey}
        data-row-block-id={blockId}
        data-placement-id={placementId}
        data-library-entry={libraryEntry ? 'true' : undefined}
        data-at-key={atKey ? 'true' : undefined}
        data-collapsed={collapsed && hasBelow && !asyncBelow ? 'true' : undefined}
        data-parent-block-id={parentBlockId}
        data-not-tree-position={notTreePosition ? 'true' : undefined}
        data-property-value-id={propertyValueId}
        data-property-id={propertyId}
        data-dnd-disabled={dndDisabled || inHistory ? 'true' : undefined}
        onContextMenu={onRowContextMenu}
        onClick={onRowClick}
        onMouseDownCapture={clearMark}
        onFocusCapture={clearMark}
      >
        {hasActionsColumn && (
          <div className="outline-item-actions">{actions}</div>
        )}
        {bullet}
        {content}
        {rowExtras}
        {note}
      </div>
      {/* Animate the children container's height + opacity so expand mirrors
          the collapse direction. AnimatePresence wraps only the container —
          NOT the row motion.divs inside — to avoid the duplicate / flicker
          bugs that happened when AnimatePresence wrapped the row layouts.

          The height animation belongs to COLLAPSE, where content that
          exists is being hidden and revealed. It must not run when the
          subtree itself appears or disappears — Tab indent into a
          childless row, Shift+Tab of an only child — because there the
          moving row already carries the motion through its `layoutId`
          morph, and a container growing from `height: 0` with
          `overflow: hidden` clips that row away for the first frame and
          then fades it in through a growing window. (Measured: at +24ms
          the indented row sat at `height: 0, opacity: 0`; at +41ms it was
          9.3px tall at 0.65 opacity.) Shift+Tab had the mirror fault: the
          container exit-animated with a ghost copy of the row fading
          inside it while the real row landed below.

          Hence the two levels. `hasBelow` mounts and unmounts the
          CollapsibleBody itself, so a subtree that arrives enters with
          `initial={false}` (no entrance) and one that leaves goes with
          its host, instantly and without an exit. `collapsed` drives the
          body inside it, which is the only transition that animates, and
          which pushes the rows below: a collapse needs no row travel. It
          grows and shrinks over `slow`, both ways: at `base` a short list
          stopped moving at 120 ms and read as a jump, the collapse most
          (#1237).

          When `asyncBelow` is set (portal expansion), skip the height
          animation entirely: motion measures the natural height once at
          animation start, but the portal's loading → loaded swap fires
          after that measurement, so the panel would otherwise stop
          animating at the loading-state height and snap up to its full
          size. */}
      <RowParentContext.Provider value={rowId}>
        {asyncBelow ? (
          showBelow && (
            <div className="outline-item-children outline-item-children--fade">{below}</div>
          )
        ) : (
          hasBelow && (
            <CollapsibleBody open={!collapsed} className="outline-item-children" clipAlways duration={MOTION.flow} waiting={belowWaiting}>
              {below}
            </CollapsibleBody>
          )
        )}
      </RowParentContext.Provider>
    </motion.div>
  )
}
