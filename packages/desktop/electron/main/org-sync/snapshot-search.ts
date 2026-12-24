// A search node's search in the phone's snapshot (backlog #1826): one
// sentence of plain words made from its conditions (`searchLine`), which the
// phone shows under the node's title, as the Mac's page shows its panel. Each
// node a condition names is named by its title in the snapshot; one the
// snapshot doesn't hold reads as gone. The stored searches are read in one
// statement a build.

import { searchLine, type GraphSnapshot } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { searchQueryOf } from '../services/search-queries.js'

/** `nodes` with `searchLine` on each search node. */
export function withSearchLines(db: Database, nodes: GraphSnapshot['nodes']): void {
  const searches = Object.entries(nodes).filter(([, node]) => node.kind === 'search')
  if (searches.length === 0) return
  const stored = new Map(db.prepare('SELECT block_id, query_json FROM block_search_queries').raw().all() as Array<[string, string]>)
  const names = { node: (id: string) => (Object.hasOwn(nodes, id) ? (nodes[id]?.title ?? null) : null) }
  for (const [id, node] of searches) node.searchLine = searchLine(searchQueryOf(stored.get(id)), names)
}
