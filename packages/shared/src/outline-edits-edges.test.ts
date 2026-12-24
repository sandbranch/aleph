import { describe, expect, it } from 'vitest'
import { applyOutlineOps, dropEdit, movesInsideItself, outdentEdit, rowsMovedBy, swapEdit, swapNeighbours, tickEdit } from './outline-edits.js'
import { removeEdit } from './outline-remove.js'
import { facts, outline, ranked, row } from './outline-test-rows.js'
import { present } from './present.js'
import type { BlockWithPlacement } from './types/block.js'
import type { MoveOp, OutlineOp } from './types/outline-edit.js'

// The cases of the row gestures that the walks never make (S18 of the test
// audit, what step 12 left open): a move under the row itself, the rows an
// undo of a delete shows again, a move past rows drawn elsewhere, two rows at
// one position, and a repeating task. Each fails with its rule changed.

const at = (r: BlockWithPlacement, position: string): BlockWithPlacement => ({ ...r, placement: { ...r.placement, position } })
const moveOf = (r: BlockWithPlacement, parentId: string, position: string): MoveOp => ({
  kind: 'move',
  placementId: r.placement.id,
  blockId: r.block.id,
  from: { parentId: r.placement.parentId, position: r.placement.position },
  to: { parentId, position },
})
const ids = (rows: readonly BlockWithPlacement[] | undefined) => present(rows).map((r) => r.block.id)
function moves(ops: readonly OutlineOp[]): MoveOp[] {
  return ops.flatMap((op) => (op.kind === 'move' ? [op] : []))
}

describe('a move under the row itself', () => {
  it('is inside itself when the new parent is the row’s own block, with no rows under it', () => {
    const { c, lists } = outline()
    expect(movesInsideItself(lists, [moveOf(c, 'c', 'a0')])).toBe(true)
  })
})

describe('the rows an undo of a delete shows again', () => {
  it('are the rows a delete takes away, as the lists held them before it, by placement', () => {
    const { c, lists } = outline()
    const made = present(removeEdit(c))
    const kept = rowsMovedBy(lists, made.edit.ops)
    expect([...kept.keys()]).toEqual(['p-c'])
    expect(kept.get('p-c')).toBe(c)
  })

  it('land the row back where it stood when the undo brings it back', () => {
    const { c, lists } = outline()
    const made = present(removeEdit(c))
    const kept = rowsMovedBy(lists, made.edit.ops)
    const gone = applyOutlineOps(lists, made.edit.ops)
    expect(ids(gone.get('home'))).toEqual(['a', 'b'])
    const after = new Map<string, readonly BlockWithPlacement[]>([...lists, ...gone])
    const back = applyOutlineOps(after, [{ kind: 'restore', blockId: 'c', placementId: 'p-c', parentId: 'home', position: 'a2' }], kept)
    expect(ids(back.get('home'))).toEqual(['a', 'b', 'c'])
    expect(present(present(back.get('root'))[0]).facts).toMatchObject({ children: 3 })
  })
})

describe('a move past rows drawn elsewhere', () => {
  // home's rows in the file: x, a, b, c, d; only a and c are drawn beside each other.
  const x = row('x', 'home', 'Zz')
  const d = row('d', 'home', 'a3')

  it('lands up right after the row before its target in the file', () => {
    const { a, b, c } = outline()
    expect(swapNeighbours(c, [x, a, b, c, d], 'up', [a, c])).toEqual({ target: a, low: x, high: a })
  })

  it('lands down right before the row after its target in the file', () => {
    const { a, b, c } = outline()
    expect(swapNeighbours(a, [x, a, b, c, d], 'down', [a, c])).toEqual({ target: c, low: c, high: d })
  })

  it('goes the main process’s way when the row drawn beside it is not in the file’s list', () => {
    const { a, b, c } = outline()
    const stray = row('stray', 'elsewhere', 'a0')
    expect(swapNeighbours(a, [a, b, c], 'down', [a, stray])).toBeNull()
  })

  it('goes the main process’s way for a row its list does not hold', () => {
    const { a, b, c } = outline()
    expect(swapEdit(a, [b, c], 'down', undefined, [a, b, c])).toBeNull()
  })
})

