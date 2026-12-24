// Focus, blur, click and mouse down on the row.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { useCallback, useEffect } from 'react'
import { localDataService } from '../../services/local-data-service.js'
import { selectAllContents, setCursorBesideChip, serializeEditorDOM, setEditorContent } from '../../lib/editor-dom.js'
import { hasLinks, parseSoleFileLink, parseSoleLink } from '../../lib/render-links.js'
import { PILL_ENTER } from '../PillWidget.js'
import { isRowHeld, SETTLE_BLUR_EVENT } from '../../lib/row-hold.js'
import { historyInView } from '../../contexts/HistoryContext.js'
import { hasFigure, FIELDS_KIND } from '@aleph/shared'
import { historyStore, recordConvertToClone } from '../../services/history/index.js'
import { commitTagName } from '../../services/tag-names.js'
import { useLinkClickHoist } from '../../hooks/useLinkClickHoist.js'
import { useAutoLinkClick } from '../../hooks/useAutoLinkClick.js'
import { useOpenElsewhere } from '../../hooks/useOpenElsewhere.js'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import type { OutlineItemProps } from './row-shared'
import type { useRowShape } from './useRowShape'
import type { useRowStructure } from './useRowStructure'
import type { useRowEnter } from './useRowEnter'
import type { useRowGestures } from './useRowGestures'
import type { useRowEditor } from './useRowEditor'
import type { useRowContent } from './useRowContent'
import { PROTECTED_IDS, portalHostMountCount } from './row-shared'

