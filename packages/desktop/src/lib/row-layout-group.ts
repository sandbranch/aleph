import { createContext, type Context, type ContextType } from 'react'
import type { LayoutGroupContext } from 'motion/react'
import { shiftDroppedRows } from './drop-origin.js'

// The outline's rows share one motion layout group, which the shell provides
// through `LayoutGroupContext`, so an edit can take every row's layout
// snapshot before React commits it (`snapshotRowLayouts`, called by the
// bump that travels, `contexts/DataVersion.tsx`).
//
// Why: a row that moves keeps its `layoutId` and morphs from where it was.
// Left to itself, motion measures a row as it unmounts, and React removes
// deleted siblings one at a time, so the second of two rows Tab moved
// together measured itself after the first was gone, one row too high, and
// started its morph over its neighbour (your "dois filhos" jump,
// 2026-10-10). motion's own `LayoutGroup` snapshots every member on any
// member's unmount, a scroll of a windowed page included, and re-renders
// every member when a collapse ends (`forceRender`); this group does
// neither. It only keeps the rows, and measures them when asked.
//
// A row that leaves in a commit that took no snapshot is measured not at
// all (`remove`). That commit moved nothing (a navigation, a list arriving,
// a filter, a window's scroll), so nothing travels from the row, and its
// own measure came between React's removals, each laying the page out
// again: a pinned page of 30 to 50 rows froze the window 130 to 350 ms
// after its title showed, the old rows on screen under it (2026-11-11).

type Group = NonNullable<ContextType<typeof LayoutGroupContext>['group']>
type ProjectionNode = Parameters<Group['add']>[0]

const nodes = new Set<ProjectionNode>()

/** Every mounted row (and section) with a layout animation takes its snapshot now, before the DOM changes. */
export function snapshotRowLayouts(): void {
  // A drop's rows stand on its ghost while they are measured, so their
  // travel starts there (lib/drop-origin.ts, U4 item D).
  const onGhost = shiftDroppedRows()
  for (const node of nodes) {
    if (!node.isLayoutDirty) node.willUpdate(false)
  }
  for (const item of onGhost) item.style.translate = ''
}

const rowLayoutGroup: Group = {
  add: (node) => { nodes.add(node) },
  // motion calls this as the row unmounts, before the row's own unmount,
  // which measures a row with a `layoutId` unless it holds a snapshot: a
  // row with none takes it as measured, so it measures nothing.
  remove: (node) => {
    nodes.delete(node)
    if (!node.isLayoutDirty) node.isLayoutDirty = true
  },
  dirty: snapshotRowLayouts,
}

/** The value the shell provides: the group, and no `forceRender`, which `AnimatePresence` would call at every collapse's end. */
const ROW_LAYOUT_GROUP: ContextType<typeof LayoutGroupContext> = { group: rowLayoutGroup }

/**
 * The side pane's rows (W3): the same group, so an edit still measures every
 * row in both panes before it commits, with layout ids of their own. A row's
 * `layoutId` is its placement's key, the same in both panes, so a row dropped
 * from the pane into the page morphed from where it stood in the pane; the
 * caret, landing in it while it stood out there, scrolled the page sideways,
 * title and breadcrumbs with it (2026-10-14).
 */
export const SIDE_ROW_LAYOUT_GROUP: ContextType<typeof LayoutGroupContext> = { group: rowLayoutGroup, id: 'side-pane' }

/**
 * The side pane's Map tab (side-pane-tabs): a group of its own beside the
 * Page tab's. Every tab stays mounted, so a node open in both has the same
 * row `layoutId`s, and motion shares an element between two mounted members
 * of one id space, as it did between the panes on 2026-10-14.
 */
export const SIDE_MAP_ROW_LAYOUT_GROUP: ContextType<typeof LayoutGroupContext> = { group: rowLayoutGroup, id: 'side-map' }

/** Which of the two a shell provides to its rows: the side pane sets it. */
type RowLayout = ContextType<typeof LayoutGroupContext>

export const RowLayoutScope: Context<RowLayout> = createContext<RowLayout>(ROW_LAYOUT_GROUP)

/**
 * A search page's result and the rows under it: the same group, with layout
 * ids of their own, named for the result inside the scope around it (`outer`,
 * the side pane's or none).
 *
 * Why: a result shows a block at its own placement, so a row's `layoutId`
 * (its placement's key) was the same on a result and on that block's row
 * under its parent, when the parent is a result too and stands open. motion
 * took the two for one element: closing the parent took its rows away, and
 * the block's own result, made the element's lead, flew down from where the
 * row under the parent had been (your Edited today, 2026-11-16). Inside a
 * search row its results take no `layoutId` at all; a page of results keeps
 * the slide of a row Tab moves under a result.
 */
export function resultLayoutScope(outer: RowLayout, resultKey: string): RowLayout {
  const id = outer.id === undefined ? `result:${resultKey}` : `${outer.id}-result:${resultKey}`
  return { group: rowLayoutGroup, id }
}