describe('two rows at one position', () => {
  it('a row landed among them goes after both, as the read orders them', () => {
    const { a, b, c, lists } = outline()
    const twin = at(c, 'a1')
    const held = new Map(lists).set('home', [a, b, twin])
    const made = row('n', 'home', 'a1', { facts: facts(0) })
    const out = applyOutlineOps(
      held,
      [{ kind: 'create', blockId: 'n', placementId: 'p-n', parentId: 'home', position: 'a1', content: 'n', at: 1, task: null }],
      new Map([['p-n', made]]),
    )
    expect(ids(out.get('home'))).toEqual(['a', 'b', 'c', 'n'])
  })

  it('a swap between them goes the main process’s way', () => {
    const { a, b, c } = outline()
    expect(swapEdit(a, [a, b, at(c, 'a1')], 'down')).toBeNull()
  })

  it('each row of a drop takes a position of its own, in the order dropped', () => {
    const { a, b, c, lists } = outline()
    const made = present(dropEdit([b, c], 'a', a, present(lists.get('a')), null))
    const positions = moves(made.edit.ops).map((op) => op.to.position)
    expect(positions).toHaveLength(2)
    expect(new Set(positions).size).toBe(2)
    expect(present(positions[0]) < present(positions[1])).toBe(true)
    expect(present(positions[0]) > 'a0').toBe(true)
  })
})

describe('a drop’s and a Shift+Tab’s edges', () => {
  it('a drop before a row its list no longer shows lands at the end', () => {
    const { a, c, lists } = outline()
    const made = present(dropEdit([a], 'home', null, present(lists.get('home')), 'p-gone'))
    const op = present(moves(made.edit.ops)[0])
    expect(op.to.position > c.placement.position).toBe(true)
    expect(ids(applyOutlineOps(lists, made.edit.ops).get('home'))).toEqual(['b', 'c', 'a'])
  })

  it('a drop of a node into a list that holds it already goes the main process’s way', () => {
    const { a, a1, lists } = outline()
    const elsewhere = { ...a1, placement: { ...a1.placement, id: 'p-a1-home', parentId: 'home', position: 'a3' } }
    expect(dropEdit([elsewhere], 'a', a, present(lists.get('a')), null)).toBeNull()
  })

  it('Shift+Tab into a list that holds the node already goes the main process’s way', () => {
    const { a, a1, b, c } = outline()
    const second = { ...a1, placement: { ...a1.placement, id: 'p-a1-home', parentId: 'home', position: 'a3' } }
    expect(outdentEdit(a1, a, [a, b, c, second], false)).toBeNull()
  })

  it('a move into another list leaves the place it held in a view behind, and a move within one keeps it', () => {
    const { a, b, c, lists } = outline()
    const sorted = ranked(c, 2)
    const held = new Map(lists).set('home', [a, b, sorted])
    const into = applyOutlineOps(held, [moveOf(sorted, 'a', 'a1')])
    expect(present(into.get('a')).find((r) => r.block.id === 'c')?.view).toBeUndefined()
    const within = applyOutlineOps(held, [moveOf(sorted, 'home', 'Zz')])
    expect(present(within.get('home')).find((r) => r.block.id === 'c')?.view).toEqual(sorted.view)
  })

  it('a move within one list changes that list alone: its parent’s counts stay as they were', () => {
    const { a, lists } = outline()
    const out = applyOutlineOps(lists, [moveOf(a, 'home', 'a3')])
    expect([...out.keys()]).toEqual(['home'])
  })
})

describe('a repeating task', () => {
  it('lands at the key when its box goes from none to done: only a task to do moves its dates on', () => {
    const repeating = row('again', 'home', 'a3', { facts: { ...facts(0), repeats: true } })
    expect(present(tickEdit(repeating, 'done', 7)).edit.ops).toEqual([{ kind: 'task', blockId: 'again', before: null, after: 'done', at: 7 }])
  })
})
