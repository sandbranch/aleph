import { useCallback, useContext } from 'react'
import type { Block, BlockWithPlacement, SearchQuery } from '@aleph/shared'
import { childrenTopic, DataVersionContext } from '../contexts/DataVersion.js'
import { historyScope } from '../lib/history-scope.js'
import { localDataService } from '../services/local-data-service.js'
import { primeBlock } from './useBlock.js'
import { primeBlockProperties } from './useBlockProperties.js'
import { primeSearchQuery } from './useSearchQuery.js'
import { readSearchAhead, searchRunAt } from './useSearchResults.js'

/** How long a page waits for a search node's results before it opens: a frame is 16 ms, a wait reads as slow from about 100. */
const RESULTS_WAIT_MS = 100

/** The search a prefetched search node runs, or null when the block is no search or a read failed. */
function searchOf(block: PromiseSettledResult<Block>, query: PromiseSettledResult<SearchQuery | null>): SearchQuery | { filter: null } | null {
  if (block.status !== 'fulfilled' || block.value.kind !== 'search' || query.status !== 'fulfilled') return null
  return query.value ?? { filter: null }
}

/**
 * A page's node, children and properties, read before the view opens it and
 * primed, so its title, its outline and its Properties section land with the
 * view: a hoist, a crumb, a jump, a trail's step. A search node's query and
 * results too: its rows are its results, and read after the view opened, its
 * title showed over the rows of the page before (2026-11-11). Returns the
 * children read.
 *
 * A read that a bump overtook primes nothing: its rows may be from before
 * the change. Nor does one a step through a node's history overtook: it read
 * another version (2026-10-18).
 */
export function usePrefetchPage(): (blockId: string, options?: { arrive?: boolean }) => Promise<BlockWithPlacement[] | null> {
  // The context itself: reading versions and priming need no render at every bump.
  const { getVersion, primeChildren, readList } = useContext(DataVersionContext)
  return useCallback(async (blockId: string, options?: { arrive?: boolean }) => {
    const childrenAt = getVersion(childrenTopic(blockId))
    const propertiesAt = getVersion(`properties:${blockId}`)
    const blockAt = getVersion(`block:${blockId}`)
    const searchAt = getVersion(`search:${blockId}`)
    const scopeAt = historyScope()
    const [children, properties, block, query] = await Promise.allSettled([
      // The list's first window, as its page reads it (EA10; EA15b part 5b): a
      // long list read whole here held every row of it in the page. It names
      // the page as the page's own read does, so the main process applies the
      // page's filter to both (U4, drift 5).
      readList(blockId, { within: blockId }),
      localDataService.getBlockProperties(blockId),
      localDataService.getBlock(blockId),
      localDataService.getSearchQuery(blockId),
    ])
    const search = searchOf(block, query)
    // A search node's rows are its results: the page waits for them, up to
    // `RESULTS_WAIT_MS`. A run slower than that (a whole run on the search
    // thread) lets the page open, and its rows land when it answers.
    if (search !== null) {
      await Promise.race([
        readSearchAhead(blockId, search, searchRunAt(searchAt, scopeAt)).catch(() => /* why: a search that fails prefetches no rows; the page opens and runs it itself. */ null),
        new Promise((resolve) => setTimeout(resolve, RESULTS_WAIT_MS)),
      ])
    }
    if (historyScope() !== scopeAt) return children.status === 'fulfilled' ? [...children.value.rows] : null
    if (children.status === 'fulfilled') {
      primeChildren(blockId, children.value, { readAt: childrenAt, ...(options?.arrive === true ? { arrive: true } : {}) })
    }
    if (properties.status === 'fulfilled' && getVersion(`properties:${blockId}`) === propertiesAt) {
      primeBlockProperties(blockId, properties.value)
    }
    if (block.status === 'fulfilled' && getVersion(`block:${blockId}`) === blockAt) primeBlock(block.value, blockAt)
    if (search !== null && getVersion(`search:${blockId}`) === searchAt) primeSearchQuery(blockId, search, searchAt)
    return children.status === 'fulfilled' ? [...children.value.rows] : null
  }, [getVersion, primeChildren, readList])
}
