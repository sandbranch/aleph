/**
 * The open overlays that close on Escape, in the order they opened. One
 * listener on the document hears Escape and hands it to the topmost overlay
 * alone: a dialog over Settings closes first, and Settings on the next press.
 * Two listeners of one overlay each on `document` can't do this, since
 * `stopPropagation()` doesn't stop another listener on the same node.
 *
 * An overlay joins through `useEscapeLayer` (hooks), or `useDismiss` for a
 * popover or menu; none keeps a keydown listener of its own for Escape.
 */
const stack: Array<() => void> = []

function onKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.isComposing) return
  const top = stack[stack.length - 1]
  if (top === undefined) return
  e.preventDefault()
  e.stopPropagation()
  top()
}

/** Puts an overlay on top of the stack; the returned function takes it off. */
export function pushOverlay(onEscape: () => void): () => void {
  if (stack.length === 0) document.addEventListener('keydown', onKeyDown, true)
  stack.push(onEscape)
  return () => {
    const at = stack.lastIndexOf(onEscape)
    if (at !== -1) stack.splice(at, 1)
    if (stack.length === 0) document.removeEventListener('keydown', onKeyDown, true)
  }
}

/** How many overlays are open; for tests. */
export function openOverlayCount(): number {
  return stack.length
}
