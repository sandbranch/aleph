// The search of a field whose values are nodes (Values · nodes on a Free
// field, docs/plans/one-field-type-for-writing.md; a type of its own,
// Search result, until 2026-11-24, docs/plans/property-types.md).
//
// Such a field's values are the nodes a search finds, and the search is the
// definition's own: its search-node children, read only while Values is
// nodes. Under another choice they are ordinary content, so changing the
// choice and coming back finds them intact. With none, any node is a value.
//
// The tag a new value is given is the first source's first tag clause: one
// source of truth, the query, visible and editable under the definition.
//
// Choosing Nodes writes an empty search under the definition and opens
// its panel, where any search can be built, about tags or not (Miguel's
// answer of 2026-10-13; it used to ask for a tag and write "Nodes tagged X").
// A search with no clauses yet narrows nothing, so any node is a value, as
// with no search at all.

import type { Database } from 'better-sqlite3'
import type { BlockWithPlacement, FilterNode, PrimitiveType, SearchQuery, ValuesMode } from '@aleph/shared'
import { picksNodes, tagFilterParts } from '@aleph/shared'
import type { Ctx } from './context.js'
import { writeDefinitionRow } from './definition-rows.js'
import { getSearchQuery, setSearchQuery } from './search-queries.js'

type TagClause = Extract<FilterNode, { kind: 'tag' }>

const LIVE = 'AND b.id NOT IN (SELECT block_id FROM trash)'

/** The search nodes directly under `parentId`, in order. */
export function searchChildren(db: Database, parentId: string): string[] {
  return db
    .prepare(
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        `WHERE p.parent_id = ? AND b.kind = 'search' ${LIVE} ORDER BY p.position ASC`,
    )
    .pluck()
    .all(parentId) as string[]
}

/** A query's first tag clause, depth first, or null. */
function firstTagClause(node: FilterNode | null | undefined): TagClause | null {
  if (!node) return null
  if (node.kind === 'tag') return node
  if (node.kind === 'all' || node.kind === 'any') {
    for (const child of node.children) {
      const found = firstTagClause(child)
      if (found) return found
    }
  }
  return null
}

/** The first source that asks for a tag, with its query. */
function taggedSource(ctx: Ctx, defId: string): { id: string; query: SearchQuery; clause: TagClause } | null {
  for (const id of searchChildren(ctx.db, defId)) {
    const query = getSearchQuery(ctx, id)
    const clause = firstTagClause(query?.filter)
    if (query && clause) return { id, query, clause }
  }
  return null
}

/** Whether a query asks for anything: an empty group asks for nothing. */
export function hasClauses(filter: FilterNode | null | undefined): boolean {
  if (!filter) return false
  if (filter.kind === 'all' || filter.kind === 'any') return filter.children.some(hasClauses)
  return true
}

/**
 * What a definition reports about its source; nothing unless its values are
 * nodes. A source is a search under it that asks for something.
 */
export function sourceOf(ctx: Ctx, defId: string, type: PrimitiveType, mode: ValuesMode): { hasSource: boolean; sourceTag: string | null } {
  if (!picksNodes(type, mode)) return { hasSource: false, sourceTag: null }
  const hasSource = searchChildren(ctx.db, defId).some(id => hasClauses(getSearchQuery(ctx, id)?.filter))
  const source = hasSource ? taggedSource(ctx, defId) : null
  return { hasSource, sourceTag: source ? (tagFilterParts(source.clause).tags[0] ?? null) : null }
}

/**
 * The search a definition's values come from, written empty under it for its
 * panel to fill. Null when it has a search already: Nodes was chosen
 * before, and coming back finds its searches intact.
 */
export function createSourceSearch(ctx: Ctx, defId: string): BlockWithPlacement | null {
  if (searchChildren(ctx.db, defId).length > 0) return null
  const made = writeDefinitionRow(ctx, defId, '', 'search')
  setSearchQuery(ctx, made.block.id, { filter: null })
  return made
}
