import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { LayoutGroup, LayoutGroupContext, Reorder, useDragControls } from 'motion/react'
import { FAVORITES_BLOCK_ID, generateKeyBetween, type BlockWithPlacement } from '@aleph/shared'
import { OutlineItem } from './OutlineItem.js'
import { OutlinerShell } from './outliner/OutlinerShell.js'
import { ExpansionDepthBoundary } from '../contexts/ExpansionDepthContext.js'
import { RowList } from '../contexts/RowsModelContext.js'
import { RANK } from '../lib/visible-rows.js'
import { SPRING } from '../lib/motion.js'
import { usePinnedBlocks, useShowPinned } from '../hooks/usePinnedBlocks.js'
import { useRecentNodes } from '../hooks/useRecentNodes.js'
import { SidebarSection } from './SidebarSection.js'
import { useNavigationContext, type JumpVia } from '../contexts/NavigationContext.js'
import { recordMovePlacement } from '../services/history/index.js'

// The sidebar's lists, Pinned and Recent (R4, docs/plans/r4-pinned-rows.md):
// each node a row of the outline's one row primitive (rule §10), in the
// sidebar's dress (`sidebarRow`, which the shell gives every row under it).
// A press on a row's name opens the node as a jump, where it lives, with no
// path (docs/plans/library-out-of-paths.md, §1), with Cmd in a new tab and
// Shift in the side pane; its bullet folds and opens its rows; its menu is
// the node's own. What is open stays open, kept on this Mac by section.

const PINNED_COLLAPSE_KEY = 'aleph:sidebar-pinned-expanded'
const RECENT_COLLAPSE_KEY = 'aleph:sidebar-recent-expanded'

/** A top row's fold, kept as the sidebar kept it before R4. */
function collapseKey(blockId: string) {
  return `sidebar-pinned:${blockId}`
}

// A pin drags to a new place (your item, 2026-09-27, and answer, 2026-11-16):
// pressed anywhere on its row, it follows the pointer along Pinned, held
// inside it, above the others, which move aside on the row spring as it
// passes their middles; let go, it settles into its place on the same
// spring, as a tab does (D73). An open pin moves with its rows, and a press
// on one of those rows drags nothing. The press that drags opens nothing.
const MOVE = { layout: SPRING.row }
const DRAGGING = { zIndex: 1 }

// The pins measure and move as a layout group of their own. Motion measures
// every member of a group when one of them is measured, and an outline
// shell puts its rows in the outline's group (`lib/row-layout-group.ts`), so
// an edit on the page measured the pins too. The rows inside a pin join no
// group, so an edit on the page measures none of them. They travel only when
// a list in the sidebar lands a new order of its own (its pane's topic in
// `contexts/RowTravel.tsx`), as a pinned search sorted by Date edited does
// when a keystroke moves a node to its top (#1910).
const NO_GROUP = {}

/** The chain a row's role reads (a pinned day's), as ids. */
function ancestorIdsOf(item: BlockWithPlacement): string[] {
  return item.ancestors?.map((a) => a.blockId) ?? []
}

/** One top row of a sidebar list. */
function SidebarRow({
  item,
  siblings,
  index,
  onHoist,
}: {
  item: BlockWithPlacement
  siblings: BlockWithPlacement[]
  index: number
  onHoist: (blockId: string) => void
}) {
  const ancestorIds = useMemo(() => ancestorIdsOf(item), [item])
  return (
    <OutlineItem
      item={item}
      parentBlockId={item.placement.parentId ?? ''}
      grandparentBlockId={null}
      siblings={siblings}
      selfIndex={index}
      ancestorIds={ancestorIds}
      onHoist={onHoist}
      collapseKey={collapseKey(item.block.id)}
    />
  )
}

/** Opens a node from a sidebar list, as that list reached it. */
function useJump(via: JumpVia): (blockId: string) => void {
  const { jumpToBlock } = useNavigationContext()
  return useCallback((blockId: string) => { void jumpToBlock(blockId, via) }, [jumpToBlock, via])
}

