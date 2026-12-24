// The caret among an editor's visual lines.
//
// A row's text wraps, and the Mac moves the caret a line at a time: ↑/↓
// leave a row only from its first or last line, and land on the line they
// arrive at, at the same horizontal position. Shift and Opt keep their text
// meanings until the caret reaches the start or end of the text.
//
// Positions are measured by the character after them (the one before, at
// the end of a text node): a collapsed range reports no box beside a pill,
// and at a soft wrap it can report either line.

import { drawnLineAt } from './caret-drawn-line.js'
import { present } from '@aleph/shared'

const ZWSP = '​'

interface Bounds {
  top: number
  bottom: number
}

/** A zero-width box at the edge of `r` that `side` names, measured by its first or last box with a height; null with none. */
function edgeOf(r: Range, side: 'before' | 'after'): DOMRect | null {
  const rects = Array.from(r.getClientRects()).filter((b) => b.height > 0)
  const b = side === 'after' ? rects[0] : rects[rects.length - 1]
  return b ? new DOMRect(side === 'after' ? b.left : b.right, b.top, 0, b.height) : null
}

/** `sideRect` in a text node: the character on `side` of `offset`, null at the text's own end. */
function textSideRect(r: Range, node: Text, offset: number, side: 'before' | 'after'): DOMRect | null {
  if (side === 'after' ? offset >= node.length : offset <= 0) return null
  r.setStart(node, side === 'after' ? offset : offset - 1)
  r.setEnd(node, side === 'after' ? offset + 1 : offset)
  return edgeOf(r, side)
}

/**
 * A zero-width box at the caret position (`node`, `offset`), measured by the
 * character (or pill) on one `side` of it, or null when there is none. A
 * pill's box is its text's: its border and padding are left out, so a caret
 * beside it is as tall as one beside a letter.
 */
export function sideRect(node: Node, offset: number, side: 'before' | 'after'): DOMRect | null {
  const r = document.createRange()
  if (node.nodeType === Node.TEXT_NODE) return textSideRect(r, node as Text, offset, side)
  // Between children: the nearest one on that side that has a box. One with
  // none (an empty text node, which a link picked from the @ menu leaves
  // after itself at a row's end) is passed over. Measured by it alone, the
  // caret after such a link had no box either side and was drawn at the
  // row's start (TASKS.md, CRITICAL, 2026-10-11).
  const kids = node.childNodes
  const step = side === 'after' ? 1 : -1
  for (let i = side === 'after' ? offset : offset - 1; i >= 0 && i < kids.length; i += step) {
    const child = present(kids[i])
    r.selectNode(child)
    const b = edgeOf(r, side)
    if (!b) continue
    return child instanceof Element ? withoutPadding(child, b) : b
  }
  return null
}

/** `b`, the box of an element's text, without the element's border and padding above and below it. */
function withoutPadding(child: Element, b: DOMRect): DOMRect {
  const cs = getComputedStyle(child)
  const top = parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop)
  const bottom = parseFloat(cs.borderBottomWidth) + parseFloat(cs.paddingBottom)
  return new DOMRect(b.x, b.y + top, 0, Math.max(0, b.height - top - bottom))
}

/** A zero-width box at the caret position (`node`, `offset`), or null. */
function pointRect(node: Node, offset: number): DOMRect | null {
  return sideRect(node, offset, 'after') ?? sideRect(node, offset, 'before')
}

/**
 * A zero-width box at the caret in `el`, on the line it shows. At a soft
 * wrap the character after the caret starts the next line and the one
 * before it ends the line above, and the caret is drawn on one of them by
 * what moved it (`useDrawnCaret`): measured by the character after alone, a
 * caret at the end of a row's first line read as on its second, and ↓ left
 * a two-line row from its first line (your Inbox, 2026-10-24). Writing
 * mode's typewriter scroll holds this line at its height.
 */
export function caretRect(el: HTMLElement, node: Node, offset: number): DOMRect | null {
  const after = sideRect(node, offset, 'after')
  const before = sideRect(node, offset, 'before')
  if (!after || !before) return after ?? before
  const drawn = drawnLineAt(el, node, offset)
  if (drawn === null) return after
  const mid = (drawn.top + drawn.bottom) / 2
  const away = (b: DOMRect) => Math.abs(b.top + b.height / 2 - mid)
  return away(before) < away(after) ? before : after
}

