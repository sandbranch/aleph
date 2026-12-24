import { useContext, useEffect } from 'react'
import { DataVersionContext } from '../contexts/DataVersion.js'
import { caretSettledIn } from '../lib/child-tags.js'

// What the caret's row may need next (P4, docs/plans/p4-instant-row-move.md,
// §7). When the caret settles in a row, the rows of a closed row above it,
// which Tab opens, and of its own, which Shift+Enter, or Enter then Tab,
// opens, are read ahead, with what a row made beside it or under it takes
// (`lib/child-tags.ts`): those gestures then paint at the key too, where a
// closed row's rows would otherwise come a round trip after it.

/** After the caret's last move into a row: one read a pause, short enough for Enter then Tab. */
const SETTLE_MS = 60

/** Read ahead around the caret's row once it settles there. Mounted once, by the app. */
export function useReadAhead(): void {
  const { readAheadAround } = useContext(DataVersionContext)
  useEffect(() => {
    let timer = 0
    const onFocus = (e: FocusEvent) => {
      const row = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-placement-id]') : null
      const placementId = row?.dataset.placementId
      const parentKey = row?.dataset.parentBlockId
      const blockId = row?.dataset.rowBlockId
      if (placementId === undefined || parentKey === undefined) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        readAheadAround(parentKey, placementId)
        // What a row made beside it or under it takes, for Enter, a paste
        // and a Duplicate at the key, kept as the caret's row for the
        // reread a tag change makes.
        caretSettledIn(blockId === undefined ? [parentKey] : [parentKey, blockId])
      }, SETTLE_MS)
    }
    document.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('focusin', onFocus)
      window.clearTimeout(timer)
    }
  }, [readAheadAround])
}
