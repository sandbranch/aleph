import React, { useEffect, useRef, useState } from 'react'
import { chipPageId } from '../../lib/file-nodes.js'
import { LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROWS_CLIPBOARD_MIME,
  TAGS_BLOCK_ID,
  generateKeyBetween,
  indentRunsEdit,
  outdentRunsEdit,
  type BlockWithPlacement,
  type ClipboardSourceRow,
  type CopiedRows,
  type PasteTarget,
  type TaskState, present, now as clockNow } from '@aleph/shared'
import { useSelectionContext } from '../../contexts/SelectionContext.js'
import { useCollapseContext } from '../../contexts/CollapseContext.js'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import { useDataVersion } from '../../contexts/DataVersion.js'
import { localDataService, rawLocalDataService } from '../../services/local-data-service.js'
import { chromeInset } from '../../lib/chrome.js'
import { fieldAddressOf } from '../../lib/property-keys.js'
import { edgeScrollDelta, outlineScroller } from '../../lib/edge-scroll.js'
import { focusedRowKey, focusRowAtEnd, landingEditor, pageRows, rangeKeys, ringsFixed, ringsFrame, topMostSelected, widenedSelection } from '../../lib/selection-rows.js'
import { ROW_FOCUSABLE, RowsModel, listsCalendar, type KnownRow, type VisibleRow } from '../../lib/visible-rows.js'
import { contentToPlainText, parseSoleLink } from '../../lib/render-links.js'
import { editAtKey } from '../../services/outline-edit.js'
import {
  historyStore,
  recordRemovePropertyValue,
  recordDeleteRenderings,
  recordDissolveLibraryNode,
  recordSetTaskState,
  recordReorderPropertyValues,
  recordMovePlacement,
  recordReifyPlacementToWrapper,
} from '../../services/history/index.js'
import { maybeCollapseWrapper } from '../../lib/wrapper-collapse.js'
import { IS_MAC, isMacContextClick, isModKey, typesCharacter } from '../../lib/keys.js'
import { registerSelectAll, takePasteAsClones } from '../../lib/edit-menu.js'
import { rememberCopied } from '../../lib/plain-paste.js'
import { ringRowBell } from '../../lib/row-bell.js'
import { typeHeldKeysInto } from '../../lib/held-keys.js'
import { markTouched } from '../../lib/undo-mark.js'
import { useRowsClipboard } from '../../hooks/useRowsClipboard.js'
import { useLibraryDissolve } from '../../hooks/useLibraryDissolve.js'
import { rememberMoveTo } from '../../hooks/useMoveTo.js'
import { COLLAPSE_ALL_EVENT } from '../../lib/collapse-all.js'
import { GUARD_ROWS, guardText } from '../../lib/expansion-guard.js'
import { showToast } from '../../lib/toast.js'

// Marquee (rectangle) selection. Mousedown on outliner whitespace starts a
// drag; rows whose bounding box intersects the rectangle become selected.
// Mousedown on a contentEditable / button / link / pill is left alone so
// native text-selection and clicks still work — and clears any prior marquee
// selection so the visual state matches the user's intent.
interface MarqueeRect { x: number; y: number; w: number; h: number }

interface MarqueeState {
  rect: MarqueeRect | null
  active: boolean
}

