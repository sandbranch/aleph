import { cardDropAt } from './card-drop.js'
import { useEffect, useRef, useState } from 'react'
import { LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID, dropEdit, generateKeyBetween, readDayHeading, present, now } from '@aleph/shared'
import { editAtKey } from '../../services/outline-edit.js'
import { wrapperFor } from '../../lib/clone-wrapper.js'
import { markTouched } from '../../lib/undo-mark.js'
import { forgetDropOrigins, recordDropOrigins } from '../../lib/drop-origin.js'
import { localDataService } from '../../services/local-data-service.js'
import { moveIntoSortedList } from '../../lib/sort-off.js'
import { useDropClones } from '../../hooks/useDropClones.js'
import { useNavigationContext } from '../../contexts/NavigationContext.js'
import { wouldCreateCycle } from '../../hooks/drop-cycle.js'
import { dropOnTab } from '../../hooks/tab-drop.js'
import { createTabDrag, type TabTarget } from '../../lib/tab-drag.js'
import {
  flushTextEdit,
  historyStore,
  recordMovePlacement,
  recordReifyPlacementToWrapper,
} from '../../services/history/index.js'
import { useDataVersion } from '../../contexts/DataVersion.js'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import { useSelectionContext } from '../../contexts/SelectionContext.js'
import { useCollapseContext } from '../../contexts/CollapseContext.js'
import { edgeScrollDelta, outlineScroller } from '../../lib/edge-scroll.js'
import { RANK, RowsModel, listsCalendar, type VisibleRow } from '../../lib/visible-rows.js'

const THRESHOLD = 4
const INDENT_PX = 20
const AUTO_EXPAND_DELAY = 500

/**
 * The text to show on the drag ghost for one outline row.
 *
 * A row's text lives in `.block-editor-input` — EXCEPT while the row is a
 * pill, when `PillWidget` renders in the editor's place. Clones and property
 * values are pills at rest, so reading only the editor returned nothing for
 * exactly the rows people drag around most, and the ghost floated under the
 * cursor as an empty bullet with no indication of what was in flight.
 *
 * The fallback is a space rather than an empty string on purpose: it keeps the
 * ghost's box from collapsing when a row genuinely has no text yet.
 */
export function rowLabel(row: HTMLElement | undefined): string {
  const text = row?.querySelector<HTMLElement>('.block-editor-input, .pill-widget')?.textContent
  return (text ?? '').trim().slice(0, 80) || ' '
}

// What a drag carries is always placements: value rows reorder by the
// keyboard (`propertyValueRow`'s `draggable: false`), so they never start a
// drag, and a placement isn't dropped into a property's values.
type DropTarget =
  | TabTarget
  | {
      kind: 'placement'
      newParentId: string
      // Placement id of the new-parent's rendered row, when the new
      // parent is currently visible in the outline. Collapse state is
      // keyed per-placement (so clones expand independently), so we use
      // this — not newParentId — as the key when auto-expanding the
      // host after a nesting drop. Null when the drop targets the
      // hoisted root (which has no placement row).
      newParentPlacementId: string | null
      insertBeforePlacementId: string | null
      indicatorY: number
      indicatorLeft: number
      indicatorWidth: number
      invalid: boolean
      // The drop nests into a collapsed row that holds children: its last
      // child, the row staying collapsed.
      intoCollapsed?: boolean
      indicatorHeight?: number // the upright line between two cards (card-drop.ts)
    }

interface DragState {
  active: boolean
  draggedBlockIds: string[]
  placementIds: string[]
  startParentBlockIds: string[]
  startX: number
  startY: number
  // Click-offset within the source bullet — distance between
  // mousedown's clientX and the source bullet's left edge. We use it to
  // convert clientX into a depth-aligned coordinate so a strictly
  // vertical drag never picks up a phantom nest depth from the user
  // having clicked the right half of the 28px-wide bullet hit area.
  dragOffsetX: number
  pointerX: number
  pointerY: number
  ghostLabel: string
  multi: number
  target: DropTarget | null
  hoverRowId: string | null
  hoverStart: number
  hoverExpandedFor: string | null
  /** The drag began on this pane's page, so it answers for the window's and the side pane's tabs. */
  own: boolean
  scrollRaf: number | null
  scrollDy: number
}

export interface DnDOverlayState {
  active: boolean
  pointerX: number
  pointerY: number
  ghostLabel: string
  ghostCount: number
  target: DropTarget | null
}

type PlacementTarget = Exclude<DropTarget, TabTarget>

/** The placement a drop opens: its host, unless the drop nests into a collapsed row, which stays closed. */
function hostToOpen(target: PlacementTarget, hostPlacementId: string | null): string | null {
  return target.intoCollapsed === true ? null : hostPlacementId
}

/** The block a drop focuses: the first dragged, unless it landed in a collapsed row where it is not drawn. */
function focusAfterDrop(state: DragState, target: PlacementTarget): string | null {
  return target.intoCollapsed === true ? null : (state.draggedBlockIds[0] ?? null)
}