export function useRowPointer(
  props: OutlineItemProps,
  from: {
    shape: ReturnType<typeof useRowShape>
    structure: ReturnType<typeof useRowStructure>
    enter: ReturnType<typeof useRowEnter>
    gestures: ReturnType<typeof useRowGestures>
    editor: ReturnType<typeof useRowEditor>
    content: ReturnType<typeof useRowContent>
  },
) {
  const { ancestorIds, item, onHoist, parentKind, rowGestures } = props
  const { decoration, divRef, isCodeKind, isProcessing, isTagBlock, noteRef, readOnly, rereadRowRef, rowKey, tags, tagsLoaded } = from.shape
  const ctx = useOutlinerContext()
  const { bump, closePortal, fieldPicker, fieldPickerEnabled, filterAbove, hasChildren, isSearchKind, liveRenderingCount, placementId, togglePortal } =
    from.structure
  const { applyPendingCut } = from.enter
  const { deleteEmptyRow, rowContextRef } = from.gestures
  const { editedSinceFocusRef, handleEditorBlur, handleFocus, handleInput, keepsEmptied, nameAtFocusRef } = from.editor
  const {
    armCloneWarning,
    chipClickPending,
    clearChipSelection,
    figureOpen,
    isEditingPill,
    isPill,
    isVirtualPill,
    liveBlockContent,
    refreshVirtualPill,
    resetPillOnBlur,
    selectChip,
    setEditorLiveContent,
    pressWebPill,
    settleChipClick,
    soleLinkTarget,
    tickCloneWarning,
    toggleChip,
  } = from.content

  // A row typed in under a filtered list stays shown until it's left, though
  // the filter stops matching it (docs/plans/view-filter.md).
  const filterHoldRow = filterAbove !== null ? (item.placement?.id ?? null) : null
  useEffect(() => {
    if (filterAbove === null || filterHoldRow === null) return
    const editor = divRef.current
    if (editor === null) return
    const hold = () => void localDataService.holdFilterRow(filterAbove, filterHoldRow)
    const release = () => void localDataService.holdFilterRow(filterAbove, null)
    editor.addEventListener('focus', hold)
    editor.addEventListener('blur', release)
    return () => {
      editor.removeEventListener('focus', hold)
      editor.removeEventListener('blur', release)
    }
  }, [filterAbove, filterHoldRow, divRef])
  const handleFocusWithCloneWarning = useCallback(() => {
    ctx.settleMove(item.block.id)
    editedSinceFocusRef.current = false
    nameAtFocusRef.current = divRef.current ? serializeEditorDOM(divRef.current) : item.block.content
    armCloneWarning()
    handleFocus()
    rowGestures?.onEditorFocus?.(nameAtFocusRef.current)
    if (fieldPickerEnabled) fieldPicker.onFocus()
  }, [
    ctx,
    item.block.id,
    armCloneWarning,
    handleFocus,
    rowGestures,
    divRef,
    item.block.content,
    fieldPickerEnabled,
    fieldPicker,
    editedSinceFocusRef,
    nameAtFocusRef,
  ])

  // A row moved within its parent keeps its DOM, and may keep focus through
  // the reorder, so no focus event settles the move: its new position does.
  const placementPosition = item.placement?.position
  useEffect(() => {
    if (placementId === null || !ctx.isBlockMoving(item.block.id)) return
    const active = document.activeElement
    const row = active instanceof HTMLElement ? active.closest('[data-placement-id]') : null
    if (row?.getAttribute('data-placement-id') === placementId) ctx.settleMove(item.block.id)
  }, [ctx, item.block.id, placementId, placementPosition])

  // What the row does with the editor's text once it changes: typed, or put
  // there with no input event (a mention, a tag query taken out).
  const rereadRow = useCallback(() => {
    // Re-evaluate the sole-link state from live DOM so the row flips
    // into / out of the virtual-pill visual on the same input tick
    // — no waiting for the 300ms autosave roundtrip.
    refreshVirtualPill()
    const live = divRef.current ? serializeEditorDOM(divRef.current) : ''
    setEditorLiveContent((prev) => (prev !== null || hasLinks(live) ? live : prev))
    rowGestures?.onEditorInput?.(live)
    if (fieldPickerEnabled) fieldPicker.onInput(live)
  }, [refreshVirtualPill, rowGestures, fieldPickerEnabled, fieldPicker, divRef, setEditorLiveContent])
  rereadRowRef.current = rereadRow

  const handleInputWithCloneWarning = useCallback(
    (e: React.FormEvent<HTMLDivElement>) => {
      editedSinceFocusRef.current = true
      tickCloneWarning()
      handleInput(e)
      rereadRow()
    },
    [tickCloneWarning, handleInput, rereadRow, editedSinceFocusRef],
  )

  // A click on a pill row's empty room outside its cell (the gap after the
  // bullet, the margin on its right) places the caret at the nearer side of
  // the pill: left of its text, before it; anywhere else, after it and its
  // tags. Its box fills the row's width, so there's little room beside it to
  // aim for (your note, 2026-11-18). The cell's own blank is the cell's
  // (`onTextCellMouseDown`).
  const handleRowClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isPill || isEditingPill) return
      if (!decoration.draggable || e.button !== 0) return
      const target = e.target as HTMLElement
      if (target.closest('.block-title-cell')) return
      if (target.closest('.outline-item-bullet')) return
      if (target.closest('.outline-item-actions')) return
      if (target.closest('.block-decoration-chips')) return
      if (target.closest('.block-tag')) return
      if (target.closest('button, a, input, textarea, select, label')) return
      const cell = e.currentTarget.querySelector<HTMLElement>('.block-title-cell')
      const widget = cell?.querySelector<HTMLElement>('[data-row-pill]')
      if (!cell || !widget) return
      widget.dataset['enterSlot'] = e.clientX < cell.getBoundingClientRect().left ? 'left' : 'right'
      if (document.activeElement === widget) widget.dispatchEvent(new Event(PILL_ENTER))
      else widget.focus({ preventScroll: true })
    },
    [isPill, isEditingPill, decoration.draggable],
  )

  const handleBlur = useCallback(async () => {
    // Exit pill edit-mode and any pill-selected state, and flush the
    // debounced save. Unconditional: this is cleanup, not policy, and it has
    // to run before any early return below — otherwise a row that declines
    // the tree's blur behaviour would also silently drop the edit the user
    // just typed.
    // A split's cut still held when the row loses the caret lands first, so
    // the save below never keeps the tail here as well as in the new row.
    applyPendingCut()
    resetPillOnBlur()
    handleEditorBlur()
    fieldPicker.onBlur()
    // Cmd+F's box or the file picker, opened over this row, holds it: the
    // box may link into it, the picker's files land in it, and the policy
    // below runs when they let it go (lib/row-hold.ts).
    if (isRowHeld(divRef.current)) return
    // Another app took the window's focus (an app switch, a panel of the
    // OS's): the editor keeps the caret, and what leaving the row does waits
    // until the caret leaves it here.
    if (divRef.current !== null && (document.activeElement === divRef.current || !document.hasFocus())) return
    // A past version in view (H2), or a read-only outline (the Trash):
    // nothing to settle.
    if (historyInView() || readOnly) return
    // What happens NEXT is policy, and a surface can own it. The tree's is
    // auto-trash an empty block, collapse a spent wrapper, convert a sole
    // link into a clone. A value cell removes the empty value and rebinds a
    // sole link to the block it names — the same two intentions, against a
    // field instead of a placement.
    if (rowGestures?.onBlur) {
      const liveEl = divRef.current
      await rowGestures.onBlur(liveEl ? serializeEditorDOM(liveEl) : '', rowContextRef.current)
      return
    }
    // Everything past here is expressed in placement terms.
    const placement = item.placement
    if (placement === null) return
    if (isProcessing.current) return // guard: don't auto-trash during structural ops
    if (ctx.isBlockMoving(item.block.id)) return // guard: block is mid-move (context-level, survives remount)
    if (ctx.isBlurSuppressed()) return // guard: marquee multi-action in flight
    if (PROTECTED_IDS.has(item.block.id)) return
    if (isSearchKind) return // search nodes don't auto-trash on empty title — backspace-empty reverts to plain instead
    if (!tagsLoaded) return // guard: tags still loading after remount — don't auto-trash
    // A row an undo just took away can blur on its way out. Its block is in
    // the trash already, or gone for good, and cleaning it up again would be
    // a new step, which empties the redo stack.
    if (await localDataService.isBlockTrashed(item.block.id)) return
    const el = divRef.current
    const content = el ? serializeEditorDOM(el) : ''
    // A row typed inside a tag's `Fields` container resolves to a property
    // definition bound to that tag. Blur is the commit point the codebase
    // already uses for this shape of conversion (sole-link → clone, just
    // below), and it keeps a half-typed name from minting a property.
    if (parentKind === FIELDS_KIND && content.length > 0) {
      const bound = await localDataService.bindTypedFieldRow(item.block.id)
      if (bound !== null && bound.defId !== item.block.id) {
        // Undoable as one step: the receipt names the definition it may have
        // minted, the placement it replaced in each container, and whether
        // the typed row was trashed. `unbindTypedFieldRow` reverses exactly
        // those, by their original ids.
        historyStore.run({ kind: 'bindTypedFieldRow', bound }, bound.placeholderId)
        // One undo takes the row, its name and the bind, as for a pick.
        historyStore.absorbRow(item.block.id, placement.id)
        // Global: this created a definition, bound it to a tag and replaced
        // a row — the Properties anchor, the tag's fields and this outline
        // all moved.
        bump()
        return
      }
    }
    // A tag row in the Tags outline (C4). Its name is canonicalised the way
    // the # menu does, and a changed name renames the tag on every block
    // carrying it — renaming the row alone left them all on the old name.
    // A rename the main process refuses (the name is another tag's) puts the
    // old name back, since a half-renamed tag is two tags.
    if (isTagBlock && content.trim().length > 0) {
      const shown = await commitTagName(item.block.id, content, nameAtFocusRef.current)
      if (shown !== null && divRef.current && serializeEditorDOM(divRef.current) !== shown) {
        setEditorContent(divRef.current, shown)
      }
      // A name left as it was changes nothing, and refreshes nothing: the
      // whole page's refresh at every tag the arrows passed stalled them
      // (your report, 2026-10-21).
      if (shown !== null) bump()
      return
    }
    if (content.length === 0 && tags.length === 0) {
      // Clones and blocks with children are preserved when blank — auto-trash
      // would silently destroy meaningful structure. The empty row stays put
      // and the user can remove it explicitly via the contextual menu.
      // "Clone" here means any block with multiple renderings: another
      // outline placement OR a property-value field referencing it.
      // Uses the live rendering count so a clone whose other instances
      // were just deleted (in the references panel, marquee, …) is
      // correctly recognized as a singleton on the very next blur.
      if (liveRenderingCount > 1 || hasChildren || noteRef.current !== '') return
      // A property's own formula stays, and emptied it is the `=` Set by ·
      // Formula made: an editor with no text has no width to click (FX4,
      // backlog #1555).
      if (keepsEmptied) {
        if (el) setEditorContent(el, '=')
        await localDataService.updateBlock(item.block.id, '=', null)
        return
      }
      // A done task its view hides is a row too, which its count leaves out.
      if (item.block.view?.hideDone === true && (await localDataService.childPlaces(item.block.id)).length > 0) return
      // With a redo waiting, a blank is a step of an undo, not the user emptying it:
      // trashing it became the step on top, and every further undo undid that (2026-12-02).
      // Nor is an editor that came up blank over a block with text: that lost its text (2026-09-26).
      if (historyStore.hasRedo() || (!editedSinceFocusRef.current && liveBlockContent !== '')) return
      // A blank a step made (Enter, a field picked) and nobody used goes
      // with that step, so undo doesn't bring back an empty row.
      if (await historyStore.cleanUpCreation(item.block.id, rowKey, () => deleteEmptyRow(placement.position))) {
        bump()
        return
      }
      // Batch the auto-trash with the wrapper-collapse check so single Cmd+Z
      // reverses both, and so the collapse fires immediately when this child
      // was the last one inside a sole-link wrapper. Without the collapse
      // here, the wrapper sits as a stale wrapper-with-no-children until the
      // next blur on the wrapper itself happens to re-fire convert_to_clone.
      await historyStore.batch('blur-auto-trash', () => deleteEmptyRow(placement.position), item.block.id)
      bump()
      return
    }
    // Clone detection: if sole content is a block reference and no children, convert to clone.
    // A code block's code is never a link (C3).
    if (!hasChildren && !isCodeKind) {
      const soleLink = parseSoleLink(content)
      if (soleLink && soleLink.id !== item.block.id) {
        try {
          // The swap is one row to the user (`lib/row-presence.ts`): the
          // old placement's row neither leaves nor the new one's arrives.
          const newPlacementId = await recordConvertToClone(rowKey, item.block.id, soleLink.id)
          bump(undefined, undefined, { swapped: [[rowKey, newPlacementId]] })
          return
        } catch {
          // why: referenced block may not exist or is trashed — skip conversion silently.
        }
      }
      // A file a node already holds, alone on the row (a copied chip pasted
      // into it): the row joins that node, as a mention does, through the
      // same guards (docs/plans/clones-pills-links.md, "do what I mean").
      const soleFile = parseSoleFileLink(content)
      if (soleFile !== null) {
        const node = await localDataService.fileNodeFor(soleFile.path, item.block.id)
        if (node !== null) {
          try {
            const newPlacementId = await recordConvertToClone(rowKey, item.block.id, node)
            bump(undefined, undefined, { swapped: [[rowKey, newPlacementId]] })
            return
          } catch {
            // why: refused (the parent holds the node already…): the row keeps the file.
          }
        }
      }
    }
  }, [
    applyPendingCut,
    handleEditorBlur,
    resetPillOnBlur,
    item.block.id,
    rowKey,
    liveRenderingCount,
    divRef,
    bump,
    tags,
    tagsLoaded,
    ctx,
    hasChildren,
    isSearchKind,
    parentKind,
    rowGestures,
    isTagBlock,
    deleteEmptyRow,
    liveBlockContent,
    isCodeKind,
    readOnly,
    editedSinceFocusRef,
    isProcessing,
    keepsEmptied,
    nameAtFocusRef,
    noteRef,
    rowContextRef,
    fieldPicker,
    item.block.view?.hideDone,
    item.placement,
  ])

  // The box or the picker let the row go with the caret elsewhere: the
  // blur it held runs now.
  useEffect(() => {
    const el = divRef.current
    if (!el) return
    const onSettle = () => {
      void handleBlur()
    }
    el.addEventListener(SETTLE_BLUR_EVENT, onSettle)
    return () => {
      el.removeEventListener(SETTLE_BLUR_EVENT, onSettle)
    }
  }, [divRef, handleBlur])

  // MouseDown on a rendered inline-link span → hoist to that block.
  // Alt+mouseDown toggles an in-place portal view under this row: a fresh
  // alt-click opens, a repeat alt-click on the same pill dismisses.
  const handleLinkHoist = useLinkClickHoist(
    useCallback(
      (id: string) => {
        onHoist(id, [])
      },
      [onHoist],
    ),
    useCallback(
      (linkBlockId: string) => {
        togglePortal(rowKey, linkBlockId)
      },
      [togglePortal, rowKey],
    ),
  )
  const handleAutoLinkClick = useAutoLinkClick()
  // Cmd or Shift on a pill, or on a bullet's double click, opens the node in
  // a new tab or the side pane, as on a link (W1, W3).
  const openElsewhere = useOpenElsewhere()
  const openPillElsewhere = useCallback((e: ReactMouseEvent) => openElsewhere(item.block.id, e, ancestorIds), [openElsewhere, item.block.id, ancestorIds])
  // Combined mouseDown: auto-link Cmd-click wins first (it only fires with
  // the modifier and won't be confused with inline-link hoist). Falls
  // through to the inline-link handler otherwise.
  const handleDivMouseDown = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      // A triple-click selects the whole row, pills included (your report,
      // 2026-10-10). Left to Chromium, the third press selects the
      // paragraph, which an atomic pill cuts short: before the pill it
      // collapsed to the row's start, after it it took the tail alone.
      if (e.detail >= 3 && e.button === 0) {
        e.preventDefault()
        selectAllContents(e.currentTarget)
        return
      }
      // An attachment chip (A2): an image toggles its preview below, any
      // other file opens in its OS default app. Atomic like a pill, so the
      // press never moves the caret into it.
      const chip = e.target instanceof Element ? e.target.closest<HTMLElement>('.file-chip[data-file-path]') : null
      // A press on the text leaves a selected chip: the click that opened a
      // figure selected it, and while selected it hides the caret, so the
      // press seemed to do nothing until the row was left (your Inbox,
      // 2026-10-17).
      if (chip === null && e.button === 0) clearChipSelection()
      if (chip?.dataset['filePath']) {
        if (chip.dataset['renaming'] === 'true') return
        // Primary button only: a right-click is the row's context menu,
        // never a toggle.
        if (e.button !== 0) return
        e.preventDefault()
        const path = chip.dataset['filePath']
        // Another chip's wait flushes now; this chip's own is the
        // double-click grace, so it clears.
        settleChipClick(path)
        // The second press of a double-click: the rename takes it.
        if (e.detail > 1) return
        // The click selects the chip, as clicking a pill does: the editor
        // takes focus, the caret parks after the chip (hidden while the
        // filled chip IS the selection), and the figure toggle follows.
        const editor = e.currentTarget
        editor.focus()
        setCursorBesideChip(chip, 'right')
        selectChip(chip)
        const wasOpen = figureOpen(path)
        const fire = () => {
          if (hasFigure(path)) {
            toggleChip(path)
            // Collapsed means deselected (the user's clarification): the
            // click that folds the figure takes the keyboard selection too.
            if (wasOpen) clearChipSelection()
          } else {
            void localDataService.openAsset(path)
          }
        }
        chipClickPending.current = {
          path,
          fire,
          timer: setTimeout(() => {
            chipClickPending.current = null
            fire()
          }, 250),
        }
        return
      }
      handleAutoLinkClick(e)
      if (e.defaultPrevented) return
      // A web link's pill: the hook's gesture, the title's too.
      if (pressWebPill(e)) return
      // Virtual pills are dressed-up inline-links representing the row
      // itself (the row's content is a sole link to the link's target).
      // Clicks should position the caret around the atomic pill — same as
      // a real clone-pill — NOT navigate to the link's target. Without
      // this guard the row looks like a styled pill but clicking its text
      // silently hoists, which surprises users who don't realize the row
      // is a sole-link wrapper.
      // The modified press is the one way a pill row opens from its pill,
      // as a link in text does: Cmd a new tab, Shift the side pane.
      if (isVirtualPill) {
        if (
          e.button === 0 &&
          soleLinkTarget !== null &&
          e.target instanceof Element &&
          e.target.closest('.inline-link') !== null &&
          openElsewhere(soleLinkTarget, e)
        ) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
      void handleLinkHoist(e)
    },
    [
      handleAutoLinkClick,
      handleLinkHoist,
      isVirtualPill,
      soleLinkTarget,
      openElsewhere,
      toggleChip,
      selectChip,
      clearChipSelection,
      figureOpen,
      settleChipClick,
      chipClickPending,
      pressWebPill,
    ],
  )

  // If this row unmounts while a portal is open under it (host scrolled
  // out, hoist changed, etc.), drop the entry so stale state doesn't
  // resurface when an unrelated row later gets the same placement id.
  //
  // The close is deferred via a microtask so React StrictMode's dev-only
  // mount → unmount → mount double-invoke doesn't tear down a real,
  // user-opened portal: the row re-adds itself to `mountedHosts` before
  // the microtask fires, and we bail. Same defer also covers any other
  // transient unmount-then-remount React reconciliation may do.
  useEffect(() => {
    const placementId = rowKey
    portalHostMountCount.set(placementId, (portalHostMountCount.get(placementId) ?? 0) + 1)
    return () => {
      const next = (portalHostMountCount.get(placementId) ?? 1) - 1
      if (next <= 0) {
        portalHostMountCount.delete(placementId)
      } else {
        portalHostMountCount.set(placementId, next)
      }
      // Defer the close so a remount in the same tick (StrictMode
      // double-invoke, or React reconciliation remount with the same
      // key) cancels it. Refcount handles the case where the same
      // placement is rendered in multiple places (e.g. an outliner
      // row + a reference-entry copy inside that block's references
      // popover) — the close only fires when the LAST copy unmounts.
      queueMicrotask(() => {
        if ((portalHostMountCount.get(placementId) ?? 0) > 0) return
        closePortal(placementId)
      })
    }
  }, [rowKey, closePortal])

  return {
    handleBlur,
    handleDivMouseDown,
    handleFocusWithCloneWarning,
    handleInputWithCloneWarning,
    handleLinkHoist,
    handleRowClick,
    openElsewhere,
    openPillElsewhere,
  }
}
