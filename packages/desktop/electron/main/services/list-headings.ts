// A numbered document read by window (docs/plans/numbered-rows.md): its
// headings alone are numbered, so a window that starts far down needs how
// many headings stand before it. A heading is a row with rows under it, as
// its facts count them.

import type { BlockView, BlockWithPlacement } from '@aleph/shared'
import { viewLayout } from '@aleph/shared'
import type { Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { batchChildFacts } from './row-facts.js'

/** Whether a list's rows are headings to count: a numbered document's. */
export function countsHeadings(view: BlockView | null): boolean {
  return view?.numbered === true && viewLayout(view) === 'document'
}

/** The blocks of a list's first `count` rows in your order, ids alone: those ahead of a window, its done and filtered ones left out as the window leaves them. */
export function blocksAhead(ctx: Ctx, parentId: string | null, left: { hideDone?: boolean; shown?: readonly string[] }, count: number): string[] {
  if (count <= 0) return []
  const shown = left.shown === undefined ? null : JSON.stringify(left.shown)
  return statement(
    ctx.db,
    `SELECT p.block_id FROM placements p JOIN blocks b ON b.id = p.block_id
      WHERE p.parent_id IS ? AND (p.block_id NOT IN (SELECT block_id FROM trash) OR ? IN (SELECT block_id FROM trash))
        AND (? = 0 OR b.task_state IS NULL OR b.task_state != 'done')
        AND (? IS NULL OR p.id IN (SELECT value FROM json_each(?)))
      ORDER BY p.position, p.rowid LIMIT ?`,
    { pluck: true },
  ).all(parentId, parentId, left.hideDone === true ? 1 : 0, shown, shown, count) as string[]
}

/** How many of `blocks` have rows under them; under a filtered list, rows it shows (`shownIn`). */
function headingsAmong(ctx: Ctx, blocks: readonly string[], shownIn: ReadonlyMap<string, readonly string[]> | null): number {
  if (shownIn !== null) return blocks.filter((id) => (shownIn.get(id)?.length ?? 0) > 0).length
  const lists = batchChildFacts(ctx, [...new Set(blocks)])
  return blocks.filter((id) => lists.has(id)).length
}

/**
 * Each of a window's rows told how many headings stand before it, again from
 * 0 under a group's head. `before` reads the blocks ahead of the window's
 * first row, in its group. The rows carry their facts already.
 */
export function placeHeadings(
  ctx: Ctx,
  rows: BlockWithPlacement[],
  before: () => readonly string[],
  shownIn: ReadonlyMap<string, readonly string[]> | null = null,
): void {
  if (rows.length === 0) return
  let above = headingsAmong(ctx, before(), shownIn)
  for (const row of rows) {
    if (row.view?.headed === true) above = 0
    row.headingAt = above
    if ((row.facts?.children ?? 0) > 0) above++
  }
}
