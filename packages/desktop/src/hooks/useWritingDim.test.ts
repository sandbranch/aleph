// Writing mode's dimming (docs/plans/writing-mode.md, part 3): what a focus
// that moved means for the caret's row, and when the dimming shows. The
// painted result (opacity of each row, both themes, the lift and the return)
// is held by e2e/writing-mode.spec.ts.

import { describe, expect, it } from 'vitest'
import { dimShows, focusMeaning } from './useWritingDim.js'

function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('the test page lacks an element')
  return value
}

function page(): { page: HTMLElement; row: HTMLElement; editor: HTMLElement; gap: HTMLElement } {
  document.body.innerHTML = `
    <div class="app-main"><div class="app-main-inner">
      <div class="hoist-title-wrapper"><div id="title" contenteditable></div></div>
      <button id="gap"></button>
      <div class="outline-item-row"><div id="editor" contenteditable></div></div>
    </div></div>
    <div class="overlay-surface"><button id="item"></button></div>`
  const main = must(document.querySelector<HTMLElement>('.app-main'))
  return {
    page: main,
    row: must(document.querySelector<HTMLElement>('.outline-item-row')),
    editor: must(document.getElementById('editor')),
    gap: must(document.getElementById('gap')),
  }
}

describe('focusMeaning', () => {
  it('names the row a focus landed in, the title included', () => {
    const p = page()
    expect(focusMeaning(p.editor, p.page)).toEqual({ kind: 'row', row: p.row })
    const title = must(document.getElementById('title'))
    expect(focusMeaning(title, p.page).kind).toBe('row')
  })

  it('keeps the row while a menu or the palette holds the focus', () => {
    const p = page()
    expect(focusMeaning(must(document.getElementById('item')), p.page)).toEqual({ kind: 'keep' })
    expect(focusMeaning(document.body, p.page)).toEqual({ kind: 'keep' })
  })

  it('clears the caret when the focus lands on the page between rows', () => {
    const p = page()
    expect(focusMeaning(p.gap, p.page)).toEqual({ kind: 'clear' })
  })
})

describe('dimShows', () => {
  it('needs a row with the caret and no lift', () => {
    const row = document.createElement('div')
    expect(dimShows({ lifted: false, caretRow: row })).toBe(true)
    expect(dimShows({ lifted: true, caretRow: row })).toBe(false)
    expect(dimShows({ lifted: false, caretRow: null })).toBe(false)
  })
})
