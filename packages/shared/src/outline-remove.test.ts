import { describe, expect, it } from 'vitest'
import { applyOutlineOps } from './outline-edits.js'
import { removeEdit } from './outline-remove.js'
import { facts, outline, row } from './outline-test-rows.js'
import { present } from './present.js'
import type { BlockWithPlacement } from './types/block.js'

// home: a (a1 under it, a1 holding a2), b, c.
function withGrandchild() {
  const { a, b, c, home } = outline()
  const a1 = row('a1', 'a', 'a0', { facts: facts(1) })
  const a2 = row('a2', 'a1', 'a0', { facts: facts(0) })
  const lists = new Map<string, readonly BlockWithPlacement[]>([
    ['root', [home]],
    ['home', [a, b, c]],
    ['a', [a1]],
    ['a1', [a2]],
  ])
  return { a, a1, a2, lists, rowsOf: (id: string) => lists.get(id) }
}

describe('a row with rows taken away at the key (#1958)', () => {
  it('goes with every row under it, their lists kept for the undo, when the window holds them all', () => {
    const { a, a1, a2, lists, rowsOf } = withGrandchild()
    const made = present(removeEdit(a, undefined, rowsOf))
    expect(made.edit.ops).toEqual([{ kind: 'trash', blockId: 'a', placementId: 'p-a', parentId: 'home' }])
    expect([...(made.under ?? [])]).toEqual([
      ['a', [a1]],
      ['a1', [a2]],
    ])
    // The window takes the row out of its list, and counts it out of home: the lists under it go with it, as they were.
    expect([...applyOutlineOps(lists, made.edit.ops).keys()]).toEqual(['home', 'root'])
  })

  it('waits for the main process when the window doesn’t hold a list under it whole', () => {
    const { a, rowsOf } = withGrandchild()
    expect(removeEdit(a)).toBeNull()
    expect(removeEdit(a, undefined, (id) => (id === 'a1' ? undefined : rowsOf(id)))).toBeNull()
    // A list short of the row's count: one held in part, or kept short by a view's filter.
    expect(removeEdit(a, undefined, (id) => (id === 'a1' ? [] : rowsOf(id)))).toBeNull()
  })

  it('waits for the main process when a row under it is held elsewhere, or a view hides rows under it', () => {
    const { a, a2, rowsOf } = withGrandchild()
    // The lists with the row under a1, or a1 itself, as `changed`.
    const withA2 = (changed: BlockWithPlacement) => (id: string) => (id === 'a1' ? [changed] : rowsOf(id))
    expect(removeEdit(a, undefined, withA2({ ...a2, tags: ['errand'] }))).toBeNull()
    expect(removeEdit(a, undefined, withA2({ ...a2, placementCount: 2 }))).toBeNull()
    expect(removeEdit(a, undefined, withA2({ ...a2, propValueRefCount: 1 }))).toBeNull()
    expect(removeEdit(a, undefined, withA2({ ...a2, referenceCount: 2 }))).toBeNull()
    const hides = row('a1', 'a', 'a0', { facts: facts(1), hideDone: true })
    expect(removeEdit(a, undefined, (id) => (id === 'a' ? [hides] : rowsOf(id)))).toBeNull()
  })

  it('takes a row with no rows as before, with or without the lists', () => {
    const { c, lists } = outline()
    expect(present(removeEdit(c)).under).toBeUndefined()
    expect(present(removeEdit(c, undefined, (id) => lists.get(id))).under).toBeUndefined()
  })
})
