// A property filled from the links in its node's text (backlog #1784,
// docs/plans/fill-from-links.md). An empty property that narrows what it
// accepts is offered the nodes its node's own text links that it accepts,
// and the window draws a mark for each offer. Aleph guesses nothing: the
// mark says a match exists, and nothing is written until it is clicked.
//
// What a property accepts is `nodesTaken`'s test, the one "Set as" on a
// link's menu uses (FD1). Its statements grow with the searches under the
// node's properties, never with the nodes they find.

import type { BlockProperty, FieldOffer, FieldOfferNode } from '@aleph/shared'
import { fieldMayBeOffered, fieldNarrows, plainInline } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { getBlockProperties } from './block-properties.js'
import type { Ctx } from './context.js'
import { extractInlineLinkTargets } from './graph-links.js'
import { nodesTaken } from './nodes-taken.js'
import { stripOrgLinks } from './org-links.js'

/** The nodes among `ids` that exist, with their names as plain text. */
function labelsOf(ctx: Ctx, ids: readonly string[]): Map<string, string> {
  const rows = statement(ctx.db, 'SELECT b.id, b.content FROM json_each(?) j CROSS JOIN blocks b ON b.id = j.value', { raw: true }).all(
    JSON.stringify(ids),
  ) as Array<[string, string]>
  return new Map(rows.map(([id, content]) => [id, plainInline(stripOrgLinks(content)).trim()]))
}

/**
 * The offers of `blockId`'s empty properties: each property you fill that
 * narrows what it accepts, wasn't taken off the node and holds no value,
 * with the nodes the node's own text links that it accepts. The node itself
 * is never one. A property whose search asks by meaning is offered nothing,
 * and since what it takes is unsure, it keeps another from filling at once.
 */
export async function fieldOffers(ctx: Ctx, blockId: string): Promise<FieldOffer[]> {
  const content = statement(ctx.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(blockId) as string | undefined
  if (content === undefined) return []
  const linked = [...new Set(extractInlineLinkTargets(content))].filter((id) => id !== blockId)
  if (linked.length === 0) return []
  // The properties that compete for the matches, filled or empty.
  const narrowing = getBlockProperties(ctx, blockId).filter((p) => p.hidden !== true && p.propertySetBy === null && fieldNarrows(p))
  if (!narrowing.some(fieldMayBeOffered)) return []
  const taken = new Map<BlockProperty, Set<string> | null>()
  for (const p of narrowing) taken.set(p, await nodesTaken(ctx, p, linked, 'unsure'))
  const labels = labelsOf(ctx, linked)
  const out: FieldOffer[] = []
  for (const p of narrowing) {
    const mine = taken.get(p)
    if (!fieldMayBeOffered(p) || p.propertyId === null || mine == null) continue
    const nodes = linked.flatMap((id): FieldOfferNode[] => {
      const label = labels.get(id)
      return mine.has(id) && label !== undefined ? [{ id, label }] : []
    })
    if (nodes.length === 0) continue
    const shared = narrowing.some((o) => {
      if (o === p) return false
      const theirs = taken.get(o)
      return theirs == null || nodes.some((n) => theirs.has(n.id))
    })
    out.push({ propertyId: p.propertyId, nodes, fills: !shared && (p.propertyMulti || nodes.length === 1) })
  }
  return out
}
