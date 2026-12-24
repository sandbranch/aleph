// Enter, paste and duplicate: the gestures that make rows.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { useCallback, useLayoutEffect, useRef } from 'react'
import { serializeEditorDOM, setEditorContent } from '../../lib/editor-dom.js'
import {
  OPTIONS_KIND,
  generateKeyBetween,
  newBlockId,
  splitEdit,
  linesEdit,
  pastedOrigins,
  configSplitEdit,
  configSplitRefused,
  slotEdit,
  type Split,
  now,
} from '@aleph/shared'
import { madeUnderKnown } from '../../lib/child-tags.js'
import { editAtKey } from '../../services/outline-edit.js'
import { historyStore, recordSetTaskState } from '../../services/history/index.js'
import { localDataService } from '../../services/local-data-service.js'
import { holdEnterTyping } from '../../lib/enter-hold.js'
import { useRowsClipboard } from '../../hooks/useRowsClipboard.js'
import { contentToVisibleText, joinContent, textToContent } from '../../lib/render-links.js'
import { workspaceFormulaOptions } from '../../lib/formula-text.js'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import type { OutlineItemProps } from './row-shared'
import type { useRowShape } from './useRowShape'
import type { useRowStructure } from './useRowStructure'

export function useRowEnter(props: OutlineItemProps, fromShape: ReturnType<typeof useRowShape>, fromStructure: ReturnType<typeof useRowStructure>) {
  const { item, parentBlockId, selfIndex, siblings } = props
  const { atKeyRow, atLibraryTop, configRow, divRef, effectiveCollapseKey, hasSettingsRows, isProcessing, isTagBlock, listDress, ringBell, taskState } =
    fromShape
  // The open tab's heading makes its first row, open or empty: a row after it would be another tab, out of sight (docs/plans/page-layouts.md).
  const headsTab = listDress === 'tab'
  const ctx = useOutlinerContext()
  const { bump, children, collapsed, ensureExpanded, hasChildren, heldList, hiddenIn, isCollapsedKey, shownList, slotKind, storedChildren } = fromStructure

  // Enter mid-text holds the row's tail (`holdSplitTail`) until the new row
  // is in a list this row renders, its siblings or its children, and cuts
  // the row to its head in that commit, before paint: the tail goes from one
  // row to the next in one frame (docs/plans/u3a-one-commit-edits.md §3).
  const pendingCutRef = useRef<{ newBlockId: string; head: string } | null>(null)
  const applyPendingCut = useCallback(() => {
    const cut = pendingCutRef.current
    pendingCutRef.current = null
    const el = divRef.current
    if (cut !== null && el !== null && serializeEditorDOM(el) !== cut.head) setEditorContent(el, cut.head)
  }, [divRef])
  useLayoutEffect(() => {
    const cut = pendingCutRef.current
    if (cut === null) return
    const id = cut.newBlockId
    if (siblings.some((s) => s.block.id === id) || children.some((c) => c.block.id === id)) applyPendingCut()
  }, [siblings, children, applyPendingCut])

  // A1 + normal Enter: create sibling above (cursor at start) or split block.
  const handleEnter = useCallback(
    // `below`: the new row goes after this one even when the text is empty,
    // as Cmd+Enter leaves a code block (C3).
    async (head: string, tail: string, opts: { below?: boolean } = {}) => {
      // A property value has no placement, and every structural operation
      // below is expressed in placement terms. `decoration.structural` is
      // false for such a row so these are unreachable there; the guard says
      // so to the compiler.
      const placement = item.placement
      if (placement === null) return
      if (atLibraryTop) {
        ringBell()
        return
      }
      // Enter at the start with a selection cut out: the row keeps what
      // followed the selection (`cutsStart`), so its text changes.
      const rowText = divRef.current ? serializeEditorDOM(divRef.current) : item.block.content
      const cutsStart = head === '' && !opts.below && tail !== rowText
      // Enter inside a tag's or a field's name rings and changes nothing
      // (`configSplitRefused`): a name is changed by typing in its row.
      // A selection cut from the start of one rings too: the name changes by typing.
      if (configRow !== null && (configSplitRefused(configRow, head, tail) || cutsStart)) {
        ringBell()
        return
      }
      // A field's own row drawn under its Values setting (its search, its
      // Options) makes no sibling: the row would land in the file after it
      // and be drawn below the settings, the caret jumping past them, as a
      // merge across them would. It rings and changes nothing, from the
      // end, the middle or the start of its text. An option, a child of the
      // Options row, still makes the next option.
      if ((item.block.kind === 'search' || item.block.kind === OPTIONS_KIND) && divRef.current?.closest('.settings-row-children') != null) {
        ringBell()
        return
      }
      // A tag holds its configuration alone (docs/plans/tag-page-config-only.md):
      // Enter at the end of an open tag rings, as at its page's title; at its
      // start it still makes the tag above.
      if (isTagBlock && hasSettingsRows && !collapsed && (head !== '' || opts.below === true)) {
        ringBell()
        return
      }
      if (isProcessing.current) return
      isProcessing.current = true
      // Enter on Fields or Template makes a first row inside, open or
      // closed, empty or not, wherever the caret is, and opens it.
      if (slotKind !== null) {
        // At the key (P4): the empty first row, where the window holds the
        // container's rows and a row made in it takes no tag.
        if (madeUnderKnown(item.block.id) === null) {
          const at = now()
          const madeId = newBlockId(at)
          const made = slotEdit({ ...item, placement }, heldList(item.block.id) ?? null, { blockId: madeId, placementId: crypto.randomUUID(), at }, hiddenIn)
          if (made !== null && editAtKey({ label: 'enter-split', ...made, primaryBlockId: item.block.id })) {
            ensureExpanded(effectiveCollapseKey)
            ctx.requestFocus(madeId)
            isProcessing.current = false
            return
          }
        }
        try {
          let made: string | null = null
          await historyStore.batch(
            'enter-split',
            async () => {
              const created = await localDataService.createBlock(
                '',
                null,
                item.block.id,
                generateKeyBetween(null, storedChildren[0]?.placement.position ?? null),
              )
              made = created.block.id
            },
            item.block.id,
          )
          ensureExpanded(effectiveCollapseKey)
          bump([`children:${item.block.id}`])
          if (made !== null) ctx.requestFocus(made)
        } finally {
          isProcessing.current = false
        }
        return
      }
      // Enter on a task makes another task (O8, user 2026-09-26): the new
      // row gets an unticked box, in the same undo step.
      const carryTask = async (newBlockId: string) => {
        if (taskState !== null) await recordSetTaskState(newBlockId, null, 'todo')
      }
      // Text typed before the caret reaches the new row goes there.
      const hold = divRef.current ? holdEnterTyping(divRef.current) : null
      let landed = false as boolean
      const landIn = (newBlockId: string, col?: number) => {
        ctx.requestFocus(newBlockId, col)
        hold?.landIn(newBlockId)
        landed = true
      }
      // At the key, from what the window shows (P4): the new row, with ids
      // and a time made here, and the row cut to its head, with what the
      // block it goes under gives it, as read ahead (`lib/child-tags.ts`).
      if ((atKeyRow || configRow !== null) && !opts.below) {
        const where = head === '' && !headsTab ? 'above' : (hasChildren || headsTab) && !collapsed ? 'first' : 'after'
        const under = where === 'first' ? item.block.id : parentBlockId
        const takes = under === null ? undefined : madeUnderKnown(under)
        const madePlacementId = crypto.randomUUID()
        // A row a tag's Template gives rows to shows them where it opens as
        // it's made: the main process's way, which reads them.
        if (under !== null && takes !== undefined && (takes === null || takes.facts.children === 0 || isCollapsedKey(madePlacementId))) {
          const at = now()
          const madeId = newBlockId(at)
          const split: Split = {
            row: { ...item, placement },
            list: siblings,
            children: where === 'first' ? (shownList(item.block.id) ?? null) : null,
            head,
            tail,
            before: divRef.current ? serializeEditorDOM(divRef.current) : item.block.content,
            where,
            made: { blockId: madeId, placementId: madePlacementId, at },
            task: taskState !== null ? 'todo' : null,
            hidden: hiddenIn,
            under: takes,
          }
          const made = configRow === null ? splitEdit(split) : configSplitEdit(configRow, split)
          // A tail was on screen a moment ago, in this row: its new row shows
          // it at once, with no fade (lib/row-presence.ts).
          if (
            made !== null &&
            editAtKey({ label: 'enter-split', ...made, primaryBlockId: item.block.id, ...(tail !== '' && where !== 'above' ? { still: [madeId] } : {}) })
          ) {
            // The row keeps its tail until the list shows the new row, and
            // drops it in that commit (the layout effect below).
            if (where !== 'above') pendingCutRef.current = { newBlockId: madeId, head }
            else if (cutsStart) pendingCutRef.current = { newBlockId: madeId, head: tail }
            // The caret goes to the start of the new row (SPEC §11.3).
            landIn(madeId, where === 'above' ? undefined : 0)
            isProcessing.current = false
            return
          }
        }
      }
      try {
        await historyStore.batch(
          'enter-split',
          async () => {
            // A1: cursor was at position 0 — create empty sibling above and
            // focus it. This is the same intent regardless of row kind: the
            // user pressed Enter to start typing somewhere new, so the caret
            // moves to the new (empty) row. On regular rows the prior
            // "cursor stays" behavior left the caret stranded at position 0
            // of the unchanged row with no visible indication that a new
            // row appeared above.
            if (head === '' && !opts.below && !headsTab) {
              const prevSibling = siblings[selfIndex - 1]
              const created = await localDataService.createBlock(
                '',
                null,
                parentBlockId,
                generateKeyBetween(prevSibling?.placement.position ?? null, placement.position),
                // The window may hold this row without its previous sibling (backlog #1945).
                prevSibling === undefined ? { before: placement.position } : undefined,
              )
              await carryTask(created.block.id)
              // A selection from the start was cut out: the row keeps its tail.
              if (cutsStart) {
                await localDataService.updateBlock(item.block.id, tail, null)
                pendingCutRef.current = { newBlockId: created.block.id, head: tail }
              }
              bump()
              landIn(created.block.id)
              return
            }

            // Save head to current block (DOM was already updated by useBlockEditor).
            if (head !== item.block.content) {
              await localDataService.updateBlock(item.block.id, head, null)
            }

            let newItem
            if ((hasChildren || headsTab) && !collapsed) {
              // Block has visible children, or heads the open tab. Insert as the new first child so the
              // cursor lands on the row immediately below the current block.
              const firstChildPos = children[0]?.placement.position ?? null
              newItem = await localDataService.createBlock(tail, null, item.block.id, generateKeyBetween(null, firstChildPos))
            } else {
              // No visible children — create as sibling after this block.
              // The window may hold this row without its next sibling: the main
              // process then picks the key between the two (backlog #1945).
              const nextSibling = siblings[selfIndex + 1]
              newItem = await localDataService.createBlock(
                tail,
                null,
                parentBlockId,
                generateKeyBetween(placement.position, nextSibling?.placement.position ?? null),
                nextSibling === undefined ? { after: placement.position } : undefined,
              )
            }
            await carryTask(newItem.block.id)
            // The row keeps its tail until the list shows the new row, and
            // drops it in that commit (the layout effect below).
            pendingCutRef.current = { newBlockId: newItem.block.id, head }
            // The caret goes to the start of the new row, before the text that
            // moved into it (SPEC §11.3).
            landIn(newItem.block.id, 0)
            // A tail was on screen a moment ago, in this row: its new row
            // shows it at once, with no fade (lib/row-presence.ts).
            bump(undefined, undefined, tail !== '' ? { still: [newItem.block.id] } : undefined)
          },
          item.block.id,
        )
      } finally {
        if (!landed) hold?.release()
        isProcessing.current = false
      }
    },
    [
      hasChildren,
      headsTab,
      collapsed,
      children,
      parentBlockId,
      ctx,
      bump,
      siblings,
      selfIndex,
      taskState,
      isTagBlock,
      hasSettingsRows,
      slotKind,
      storedChildren,
      ensureExpanded,
      effectiveCollapseKey,
      item,
      atKeyRow,
      shownList,
      configRow,
      heldList,
      ringBell,
      isCollapsedKey,
      divRef,
      isProcessing,
      atLibraryTop,
      hiddenIn,
    ],
  )

  // A paste of rows, and Duplicate (docs/plans/rows-on-the-clipboard.md):
  // whole rows beside this one, its text as it is. After a paste the caret
  // goes to the end of the last row made; after a Duplicate, to the copy,
  // where it stood in this row.
  const rowsClipboard = useRowsClipboard()
  const handleRowsPaste = useCallback(
    async ({ payload, text, asClones, at }: { payload: string | null; text: string; asClones: boolean; at: 'before' | 'after' | 'replace' }) => {
      const placement = item.placement
      if (placement === null) return false
      const result = await rowsClipboard.paste({ target: { kind: at, placementId: placement.id }, payload, text, asClones }, atKeyRow)
      if (result === null || result.rows.length === 0) {
        ringBell()
        return false
      }
      if (result.refused > 0) ringBell()
      if (result.lastBlockId !== null) ctx.requestFocus(result.lastBlockId)
      return true
    },
    [item.placement, rowsClipboard, ctx, atKeyRow, ringBell],
  )
  const handleDuplicate = useCallback(
    async (caret: number) => {
      const placement = item.placement
      if (placement === null) return
      const result = await rowsClipboard.duplicate([{ placementId: placement.id, blockId: item.block.id }], atKeyRow)
      const copy = result?.rows[0]
      if (copy === undefined) {
        ringBell()
        return
      }
      ctx.requestFocus(copy.blockId, caret)
    },
    [item.placement, item.block.id, rowsClipboard, ctx, atKeyRow, ringBell],
  )

  // Multi-line paste: the editor has split the current block at the cursor
  // (head/tail) and already updated the DOM to show `head + lines[0]`. We
  // persist that change and create siblings for the remaining lines, with
  // `tail` appended to the last new sibling. Cursor lands at the end of
  // the last new block.
  const handleMultiLinePaste = useCallback(
    async ({ head, tail, lines, before }: { head: string; tail: string; lines: string[]; before: string }) => {
      // A property value has no placement, and every structural operation
      // below is expressed in placement terms. `decoration.structural` is
      // false for such a row so these are unreachable there; the guard says
      // so to the compiler.
      const placement = item.placement
      if (placement === null) return
      if (atLibraryTop) {
        ringBell()
        return
      }
      if (isProcessing.current) return
      if (lines.length < 2) return
      // At the key, from what the window shows (P4): the row's head and first
      // line, and a row for each other line after it, the last holding the
      // tail, with what the row's parent gives a new row, as read ahead.
      const contents = lines.slice(1).map((line) => textToContent(line, workspaceFormulaOptions()))
      contents[contents.length - 1] = joinContent(contents[contents.length - 1] ?? '', tail)
      const takes = parentBlockId === null ? undefined : madeUnderKnown(parentBlockId)
      const ids = contents.map(() => ({ blockId: '', placementId: crypto.randomUUID() }))
      // Rows a tag's Template gives rows to, open as they're made: the main process's way.
      if (
        atKeyRow &&
        parentBlockId !== null &&
        takes !== undefined &&
        (takes === null || takes.facts.children === 0 || ids.every((m) => isCollapsedKey(m.placementId)))
      ) {
        const at = now()
        for (const m of ids) m.blockId = newBlockId(at)
        const made = linesEdit({
          row: { ...item, placement },
          list: siblings,
          content: joinContent(head, textToContent(lines[0] ?? '', workspaceFormulaOptions())),
          before,
          contents,
          made: ids,
          at,
          hidden: hiddenIn,
          under: takes,
          // Text from outside Aleph: a row it alone wrote is marked pasted (F6).
          pasted: { tail },
        })
        const last = made?.edit.ops.at(-1)
        // The editor rewrote the row before the key's step: the step is told
        // where the caret stood, where the paste went in, after the head.
        if (
          made !== null &&
          last?.kind === 'create' &&
          editAtKey({ label: 'paste-multi-line', ...made, primaryBlockId: item.block.id, caretBefore: contentToVisibleText(head).length })
        ) {
          // The caret goes to the end of the last row made.
          ctx.requestFocus(last.blockId)
          return
        }
      }
      isProcessing.current = true
      try {
        // The editor rewrote the row before this step opened, so the step is
        // told where the caret stood: where the paste went in, after the head.
        await historyStore.batch(
          'paste-multi-line',
          async () => {
            // A row the paste alone wrote is marked pasted (F6), as at the key.
            const marks = pastedOrigins(before, tail, lines.length - 1)
            // Save the new content for the current block.
            // Joined as pieces, and the pasted lines read as typed text: a
            // code span at a seam stays code, backticks make code (C2).
            const newCurrentContent = joinContent(head, textToContent(lines[0] ?? '', workspaceFormulaOptions()))
            if (newCurrentContent !== item.block.content) {
              const origin = marks.row ? { origin: { before: item.facts?.origin ?? null, after: 'pasted' } } : {}
              await localDataService.updateBlock(item.block.id, newCurrentContent, null, origin)
            }

            // Build the list of sibling contents for lines[1..N-1], with tail
            // appended to the last entry.
            const siblingContents = lines.slice(1).map((line) => textToContent(line, workspaceFormulaOptions()))
            const lastIdx = siblingContents.length - 1
            siblingContents[lastIdx] = joinContent(siblingContents[lastIdx] ?? '', tail)

            // Walk monotonically through the position space — start between the
            // current block and its next sibling, and after each insert pin the
            // lower bound to the freshly-generated key so subsequent generations
            // don't collide.
            const nextSibling = siblings[selfIndex + 1]
            const upperBound = nextSibling?.placement.position ?? null
            let lowerBound: string = placement.position
            let lastNewItemId: string | null = null
            for (const [i, lineContent] of siblingContents.entries()) {
              const pos = generateKeyBetween(lowerBound, upperBound)
              // No next sibling in the window: the main process picks each key between the
              // row made before and the real next sibling (backlog #1945).
              const created = await localDataService.createBlock(lineContent, null, parentBlockId, pos, {
                ...(marks.made[i] === true ? { origin: 'pasted' } : {}),
                ...(nextSibling === undefined ? { after: lowerBound } : {}),
              })
              lastNewItemId = created.block.id
              lowerBound = created.placement.position
            }

            if (lastNewItemId) ctx.requestFocus(lastNewItemId)
            bump()
          },
          item.block.id,
          contentToVisibleText(head).length,
        )
      } finally {
        isProcessing.current = false
      }
    },
    [item, parentBlockId, ctx, bump, siblings, selfIndex, atKeyRow, ringBell, isCollapsedKey, isProcessing, atLibraryTop, hiddenIn],
  )

  return { applyPendingCut, handleDuplicate, handleEnter, handleMultiLinePaste, handleRowsPaste }
}
