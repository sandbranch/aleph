import { useCallback } from 'react'
import { useSelectionContext } from '../contexts/SelectionContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'

/**
 * Shift+↑/↓ past the edge of a row's text selects the row, and from there
 * the selection grows a row at a time (`useSelectionActions`), as in Tana
 * and Logseq. The returned call starts it from the editor or pill `from`;
 * it returns false when `from` is not in a selectable row (the hoisted
 * title, a search node's setup, a table's key cell), and the key keeps its
 * text meaning.
 */
export function useKeyboardRowSelection(): (
  from: HTMLElement,
  dir: 'up' | 'down',
  empty: boolean,
) => boolean {
  const { setSelectedIds, anchorRef } = useSelectionContext()
  const { rows: model } = useOutlinerContext()
  return useCallback(
    (from, dir, empty) => {
      const rows = model.visible()
      const row = model.rowAt(from)
      const at = row === null ? -1 : rows.indexOf(row)
      if (at < 0) return false
      // An empty row goes when it loses focus, so the selection starts from
      // the row it heads for.
      const start = empty ? rows[at + (dir === 'up' ? -1 : 1)] : rows[at]
      if (start === undefined) return false
      anchorRef.current = start.key
      setSelectedIds(new Set([start.key]), 'dismissed', 'keyboard')
      from.blur()
      // The text the first presses selected goes too, as a marquee drops it:
      // left in the DOM, it came back whole when focus returned to the row,
      // and typing replaced it.
      document.getSelection()?.removeAllRanges()
      return true
    },
    [model, setSelectedIds, anchorRef],
  )
}
