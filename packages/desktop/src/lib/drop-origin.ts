import { prefersReducedMotion } from './motion.js'

// Where a dropped row starts its travel (U4 item D, design-system motion
// rule 3). At the release, before anything moves, the drag measures how far
// the ghost under the pointer stands from the first dropped row, bullet
// centre to the ghost's dot. The landing that brings the drop stands the
// dropped rows there for the moment motion takes their snapshot
// (`snapshotRowLayouts`, lib/row-layout-group.ts) and puts them back before
// React commits, so each row travels on the row spring from the ghost to
// its slot, in its list or the one it joins, and the rows between spring
// aside as before. Rows dropped together keep their places beside the
// first. A record serves the next landing alone and lives a second at most,
// as lib/hoist-morph.ts holds its origin; under reduced motion none is
// made, and the rows land at once (rule 7). Only a drop that lands at the
// key, in the release's own frame, takes it: one through the main process
// forgets it (useOutlinerDnD's `performDrop`), until
// macedotavares/aleph-backlog#1924 lands every drop in that frame.

const FRESH_MS = 1000

let pending: { container: Element; ids: readonly string[]; dx: number; dy: number; at: number } | null = null

function centreOf(el: Element): { x: number; y: number } {
  const box = el.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

function rowOf(container: Element, placementId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`.outline-item-row[data-placement-id="${CSS.escape(placementId)}"]`)
}

/** At a drop's release: the rows `placementIds` (the first is the ghost's) start their travel from the ghost. */
export function recordDropOrigins(container: Element, placementIds: readonly string[], now = performance.now()): void {
  pending = null
  const first = placementIds[0]
  if (first === undefined || prefersReducedMotion()) return
  const ghost = document.querySelector('.outliner-dnd-ghost-bullet')
  const bullet = rowOf(container, first)?.querySelector('.outline-item-bullet')
  if (!ghost || !bullet) return
  const from = centreOf(bullet)
  const to = centreOf(ghost)
  pending = { container, ids: placementIds, dx: to.x - from.x, dy: to.y - from.y, at: now }
}

/** A drop refused: its rows stay where they are, and no later landing starts from its ghost. */
export function forgetDropOrigins(): void {
  pending = null
}

/**
 * As a landing takes the rows' snapshots: stands each dropped row on the
 * ghost (`translate`, which motion never writes) and returns the items to
 * put back once measured. A row inside another dropped row rides on it.
 */
export function shiftDroppedRows(now = performance.now()): HTMLElement[] {
  const record = pending
  pending = null
  if (record === null || now - record.at > FRESH_MS) return []
  const items = record.ids.flatMap((id) => rowOf(record.container, id)?.closest<HTMLElement>('.outline-item') ?? [])
  const top = items.filter((item) => !items.some((other) => other !== item && other.contains(item)))
  for (const item of top) item.style.translate = `${record.dx}px ${record.dy}px`
  return top
}