export function useMarqueeSelection(containerRef: React.RefObject<HTMLDivElement>): MarqueeState {
  const [rect, setRect] = useState<MarqueeRect | null>(null)
  const [active, setActive] = useState(false)
  const { selectedIds, setSelectedIds, clear, anchorRef } = useSelectionContext()
  // The rows on screen, in order (`lib/visible-rows.ts`): which rows a
  // rectangle crosses is read from their elements, everything else from here.
  const { rows: model } = useOutlinerContext()
  // Read by the Cmd and Shift gestures, which start from what is selected.
  const selectedRef = useRef(selectedIds)
  selectedRef.current = selectedIds

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // Where the drag started, in the scroller's CONTENT coordinates, so the
    // rectangle stays pinned to the rows it began on while the view
    // auto-scrolls under it.
    let dragStart: { x: number; contentY: number } | null = null
    let pointer = { x: 0, y: 0 }
    let dragging = false
    // When mousedown lands inside a contenteditable, we let native text
    // selection run as long as the cursor stays within that editor — this
    // preserves "drag to select text within a block". The moment the cursor
    // leaves that editor, we promote the gesture to a marquee so the user
    // can extend selection across multiple blocks.
    let originEditor: HTMLElement | null = null
    let inMarqueeMode = false
    // A Cmd gesture adds to what was selected: a Cmd+drag unions its hits
    // with `additiveBase`, a Cmd+click toggles `pendingToggle` in it.
    let additiveBase: Set<string> | null = null
    let pendingToggle: string | null = null
    let scrollRaf: number | null = null
    const THRESHOLD = 4
    const scroller = outlineScroller(container)

    function isClickableTarget(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false
      // [draggable="true"] is here so native HTML5 DnD on any handle
      // takes priority over starting a marquee — without it, the
      // marquee's preventDefault on mousedown cancels the drag init.
      // `.block-editor-input[contenteditable="false"]` covers pill-mode
      // content cells: they're not text editors, so marquee shouldn't
      // start there, but they DO need their own mousedown / dblclick
      // sequence (the pill's double-click-to-edit gesture). Without
      // this, marquee's preventDefault would suppress the dblclick.
      // `.outline-item-row.is-pill-mode` covers the row's whitespace
      // around the pill content — clicks there reify the placement
      // into a wrapper block, and we need the click event to fire
      // (WebKit suppresses click after a preventDefault'd mousedown).
      // `.attachment-image` and `.file-chip`: an image figure's click opens
      // the lightbox and its thumb drags a resize; a chip's press toggles
      // or opens (A2, docs/plans/attachments.md). A marquee starting there
      // would eat the click pair under its shield.
      // `[data-pill-widget]`: a pill widget maps its own press to a slot
      // and takes focus, wherever it sits. A Date value's pill is one in a
      // row that isn't in pill mode (the fifth look, docs/plans/datetime.md).
      // A web link's pill selects on a press and shows its toolbar, as a chip does (docs/plans/web-link-pill.md);
      // a formula at rest, its caret (FX2), and a built row's text at rest, its typed text's (backlog #31).
      // A card's press opens its page (docs/plans/page-layouts.md).
      return !!target.closest(
        'button, a, input, textarea, select, label, [role="button"], [draggable="true"], .inline-link, .block-tag, .outline-item-bullet, .block-editor-input[contenteditable="false"], .outline-item-row.is-pill-mode, [data-pill-widget], .attachment-image, .file-chip, .web-link, .auto-link, .formula-rest, [data-built-rest], .outline-item.card-row'
      )
    }

    // Elements whose own Cmd / Shift click means something: Cmd+click on a
    // URL opens it, on a link or a pill it opens a new tab (Shift the side
    // pane), on a bullet it folds the row. A modified click anywhere else on
    // a row selects.
    function keepsModifiedClick(target: HTMLElement): boolean {
      return !!target.closest(
        'button, a, input, textarea, select, label, [role="button"], .inline-link, .clone-pill, .auto-link, .web-link, .block-tag, .outline-item-bullet',
      )
    }

    // The selectable row under the pointer: a hidden row (a clause's node, a
    // table's key cell) is none.
    function rowAt(target: HTMLElement): VisibleRow | null {
      const row = model.rowAt(target)
      return row !== null && !row.hidden ? row : null
    }

    function blurActive() {
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur()
      }
    }

    function promoteToMarquee() {
      inMarqueeMode = true
      setActive(true)
      // Wipe whatever text the native selection grabbed before we took over.
      document.getSelection()?.removeAllRanges()
    }

    function beginTracking(e: MouseEvent) {
      dragStart = { x: e.clientX, contentY: e.clientY + scroller.scrollTop }
      pointer = { x: e.clientX, y: e.clientY }
      dragging = false
      window.addEventListener('mousemove', handleMouseMove)
      window.addEventListener('mouseup', handleMouseUp)
    }

    function handleMouseDown(e: MouseEvent) {
      if (e.button !== 0 || isMacContextClick(e)) return
      if (!(e.target instanceof HTMLElement)) return
      // Sidebar and titlebar clicks are owned by the chrome — never start a
      // marquee from there. The titlebar matters now that content scrolls
      // beneath it: a press on the bar is a press on chrome, not on the row
      // that happens to be behind it. The side pane's left edge drags its width.
      if (e.target.closest('.sidebar')) return
      if (e.target.closest('.main-titlebar, .side-pane-resize-handle')) return
      // The Map owns its presses: a click off every pin lets the selected
      // place go, and a sweep's shield took the release from it while a
      // page was open in the side pane (your note, 2026-11-18). The Graph's
      // pan stops a press from reaching here; MapLibre lets it through.
      if (e.target.closest('.map-view')) return
      // Popovers are portaled to <body> and own their clicks, and so does
      // a dialog: the lightbox and the PDF viewer in it (MD2), whose text
      // layer is selected by dragging. A sweep started there cleared the
      // selection on every move (your report of 2026-10-15).
      if (e.target.closest('.overlay-surface, [role="dialog"]')) return

      const row = rowAt(e.target)
      const modified = isModKey(e)

      // Cmd: a click toggles the row, a drag adds a marquee's rows. With
      // nothing selected yet, the row being edited joins first, so the
      // gesture reads "this one too".
      if (modified && !keepsModifiedClick(e.target)) {
        const base = new Set(selectedRef.current)
        const editing = focusedRowKey(model)
        if (base.size === 0 && editing) base.add(editing)
        additiveBase = base
        pendingToggle = row?.key ?? null
        originEditor = null
        blurActive()
        promoteToMarquee()
        e.preventDefault()
        beginTracking(e)
        return
      }

      // Shift+click on another row selects the range from the anchor. In
      // the row being edited it stays the editor's: extend the text.
      if (e.shiftKey && row && !keepsModifiedClick(e.target)) {
        const key = row.key
        const editing = focusedRowKey(model)
        if (editing === key) return
        const rows = model.visible()
        const firstSelected = rows.find((r) => selectedRef.current.has(r.key))
        const anchor = anchorRef.current ?? firstSelected?.key ?? editing
        e.preventDefault()
        blurActive()
        if (!anchor) {
          anchorRef.current = key
          setSelectedIds(new Set([key]), 'dismissed', 'mouse')
          return
        }
        anchorRef.current = anchor
        setSelectedIds(new Set(rangeKeys(rows, anchor, key)), 'dismissed', 'mouse')
        return
      }

      if (isClickableTarget(e.target)) {
        // Buttons / links / pills handle themselves. Drop any prior marquee
        // selection so the click feels clean.
        clear('dismissed')
        return
      }
      additiveBase = null
      pendingToggle = null
      inMarqueeMode = false
      // A press on a text cell's blank (beside inline tags, right of a formula
      // row) is one on its text, or its pill: the row puts the caret there.
      originEditor = (e.target.closest('[contenteditable="true"]')
        ?? e.target.closest('.block-title-cell:is(.has-inline-tags, .is-formula)')?.querySelector('.block-editor-input[contenteditable="true"], [data-pill-widget]')
        ?? null) as HTMLElement | null

      if (originEditor) {
        // Started on text. Let the browser run text selection inside this
        // editor. We'll promote to marquee in handleMouseMove if the cursor
        // exits the editor.
        clear('dismissed')
      } else {
        // Started on whitespace. Start the marquee right away.
        // `e.preventDefault()` below blocks the browser's default focus
        // shift, which has the side-effect of pinning focus on whatever
        // was focused before — including a pill row that's in edit
        // mode. That kept blur from firing, so the row never exited
        // edit mode. Force-blur first so handleBlur runs and edit-mode
        // state (isEditingPill, the `is-pill-editing` class, the
        // unwrapped clone-pill rendering) cleans up before marquee
        // takes over.
        blurActive()
        promoteToMarquee()
        e.preventDefault()
      }
      beginTracking(e)
    }

    // Rectangle from the drag start (pinned to content) to the pointer, and
    // the rows it crosses.
    function updateMarquee() {
      if (!dragStart) return
      const startY = dragStart.contentY - scroller.scrollTop
      // Rows scrolled under the titlebar are still laid out — they are just
      // behind frosted glass. Clamping the POINTER to the first visible line
      // keeps a marquee dragged up into the bar from picking up rows the
      // user cannot see. The start is not clamped: it is pinned to the row
      // the drag began on, which auto-scroll may have carried out of view,
      // and the rows between still belong to the sweep.
      const pointerY = Math.max(pointer.y, chromeInset())
      const x = Math.min(pointer.x, dragStart.x)
      const y = Math.min(pointerY, startY)
      const w = Math.abs(pointer.x - dragStart.x)
      const h = Math.abs(pointerY - startY)
      setRect({ x, y, w, h })

      const right = x + w
      const bottom = y + h
      const top = y
      const hits = new Set<string>(additiveBase ?? [])
      for (const row of model.visible()) {
        const r = row.el.getBoundingClientRect()
        if (r.right >= x && r.left <= right && r.bottom >= top && r.top <= bottom) hits.add(row.key)
      }
      setSelectedIds(hits, 'dismissed', 'mouse')
    }

    // Near the top or bottom edge the view scrolls, and the marquee keeps
    // selecting as rows pass under the pointer.
    function autoScrollTick() {
      const dy = edgeScrollDelta(pointer.y, scroller)
      if (!dragging || dy === 0) {
        scrollRaf = null
        return
      }
      scroller.scrollBy(0, dy)
      updateMarquee()
      scrollRaf = requestAnimationFrame(autoScrollTick)
    }

    function stopAutoScroll() {
      if (scrollRaf !== null) cancelAnimationFrame(scrollRaf)
      scrollRaf = null
    }

    function handleMouseMove(e: MouseEvent) {
      if (!dragStart) return
      pointer = { x: e.clientX, y: e.clientY }

      // If we started inside a text editor, decide whether the gesture has
      // become a multi-block drag yet. Once the cursor leaves the origin
      // editor, switch to marquee — the shield mounts on the next render
      // and everything from here on out is the same as a whitespace drag.
      if (!inMarqueeMode) {
        if (originEditor) {
          const under = document.elementFromPoint(e.clientX, e.clientY)
          if (under && originEditor.contains(under)) {
            // Still inside the origin editor — native text selection owns
            // this gesture.
            return
          }
          // Past the text's start or end, on its row's line, it is still
          // the text being selected: a drag from mid-row toward its start
          // runs off the text's left edge on its way. Only a drag into
          // another row is a sweep of rows (your Inbox, 2026-10-28). The
          // title's line is its own.
          const band = (originEditor.closest('.outline-item-row') ?? originEditor).getBoundingClientRect()
          if (e.clientY >= band.top && e.clientY <= band.bottom) return
          promoteToMarquee()
        }
      }

      if (!dragging) {
        const startY = dragStart.contentY - scroller.scrollTop
        if (Math.hypot(e.clientX - dragStart.x, e.clientY - startY) < THRESHOLD) return
        dragging = true
        document.getSelection()?.removeAllRanges()
      }
      e.preventDefault()
      updateMarquee()
      if (scrollRaf === null && edgeScrollDelta(pointer.y, scroller) !== 0) {
        scrollRaf = requestAnimationFrame(autoScrollTick)
      }
    }

    function handleMouseUp() {
      const wasDragging = dragging
      const wasMarquee = inMarqueeMode
      const base = additiveBase
      const toggle = pendingToggle
      dragStart = null
      dragging = false
      inMarqueeMode = false
      originEditor = null
      additiveBase = null
      pendingToggle = null
      stopAutoScroll()
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
      if (!wasMarquee) {
        // Gesture stayed inside an editor (or was a plain click on text).
        // Native text selection / focus already happened — leave it alone.
        return
      }
      setRect(null)
      setActive(false)
      if (base !== null) {
        if (!wasDragging) {
          // Cmd+click: toggle the row in what was there.
          const next = new Set(base)
          if (toggle !== null) {
            if (next.has(toggle)) next.delete(toggle)
            else {
              next.add(toggle)
              anchorRef.current = toggle
            }
          }
          setSelectedIds(next, 'dismissed', 'mouse')
        }
        return
      }
      if (!wasDragging) {
        // Marquee was armed but the user never crossed the threshold — treat
        // as a plain click on whitespace and clear any prior selection.
        clear('dismissed')
        return
      }
      // A fresh marquee's first row is where Shift+click measures from.
      const first = model.visible().find((r) => selectedRef.current.has(r.key))
      anchorRef.current = first?.key ?? null
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') clear('dismissed')
    }

    // The caret going back into a row (↑, ↓ or Enter after a keyboard
    // selection) ends the selection, as in Tana and Logseq. Left on, the row
    // read as selected under the caret, and the selection's keys still acted
    // on every selected row: Backspace deleted them all. Every gesture that
    // selects rows blurs the editor first, so none of them lands here.
    function handleFocusIn(e: FocusEvent) {
      const t = e.target as HTMLElement | null
      if (t?.matches?.('[contenteditable="true"][data-block-id], [data-pill-widget][data-block-id]')) clear('dismissed')
    }

    // Listen at the document level — drags often start in the empty area to
    // the right of the .outliner column (inside .app-main), and a listener
    // scoped to .outliner would never see those mousedowns.
    document.addEventListener('mousedown', handleMouseDown)
    window.addEventListener('keydown', handleKeyDown)
    container.addEventListener('focusin', handleFocusIn)
    return () => {
      stopAutoScroll()
      container.removeEventListener('focusin', handleFocusIn)
      document.removeEventListener('mousedown', handleMouseDown)
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [containerRef, model, setSelectedIds, clear, anchorRef])

  return { rect, active }
}

