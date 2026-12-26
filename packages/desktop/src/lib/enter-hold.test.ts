// Enter's hold (`enter-hold.ts`): the text typed between Enter and the
// caret's arrival in the new row goes into the new row, typed on the row
// being left or on the page once focus has fallen there (the row being left
// mounted again, 2026-11-24) or in that row's editor mounted again, where the
// focus keeper put the caret, and back into the row being left when the Enter
// is refused.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { present } from '@aleph/shared'
import { holdEnterTyping } from './enter-hold.js'

/** A contenteditable row editor, as jsdom has no `isContentEditable` of its own. */
function editor(blockId: string): HTMLDivElement {
  const el = document.createElement('div')
  el.contentEditable = 'true'
  Object.defineProperty(el, 'isContentEditable', { value: true })
  el.tabIndex = -1
  el.dataset.blockId = blockId
  document.body.appendChild(el)
  return el
}

/** A letter typed in an editor: the input it would make, and whether a handler took it. */
function typeIn(el: HTMLElement, data: string): boolean {
  const e = new InputEvent('beforeinput', { inputType: 'insertText', data, bubbles: true, cancelable: true })
  el.dispatchEvent(e)
  return e.defaultPrevented
}

/** A keydown at the focused element, and whether a handler ahead of it took it. */
function press(key: string, mods: Partial<KeyboardEventInit> = {}): boolean {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  ;(document.activeElement ?? document.body).dispatchEvent(e)
  return e.defaultPrevented
}

const tick = () =>
  new Promise<void>((r) => {
    queueMicrotask(r)
  })

/** A focused row being left, its Enter held, and the stand-in for the insertion jsdom's `execCommand` lacks. */
function begin() {
  const insert = vi.fn<(command: string, ui: boolean, text: string) => boolean>(() => true)
  document.execCommand = (command, ui = false, text = '') => insert(command, ui, text)
  const left = editor('left')
  left.focus()
  return { insert, left, hold: holdEnterTyping(left) }
}

