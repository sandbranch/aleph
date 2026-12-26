// The change sets that touch the Trash, as this window hears them (backlog
// #2049). A module of its own: the bridge that tells it (`bridgeHear`) reads
// the data service's shapes, and the data service offers it, so neither can
// hold it without an import circle.

import type { ChangeSet } from '@aleph/shared'

type TrashListener = (named: ReadonlySet<string> | null) => void
const listeners = new Set<TrashListener>()

/**
 * Hear each change set that put a node in the trash, took one out or deleted
 * one for good, with the blocks it names, or null when it names everything.
 * Returns the unsubscribe.
 */
export function onTrashChange(listener: TrashListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Tells the listeners of `changes` when it touches the Trash. */
export function tellTrashChange(changes: ChangeSet): void {
  if (changes.all !== true && !changes.globals.includes('trash')) return
  const named = changes.all === true ? null : new Set(changes.blocks)
  for (const listener of listeners) listener(named)
}
