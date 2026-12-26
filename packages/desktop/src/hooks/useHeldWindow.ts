import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react'
import type { BlockWithPlacement } from '@aleph/shared'
import { ROW_WANTED_EVENT, useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useRowList } from '../contexts/RowsModelContext.js'
import { useSelectionContext } from '../contexts/SelectionContext.js'
import { indexed, indexOf, letGoAfter, letGoAt, NO_HELD, rowAt, type HeldList, type LetGo } from '../lib/held-list.js'
import { entryRowFacts } from '../lib/row-facts.js'
import { HOLD_PAST_VIEW, READ_PAST_VIEW, WINDOW_FROM } from '../lib/row-window.js'
import { entryRowKeys, viewEntries } from '../lib/view-rows.js'
import { useWholeForPrint } from '../lib/print-page.js'
import { RANK, type RowFacts } from '../lib/visible-rows.js'
import type { useBlock } from './useBlock.js'
import type { useChildren } from './useChildren.js'

type Children = ReturnType<typeof useChildren>

/** How long a read around a wanted row waits for a list that changed under it to land, before it asks again (EA10, §4). */
const WANTED_AGAIN_MS = 300

interface HeldArgs {
  items: BlockWithPlacement[]
  hoistedBlockId: string
  hoistStack: string[]
  hoistedBlock: ReturnType<typeof useBlock>['block']
  /** A long list held in part (EA10). */
  partial: boolean
  isTagPage: boolean
  showAddRow: boolean
  held: HeldList
  want: Children['want']
  readAround: Children['readAround']
  heldRef: MutableRefObject<HeldList>
}

/**
 * A long list held in part (EA10), as its window looks it up: the entries are
 * the list's indexes, each the row held there or a gap at a row's height until
 * its window lands; a group's head rides on its first row. A row let go keeps
 * its key, and with it the height the window measured (`letGoAfter`).
 */
function useLookups(held: HeldList) {
  const before = useRef<{ held: HeldList; letGo: readonly LetGo[] }>({ held: NO_HELD, letGo: [] })
  const letGo = useMemo(() => {
    const next = letGoAfter(before.current.held, before.current.letGo, held)
    before.current = { held, letGo: next }
    return next
  }, [held])
  return useMemo(
    () => ({
      count: held.length,
      keyAt: (index: number) => rowAt(held, index)?.placement.id ?? letGoAt(letGo, index) ?? `#${index}`,
      indexOfKey: (key: string) => indexOf(held, key),
      indexOfBlock: (blockId: string) => {
        for (const [index, row] of indexed(held)) if (row.block.id === blockId) return index
        return -1
      },
    }),
    [held, letGo],
  )
}

/**
 * A page's list through its window (docs/plans/split-outliner.md, seam 10;
 * EA10, VZ1): its entries in the view's order, the rows the visible-rows
 * model holds, and for a long list held in part, the rows the scroll reaches
 * and a wanted row's read.
 */
