// The search's "Made at" a place (docs/plans/where-made.md, `search.ts`):
// written there, or at any place part of it. Its walk passes through a place
// in the Trash, as a note's own line does (`placeChain` in places.ts), so what
// was made at a place you removed is found under the places above it
// (docs/plans/your-places-once.md). "Part of" ends its branch at a trashed
// block, so this walk is its own.

import { holderPartOfSql } from './tag-field-settings.js'

/** A holder the walk takes: a block out of the Trash, or a place wherever it is. */
const HOLDER_SQL = '(bp.block_id NOT IN (SELECT block_id FROM trash) OR bp.block_id IN (SELECT id FROM blocks WHERE geo IS NOT NULL))'

/**
 * A block `b` made at the bound place or at a part of it, through at most
 * `depth` part-of links, or any number when it is unset. Without a depth the
 * walk holds ids alone, and UNION drops a repeat, so a cycle ends; with one,
 * the depth does. Binds two `?`.
 */
export function madeAtSql(target: string, params: string[], depth?: number): string {
  params.push(target, target)
  // A number, so it can sit in the text; anything else is the whole chain.
  const levels = typeof depth === 'number' && depth >= 1 ? Math.floor(depth) : null
  const step = (from: string, extra: string): string =>
    `SELECT bp.block_id${extra} FROM ${from} JOIN block_properties bp ON bp.id = bpv.property_id ` +
    `JOIN property_definitions pd ON pd.id = bp.property_id WHERE ${holderPartOfSql('bp.block_id', 'pd')} AND ${HOLDER_SQL}`
  const walk =
    levels === null
      ? `parts(id) AS (${step('block_property_values bpv', '')} AND bpv.ref_block_id = ? ` +
        `UNION ${step('parts JOIN block_property_values bpv ON bpv.ref_block_id = parts.id', '')})`
      : `parts(id, level) AS (${step('block_property_values bpv', ', 1')} AND bpv.ref_block_id = ? ` +
        `UNION ${step('parts JOIN block_property_values bpv ON bpv.ref_block_id = parts.id', ', parts.level + 1')} AND parts.level < ${levels})`
  return `(b.made_at = ? OR b.made_at IN (WITH RECURSIVE ${walk} SELECT id FROM parts))`
}
