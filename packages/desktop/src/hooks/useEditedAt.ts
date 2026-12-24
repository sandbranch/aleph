import { useCallback, useSyncExternalStore } from 'react'
import { editedAtOf, subscribeEdited } from '../lib/edited-times.js'

/**
 * A node's edited time as a row shows it (#1910, docs/plans/field-edit-refresh.md): the time the last landed change
 * set carried for it, else `fallback`, the time of the row read. A write that moves only a node's edited time raises
 * no topic of its row, so what shows the time (a bullet's title, the Last edited field) reads it here and renders
 * again alone.
 */
export function useEditedAt(id: string, fallback: number): number {
  const subscribe = useCallback((listener: () => void) => subscribeEdited(id, listener), [id])
  return useSyncExternalStore(subscribe, () => editedAtOf(id) ?? fallback)
}
