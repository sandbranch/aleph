import type { BlockWithPlacement } from './types/block.js'

/**
 * A row a day draws from no block, as its copy reads back once a `drawn` op
 * makes it at `at` (docs/plans/calendar-tags.md, part 3): the drawn row,
 * made then, with no row under it until the same edit makes one.
 */
export function drawnRowMade(row: BlockWithPlacement, at: number): BlockWithPlacement {
  return {
    ...row,
    block: { ...row.block, createdAt: at, updatedAt: at },
    placement: { ...row.placement, createdAt: at },
    ...(row.facts !== undefined ? { facts: { ...row.facts, children: 0, tasks: { done: 0, total: 0 } } } : {}),
  }
}

/**
 * The drawn rows whose copies a row put at `position` in a list makes, out
 * of `drawn`, the rows still drawn in that list, in their order. A row put
 * above a drawn row makes the drawn rows before its place and the one right
 * after it, so the row stays where it was put between them. A row put below
 * every drawn row makes none, and they keep their place above it. The
 * window's gestures follow this rule (`placed` in
 * `desktop/src/services/drawn-edits.ts`), and so do a connection's writes
 * (`desktop/electron/main/services/connection-drawn.ts`, backlog #1833).
 */
export function drawnAroundPlace<T extends { row: BlockWithPlacement }>(drawn: readonly T[], position: string): T[] {
  const next = drawn.findIndex((d) => d.row.placement.position >= position)
  return next === -1 ? [] : drawn.slice(0, next + 1)
}
