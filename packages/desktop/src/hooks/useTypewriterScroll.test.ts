// Writing mode's typewriter scrolling (docs/plans/writing-mode.md, part 2):
// the caret's line, a wrapped row's own line, comes to 45% of the window's
// height after a key; a click and a scroll by hand move nothing, and the next
// key brings the line back; going in brings it to its height and going out
// keeps it where it stands. jsdom lays nothing out, so the page here is laid
// out by hand: rows of ten characters a line, twenty pixels a line, at the
// tops each row names, less the scroll.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { useWritingModeState, WritingModeProvider, type WritingMode } from '../contexts/WritingModeContext.js'
import { followOutlineScroll } from '../lib/outline-scroll.js'
import { TYPEWRITER_LINE, useTypewriterScroll } from './useTypewriterScroll.js'

const LINE = 20
const PER_LINE = 10
const HEIGHT = window.innerHeight
const AT = HEIGHT * TYPEWRITER_LINE

let frames = new Map<number, FrameRequestCallback>()
let next = 1
/** What going in adds above the rows, as the mode's room does. */
let room = 0
let scroller: HTMLElement

/** A row's text at `top` in the page (before the scroll), `chars` long. */
function row(top: number, chars: number): HTMLElement {
  const el = document.createElement('div')
  el.contentEditable = 'true'
  // jsdom has no `isContentEditable` of its own.
  Object.defineProperty(el, 'isContentEditable', { value: true })
  el.className = 'block-editor-input'
  el.dataset['top'] = String(top)
  el.textContent = 'x'.repeat(chars)
  el.tabIndex = 0
  const line = document.createElement('div')
  line.className = 'outline-item-row'
  line.appendChild(el)
  present(scroller.firstElementChild).appendChild(line)
  return el
}

function present<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Error('missing')
  return v
}

/** A row's top in the window: its place in the page, the room above, less the scroll. */
function topOf(el: HTMLElement): number {
  return Number(el.dataset['top']) + room - scroller.scrollTop
}

function lines(el: HTMLElement): number {
  return Math.max(1, Math.ceil(el.textContent.length / PER_LINE))
}

/** The caret in `el`'s text at `offset`, `el` focused. */
function caretAt(el: HTMLElement, offset: number) {
  el.focus()
  const r = document.createRange()
  r.setStart(present(el.firstChild), offset)
  r.collapse(true)
  const sel = present(window.getSelection())
  sel.removeAllRanges()
  sel.addRange(r)
}

/** The caret's line middle in the window, as laid out here. */
function caretMiddle(el: HTMLElement, offset: number): number {
  return topOf(el) + Math.floor(offset / PER_LINE) * LINE + LINE / 2
}

function key(el: HTMLElement, name = 'a') {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
}

async function changed(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new Event('input', { bubbles: true }))
    document.dispatchEvent(new Event('selectionchange'))
    await Promise.resolve()
  })
}

function runFrames() {
  act(() => {
    const due = [...frames.values()]
    frames.clear()
    for (const cb of due) cb(0)
  })
}

const IN: WritingMode = { on: true, set: () => {} }

function inTheMode() {
  return renderHook(
    () => {
      useTypewriterScroll()
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => createElement(WritingModeProvider, { value: IN }, children),
    },
  )
}

beforeEach(() => {
  frames = new Map()
  room = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(next, cb)
    return next++
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
  scroller = document.createElement('main')
  scroller.className = 'app-main'
  scroller.appendChild(document.createElement('div')).className = 'app-main-inner'
  document.body.appendChild(scroller)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this instanceof HTMLElement && this.dataset['top'] !== undefined) return new DOMRect(0, topOf(this), 600, lines(this) * LINE)
    if (this.classList.contains('outline-item-row')) {
      const el = present(this.firstElementChild) as HTMLElement
      return new DOMRect(0, topOf(el), 600, lines(el) * LINE)
    }
    if (this.classList.contains('app-main-inner')) return new DOMRect(0, room - scroller.scrollTop, 600, 5000)
    return new DOMRect(0, 0, 0, 0)
  })
  // Nothing at a point, unless a test says what is.
  document.elementsFromPoint = () => {
    return []
  }
  // A character's box: its line in its row, as laid out here.
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: function (this: Range): DOMRect[] {
      const node = this.startContainer
      const el = node.parentElement
      if (node.nodeType !== Node.TEXT_NODE || !(el instanceof HTMLElement)) return []
      const at = this.startOffset
      return [new DOMRect((at % PER_LINE) * 8, topOf(el) + Math.floor(at / PER_LINE) * LINE, 8, LINE)]
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (Range.prototype as Partial<Range>).getClientRects
  delete (document as Partial<Document>).elementsFromPoint
  document.body.innerHTML = ''
})

