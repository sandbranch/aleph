// Tab between a past version's rows and History's bar (#1907). The outline of
// a version takes no edits, Tab among them (`freezeOutline`), so the keyboard
// had no way from a row to Older, Newer, Restore and Close: Tab in the page
// goes to the bar's first button, and Shift+Tab there goes back to the row,
// the caret where it was.

const barButton = () => document.querySelector<HTMLButtonElement>('.app-main .history-bar button:not(:disabled)')

/** Where Tab left the page: the row, and the caret in it. */
interface Left {
  el: HTMLElement
  caret: Range | null
}

function whereItStands(el: HTMLElement): Left {
  const selection = window.getSelection()
  const caret = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null
  return { el, caret: caret !== null && el.contains(caret.startContainer) ? caret : null }
}

/** The caret back in the row Tab left; another version drawn since may have taken it away, and the page's title stands in. */
function goBack(left: Left | null): void {
  if (left?.el.isConnected !== true) {
    document.querySelector<HTMLElement>('.app-main .hoist-title')?.focus()
    return
  }
  left.el.focus()
  if (left.caret === null || !left.el.contains(left.caret.startContainer)) return
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(left.caret)
}

/** Runs until the returned function is called; `inPage` says what is the version's page, its bar aside. */
export function tabToHistoryBar(inPage: (target: EventTarget | null) => boolean): () => void {
  let left: Left | null = null
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.shiftKey) {
      if (e.target !== barButton()) return
      e.preventDefault()
      goBack(left)
    } else if (inPage(e.target) && e.target instanceof HTMLElement) {
      e.preventDefault()
      left = whereItStands(e.target)
      barButton()?.focus()
    }
  }
  document.addEventListener('keydown', onKey, true)
  return () => {
    document.removeEventListener('keydown', onKey, true)
  }
}
