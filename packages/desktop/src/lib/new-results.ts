// New since you last looked (backlog #132, docs/plans/new-since-you-looked.md):
// a search node's results that weren't among them when its last look ended
// take a light mark. A look is the time its results are on screen, on its
// page or under its open row; the ids at the end of each look are kept in
// this computer's local storage, per node, out of the workspace's files.

/** Past this many results nothing is kept, and nothing is marked. */
import { now as clockNow } from '@aleph/shared/clock'

export const MOST_SEEN = 5000

const keyOf = (nodeId: string) => `aleph:search-seen:${nodeId}`

interface Look {
  /** The results when the last look ended; null when there was none to measure from. */
  seen: ReadonlySet<string> | null
  /** The results on screen now. */
  now: ReadonlySet<string>
  /** They have answered once: a look that ends before they do keeps nothing. */
  shown: boolean
  /** How many places show the node's results: a node shown twice is one look. */
  places: number
  /** New results the user has clicked into or edited: their wash is gone before the look ends. */
  cleared: Set<string>
}

const looks = new Map<string, Look>()
const listeners = new Set<() => void>()
let keptOnLeave = false

function changed(): void {
  for (const listener of listeners) listener()
}

/** The results kept at the end of the node's last look, or null. */
export function readSeen(nodeId: string): ReadonlySet<string> | null {
  try {
    const raw = localStorage.getItem(keyOf(nodeId))
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    const ids: unknown = typeof parsed === 'object' && parsed !== null ? (parsed as { ids?: unknown }).ids : null
    return Array.isArray(ids) ? new Set(ids.filter((id): id is string => typeof id === 'string')) : null
  } catch {
    // why: unreadable storage is no last look, and marks nothing.
    return null
  }
}

function keep(nodeId: string, ids: ReadonlySet<string>): void {
  try {
    if (ids.size > MOST_SEEN) localStorage.removeItem(keyOf(nodeId))
    else localStorage.setItem(keyOf(nodeId), JSON.stringify({ at: clockNow(), ids: [...ids] }))
  } catch {
    // why: out of reach: the look goes unkept, and the next one marks as this one did.
  }
}

/** A place starts showing the node's results. */
export function beginLook(nodeId: string): void {
  const look = looks.get(nodeId)
  if (look !== undefined) {
    look.places += 1
    return
  }
  looks.set(nodeId, { seen: readSeen(nodeId), now: new Set(), shown: false, places: 1, cleared: new Set() })
  if (!keptOnLeave && typeof window !== 'undefined') {
    // A window closed or reloaded ends its looks with no unmount to end them.
    keptOnLeave = true
    window.addEventListener('pagehide', keepAllLooks)
  }
  changed()
}

/** The results the look shows now. */
export function showLook(nodeId: string, ids: readonly string[]): void {
  const look = looks.get(nodeId)
  if (look === undefined) return
  const now = new Set(ids)
  if (look.shown && now.size === look.now.size && ids.every((id) => look.now.has(id))) return
  look.now = now
  look.shown = true
  // Kept as it changes, not only when the look ends: a quit ends the window with no `pagehide` that reaches storage
  // (the relaunch spec lost the last look on the Mac), and storage reaches the disk some seconds after a write.
  // This look's own marks come from `seen`, read at its start, so they hold.
  keep(nodeId, now)
  changed()
}

/** A place stops showing them; the last one to stop ends the look and keeps its results. */
export function endLook(nodeId: string): void {
  const look = looks.get(nodeId)
  if (look === undefined) return
  look.places -= 1
  if (look.places > 0) return
  looks.delete(nodeId)
  if (look.shown) keep(nodeId, look.now)
  changed()
}

/** Every look in progress kept as it stands: the window is going. */
export function keepAllLooks(): void {
  for (const [nodeId, look] of looks) if (look.shown) keep(nodeId, look.now)
}

/** Whether `blockId`, a result of `nodeId`, is new since the node's last look. */
export function isNewResult(nodeId: string | null | undefined, blockId: string | undefined): boolean {
  if (nodeId == null || blockId === undefined) return false
  const look = looks.get(nodeId)
  if (look?.seen == null || look.now.size > MOST_SEEN) return false
  return look.now.has(blockId) && !look.seen.has(blockId) && !look.cleared.has(blockId)
}

/** A result's wash goes as soon as the user clicks into the row or edits it (backlog #132, the user's word of 2026-12-14), before the look ends. */
export function clearNewResult(nodeId: string | null | undefined, blockId: string | undefined): void {
  if (nodeId == null || blockId === undefined || !isNewResult(nodeId, blockId)) return
  looks.get(nodeId)?.cleared.add(blockId)
  changed()
}

/** Called whenever a look starts, shows other results, or ends. */
export function subscribeLooks(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
