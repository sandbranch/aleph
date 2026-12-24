// A search node's query as the index keeps it, one JSON row a node in
// `block_search_queries`, read and written. A leaf beside search.ts: it
// imports only the shared types and the context, so a module that reads a
// query stays out of search.ts's import loops
// (docs/plans/open-services-loop.md, Cut D).

import { meaningUnderNot, searchQueryProblem, type SearchQuery, now as clockNow } from '@aleph/shared'
import { AppError, type Ctx } from './context.js'

/** What a node's stored search reads as when it can't run. */
const UNREADABLE: SearchQuery = { filter: null, unreadable: true }

/**
 * A node's stored search as its panel reads it: null when it has none, and
 * `UNREADABLE` when its line is no JSON or a clause of it can't run, an edit
 * outside Aleph's doing (#1477). The row stays as it was, and so does the
 * line in the file, until the search is edited.
 */
export function readSearchQuery(ctx: Ctx, blockId: string): SearchQuery | null {
  return searchQueryOf(ctx.db.prepare('SELECT query_json FROM block_search_queries WHERE block_id = ?').pluck().get(blockId) as string | undefined)
}

/** A stored search's line as `readSearchQuery` reads it: null for none, `UNREADABLE` for one that can't run. */
export function searchQueryOf(json: string | undefined): SearchQuery | null {
  if (json === undefined) return null
  let query: unknown
  try {
    query = JSON.parse(json)
  } catch {
    // why: a line that is no JSON is a search that can't run; the check below says so.
    return UNREADABLE
  }
  return searchQueryProblem(query) === null ? (query as SearchQuery) : UNREADABLE
}

/** A node's stored search, to run: null when it has none or can't run (`readSearchQuery`). */
export function getSearchQuery(ctx: Ctx, blockId: string): SearchQuery | null {
  const query = readSearchQuery(ctx, blockId)
  return query?.unreadable === true ? null : query
}

export function setSearchQuery(ctx: Ctx, blockId: string, query: SearchQuery): void {
  if (query.filter !== null && query.filter !== undefined && meaningUnderNot(query.filter)) {
    // Decided with S4: "far in meaning" has no edge a user could predict.
    throw AppError.invalidInput('a meaning clause cannot sit under Not')
  }
  const now = clockNow()
  let json: string
  try {
    // The reader's mark of a search it couldn't read is never written.
    json = JSON.stringify({ ...query, unreadable: undefined })
  } catch (e) {
    throw AppError.invalidInput(`invalid search query: ${String(e)}`)
  }
  // A template copy follows its source's query while nobody edits it, as
  // its text does (FD2, docs/plans/fields.md): the copies holding the old
  // query, or none yet.
  const before = ctx.db.prepare('SELECT query_json FROM block_search_queries WHERE block_id = ?').pluck().get(blockId) as string | undefined
  ctx.db
    .prepare(
      'INSERT OR REPLACE INTO block_search_queries (block_id, query_json, updated_at) ' +
        "SELECT b.id, ?, ? FROM blocks b WHERE b.template_source_id = ? AND b.kind = 'search' " +
        'AND b.id NOT IN (SELECT block_id FROM trash) ' +
        'AND (NOT EXISTS (SELECT 1 FROM block_search_queries q WHERE q.block_id = b.id) ' +
        '  OR (SELECT q.query_json FROM block_search_queries q WHERE q.block_id = b.id) IS ?)',
    )
    .run(json, now, blockId, before ?? null)
  ctx.db
    .prepare(
      'INSERT INTO block_search_queries (block_id, query_json, updated_at) ' +
        'VALUES (?, ?, ?) ' +
        'ON CONFLICT(block_id) DO UPDATE SET query_json = excluded.query_json, updated_at = excluded.updated_at',
    )
    .run(blockId, json, now)
  // Also bump the block's updated_at so the org flush picks it up.
  ctx.db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(now, blockId)
  ctx.requestOrgSync()
}
