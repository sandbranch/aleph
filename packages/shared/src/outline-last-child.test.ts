// A row made last under a page at the key (backlog #1885): after the last
// row the window shows, or first on a page with none, dressed with what the
// page's tags give its rows; null where the main process places the row.

import { describe, expect, it } from 'vitest'
import { applyOutlineOps } from './outline-edits.js'
import { lastChildEdit } from './outline-last-child.js'
import { facts, outline, row } from './outline-test-rows.js'
import { present } from './present.js'
import type { MadeUnder } from './types/outline-edit.js'

const made = { blockId: 'n', placementId: 'p-n', at: 7 }
const page = { id: 'home', kind: null }

/** A #meeting's rows take #agenda, which makes them tasks and seeds two rows from its Template. */
const agenda: MadeUnder = {
  tags: ['agenda'],
  task: 'todo',
  placementCount: 2,
  propValueRefCount: 0,
  referenceCount: 1,
  isClone: false,
  facts: { places: 1, fields: 'held', children: 2, tasks: { done: 0, total: 0 } },
  givesTags: false,
  reads: ['home'],
}

describe('a row made last under a page, at the key', () => {
  it('makes an empty row after the last row the window shows, and its parent counts it', () => {
    const { c, lists } = outline()
    const end = present(lastChildEdit(page, c, made))
    expect(end.edit.ops).toEqual([{ kind: 'create', blockId: 'n', placementId: 'p-n', parentId: 'home', position: 'a3', content: '', at: 7, task: null }])
    const out = applyOutlineOps(lists, end.edit.ops, end.rows)
    expect(present(out.get('home')).map((r) => r.block.id)).toEqual(['a', 'b', 'c', 'n'])
    expect(present(present(out.get('root'))[0]).facts).toMatchObject({ children: 4 })
  })

  it('makes the first row of a page with none in the list it lends', () => {
    const end = present(lastChildEdit({ id: 'empty', kind: null }, null, made))
    const out = applyOutlineOps(new Map([...end.lists]), end.edit.ops, end.rows)
    expect(present(out.get('empty')).map((r) => [r.block.id, r.placement.position])).toEqual([['n', 'a0']])
  })

  it('dresses the row with the tags the page gives its rows, their box and their Template rows', () => {
    const { c } = outline()
    const end = present(lastChildEdit(page, c, made, undefined, agenda))
    const made_ = present(present(end.rows).get('p-n'))
    expect([made_.tags, made_.block.task, made_.facts?.children]).toEqual([['agenda'], 'todo', 2])
    // The op leaves the box to the tag: the main process gives it.
    expect(end.edit.ops[0]).toMatchObject({ task: null })
  })

  it('leaves to the main process a page of another kind or with a view, an end it hasn’t read, and a box the tags tick', () => {
    const { c } = outline()
    expect(lastChildEdit({ id: 'home', kind: 'search' }, c, made)).toBeNull()
    expect(
      lastChildEdit(
        {
          id: 'home',
          kind: null,
          view: { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
        },
        c,
        made,
      ),
    ).toBeNull()
    expect(lastChildEdit(page, undefined, made)).toBeNull()
    expect(lastChildEdit(page, c, made, undefined, { ...agenda, task: 'done' })).toBeNull()
  })

  it('places the row clear of a done task the page hides past its last row', () => {
    const last = row('x', 'home', 'a0', { facts: facts(0) })
    const end = present(lastChildEdit(page, last, made, (key) => (key === 'home' ? ['a2'] : undefined)))
    const position = present(end.edit.ops[0]?.kind === 'create' ? end.edit.ops[0].position : null)
    expect(position > 'a0' && position < 'a2').toBe(true)
  })
})