// Keyboard actions on the active marquee selection. Backspace/Delete trash
// every selected block; Cmd/Ctrl+ArrowUp/Down shift the selected placements
// up/down within their parent (each one gets the existing single-block move
// applied, processed in DOM order so a contiguous group migrates as a unit).
// Returns the dialog a delete of Library rows may open, for the canvas to
// render.
export function useSelectionActions(
  containerRef: React.RefObject<HTMLDivElement>,
  // The page the outline shows: a paste or Select All with nothing focused
  // lands there. Null for a shell that isn't a page (the graph's preview).
  pageId: string | null = null,
): React.ReactNode {
  const { selectedIds, setSelectedIds, clear, anchorRef, viaKeyboardRef, actionsRef } = useSelectionContext()
  const rowsClipboard = useRowsClipboard()
  const rowsClipboardRef = useRef(rowsClipboard)
  rowsClipboardRef.current = rowsClipboard
  const pageIdRef = useRef(pageId)
  pageIdRef.current = pageId
  const { requestDissolve, confirmDialog } = useLibraryDissolve()
  const requestDissolveRef = useRef(requestDissolve)
  requestDissolveRef.current = requestDissolve
  const { ensureExpanded } = useCollapseContext()
  const ensureExpandedRef = useRef(ensureExpanded)
  ensureExpandedRef.current = ensureExpanded
  const { bump, heldList, hiddenIn } = useDataVersion()
  const heldListRef = useRef(heldList)
  heldListRef.current = heldList
  const hiddenInRef = useRef(hiddenIn)
  hiddenInRef.current = hiddenIn
  const outlinerCtx = useOutlinerContext()
  // The rows on screen, in order, with their facts (`lib/visible-rows.ts`).
  const model = outlinerCtx.rows
  // Avoid reattaching the keydown listener on every selection change.
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds
  const outlinerCtxRef = useRef(outlinerCtx)
  outlinerCtxRef.current = outlinerCtx

  useEffect(() => {
    async function deleteSelected() {
      const keys = selectedIdsRef.current
      if (keys.size === 0 || ringsFrame(model, keys)) return
      // Resolve each selected row-key to the action it implies:
      // - value rows  → removePropertyValue (trashing the underlying orphan
      //   leaves the value visible on next reload)
      // - Library entries (a top-level Library row, or a search result
      //   showing one) → dissolve the node (O7): what used it keeps plain
      //   text, after a warning when anything does
      // - every other row → deleteRendering, where the main process decides
      //   between detaching this placement and trashing the node
      const valueIds: string[] = []
      const renderings: KnownRow[] = []
      const libraryRows: KnownRow[] = []
      // A selected row inside a selected row goes with it: deleting both
      // would remove the child twice (O3).
      topMostSelected(model, keys).forEach((row) => {
        if (row.propertyValueId !== null) {
          valueIds.push(row.propertyValueId)
          return
        }
        if (row.placementId === null || row.blockId === null) return
        if (row.libraryEntry) libraryRows.push(row)
        else renderings.push(row)
      })
      const run = async () => {
        // Wrap in blur-suppression so handleBlur on momentarily-blurred editors
        // doesn't auto-trash empty blocks or convert sole-link blocks to clones
        // (which would multiply placements per action). One history batch so
        // the whole multi-row delete reverses in a single Cmd+Z.
        await outlinerCtxRef.current.runWithBlurSuppressed(async () => {
          await historyStore.batch('selection-delete', async () => {
            // Capture pre-state for value rows before we delete them — the
            // recorded service can't read it on its own.
            for (const valueId of valueIds) {
              const meta = readValuePreState(model, valueId)
              if (meta) {
                await recordRemovePropertyValue(valueId, fieldAddressOf(meta.propertyId), meta.value, meta.refBlockId)
              } else {
                await rawLocalDataService.removePropertyValue(valueId)
              }
            }
            // Each parent's rows read once: Select All on a long page makes
            // a selection of hundreds under one parent.
            const positions = new Map<string, Map<string, string>>()
            const deleting: Array<{ placementId: string; blockId: string; parentId: string | null; position: string }> = []
            for (const row of renderings) {
              const placementId = present(row.placementId)
              const parentId = row.parentBlockId
              let position = ''
              if (parentId !== null) {
                let under = positions.get(parentId)
                if (under === undefined) {
                  under = new Map((await localDataService.getChildren(parentId)).map((c) => [c.placement.id, c.placement.position]))
                  positions.set(parentId, under)
                }
                position = under.get(placementId) ?? ''
              }
              deleting.push({ placementId, blockId: present(row.blockId), parentId, position })
            }
            // Every row in one call, one transaction and one save.
            await recordDeleteRenderings(deleting)
            for (const row of libraryRows) await recordDissolveLibraryNode(present(row.blockId))
          }, null)
          bump()
          clear('acted')
        })
      }
      if (libraryRows.length === 0) {
        await run()
        return
      }
      await requestDissolveRef.current(
        libraryRows.map((r) => present(r.blockId)),
        libraryRows.map((r) => contentToPlainText(r.content)),
        run,
      )
    }

    async function moveSelected(direction: 'up' | 'down') {
      const ids = selectedIdsRef.current
      if (ids.size === 0 || ringsFixed(model, ids)) return

      // The model's order is the visual order; for "up" we process
      // top-to-bottom so a group of contiguous selected siblings migrates
      // upward as a unit. For "down" we reverse so the group migrates
      // downward as a unit. The rows a window leaves out move too.
      const rows = model.known()
      let selectedRows = rows.filter((r) => ids.has(r.key))
      if (direction === 'down') selectedRows = selectedRows.reverse()

      await outlinerCtxRef.current.runWithBlurSuppressed(async () => {
        await historyStore.batch('selection-move', async () => {
          // Property-value rows reorder via reorderPropertyValues, not
          // movePlacement — they're not in the placements table. Group
          // selected value rows by property, compute the new order in one
          // shot per property, dispatch a single reorder call. The shift
          // rule mirrors the placement loop: each contiguous run of
          // selected siblings migrates by one slot in the chosen direction.
          const valueSelectionByProperty = new Map<string, Set<string>>()
          for (const row of selectedRows) {
            const valueId = row.propertyValueId
            const propertyId = row.propertyId
            if (valueId === null || propertyId === null) continue
            let set = valueSelectionByProperty.get(propertyId)
            if (!set) {
              set = new Set<string>()
              valueSelectionByProperty.set(propertyId, set)
            }
            set.add(valueId)
          }
          for (const [propertyId, selectedSet] of valueSelectionByProperty) {
            const ordered = rows
              .filter((r) => r.propertyId === propertyId)
              .map((r) => r.propertyValueId)
              .filter((v): v is string => v !== null)
            if (ordered.length < 2) continue
            const before = [...ordered]
            // Single-pass swap: every selected row whose neighbor in the
            // direction is unselected swaps with that neighbor.
            if (direction === 'up') {
              for (let i = 1; i < ordered.length; i++) {
                if (selectedSet.has(present(ordered[i])) && !selectedSet.has(present(ordered[i - 1]))) {
                  ;[ordered[i - 1], ordered[i]] = [present(ordered[i]), present(ordered[i - 1])]
                }
              }
            } else {
              for (let i = ordered.length - 2; i >= 0; i--) {
                if (selectedSet.has(present(ordered[i])) && !selectedSet.has(present(ordered[i + 1]))) {
                  ;[ordered[i], ordered[i + 1]] = [present(ordered[i + 1]), present(ordered[i])]
                }
              }
            }
            await recordReorderPropertyValues(propertyId, before, ordered)
          }

          for (const row of selectedRows) {
            const placementId = row.placementId
            const parentBlockId = row.parentBlockId
            if (placementId === null || parentBlockId === null) continue

            const siblings = await localDataService.getChildren(parentBlockId)
            const idx = siblings.findIndex((s) => s.placement.id === placementId)
            if (idx === -1) continue

            let newPos: string
            const oldPos = present(siblings[idx]).placement.position
            if (direction === 'up') {
              if (idx === 0) continue
              const prev = present(siblings[idx - 1])
              const beforePrev = siblings[idx - 2]
              newPos = generateKeyBetween(beforePrev?.placement.position ?? null, prev.placement.position)
            } else {
              if (idx === siblings.length - 1) continue
              const next = present(siblings[idx + 1])
              const afterNext = siblings[idx + 2]
              newPos = generateKeyBetween(next.placement.position, afterNext?.placement.position ?? null)
            }

            await recordMovePlacement(placementId, parentBlockId, oldPos, parentBlockId, newPos)
          }
        })
        bump()
      })
    }

    // Tree rows of the selection a structural batch acts on: top-most, with
    // a placement (a value row has none), in visible order.
    function structuralRows(): KnownRow[] {
      return topMostSelected(model, selectedIdsRef.current).filter(
        (r) => r.placementId !== null && r.parentBlockId !== null && r.propertyValueId === null,
      )
    }

    // The lists a run of moves reads, each fetched once and kept in step with
    // the moves, so 25 rows cost one round trip per move and one per list,
    // where each row read its siblings, the target's rows and the clone
    // check again (your report, 2026-10-10: 25 rows took noticeably long,
    // and a couple felt less than snappy).
    function listCache() {
      const lists = new Map<string, Awaited<ReturnType<typeof localDataService.getChildren>>>()
      return {
        async get(parentId: string) {
          let list = lists.get(parentId)
          if (list === undefined) {
            list = await localDataService.getChildren(parentId)
            lists.set(parentId, list)
          }
          return list
        },
        /** The row left `fromId` for `toId`, at `position`. */
        moved(row: KnownRow, fromId: string, toId: string, position: string) {
          const from = lists.get(fromId)
          const idx = from?.findIndex((c) => c.placement.id === row.placementId) ?? -1
          const entry = idx === -1 ? undefined : present(from).splice(idx, 1)[0]
          const to = lists.get(toId)
          if (entry === undefined || to === undefined) return
          const landed = { ...entry, placement: { ...entry.placement, parentId: toId, position } }
          const after = to.findIndex((c) => c.placement.position > position)
          if (after === -1) to.push(landed)
          else to.splice(after, 0, landed)
        },
      }
    }

    // The selected rows as their lists show them, when each is a row of the
    // outline a gesture moves at the key (P4): none of the Tags page's or
    // Properties' rows, which keep the main process's way (your answer of
    // 2026-10-26), and none a list the window doesn't hold.
    function rowsAtKey(rows: KnownRow[]): BlockWithPlacement[] | null {
      const config = new Set<string | null>([TAGS_BLOCK_ID, PROPERTIES_BLOCK_ID])
      if (outlinerCtxRef.current.readOnly || config.has(pageIdRef.current)) return null
      const out: BlockWithPlacement[] = []
      for (const r of rows) {
        for (let at: KnownRow | null = r; at !== null; at = at.parent) {
          if (config.has(at.blockId) || config.has(at.parentBlockId)) return null
        }
        const row = heldListRef.current(present(r.parentBlockId))?.find((c) => c.placement.id === r.placementId)
        if (row === undefined) return null
        out.push(row)
      }
      return out
    }

    // Tab on a selection (O3): each run of selected siblings goes to the end
    // of the nearest unselected sibling above it, as single-row Tab does.
    async function indentSelected() {
      const rows = structuralRows()
      if (rows.length === 0 || ringsFixed(model, selectedIdsRef.current)) return
      // At the key, from what the window shows (P4): the moves as one edit,
      // the rows they go under opened in its commit.
      const shown = rowsAtKey(rows)
      const made = shown === null ? null : indentRunsEdit(shown, selectedIdsRef.current, (key) => heldListRef.current(key), (key) => hiddenInRef.current(key))
      if (made !== null && editAtKey({ label: 'selection-indent', ...made, primaryBlockId: null, bellBlockId: present(present(shown)[0]).block.id })) {
        for (const id of made.open) ensureExpandedRef.current(id)
        return
      }
      const keys = selectedIdsRef.current
      const touched = new Set<string>()
      const lists = listCache()
      const cloneChecks = new Map<string, Promise<boolean>>()
      await outlinerCtxRef.current.runWithBlurSuppressed(async () => {
        await historyStore.batch('selection-indent', async () => {
          for (const row of rows) {
            const placementId = present(row.placementId)
            const parentId = present(row.parentBlockId)
            // The Library files itself (O7): its rows stay at its top level.
            if (parentId === LIBRARY_BLOCK_ID) continue
            const siblings = await lists.get(parentId)
            const idx = siblings.findIndex((c) => c.placement.id === placementId)
            if (idx <= 0) continue
            let targetIdx = idx - 1
            while (targetIdx >= 0 && keys.has(present(siblings[targetIdx]).placement.id)) targetIdx--
            if (targetIdx < 0) continue
            let target = present(siblings[targetIdx])
            // A clone as the new parent becomes a local wrapper first, so the
            // moved rows don't appear under every place of the node
            // (single-row Tab's rule, docs/plans/library-home-clones.md, D4).
            let isClone = cloneChecks.get(target.placement.id)
            if (isClone === undefined) {
              isClone = localDataService.isClonePlacement(target.placement.id)
              cloneChecks.set(target.placement.id, isClone)
            }
            if (await isClone) {
              target = await recordReifyPlacementToWrapper(
                target.placement.id,
                target.block.id,
              )
              // The wrapper stands in the clone's slot: the next row of the
              // run finds it there, a wrapper now.
              siblings[targetIdx] = target
              cloneChecks.set(target.placement.id, Promise.resolve(false))
            }
            const kids = await lists.get(target.block.id)
            const position = generateKeyBetween(kids[kids.length - 1]?.placement.position ?? null, null)
            await recordMovePlacement(placementId, parentId, present(siblings[idx]).placement.position, target.block.id, position)
            lists.moved(row, parentId, target.block.id, position)
            ensureExpandedRef.current(target.placement.id)
            touched.add(parentId).add(target.block.id)
          }
        })
        // The rows they went under open in the commit: their lists are read with it.
        bump([...touched].map((id) => `children:${id}`))
      })
    }

    // Shift+Tab on a selection (O3): each run moves to just after its
    // parent, in order. Rows at the top of the view and rows inside a
    // calendar day stay, as with single-row Shift+Tab.
    async function outdentSelected() {
      const rows = structuralRows()
      if (rows.length === 0 || ringsFixed(model, selectedIdsRef.current)) return
      // At the key, from what the window shows (P4): the moves as one edit. A
      // wrapper a run leaves empty becomes a clone of its node, the main
      // process's way.
      const shown = rowsAtKey(rows)
      const parentRow = (r: KnownRow) =>
        r.parent?.placementId != null && r.parent.parentBlockId !== null
          ? heldListRef.current(r.parent.parentBlockId)?.find((c) => c.placement.id === present(r.parent).placementId)
          : undefined
      if (shown !== null && !rows.some((r) => r.parent === null || r.parent.calendar)) {
        const parents = new Map(rows.map((r, i) => [present(shown[i]).placement.id, parentRow(r)]))
        // A wrapper that stands elsewhere too stays as it is when emptied.
        const wrappers = new Set([...parents.values()].filter((p) => p !== undefined && parseSoleLink(p.block.content) !== null && p.placementCount <= 1).map((p) => present(p).block.id))
        const made = outdentRunsEdit(shown, (row) => parents.get(row.placement.id), (key) => heldListRef.current(key), wrappers, (key) => hiddenInRef.current(key))
        if (made !== null && editAtKey({ label: 'selection-outdent', ...made, primaryBlockId: null, bellBlockId: present(shown[0]).block.id })) return
      }
      const touched = new Set<string>()
      // Where the last row taken out of each parent landed, so the next one
      // goes after it and the run keeps its order.
      const lastLanded = new Map<string, string>()
      const emptied: Array<{ parentId: string; parentPlacementId: string; grandparentId: string }> = []
      const lists = listCache()
      await outlinerCtxRef.current.runWithBlurSuppressed(async () => {
        await historyStore.batch('selection-outdent', async () => {
          for (const row of rows) {
            const up = row.parent
            if (up === null || up.calendar) continue
            const parentId = present(row.parentBlockId)
            const grandparentId = up.parentBlockId
            const parentPlacementId = up.placementId
            if (grandparentId === null || parentPlacementId === null) continue
            // Nothing is written into the Library's top level (O7).
            if (grandparentId === LIBRARY_BLOCK_ID) continue
            const outer = await lists.get(grandparentId)
            const afterPos =
              lastLanded.get(parentId) ?? outer.find((c) => c.placement.id === parentPlacementId)?.placement.position
            if (afterPos === undefined) continue
            const next = outer.find((c) => c.placement.position > afterPos)
            const position = generateKeyBetween(afterPos, next?.placement.position ?? null)
            const own = (await lists.get(parentId)).find(
              (c) => c.placement.id === row.placementId,
            )
            if (!own) continue
            await recordMovePlacement(own.placement.id, parentId, own.placement.position, grandparentId, position)
            lists.moved(row, parentId, grandparentId, position)
            lastLanded.set(parentId, position)
            touched.add(parentId).add(grandparentId)
            emptied.push({ parentId, parentPlacementId, grandparentId })
          }
          // A sole-link wrapper left with no children goes back to being a
          // clone, as after a single Shift+Tab.
          const seen = new Set<string>()
          for (const e of emptied) {
            if (seen.has(e.parentId)) continue
            seen.add(e.parentId)
            await maybeCollapseWrapper(e.parentId, e.parentPlacementId, e.grandparentId, bump)
          }
        })
        bump()
      })
    }

    // Move to… on a selection (O3): every top-most row to the end of the
    // destination, in order.
    async function moveSelectedTo(destinationId: string) {
      const rows = structuralRows()
      if (rows.length === 0 || ringsFixed(model, selectedIdsRef.current)) return
      await outlinerCtxRef.current.runWithBlurSuppressed(async () => {
        await historyStore.batch('selection-move-to', async () => {
          for (const row of rows) {
            const parentId = present(row.parentBlockId)
            const own = (await localDataService.getChildren(parentId)).find(
              (c) => c.placement.id === row.placementId,
            )
            if (!own) continue
            const kids = await localDataService.getChildren(destinationId)
            const position = generateKeyBetween(kids[kids.length - 1]?.placement.position ?? null, null)
            await recordMovePlacement(own.placement.id, parentId, own.placement.position, destinationId, position)
          }
        })
        rememberMoveTo(destinationId)
        bump()
        clear('acted')
      })
    }

    // Cmd+Enter on a selection (O8), the row's cycle for many rows. All
    // plain: each gets a box. Otherwise the rows with a box are ticked, or
    // their boxes taken off when every one is already ticked; plain rows in
    // a mixed selection stay as they are. A block shown twice in the
    // selection counts once.
    async function toggleSelectedTasks() {
      const keys = selectedIdsRef.current
      const states = new Map<string, TaskState | null>()
      for (const row of model.known()) {
        if (!keys.has(row.key) || row.blockId === null || row.placementId === null || row.propertyValueId !== null) continue
        states.set(row.blockId, row.task)
      }
      if (states.size === 0) return
      const all = [...states.values()]
      const allPlain = all.every((s) => s === null)
      const allDone = all.every((s) => s === null || s === 'done')
      await historyStore.batch('selection-task', async () => {
        for (const [blockId, state] of states) {
          const next: TaskState | null = allPlain ? 'todo' : state === null ? null : allDone ? null : 'done'
          if (next === state) continue
          // A block that can't be a task (an anchor, a calendar day) is
          // refused by the main process and stays as it was.
          await recordSetTaskState(blockId, state, next, allPlain).catch(() => { /* why: the main process refuses a state for this block, and it stays as it was. */ })
        }
      }, null)
      bump()
    }

    // Cmd+D on a selection (docs/plans/rows-on-the-clipboard.md): copies of
    // its tree rows, each run's after it, and the copies become the selection.
    async function duplicateSelected() {
      const rows = structuralRows().filter((r) => !r.libraryEntry && !r.notTreePosition)
      const last = rows[rows.length - 1]
      if (last === undefined) {
        // On the first selected row on screen: one the window left out has no element to ring.
        ringRowBell(topMostSelected(model, selectedIdsRef.current).find((r) => r.el !== null)?.el)
        return
      }
      const result = await rowsClipboardRef.current.duplicate(
        rows.map((r) => ({ placementId: present(r.placementId), blockId: present(r.blockId) })),
        rows.every((r) => r.el?.dataset.atKey === 'true'),
      )
      if (result === null || result.rows.length === 0) {
        ringRowBell(last.el ?? undefined)
        return
      }
      anchorRef.current = present(result.rows[0]).placementId
      setSelectedIds(new Set(result.rows.map((r) => r.placementId)), 'acted')
    }

    const placedRows = () => structuralRows().flatMap((r) => (r.blockId === null ? [] : [{ placementId: present(r.placementId), blockId: r.blockId, parentId: present(r.parentBlockId) }]))
    actionsRef.current = { deleteSelected, moveSelectedTo, duplicateSelected, indentSelected, outdentSelected, selectedRows: placedRows,
      selectedBlockIds: () => structuralRows().map((r) => r.blockId ?? '').filter(Boolean) }

    // Shift+↑/↓ grow or shrink the selection a row at a time. The anchor,
    // the row it started from, stays; the far end moves. Shift+↑/↓ from
    // the edge of a row's text starts it (`useKeyboardRowSelection`).
    function extendSelection(dir: -1 | 1) {
      const rows = model.known()
      const keys = rows.map((r) => r.key)
      const selected = keys.flatMap((k, i) => (selectedIdsRef.current.has(k) ? [i] : []))
      const first = selected[0]
      const last = selected[selected.length - 1]
      if (first === undefined || last === undefined) return
      let anchor = keys.indexOf(anchorRef.current ?? '')
      if (anchor < 0) anchor = first
      const head = last - anchor >= anchor - first ? last : first
      const next = head + dir
      if (next < 0 || next >= keys.length) return
      anchorRef.current = present(keys[anchor])
      setSelectedIds(new Set(keys.slice(Math.min(anchor, next), Math.max(anchor, next) + 1)))
      present(rows[next]).el?.scrollIntoView({ block: 'nearest' })
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (selectedIdsRef.current.size === 0) return
      // Real form fields keep their keys (tag input, property values). A
      // contentEditable left over from the marquee origin does NOT bail —
      // when there's an active selection the marquee owns the keyboard.
      const active = document.activeElement as HTMLElement | null
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
        return
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        e.stopPropagation()
        void deleteSelected()
      } else if (isModKey(e) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        e.stopPropagation()
        void moveSelected(e.key === 'ArrowUp' ? 'up' : 'down')
      } else if (e.shiftKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        e.stopPropagation()
        extendSelection(e.key === 'ArrowUp' ? -1 : 1)
      } else if (!viaKeyboardRef.current && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        // After a mouse selection, ↑ lands in its top row and ↓ in its
        // bottom row; a drag's origin editor may still hold focus (#1767).
        const target = landingEditor(model, selectedIdsRef.current, e.key)
        if (!target) return
        e.preventDefault()
        e.stopPropagation()
        clear('dismissed')
        focusRowAtEnd(target)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        e.stopPropagation()
        void (e.shiftKey ? outdentSelected() : indentSelected())
      } else if (isModKey(e) && e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        void toggleSelectedTasks()
      } else if (isModKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        e.stopPropagation()
        void duplicateSelected()
      }
    }

    // Capture phase: run before React's synthetic-event dispatch so we can
    // stopPropagation and prevent OutlineItem's per-block onKeyDown from
    // also moving/deleting (which is what was leaking through and only
    // affecting the most recently focused row).
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      actionsRef.current = null
    }
  }, [containerRef, model, clear, bump, actionsRef, setSelectedIds, anchorRef, viaKeyboardRef])

  // Rows on the clipboard (docs/plans/rows-on-the-clipboard.md): a copy, a
  // cut and a paste with rows selected, a paste with nothing focused, and
  // the Edit menu's Select All. A row's own editor handles a paste with the
  // caret in it (`useBlockEditor`).
  useEffect(() => {
    /** What the selection copies as: its top-most rows. Null when a cut holds a row only a copy can take. */
    function sourceRows(forCut: boolean): ClipboardSourceRow[] | null {
      const out: ClipboardSourceRow[] = []
      for (const row of topMostSelected(model, selectedIdsRef.current)) {
        const blockId = row.blockId
        // A value row is part of a field: nothing a copy takes.
        if (blockId === null || row.propertyValueId !== null) {
          if (forCut) return null
          continue
        }
        // A References entry or a search result stands for its node. A cut moves tree rows only: a
        // Library entry's delete dissolves the node, and a year or a month holds its days (#1871).
        const listed = (row.notTreePosition && !row.placeFixed) || row.inReferences
        if (forCut && (listed || row.libraryEntry || row.frame)) return null
        out.push(listed ? { placementId: row.placementId, blockId, listed: true } : { placementId: row.placementId, blockId })
      }
      return out
    }

    // On the first selected row on screen, else the page's first: a row the
    // window left out has no element to ring.
    function bellAtSelection(): void {
      const selected = topMostSelected(model, selectedIdsRef.current)
      ringRowBell(selected.find((r) => r.el !== null)?.el ?? model.visible()[0]?.el)
    }

    function onCopyOrCut(e: ClipboardEvent) {
      if (selectedIdsRef.current.size === 0 || e.defaultPrevented) return
      const active = document.activeElement as HTMLElement | null
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
      const cut = e.type === 'cut'
      e.preventDefault()
      e.stopPropagation()
      const rows = sourceRows(cut)
      if (rows === null || rows.length === 0) {
        bellAtSelection()
        return
      }
      let copied: CopiedRows
      try {
        copied = localDataService.copyRows({ rows, mode: cut ? 'cut' : 'copy' })
      } catch (err) {
        console.warn('[clipboard] copy refused:', err)
        bellAtSelection()
        return
      }
      if (copied.count === 0) {
        bellAtSelection()
        return
      }
      // Its rows are this workspace's: a paste of them can paint at the key.
      rememberCopied(copied.payload)
      const payload = { ...copied.payload, collapsed: rowsClipboardRef.current.collapsedOf(copied.payload.placements) }
      e.clipboardData?.setData('text/plain', copied.plain)
      if (copied.html !== '') e.clipboardData?.setData('text/html', copied.html)
      e.clipboardData?.setData(ROWS_CLIPBOARD_MIME, JSON.stringify(payload))
      // A cut is the selection's delete: one step, which a paste of it undoes into a move.
      if (cut) void actionsRef.current?.deleteSelected()
    }

    function onPaste(e: ClipboardEvent) {
      if (e.defaultPrevented) return
      const active = document.activeElement as HTMLElement | null
      const field = active !== null && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
      let target: PasteTarget | null = null
      let selectAfter = false
      // Where the rows land is a list of the outline: they paint at the key (P4).
      let atKey = false
      if (selectedIdsRef.current.size > 0 && !field) {
        // With rows selected the selection holds the keyboard: the rows go
        // after its last tree row, and become the selection.
        const rows = topMostSelected(model, selectedIdsRef.current).filter(
          (r) => r.placementId !== null && r.parentBlockId !== null && r.propertyValueId === null
            && !r.notTreePosition && !r.libraryEntry,
        )
        const last = rows[rows.length - 1]
        e.preventDefault()
        e.stopPropagation()
        if (last === undefined) {
          bellAtSelection()
          return
        }
        target = { kind: 'after', placementId: present(last.placementId) }
        selectAfter = true
        atKey = last.el?.dataset.atKey === 'true'
      } else if (!field && !active?.isContentEditable && pageIdRef.current !== null && (active === null || active === document.body)) {
        // Nothing focused: at the end of the page, which Calendar, a year or a month refuses (#1334).
        const pageId = pageIdRef.current
        if (listsCalendar(model.visible(), pageId)) {
          ringRowBell(model.visible()[0]?.el)
          return
        }
        target = { kind: 'end', parentId: pageId }
        atKey = model.visible().some((r) => r.parentBlockId === pageId && r.el?.dataset.atKey === 'true')
      }
      if (target === null) return
      const payload = e.clipboardData?.getData(ROWS_CLIPBOARD_MIME) || null
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (payload === null && text.trim() === '') return
      e.preventDefault()
      e.stopPropagation()
      const asClones = takePasteAsClones()
      const request = { target, payload, text, asClones }
      void (async () => {
        const result = await rowsClipboardRef.current.paste(request, atKey)
        const bellRow = selectAfter
          ? topMostSelected(model, selectedIdsRef.current).at(-1)?.el
          : model.visible().at(-1)?.el
        if (result === null || result.rows.length === 0) {
          ringRowBell(bellRow)
          return
        }
        if (result.refused > 0) ringRowBell(bellRow)
        if (selectAfter) {
          anchorRef.current = present(result.rows[0]).placementId
          setSelectedIds(new Set(result.rows.map((r) => r.placementId)), 'acted')
        } else if (result.lastBlockId !== null) {
          outlinerCtxRef.current.requestFocus(result.lastBlockId)
        }
      })()
    }

    /** Make `keys` the selection, in place of any text selection or focus. */
    function selectRows(rows: readonly KnownRow[], keys: Set<string>): void {
      if (keys.size === 0) return
      const active = document.activeElement as HTMLElement | null
      active?.blur()
      window.getSelection()?.removeAllRanges()
      anchorRef.current = rows.find((r) => keys.has(r.key))?.key ?? null
      setSelectedIds(keys)
    }

    /**
     * Every row of the page, mounted or not, References and the Properties
     * table left out. The continuous calendar's page is its days, which are
     * no rows to select: with no row to start from, nothing (your answer,
     * 2026-10-18).
     */
    function selectEveryRow(): void {
      withEveryRow(() => {
        const rows = model.known()
        if (rows.some((r) => r.stayOpen)) return
        selectRows(rows, new Set(pageRows(rows).map((r) => r.key)))
      })
    }

    /**
     * Select All's next step (`lib/selection-rows.ts`, `widenedSelection`):
     * from `from`, the row whose text or pill the first press selected, else
     * from the selected rows.
     */
    function selectWidened(from: KnownRow | null): void {
      withEveryRow(() => {
        const rows = model.known()
        // The row as the model knows it now, its list's keys with it.
        const start = from === null ? null : (rows.find((r) => r.key === from.key) ?? null)
        const keys = widenedSelection(rows, selectedIdsRef.current, start)
        // Nothing to start from (a pill in no row): every row at once.
        if (keys.size === 0) selectEveryRow()
        else selectRows(rows, keys)
      })
    }

    /**
     * `then` once the model knows every row (EA10,
     * docs/plans/ea10-long-lists-by-window.md, §4): a long list held in part
     * reads the rows it doesn't hold, and the selection is made once they
     * land and their list has said so, two frames on.
     */
    function withEveryRow(then: () => void): void {
      const fills = model.unfilled()
      if (fills.length === 0) {
        then()
        return
      }
      void Promise.all(fills.map((fill) => fill())).then(() => requestAnimationFrame(() => requestAnimationFrame(then)))
    }

    /** Whether an editor's whole text is selected already, or it has none. */
    function wholeTextSelected(el: HTMLElement): boolean {
      const text = el.textContent.replace(/[\u200b\ufeff]/gu, '')
      if (text.trim() === '') return true
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false
      if (sel.toString().replace(/[\u200b\ufeff]/gu, '').trim() === text.trim()) return true
      const all = document.createRange()
      all.selectNodeContents(el)
      const range = sel.getRangeAt(0)
      return range.compareBoundaryPoints(Range.START_TO_START, all) <= 0 && range.compareBoundaryPoints(Range.END_TO_END, all) >= 0
    }

    // Select All: a row's text first (the browser's own), then the ladder
    // (docs/spec.md, Cmd+A): the row's siblings, their parent, the parent's
    // siblings, and so on up to every row of the page. With nothing focused
    // and nothing selected, every row at once.
    function onSelectAll(): boolean {
      const container = containerRef.current
      if (!container) return false
      const active = document.activeElement as HTMLElement | null
      if (active && active !== container && container.contains(active)) {
        if (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') return false
        const pill = active.closest<HTMLElement>('[data-pill-widget]')
        if (pill) {
          if (pill.dataset.slot === 'selected') selectWidened(model.rowAt(pill))
          // The pill selects itself on its own Cmd+A, which the menu takes.
          else active.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true }))
          return true
        }
        if (active.isContentEditable) {
          if (!wholeTextSelected(active)) return false
          // The hoisted title is no row: every row at once.
          const row = model.rowAt(active)
          if (row === null) selectEveryRow()
          else selectWidened(row)
          return true
        }
        return false
      }
      if (selectedIdsRef.current.size > 0) {
        selectWidened(null)
        return true
      }
      if (pageIdRef.current !== null && (active === null || active === document.body)) {
        selectEveryRow()
        return true
      }
      return false
    }

    window.addEventListener('copy', onCopyOrCut, true)
    window.addEventListener('cut', onCopyOrCut, true)
    window.addEventListener('paste', onPaste, true)
    const unregister = registerSelectAll(onSelectAll)
    return () => {
      window.removeEventListener('copy', onCopyOrCut, true)
      window.removeEventListener('cut', onCopyOrCut, true)
      window.removeEventListener('paste', onPaste, true)
      unregister()
    }
  }, [containerRef, model, actionsRef, setSelectedIds, anchorRef])

  return confirmDialog
}

