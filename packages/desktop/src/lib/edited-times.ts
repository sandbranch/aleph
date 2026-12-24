// The edited times the window heard of apart from their rows (backlog #1910, docs/plans/field-edit-refresh.md): a
// write that moves only a node's edited time names it in a change set's `edited`, with the time, and no row is read
// again for it. The few places that show the time (a bullet's title, the Last edited field) read it here, through
// `useEditedAt`, and only they render again.

import type { Changes } from './land-changes.js'

/** Each node's edited time as the last landed change set carrying it said, whatever its value. */
const times = new Map<string, number>()
/** Who shows each node's time. */
const listeners = new Map<string, Set<() => void>>()

/** The node's edited time a change set said, or undefined when none did, or the row was read again since. */
export function editedAtOf(id: string): number | undefined {
  return times.get(id)
}

/** Hear when the node's edited time is said again; returns the way to stop. */
export function subscribeEdited(id: string, listener: () => void): () => void {
  let set = listeners.get(id)
  if (set === undefined) listeners.set(id, (set = new Set()))
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(id)
  }
}

/**
 * What a landing says of the times. A time named is kept as it arrived, even an older one (a History restore, a take
 * carrying an older `:UPDATED:`), and whoever shows that node is told when it moved. A node whose row the landing
 * reads again (`blocks`) loses its entry unsaid: the row's fresh read carries its time. A reload of everything
 * empties the store, so it cannot grow across sessions.
 */
export function landEdited(landing: Pick<Changes, 'edited' | 'blocks' | 'all'>): void {
  if (landing.all) {
    times.clear()
    return
  }
  for (const id of landing.blocks) times.delete(id)
  for (const [id, at] of landing.edited) {
    if (landing.blocks.has(id) || times.get(id) === at) continue
    times.set(id, at)
    for (const listener of listeners.get(id) ?? []) listener()
  }
}
