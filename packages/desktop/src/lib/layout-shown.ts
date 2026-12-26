import type { ViewLayout } from '@aleph/shared'

// A layout's switch in View… waits, inside the view's cross-fade, for the
// rows under the list to show in their new dress (docs/plans/document-view.md,
// States and motion; design-system D45, D154 and D155).

/** The class the rows under a list take in each layout; none for the outline. */
const LAYOUT_DRESS: Record<ViewLayout, string | null> = { outline: null, document: 'doc-row', tabs: 'tab-panel-row', cards: 'card-row' }

/** How long a layout's switch waits for its rows before the fade goes ahead: the view gate's cap. */
export const LAYOUT_WAIT_MS = 300

/** How often the wait looks at the rows: about a frame's time. */
const LOOK_MS = 16

/**
 * Settles once the rows under `listId` show in `layout`, or at the cap: the
 * cross-fade holds the old picture until then, so the list arrives whole in
 * its new dress (docs/plans/document-view.md, States and motion).
 */
export function layoutShown(listId: string, layout: ViewLayout): Promise<void> {
  return rowsShown(() => {
    const row = listRow(listId)
    if (row === null) return true
    const item = row.closest('.outline-item')
    const dress = LAYOUT_DRESS[layout]
    return Object.values(LAYOUT_DRESS).every((c) => c === null || item?.classList.contains(c) === (c === dress))
  })
}

/** As `layoutShown`, for the list's numbers turned on or off (docs/plans/numbered-rows.md). */
export function numbersShown(listId: string, on: boolean): Promise<void> {
  return rowsShown(() => {
    const rows = [...document.querySelectorAll(`.app-main .outline-item-row[data-parent-block-id="${CSS.escape(listId)}"]`)]
    const numbered = rows.some((row) => row.querySelector(':scope > .row-number') !== null)
    // A document's paragraphs take none: with no heading among the rows, there is nothing to wait for.
    const none = rows.every((row) => row.closest('.outline-item')?.classList.contains('doc-paragraph') === true)
    return on ? numbered || none : !numbered
  })
}

/** The first row on screen under `listId`. */
function listRow(listId: string): Element | null {
  return document.querySelector(`.app-main .outline-item-row[data-parent-block-id="${CSS.escape(listId)}"]`)
}

/**
 * Looks on a timer, never on an animation frame: a view transition draws
 * no frame while its update runs, so a frame asked for there came only when
 * Chromium gave the transition up, 4 s on, and every switch held the window
 * that long (backlog #1646; D45: the wait is IPC and timers).
 */
function rowsShown(shown: () => boolean): Promise<void> {
  const from = performance.now()
  return new Promise((resolve) => {
    const look = () => {
      if (shown() || performance.now() - from >= LAYOUT_WAIT_MS) resolve()
      else window.setTimeout(look, LOOK_MS)
    }
    look()
  })
}