// Read pre-state for a value row from the model. The selection delete path
// needs to know each value's propertyId / value text / refBlockId so the
// inverse can re-add it; we don't have a getValueById API.
function readValuePreState(
  model: RowsModel,
  valueId: string,
): { propertyId: string; value: string; refBlockId: string | null } | null {
  const row = model.valueRow(valueId)
  if (row === null || row.propertyId === null) return null
  return { propertyId: row.propertyId, value: contentToPlainText(row.content), refBlockId: row.blockId }
}

// Keyboard shortcuts for the outliner. All operate on currently-rendered
// rows in the active outliner container.
//   Cmd/Ctrl+↓             → expand the focused row
//   Cmd/Ctrl+↑             → collapse the focused row
//   Cmd/Ctrl+Opt+→         → progressive expand: open every row at the
//                            deepest currently-rendered level so its
//                            children become visible
//   Cmd/Ctrl+Opt+←         → progressive collapse: close every row whose
//                            direct children are visible at the deepest
//                            such level — the visible "horizon" moves up
//                            one level
//   Plain Cmd+←/→ is left to the editor: the caret goes to the start or end
//   of the line, as in every other Mac text field.
//   Cmd/Ctrl+.             → hoist into the focused row
//   Cmd/Ctrl+Shift+.       → unhoist (one level up the breadcrumb stack)
//   Collapse All           → the palette's command (`lib/collapse-all.ts`):
//                            every row of the page, mounted or not
export function useOutlinerShortcuts(
  containerRef: React.RefObject<HTMLDivElement>,
  onHoistFocused: (blockId: string, within: string[] | null, row: HTMLElement) => void,
  // False when there's no page above it to go up to.
  onUnhoist: () => boolean | void,
  // The page's own block, whose rows Collapse All folds beyond the ones on
  // screen; none for an outline with no page (it folds the rows on screen).
  pageId: string | null = null,
) {
  const { setManyCollapsed, openKeys } = useCollapseContext()
  // The rows on screen, in order, with their depth (`lib/visible-rows.ts`).
  const { rows: model } = useOutlinerContext()
  const ctxRef = useRef({ setManyCollapsed, openKeys, onHoistFocused, onUnhoist, pageId })
  ctxRef.current = { setManyCollapsed, openKeys, onHoistFocused, onUnhoist, pageId }

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // The outline's own rows. A properties table's key cells are rows with
    // placements too (the definitions, drawn as pills), and so are the
    // References panel's entries and a search node's setup; none of them is
    // a level of this outline. Counted, a node's open properties table was
    // the deepest level, so Cmd+Opt+→ kept "expanding" its key cells and the
    // outline stopped opening.
    function rowsInContainer(): VisibleRow[] {
      return model.levels()
    }

    function focusedRow(): VisibleRow | null {
      // A value row too (FD5): it has no placement, and folds under a key
      // of its own; with placement rows alone, Cmd+↓ in a value cell went
      // to the page's top row (your second look, 2026-10-09).
      return model.rowAt(document.activeElement)
    }

    /**
     * The key a row's children fold under: the one the row reports (a
     * field's definition folds under `propdef:`), else its placement's, or
     * a value's own. Folded by its placement, an open definition stayed
     * open, and Cmd+Opt+← found it at every press and closed nothing
     * (your recording, 2026-10-20: the Tags page wouldn't close back).
     */
    function collapseKeyOf(row: VisibleRow): string | undefined {
      return row.collapseKey ?? row.placementId ?? (row.propertyValueId !== null ? `propvalue:${row.propertyValueId}` : undefined)
    }

    // When the user invokes a row-targeted shortcut with nothing focused
    // (focus on body or just outside the container), fall back to the
    // topmost row so the shortcut still has a sensible target instead of
    // silently no-op-ing.
    function ensureFocusedRow(): VisibleRow | null {
      const existing = focusedRow()
      if (existing) return existing
      const rows = rowsInContainer()
      const top = rows[0]
      if (!top) return null
      const editor = top.el.querySelector<HTMLElement>('.block-editor-input')
      if (editor) editor.focus()
      return top
    }

    function setFocusedCollapsed(collapsed: boolean) {
      const row = ensureFocusedRow()
      if (!row) return
      const key = collapseKeyOf(row)
      if (!key) return
      ctxRef.current.setManyCollapsed([{ key, collapsed }])
    }

    // The steps of Cmd+Opt+→ and ← in order: each waits for the one before
    // it to land and its rows to render, so two quick presses open two
    // levels. An expansion waits on the main process for the guard's count.
    let stepping: Promise<void> = Promise.resolve()
    const rendered = () => new Promise<void>((resolve) => {
      requestAnimationFrame(() => { resolve() })
      setTimeout(resolve, 50)
    })
    function progressive(direction: 'expand' | 'collapse') {
      stepping = stepping.then(() => step(direction)).then(rendered, rendered)
    }

    async function step(direction: 'expand' | 'collapse'): Promise<void> {
      const rows = rowsInContainer()
      if (rows.length === 0) return
      const depths = rows.map(r => r.depth)
      // Compute the depth from rows currently in the user's viewport, not
      // every rendered row — an out-of-view collapsed branch deeper in the
      // document would otherwise pull maxDepth past what the user can see,
      // making the action a visual no-op (it expands rows the user can't
      // observe and skips the visible ones). Falls back to the full set
      // when nothing is in view (rare — empty container or rows clipped).
      // Offset by the chrome: the scroll container reaches the top of the
      // window and content passes under the titlebar, so its top edge is
      // above what the user can actually see. Without this, rows hidden
      // behind the bar count as in view and reintroduce the no-op above.
      const viewport = (() => {
        const main = document.querySelector<HTMLElement>('.app-main')
        if (!main) return { top: chromeInset(), bottom: window.innerHeight }
        const r = main.getBoundingClientRect()
        return { top: r.top + chromeInset(), bottom: r.bottom }
      })()
      const visibleDepths = rows
        .filter(row => {
          const r = row.el.getBoundingClientRect()
          return r.bottom > viewport.top && r.top < viewport.bottom
        })
        .map(r => r.depth)
      const maxDepth = Math.max(...(visibleDepths.length > 0 ? visibleDepths : depths))
      // A row that stays open whatever its state says (a day in the
      // continuous calendar) is no level to open or close: its key is also
      // the day's row on its month's page, which a press here would fold.
      if (direction === 'expand') {
        // Open every row at the deepest currently-rendered level. Their
        // children — depth+1 — become visible. Setting collapsed=false on
        // a leaf is a no-op for visibility; the set entry sits harmlessly.
        const opening = rows.filter((row, i) => depths[i] === maxDepth && row.foldable && row.placementId !== null)
        await openGuarded(opening, 'Mod+Alt+ArrowRight')
      } else {
        // Close every row whose children are on screen at the deepest such
        // depth: the horizon moves up one level. A row a fold can't reach
        // (`foldable`) is no level to close. A row whose open fold shows
        // something besides rows, a search node's query or a Properties
        // section, is a level too, rows under it or none, so a page closes
        // in as many presses as its levels; the search node closes whole,
        // its query panel keeping its own state (your answers of
        // 2026-11-13). Once the fold lands, a row it folded that is still
        // open is logged and counts as closed for this press, which closes
        // the level above: a press never stalls at a level it couldn't
        // close (docs/plans/levels-never-stall.md).
        const stuck = new Set<string>()
        /** The key a fold of the row closes, while it shows anything open. */
        const openKeys = (row: VisibleRow): string[] => {
          const key = collapseKeyOf(row)
          return (row.open || row.foldShows) && row.foldable && key !== undefined ? [key] : []
        }
        const closes = (row: VisibleRow): string[] => openKeys(row).filter((key) => !stuck.has(key))
        for (;;) {
          const now = rowsInContainer()
          let targetDepth = -1
          for (let d = maxDepth; d >= 0 && targetDepth < 0; d--) {
            if (now.some((row) => row.depth === d && closes(row).length > 0)) targetDepth = d
          }
          if (targetDepth < 0) {
            // Every level closed already: the press is heard and refused,
            // on the caret's row or the outline's first.
            if (stuck.size === 0) ringRowBell(focusedRow()?.el ?? now[0]?.el)
            return
          }
          const keys = now.filter((row) => row.depth === targetDepth).flatMap(closes)
          collapseKeepingFocus(keys.map((key) => ({ key, collapsed: true })))
          const folded = new Set(keys)
          const stillOpen = () => rowsInContainer().flatMap(openKeys).filter((key) => folded.has(key))
          const until = performance.now() + 300
          while (stillOpen().length > 0 && performance.now() < until) await rendered()
          const left = [...new Set(stillOpen())]
          if (left.length === 0) return
          console.warn('[levels] a fold left these open; the press closes the level above:', left)
          for (const key of left) stuck.add(key)
        }
      }
    }

    /**
     * Opens `opening` in one write, or asks first when it would show more
     * rows than Aleph shows at ease (docs/plans/expansion-guard.md): the
     * toast's Proceed takes it, on its button or `keys`, the keys that
     * asked; Hoist into this row opens the caret's row as its page instead.
     */
    async function openGuarded(opening: VisibleRow[], keys: string): Promise<void> {
      if (opening.length === 0) return
      const open = () => { ctxRef.current.setManyCollapsed(opening.map((row) => ({ key: present(collapseKeyOf(row)), collapsed: false }))) }
      const blockIds = opening.map((row) => row.blockId).filter((id): id is string => id !== null)
      let count: number
      try {
        count = await localDataService.countRowsUnder(blockIds)
      } catch { // why: a count that can't be read opens the rows without the guard.
        open()
        return
      }
      if (count <= GUARD_ROWS) {
        const before = rowsInContainer().length
        open()
        // The next step reads the rows this one shows: wait for them to
        // reach the model, their children fetched, or give up after a
        // while (a level of leaves shows nothing new).
        const until = performance.now() + 500
        while (rowsInContainer().length === before && performance.now() < until) await rendered()
        return
      }
      const caret = focusedRow()
      showToast(guardText(count), [
        { label: 'Proceed', keys, run: open },
        ...(caret?.blockId != null ? [{ label: 'Hoist into this row', keys: 'Mod+.', run: hoistFocused }] : []),
      ])
    }

    /**
     * Cmd+↓ (your Inbox of 2026-11-19): the caret's row opens, and each
     * press after opens one more level of what lies under it, as Cmd+Opt+→
     * does across the view: every row under it, at the shallowest depth
     * where one is closed with something to show, opens, so the rows under
     * it reach one depth. A row with nothing more to open rings the bell.
     * The presses queue as Cmd+Opt+→'s do, each after the one before lands.
     */
    function expandFocused() {
      stepping = stepping.then(() => expandStep()).then(rendered, rendered)
    }

    async function expandStep(): Promise<void> {
      const row = ensureFocusedRow()
      if (!row) return
      const key = collapseKeyOf(row)
      if (key === undefined) return
      if (!row.open && row.holds && row.foldable) {
        ctxRef.current.setManyCollapsed([{ key, collapsed: false }])
        return
      }
      const under = rowsInContainer().filter((r) => r !== row && RowsModel.ancestors(r).includes(row))
      const closed = under.filter((r) => !r.open && r.holds && r.foldable && collapseKeyOf(r) !== undefined)
      if (closed.length === 0) {
        if (!row.open) ctxRef.current.setManyCollapsed([{ key, collapsed: false }])
        else ringRowBell(row.el)
        return
      }
      const depth = Math.min(...closed.map((r) => r.depth))
      await openGuarded(closed.filter((r) => r.depth === depth), 'Mod+ArrowDown')
    }

    // Fold `updates` in one write. Capture an ancestor chain of the
    // focused editor BEFORE the collapse: if the focused row gets hidden
    // by the rerender, we walk this chain after the next frame and refocus
    // the closest still-rendered ancestor — otherwise the user is left
    // with no focus and no way to keep navigating via keyboard.
    function collapseKeepingFocus(updates: Array<{ key: string; collapsed: boolean }>) {
      const focusedEditor = (() => {
        const a = document.activeElement
        if (!(a instanceof HTMLElement)) return null
        if (!present(container).contains(a)) return null
        return a.closest<HTMLElement>('.block-editor-input') ?? null
      })()
      // The focused row's ancestors, nearest first: a row that stays
      // rendered keeps its element.
      const focusedNow = focusedRow()
      const ancestors = focusedNow === null ? [] : RowsModel.ancestors(focusedNow).reverse()

      ctxRef.current.setManyCollapsed(updates)

      if (focusedEditor && ancestors.length > 0) {
        requestAnimationFrame(() => {
          if (focusedEditor.isConnected) return
          // The focused row itself is gone; the deepest ancestor still
          // rendered takes the caret.
          for (const up of ancestors) {
            if (!up.el.isConnected) continue
            const editor = up.el.querySelector<HTMLElement>('.block-editor-input')
            if (editor) {
              editor.focus()
              return
            }
          }
        })
      }
    }

    // Collapse All: every open row on screen, and every row the store holds
    // open in the page, mounted or not, as the main process reads the
    // page's rows (`placementsUnder`), so a row opened later shows its own
    // rows closed. A row a fold can't reach (a day of the continuous
    // calendar, a tag's list with nothing in it) stays open; one write, as
    // the levels' keys are.
    async function collapseAll(branch = false) {
      const keep = new Set<string>()
      const keys = new Set<string>()
      // Collapse all but this branch (#149): the caret's row, the rows over it and the rows under it stay as they are.
      const at = branch ? focusedRow() : null
      for (const row of rowsInContainer()) {
        const key = collapseKeyOf(row)
        if (row.placementId === null || key === undefined) continue
        if (!row.foldable || (at !== null && (row === at || RowsModel.ancestors(at).includes(row) || RowsModel.ancestors(row).includes(at)))) keep.add(key)
        else if (row.open) keys.add(key)
      }
      const { pageId, openKeys } = ctxRef.current
      if (pageId !== null) {
        // A placement's key is its id alone; the other keys name panels.
        const stored = openKeys().filter((key) => !key.includes(':'))
        try {
          for (const key of await localDataService.placementsUnder(pageId, stored)) keys.add(key)
        } catch {
          // why: the rows on screen fold all the same.
        }
      }
      const updates = [...keys].filter((key) => !keep.has(key)).map((key) => ({ key, collapsed: true }))
      if (updates.length > 0) collapseKeepingFocus(updates)
    }
    const onCollapseAll = (e: Event) => { void collapseAll((e as CustomEvent<{ branch?: boolean } | null>).detail?.branch === true) }
    container.addEventListener(COLLAPSE_ALL_EVENT, onCollapseAll)

    function hoistFocused() {
      // A selected chip opens its file's page, as a jump: no path, as a
      // pill's click (docs/plans/clones-pills-links.md).
      const active = document.activeElement
      const chip = active instanceof HTMLElement ? active.querySelector<HTMLElement>('.file-chip[data-selected="true"]') : null
      const page = chip ? chipPageId(chip, active instanceof HTMLElement ? active.dataset['blockId'] : undefined) : null
      if (chip && page) {
        ctxRef.current.onHoistFocused(page, null, chip)
        return
      }
      const row = ensureFocusedRow()
      if (!row) return
      const blockId = row.blockId
      if (blockId === null) return
      // The rows it sits in, outermost first: the path the hoist came from,
      // so unhoisting comes back here, as it does after a bullet's
      // double-click. A property value hoists by its own path (null), as
      // its bullet does.
      let within: string[] | null = null
      if (row.propertyValueId === null) {
        within = RowsModel.ancestors(row).map((up) => up.blockId).filter((id): id is string => id !== null)
      }
      ctxRef.current.onHoistFocused(blockId, within, row.el)
    }

    function onKeyDown(e: KeyboardEvent) {
      if (!isModKey(e)) return
      // Don't steal the keystroke if focus moved to a dialog, popover,
      // sidebar, etc. We allow body as a fallback so the user doesn't have
      // to be focused on a row for global gestures (toggle-all, hoist-up).
      const active = document.activeElement as Element | null
      if (active && !present(container).contains(active) && active !== document.body) return

      if (e.key === '.') {
        e.preventDefault()
        if (e.shiftKey) {
          // No page above: heard, and refused.
          if (ctxRef.current.onUnhoist() === false) ringRowBell(focusedRow()?.el ?? rowsInContainer()[0]?.el)
        } else hoistFocused()
        return
      }

      // Arrow shortcuts skip Shift so they don't collide with Cmd+Shift+↑/↓
      // (move block) or with extending a text selection.
      if (e.shiftKey) return

      if (e.altKey) {
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          progressive('expand')
          return
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          progressive('collapse')
        }
        return
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        expandFocused()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setFocusedCollapsed(true)
        return
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      container.removeEventListener(COLLAPSE_ALL_EVENT, onCollapseAll)
    }
  }, [containerRef, model])
}

