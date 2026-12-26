// What a search node's setup panel draws from: its query, the fields a
// Property clause offers, and the row each Node clause names. A page reads it
// before it opens (`usePrefetchPage`), so the panel holds its clauses at
// their height in its first frame (backlog #1943). Drawn empty and filled a
// frame later, it grew and pushed the results down.

import { useEffect, useState } from 'react'
import { isThisNode, withBareKeys, type BlockWithPlacement, type PropertyDefinition, type SearchQuery } from '@aleph/shared'
import { PROPERTY_DEFINITIONS_TOPIC } from '../services/data-version-bridge.js'
import { localDataService } from '../services/local-data-service.js'
import { historyScope } from '../lib/history-scope.js'
import { queryToDraft } from '../lib/search-draft.js'
import { useHoldReveal } from '../contexts/RevealGate.js'

/** A panel's query and fields, as one read. */
export interface SearchInputs {
  query: SearchQuery | null
  /** Every property, then every key nodes hold with no definition behind it. */
  fields: PropertyDefinition[]
}

/** `query`, once read, with the fields it names properties by. */
export async function readSearchInputs(query: Promise<SearchQuery | null>): Promise<SearchInputs> {
  const [read, definitions, keys] = await Promise.all([query, localDataService.getPropertyDefinitions(), localDataService.getBareKeys()])
  return { query: read, fields: withBareKeys(definitions, keys) }
}

/** The nodes `query`'s Node clauses name. */
function namedNodes(query: SearchQuery): string[] {
  const { clauses } = queryToDraft(query, () => undefined)
  return [...new Set(clauses.flatMap((c) => (c.kind === 'relation' && c.target !== '' && !isThisNode(c.target) ? [c.target] : [])))]
}

// Read ahead for the panel the page is about to mount, and briefly: the
// panel drops it as it mounts, so an edit of the query is never read over.
// A Node clause's row is read again as its clause mounts, so it needs no drop.
const PRIME_TTL_MS = 2000
const primed = new Map<string, { read: SearchInputs; at: number; version: string }>()
const primedRows = new Map<string, { row: BlockWithPlacement | null; at: number }>()

/** The versions a panel's inputs were read at, in the version of history `scope`. */
function versionOfInputs(blockId: string, versionOf: (topic: string) => number, scope = historyScope()): string {
  return `${versionOf(`search:${blockId}`)}:${versionOf(PROPERTY_DEFINITIONS_TOPIC)}:${scope ?? ''}`
}

/**
 * The panel of the search node `blockId`, read in the scope set as it is
 * asked. What comes back judges the read, then primes it: call the first as
 * the view it is for lands, and the second once it has (History reads a page
 * before it switches to it, backlog #1831).
 */
export async function readSearchPanel(blockId: string, query: SearchQuery, versionOf: (topic: string) => number): Promise<() => () => void> {
  const scope = historyScope()
  const version = versionOfInputs(blockId, versionOf, scope)
  const rows: Array<[string, BlockWithPlacement | null]> = []
  const [inputs] = await Promise.all([
    readSearchInputs(Promise.resolve(query)),
    ...namedNodes(query).map(async (id) => {
      rows.push([id, await localDataService.getBlockRow(id)])
    }),
  ])
  return () => {
    const fresh = versionOfInputs(blockId, versionOf, scope) === version
    return () => {
      for (const [id, row] of rows) primedRows.set(id, { row, at: performance.now() })
      if (fresh) primed.set(blockId, { read: inputs, at: performance.now(), version: versionOfInputs(blockId, versionOf, scope) })
    }
  }
}

/** Reads the panel of the search node `blockId` ahead of its page, unless a write lands meanwhile. */
export async function preloadSearchPanel(blockId: string, query: SearchQuery, versionOf: (topic: string) => number): Promise<void> {
  const settle = await readSearchPanel(blockId, query, versionOf)
  settle()()
}

/** The panel read ahead for `blockId`, or null. */
export function primedSearchPanel(blockId: string, versionOf: (topic: string) => number): SearchInputs | null {
  const p = primed.get(blockId)
  if (p?.version !== versionOfInputs(blockId, versionOf) || performance.now() - p.at > PRIME_TTL_MS) return null
  return p.read
}

/** A mounted panel holds what was read ahead for it. */
export function dropSearchPanel(blockId: string): void {
  primed.delete(blockId)
}

function primedRow(id: string): BlockWithPlacement | null | undefined {
  const p = primedRows.get(id)
  return p === undefined || performance.now() - p.at > PRIME_TTL_MS ? undefined : p.row
}

/**
 * The row of the node a Node clause names: null once it is known to be gone,
 * undefined while unread and for a clause naming no node. Read ahead with its
 * page, it is a row in the panel's first frame.
 */
export function useClauseNodeRow(target: string): BlockWithPlacement | null | undefined {
  const [row, setRow] = useState(() => primedRow(target))
  useEffect(() => {
    if (!target || isThisNode(target)) {
      setRow(undefined)
      return
    }
    let cancelled = false
    void localDataService.getBlockRow(target).then((next) => {
      if (!cancelled) setRow(next)
    })
    return () => {
      cancelled = true
    }
  }, [target])
  // A switch of view, and a row opening around the panel, wait for it.
  useHoldReveal(target !== '' && !isThisNode(target) && row === undefined)
  return row
}
