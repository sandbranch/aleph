import { useCallback, useEffect, useState } from 'react'
import type { Block } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { useTopicVersion } from '../contexts/DataVersion.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { useShownCheck } from '../lib/shown-check.js'
import { historyScope } from '../lib/history-scope.js'

// A block read ahead of its row's mount (a field's value in the continuous
// calendar's days, `useDayPreload`): a value's row waits for its block, and
// a read ahead lets it show in the day's first frame. Read while the
// block's topic hasn't moved; dropped once a fresh read arrives, or after a
// while unread.
const PRIME_TTL_MS = 30_000

/** Notified by nothing: a hook reading nothing listens to nothing. */
const IDLE_TOPIC = 'block-idle'
// Each with the version of a node's history it was read from (H2): read in
// another, it is another version's (as `useBlockProperties`).
const primed = new Map<string, { block: Block; at: number; version: number; scope: string | null }>()

function primedBlock(id: string, version: number): Block | null {
  const p = primed.get(id)
  if (p === undefined) return null
  if (performance.now() - p.at > PRIME_TTL_MS || p.version !== version || p.scope !== historyScope()) {
    primed.delete(id)
    return null
  }
  return p.block
}

/** A block read ahead at its topic's `version`, for the next `useBlock` of it. */
export function primeBlock(block: Block, version: number): void {
  primed.set(block.id, { block, at: performance.now(), version, scope: historyScope() })
}

/** A block, read ahead and primed if nothing moved it meanwhile. */
export async function preloadBlock(id: string, versionOf: (topic: string) => number): Promise<void> {
  const topic = `block:${id}`
  const at = versionOf(topic)
  const scope = historyScope()
  const block = await localDataService.getBlock(id)
  if (versionOf(topic) === at && historyScope() === scope) primeBlock(block, at)
}

/**
 * A block, read and kept current. `enabled: false` reads nothing: a row its
 * list brought draws its list's copy, which the landing keeps current (EA6).
 */
export function useBlock(id: string, enabled = true) {
  const version = useTopicVersion(enabled ? `block:${id}` : IDLE_TOPIC)
  const [block, setBlock] = useState<Block | null>(() => (enabled ? primedBlock(id, version) : null))
  // The read came back with no block: gone, or not in the past version in view.
  const [missing, setMissing] = useState(false)

  const load = useCallback(() => {
    // An empty id is a caller with no block to read (a page that is no
    // tag's, no day), which asked the main process for one and got an error.
    if (id === '' || !enabled) {
      setBlock(null)
      return
    }
    localDataService.getBlock(id).then((b) => {
      primed.delete(id)
      setBlock(b)
      setMissing(false)
    }).catch(() => {
      setBlock(null)
      setMissing(true)
    })
  }, [id, version, enabled])

  useEffect(() => {
    load()
  }, [load])

  // Asked for another block (a page that opened another node), it takes the
  // one a read ahead primed, in the render that asks: the page lands with it
  // (`usePrefetchPage`). It keeps it as its own, since the primed copy goes
  // when another reader's read answers first (backlog #1943). Without one,
  // the last block stays until the read.
  const ahead = enabled && block?.id !== id ? primedBlock(id, version) : null
  if (ahead !== null) setBlock(ahead)
  const shown = ahead ?? block
  useShownCheck(enabled && shown !== null && shown.id === id ? `the block ${id}` : null, () => localDataService.getBlock(id), shown)
  return { block: shown, reload: load, missing }
}

/**
 * `useBlock` for a page's own node. A switch of view holds its picture of the
 * old one until the node is read (`crossFade`): a tab switch and Back read
 * nothing ahead, and what a page draws by its node's kind (a search node's
 * setup panel) came a frame after the page (backlog #2077).
 */
export function usePageBlock(id: string) {
  const read = useBlock(id)
  useHoldReveal(read.block?.id !== id && !read.missing)
  return read
}
