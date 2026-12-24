// The Trash's Restore and its undo (docs/plans/restore-puts-links-back.md):
// their calls to the main process, beside the bridge's others in `ipc.ts`,
// through its one `invoke`. The Restore puts back the links a Delete
// everywhere made plain, and names the row and field a value's entry left.

import type { RestoredFromTrash, TrashRestoreUndo } from '@aleph/shared'
import { invoke } from './ipc.js'

/** Restore from the Trash view: the block back, and the links its record names put back where they read as the delete left them. */
export async function restoreFromTrash(blockId: string): Promise<RestoredFromTrash> {
  return invoke<RestoredFromTrash>('restore_from_trash', { blockId })
}

/** The undo of `restoreFromTrash`: the links it put back plain again, the block in the Trash, its records with it. */
export async function unrestoreFromTrash(undo: TrashRestoreUndo): Promise<void> {
  return invoke<undefined>('unrestore_from_trash', { ...undo })
}