/** As `begin`, the insertion noting the text and the element holding focus when it lands. */
function beginRecording() {
  const into: Array<{ text: string; at: Element | null }> = []
  document.execCommand = (_: string, __: boolean, text: string) => {
    const last = into.at(-1)
    if (last?.at === document.activeElement) last.text += text
    else into.push({ text, at: document.activeElement })
    return true
  }
  const left = editor('left')
  left.focus()
  return { into, left, hold: holdEnterTyping(left) }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('holdEnterTyping', () => {
  it('types what was typed on the row being left into the new row', async () => {
    // jsdom has no execCommand: the insertion is what's checked.
    const { insert, left, hold } = begin()
    expect(typeIn(left, 'a')).toBe(true)
    expect(typeIn(left, 'b')).toBe(true)
    const made = editor('made')
    hold.landIn('made')
    made.focus()
    await tick()
    expect(insert.mock.calls.map(([, , text]) => text).join('')).toBe('ab')
  })

  it('types what was held a character at a time, as the keys were pressed (backlog #1753)', async () => {
    const { insert, left, hold } = begin()
    for (const char of '=sum') typeIn(left, char)
    const made = editor('made')
    hold.landIn('made')
    made.focus()
    await tick()
    expect(insert.mock.calls.map(([, , text]) => text)).toEqual(['=', 's', 'u', 'm'])
  })

  it('holds a letter typed once focus fell to the page, and the keeper behind it never sees it', async () => {
    const { insert, left, hold } = begin()
    expect(typeIn(left, 'm')).toBe(true)
    // The row being left is mounted again: its editor goes, and focus falls to the page.
    left.remove()
    left.blur()
    expect(document.activeElement).toBe(document.body)
    const keeper = vi.fn()
    window.addEventListener('keydown', keeper)
    try {
      expect(press('a')).toBe(true)
      expect(press(' ')).toBe(true)
      expect(press('d')).toBe(true)
      // Not typing: the page's.
      expect(press('ArrowDown')).toBe(false)
      expect(press('z', { metaKey: true })).toBe(false)
      expect(keeper).toHaveBeenCalledTimes(2)
    } finally {
      window.removeEventListener('keydown', keeper)
    }
    const made = editor('made')
    hold.landIn('made')
    made.focus()
    await tick()
    expect(insert.mock.calls.map(([, , text]) => text).join('')).toBe('ma d')
    // The hold is over: a letter on the page is the keeper's again.
    made.blur()
    expect(press('x')).toBe(false)
  })

  it('puts the letters typed on the page back into the row being left when the Enter is refused', () => {
    // The insertion lands where focus is at the call: the row being left.
    const { into, left, hold } = beginRecording()
    expect(typeIn(left, 'm')).toBe(true)
    left.blur()
    expect(document.activeElement).toBe(document.body)
    expect(press('a')).toBe(true)
    expect(press('p')).toBe(true)
    hold.release()
    expect(into).toEqual([{ text: 'map', at: left }])
  })

  it('puts them into the row being left mounted again, when its first editor is gone', () => {
    const { into, left, hold } = beginRecording()
    left.remove()
    left.blur()
    const again = editor('left')
    expect(press('o')).toBe(true)
    expect(press('k')).toBe(true)
    hold.release()
    expect(into).toEqual([{ text: 'ok', at: again }])
  })

  it('holds letters typed once the focus keeper put the caret in the row being left mounted again', async () => {
    const { insert, left, hold } = begin()
    expect(typeIn(left, 'm')).toBe(true)
    // The row being left is mounted again, and the keeper's restore puts the
    // caret in its new editor before the new row takes it.
    left.remove()
    left.blur()
    const again = editor('left')
    again.focus()
    expect(typeIn(again, 'a')).toBe(true)
    expect(typeIn(again, 'p')).toBe(true)
    const made = editor('made')
    hold.landIn('made')
    made.focus()
    await tick()
    expect(insert.mock.calls.map(([, , text]) => text).join('')).toBe('map')
    // The hold is over: typing in the row is its own again.
    expect(typeIn(again, 'x')).toBe(false)
  })

  it('puts them back into the editor the keeper restored when the Enter is refused', () => {
    const { into, left, hold } = beginRecording()
    left.remove()
    left.blur()
    const again = editor('left')
    again.focus()
    expect(typeIn(again, 'o')).toBe(true)
    expect(typeIn(again, 'k')).toBe(true)
    hold.release()
    expect(into).toEqual([{ text: 'ok', at: again }])
  })

  it('presses an Enter held among the letters in the new row, and types what follows in the row it makes (backlog #1991)', async () => {
    const { into, left, hold } = beginRecording()
    const enterOnLeft = vi.fn()
    left.addEventListener('keydown', enterOnLeft)
    typeIn(left, 'a')
    expect(press('Enter')).toBe(true)
    typeIn(left, 'b')
    // The row being left never sees the second Enter.
    expect(enterOnLeft).not.toHaveBeenCalled()
    const made = editor('made')
    let next: ReturnType<typeof holdEnterTyping> | null = null
    made.addEventListener('keydown', () => {
      next = holdEnterTyping(made)
    })
    hold.landIn('made')
    made.focus()
    await tick()
    expect(into).toEqual([{ text: 'a', at: made }])
    const third = editor('third')
    present(next as ReturnType<typeof holdEnterTyping> | null).landIn('third')
    third.focus()
    await tick()
    expect(into).toEqual([
      { text: 'a', at: made },
      { text: 'b', at: third },
    ])
  })

  it('types on in the row when a held Enter makes none, and leaves an Enter with a modifier alone', () => {
    const { into, left, hold } = beginRecording()
    typeIn(left, 'a')
    expect(press('Enter', { shiftKey: true })).toBe(false)
    press('Enter')
    typeIn(left, 'b')
    hold.release()
    expect(into).toEqual([{ text: 'ab', at: left }])
  })

  it('leaves typing in another row with an editor of its own to that row', () => {
    const left = editor('left')
    const other = editor('other')
    left.focus()
    const hold = holdEnterTyping(left)
    other.focus()
    expect(typeIn(other, 'q')).toBe(false)
    hold.release()
  })

  it('leaves a key pressed in another editor to that editor', () => {
    const left = editor('left')
    const other = editor('other')
    left.focus()
    const hold = holdEnterTyping(left)
    other.focus()
    expect(press('q')).toBe(false)
    hold.release()
  })
})