// ---------------------------------------------------------------------------
// Focus continuity. docs/plans/keyboard-focus-continuity.md.
//
// Row navigation lives in each editor's keydown handler, so with focus on
// <body> no key moves anything: after a delete (the focused row unmounts),
// after Escape, after a section switch. This hook keeps the outline
// reachable: it remembers the last row that had focus, puts focus back when
// it was lost by accident, and lets ArrowUp/ArrowDown/Enter resume when
// nothing holds focus.

// The hoisted title is a stop in the model too, so it is a row here like
// any other: the row above the first one, where a keyboard hoist lands, and
// what a view with no children resumes on. So is the + of an empty outline,
// as for the arrow keys (`OutlinerContext`): when an undo takes away a day's
// only row, the + takes its place, not the first row of the references
// below.
// Anything that owns the keyboard while open. A floating toolbar owns no key: its buttons take no focus (#1746).
const KEYBOARD_OWNER = '.overlay-surface:not(.floating-toolbar), [role="dialog"], .global-search-modal'
// A click or an Escape this recent means the user chose where focus went.
const DELIBERATE_MS = 300

interface RememberedRow {
  el: HTMLElement
  // The row's key (`lib/row-key.ts`): a placement id, or `value:<id>` for a
  // field's value. The key outlives the row's element and its block: a pick
  // in a value cell swaps the value's block for the node picked, the editor
  // goes and a pill comes, and the row is the same row. Remembered by
  // placement alone, a value row was lost at every pick, and focus fell to
  // the row above it (the CRITICAL bug of 2026-10-09).
  rowKey: string | null
  blockId: string | null
  index: number
}

