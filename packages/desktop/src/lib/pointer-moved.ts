// Whether the pointer really moved (#1846). A list that highlights a row under
// the pointer asks here, so a row drawn beneath a pointer that rests does not
// take the keyboard's highlight, as the Mac's own menus behave. Chromium sends
// `mouseenter` to a row that appears under a still pointer, and a synthetic
// `mousemove` after a layout change; the second carries the coordinates the
// pointer already had. A listener on the window records where every move left
// the pointer, so the first move a list sees is compared with a position
// known from before the list opened.

interface Point {
  clientX: number
  clientY: number
}

let last: Point | null = null

/** Records the pointer's position: the window calls it after every move has reached its target. */
function notePointer(e: Point): void {
  last = { clientX: e.clientX, clientY: e.clientY }
}

/**
 * True when this move's coordinates differ from the last move seen. Call it
 * from a row's move handler, which runs before the window's listener updates
 * the record.
 */
export function pointerMoved(e: Point): boolean {
  if (last === null) return true
  return last.clientX !== e.clientX || last.clientY !== e.clientY
}

/** Forgets the pointer's position (tests). */
export function forgetPointer(): void {
  last = null
}

if (typeof window !== 'undefined') {
  window.addEventListener('mousemove', notePointer)
  window.addEventListener('pointermove', notePointer)
}
