// Merge, Tab, move and delete, and which gesture each surface's row takes.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { useCallback, useRef } from 'react'
import { wrapperFor } from '../../lib/clone-wrapper.js'
import { madeUnderKnown } from '../../lib/child-tags.js'
import {
  LIBRARY_BLOCK_ID,
  TEMPLATE_KIND,
  generateKeyBetween,
  newBlockId,
  indentEdit,
  outdentEdit,
  childEdit,
  removeEdit,
  mergeEdit,
  configMoveRefused,
  now,
} from '@aleph/shared'
import { editAtKey } from '../../services/outline-edit.js'
import {
  historyStore,
  recordMovePlacement,
  recordDeleteRendering,
  recordDissolveLibraryNode,
  recordSetBlockNote,
  recordReifyPlacementToWrapper,
} from '../../services/history/index.js'
import { localDataService } from '../../services/local-data-service.js'
import { materializeSearchAsPlain } from '../../services/search-node.js'
import { maybeCollapseWrapper } from '../../lib/wrapper-collapse.js'
import { getCursorOffsetWithin, setCursorAt, serializeEditorDOM, setEditorContent } from '../../lib/editor-dom.js'
import { contentToVisibleText, joinContent, parseSoleLink } from '../../lib/render-links.js'
import { normalizeNote } from '@aleph/org'
import { hideLeavingRow } from '../../lib/leaving-row.js'
import { anyDrawn, drawnUnder } from '../../lib/drawn-rows.js'
import { canMergeAway, mergeJoinsFormula } from '../../services/merge-guard.js'
import { useDeleteRendering } from '../../hooks/useDeleteRendering.js'
import type { RowContext } from '../../lib/row-gestures.js'
import { typeHeldKeysInto } from '../../lib/held-keys.js'
import { focusRowEdge, useOutlinerContext } from '../../contexts/OutlinerContext.js'
import type { OutlineItemProps } from './row-shared'
import type { useRowShape } from './useRowShape'
import type { useRowStructure } from './useRowStructure'
import type { useRowEnter } from './useRowEnter'
import { useRowMove } from './useRowMove'
import { PROTECTED_IDS, acrossSettings, joinNotes, typedUnder, viewMove } from './row-shared'

/** An outline row's element, from anything inside it. */
const ROW_SELECTOR = '.outline-item-row'

