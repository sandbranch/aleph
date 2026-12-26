import { useEffect, useState } from 'react'
import type { SearchQuery } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { useTopicVersion } from '../contexts/DataVersion.js'
import { historyScope } from '../lib/history-scope.js'
import { sharedRead, type SharedReads } from '../lib/shared-read.js'

// A node's query read ahead of its page (`usePrefetchPage`), so the page
// opens with its results in the render that shows its title. Read while the
// node's search topic hasn't moved, and briefly.
const PRIME_TTL_MS = 2000
// Each with the version of a node's history it was read from (H2): read in
// another, it is another version's (as `useBlockProperties`).
const primed = new Map<string, { query: SearchQuery; version: number; at: number; scope: string | null }>()

// The reads still waiting for their answers. A node on screen twice, a pin
// in the sidebar that is also a row of the page, reads its query once: the
// second row's read joins the first's at the same version of the node's
// search topic and of its history in view (backlog #1637).
const reading: SharedReads<SearchQuery | null> = new Map()

/** `query`, read for `blockId` at its search topic's `version`, for the next render that asks. */
export function primeSearchQuery(blockId: string, query: SearchQuery, version: number): void {
  primed.set(blockId, { query, version, at: performance.now(), scope: historyScope() })
}

function primedQuery(blockId: string, version: number): SearchQuery | null {
  const p = primed.get(blockId)
  if (p === undefined) return null
  if (p.version !== version || p.scope !== historyScope() || performance.now() - p.at > PRIME_TTL_MS) {
    primed.delete(blockId)
    return null
  }
  return p.query
}

export function useSearchQuery(blockId: string) {
  const topic = `search:${blockId}`
  const version = useTopicVersion(topic)
  const [state, setState] = useState<{ id: string; query: SearchQuery | null; loading: boolean }>(() => {
    const query = blockId ? primedQuery(blockId, version) : null
    return { id: blockId, query, loading: query === null }
  })

  useEffect(() => {
    if (!blockId) {
      setState({ id: blockId, query: null, loading: false })
      return
    }
    let cancelled = false
    setState((s) => ({ ...s, loading: true }))
    sharedRead(reading, `${blockId}\n${version}\n${historyScope() ?? ''}`, () => localDataService.getSearchQuery(blockId)).then(
      (q) => {
        if (cancelled) return
        setState({ id: blockId, query: q ?? { filter: null }, loading: false })
      },
      (e: unknown) => {
        console.error(`[search] reading the query of ${blockId} failed`, e)
        if (cancelled) return
        // The query it showed, if it was this node's: never the node before.
        setState((s) => ({ id: blockId, query: s.id === blockId ? s.query : null, loading: false }))
      },
    )
    return () => {
      cancelled = true
    }
  }, [blockId, version])

  // Asked for another node, the query a read ahead primed, in this render;
  // without one it is unread, and never the node before's.
  if (state.id !== blockId && blockId) {
    const query = primedQuery(blockId, version)
    return { query, loading: query === null }
  }
  return { query: state.query, loading: state.loading }
}