export function useHeldWindow({ items, hoistedBlockId, hoistStack, hoistedBlock, partial, isTagPage, showAddRow, held, want, readAround, heldRef }: HeldArgs) {
  const ctx = useOutlinerContext()
  // The page's rows in the view's order, for the visible-rows model
  // (`lib/visible-rows.ts`); an empty outline's add row is a stop after them.
  const entries = useMemo(() => viewEntries(items), [items])
  // A long page renders its top level through a window (VZ1, stage 3,
  // `RowWindow`): the same entries, the rows around the view mounted. A
  // tag page interleaves its add rows with its entries, and holds a few.
  // A print or a PDF draws the whole page, so the window is open for it and
  // a list held in part reads its rest (`lib/print-page.ts`).
  const printing = useWholeForPrint(partial)
  const windowed = !isTagPage && (partial || (!printing && entries.length >= WINDOW_FROM))
  // On a windowed page, what each entry's row would register, so a
  // selection reaches the rows the window leaves out
  // (docs/plans/select-all-windowed.md).
  const ancestorKey = hoistStack.join('/')
  const entryFacts = useMemo(() => {
    if (!windowed) return null
    const ancestorIds = [...(ancestorKey === '' ? [] : ancestorKey.split('/')), hoistedBlockId]
    const facts = new Map<string, RowFacts>()
    for (const entry of entries) {
      if (entry.kind !== 'row') continue
      facts.set(entry.item.placement.id, entryRowFacts(entry.item, hoistedBlockId, ancestorIds, hoistedBlock?.kind ?? null))
    }
    return facts
  }, [windowed, entries, hoistedBlockId, ancestorKey, hoistedBlock?.kind])
  // A long list held in part reads the rest when a selection of every row
  // asks (EA10, §4), so Select All, and what it does next, reaches them all.
  const fillAll = useMemo(() => (partial ? () => want(0, held.length - 1, [[0, Number.MAX_SAFE_INTEGER]]) : null), [partial, held.length, want])
  useEffect(() => {
    if (printing && partial) void want(0, held.length - 1, [[0, Number.MAX_SAFE_INTEGER]])
  }, [printing, partial, want, held.length])
  useRowList([RANK.children], entryRowKeys(entries, hoistedBlockId), entryFacts, fillAll)
  const addStopKey = `stop:add:${hoistedBlockId}`
  useRowList([RANK.add], showAddRow && !isTagPage && items.length === 0 ? [addStopKey] : [])
  const windowKeys = useMemo(() => entries.map((e) => (e.kind === 'row' ? e.item.placement.id : `group:${e.group.key}`)), [entries])
  const windowBlockIds = useMemo(() => entries.map((e) => (e.kind === 'row' ? e.item.block.id : null)), [entries])
  const lookups = useLookups(held)
  // The rows the scroll reaches are read, a margin past the view, and those
  // far from it and from a pinned row (the caret's, the dragged) let go.
  const pins = ctx.pins
  // While rows are selected, none is let go: the selection acts on them all.
  const { selectedIds } = useSelectionContext()
  const selectingRef = useRef(false)
  selectingRef.current = selectedIds.size > 0
  const onShown = useCallback(
    (first: number, last: number) => {
      if (!partial) return
      const pinned = [...pins.keys()].map((key) => indexOf(heldRef.current, key)).filter((i) => i >= 0)
      const keep: Array<[number, number]> = selectingRef.current
        ? [[0, Number.MAX_SAFE_INTEGER]]
        : [[first - HOLD_PAST_VIEW, last + HOLD_PAST_VIEW], ...pinned.map((i): [number, number] => [i - READ_PAST_VIEW, i + READ_PAST_VIEW])]
      void want(first - READ_PAST_VIEW, last + READ_PAST_VIEW, keep)
    },
    [partial, pins, want, heldRef],
  )

  // A row of a long list no window holds, wanted on screen (a focus after
  // a move, a reveal): the rows around it are read, and the window, which
  // waits for it, scrolls to it once they land (EA10, §4).
  useEffect(() => {
    const container = ctx.containerRef.current
    if (container === null || !partial) return
    const onWanted = (e: Event) => {
      const blockId = (e as CustomEvent<{ blockId?: unknown } | null>).detail?.blockId
      if (typeof blockId !== 'string') return
      // A list that changed while it was read lands on its own; a row still
      // missing after it is read around again, inside the window's wait.
      let tries = 0
      const ask = () => {
        void readAround(blockId).then((found) => {
          if (found === 'moving' && ++tries < 3) setTimeout(ask, WANTED_AGAIN_MS)
        })
      }
      ask()
    }
    container.addEventListener(ROW_WANTED_EVENT, onWanted)
    return () => {
      container.removeEventListener(ROW_WANTED_EVENT, onWanted)
    }
  }, [ctx.containerRef, partial, readAround])

  return { entries, windowed, addStopKey, windowKeys, windowBlockIds, lookups, onShown }
}
