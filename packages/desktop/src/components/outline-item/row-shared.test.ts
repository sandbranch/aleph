// The text a delete at the key takes from the editors of the rows under the
// row it deletes (`typedUnder`, backlog #1967): what an undo shows them with,
// where their lists still hold the text from before the typing's save.

import { afterEach, describe, expect, it } from 'vitest'
import type { BlockWithPlacement } from '@aleph/shared'
import { blockRow } from '../../../test-support/block-rows.js'
import { typedUnder } from './row-shared.js'

/** A row whose list holds `content`. */
function row(id: string, content: string): BlockWithPlacement {
  return blockRow(id, { content })
}

/** A row's `.outline-item` with its editor showing `text`, and the items under it. jsdom has no `isContentEditable`: it is set. */
function item(id: string, text: string, under: HTMLElement[] = [], editable = true): HTMLElement {
  const el = document.createElement('div')
  el.className = 'outline-item'
  const rowEl = document.createElement('div')
  rowEl.className = 'outline-item-row'
  const editor = document.createElement('div')
  editor.className = 'block-editor-input'
  editor.dataset.blockId = id
  editor.textContent = text
  Object.defineProperty(editor, 'isContentEditable', { value: editable })
  rowEl.append(editor)
  const children = document.createElement('div')
  children.className = 'outline-item-children'
  children.append(...under)
  el.append(rowEl, children)
  return el
}

const editorOf = (root: HTMLElement, id: string) => root.querySelector(`[data-block-id="${id}"]`)

afterEach(() => {
  document.body.replaceChildren()
})

describe('the text the rows under a deleted row hold in their editors', () => {
  it('reads each row under it at any depth, by block, as its editor holds it', () => {
    const root = item('bravo', 'Bravo', [item('b1', 'b1 typed', [item('b11', 'deep typed')]), item('b2', 'b2')])
    document.body.append(root)
    const under = new Map([
      ['bravo', [row('b1', 'b1'), row('b2', 'b2')]],
      ['b1', [row('b11', 'deep')]],
    ])
    expect(typedUnder(editorOf(root, 'bravo'), under)).toEqual(
      new Map([
        ['b1', 'b1 typed'],
        ['b2', 'b2'],
        ['b11', 'deep typed'],
      ]),
    )
  })

  it('leaves out a row with no editor open, one that is read only, and the editors of rows outside it', () => {
    const outside = item('elsewhere', 'outside typed')
    const root = item('bravo', 'Bravo', [item('b2', 'read only', [], false)])
    document.body.append(root, outside)
    const under = new Map([['bravo', [row('b1', 'b1'), row('b2', 'b2'), row('elsewhere', 'outside')]]])
    expect(typedUnder(editorOf(root, 'bravo'), under)).toEqual(new Map())
  })

  it('reads nothing with no lists under the row, or no editor for it', () => {
    const root = item('bravo', 'Bravo', [item('b1', 'b1 typed')])
    document.body.append(root)
    expect(typedUnder(editorOf(root, 'bravo'), undefined)).toEqual(new Map())
    expect(typedUnder(null, new Map([['bravo', [row('b1', 'b1')]]]))).toEqual(new Map())
  })
})
