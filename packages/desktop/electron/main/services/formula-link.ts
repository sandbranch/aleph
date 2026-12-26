// What a link to a formula says on hover (FX2, docs/plans/fx2-formula-rows.md
// 2.6; backlog #1493): the formula's text and its kept value. Asked as the
// pointer rests on a link, never as a row or a pill mounts. The keeper knows
// its formulas in memory, so a link to any other node runs no statement.

import type { LinkedFormula } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx } from './context.js'

/** The formula `id` is, or null: any other node, and every node where no keeper runs (a past version). */
export function readLinkFormula(ctx: Ctx, id: string): LinkedFormula | null {
  const kept = ctx.formulas?.fact(id)
  if (kept === undefined) return null
  const content = statement(ctx.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | undefined
  return content === undefined ? null : { content, kept }
}