/** The top of the editor's first line and the bottom of its last. */
function lineBounds(el: HTMLElement): Bounds | null {
  const r = document.createRange()
  r.selectNodeContents(el)
  const rects = Array.from(r.getClientRects()).filter((b) => b.height > 0)
  if (rects.length === 0) return null
  return {
    top: Math.min(...rects.map((b) => b.top)),
    bottom: Math.max(...rects.map((b) => b.bottom)),
  }
}

function onLine(b: DOMRect, bounds: Bounds, line: 'first' | 'last'): boolean {
  return line === 'first' ? b.top < bounds.top + b.height / 2 : b.bottom > bounds.bottom - b.height / 2
}

/**
 * Where the caret (the selection's moving end) is: on the first line, the
 * last, and at what x. Null when it can't be measured; callers read that as
 * a single line.
 */
export function caretLine(el: HTMLElement): { first: boolean; last: boolean; x: number } | null {
  const sel = window.getSelection()
  if (!sel?.focusNode || !el.contains(sel.focusNode)) return null
  const caret = caretRect(el, sel.focusNode, sel.focusOffset)
  const bounds = lineBounds(el)
  if (!caret || !bounds) return null
  return { first: onLine(caret, bounds, 'first'), last: onLine(caret, bounds, 'last'), x: caret.left }
}

/**
 * The selection's moving end is at the start or the end of the text. A
 * trailing ZWSP (the caret's foothold after a pill) counts as nothing.
 */
export function caretAtTextEdge(el: HTMLElement, edge: 'start' | 'end'): boolean {
  const sel = window.getSelection()
  if (!sel?.focusNode || !el.contains(sel.focusNode)) return false
  const r = document.createRange()
  r.selectNodeContents(el)
  if (edge === 'start') r.setEnd(sel.focusNode, sel.focusOffset)
  else r.setStart(sel.focusNode, sel.focusOffset)
  return r.toString().replaceAll(ZWSP, '') === ''
}

/**
 * Where a caret stands: a position in an editor's text, or a pill row's
 * slot (the widget, 0 left of its pill, 1 right of it).
 */
export interface CaretSpot {
  node: Node
  offset: number
}

// The x a run of ↑/↓ presses aims for. A short row pulls the caret left; the
// next press still aims for where the run started, as in any text view. It
// holds only while the caret stays where the last landing put it, and runs
// through pill rows, which keep it as text rows do.
let goal: (CaretSpot & { x: number }) | null = null

function selectionSpot(): CaretSpot | null {
  const sel = window.getSelection()
  return sel?.isCollapsed && sel.focusNode ? { node: sel.focusNode, offset: sel.focusOffset } : null
}

/** The x to aim for from the caret now at `x`, standing at `at` (the selection's, by default). */
export function verticalGoalX(x: number, at: CaretSpot | null = selectionSpot()): number {
  if (goal && at?.node === goal.node && at.offset === goal.offset) return goal.x
  return x
}

/** A landing at `at` that aimed for `x`: the next ↑/↓ from there aims for it too. */
export function keepVerticalGoal(at: CaretSpot, x: number): void {
  goal = { ...at, x }
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/**
 * Put the caret on the editor's first or last line, as near to `x` as that
 * line allows. False when there is no line to measure.
 */
export function placeCaretOnLine(el: HTMLElement, x: number, line: 'first' | 'last'): boolean {
  const bounds = lineBounds(el)
  if (!bounds) return false
  let best: { node: Node; offset: number; d: number } | null = null
  const consider = (node: Node, offset: number) => {
    const b = pointRect(node, offset)
    if (!b || !onLine(b, bounds, line)) return
    const d = Math.abs(b.left - x)
    if (!best || d < best.d) best = { node, offset, d }
  }
  const walk = (parent: Node) => {
    parent.childNodes.forEach((child, index) => {
      if (child.nodeType === Node.TEXT_NODE) {
        const data = (child as Text).data
        for (let i = 0; i <= data.length; i++) {
          if (i > 0 && i < data.length && isLowSurrogate(data.charCodeAt(i))) continue
          consider(child, i)
        }
      } else if (child instanceof HTMLElement && child.isContentEditable) {
        walk(child)
      } else {
        // A pill: the caret goes either side of it, never inside.
        consider(parent, index)
        consider(parent, index + 1)
      }
    })
  }
  walk(el)
  const found = best as { node: Node; offset: number } | null
  if (!found) return false
  const sel = window.getSelection()
  if (!sel) return false
  const r = document.createRange()
  r.setStart(found.node, found.offset)
  r.collapse(true)
  sel.removeAllRanges()
  sel.addRange(r)
  keepVerticalGoal({ node: found.node, offset: found.offset }, x)
  return true
}
