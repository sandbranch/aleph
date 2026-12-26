// Enter makes a row, and the caret reaches it only once the writes and the
// list's refetch are done, a few frames after the key. Text typed in that
// wait used to land in the row the Enter left: at the end of the head, or
// between head and tail once a split holds its tail
// (docs/plans/u3a-one-commit-edits.md §3), where the cut would drop it.
//
// The hold keeps every edit out of the row from the key on, collects the
// typed text, and types it into the new row once the caret is there. Edits
// other than typing (a deletion, a paste) in that wait are dropped: they
// would act on the row being left.
//
// Focus can fall to the page in that wait: the row being left mounted again
// (a long page's window, 2026-11-24) takes its editor away. A character
// typed then is held too, so the focus keeper (`useFocusKeeper`) never sees
// it and starts no second row at the page's end with it. If the Enter is
// refused or its write fails, that text goes back into the row being left
// with the rest, at the caret the key left there: its editor mounted again
// when the first one is gone.
//
// The focus keeper can also bring focus back itself: 60 ms after it fell, it
// puts the caret in the row being left's editor mounted again
// (`useFocusKeeper`). Typing there is held as it is in the first editor, so
// letters typed from then on still reach the new row.
//
// A second Enter in that wait is held in its place among the letters, and
// pressed in the new row after them; what follows it goes to the row that
// Enter makes. Taken by the row being left, it made a third row and took the
// caret there, and the text held for the first was lost (backlog #1991).

import { getCursorOffsetWithin, setCursorAt } from './editor-dom.js'
import { typesCharacter } from './keys.js'

export interface EnterHold {
  /** The new row's block. The text goes there once its editor has the caret. */
  landIn(blockId: string): void
  /** No new row after all (refused, or a write failed): the text goes back into this row. */
  release(): void
}

/** An Enter held among the typed letters, which never hold a line break. */
const ENTER = '\n'

/** The hold open now, and how it takes text held by the one before it. */
let taking: ((text: string) => void) | null = null

/** Types held text where the caret is, in `into`, and presses the Enters held in it. */
function replay(text: string, into: HTMLElement): void {
  const at = text.indexOf(ENTER)
  const line = at === -1 ? text : text.slice(0, at)
  // `insertText` goes through the editor's own input path, so the text
  // autosaves and undoes like any typing. A character at a time, as typed:
  // `=` makes a formula only as an input of its own (backlog #1753).
  for (const char of line) document.execCommand('insertText', false, char)
  if (at === -1) return
  into.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  const rest = text.slice(at + 1)
  if (rest === '') return
  // The Enter opened a hold of its own, unless it made no row (refused).
  if (taking !== null) taking(rest)
  else replay(rest, into)
}

/** Enter alone, which makes a row; with a modifier it does something else. */
function isPlainEnter(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
}

/** Past this, the hold gives up and puts the text back, so a row can't stay locked. */
const HOLD_LIMIT_MS = 2000

function focusOnPage(): boolean {
  const a = document.activeElement
  return a === null || a === document.body || a === document.documentElement
}

/** Whether `node` is the row being left's editor mounted again in place of `el`. */
function mountedAgain(el: HTMLElement, node: Element): node is HTMLElement {
  return (
    !el.isConnected &&
    node instanceof HTMLElement &&
    node.isContentEditable &&
    el.dataset.blockId !== undefined &&
    node.dataset.blockId === el.dataset.blockId &&
    (node.dataset.titleRow !== undefined) === (el.dataset.titleRow !== undefined)
  )
}

/** Whether `target` is in `el`, or in the editor mounted again in its place. */
function inRowBeingLeft(el: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false
  if (el.contains(target)) return true
  for (let n: Element | null = target instanceof Element ? target : target.parentElement; n !== null; n = n.parentElement) {
    if (mountedAgain(el, n)) return true
  }
  return false
}

/** The row being left's editor now: `el`, or the one mounted in its place. */
function editorNow(el: HTMLElement): HTMLElement | null {
  if (el.isConnected) return el
  for (const node of document.querySelectorAll<HTMLElement>('[data-block-id]')) {
    if (mountedAgain(el, node)) return node
  }
  return null
}

export function holdEnterTyping(el: HTMLElement): EnterHold {
  // Where the key left the caret, for text going back once focus has left the row.
  const at = getCursorOffsetWithin(el)
  let typed = ''
  let target: string | null = null
  let done = false
  const take = (text: string) => {
    typed += text
  }
  taking = take

  // On the document, ahead of the editor's own listeners: the input may come
  // from the editor mounted in `el`'s place, where the keeper put the caret.
  const hold = (e: InputEvent) => {
    if (!inRowBeingLeft(el, e.target)) return
    e.preventDefault()
    if (e.inputType === 'insertText' && e.data) typed += e.data
  }

  // Ahead of the keeper's own listener on the window, which skips a key
  // already taken. Space too: on the page it would scroll. An Enter is held
  // in the row being left as well, ahead of the row's own handler.
  const holdKey = (e: KeyboardEvent) => {
    if (isPlainEnter(e) && (focusOnPage() || inRowBeingLeft(el, e.target))) {
      e.preventDefault()
      e.stopPropagation()
      typed += ENTER
      return
    }
    if (!focusOnPage() || !typesCharacter(e)) return
    e.preventDefault()
    e.stopPropagation()
    typed += e.key
  }

  /**
   * Text going back into the row being left. When focus fell to the page, or
   * the keeper put it in the editor mounted again (at its end), the caret goes
   * back to where the key left it first.
   */
  const backInto = (): HTMLElement | null => {
    if (typed === '') return el
    const active = document.activeElement
    const restored = active !== null && mountedAgain(el, active)
    if (!restored && !focusOnPage()) return el
    const editor = restored ? active : editorNow(el)
    if (editor === null) return el
    if (!restored) editor.focus()
    const length = editor.textContent.length
    setCursorAt(editor, Math.min(at ?? length, length))
    return editor
  }

  const finish = (into: HTMLElement | null) => {
    if (done) return
    done = true
    document.removeEventListener('beforeinput', hold, true)
    window.removeEventListener('keydown', holdKey, true)
    document.removeEventListener('focusin', onFocusIn)
    window.clearTimeout(timer)
    if (taking === take) taking = null
    if (typed !== '' && into !== null && document.activeElement === into) replay(typed, into)
  }

  const isTarget = (node: EventTarget | Element | null): node is HTMLElement =>
    node instanceof HTMLElement && target !== null && node.isContentEditable && node.dataset.blockId === target

  // The focus call puts the caret after focusing, so the text waits for it.
  const onFocusIn = (e: FocusEvent) => {
    const t = e.target
    if (isTarget(t))
      queueMicrotask(() => {
        finish(t)
      })
  }

  document.addEventListener('beforeinput', hold, true)
  window.addEventListener('keydown', holdKey, true)
  document.addEventListener('focusin', onFocusIn)
  const timer = window.setTimeout(() => {
    finish(backInto())
  }, HOLD_LIMIT_MS)

  return {
    landIn(blockId) {
      target = blockId
      const active = document.activeElement
      if (isTarget(active))
        queueMicrotask(() => {
          finish(active)
        })
    },
    release() {
      if (!done) finish(backInto())
    },
  }
}