describe('the line with the caret', () => {
  it('comes to 45% of the window from the top edge and from the bottom edge, after a key', async () => {
    const top = row(1000, 5)
    const bottom = row(1000 + HEIGHT - LINE, 5)
    inTheMode()
    scroller.scrollTop = 1000
    caretAt(top, 3)
    expect(caretMiddle(top, 3)).toBe(LINE / 2)
    key(top)
    await changed(top)
    runFrames()
    expect(caretMiddle(top, 3)).toBeCloseTo(AT, 5)

    scroller.scrollTop = 1000
    caretAt(bottom, 3)
    expect(caretMiddle(bottom, 3)).toBe(HEIGHT - LINE / 2)
    key(bottom)
    await changed(bottom)
    runFrames()
    expect(caretMiddle(bottom, 3)).toBeCloseTo(AT, 5)
  })

  it('is a wrapped row’s own line, its third, and not its first', async () => {
    const el = row(700, 35)
    inTheMode()
    caretAt(el, 25)
    key(el)
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 25)).toBeCloseTo(AT, 5)
    expect(topOf(el) + LINE / 2).toBeCloseTo(AT - 2 * LINE, 5)
  })

  it('in a row taller than the window is the caret’s line, not the row’s top', async () => {
    const el = row(300, 1000)
    inTheMode()
    scroller.scrollTop = 800
    caretAt(el, 600)
    key(el)
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 600)).toBeCloseTo(AT, 5)
    expect(topOf(el)).toBeLessThan(0)
  })

  it('stays where a click puts it, and the next key brings it to its height', async () => {
    const el = row(200, 5)
    inTheMode()
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    caretAt(el, 2)
    await changed(el)
    runFrames()
    expect(scroller.scrollTop).toBe(0)
    // An arrow that moves no caret still brings the line.
    key(el, 'ArrowRight')
    await act(async () => {
      await Promise.resolve()
    })
    runFrames()
    expect(caretMiddle(el, 2)).toBeCloseTo(AT, 5)
  })

  it('stays where a scroll by hand leaves it, and the next key brings it back', async () => {
    const el = row(900, 5)
    inTheMode()
    caretAt(el, 1)
    key(el)
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 1)).toBeCloseTo(AT, 5)
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    scroller.scrollTop += 400
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 1)).toBeCloseTo(AT - 400, 5)
    key(el)
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 1)).toBeCloseTo(AT, 5)
  })

  it('reads the line again in the frames after a change, so a row moved a frame later comes back with no key', async () => {
    const el = row(900, 5)
    inTheMode()
    caretAt(el, 2)
    key(el)
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 2)).toBeCloseTo(AT, 5)
    // The row window places its rows again a frame later: the caret's row moves down a few pixels, and no event says so.
    el.dataset['top'] = String(903)
    runFrames()
    expect(caretMiddle(el, 2)).toBeCloseTo(AT, 5)
  })

  it('holds the line in the frame a row made above it grows the column, and leaves it after a click', async () => {
    let report = () => {}
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          report = cb
        }
        observe(): void {
          // Reported by hand below.
        }
        disconnect(): void {
          // As observe.
        }
      },
    )
    const el = row(900, 5)
    inTheMode()
    caretAt(el, 1)
    key(el)
    await changed(el)
    runFrames()
    expect(caretMiddle(el, 1)).toBeCloseTo(AT, 5)
    // A row made above: the caret's row moves down a line and the column grows, with no event of the caret's.
    el.dataset['top'] = String(900 + LINE)
    act(() => {
      report()
    })
    expect(caretMiddle(el, 1)).toBeCloseTo(AT, 5)
    // After a click, the page stays as the column changes.
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    el.dataset['top'] = String(900 + 2 * LINE)
    act(() => {
      report()
    })
    expect(caretMiddle(el, 1)).toBeCloseTo(AT + LINE, 5)
  })

  it('holds nothing with rows selected and no caret, or out of the mode', async () => {
    const el = row(900, 5)
    inTheMode()
    scroller.tabIndex = 0
    scroller.focus()
    key(scroller, 'ArrowDown')
    await changed(el)
    runFrames()
    expect(scroller.scrollTop).toBe(0)
  })

  it('is read after the row window’s own correction, so one shift moves the page once', async () => {
    const el = row(900, 5)
    inTheMode()
    caretAt(el, 1)
    key(el)
    await changed(el)
    runFrames()
    // A row mounts above the view, 4 px taller than its estimate: the caret's
    // row moves down, and the window owes the scroll the same 4 px (#2021).
    el.dataset['top'] = String(904)
    let owed = 4
    followOutlineScroll(
      scroller,
      () => {},
      () => {
        scroller.scrollTop += owed
        owed = 0
      },
    )
    runFrames()
    // The observer, late in the frame, corrects what is still owed.
    scroller.scrollTop += owed
    expect(caretMiddle(el, 1)).toBeCloseTo(AT, 5)
  })

  it('moves the page through the row window’s path', async () => {
    const el = row(900, 5)
    const heard: number[] = []
    followOutlineScroll(scroller, (top) => {
      heard.push(top)
    })
    inTheMode()
    caretAt(el, 1)
    key(el)
    await changed(el)
    runFrames()
    expect(heard).toEqual([scroller.scrollTop])
  })
})

describe('going in and out', () => {
  function withState() {
    const state = renderHook(() => useWritingModeState())
    const view = renderHook(
      () => {
        useTypewriterScroll()
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => {
          // The mode's room above the rows, as its style gives it.
          room = state.result.current.on ? 300 : 0
          return createElement(WritingModeProvider, { value: state.result.current }, children)
        },
      },
    )
    const set = (on: boolean) => {
      act(() => {
        state.result.current.set(on)
      })
      view.rerender()
    }
    return set
  }

  it('brings the caret’s line to its height going in, and keeps it where it stands going out', () => {
    const el = row(250, 5)
    const set = withState()
    caretAt(el, 1)
    set(true)
    expect(caretMiddle(el, 1)).toBeCloseTo(AT, 5)
    // Out: the room goes, and the line stays where it stood on screen.
    scroller.scrollTop += 37
    const before = caretMiddle(el, 1)
    set(false)
    expect(caretMiddle(el, 1)).toBeCloseTo(before, 5)
  })

  it('keeps the row at the caret’s height where it was when the page holds no caret', () => {
    const el = row(330, 5)
    const set = withState()
    document.elementsFromPoint = () => {
      return [el]
    }
    const before = topOf(el)
    set(true)
    expect(topOf(el)).toBeCloseTo(before, 5)
  })
})