export function useRowGestures(
  props: OutlineItemProps,
  fromShape: ReturnType<typeof useRowShape>,
  fromStructure: ReturnType<typeof useRowStructure>,
  fromEnter: ReturnType<typeof useRowEnter>,
) {
  const { grandparentBlockId, item, parentBlockId, parentIsCalendarBlock, parentPlacementId = null, rowGestures, selfIndex, siblings, viewPrev } = props
  const { atKeyRow, atLibraryTop, configRow, decoration, divRef, isLibraryEntry, isProcessing, isTagBlock, noteRef, ringBell, rowKey, tags, unboxTask } =
    fromShape
  const ctx = useOutlinerContext()
  const {
    bump,
    children,
    childrenLoading,
    collapsed,
    ensureExpanded,
    hasChildren,
    heldList,
    hiddenIn,
    isCollapsedKey,
    isSearchKind,
    liveRenderingCount,
    parentRowIsWrapper,
    readsChildren,
    shownList,
    unwrapAhead,
    viewAhead,
    wrapperStays,
  } = fromStructure
  const { handleEnter } = fromEnter

  // Stable ref so handleEnterEmpty can call the latest handleShiftTab without
  // a forward-reference / stale-closure problem.
  const shiftTabRef = useRef<() => void | Promise<void>>(() => {})

  // A2: Enter on empty block → outdent; at a page's top level, with no
  // level to leave, the bell (filed 2026-11-04). An empty task does the
  // same, its box going with it (user 2026-11-14, revising O8's rule of
  // 2026-09-26); Backspace takes its box off.
  const handleEnterEmpty = useCallback(() => {
    if (grandparentBlockId !== null) void shiftTabRef.current()
    else ringBell()
  }, [grandparentBlockId, ringBell])

  // A3: Shift+Enter → create first child.
  const handleShiftEnter = useCallback(async () => {
    // A property value has no placement, and every structural operation
    // below is expressed in placement terms. `decoration.structural` is
    // false for such a row so these are unreachable there; the guard says
    // so to the compiler.
    const placement = item.placement
    if (placement === null) return
    if (isProcessing.current) return
    // At the key, from what the window shows (P4): an empty row first under
    // this one, which opens; under a clone, the wrapper made here first. A
    // new wrapper has no tags, so its new row takes none; this row's give
    // it what they give, as read ahead.
    if (atKeyRow) {
      const row = { ...item, placement }
      const wrapper = item.isClone === true ? wrapperFor(row) : undefined
      const wraps = wrapper !== undefined && wrapper !== 'as-is'
      const takes = wraps ? null : madeUnderKnown(item.block.id)
      const madePlacementId = crypto.randomUUID()
      // A row a tag's Template gives rows to, open as it's made: the main process's way.
      if (takes !== undefined && (takes === null || takes.facts.children === 0 || isCollapsedKey(madePlacementId))) {
        const at = now()
        const madeId = newBlockId(at)
        const made = childEdit(row, heldList(item.block.id) ?? null, { blockId: madeId, placementId: madePlacementId, at }, wrapper, hiddenIn, takes)
        if (made !== null && editAtKey({ label: 'shift-enter-create-child', ...made, primaryBlockId: item.block.id })) {
          // Forced open so the new row shows, under the row or its wrapper,
          // which keeps the placement.
          ensureExpanded(placement.id)
          ctx.requestFocus(madeId)
          return
        }
      }
    }
    isProcessing.current = true
    try {
      await historyStore.batch(
        'shift-enter-create-child',
        async () => {
          // Under a clone the child is local: the row becomes a wrapper first
          // (the clone rule, docs/plans/library-home-clones.md, D4). The
          // node's Library entry, and its one place outside it, take the
          // child into the node.
          let parent = item
          if (await localDataService.isClonePlacement(placement.id)) {
            parent = await recordReifyPlacementToWrapper(rowKey, item.block.id)
          }
          // After reify, the wrapper has no children yet; fall through with a
          // recomputed firstChildPos against the (possibly new) parent.
          // A closed row its list brought hasn't read its rows: they are read now.
          const parentChildren = parent === item && readsChildren && !childrenLoading ? children : await localDataService.getChildren(parent.block.id)
          const firstChildPos = parentChildren[0]?.placement.position ?? null
          const newItem = await localDataService.createBlock('', null, parent.block.id, generateKeyBetween(null, firstChildPos))
          // Force the parent open so the user sees the child they just created.
          if (parent.placement) ensureExpanded(parent.placement.id)
          ctx.requestFocus(newItem.block.id)
          // The parent opens: its list mounts in the commit. A wrapper taking
          // this row's slot, and the node's other rows asking the clone rule
          // again, are the change set's.
          bump([`children:${parent.block.id}`])
        },
        item.block.id,
      )
    } finally {
      isProcessing.current = false
    }
  }, [children, readsChildren, childrenLoading, item, ctx, bump, ensureExpanded, rowKey, atKeyRow, heldList, isCollapsedKey, isProcessing, hiddenIn])

  // Convert this search node into a plain block, materializing the current
  // search results as reference placements under it. Used by both backspace-
  // empty and the "Turn into regular block" context-menu entry. Reference
  // placements (is_reference = 1) are correct here: the user is freezing a
  // dynamic list of @mention-style links to canonical blocks elsewhere —
  // adding a child to one of them should reify locally, not propagate to the
  // canonical block.
  const turnSearchPlain = useCallback(async () => {
    await materializeSearchAsPlain(item.block.id)
    // Its rows were a search's: its own list mounts in the commit.
    bump([`children:${item.block.id}`])
  }, [item.block.id, bump])

  // An empty row going away, on Backspace or blur: the delete the main
  // process decides, then the wrapper it may leave empty. A top-level
  // Library row goes only when it is an orphan (O7): anything else there is
  // used somewhere, and removing it is a decision with a warning. An empty
  // row goes for good whether Backspace or the caret leaving takes it, and
  // anything more goes as a Delete takes it (your answers of 2026-10-28 and
  // 2026-12-01).
  const deleteEmptyRow = useCallback(
    async (position: string) => {
      if (isLibraryEntry) {
        if (item.orphan === true) await recordDissolveLibraryNode(item.block.id)
        return
      }
      await recordDeleteRendering(rowKey, item.block.id, parentBlockId, position)
      await maybeCollapseWrapper(parentBlockId, parentPlacementId, grandparentBlockId, bump)
    },
    [rowKey, item.block.id, item.orphan, isLibraryEntry, parentBlockId, parentPlacementId, grandparentBlockId, bump],
  )

  // The stop above this row, as ↑ finds it from the row, read while the row
  // is on screen; the landing puts the caret at its end: the row above's
  // text, a pill row's right slot, or the title (#1941). Backspace and
  // Delete land there, at the key where the row goes at the key (#1951).
  const landingAbove = useCallback(() => {
    const above = ctx.peekPrev(divRef.current?.closest(ROW_SELECTOR) ?? ctx.rows.byKey(rowKey)?.el)
    return () => {
      if (above) focusRowEdge(above, 'right')
    }
  }, [ctx, divRef, rowKey])

  // A block's rows as the window shows them: its list, where the window
  // holds it whole, and the rows a day's Template draws under it, which no
  // list holds and no count counts, so a row over them waits (`removeEdit`).
  const rowsShown = useCallback(
    (id: string) => {
      const drawn = anyDrawn() ? drawnUnder(id).map((e) => e.row) : []
      return drawn.length === 0 ? heldList(id) : [...(heldList(id) ?? []), ...drawn]
    },
    [heldList],
  )

  // The row to the trash at the key, from what the window shows (P4), where
  // nothing else holds it or a row under it (`removeEdit`): its rows go with
  // it where the window shows them all (#1958). A wrapper it leaves empty
  // becomes a clone of its node, read ahead (`unwrapAhead`), in the same
  // step. `text` is what an undo shows in the row, and each row under it
  // shows what its editor holds (#1967). False where the main process decides.
  const trashAtKey = useCallback(
    (label: string, text: string | undefined): boolean => {
      const placement = item.placement
      if (placement === null || !atKeyRow || isLibraryEntry) return false
      const emptiesWrapper = siblings.length === 1 && parentRowIsWrapper()
      const unwrap = emptiesWrapper && parentPlacementId !== null ? unwrapAhead(parentPlacementId) : undefined
      const made = !emptiesWrapper || unwrap !== undefined ? removeEdit({ ...item, placement }, unwrap, rowsShown) : null
      if (made === null) return false
      const texts = new Map([...typedUnder(divRef.current, made.under), ...(text === undefined ? [] : [[item.block.id, text] as const])])
      return editAtKey({ label, ...made, primaryBlockId: item.block.id, texts })
    },
    [item, atKeyRow, isLibraryEntry, siblings, parentRowIsWrapper, parentPlacementId, unwrapAhead, rowsShown, divRef],
  )

  const handleBackspaceEmpty = useCallback(async () => {
    // A property value has no placement, and every structural operation
    // below is expressed in placement terms. `decoration.structural` is
    // false for such a row so these are unreachable there; the guard says
    // so to the compiler.
    const placement = item.placement
    if (placement === null) return
    if (PROTECTED_IDS.has(item.block.id)) return
    if (isProcessing.current) return
    // An empty task loses its box first and stays where it is; the next
    // Backspace removes the row (user 2026-11-14).
    if (unboxTask()) return
    // Search nodes: backspace on an empty title reverts to a plain block
    // and snapshots the current search results as reference children, so the
    // user doesn't lose what they had built.
    if (isSearchKind) {
      isProcessing.current = true
      try {
        await turnSearchPlain()
      } finally {
        isProcessing.current = false
      }
      return
    }
    isProcessing.current = true
    try {
      const landAbove = landingAbove()
      // Clones and blocks with children survive a blank backspace — the row
      // stays put and only the cursor hops to the stop above.
      // Auto-deleting these would silently destroy meaningful structure
      // (other clone placements, descendant subtrees). Uses the live
      // rendering count so a clone whose other instances were just
      // deleted (references panel, marquee, …) is recognized as a
      // singleton on the very next backspace.
      // A note is content too: a row holding one is kept. So is a done task
      // its view hides, which its count leaves out: the one case the main
      // process is asked about, and only once nothing else keeps the row.
      const goes =
        liveRenderingCount === 1 &&
        !hasChildren &&
        noteRef.current === '' &&
        !(item.block.view?.hideDone === true && (await localDataService.childPlaces(item.block.id)).length > 0)
      if (goes) {
        // Its text is gone: an undo brings it back empty, as the list may still hold what it held.
        if (trashAtKey('backspace-trash', '')) {
          // The caret goes up in the key's commit, as a merge's does, while
          // this row's blur finds the gesture still processing and leaves
          // the row be (backlog #1927).
          landAbove()
          return
        }
        await historyStore.batch('backspace-trash', () => deleteEmptyRow(placement.position), item.block.id)
        bump()
        // The main process's way: the caret goes in the frame after.
        requestAnimationFrame(landAbove)
        return
      }
      // A row kept: the caret goes up at the key too (#1941).
      landAbove()
    } finally {
      isProcessing.current = false
    }
  }, [item, liveRenderingCount, isSearchKind, hasChildren, turnSearchPlain, deleteEmptyRow, landingAbove, trashAtKey, unboxTask, isProcessing, noteRef, bump])

  // Phase B: merge transfers children to the surviving block.
  const handleMergeWithPrev = useCallback(
    async (currentContent: string) => {
      if (isProcessing.current) return
      // A merge refused (nothing to join above, a pill or the title there, a
      // block held elsewhere) shakes the row, as other refused keys do.
      if (PROTECTED_IDS.has(item.block.id) || atLibraryTop) {
        ringBell()
        return
      }
      const prevInfo = ctx.getPrevEditorInfo(item.block.id)
      if (!prevInfo) {
        ringBell()
        return
      }
      // The row above is a listing (the search node's last result): joining
      // it would write into a node held somewhere else.
      if (prevInfo.el.closest<HTMLElement>(ROW_SELECTOR)?.dataset.notTreePosition === 'true') {
        ringBell()
        return
      }
      // The row above is across a field's settings: a field's own row under
      // Values and the field's name, or its other rows, are no text to join.
      if (acrossSettings(divRef.current, prevInfo.el)) {
        ringBell()
        return
      }
      isProcessing.current = true
      try {
        // At the key, from what the window shows (P4): the row above takes
        // this one's text, note and rows, and this one goes to the trash. A
        // wrapper it leaves empty becomes a clone of its node, read ahead
        // (`unwrapAhead`), in the same step.
        const prevRowEl = prevInfo.el.closest<HTMLElement>(ROW_SELECTOR)
        const prevKey = prevRowEl?.dataset.parentBlockId
        const prevPlacementId = prevRowEl?.dataset.placementId
        const prevRow = prevKey !== undefined && prevPlacementId !== undefined ? shownList(prevKey)?.find((r) => r.placement.id === prevPlacementId) : undefined
        const ownRows = !hasChildren ? [] : readsChildren && !childrenLoading ? children : (heldList(item.block.id) ?? null)
        const placement = item.placement
        const emptiesWrapper = siblings.length === 1 && parentRowIsWrapper()
        const unwrap = emptiesWrapper && parentPlacementId !== null ? unwrapAhead(parentPlacementId) : undefined
        if (atKeyRow && prevRow !== undefined && placement !== null && ownRows !== null && (!emptiesWrapper || unwrap !== undefined)) {
          const prevContent = serializeEditorDOM(prevInfo.el)
          const mergedContent = joinContent(prevContent, currentContent)
          const made = mergeEdit({
            into: prevRow,
            away: { ...item, placement },
            content: mergedContent,
            before: prevContent,
            note: noteRef.current !== '' ? normalizeNote(joinNotes(prevRow.block.note ?? '', noteRef.current)) : null,
            awayRows: ownRows,
            intoRows: heldList(prevRow.block.id) ?? (prevRow.facts?.children === 0 ? [] : null),
            at: now(),
            ...(unwrap !== undefined ? { unwrap } : {}),
            hidden: hiddenIn,
          })
          // A row it holds is placed under the row above already: the merge
          // rings, and nothing changes.
          if (made === 'refused') {
            ringBell()
            return
          }
          // The leaving row closes as its line's space alone: its rows move
          // into the row above in the same commit (`leaveAsSpace`).
          const showAgain = made !== null ? hideLeavingRow(divRef.current) : () => {}
          if (
            made !== null &&
            editAtKey({ label: 'merge-prev', ...made, primaryBlockId: prevInfo.blockId, texts: new Map([[item.block.id, currentContent]]) })
          ) {
            setEditorContent(prevInfo.el, mergedContent)
            prevInfo.el.dispatchEvent(new Event('input', { bubbles: true }))
            prevInfo.el.focus()
            // The caret at the join, where the row above's text ends.
            setCursorAt(prevInfo.el, contentToVisibleText(prevContent).length)
            // The row that takes the rows opens, so they stay on screen.
            if (ownRows.length > 0 && prevPlacementId !== undefined) ensureExpanded(prevPlacementId)
            return
          }
          showAgain()
        }
        // The merge trashes this row's block: not one that is held or
        // pointed at anywhere else. Nor does a formula take or give its text (FX2).
        if ((await mergeJoinsFormula(prevRow?.block ?? prevInfo.blockId, item.block, currentContent)) || !(await canMergeAway(item.block.id))) {
          ringBell()
          return
        }
        // The rows it moves, and the rows they go after, read as the tree
        // holds them, a done task a view hides among them: a merge leaves
        // none under the row it trashes. A node holds one place under each
        // parent: a row of this one's that stands under the row above
        // already rings the merge before anything is written, where its move
        // refused halfway left the text joined and this row in the trash.
        const moving = await localDataService.childPlaces(item.block.id)
        const prevExistingChildren =
          moving.length === 0 ? [] : (await localDataService.childPlaces(prevInfo.blockId)).filter((c) => c.placementId !== item.placement?.id)
        if (moving.some((c) => prevExistingChildren.some((p) => p.blockId === c.blockId))) {
          ringBell()
          return
        }
        const prevContent = serializeEditorDOM(prevInfo.el)
        const mergedContent = joinContent(prevContent, currentContent)
        // Cursor lands at the join in visible-text space, where prev's
        // visible content ends.
        const joinOffset = contentToVisibleText(prevContent).length

        // Update prev block DOM immediately for instant feedback, and hide
        // this row until the commit that removes it.
        const showAgain = hideLeavingRow(divRef.current)
        setEditorContent(prevInfo.el, mergedContent)
        prevInfo.el.dispatchEvent(new Event('input', { bubbles: true }))
        prevInfo.el.focus()

        setCursorAt(prevInfo.el, joinOffset)

        // One history batch wraps content edit + trash + child re-parents so
        // a single Cmd+Z restores all three. The recorded data service
        // auto-records updateBlock and trashBlock; recordMovePlacement
        // records the placement moves with their old parent / position.
        try {
          await historyStore.batch(
            'merge-prev',
            async () => {
              await localDataService.updateBlock(prevInfo.blockId, mergedContent, null)
              // The row goes, its note stays: joined onto the survivor's.
              if (noteRef.current !== '') {
                const prevNote = (await localDataService.getBlock(prevInfo.blockId)).note ?? ''
                await recordSetBlockNote(prevInfo.blockId, prevNote, joinNotes(prevNote, noteRef.current))
              }
              await localDataService.trashBlock(item.block.id)
              if (moving.length > 0) {
                // The row that takes the children opens, as Tab's does, so they
                // stay on screen where they were.
                const prevPlacementId = prevInfo.el.closest<HTMLElement>(ROW_SELECTOR)?.dataset.placementId
                if (prevPlacementId) ensureExpanded(prevPlacementId)
                let lastPos = prevExistingChildren[prevExistingChildren.length - 1]?.position ?? null
                for (const child of moving) {
                  const newPos = generateKeyBetween(lastPos, null)
                  await recordMovePlacement(child.placementId, item.block.id, child.position, prevInfo.blockId, newPos)
                  lastPos = newPos
                }
              }
              // Item is trashed — if its parent was a sole-link wrapper and item
              // was the last child, collapse the wrapper back into a placement.
              await maybeCollapseWrapper(parentBlockId, parentPlacementId, grandparentBlockId, bump)
            },
            prevInfo.blockId,
          )
        } catch (err) {
          showAgain()
          throw err
        }
        bump()
      } finally {
        isProcessing.current = false
      }
    },
    [
      item,
      hasChildren,
      children,
      readsChildren,
      childrenLoading,
      parentBlockId,
      parentPlacementId,
      grandparentBlockId,
      ctx,
      bump,
      ensureExpanded,
      atKeyRow,
      shownList,
      heldList,
      siblings,
      parentRowIsWrapper,
      unwrapAhead,
      ringBell,
      divRef,
      isProcessing,
      noteRef,
      atLibraryTop,
      hiddenIn,
    ],
  )

  const handleMergeWithNext = useCallback(async () => {
    if (isProcessing.current) return
    // Refused, it shakes the row, as in handleMergeWithPrev.
    const nextInfo = ctx.getNextEditorInfo(item.block.id)
    if (!nextInfo || PROTECTED_IDS.has(nextInfo.blockId)) {
      ringBell()
      return
    }
    // Merging would delete the next row: a Library node goes only by Delete,
    // and a listing (a search node's first result) is a node held elsewhere.
    const nextRow = nextInfo.el.closest<HTMLElement>(ROW_SELECTOR)
    if (nextRow?.dataset.parentBlockId === LIBRARY_BLOCK_ID || nextRow?.dataset.notTreePosition === 'true') {
      ringBell()
      return
    }
    // Across a field's settings, as in handleMergeWithPrev.
    if (acrossSettings(divRef.current, nextInfo.el)) {
      ringBell()
      return
    }
    isProcessing.current = true
    try {
      // At the key, from what the window shows (P4): this row takes the next
      // one's text, note and rows, and the next goes to the trash. The only
      // row of another parent goes the main process's way: its parent may be
      // a wrapper, left empty.
      const nextKey = nextRow?.dataset.parentBlockId
      const nextPlacementId = nextRow?.dataset.placementId
      const nextList = nextKey !== undefined ? shownList(nextKey) : undefined
      const next = nextPlacementId !== undefined ? nextList?.find((r) => r.placement.id === nextPlacementId) : undefined
      const placement = item.placement
      if (atKeyRow && next !== undefined && placement !== null && divRef.current && !(nextList?.length === 1 && next.placement.parentId !== item.block.id)) {
        const nextRows = next.facts?.children === 0 ? [] : (heldList(next.block.id) ?? null)
        const currentContent = serializeEditorDOM(divRef.current)
        const mergedContent = joinContent(currentContent, serializeEditorDOM(nextInfo.el))
        const nextNote = next.block.note ?? ''
        const ownNote = noteRef.current
        const into = { ...item, placement, block: { ...item.block, ...(ownNote !== '' ? { note: ownNote } : {}) } }
        if (ownNote === '') delete into.block.note
        const made =
          nextRows === null
            ? null
            : mergeEdit({
                into,
                away: next,
                content: mergedContent,
                before: currentContent,
                note: nextNote !== '' ? normalizeNote(joinNotes(ownNote, nextNote)) : null,
                awayRows: nextRows,
                intoRows: heldList(item.block.id) ?? (item.facts?.children === 0 ? [] : null),
                at: now(),
                hidden: hiddenIn,
              })
        if (made === 'refused') {
          ringBell()
          return
        }
        // The next row closes as its line's space alone, as above.
        const showAgain = made !== null ? hideLeavingRow(nextInfo.el) : () => {}
        if (
          made !== null &&
          editAtKey({ label: 'merge-next', ...made, primaryBlockId: item.block.id, texts: new Map([[next.block.id, serializeEditorDOM(nextInfo.el)]]) })
        ) {
          setEditorContent(divRef.current, mergedContent)
          divRef.current.dispatchEvent(new Event('input', { bubbles: true }))
          divRef.current.focus()
          setCursorAt(divRef.current, contentToVisibleText(currentContent).length)
          // This row takes the next one's rows, and opens to show them.
          if (nextRows !== null && nextRows.length > 0) ensureExpanded(placement.id)
          return
        }
        showAgain()
      }
      // The merge trashes the next row's block: not one that is held or
      // pointed at anywhere else. Nor does a formula take or give its text (FX2).
      if ((await mergeJoinsFormula(item.block, next?.block ?? nextInfo.blockId, serializeEditorDOM(nextInfo.el))) || !(await canMergeAway(nextInfo.blockId))) {
        ringBell()
        return
      }
      // Its rows, and the rows they go after, as the tree holds them, a done
      // task a view hides among them; one that stands under this row already
      // rings the merge before anything is written, as above.
      const nextChildren = await localDataService.childPlaces(nextInfo.blockId)
      const nextPlacement = nextInfo.el.closest<HTMLElement>(ROW_SELECTOR)?.dataset.placementId
      const currentExistingChildren =
        nextChildren.length === 0 ? [] : (await localDataService.childPlaces(item.block.id)).filter((c) => c.placementId !== nextPlacement)
      if (nextChildren.some((c) => currentExistingChildren.some((p) => p.blockId === c.blockId))) {
        ringBell()
        return
      }
      const currentContent = divRef.current ? serializeEditorDOM(divRef.current) : ''
      const nextContent = serializeEditorDOM(nextInfo.el)
      const mergedContent = joinContent(currentContent, nextContent)
      const cursorOffset = contentToVisibleText(currentContent).length

      // The next row hides until the commit that removes it.
      const showAgain = hideLeavingRow(nextInfo.el)
      if (divRef.current) {
        setEditorContent(divRef.current, mergedContent)
        divRef.current.dispatchEvent(new Event('input', { bubbles: true }))
        divRef.current.focus()
        setCursorAt(divRef.current, cursorOffset)
      }

      try {
        await historyStore.batch(
          'merge-next',
          async () => {
            await localDataService.updateBlock(item.block.id, mergedContent, null)
            // The next row goes, its note stays: joined onto this row's.
            const nextNote = (await localDataService.getBlock(nextInfo.blockId)).note ?? ''
            if (nextNote !== '') {
              await recordSetBlockNote(item.block.id, noteRef.current, joinNotes(noteRef.current, nextNote))
            }
            await localDataService.trashBlock(nextInfo.blockId)
            if (nextChildren.length > 0) {
              // This row takes the children, and opens to show them.
              if (item.placement) ensureExpanded(item.placement.id)
              let lastPos = currentExistingChildren[currentExistingChildren.length - 1]?.position ?? null
              for (const child of nextChildren) {
                const newPos = generateKeyBetween(lastPos, null)
                await recordMovePlacement(child.placementId, nextInfo.blockId, child.position, item.block.id, newPos)
                lastPos = newPos
              }
            }
          },
          item.block.id,
        )
      } catch (err) {
        showAgain()
        throw err
      }
      bump()
    } finally {
      isProcessing.current = false
    }
  }, [item, ctx, bump, divRef, ensureExpanded, atKeyRow, shownList, heldList, ringBell, isProcessing, noteRef, hiddenIn])

  const handleTab = useCallback(async () => {
    // A property value has no placement, and every structural operation
    // below is expressed in placement terms. `decoration.structural` is
    // false for such a row so these are unreachable there; the guard says
    // so to the compiler.
    const placement = item.placement
    // A value (no placement; your answer of 2026-10-09: a field's values are
    // a set) and a listing row (a schema panel, a references entry: not a
    // tree position, where Tab would move the placement under the previous
    // sibling and the row would vanish from the listing) can't indent: the
    // bell, as every no-op indent rings (your third look, same day).
    if (placement === null || !decoration.structural) {
      ringBell()
      return
    }
    if (isProcessing.current) return
    if (atLibraryTop) {
      ringBell()
      return
    }
    // The row remounts under its new parent; the caret goes back to this
    // column (SPEC §11.3).
    const caretCol = divRef.current ? getCursorOffsetWithin(divRef.current) : undefined
    // Under the row shown above: in a sorted or grouped list, that is the
    // view's, which your order may put anywhere.
    const prevSibling = viewPrev !== undefined ? viewPrev : siblings[selfIndex - 1]
    if (!prevSibling) {
      ringBell()
      return
    } // first row — nowhere to indent into
    // A configuration row's Tab the main process refuses: the bell, at the key.
    if (configRow !== null && configMoveRefused(configRow, 'indent')) {
      ringBell()
      return
    }
    // At the key, from what the window shows (P4): the row above opens, with
    // its rows, and the row goes last under it. Under a clone the row stays
    // local: the clone becomes a wrapper first (the clone rule,
    // docs/plans/library-home-clones.md, D4), made here.
    const wrapper = prevSibling.isClone === true ? wrapperFor(prevSibling) : undefined
    const live = divRef.current ? { blockId: item.block.id, content: serializeEditorDOM(divRef.current) } : undefined
    // Into a list a view orders, the list as the main process read it ahead
    // with the row in it (`viewAhead`).
    const made = !atKeyRow
      ? null
      : (indentEdit({ ...item, placement }, prevSibling, heldList(prevSibling.block.id, item.block.id) ?? null, wrapper, hiddenIn) ??
        viewMove(viewAhead(placement.id, prevSibling.block.id), placement))
    if (made !== null && editAtKey({ label: 'tab-indent', ...made, primaryBlockId: item.block.id, ...(live ? { live } : {}) })) {
      ensureExpanded(prevSibling.placement.id)
      // forcePendingFocus, not requestFocus: the block unmounts from this
      // parent and remounts under the row above.
      ctx.forcePendingFocus(item.block.id, caretCol)
      return
    }
    isProcessing.current = true // set before early returns so blur can't auto-trash
    try {
      // Indented under a clone, the row stays local: the clone becomes a
      // wrapper first (the clone rule, docs/plans/library-home-clones.md,
      // D4), so the row doesn't appear under every place of the node.
      await historyStore.batch(
        'tab-indent',
        async () => {
          let target = prevSibling
          if (await localDataService.isClonePlacement(prevSibling.placement.id)) {
            target = await recordReifyPlacementToWrapper(prevSibling.placement.id, prevSibling.block.id)
          }
          const prevChildren = await localDataService.getChildren(target.block.id)
          const lastPrevChild = prevChildren[prevChildren.length - 1]
          const newPosition = generateKeyBetween(lastPrevChild?.placement.position ?? null, null)
          await recordMovePlacement(rowKey, parentBlockId, placement.position, target.block.id, newPosition)
          // The new parent's row may have been sitting at the default-collapsed
          // initial state (no manual expand toggle since creation). Without
          // this, the freshly-indented child is hidden and the user can't
          // continue typing into it.
          ensureExpanded(target.placement.id)
          // A row of the Tags page Tabbed under the tag above goes into its
          // Template (C2): open that too, so the caret follows the row.
          if (isTagBlock) {
            const template = (await localDataService.getChildren(target.block.id)).find((c) => c.block.kind === TEMPLATE_KIND)
            if (template !== undefined) {
              ensureExpanded(template.placement.id)
              bump([`children:${template.block.id}`])
            }
          }
          // forcePendingFocus, not requestFocus: the block unmounts from this parent and
          // remounts under target, so the focusMap entry for this block is stale.
          ctx.forcePendingFocus(item.block.id, caretCol)
          // The row it went under opens: its list mounts in the commit. The
          // rest is the change set's, the clone rule asked again of a node
          // whose clone became a wrapper.
          bump([`children:${target.block.id}`])
        },
        item.block.id,
      )
    } catch {
      // why: a move the main process refuses (a tag's Fields or Template keeps
      // its rows): heard, and refused.
      ringBell()
    } finally {
      // Defer reset: bump() schedules a re-render that unmounts this element and
      // fires blur. The reset must happen AFTER blur so the isProcessing guard in
      // handleBlur fires correctly and doesn't auto-trash the empty block.
      requestAnimationFrame(() => {
        isProcessing.current = false
      })
    }
  }, [
    rowKey,
    item,
    siblings,
    selfIndex,
    viewPrev,
    parentBlockId,
    ctx,
    bump,
    ensureExpanded,
    decoration.structural,
    isTagBlock,
    atKeyRow,
    heldList,
    viewAhead,
    configRow,
    ringBell,
    divRef,
    isProcessing,
    atLibraryTop,
    hiddenIn,
  ])

  const handleShiftTab = useCallback(async () => {
    // A property value has no placement, and every structural operation
    // below is expressed in placement terms. `decoration.structural` is
    // false for such a row so these are unreachable there; the guard says
    // so to the compiler.
    const placement = item.placement
    // A value and a listing row can't outdent, as they can't indent (see
    // handleTab): the bell.
    if (placement === null || !decoration.structural) {
      ringBell()
      return
    }
    if (isProcessing.current) return
    // Out of the Library, or into its top level: neither by keyboard (O7).
    if (atLibraryTop || grandparentBlockId === LIBRARY_BLOCK_ID) {
      ringBell()
      return
    }
    // The row remounts under its new parent; the caret goes back to this
    // column (SPEC §11.3).
    const caretCol = divRef.current ? getCursorOffsetWithin(divRef.current) : undefined
    isProcessing.current = true // set before early returns so blur can't auto-trash
    try {
      // The root level (null), or a value's first row ("": the value has no
      // place of its own to land beside; your answer of 2026-10-09): the
      // row stays, and rings.
      if (!grandparentBlockId) {
        ringBell()
        return
      }
      if (parentIsCalendarBlock) {
        ringBell()
        return
      } // can't escape a calendar block
      // A configuration row's Shift+Tab the main process refuses: the bell, at the key.
      if (configRow !== null && configMoveRefused(configRow, 'outdent')) {
        ringBell()
        return
      }
      // At the key, from what the window shows (P4): right after its parent,
      // in the list that shows the parent. A wrapper the row leaves empty
      // becomes a clone of its node, read ahead (`unwrapAhead`).
      const grandparentRows = atKeyRow ? shownList(grandparentBlockId) : undefined
      const parentRow = grandparentRows?.find((r) => r.placement.id === parentPlacementId)
      if (grandparentRows !== undefined && parentRow !== undefined) {
        // A wrapper that stands elsewhere too stays as it is when emptied.
        const emptiesWrapper =
          siblings.length === 1 && parseSoleLink(parentRow.block.content) !== null && parentRow.placementCount <= 1 && !wrapperStays(parentRow.placement.id)
        const made =
          outdentEdit(
            { ...item, placement },
            parentRow,
            grandparentRows,
            emptiesWrapper,
            emptiesWrapper ? unwrapAhead(parentRow.placement.id) : undefined,
            hiddenIn,
          ) ?? (emptiesWrapper ? null : viewMove(viewAhead(placement.id, parentRow.placement.parentId), placement))
        const live = divRef.current ? { blockId: item.block.id, content: serializeEditorDOM(divRef.current) } : undefined
        if (made !== null && editAtKey({ label: 'shift-tab', ...made, primaryBlockId: item.block.id, ...(live ? { live } : {}) })) {
          // Same reasoning as handleTab: block remounts under new parent.
          ctx.forcePendingFocus(item.block.id, caretCol)
          return
        }
      }
      // Find where the current parent sits in the grandparent's children list
      // so we can insert this block immediately after it.
      const grandparentChildren = await localDataService.getChildren(grandparentBlockId)
      const parentIdx = grandparentChildren.findIndex((c) => c.block.id === parentBlockId)
      const parentEntry = grandparentChildren[parentIdx]
      const nextAfterParent = grandparentChildren[parentIdx + 1]
      const newPosition = generateKeyBetween(parentEntry?.placement.position ?? null, nextAfterParent?.placement.position ?? null)
      await historyStore.batch(
        'shift-tab',
        async () => {
          await recordMovePlacement(rowKey, parentBlockId, placement.position, grandparentBlockId, newPosition)
          await maybeCollapseWrapper(parentBlockId, parentPlacementId, grandparentBlockId, bump)
        },
        item.block.id,
      )
      // Same reasoning as handleTab: block remounts under new parent.
      ctx.forcePendingFocus(item.block.id, caretCol)
      bump()
    } catch {
      // why: refused by the main process (Template content stays in Template, a
      // definition stays in Properties): the bell.
      ringBell()
    } finally {
      // Same deferred reset as handleTab — see comment there.
      requestAnimationFrame(() => {
        isProcessing.current = false
      })
    }
  }, [
    rowKey,
    item,
    siblings,
    grandparentBlockId,
    parentBlockId,
    parentPlacementId,
    parentIsCalendarBlock,
    ctx,
    bump,
    decoration.structural,
    atKeyRow,
    shownList,
    unwrapAhead,
    wrapperStays,
    viewAhead,
    configRow,
    ringBell,
    divRef,
    isProcessing,
    atLibraryTop,
    hiddenIn,
  ])

  // Keep the ref in sync so handleEnterEmpty always calls the latest handleShiftTab.
  shiftTabRef.current = handleShiftTab

  const { handleMoveUp, handleMoveDown } = useRowMove(props, fromShape, fromStructure)

  const { deleteRendering, confirmDialog: tagDeleteDialog } = useDeleteRendering()
  const handleDeleteBlock = useCallback(async () => {
    // A property value has no placement, and every structural operation
    // below is expressed in placement terms. `decoration.structural` is
    // false for such a row so these are unreachable there; the guard says
    // so to the compiler.
    const placement = item.placement
    if (placement === null) return
    // An anchor, a year or a month stays (#1871): its menu leaves Delete off.
    if (PROTECTED_IDS.has(item.block.id) || decoration.frame === true) return
    if (isProcessing.current) return
    isProcessing.current = true
    try {
      // The stop above takes the caret at its end, as it does when Backspace
      // removes an empty row. Focus alone put it at the start, so the next
      // Backspace merged that row into the one before it.
      const landAbove = landingAbove()
      // A row nothing else holds goes at the key, with its rows where the
      // window shows them all (#1958), and the caret goes up in the key's
      // commit (#1951). An undo shows the text its editor holds, which its
      // list may lag.
      const editor = divRef.current
      if (liveRenderingCount === 1 && trashAtKey('delete-block', editor?.isContentEditable === true ? serializeEditorDOM(editor) : undefined)) {
        landAbove()
        return
      }
      // The main process's way: the caret goes in the frame after its answer.
      const outcome = await deleteRendering({
        blockId: item.block.id,
        content: item.block.content,
        placement: { ...placement, id: rowKey },
        parentBlockId,
        parentPlacementId,
        grandparentBlockId,
      })
      if (outcome === 'deleted') requestAnimationFrame(landAbove)
    } finally {
      isProcessing.current = false
    }
  }, [
    item.block.id,
    item.block.content,
    rowKey,
    item.placement,
    parentBlockId,
    parentPlacementId,
    grandparentBlockId,
    deleteRendering,
    isProcessing,
    landingAbove,
    divRef,
    liveRenderingCount,
    trashAtKey,
    decoration.frame,
  ])

  // "Remove this rendering". On a tree row that detaches the placement or
  // trashes the block; a value row removes the VALUE and leaves the block it
  // points at. Feeds the context menu, Cmd/Ctrl+Backspace in the editor, and
  // the pill's two-step detach — all three were separate spellings of the
  // same intention, and a surface should only have to redefine it once.
  const onDeleteRow = rowGestures?.onDelete ?? handleDeleteBlock

  // Handed to whichever gestures the surface owns, so a wrapper never
  // re-fetches what this row has already loaded. A ref because the editor
  // callbacks below are memoized and would otherwise close over a stale
  // snapshot; it is refreshed during render, before any of them can fire.
  const rowContextRef = useRef<RowContext>({
    children,
    hasChildren,
    collapsed,
    tags,
    content: item.block.content,
    mentionActive: false,
    tagActive: false,
  })

  // A surface that owns a gesture wins; otherwise it means what it means in
  // the tree. Each is spelled once and handed to all three places a row can
  // take keys from — the editor, the pill hook and `PillWidget` — because a
  // value row at rest is a pill, and a pill that skipped the surface's
  // gestures fell through to tree handlers that no-op without a placement.
  // A row that lists its block somewhere other than its place in the tree
  // (a search result, a References entry) and brings no gestures of its
  // own: Enter, a merge, Tab or a move would act on the block's real place,
  // or write a row nothing shows. The search node's results did all four.
  const listingOnly = !decoration.structural && rowGestures === undefined
  const refuseGesture = () => {
    ringBell()
  }
  const gestureEnter = rowGestures?.onEnter
  const onEnterRow = gestureEnter ? (head: string, tail: string) => gestureEnter(head, tail, rowContextRef.current) : handleEnter
  const onMoveUpRow = rowGestures?.onMoveUp ?? handleMoveUp
  const onMoveDownRow = rowGestures?.onMoveDown ?? handleMoveDown
  const gestureShiftEnter = rowGestures?.onShiftEnter
  const onShiftEnterRow = gestureShiftEnter ? () => gestureShiftEnter(rowContextRef.current) : handleShiftEnter
  // On a pill the new child's row mounts a few frames after the key, and the
  // pill keeps the keyboard till then: keys typed meanwhile wait for the
  // child's editor (\`lib/held-keys.ts\`), where they made the pill's row a
  // wrapper around it (TASKS.md, Outliner, 2026-10-18).
  const onPillShiftEnter = useCallback(() => {
    void typeHeldKeysInto(
      (editor) => editor.dataset.blockId !== undefined && editor.dataset.blockId !== item.block.id,
      async () => {
        await onShiftEnterRow()
      },
    )
  }, [onShiftEnterRow, item.block.id])

  return {
    deleteEmptyRow,
    handleBackspaceEmpty,
    handleEnterEmpty,
    handleMergeWithNext,
    handleMergeWithPrev,
    handleShiftTab,
    handleTab,
    listingOnly,
    onDeleteRow,
    onEnterRow,
    onMoveDownRow,
    onMoveUpRow,
    onPillShiftEnter,
    onShiftEnterRow,
    refuseGesture,
    rowContextRef,
    tagDeleteDialog,
  }
}
