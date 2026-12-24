import { useCallback } from 'react'
import type { TaskState } from '@aleph/shared'
import { afterClick, afterCmdEnter } from '../lib/task.js'
import { flushTextEdit, recordSetTaskState } from '../services/history/index.js'
import { boxesMade } from '../lib/box-made.js'
import { useDataVersion } from '../contexts/DataVersion.js'

/**
 * What the task gestures do to one block (O8, docs/plans/o8-task-blocks.md),
 * for every rendering that offers them: an outline row and a hoisted title.
 * Each is one undo step, after the typing that came before it.
 *
 * `state` is what the rendering shows; `enabled` is whether the block may be
 * a task there (`decoration.task`). With it off, every gesture does nothing.
 */
export function useTaskActions(
  blockId: string,
  state: TaskState | null,
  enabled: boolean,
  /**
   * The rendering's tick at the key (P4, docs/plans/p4-instant-row-move.md):
   * true when it painted the box itself and sent the edit.
   */
  atKey?: (next: TaskState | null) => boolean,
) {
  const { bump } = useDataVersion()
  const set = useCallback(
    (next: TaskState | null) => {
      flushTextEdit()
      // A box your gesture makes fades in as it mounts, at the key or a
      // commit later (U4 item C, lib/box-made.ts).
      if (state === null && next !== null) boxesMade([blockId])
      if (atKey?.(next) === true) return
      // The box, the fields a tag maps it onto and the parents counting
      // finished tasks land with its change set.
      recordSetTaskState(blockId, state, next).then(
        () => {
          bump()
        },
        (err: unknown) => {
          console.error('task state refused', err)
        },
      )
    },
    [blockId, state, bump, atKey],
  )

  /** Cmd+Enter: add an unticked box, tick it, take it off. */
  const cmdEnter = useCallback(() => {
    if (enabled) set(afterCmdEnter(state))
  }, [enabled, state, set])

  /** A click on the box. */
  const click = useCallback(() => {
    if (enabled && state !== null) set(afterClick(state))
  }, [enabled, state, set])

  /** The menu's "Add checkbox" / "Remove checkbox". */
  const toggleCheckbox = useCallback(() => {
    if (enabled) set(state === null ? 'todo' : null)
  }, [enabled, state, set])

  /** "[] " or "TODO " typed first on the row. */
  const typedPrefix = useCallback(() => {
    if (enabled && state === null) set('todo')
  }, [enabled, state, set])

  /**
   * Backspace on an empty task: the box goes, and the row stays where it is;
   * the next Backspace removes the row (user 2026-11-14). False when there
   * was no box to take off, so the key goes on to the row.
   */
  const unbox = useCallback((): boolean => {
    if (!enabled || state === null) return false
    set(null)
    return true
  }, [enabled, state, set])

  return { cmdEnter, click, toggleCheckbox, typedPrefix, unbox }
}