/** A pin, which drags along Pinned from its own row. */
function PinnedRow({
  item,
  siblings,
  index,
  list,
  onHoist,
  onDragStart,
  onDrop,
}: {
  item: BlockWithPlacement
  siblings: BlockWithPlacement[]
  index: number
  list: RefObject<HTMLDivElement>
  onHoist: (blockId: string) => void
  onDragStart: () => void
  onDrop: (placementId: string) => void
}) {
  const controls = useDragControls()
  // Set by a drag, read by the click its release sends.
  const dragged = useRef(false)
  // Pinned holds a pin only while a press is on it. Held at rest, motion
  // watched Pinned's size and moved each pin to keep its place within it,
  // so a pin opening left the ones below it stuck 18 to 37 px short.
  const [pressed, setPressed] = useState(false)
  return (
    <Reorder.Item
      as="div"
      value={item.placement.id}
      layout="position"
      transition={MOVE}
      dragListener={false}
      dragControls={controls}
      dragConstraints={pressed ? list : false}
      dragElastic={0}
      whileDrag={DRAGGING}
      className="sidebar-pin"
      onPointerDown={(e) => {
        dragged.current = false
        // Its own row drags it; a row under an open pin is that row's.
        if (e.button !== 0 || (e.target instanceof Element && e.target.closest('.outline-item-children') !== null)) return
        setPressed(true)
        window.addEventListener('pointerup', () => { setPressed(false) }, { once: true })
        window.addEventListener('pointercancel', () => { setPressed(false) }, { once: true })
        controls.start(e)
      }}
      onDragStart={() => {
        dragged.current = true
        onDragStart()
      }}
      onDragEnd={() => { onDrop(item.placement.id) }}
      onClickCapture={(e) => {
        if (!dragged.current) return
        dragged.current = false
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <LayoutGroupContext.Provider value={NO_GROUP}>
        <SidebarRow item={item} siblings={siblings} index={index} onHoist={onHoist} />
      </LayoutGroupContext.Provider>
    </Reorder.Item>
  )
}

/** Pinned's rows, in the order a drag holds while it lands. */
function PinnedRows({ items }: { items: BlockWithPlacement[] }) {
  const onHoist = useJump('pin')
  const list = useRef<HTMLDivElement>(null)
  // The pins' order while a drag moves one, by placement, until the read
  // after its move lands it.
  const [held, setHeld] = useState<string[] | null>(null)
  const heldRef = useRef<string[] | null>(null)
  heldRef.current = held
  const dragging = useRef(false)
  useEffect(() => {
    if (!dragging.current) setHeld(null)
  }, [items])
  const byPlacement = useMemo(() => new Map(items.map((i) => [i.placement.id, i])), [items])
  const shown = useMemo(() => {
    if (held === null) return items
    const rows = held.flatMap((id) => {
      const row = byPlacement.get(id)
      return row === undefined ? [] : [row]
    })
    return rows.length === items.length ? rows : items
  }, [held, items, byPlacement])

  // Let go: the pin takes a place between its new neighbours, one undo step.
  const drop = useCallback((placementId: string) => {
    dragging.current = false
    const order = heldRef.current
    const row = byPlacement.get(placementId)
    if (order === null || row === undefined) return
    const at = order.indexOf(placementId)
    const was = items.findIndex((i) => i.placement.id === placementId)
    const before = order[at - 1]
    const after = order[at + 1]
    const stayed = (before === undefined ? was === 0 : items[was - 1]?.placement.id === before) &&
      (after === undefined ? was === items.length - 1 : items[was + 1]?.placement.id === after)
    if (at < 0 || stayed) {
      setHeld(null)
      return
    }
    let position: string
    try {
      position = generateKeyBetween(
        before === undefined ? null : (byPlacement.get(before)?.placement.position ?? null),
        after === undefined ? null : (byPlacement.get(after)?.placement.position ?? null),
      )
    } catch {
      // why: two pins sharing a key leave no place between them: it goes back.
      setHeld(null)
      return
    }
    void recordMovePlacement(placementId, FAVORITES_BLOCK_ID, row.placement.position, FAVORITES_BLOCK_ID, position).catch(() => { setHeld(null) })
  }, [byPlacement, items])

  const keys = useMemo(() => shown.map((i) => i.placement.id), [shown])
  return (
    <>
      <RowList rank={[RANK.children]} keys={keys} />
      <LayoutGroup id="sidebar-pins" inherit={false}>
      <Reorder.Group as="div" axis="y" ref={list} values={keys} onReorder={setHeld} className="sidebar-pins">
        {shown.map((item, index) => (
          <PinnedRow
            key={item.placement.id}
            item={item}
            siblings={shown}
            index={index}
            list={list}
            onHoist={onHoist}
            onDragStart={() => { dragging.current = true }}
            onDrop={drop}
          />
        ))}
      </Reorder.Group>
      </LayoutGroup>
    </>
  )
}

export function SidebarPinnedSection() {
  const { items, loading } = usePinnedBlocks()
  useShowPinned(items, loading)

  if (loading || items.length === 0) return null

  return (
    <SidebarSection id="pinned" title="Pinned">
      <OutlinerShell collapseStorageKey={PINNED_COLLAPSE_KEY} defaultCollapsed sidebar className="outliner sidebar-outline">
        <ExpansionDepthBoundary>
          <PinnedRows items={items} />
        </ExpansionDepthBoundary>
      </OutlinerShell>
    </SidebarSection>
  )
}

/**
 * The sidebar's Recent (TASKS.md, Sidebar, your answers of 2026-10-18): the
 * last nodes opened, the page in view included, the latest first, drawn as
 * Pinned's rows are, and folding as Pinned does. Hidden while empty.
 */
export function SidebarRecentSection({ count }: { count: number }) {
  const items = useRecentNodes(count)
  const onHoist = useJump('recent')
  const keys = useMemo(() => items.map((i) => i.placement.id), [items])
  if (items.length === 0) return null
  return (
    <SidebarSection id="recent" title="Recent">
      <OutlinerShell collapseStorageKey={RECENT_COLLAPSE_KEY} defaultCollapsed sidebar className="outliner sidebar-outline">
        <ExpansionDepthBoundary>
          <RowList rank={[RANK.children]} keys={keys} />
          {items.map((item, index) => (
            <SidebarRow key={item.block.id} item={item} siblings={items} index={index} onHoist={onHoist} />
          ))}
        </ExpansionDepthBoundary>
      </OutlinerShell>
    </SidebarSection>
  )
}
