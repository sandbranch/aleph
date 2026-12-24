// The Edit menu's own items (main/menu.ts, docs/plans/rows-on-the-clipboard.md).
//
// On macOS the menu takes Cmd+A and Shift+Cmd+V before the window sees the
// keys, so the main process tells the window, and these decide.
//
// Select All: each outline shell registers what it does with the press (a
// row's text first, then every row). The newest shell asks first; when no
// shell takes the press, the focused field gets the browser's own.
//
// Paste as Clones: the next paste is marked, then the window's own paste
// runs, so the paste handlers read the clipboard as for any paste.

import { now } from '@aleph/shared/clock'

type SelectAllHandler = () => boolean

const selectAllHandlers: SelectAllHandler[] = []

/** Take part in Select All; the handler returns true when it took the press. Returns the unregister. */
export function registerSelectAll(handler: SelectAllHandler): () => void {
  selectAllHandlers.push(handler)
  return () => {
    const at = selectAllHandlers.indexOf(handler)
    if (at !== -1) selectAllHandlers.splice(at, 1)
  }
}

/** The Edit menu's Select All. */
export function runSelectAll(): void {
  for (const handler of [...selectAllHandlers].reverse()) {
    if (handler()) return
  }
  document.execCommand('selectAll')
}

/** How long a marked paste waits for its paste event. */
const PASTE_AS_CLONES_MS = 1000

let pasteAsClonesUntil = 0

/** Mark the next paste as Paste as Clones. */
export function markPasteAsClones(): void {
  pasteAsClonesUntil = now() + PASTE_AS_CLONES_MS
}

/** Whether this paste is Paste as Clones; reading it clears the mark. */
export function takePasteAsClones(): boolean {
  const marked = now() < pasteAsClonesUntil
  pasteAsClonesUntil = 0
  return marked
}