/** The keyboard stops in order: each row's focusables and the stops between (`lib/visible-rows.ts`). */
function rowFocusables(model: RowsModel): HTMLElement[] {
  return model.focusables()
}

function focusIsLost(): boolean {
  const a = document.activeElement
  return a === null || a === document.body || a === document.documentElement
}

function keyboardOwnerOpen(): boolean {
  return document.querySelector(KEYBOARD_OWNER) !== null
}

export function useFocusKeeper(
  containerRef: React.RefObject<HTMLDivElement>,
  viewKey: string | null,
): void {
  // Rows selected from the keyboard (Shift+↑/↓ past a row's text) leave
  // focus on purpose: the selection holds the keyboard.
  const { selectedIds } = useSelectionContext()
  const { rows: model } = useOutlinerContext()
  const selectingRef = useRef(false)
  selectingRef.current = selectedIds.size > 0
  // The hoisted block of the view the remembered row belonged to. When the
  // view changes under a lost focus, the old row's index means nothing:
  // resume on the block we just left (it is a row in the parent view after
  // an unhoist), else on the first row.
  const viewRef = useRef<{ current: string | null; left: string | null; changed: boolean }>({
    current: viewKey,
    left: null,
    changed: false,
  })
  useEffect(() => {
    const v = viewRef.current
    if (v.current === viewKey) return
    v.left = v.current
    v.current = viewKey
    v.changed = true
  }, [viewKey])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let remembered: RememberedRow | null = null
    let deliberateAt = 0
    // Set when focus left on purpose (a click elsewhere, Escape). Nothing is
    // restored until focus comes back into a row; the navigation keys below
    // still resume.
    let suspended = false
    let timer: number | null = null

    function remember(el: HTMLElement) {
      remembered = {
        el,
        rowKey: model.rowAt(el)?.key ?? null,
        blockId: el.dataset.blockId ?? null,
        index: rowFocusables(model).indexOf(el),
      }
    }

    /** The remembered row if it is still here, else its nearest neighbour. */
    function resumeTarget(): HTMLElement | null {
      const all = rowFocusables(model)
      if (all.length === 0) return null
      const r = remembered
      if (r === null) return null
      // Still connected AND still a row focusable: React can reuse a node
      // for a different element (the editor div becoming a pill's wrapper),
      // and focusing that does nothing.
      if (r.el.isConnected && present(container).contains(r.el) && r.el.matches(ROW_FOCUSABLE)) return r.el
      const view = viewRef.current
      if (view.changed) {
        const left = view.left
        return (left !== null ? all.find(e => e.dataset.blockId === left) : undefined) ?? all[0] ?? null
      }
      if (r.rowKey !== null) {
        const el = model.byKey(r.rowKey)?.el.querySelector<HTMLElement>(ROW_FOCUSABLE)
        if (el) return el
      }
      if (r.blockId !== null) {
        const el = all.find(e => e.dataset.blockId === r.blockId)
        if (el) return el
      }
      // The row is gone: the one above it, or the one that moved up into its
      // place when it was the first.
      return all[Math.max(0, Math.min(r.index - 1, all.length - 1))] ?? null
    }

    function scheduleRestore() {
      if (timer !== null || suspended) return
      // Late enough for a handler's own rAF / setTimeout(0) focus to land
      // first; the keeper only acts when nothing else did.
      timer = window.setTimeout(() => {
        timer = null
        if (!focusIsLost()) return
        if (clockNow() - deliberateAt < DELIBERATE_MS || selectingRef.current) {
          suspended = true
          return
        }
        if (keyboardOwnerOpen()) return
        const target = resumeTarget()
        if (target) focusRowAtEnd(target)
      }, 60)
    }

    function onFocusIn(e: FocusEvent) {
      const t = e.target as HTMLElement | null
      if (t?.matches?.(ROW_FOCUSABLE)) {
        remember(t)
        suspended = false
        viewRef.current.changed = false
        // Focus is back: the next loss waits its own 60 ms. A restore left
        // pending from a loss that came back (the mention list opening) fired
        // a few ms into a pick's swap, before the picked value's row had
        // mounted, and put the caret on the row above (2026-10-17).
        if (timer !== null) {
          window.clearTimeout(timer)
          timer = null
        }
      }
    }
    function onFocusOut() {
      scheduleRestore()
    }
    function onPointerDown(e: PointerEvent) {
      // A press inside a menu, a dialog or a toolbar is no choice of focus:
      // the Delete in each removes rows, and focus should follow the outline.
      const t = e.target as Element | null
      if (t?.closest?.(`${KEYBOARD_OWNER}, .floating-toolbar`)) return
      deliberateAt = clockNow()
    }
    function onKeyDownCapture(e: KeyboardEvent) {
      if (!present(container).contains(document.activeElement)) return
      // Escape is "stop editing". Any other key means a focus loss that
      // follows is the key's doing (Cmd+Shift+Backspace deleting the row), not the
      // click that came before it.
      deliberateAt = e.key === 'Escape' ? clockNow() : 0
    }

    // Resume on a navigation key when nothing holds focus, or when a button
    // outside the outline (sidebar, titlebar) does. A printable key there
    // starts a row at the page's end and lands in it (your answer of
    // 2026-10-08: Aleph always on), never in a row the user did not pick.
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented) return
      if (e.metaKey || e.ctrlKey || (e.altKey && !typesCharacter(e))) return
      const a = document.activeElement as HTMLElement | null
      const onBody = focusIsLost()
      const onOutsideButton =
        a !== null &&
        !present(container).contains(a) &&
        (a.tagName === 'BUTTON' || a.getAttribute('role') === 'button') &&
        a.closest('.sidebar, .main-titlebar') !== null
      if (!onBody && !onOutsideButton) return
      // Any printable key but Space, which scrolls the page: `#`, `@`, `?`
      // and `/` act in the new row as typed. The page offers the start
      // (`aleph:start-row`, Outliner) where it has a + row; the keys typed
      // while the row is made are held for it (lib/held-keys.ts), and the
      // row takes the undo mark's wash so the eye finds it (D44).
      if (typesCharacter(e) && e.key !== ' ') {
        if (keyboardOwnerOpen()) return
        const offer: { start?: () => Promise<void> } = {}
        present(container).dispatchEvent(new CustomEvent('aleph:start-row', { detail: offer }))
        const start = offer.start
        if (start === undefined) return
        e.preventDefault()
        e.stopPropagation()
        const accepts = (editor: HTMLElement) =>
          present(container).contains(editor) && editor.dataset.blockId !== undefined && editor.dataset.titleRow === undefined
        void typeHeldKeysInto(accepts, start, e.key).then(() => {
          const editor = document.activeElement as HTMLElement | null
          const blockId = editor !== null && accepts(editor) ? editor.dataset.blockId : undefined
          if (blockId !== undefined) markTouched({ blocks: [blockId], placements: [] })
        })
        return
      }
      if (e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Enter')) return
      // Enter on a focused button keeps its meaning.
      if ((e.key === 'Enter' && !onBody) || keyboardOwnerOpen()) return
      const all = rowFocusables(model)
      const target = resumeTarget() ?? (e.key === 'ArrowUp' ? all[all.length - 1] : all[0])
      if (!target) {
        // No row to type in, as on a year's or a month's page: heard, and refused (#1334).
        if (e.key === 'Enter') ringRowBell(model.visible()[0]?.el)
        return
      }
      e.preventDefault()
      focusRowAtEnd(target)
    }

    const observer = new MutationObserver(() => {
      if (remembered !== null && focusIsLost()) scheduleRestore()
    })
    observer.observe(container, { childList: true, subtree: true })
    container.addEventListener('focusin', onFocusIn)
    container.addEventListener('focusout', onFocusOut)
    container.addEventListener('keydown', onKeyDownCapture, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      observer.disconnect()
      if (timer !== null) window.clearTimeout(timer)
      container.removeEventListener('focusin', onFocusIn)
      container.removeEventListener('focusout', onFocusOut)
      container.removeEventListener('keydown', onKeyDownCapture, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [containerRef, model])
}