/** A drop whose rows are drawn where they land: valid, and not into a folded row. */
function landsInSight(target: DropTarget | null): boolean {
  return target !== null && target.kind === 'placement' && !target.invalid && target.intoCollapsed !== true
}

/**
 * A drop into a folded row shows where it went: the folded row takes
 * undo's wash once (design-system D44, U4 item F), a frame after the
 * drop's commit, as an undo marks what it changed. Undefined for any other
 * drop. A clone made a wrapper keeps its placement, so the id holds.
 */
function foldedWash(target: PlacementTarget): (() => void) | undefined {
  const placementId = target.intoCollapsed === true ? target.newParentPlacementId : null
  if (placementId === null) return undefined
  return () => {
    requestAnimationFrame(() => {
      markTouched({ blocks: [], placements: [placementId] })
    })
  }
}

/** A field's own row, drawn under its Values setting (`PropertySettingsRows`, `lib/definition-rows.ts`). */
function isOwnRow(item: HTMLElement | null): boolean {
  return item?.parentElement?.classList.contains('settings-row-children') === true
}

export function useOutlinerDnD({
  containerRef,
  hoistedBlockId,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>
  hoistedBlockId: string
}): DnDOverlayState {
  const outlinerCtx = useOutlinerContext()
  const { bump, heldList, hiddenIn } = useDataVersion()
  const dropClones = useDropClones()
  const { jumpToBlock } = useNavigationContext()
  const jumpRef = useRef(jumpToBlock)
  jumpRef.current = jumpToBlock
  const heldListRef = useRef(heldList)
  heldListRef.current = heldList
  const { selectedIds, clear: clearSelection } = useSelectionContext()
  const { isCollapsed, toggleCollapsed, ensureExpanded } = useCollapseContext()

  const [overlay, setOverlay] = useState<DnDOverlayState>({
    active: false,
    pointerX: 0,
    pointerY: 0,
    ghostLabel: '',
    ghostCount: 1,
    target: null,
  })

  const stateRef = useRef<DragState | null>(null)
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds
  const hoistedBlockIdRef = useRef(hoistedBlockId)
  hoistedBlockIdRef.current = hoistedBlockId
  const collapseRef = useRef({ isCollapsed, toggleCollapsed, ensureExpanded })
  collapseRef.current = { isCollapsed, toggleCollapsed, ensureExpanded }

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // The rows on screen, in order, each with its parent and its list
    // (`lib/visible-rows.ts`, VZ1 stages 2 and 3); a row's element is read
    // for its box alone. The dragged rows' top-level entries are pinned
    // mounted for the drag's life (`pins`), so a windowed page keeps them
    // whatever the scroll.
    const model = outlinerCtx.rows
    const pins = outlinerCtx.pins
    const tabs = createTabDrag()

    /** The row, or one of its ancestors, is being dragged. */
    function isInDraggedSubtree(row: VisibleRow, draggedSet: Set<string>): boolean {
      for (let r: VisibleRow | null = row; r !== null; r = r.parent) {
        if (r.blockId !== null && draggedSet.has(r.blockId)) return true
      }
      return false
    }

    /** The row and its ancestors, the row first. */
    function ancestorsOf(row: VisibleRow): VisibleRow[] {
      return [row, ...RowsModel.ancestors(row).reverse()]
    }

    function bulletLeftOf(row: VisibleRow): number {
      const bullet = row.el.querySelector<HTMLElement>('.outline-item-bullet')
      return (bullet ?? row.el).getBoundingClientRect().left
    }

    function elHasHiddenChildren(rowEl: HTMLElement): boolean {
      // The bullet marks a collapsed row that hides content. Cheap DOM
      // probe; avoids touching React state.
      return !!rowEl.querySelector('.outline-item-bullet[data-collapsed]')
    }

    function rowHasHiddenChildren(row: VisibleRow): boolean {
      return elHasHiddenChildren(row.el)
    }

    function isValueRow(row: VisibleRow): boolean {
      return row.propertyValueId !== null
    }

    /** The rows on screen that show a block, in order. */
    function visibleRows(): VisibleRow[] {
      return model.visible().filter((r) => r.blockId !== null)
    }

    /** The `.outline-item` a row heads: the row and what is open under it. */
    function itemOf(row: VisibleRow): HTMLElement {
      return row.el.closest<HTMLElement>('.outline-item') ?? row.el
    }

    /**
     * The first placement among `keys` not being dragged: the row a drop
     * lands before, null to land last. A group's head is no placement. The
     * keys come from the model's lists, which name every row a site
     * renders, mounted or not, so on a windowed page the row after the
     * last mounted one counts, and a drop under it never lands at the
     * list's end.
     */
    function firstDroppable(keys: readonly string[]): string | null {
      const dragged = new Set(stateRef.current?.placementIds ?? [])
      for (const key of keys) {
        if (key.startsWith('group:') || key.startsWith('value:') || dragged.has(key)) continue
        return key
      }
      return null
    }

    // A row shown away from its place in the tree: a References entry, a
    // search result, a value, or a past version's row. A drop beside one of
    // them, or beside a row under one, would land in that row's own parent
    // somewhere else in the graph, so none anchors a drop (2026-10-14: a
    // drop on an empty day snapped to its References and moved the row into
    // the referencing row's page).
    const AWAY_FROM_TREE = '[data-dnd-disabled="true"], [data-not-tree-position="true"]'

    // A year, a month or a day takes no drag and no Tab of its own (#1334),
    // but its rows are the page's tree: a drop lands in a day.
    function inPageTree(row: VisibleRow): boolean {
      return ancestorsOf(row).every((r) => r.placeFixed || !r.el.matches(AWAY_FROM_TREE))
    }

    // Eligible anchor rows: the page's own tree, the dragged subtree left
    // out, and value rows, which can't host a placement.
    function candidateRows(): VisibleRow[] {
      const state = stateRef.current
      if (!state) return []
      const draggedSet = new Set(state.draggedBlockIds)
      return visibleRows().filter((r) => !isInDraggedSubtree(r, draggedSet) && !isValueRow(r) && inPageTree(r))
    }

    /**
     * A page with no rows of its own takes the drop as its first row: the
     * line sits on its add row, where that row appears, or under its title.
     * The container starts at the breadcrumbs, so its top drew the line over
     * them (2026-10-14).
     */
    function emptyPageTarget(): PlacementTarget {
      const page = hoistedBlockIdRef.current
      const add = model.all().find((e) => e.kind === 'stop' && e.key === `stop:add:${page}`)?.el ?? null
      const title = present(container).querySelector<HTMLElement>('.hoist-title, .section-title')
      const cr = present(container).getBoundingClientRect()
      let indicatorY = cr.top + 4
      let indicatorLeft = cr.left + 24
      let right = cr.right - 24
      if (add) {
        const ar = add.getBoundingClientRect()
        const bullet = add.querySelector<HTMLElement>('.outline-item-bullet') ?? add
        indicatorY = ar.top - 2
        indicatorLeft = bullet.getBoundingClientRect().left + 12
        right = ar.right
      } else if (title) {
        const tr = title.getBoundingClientRect()
        indicatorY = tr.bottom + 2
        indicatorLeft = tr.left
        right = Math.max(tr.right, cr.right - 24)
      }
      return {
        kind: 'placement',
        newParentId: page,
        newParentPlacementId: null,
        insertBeforePlacementId: null,
        indicatorY,
        indicatorLeft,
        indicatorWidth: Math.max(120, right - indicatorLeft),
        invalid: false,
      }
    }

    function placementTargetForAboveAll(rows: VisibleRow[]): PlacementTarget {
      const first = rows[0]
      if (!first) return emptyPageTarget()
      const fr = first.el.getBoundingClientRect()
      const fLeft = bulletLeftOf(first)
      // Sit the 2px line above the first row in the inter-row gap rather
      // than 1px inside the row's top; symmetrical halo bleed and a clean
      // "between" reading.
      // The new parent here is `first`'s parent — but we don't have a
      // placement row for it (it's the hoisted root or something above
      // the visible tree). Leave newParentPlacementId null.
      // The line starts 12px right of the bullet's left edge so its
      // visual head lands roughly on the bullet column rather than
      // floating in the indent area to the left of it.
      return {
        kind: 'placement',
        newParentId: first.parentBlockId ?? hoistedBlockIdRef.current,
        newParentPlacementId: null,
        insertBeforePlacementId: first.placementId,
        indicatorY: fr.top - 2,
        indicatorLeft: fLeft + 12,
        indicatorWidth: Math.max(80, fr.right - fLeft - 12),
        invalid: false,
      }
    }

    function placementTargetFromAnchor(anchor: VisibleRow, clientX: number): PlacementTarget {
      const ancestors = ancestorsOf(anchor)
      const anchorDepth = ancestors.length - 1
      const anchorRect = anchor.el.getBoundingClientRect()
      const anchorBulletLeft = bulletLeftOf(anchor)
      const baseLeft = anchorBulletLeft - anchorDepth * INDENT_PX
      // A collapsed row takes a nest as any row does: the line stands one
      // indent right of it, and the row lands as its last child, hidden.
      const maxDepth = anchorDepth + 1
      const collapsed = rowHasHiddenChildren(anchor)
      // Cancel the click-offset within the source bullet so a pure vertical
      // drag stays at depth 0 (sibling) — see `dragOffsetX` in DragState.
      // Equivalent to anchoring the depth ramp at the source bullet's left
      // edge regardless of where inside the bullet the user clicked.
      const offsetX = stateRef.current?.dragOffsetX ?? 0
      const adjustedX = clientX - offsetX
      let desiredDepth = Math.round((adjustedX - baseLeft) / INDENT_PX)
      desiredDepth = Math.max(0, Math.min(maxDepth, desiredDepth))

      let newParentId: string
      let newParentPlacementId: string | null
      let insertBeforePlacementId: string | null
      let indicatorY: number
      let indicatorLeft: number
      let indicatorWidth: number
      let intoCollapsed = false

      // Nest selection is "the user moved one indent right of anchor's
      // depth". Keying off `desiredDepth === maxDepth` instead silently
      // turned every sibling-depth drop into a nest when allowNest was
      // false (because maxDepth got capped to anchorDepth in that case).
      // The row the drop lands before skips any being dragged
      // (`firstDroppable`). Without this, dropping "above the dragged node
      // itself" produced an insertBeforePlacementId that pointed at the
      // dragged row, which performPlacementToPlacement then filtered out
      // of `siblings`, defaulting `idx` to the end of the list and
      // slamming the row to the bottom.
      if (desiredDepth > anchorDepth) {
        newParentId = present(anchor.blockId)
        // Nest INTO anchor — the new parent IS anchor: before its first row
        // not being dragged, from its children list.
        newParentPlacementId = anchor.placementId
        // A collapsed row's children are not drawn: the drop goes after them.
        intoCollapsed = collapsed
        insertBeforePlacementId = collapsed ? null : firstDroppable(model.listedUnder(anchor, RANK.children))
        const childBulletLeft = anchorBulletLeft + INDENT_PX
        // Sit the line in the inter-row gap below the anchor, not 1px
        // inside its bottom edge. Shift the head 12px right of the
        // child-bullet column so the line visually starts at the
        // bullet rather than out in the indent gutter.
        indicatorY = anchorRect.bottom
        indicatorLeft = childBulletLeft + 12
        indicatorWidth = anchorRect.right - childBulletLeft - 12
      } else {
        const stepsUp = anchorDepth - desiredDepth
        const parentRow = ancestors[stepsUp + 1] ?? null
        const referenceRow = present(ancestors[stepsUp])
        newParentId = parentRow?.blockId ?? hoistedBlockIdRef.current
        // Sibling drop — newParent's row is `parentRow` (null when the
        // chosen depth is the hoisted root). The drop lands before the row
        // after the reference row in its list, mounted or not.
        newParentPlacementId = parentRow?.placementId ?? null
        insertBeforePlacementId = firstDroppable(RowsModel.listedAfter(referenceRow))
        const refBulletLeft = anchorBulletLeft - stepsUp * INDENT_PX
        const refBottom = itemOf(referenceRow).getBoundingClientRect().bottom
        // Same gap-aware fix as above. The 2px line then fills the 2px
        // margin between rows cleanly instead of overlapping the row above.
        // 12px right of the bullet column matches the other branches.
        indicatorY = refBottom
        indicatorLeft = refBulletLeft + 12
        indicatorWidth = anchorRect.right - refBulletLeft - 12
      }

      const draggedSet = new Set(stateRef.current?.draggedBlockIds ?? [])
      // Beside a field's own row under its Values setting: the field draws
      // any other row below its settings, never where the line stands.
      const besideOwnRow = desiredDepth <= anchorDepth && isOwnRow(itemOf(present(ancestors[anchorDepth - desiredDepth])))
      const invalid = draggedSet.has(newParentId) || besideOwnRow
      return {
        kind: 'placement',
        newParentId,
        newParentPlacementId,
        insertBeforePlacementId,
        indicatorY,
        indicatorLeft,
        indicatorWidth: Math.max(80, indicatorWidth),
        invalid,
        ...(intoCollapsed ? { intoCollapsed } : {}),
      }
    }

    /**
     * A field's own rows sit under its Values setting, drawn there whatever
     * their place in the file (`lib/definition-rows.ts`). One of them moved
     * among the field's other rows would stay drawn under Values: a drop
     * that looks like nothing, which the line says. (A row dropped among
     * them is refused where the target is made, `placementTargetFromAnchor`.)
     */
    function movesOwnRowInItsField(state: DragState, target: { newParentId: string }): boolean {
      return state.placementIds.some((p) => {
        const row = present(container).querySelector<HTMLElement>(`.outline-item-row[data-placement-id="${CSS.escape(p)}"]`)
        return isOwnRow(row?.closest<HTMLElement>('.outline-item') ?? null) && row?.dataset.parentBlockId === target.newParentId
      })
    }

    /**
     * Only a day holds rows: Calendar, a year and a month hold the calendar.
     * A drop among calendar rows (between two days of the continuous
     * calendar, or of a month's page) would land under Calendar or the
     * month, and one into a year's or a month's row under it.
     */
    function intoCalendarLevel(target: { newParentId: string; newParentPlacementId: string | null }): boolean {
      const rows = model.visible()
      if (listsCalendar(rows, target.newParentId)) return true
      const parent = target.newParentPlacementId === null ? undefined : rows.find((r) => r.placementId === target.newParentPlacementId)
      return parent !== undefined && parent.calendar && readDayHeading(parent.content) === null
    }

    // The Library files itself (O7) and keeps its own order (your note of
    // 2026-11-23): nothing lands at its top level, and no line shows there,
    // so a drag over it previews nothing. A node dragged out of it lands in
    // the outline it's dropped in (a page open to the side, say), as Move to…
    // takes it. Inside a Library node, rows drag as anywhere else.
    // Over a grid of cards, a drop lands before or after the card under the pointer (card-drop.ts).
    function cardTarget(clientX: number, clientY: number): PlacementTarget | null {
      const at = cardDropAt(candidateRows(), itemOf, clientX, clientY)
      if (at === null) return null
      const newParentId = at.row.parentBlockId ?? hoistedBlockIdRef.current
      const after = RowsModel.listedAfter(at.row)
      const from = at.before && at.row.placementId !== null ? [at.row.placementId, ...after] : after
      const invalid = stateRef.current?.draggedBlockIds.includes(newParentId) === true
      return { kind: 'placement', newParentId, newParentPlacementId: at.row.parent?.placementId ?? null, insertBeforePlacementId: firstDroppable(from), ...at.line, invalid }
    }

    function computeDropTarget(clientX: number, clientY: number): PlacementTarget | null {
      const target = cardTarget(clientX, clientY) ?? computeDropTargetAnywhere(clientX, clientY)
      const state = stateRef.current
      if (!target || !state || target.invalid) return target
      if (intoCalendarLevel(target)) return { ...target, invalid: true }
      if (movesOwnRowInItsField(state, target)) return { ...target, invalid: true }
      if (target.newParentId === LIBRARY_BLOCK_ID) return null
      return target
    }

    function computeDropTargetAnywhere(clientX: number, clientY: number): PlacementTarget | null {
      const state = stateRef.current
      if (!state) return null
      const rows = candidateRows()

      if (rows.length === 0) return emptyPageTarget()

      let anchor: VisibleRow | null = null
      for (const row of rows) {
        const r = row.el.getBoundingClientRect()
        if (clientY >= r.top + r.height / 2) anchor = row
        else break
      }

      // Above the first eligible row.
      if (!anchor) return placementTargetForAboveAll(rows)
      return placementTargetFromAnchor(anchor, clientX)
    }

    function startDrag(state: DragState) {
      state.active = true
      const draggedSet = new Set(state.draggedBlockIds)
      const tops = new Set<string>()
      visibleRows().forEach((row) => {
        if (row.blockId !== null && draggedSet.has(row.blockId) && !isValueRow(row)) {
          row.el.classList.add('is-drag-source')
          tops.add(RowsModel.topOf(row).key)
        }
      })
      // The dragged rows stay mounted for the drag's life (VZ1, stage 3).
      pins.set('drag', [...tops])
      document.body.classList.add('outliner-dnd-active')
      document.getSelection()?.removeAllRanges()
      setOverlay({ active: true, pointerX: state.pointerX, pointerY: state.pointerY, ghostLabel: state.ghostLabel, ghostCount: state.multi, target: null })
    }

    function autoScrollTick() {
      const state = stateRef.current
      if (!state || state.scrollDy === 0) {
        if (state) state.scrollRaf = null
        return
      }
      outlineScroller(present(container)).scrollBy(0, state.scrollDy)
      state.scrollRaf = requestAnimationFrame(autoScrollTick)
    }

    function updateAutoScroll(clientY: number) {
      const state = stateRef.current
      if (!state) return
      const dy = edgeScrollDelta(clientY, outlineScroller(present(container)))
      state.scrollDy = dy
      if (dy !== 0 && state.scrollRaf === null) {
        state.scrollRaf = requestAnimationFrame(autoScrollTick)
      }
      if (dy === 0 && state.scrollRaf !== null) {
        cancelAnimationFrame(state.scrollRaf)
        state.scrollRaf = null
      }
    }

    /** The page stops scrolling and no row waits to open: the pointer left the rows. */
    function leaveRows(state: DragState) {
      state.hoverRowId = null
      state.scrollDy = 0
      if (state.scrollRaf !== null) cancelAnimationFrame(state.scrollRaf)
      state.scrollRaf = null
    }

    function updateAutoExpand(clientX: number, clientY: number) {
      const state = stateRef.current
      if (!state) return
      const el = document.elementFromPoint(clientX, clientY)
      const row = el instanceof Element
        ? (el.closest('.outline-item-row[data-row-block-id]') as HTMLElement | null)
        : null
      const id = row?.dataset.rowBlockId ?? null
      if (state.hoverRowId !== id) {
        state.hoverRowId = id
        state.hoverStart = now()
        return
      }
      if (!id || !row) return
      if (state.hoverExpandedFor === id) return
      if (now() - state.hoverStart < AUTO_EXPAND_DELAY) return
      if (!elHasHiddenChildren(row)) return
      if (!collapseRef.current.isCollapsed(id)) return
      collapseRef.current.toggleCollapsed(id)
      state.hoverExpandedFor = id
    }

    function endDrag(performMove: boolean, clone = false) {
      const state = stateRef.current
      if (!state) return
      // Where the dropped rows start their travel, measured now, before
      // anything moves (lib/drop-origin.ts, U4 item D).
      if (performMove && !clone && landsInSight(state.target)) recordDropOrigins(present(container), state.placementIds)
      leaveRows(state)
      tabs.end()
      present(container).querySelectorAll<HTMLElement>('.is-drag-source').forEach((row) => {
        row.classList.remove('is-drag-source')
      })
      pins.clear('drag')
      document.body.classList.remove('outliner-dnd-active', 'outliner-dnd-copy')
      const target = state.target
      stateRef.current = null
      setOverlay({ active: false, pointerX: 0, pointerY: 0, ghostLabel: '', ghostCount: 1, target: null })
      if (!performMove || !target || target.invalid) return
      if (target.kind === 'tab') void dropOnTabAt(state, target, clone)
      else void (clone ? dropClonesAt(state, target) : performDrop(state, target))
    }

    // Rows let go on a tab (docs/plans/drag-to-a-tab.md), gone from the page as they land.
    async function dropOnTabAt(state: DragState, target: TabTarget, clone: boolean) {
      await dropOnTab(state, target, clone, {
        bump,
        withoutBlur: (write) => outlinerCtx.runWithBlurSuppressed(write),
        openNode: (id) => { void jumpRef.current(id, 'link') },
      })
      clearSelection('acted')
    }

    async function performPlacementToPlacement(state: DragState, target: PlacementTarget) {
      // A drag within a sorted list can't show where the rows went: it asks
      // to turn the sort off first (V1, docs/plans/views.md). Rows dragged
      // in from elsewhere land in their sorted place.
      const within = state.startParentBlockIds.every((p) => p === target.newParentId)
      if (within && !(await moveIntoSortedList(target.newParentId))) { forgetDropOrigins(); return }
      // The typing before the drag is its own step, undone after the drop's,
      // as Enter's and Tab's are (`settleTextEdit`): left open, the next
      // undo closed it on top of the drop and took it back first.
      flushTextEdit()
      // One undo step for the whole drag, as a selection's Tab or Move to… is.
      await historyStore.batch('drop', () => movePlacements(state, target), state.draggedBlockIds[0] ?? null)
    }

    async function movePlacements(state: DragState, target: PlacementTarget) {
      // Dropped under a clone, the rows stay local: the clone becomes a
      // wrapper first, as Tab does (the clone rule, D4 in
      // docs/plans/library-home-clones.md), so they don't appear under every
      // place of the node. They go at the end of the wrapper's own rows.
      let newParentId = target.newParentId
      let newParentPlacementId = target.newParentPlacementId
      let insertBeforePlacementId = target.insertBeforePlacementId
      // The list the clone sat in, where the wrapper now sits.
      if (newParentPlacementId !== null && await localDataService.isClonePlacement(newParentPlacementId)) {
        const wrapper = await recordReifyPlacementToWrapper(newParentPlacementId, newParentId)
        newParentId = wrapper.block.id
        newParentPlacementId = wrapper.placement.id
        insertBeforePlacementId = null
      }

      const oldByPlacement = new Map<string, { parentId: string; pos: string }>()
      const distinctOldParents = Array.from(new Set(state.startParentBlockIds))
      for (const pid of distinctOldParents) {
        const sib = await localDataService.getChildren(pid)
        for (const s of sib) {
          if (state.placementIds.includes(s.placement.id)) {
            oldByPlacement.set(s.placement.id, { parentId: pid, pos: s.placement.position })
          }
        }
      }

      let lastMovedPlacementId: string | null = null
      for (let i = 0; i < state.placementIds.length; i++) {
        const placementId = present(state.placementIds[i])
        const old = oldByPlacement.get(placementId)
        const oldParentId = old?.parentId ?? state.startParentBlockIds[i] ?? null
        const oldPos = old?.pos ?? ''

        const siblings = await localDataService.getChildren(newParentId)
        const otherDragged = new Set(
          state.placementIds.filter((p, idx) => p !== placementId && idx > i),
        )
        const filtered = siblings.filter((s) => {
          if (s.placement.id === placementId) return false
          if (otherDragged.has(s.placement.id)) return false
          return true
        })
        let idx: number
        if (lastMovedPlacementId) {
          const prev = filtered.findIndex((s) => s.placement.id === lastMovedPlacementId)
          idx = prev >= 0 ? prev + 1 : filtered.length
        } else if (insertBeforePlacementId) {
          const found = filtered.findIndex(
            (s) => s.placement.id === insertBeforePlacementId,
          )
          idx = found >= 0 ? found : filtered.length
        } else {
          idx = filtered.length
        }
        const before = idx > 0 ? present(filtered[idx - 1]).placement.position : null
        const after = idx < filtered.length ? present(filtered[idx]).placement.position : null
        const newPos = generateKeyBetween(before, after)

        await recordMovePlacement(placementId, oldParentId, oldPos, newParentId, newPos)
        lastMovedPlacementId = placementId
      }

      // The host opens before the lists refresh, so its rows arrive in the
      // same commit as the source list's (DataVersion's one-commit rule):
      // its list mounts in the commit, and the rest is the change set's.
      const opens = hostToOpen(target, newParentPlacementId)
      if (opens) collapseRef.current.ensureExpanded(opens)
      bump([`children:${newParentId}`], foldedWash(target))
      const focus = focusAfterDrop(state, target)
      if (focus) outlinerCtx.forcePendingFocus(focus)
    }

    // A drop at the release, from what the window shows (P4,
    // docs/plans/p4-instant-row-move.md): the moves as one edit, under a
    // clone's wrapper made here. The Tags page's and Properties' rows keep
    // the main process's way (your answer of 2026-10-26), as do rows or a
    // parent's list the window doesn't hold.
    function dropAtKey(state: DragState, target: PlacementTarget): boolean {
      const config = new Set<string>([TAGS_BLOCK_ID, PROPERTIES_BLOCK_ID])
      if (outlinerCtx.readOnly || config.has(target.newParentId) || state.startParentBlockIds.some((p) => config.has(p))) return false
      const held = heldListRef.current
      const rows = state.placementIds.map((p, i) => held(present(state.startParentBlockIds[i]))?.find((r) => r.placement.id === p))
      if (rows.some((r) => r === undefined)) return false
      let parentRow = null
      if (target.newParentPlacementId !== null) {
        const el = present(container).querySelector<HTMLElement>(`.outline-item-row[data-placement-id="${CSS.escape(target.newParentPlacementId)}"]`)
        const key = el?.dataset.parentBlockId
        parentRow = key === undefined ? undefined : held(key)?.find((r) => r.placement.id === target.newParentPlacementId)
        if (parentRow === undefined) return false
      }
      const wrapper = parentRow?.isClone === true ? wrapperFor(parentRow) : undefined
      const made = dropEdit(rows as NonNullable<(typeof rows)[number]>[], target.newParentId, parentRow, held(target.newParentId) ?? null, target.insertBeforePlacementId, wrapper, hiddenIn)
      if (made === null) return false
      // The typing before the drag is its own step, undone after the drop's.
      flushTextEdit()
      if (!editAtKey({ label: 'drop', ...made, primaryBlockId: state.draggedBlockIds[0] ?? present(state.placementIds[0]) })) return false
      const focus = focusAfterDrop(state, target)
      if (focus) outlinerCtx.forcePendingFocus(focus)
      return true
    }

    // Option held at the drop (backlog #142): the nodes placed again there, their rows left where they were.
    async function dropClonesAt(state: DragState, target: PlacementTarget) {
      if (state.draggedBlockIds.length === 0 || (await wouldCreateCycle(state.draggedBlockIds, target.newParentId))) return
      flushTextEdit()
      const host = await dropClones(state.draggedBlockIds, target).catch((err: unknown) => { console.error('Option-drag refused', err); return null })
      if (host === null) return
      const opens = hostToOpen(target, host.placementId)
      if (opens) collapseRef.current.ensureExpanded(opens)
      bump([`children:${host.parentId}`])
    }

    async function performDrop(state: DragState, target: PlacementTarget) {
      if (dropAtKey(state, target)) {
        // The host opens in the drop's commit, its rows with it.
        const opens = hostToOpen(target, target.newParentPlacementId)
        if (opens) collapseRef.current.ensureExpanded(opens)
        foldedWash(target)?.()
        return
      }
      // A drop through the main process lands after awaits, its rows drawn
      // at their old places meanwhile: stood on the ghost only then, a row
      // jumped there from its old place. It travels from its old place, as
      // before, until every drop lands in the frame of its release
      // (macedotavares/aleph-backlog#1924 lifts this).
      forgetDropOrigins()
      // Cycle gate: only relevant when the target is a placement-tree drop
      // and the source carries blocks that could become their own ancestors.
      if (state.draggedBlockIds.length > 0) {
        const cycle = await wouldCreateCycle(state.draggedBlockIds, target.newParentId)
        if (cycle) { forgetDropOrigins(); return }
      }
      await outlinerCtx.runWithBlurSuppressed(async () => {
        await performPlacementToPlacement(state, target)
      })
      // After any placement drop that gives newParentId a fresh child,
      // make sure the host row is expanded — otherwise the just-dropped
      // row would land hidden behind a collapsed parent. Collapse state
      // is keyed per-PLACEMENT (clones each track their own state), so
      // we have to use the placement id of the anchor row, not the
      // block id. ensureExpanded handles the defaultCollapsed-flipped
      // semantics of the main outliner's persisted set.
      const opens = hostToOpen(target, target.newParentPlacementId)
      if (opens) collapseRef.current.ensureExpanded(opens)
    }

    function handleMouseDown(e: MouseEvent) {
      if (e.button !== 0) return
      const target = e.target
      // Could be SVGElement (the bullet's inner <svg>/<circle>), so check
      // against the broader Element type — closest() works on both.
      if (!(target instanceof Element)) return
      const bullet = target.closest('.outline-item-bullet') as HTMLElement | null
      if (!bullet) return
      const row = bullet.closest('.outline-item-row[data-row-block-id]') as HTMLElement | null
      if (!row) return
      // Informational rows (the property def rendered inside a block's
      // properties table, TagSchemaList rows, references-panel entries)
      // aren't structurally part of the outline at this location — they
      // mirror a block whose canonical placement is elsewhere. Dragging
      // would yank the canonical placement under whatever the user
      // dropped onto, which is never what the user means here. Bail.
      if (row.closest('[data-dnd-disabled="true"]') || row.dataset.dndDisabled === 'true') return
      const blockId = row.dataset.rowBlockId
      if (!blockId) return
      const rowKey = row.dataset.rowKey ?? ''

      const sel = selectedIdsRef.current
      // Distance from the source-bullet's left edge to where the user
      // actually pressed. A 28px-wide hit area means a click on the bullet's
      // visual center already lands ~14px inside the bullet — without this
      // offset, computeDropTarget would treat that 14px as a horizontal
      // intent shift and round to depth+1 (nest) on a strictly vertical
      // drag.
      const sourceBulletLeft = bullet.getBoundingClientRect().left
      const dragOffsetX = e.clientX - sourceBulletLeft

      // A value row reorders by the keyboard; its row says so too
      // (`data-dnd-disabled`), and this keeps the hook from reading it as a
      // placement.
      if (row.dataset.propertyValueId) return

      // Placement-source drag.
      const placementId = row.dataset.placementId
      const parentBlockId = row.dataset.parentBlockId
      if (!placementId || !parentBlockId) return

      let draggedBlockIds: string[]
      let placementIds: string[]
      let startParentBlockIds: string[]
      let ghostLabel: string

      if (sel.has(rowKey) && sel.size > 1) {
        const movableRows = visibleRows().filter(
          (r) => sel.has(r.key) && !isValueRow(r) && r.placementId !== null && r.parentBlockId !== null,
        )
        draggedBlockIds = movableRows.map((r) => present(r.blockId))
        placementIds = movableRows.map((r) => present(r.placementId))
        startParentBlockIds = movableRows.map((r) => present(r.parentBlockId))
        ghostLabel = rowLabel(movableRows[0]?.el)
      } else {
        draggedBlockIds = [blockId]
        placementIds = [placementId]
        startParentBlockIds = [parentBlockId]
        ghostLabel = rowLabel(row)
        if (!sel.has(rowKey)) clearSelection('acted')
      }

      // A selection holding a year, a month or a day takes no drag (#1334).
      if (placementIds.length === 0 || (sel.size > 1 && sel.has(rowKey) && visibleRows().some((r) => sel.has(r.key) && r.placeFixed))) return

      stateRef.current = {
        active: false,
        draggedBlockIds,
        placementIds,
        startParentBlockIds,
        startX: e.clientX,
        startY: e.clientY,
        dragOffsetX,
        pointerX: e.clientX,
        pointerY: e.clientY,
        ghostLabel,
        multi: draggedBlockIds.length,
        target: null,
        hoverRowId: null,
        hoverStart: 0,
        hoverExpandedFor: null,
        own: present(container).contains(bullet),
        scrollRaf: null,
        scrollDy: 0,
      }
      window.addEventListener('mousemove', handleMouseMove, true)
      window.addEventListener('mouseup', handleMouseUp, true)
    }

    // Whether the pointer is over this hook's canvas. A split view runs a
    // hook per pane, and both hear every press (the listener is the
    // document's), so only the pane under the pointer takes part: its
    // line, its ghost, and the drop; the other shows nothing and drops
    // nothing (W3 review, 2026-10-09: both drew a line, each at the row of
    // its own nearest the pointer's height, and both moved the row).
    function pointerOverCanvas(clientX: number, clientY: number): boolean {
      const r = present(container).getBoundingClientRect()
      return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom
    }

    function handleMouseMove(e: MouseEvent) {
      const state = stateRef.current
      if (!state) return
      state.pointerX = e.clientX
      state.pointerY = e.clientY
      // Option held: the drop places clones, and the cursor says so (backlog #142).
      document.body.classList.toggle('outliner-dnd-copy', state.active && e.altKey)
      if (!state.active) {
        if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) < THRESHOLD) return
        startDrag(state)
      }
      // A tab under the pointer wins over the rows: the bar is above the page. No line, and no edge scroll.
      const tab = outlinerCtx.readOnly ? undefined : tabs.over({ x: e.clientX, y: e.clientY }, present(container), state.own, state.draggedBlockIds)
      if (tab !== undefined) {
        state.target = tab
        leaveRows(state)
        setOverlay({ active: true, pointerX: e.clientX, pointerY: e.clientY, ghostLabel: state.ghostLabel, ghostCount: state.multi, target: tab })
        return
      }
      if (!pointerOverCanvas(e.clientX, e.clientY)) {
        state.target = null
        leaveRows(state)
        setOverlay({ active: false, pointerX: e.clientX, pointerY: e.clientY, ghostLabel: state.ghostLabel, ghostCount: state.multi, target: null })
        return
      }
      const target = computeDropTarget(e.clientX, e.clientY)
      state.target = target
      updateAutoExpand(e.clientX, e.clientY)
      updateAutoScroll(e.clientY)
      setOverlay({ active: true, pointerX: e.clientX, pointerY: e.clientY, ghostLabel: state.ghostLabel, ghostCount: state.multi, target })
    }

    function handleMouseUp(e: MouseEvent) {
      const state = stateRef.current
      window.removeEventListener('mousemove', handleMouseMove, true)
      window.removeEventListener('mouseup', handleMouseUp, true)
      if (!state) return
      endDrag(state.active, e.altKey)
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && stateRef.current?.active) {
        e.preventDefault()
        endDrag(false)
      }
    }

    document.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('mousemove', handleMouseMove, true)
      window.removeEventListener('mouseup', handleMouseUp, true)
      tabs.end()
    }
  }, [containerRef, outlinerCtx, bump, clearSelection])

  return overlay
}
