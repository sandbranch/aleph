// What a property accepts of some nodes: one test for "Set as" on a link's
// menu (FD1, ./field-mentions.ts) and for the offers an empty property shows
// (backlog #1784, ./field-offers.ts), so the two never disagree, and both
// read the property as its cell lists it (`src/lib/property-options.ts`).
//
// A field whose values are nodes takes those its searches find. Each search
// is asked of the given nodes alone, "this node" read from where it sits, so
// a search's limit cuts nothing here: a node past its 200th result is still
// one it finds. A field with fixed options takes its options. Options hold
// values, so a search placed among them adds none, as in the cell.

import type { BlockProperty, SearchQuery } from '@aleph/shared'
import { OPTIONS_KIND, effectiveValuesMode, holdsMeaningClause, picksNodes } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx } from './context.js'
import { liveAmong } from './library-filing.js'
import { hasClauses, searchChildren } from './node-sources.js'
import { compileQuery, executeSearchQuery, retestBlocks, searchNodeAndAbove } from './search.js'
import { thisNodesOf } from './search-here.js'
import { getSearchQuery } from './search-queries.js'

const LIVE_CHILDREN =
  'SELECT p.block_id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
  'WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position'

/** A field's options, as its cell resolves them: each child of its Options, or a group's children; a search among them, nothing. */
function optionIds(ctx: Ctx, defId: string): Set<string> {
  const container = statement(
    ctx.db,
    'SELECT c.id FROM placements cp JOIN blocks c ON c.id = cp.block_id ' +
      'WHERE cp.parent_id = ? AND c.kind = ? AND c.id NOT IN (SELECT block_id FROM trash) ORDER BY cp.position LIMIT 1',
    { pluck: true },
  ).get(defId, OPTIONS_KIND) as string | undefined
  const out = new Set<string>()
  if (container === undefined) return out
  const children = (id: string) => statement(ctx.db, LIVE_CHILDREN, { pluck: true }).all(id) as string[]
  const isSearch = statement(ctx.db, "SELECT 1 FROM blocks WHERE id = ? AND kind = 'search'", { pluck: true })
  for (const child of children(container)) {
    if (isSearch.get(child) !== undefined) continue
    const under = children(child)
    if (under.length === 0) out.add(child)
    else for (const leaf of under) out.add(leaf)
  }
  return out
}

/** The searches a field whose values are nodes takes them from, those that ask for something. */
function askingSources(ctx: Ctx, defId: string): Array<{ id: string; query: SearchQuery }> {
  return searchChildren(ctx.db, defId).flatMap((id) => {
    const query = getSearchQuery(ctx, id)
    return query !== null && hasClauses(query.filter) ? [{ id, query }] : []
  })
}

/** Which of `ids` one search finds, asked of them alone, those the outline can't reach left out. */
async function foundBy(ctx: Ctx, id: string, query: SearchQuery, ids: readonly string[]): Promise<string[]> {
  const compiled = await compileQuery(ctx, thisNodesOf(ctx, id, query).filter)
  if (compiled === null) return []
  // A search never lists itself or the blocks above it (`matchBlocks`).
  const above = searchNodeAndAbove(ctx, id)
  const hits = retestBlocks(
    ctx,
    compiled,
    ids.filter((n) => !above.has(n)),
  ).map((m) => m.id)
  return [...liveAmong(ctx.db, hits)]
}

/** Which of `ids` a search by meaning finds, run whole with its limit. */
async function foundWhole(ctx: Ctx, id: string, query: SearchQuery, ids: readonly string[]): Promise<string[]> {
  const wanted = new Set(ids)
  return (await executeSearchQuery(ctx, id, query)).flatMap((r) => (wanted.has(r.block.id) ? [r.block.id] : []))
}

/**
 * Which of `ids` the field accepts as values. A field whose values are nodes
 * with no search that asks for something takes any of them. A search that
 * asks by meaning is no exact test: `byMeaning: 'run'` runs it whole, as
 * "Set as" always has, and `'unsure'` answers null for the field.
 */
export async function nodesTaken(ctx: Ctx, field: BlockProperty, ids: readonly string[], byMeaning: 'run' | 'unsure'): Promise<Set<string> | null> {
  const defId = field.propertyId
  if (defId === null || ids.length === 0) return new Set()
  if (!picksNodes(field.propertyType, field.propertyValuesMode)) {
    if (effectiveValuesMode(field.propertyType, field.propertyValuesMode) !== 'fixed') return new Set()
    const options = optionIds(ctx, defId)
    return new Set(ids.filter((id) => options.has(id)))
  }
  const asking = askingSources(ctx, defId)
  if (asking.length === 0) return new Set(ids)
  const byMeaningAsked = asking.some(({ query }) => query.filter != null && holdsMeaningClause(query.filter))
  if (byMeaningAsked && byMeaning === 'unsure') return null
  const out = new Set<string>()
  for (const { id, query } of asking) {
    const left = ids.filter((n) => !out.has(n))
    const exact = query.filter == null || !holdsMeaningClause(query.filter)
    for (const n of exact ? await foundBy(ctx, id, query, left) : await foundWhole(ctx, id, query, left)) out.add(n)
  }
  return out
}
