import { describe, expect, it } from 'vitest'
import {
  applyOutlineOps,
  childEdit,
  configMoveRefused,
  configRowOf,
  configSplitEdit,
  configSplitRefused,
  copyEdit,
  dropEdit,
  idLinks,
  indentEdit,
  linesEdit,
  mergeEdit,
  movesDoneOutOfSight,
  movesInsideItself,
  outdentEdit,
  restoredOwnLists,
  rowsEdit,
  rowsMovedBy,
  slotEdit,
  splitEdit,
  tickEdit,
  withFillTokens,
  type Merge,
} from './outline-edits.js'
import { removeEdit } from './outline-remove.js'
import { facts, outline, ranked, row } from './outline-test-rows.js'
import type { BlockWithPlacement } from './types/block.js'
import type { RowFacts } from './types/row-facts.js'
import type { TaskState } from './types/block.js'
import type { MadeUnder, OutlineOp } from './types/outline-edit.js'
import { FIELDS_KIND, TEMPLATE_KIND } from './types/block.js'
import { LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID } from './constants/index.js'
import { present } from './present.js'

// A gesture's move under a new parent carries a token, which names the
// fill from the row above it makes (docs/plans/field-from-parent.md).
describe('a move’s fill token', () => {
  const move = (from: string, to: string, extra: { fill?: string; unfill?: string } = {}) =>
    ({ kind: 'move' as const, placementId: `p-${from}-${to}`, blockId: 'r', from: { parentId: from, position: 'a0' }, to: { parentId: to, position: 'b0' }, ...extra })
  let n = 0
  const token = () => `t${++n}`

  it('goes on each move under a new parent, and on nothing else', () => {
    n = 0
    const edit = { ops: [move('a', 'b'), move('a', 'a'), { kind: 'text' as const, blockId: 'r', content: 'x', before: '', at: 1 }, move('b', 'c')] }
    const out = withFillTokens(edit, token)
    expect(out.ops.map((op) => (op.kind === 'move' ? op.fill ?? null : null))).toEqual(['t1', null, null, 't2'])
  })

  it('leaves a move that carries one, or an undo’s move back, as it is', () => {
    const edit = { ops: [move('a', 'b', { fill: 'kept' }), move('b', 'a', { unfill: 'kept' })] }
    expect(withFillTokens(edit, token)).toBe(edit)
  })
})

describe('Tab at the key', () => {
  it('moves the row last under the row above, and counts it there', () => {
    const { a, b, lists } = outline()
    const made = present(indentEdit(b, a, present(lists.get('a'))))
    const out = applyOutlineOps(lists, made.edit.ops)
    expect(present(out.get('home')).map((r) => r.block.id)).toEqual(['a', 'c'])
    expect(present(out.get('a')).map((r) => r.block.id)).toEqual(['a1', 'b'])
    expect(present(present(out.get('a'))[1]).placement.parentId).toBe('a')
    // The row above gains a row and a done task; home loses them.
    expect(present(present(out.get('home'))[0]).facts).toMatchObject({ children: 2, tasks: { done: 1, total: 1 } })
    expect(present(present(out.get('root'))[0]).facts).toMatchObject({ children: 2, tasks: { done: 0, total: 0 } })
  })

  it('takes a closed row with no rows as an empty list, and a closed one with rows as unread', () => {
    const { b, c } = outline()
    const made = present(indentEdit(c, b, null))
    expect(made.lists.get('b')).toEqual([])
    const withRows = row('w', 'home', 'a1', { facts: facts(2) })
    expect(indentEdit(c, withRows, null)).toBeNull()
  })

  it('leaves a clone above, a list a view orders, and a second place of a node to the main process', () => {
    const { a, b, lists } = outline()
    expect(indentEdit(b, { ...a, isClone: true }, present(lists.get('a')))).toBeNull()
    expect(indentEdit(b, row('v', 'home', 'a0', { hideDone: true, facts: facts(0) }), [])).toBeNull()
    expect(indentEdit(b, a, [row('b', 'a', 'a0')])).toBeNull()
  })

  it('leaves a done task out of a parent whose view hides done tasks', () => {
    const { b, lists } = outline()
    const hiding = row('h', 'home', 'a05', { hideDone: true, facts: facts(0) })
    const held = new Map(lists)
    held.set('home', [...present(lists.get('home')), hiding])
    const op = { kind: 'move' as const, placementId: b.placement.id, blockId: 'b', from: { parentId: 'home', position: 'a1' }, to: { parentId: 'h', position: 'a0' } }
    const out = applyOutlineOps(held, [op])
    expect(present(present(out.get('home')).find((r) => r.block.id === 'h')).facts).toMatchObject({ children: 0 })
  })
})

describe('Shift+Tab at the key', () => {
  it('moves the row right after its parent', () => {
    const { a, a1, lists } = outline()
    const made = present(outdentEdit(a1, a, present(lists.get('home')), false))
    const out = applyOutlineOps(lists, made.edit.ops)
    expect(present(out.get('home')).map((r) => r.block.id)).toEqual(['a', 'a1', 'b'].concat('c'))
    expect(out.get('a')).toEqual([])
  })

  it('leaves an emptied wrapper and two rows at one position to the main process', () => {
    const { a, a1, b, lists } = outline()
    expect(outdentEdit(a1, a, present(lists.get('home')), true)).toBeNull()
    expect(outdentEdit(a1, a, [a, { ...b, placement: { ...b.placement, position: 'a0' } }], false)).toBeNull()
  })
})

describe('a list read before an edit', () => {
  it('is brought up to it from the moved row as the edit found it', () => {
    const { a, b, lists } = outline()
    const made = present(indentEdit(b, a, present(lists.get('a'))))
    const known = rowsMovedBy(lists, made.edit.ops)
    // The read holds `a`'s rows alone, from before the edit.
    const read = new Map<string, readonly BlockWithPlacement[]>([['a', present(lists.get('a'))]])
    const out = applyOutlineOps(read, made.edit.ops, known)
    expect(present(out.get('a')).map((r) => r.block.id)).toEqual(['a1', 'b'])
  })
})

describe('a row under its own subtree', () => {
  it('is found in the lists the window shows', () => {
    const { a, a1, lists } = outline()
    const op = { kind: 'move' as const, placementId: a.placement.id, blockId: 'a', from: { parentId: 'home', position: 'a0' }, to: { parentId: a1.block.id, position: 'a0' } }
    expect(movesInsideItself(lists, [op])).toBe(true)
    expect(movesInsideItself(lists, [{ ...op, to: { parentId: 'c', position: 'a0' } }])).toBe(false)
  })
})

describe('Enter at the key', () => {
  const made = { blockId: 'n', placementId: 'p-n', at: 7 }

  it('cuts the row to its head and makes a row after it with the tail, counted in its parent', () => {
    const { b, lists } = outline()
    const split = present(splitEdit({ row: b, list: present(lists.get('home')), children: null, head: 'b', tail: 'tail', before: 'btail', where: 'after', made, task: 'todo' }))
    expect(split.edit.ops.map((op) => op.kind)).toEqual(['text', 'create'])
    const out = applyOutlineOps(lists, split.edit.ops, split.rows)
    expect(present(out.get('home')).map((r) => r.block.content)).toEqual(['a', 'b', 'tail', 'c'])
    const row = present(present(out.get('home'))[2])
    expect(row.block).toEqual({ id: 'n', content: 'tail', type: null, kind: null, createdAt: 7, updatedAt: 7, task: 'todo' })
    expect(row.placement).toMatchObject({ id: 'p-n', parentId: 'home', createdAt: 7, isReference: false })
    expect(present(present(out.get('home'))[1]).block).toMatchObject({ content: 'b', updatedAt: 7 })
    // home counts one row more, and one task more.
    expect(present(present(out.get('root'))[0]).facts).toMatchObject({ children: 4, tasks: { done: 1, total: 2 } })
  })

  it('makes an empty row above at the row’s start, its text left as it is', () => {
    const { b, lists } = outline()
    const split = present(splitEdit({ row: b, list: present(lists.get('home')), children: null, head: '', tail: 'b', before: 'b', where: 'above', made, task: null }))
    expect(split.edit.ops.map((op) => op.kind)).toEqual(['create'])
    expect(present(applyOutlineOps(lists, split.edit.ops, split.rows).get('home')).map((r) => r.block.content)).toEqual(['a', '', 'b', 'c'])
  })

  it('cuts a selection from the row’s start out: an empty row above, the row keeping what followed, one edit', () => {
    const { b, lists } = outline()
    const split = present(splitEdit({ row: b, list: present(lists.get('home')), children: null, head: '', tail: ' two', before: 'one two', where: 'above', made, task: null }))
    expect(split.edit.ops.map((op) => op.kind)).toEqual(['text', 'create'])
    expect(split.edit.ops[0]).toMatchObject({ kind: 'text', blockId: 'b', content: ' two', before: 'one two' })
    const out = applyOutlineOps(lists, split.edit.ops, split.rows)
    expect(present(out.get('home')).map((r) => r.block.content)).toEqual(['a', '', ' two', 'c'])
  })

  it('writes no text for a tag’s name cut at its start: the name changes by typing', () => {
    const { b, lists } = outline()
    expect(configSplitEdit('tag', { row: b, list: present(lists.get('home')), children: null, head: '', tail: 'two', before: 'one two', where: 'above', made, task: null })).toBeNull()
  })

  it('makes the first row among the row’s own, and tints the tail’s links from the row’s', () => {
    const { a, lists } = outline()
    const linked = { ...a, facts: { ...present(a.facts), links: { x: ['idea'] } } }
    const split = present(splitEdit({ row: linked, list: present(lists.get('home')), children: present(lists.get('a')), head: 'a', tail: 'see [[id:x][X]]', before: 'asee [[id:x][X]]', where: 'first', made, task: null }))
    const out = applyOutlineOps(lists, split.edit.ops, split.rows)
    expect(present(out.get('a')).map((r) => r.block.id)).toEqual(['n', 'a1'])
    expect(present(present(out.get('a'))[0]).facts?.links).toEqual({ x: ['idea'] })
    expect(present(present(out.get('a'))[0]).block.type).toBe('link')
  })

  it('leaves a link whose node’s tags it doesn’t hold, and a row a view orders, to the main process', () => {
    const { b, lists } = outline()
    expect(splitEdit({ row: b, list: present(lists.get('home')), children: null, head: 'b', tail: '[[id:y][Y]]', before: 'b[[id:y][Y]]', where: 'after', made, task: null })).toBeNull()
    const viewed = { ...b, view: { rank: 0, group: null, sorted: true } }
    expect(splitEdit({ row: viewed, list: present(lists.get('home')), children: null, head: 'b', tail: 't', before: 'bt', where: 'after', made, task: null })).toBeNull()
  })
})

describe('Shift+Enter at the key', () => {
  const made = { blockId: 'n', placementId: 'p-n', at: 7 }

  it('makes an empty row first under the row', () => {
    const { a, lists } = outline()
    const child = present(childEdit(a, present(lists.get('a')), made))
    expect(present(applyOutlineOps(lists, child.edit.ops, child.rows).get('a')).map((r) => r.block.id)).toEqual(['n', 'a1'])
  })

  it('makes a clone a wrapper first, and the row under it alone', () => {
    const { c, lists } = outline()
    const clone = { ...c, isClone: true, tags: ['idea'] }
    const held = new Map(lists)
    held.set('home', present(lists.get('home')).map((r) => (r.block.id === 'c' ? clone : r)))
    const child = present(childEdit(clone, null, made, { id: 'w', content: '[[id:c][c]]', at: 7 }))
    expect(child.edit.ops.map((op) => op.kind)).toEqual(['reify', 'create'])
    const out = applyOutlineOps(held, child.edit.ops, child.rows)
    const wrapper = present(present(out.get('home')).find((r) => r.block.id === 'w'))
    expect(wrapper.placement.id).toBe('p-c')
    expect(wrapper.facts).toMatchObject({ children: 1, links: { c: ['idea'] } })
    expect(present(out.get('w')).map((r) => r.block.id)).toEqual(['n'])
  })
})

// A link alone on a row is a place of its node (docs/plans/exact-clones.md).
// A gesture that makes one, takes one away, or writes a row into one or out
// of one lands at the key: the rows it makes, writes and takes away are as
// the read gives them, and the node's other rows take their clone mark with
// the change set, as a wrapper's node's do (P4, What lands with the change
// set).
describe('a link alone on a row, at the key', () => {
  const made = { blockId: 'n', placementId: 'p-n', at: 7 }
  const linkOnly = (r: BlockWithPlacement): BlockWithPlacement => ({ ...r, block: { ...r.block, content: '[[id:x][X]]' }, facts: { ...facts(0), links: { x: [] } } })

  it('makes one by Enter before a link, tinted from the row it came from', () => {
    const { b, lists } = outline()
    const linked = { ...b, block: { ...b.block, content: 'b [[id:x][X]]' }, facts: { ...facts(0), links: { x: ['idea'] } } }
    const split = present(splitEdit({ row: linked, list: present(lists.get('home')), children: null, head: 'b ', tail: '[[id:x][X]]', before: 'b [[id:x][X]]', where: 'after', made, task: null }))
    expect(split.edit.ops.map((op) => op.kind)).toEqual(['text', 'create'])
    const row = present(present(applyOutlineOps(lists, split.edit.ops, split.rows).get('home')).find((r) => r.block.id === 'n'))
    expect(row.block.content).toBe('[[id:x][X]]')
    expect(row).toMatchObject({ isClone: false, placementCount: 1, facts: { places: 1, links: { x: ['idea'] } } })
  })

  it('cuts a row to the link alone by Enter after it', () => {
    const { b, lists } = outline()
    const linked = { ...b, block: { ...b.block, content: '[[id:x][X]] more' }, facts: { ...facts(0), links: { x: [] } } }
    const split = present(splitEdit({ row: linked, list: present(lists.get('home')), children: null, head: '[[id:x][X]]', tail: 'more', before: '[[id:x][X]] more', where: 'after', made, task: null }))
    expect(split.edit.ops).toMatchObject([{ kind: 'text', blockId: 'b', content: '[[id:x][X]]' }, { kind: 'create', content: 'more' }])
  })

  it('makes one by a paste of lines, the row pasted into no longer one', () => {
    const { c, lists } = outline()
    const paste = present(linesEdit({ row: linkOnly(c), list: present(lists.get('home')), content: '[[id:x][X]] pasted', before: '[[id:x][X]]', contents: ['[[id:x][X]]'], made: [{ blockId: 'n', placementId: 'p-n' }], at: 7 }))
    expect(paste.edit.ops.map((op) => op.kind)).toEqual(['text', 'create'])
    expect(present(present(paste.rows).get('p-n')).facts?.links).toEqual({ x: [] })
  })

  it('makes one by a Duplicate', () => {
    const copy = present(rowsEdit({ parentId: 'home', lower: 'a2', upper: null, replace: null }, [{ content: '[[id:x][X]]', note: '', task: null, closedAt: null, links: { x: [] }, children: [] }], () => ({ blockId: 'n', placementId: 'p-n' }), 7))
    expect(copy.edit.ops).toMatchObject([{ kind: 'create', parentId: 'home', content: '[[id:x][X]]' }])
  })

  it('takes one away by Backspace, its editor emptied before its text was saved', () => {
    const { c } = outline()
    const remove = present(removeEdit({ ...linkOnly(c), tags: [], propValueRefCount: 0 }))
    expect(remove.edit.ops).toEqual([{ kind: 'trash', blockId: 'c', placementId: 'p-c', parentId: 'home' }])
  })

  it('takes one away by a merge, the row above taking its link and its tint', () => {
    const { b, c } = outline()
    const away = { ...linkOnly(c), tags: [], propValueRefCount: 0 }
    const merge = mergeEdit({ into: b, away, content: 'b[[id:x][X]]', before: 'b', note: null, intoRows: [], awayRows: [], at: 7 })
    if (merge === null || merge === 'refused') throw new Error('the merge went the main process’s way')
    expect(merge.edit.ops).toMatchObject([{ kind: 'text', blockId: 'b', content: 'b[[id:x][X]]', links: { x: [] } }, { kind: 'trash', blockId: 'c' }])
  })

  it('writes an empty row into one by a merge', () => {
    const { b, c } = outline()
    const empty = { ...b, block: { ...b.block, content: '' } }
    const away = { ...linkOnly(c), tags: [], propValueRefCount: 0 }
    const merge = mergeEdit({ into: empty, away, content: '[[id:x][X]]', before: '', note: null, intoRows: [], awayRows: [], at: 7 })
    if (merge === null || merge === 'refused') throw new Error('the merge went the main process’s way')
    expect(merge.edit.ops.map((op) => op.kind)).toEqual(['text', 'trash'])
  })
})

describe('a text’s links', () => {
  it('are its nodes once each, in id order, up to the first ]', () => {
    expect(idLinks('[[id:b][B]] and [[id:a][A]] and [[id:b]] [[file:x][X]] [[id:]]')).toEqual(['a', 'b'])
  })
})


describe('a list a view orders', () => {
  it('keeps its rows as they were for a text written: the read places the row', () => {
    const { b, lists } = outline()
    const held = new Map(lists)
    // b shows a second time, in a list sorted by text.
    held.set('sorted', [ranked({ ...b, placement: { ...b.placement, id: 'p-b2', parentId: 'sorted' } }, 0)])
    const out = applyOutlineOps(held, [{ kind: 'text', blockId: 'b', content: 'zzz', before: 'b', at: 9 }])
    expect(present(present(out.get('home')).find((r) => r.block.id === 'b')).block.content).toBe('zzz')
    expect(out.has('sorted')).toBe(false)
  })

  it('takes no tick at the key for a row it orders', () => {
    const { b } = outline()
    expect(tickEdit(ranked(b, 0), 'todo', 9)).toBeNull()
    expect(tickEdit(b, 'todo', 9)).not.toBeNull()
  })

  it('renumbers the rows below one that leaves it', () => {
    const { a, b, c } = outline()
    const held = new Map<string, readonly BlockWithPlacement[]>([
      ['home', [ranked(a, 2), ranked(b, 0), ranked(c, 1)]],
      ['a', []],
    ])
    const op = { kind: 'move' as const, placementId: 'p-b', blockId: 'b', from: { parentId: 'home', position: 'a1' }, to: { parentId: 'c', position: 'a0' } }
    const out = applyOutlineOps(held, [op])
    expect(present(out.get('home')).map((r) => [r.block.id, r.view?.rank])).toEqual([['a', 1], ['c', 0]])
  })
})

describe('done tasks a view hides', () => {
  const hiding = (r: BlockWithPlacement): BlockWithPlacement => ({
    ...r,
    block: { ...r.block, view: { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false } },
  })

  it('keep a done task moved under such a parent out of its list, and out of its count', () => {
    const { a, b, c, lists } = outline()
    const held = new Map(lists)
    held.set('home', [a, b, hiding(c)])
    held.set('c', [])
    const op = { kind: 'move' as const, placementId: 'p-b', blockId: 'b', from: { parentId: 'home', position: 'a1' }, to: { parentId: 'c', position: 'a0' } }
    const out = applyOutlineOps(held, [op])
    expect(out.get('c') ?? []).toEqual([])
    expect(present(present(out.get('home')).find((r) => r.block.id === 'c')).facts?.children).toBe(0)
  })

  it('leave a done task moved where a view may hide it to the main process', () => {
    const { a, b, c, lists } = outline()
    const op = { kind: 'move' as const, placementId: 'p-b', blockId: 'b', from: { parentId: 'home', position: 'a1' }, to: { parentId: 'c', position: 'a0' } }
    const held = new Map(lists)
    held.set('home', [a, b, hiding(c)])
    expect(movesDoneOutOfSight(held, [op], rowsMovedBy(held, [op]))).toBe(true)
    // Under a parent no list shows, the same.
    expect(movesDoneOutOfSight(lists, [{ ...op, to: { parentId: 'nowhere', position: 'a0' } }], rowsMovedBy(lists, [op]))).toBe(true)
    // A parent shown with no such view takes it.
    expect(movesDoneOutOfSight(lists, [op], rowsMovedBy(lists, [op]))).toBe(false)
  })

  it('keep a row whose view hides them from Backspace and a merge at the key', () => {
    const { b, c } = outline()
    expect(removeEdit({ ...hiding(c), tags: [], propValueRefCount: 0 })).toBeNull()
    expect(mergeEdit(merge(b, hiding(c)))).toBeNull()
  })
})

function merge(into: BlockWithPlacement, away: BlockWithPlacement, more: Partial<Merge> = {}): Merge {
  return {
    into,
    away: { ...away, tags: [], propValueRefCount: 0 },
    content: `${into.block.content}${away.block.content}`,
    before: into.block.content,
    note: null,
    awayRows: [],
    intoRows: [],
    at: 9,
    ...more,
  }
}

describe('a merge at the key', () => {
  it('tints a link the joined text gains as the leaving row tinted it', () => {
    const { a, c, lists } = outline()
    const away = { ...c, block: { ...c.block, content: 'see [[id:x][X]]' }, facts: { ...present(c.facts), links: { x: ['idea'] } } }
    const made = mergeEdit(merge(a, away))
    expect(made).not.toBeNull()
    expect(made).not.toBe('refused')
    const edit = made as Exclude<typeof made, null | 'refused'>
    const out = applyOutlineOps(lists, edit.edit.ops)
    expect(present(present(out.get('home')).find((r) => r.block.id === 'a')).facts?.links).toEqual({ x: ['idea'] })
  })

  it('leaves a text that would link to its own row to the main process, which keeps the label', () => {
    const { a, c } = outline()
    const away = { ...c, block: { ...c.block, content: 'with [[id:a][A]]' }, facts: { ...present(c.facts), links: { a: [] } } }
    expect(mergeEdit(merge(a, away))).toBeNull()
  })

  it('rings when a row the leaving row holds stands under the staying row already', () => {
    const { a, a1, c } = outline()
    const twin = { ...a1, placement: { ...a1.placement, id: 'p-a1-under-c', parentId: 'c' } }
    expect(mergeEdit(merge(a, c, { awayRows: [twin], intoRows: [a1] }))).toBe('refused')
  })

  it('leaves a file’s row, which its clippings may hold, to the main process', () => {
    const { a, c } = outline()
    const file = { ...c, block: { ...c.block, content: '[[file:assets/paper.pdf][paper.pdf]]' } }
    expect(mergeEdit(merge(a, file))).toBeNull()
  })
})

describe('a paste of lines at the key', () => {
  it('leaves a link the row’s own text gains to the main process', () => {
    const { b, lists } = outline()
    const pasted = {
      row: b,
      list: present(lists.get('home')),
      content: 'b[[id:y][Y]]',
      before: 'b',
      contents: ['line'],
      made: [{ blockId: 'n', placementId: 'p-n' }],
      at: 9,
    }
    expect(linesEdit(pasted)).toBeNull()
    expect(linesEdit({ ...pasted, content: 'b and more' })).not.toBeNull()
  })
})

describe('a move under a wrapper the edit makes', () => {
  it('is inside itself when the clone stood in the moved row’s own rows', () => {
    const { a, a1, lists } = outline()
    // a1 is a clone; a drop of `a` onto it makes a wrapper in its place.
    const reify = { kind: 'reify' as const, placementId: a1.placement.id, canonicalId: 'a1', wrapperId: 'w', content: '[[id:a1][a1]]', at: 9, wasReference: true }
    const move = { kind: 'move' as const, placementId: a.placement.id, blockId: 'a', from: { parentId: 'home', position: 'a0' }, to: { parentId: 'w', position: 'a0' } }
    expect(movesInsideItself(lists, [reify, move])).toBe(true)
  })
})

describe('a paste of whole rows at the key', () => {
  let n = 0
  const ids = () => {
    n += 1
    return { blockId: `new${n}`, placementId: `p-new${n}` }
  }
  const node = (content: string, more: Partial<import('./outline-edits.js').PastedNode> = {}) => ({
    content,
    note: '',
    task: null,
    closedAt: null,
    links: {},
    children: [],
    ...more,
  })

  it('makes each row after the target, its rows under it, counted in their parents', () => {
    const { a, b, lists } = outline()
    n = 0
    const made = present(rowsEdit(
      { parentId: 'home', lower: a.placement.position, upper: b.placement.position, replace: null },
      [node('one', { children: [node('one.a', { task: 'done', closedAt: 5 })] }), node('two', { note: 'a note' })],
      ids,
      9,
    ))
    expect(made.top.map((r) => r.blockId)).toEqual(['new1', 'new3'])
    const out = applyOutlineOps(new Map([...lists, ...made.lists]), made.edit.ops, made.rows)
    expect(present(out.get('home')).map((r) => r.block.content)).toEqual(['a', 'one', 'two', 'b', 'c'])
    expect(present(out.get('new1')).map((r) => r.block)).toEqual([
      { id: 'new2', content: 'one.a', type: null, kind: null, createdAt: 9, updatedAt: 9, task: 'done', closedAt: 5 },
    ])
    expect(present(present(out.get('home'))[1]).facts).toMatchObject({ children: 1, tasks: { done: 1, total: 1 } })
    expect(present(present(out.get('home'))[2]).block.note).toBe('a note')
    // home counts the two rows made at its top.
    expect(present(present(out.get('root'))[0]).facts).toMatchObject({ children: 5 })
  })

  it('takes the place of an empty row, which goes to the trash', () => {
    const { b, lists } = outline()
    n = 0
    const empty = { ...b, block: { ...b.block, content: '' } }
    const held = new Map(lists)
    held.set('home', present(lists.get('home')).map((r) => (r.block.id === 'b' ? empty : r)))
    const made = present(rowsEdit({ parentId: 'home', lower: 'a1', upper: 'a2', replace: empty }, [node('pasted')], ids, 9))
    expect(made.edit.ops.map((op) => op.kind)).toEqual(['trash', 'create'])
    expect(present(applyOutlineOps(held, made.edit.ops, made.rows).get('home')).map((r) => r.block.content)).toEqual(['a', 'pasted', 'c'])
  })
})

// A row made under a block whose tags give its rows a tag (P4, child tags):
// the window dresses it as the main process read such a row ahead
// (`made_under`), its text, ids and time its own.
describe('a row made under a block whose tags give its rows a tag', () => {
  const made = { blockId: 'n', placementId: 'p-n', at: 7 }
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

  it('takes the tags, their box, fields and Template rows, and its parent counts it as a task', () => {
    const { b, lists } = outline()
    const split = present(splitEdit({ row: b, list: present(lists.get('home')), children: null, head: 'b', tail: 'tail', before: 'btail', where: 'after', made, task: null, under: agenda }))
    const out = applyOutlineOps(lists, split.edit.ops, split.rows)
    const row = present(present(out.get('home'))[2])
    expect(row.block).toEqual({ id: 'n', content: 'tail', type: null, kind: null, createdAt: 7, updatedAt: 7, task: 'todo' })
    expect(row.tags).toEqual(['agenda'])
    expect(row).toMatchObject({ placementCount: 2, referenceCount: 1, isClone: false })
    expect(row.facts).toEqual({ places: 1, fields: 'held', children: 2, tasks: { done: 0, total: 0 }, links: {} })
    // The op leaves the box to the tag: the main process gives it.
    expect(split.edit.ops.find((op) => op.kind === 'create')).toMatchObject({ task: null })
    expect(present(present(out.get('root'))[0]).facts).toMatchObject({ children: 4, tasks: { done: 1, total: 2 } })
  })

  it('leaves a row whose box the tags tick, or one bringing a box they don’t give, to the main process', () => {
    const { b, lists } = outline()
    const split = (task: TaskState | null, under: MadeUnder) =>
      splitEdit({ row: b, list: present(lists.get('home')), children: null, head: 'b', tail: 't', before: 'bt', where: 'after', made, task, under })
    expect(split('todo', agenda)).not.toBeNull()
    expect(split(null, { ...agenda, task: 'done' })).toBeNull()
    expect(split('todo', { ...agenda, task: null })).toBeNull()
  })

  it('dresses Shift+Enter’s row and each row a paste of lines makes', () => {
    const { a, b, lists } = outline()
    const child = present(childEdit(a, present(lists.get('a')), made, undefined, undefined, agenda))
    expect(present(present(child.rows).get('p-n')).tags).toEqual(['agenda'])
    const lines = present(linesEdit({
      row: b,
      list: present(lists.get('home')),
      content: 'b one',
      before: 'b',
      contents: ['two', 'three'],
      made: [{ blockId: 'n1', placementId: 'p-n1' }, { blockId: 'n2', placementId: 'p-n2' }],
      at: 9,
      under: agenda,
    }))
    expect([...present(lines.rows).values()].map((r) => [r.block.content, r.tags, r.block.task])).toEqual([
      ['two', ['agenda'], 'todo'],
      ['three', ['agenda'], 'todo'],
    ])
  })

  it('dresses a paste’s rows at the top alone, and leaves rows with rows of their own to the main process while the tag gives rows or a tag', () => {
    const slot = { parentId: 'home', lower: 'a2', upper: null, replace: null }
    const leaf = { content: 'x', note: '', task: null, closedAt: null, links: {}, children: [] }
    const nested = { ...leaf, children: [{ ...leaf, content: 'y' }] }
    let n = 0
    const ids = () => ({ blockId: `m${++n}`, placementId: `p-m${n}` })
    const flat = present(rowsEdit({ ...slot, under: agenda }, [leaf], ids, 9))
    expect(present([...present(flat.rows).values()][0]).tags).toEqual(['agenda'])
    expect(rowsEdit({ ...slot, under: agenda }, [nested], ids, 9)).toBeNull()
    expect(rowsEdit({ ...slot, under: { ...agenda, facts: { ...agenda.facts, children: 0 }, givesTags: true } }, [nested], ids, 9)).toBeNull()
    const item = { ...agenda, tags: ['item'], task: null, facts: { ...agenda.facts, children: 0, fields: 'none' as const } }
    // One row with rows of its own among rows without is enough, wherever it stands.
    expect(rowsEdit({ ...slot, under: agenda }, [leaf, nested], ids, 9)).toBeNull()
    expect(rowsEdit({ ...slot, under: agenda }, [nested, leaf], ids, 9)).toBeNull()
    const both = present(rowsEdit({ ...slot, under: item }, [nested], ids, 9))
    expect([...present(both.rows).values()].map((r) => [r.block.content, r.tags])).toEqual([
      ['x', ['item']],
      ['y', []],
    ])
  })
})

// The rows that configure tags and fields (backlog, Performance, filed
// 2026-10-26): what rings at the key, and what Enter makes there.
describe('a configuration row at the key', () => {
  const plain = { parentKind: null, parentIsTag: false, grandparentIsTag: false }
  const tag = (id: string, position: string) => row(id, TAGS_BLOCK_ID, position, { facts: facts(1) })
  const definition = (id: string, position: string) => row(id, PROPERTIES_BLOCK_ID, position, { facts: facts(0) })
  const container = (id: string, kind: typeof FIELDS_KIND | typeof TEMPLATE_KIND, children: number) => {
    const r = row(id, 'book', kind === FIELDS_KIND ? 'a0' : 'a1', { facts: facts(children) })
    return { ...r, block: { ...r.block, kind } }
  }
  const made = { blockId: 'new', placementId: 'p-new', at: 7 }

  it('tells each configuration row by its place', () => {
    expect(configRowOf(tag('book', 'a0'), plain)).toBe('tag')
    expect(configRowOf(definition('author', 'a0'), plain)).toBe('definition')
    expect(configRowOf(container('fields', FIELDS_KIND, 1), { ...plain, parentIsTag: true })).toBe('slot')
    expect(configRowOf(container('template', TEMPLATE_KIND, 0), { ...plain, parentIsTag: true })).toBe('slot')
    expect(configRowOf(row('author', 'fields', 'a0'), { parentKind: FIELDS_KIND, parentIsTag: false, grandparentIsTag: true })).toBe('in-fields')
    expect(configRowOf(row('step', 'template', 'a0'), { parentKind: TEMPLATE_KIND, parentIsTag: false, grandparentIsTag: true })).toBe('in-template')
    // Deeper in a Template, an outline row; a container on no tag, none.
    expect(configRowOf(row('deeper', 'step', 'a0'), plain)).toBeNull()
    expect(configRowOf(container('fields', FIELDS_KIND, 0), plain)).toBeNull()
    expect(configRowOf({ block: { kind: null }, placement: null }, plain)).toBeNull()
  })

  it('rings Tab and Shift+Tab where the main process refuses them', () => {
    for (const gesture of ['indent', 'outdent'] as const) {
      expect(configMoveRefused('definition', gesture)).toBe(true)
      expect(configMoveRefused('slot', gesture)).toBe(true)
    }
    expect(configMoveRefused('in-fields', 'outdent')).toBe(true)
    expect(configMoveRefused('in-template', 'outdent')).toBe(true)
    // A move the main process makes: the main process's way.
    expect(configMoveRefused('in-fields', 'indent')).toBe(false)
    expect(configMoveRefused('in-template', 'indent')).toBe(false)
    expect(configMoveRefused('tag', 'indent')).toBe(false)
    expect(configMoveRefused('tag', 'outdent')).toBe(false)
  })

  it('makes an empty row after a field or a tag, and above it, with no text written', () => {
    const fields = [row('author', 'fields', 'a0'), row('title', 'fields', 'a1')]
    const split = (where: 'after' | 'above', r = present(fields[0]), list = fields) =>
      ({ row: r, list, children: null, head: where === 'above' ? '' : r.block.content, tail: where === 'above' ? r.block.content : '', before: r.block.content, where, made, task: null })
    const after = present(configSplitEdit('in-fields', split('after')))
    expect(after.edit.ops).toEqual([{ kind: 'create', blockId: 'new', placementId: 'p-new', parentId: 'fields', position: expect.any(String), content: '', at: 7, task: null }])
    const position = (after.edit.ops[0] as { position: string }).position
    expect(position > 'a0' && position < 'a1').toBe(true)
    const above = present(configSplitEdit('in-fields', split('above')))
    expect((above.edit.ops[0] as { position: string }).position < 'a0').toBe(true)
    const tags = [tag('book', 'a0'), tag('film', 'a1')]
    expect(present(configSplitEdit('tag', split('after', present(tags[1]), tags))).edit.ops).toHaveLength(1)
  })

  it('leaves to the main process a split name, a first row, a definition, a Template row, and a list a view orders', () => {
    const fields = [row('author', 'fields', 'a0')]
    const base = { row: present(fields[0]), list: fields, children: null, head: 'au', tail: 'thor', before: 'author', where: 'after' as const, made, task: null }
    expect(configSplitEdit('in-fields', base)).toBeNull()
    expect(configSplitEdit('in-fields', { ...base, head: 'author!', tail: '' })).toBeNull()
    expect(configSplitEdit('in-fields', { ...base, head: 'author', tail: '', where: 'first', children: [] })).toBeNull()
    const defs = [definition('author', 'a0')]
    expect(configSplitEdit('definition', { ...base, row: present(defs[0]), list: defs, head: 'author', tail: '' })).toBeNull()
    expect(configSplitEdit('in-template', { ...base, head: 'author', tail: '' })).toBeNull()
    expect(configSplitEdit('slot', { ...base, head: 'author', tail: '' })).toBeNull()
    const sorted = { ...tag('book', 'a0'), view: { rank: 0, group: null, sorted: true } }
    expect(configSplitEdit('tag', { ...base, row: sorted, list: [sorted], head: 'book', tail: '', before: 'book' })).toBeNull()
  })

  it("refuses Enter inside a tag's or a field's name, and keeps it at the name's start and end", () => {
    // Inside the name: rings, for a tag on the Tags page and a field in Properties.
    expect(configSplitRefused('tag', 'pes', 'soa')).toBe(true)
    expect(configSplitRefused('definition', 'ida', 'de')).toBe(true)
    // At the start, an empty row above; at the end, one after: no refusal.
    for (const kind of ['tag', 'definition'] as const) {
      expect(configSplitRefused(kind, '', 'pessoa')).toBe(false)
      expect(configSplitRefused(kind, 'pessoa', '')).toBe(false)
    }
    // The rows in a tag's Fields or Template, and the containers, keep their rules.
    for (const kind of ['in-fields', 'in-template', 'slot'] as const) expect(configSplitRefused(kind, 'au', 'thor')).toBe(false)
    // The start and the end still make a tag's empty row at the key.
    const tags = [tag('pessoa', 'a0'), tag('lugar', 'a1')]
    const at = (head: string, tail: string, where: 'above' | 'after') => ({ row: present(tags[0]), list: tags, children: null, head, tail, before: 'pessoa', where, made, task: null })
    expect(present(configSplitEdit('tag', at('', 'pessoa', 'above'))).edit.ops).toEqual([expect.objectContaining({ kind: 'create', content: '', parentId: TAGS_BLOCK_ID })])
    expect(present(configSplitEdit('tag', at('pessoa', '', 'after'))).edit.ops).toEqual([expect.objectContaining({ kind: 'create', content: '', parentId: TAGS_BLOCK_ID })])
  })

  it('makes an empty first row in Fields or Template, from its rows or from its count of none', () => {
    const fields = container('fields', FIELDS_KIND, 1)
    const author = row('author', 'fields', 'a0')
    const first = present(slotEdit(fields, [author], made))
    expect(first.edit.ops).toEqual([{ kind: 'create', blockId: 'new', placementId: 'p-new', parentId: 'fields', position: expect.any(String), content: '', at: 7, task: null }])
    expect((first.edit.ops[0] as { position: string }).position < 'a0').toBe(true)
    expect(first.lists.get('fields')).toEqual([author])
    // Closed with rows the window hasn't read: the main process's way.
    expect(slotEdit(fields, null, made)).toBeNull()
    expect(present(slotEdit(container('template', TEMPLATE_KIND, 0), null, made)).edit.ops).toHaveLength(1)
    expect(slotEdit(row('plain', 'book', 'a0', { facts: facts(0) }), null, made)).toBeNull()
  })
})

// A Duplicate of rows a plain copy leaves (docs/plans/every-paste-at-the-key.md):
// copied whole, as the main process's copy reads back.
describe('a Duplicate copied whole at the key', () => {
  // A row's heading as a load reads it back: as written, here.
  const asWritten = (content: string, task: TaskState | null, tags: readonly string[]) => ({ content, task, tags: [...tags] })
  let n = 0
  const ids = () => ({ blockId: `n${++n}`, placementId: `pn${n}` })
  const tagged = (): BlockWithPlacement => ({
    ...row('t', 'home', 'a0', { facts: { ...facts(1, 1, 1), fields: 'held', links: { person: ['pessoa'] }, dated: true, origin: 'phone', changedBy: 'mcp Claude', madeAt: 'day' } }),
    block: { id: 't', content: 'Trip with [[id:person][Ana]]', type: null, kind: null, createdAt: 0, updatedAt: 5, aliases: ['Voyage'], task: 'done', closedAt: 1_790_000_123_456 },
    tags: ['trip'],
    placementCount: 3,
    referenceCount: 4,
    propValueRefCount: 1,
    isClone: true,
  })
  const kid = row('k', 't', 'a0', { task: 'done', facts: facts(0) })
  const slot = { parentId: 'home', lower: 'a0', upper: 'a1', replace: null }

  it('copies a tagged row with its fields, dates and rows: one place of its own, its Library entry, nothing linking to it', () => {
    const made = present(copyEdit(slot, [tagged()], (id) => (id === 't' ? [kid] : undefined), ids, 1_800_000_000_000, asWritten))
    expect(made.edit.ops).toHaveLength(1)
    const op = present(made.edit.ops[0])
    expect(op.kind).toBe('copy')
    const copy = present(present(made.rows).get(present(made.top[0]).placementId))
    expect(copy.block).toEqual({ id: present(made.top[0]).blockId, content: 'Trip with [[id:person][Ana]]', type: 'link', kind: null, createdAt: 1_800_000_000_000, updatedAt: 1_800_000_000_000, task: 'done', closedAt: 1_790_000_100_000 })
    expect([copy.placementCount, copy.referenceCount, copy.propValueRefCount, copy.isClone, copy.tags]).toEqual([2, 1, 0, false, ['trip']])
    // Its rows are counted in as they're made; the app that changed it and the place it was made stay with the source.
    expect(copy.facts).toEqual({ places: 1, children: 0, tasks: { done: 0, total: 0 }, fields: 'held', links: { person: ['pessoa'] }, dated: true, origin: 'phone' })
    const lists = applyOutlineOps(new Map([['home', [tagged()]], ...made.lists]), made.edit.ops, made.rows)
    expect(present(lists.get('home')).map((r) => [r.block.id, r.facts?.children, r.facts?.tasks])).toEqual([['t', 1, { done: 1, total: 1 }], [present(made.top[0]).blockId, 1, { done: 1, total: 1 }]])
    expect(present(lists.get(present(made.top[0]).blockId)).map((r) => r.block.content)).toEqual(['k'])
  })

  it('takes the text as its heading loads it back, and leaves one that loads with another box or tags to the main process', () => {
    const trimmed = (content: string, task: TaskState | null, tags: readonly string[]) => ({ content: content.trimStart(), task, tags: [...tags] })
    const spaced = { ...row('s', 'home', 'a0', { facts: facts(0) }), block: { id: 's', content: ' lead', type: null, kind: null, createdAt: 0, updatedAt: 0 } }
    const made = present(copyEdit(slot, [spaced], () => undefined, ids, 1, trimmed))
    expect(present(present(made.rows).get(present(made.top[0]).placementId)).block.content).toBe('lead')
    const keyword = (content: string, task: TaskState | null, tags: readonly string[]) => ({ content, task: 'todo' as const, tags: [...tags] })
    expect(copyEdit(slot, [spaced], () => undefined, ids, 1, keyword)).toBeNull()
  })

  it('leaves to the main process a row whose tag fields are empty or one fills, a view over rows, a link to a node gone, unread rows, and a row under the top placed elsewhere', () => {
    const one = (more: Partial<BlockWithPlacement>, f: Partial<RowFacts> = {}) => ({ ...row('x', 'home', 'a0', { facts: { ...facts(0), ...f } }), ...more })
    expect(copyEdit(slot, [one({ tags: ['trip'] }, { fields: 'shown' })], () => undefined, ids, 1, asWritten)).toBeNull()
    // A field that fills as the copy's tags come, beside one holding a value
    // (the walk's finding of 2026-11-20); without it, the same row copies.
    expect(copyEdit(slot, [one({ tags: ['trip'] }, { fields: 'held', fills: true })], () => undefined, ids, 1, asWritten)).toBeNull()
    expect(copyEdit(slot, [one({ tags: ['trip'] }, { fields: 'held' })], () => undefined, ids, 1, asWritten)).not.toBeNull()
    expect(copyEdit(slot, [one({ block: { id: 'x', content: 'x', type: null, kind: null, createdAt: 0, updatedAt: 0, view: { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false } } }, { children: 1 })], () => [kid], ids, 1, asWritten)).toBeNull()
    expect(copyEdit(slot, [one({}, { links: { gone: null } })], () => undefined, ids, 1, asWritten)).toBeNull()
    expect(copyEdit(slot, [tagged()], () => undefined, ids, 1, asWritten)).toBeNull()
    expect(copyEdit(slot, [tagged()], () => [{ ...kid, placementCount: 2 }], ids, 1, asWritten)).toBeNull()
    // And a parent whose tags give a row made there a tag.
    const under = { tags: ['item'], task: null, placementCount: 2, propValueRefCount: 0, referenceCount: 1, isClone: false, facts: { places: 1, fields: 'none' as const, children: 0, tasks: { done: 0, total: 0 } }, givesTags: false, reads: [] }
    expect(copyEdit({ ...slot, under }, [one({ tags: ['trip'] }, { fields: 'held' })], () => undefined, ids, 1, asWritten)).toBeNull()
  })

  // facts.children counts the rows a view shows: one that hides them all reads 0,
  // while the main process's copy copies every row it holds.
  it('leaves to the main process a row whose view hides its done rows, even with none shown', () => {
    const hiding = { ...row('h', 'home', 'a0', { facts: facts(0) }), block: { id: 'h', content: 'h', type: null, kind: null, createdAt: 0, updatedAt: 0, view: { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false } } }
    expect(copyEdit(slot, [hiding], () => [], ids, 1, asWritten)).toBeNull()
  })

  it('leaves to the main process a row whose filter may hide its rows, even with none shown', () => {
    const where = { filter: null }
    const filtered = { ...row('f', 'home', 'a0', { facts: facts(0) }), block: { id: 'f', content: 'f', type: null, kind: null, createdAt: 0, updatedAt: 0, view: { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, where } } }
    expect(copyEdit(slot, [filtered], () => [], ids, 1, asWritten)).toBeNull()
  })

  // A row its tags make a task with its box taken off copies with none, as
  // the main process's copy keeps it (your answer of 2026-11-23), at the
  // top or below it.
  it('copies a row its tags make a task, with its box taken off, with none', () => {
    const boxless = { ...row('b', 'home', 'a0', { facts: { ...facts(0), fields: 'held' as const } }), tags: ['trip'] }
    const made = present(copyEdit(slot, [boxless], () => [], ids, 1, asWritten))
    expect([...present(made.rows).values()].map((r) => r.block.task ?? null)).toEqual([null])
    const parent = { ...row('p', 'home', 'a0', { facts: facts(1) }), tags: ['plan'] , facts: { ...facts(1), fields: 'held' as const } }
    const under = { ...row('u', 'p', 'a0', { facts: facts(0) }), tags: ['trip'] }
    const nested = present(copyEdit(slot, [parent], (id) => (id === 'p' ? [under] : undefined), ids, 1, asWritten))
    expect([...present(nested.rows).values()].map((r) => r.block.task ?? null)).toEqual([null, null])
  })

  // S18 of the test audit: each of a row's marks the copy would lose, one case each.
  it('leaves to the main process a row of another kind, a code block, a clipping, a clone below the top, and a Duplicate onto a row it replaces', () => {
    const plain = row('x', 'home', 'a0', { facts: facts(0) })
    const marked: BlockWithPlacement[] = [
      { ...plain, block: { ...plain.block, kind: FIELDS_KIND } },
      { ...plain, block: { ...plain.block, codeHeader: 'ts' } },
      { ...plain, block: { ...plain.block, clipPlace: 'a place' } },
      { ...plain, block: { ...plain.block, clipDocument: 'a document' } },
    ]
    expect(copyEdit(slot, [plain], () => undefined, ids, 1, asWritten)).not.toBeNull()
    for (const one of marked) expect(copyEdit(slot, [one], () => undefined, ids, 1, asWritten)).toBeNull()
    // A clone among the rows below the top lives elsewhere too; at the top it copies.
    const parent = row('p', 'home', 'a0', { facts: facts(1) })
    const clone = { ...row('c', 'p', 'a0', { facts: facts(0) }), isClone: true }
    expect(copyEdit(slot, [parent], (id) => (id === 'p' ? [clone] : undefined), ids, 1, asWritten)).toBeNull()
    expect(copyEdit(slot, [{ ...plain, isClone: true }], () => undefined, ids, 1, asWritten)).not.toBeNull()
    // Onto a row it replaces, the copy is the main process's.
    expect(copyEdit({ ...slot, replace: row('r', 'home', 'a1') }, [plain], () => undefined, ids, 1, asWritten)).toBeNull()
  })

  it('still copies a row whose view only shows fields, with no rows', () => {
    const showing = { ...row('v', 'home', 'a0', { facts: facts(0) }), block: { id: 'v', content: 'v', type: null, kind: null, createdAt: 0, updatedAt: 0, view: { sort: null, groupPropertyId: null, hideDone: false, showFields: ['p'], showPath: false } } }
    expect(copyEdit(slot, [showing], () => [], ids, 1, asWritten)).not.toBeNull()
  })
})

// A redo of rows made at the key (history-store's replayOps): each row
// brought back in the order made. After the undo nothing on screen holds
// the copy's own list, so the rows under it land in the empty list
// `restoredOwnLists` gives, in the redo's frame.
describe('a redo of rows made at the key', () => {
  let n = 0
  const ids = () => ({ blockId: `r${++n}`, placementId: `pr${n}` })
  const redoOf = (rows: ReadonlyMap<string, BlockWithPlacement>): OutlineOp[] =>
    [...rows.values()].map((r) => ({ kind: 'restore' as const, blockId: r.block.id, placementId: r.placement.id, parentId: r.placement.parentId, position: r.placement.position }))
  const source = row('s', 'home', 'a0', { facts: facts(1) })
  const kid = row('k', 's', 'a0', { facts: facts(0) })
  const slot = { parentId: 'home', lower: 'a0', upper: null, replace: null }
  const asWritten = (content: string, task: TaskState | null, tags: readonly string[]) => ({ content, task, tags: [...tags] })

  it("brings a Duplicate's copy back with its rows under it, counted", () => {
    const made = present(copyEdit(slot, [{ ...source, tags: ['trip'], facts: { ...facts(1), fields: 'held' } }], (id) => (id === 's' ? [kid] : undefined), ids, 1, asWritten))
    const redo = redoOf(present(made.rows))
    const undone = new Map([['home', [source]]])
    // Without them, the copy's rows land nowhere.
    expect(applyOutlineOps(undone, redo, made.rows).has(present(made.top[0]).blockId)).toBe(false)
    const out = applyOutlineOps(new Map([...undone, ...restoredOwnLists(redo, present(made.rows))]), redo, made.rows)
    expect(present(out.get(present(made.top[0]).blockId)).map((r) => r.block.content)).toEqual(['k'])
    expect(present(out.get('home')).map((r) => [r.block.content, r.facts?.children])).toEqual([['s', 1], ['s', 1]])
  })

  it('brings a plain Duplicate of a row with rows back with its rows under it', () => {
    const node = (content: string, children: Array<import('./outline-edits.js').PastedNode> = []) => ({ content, note: '', task: null, closedAt: null, links: {}, children })
    const made = present(rowsEdit(slot, [node('s', [node('k', [node('kk')])])], ids, 1))
    const redo = redoOf(present(made.rows))
    const own = restoredOwnLists(redo, present(made.rows))
    const second = present(redo[1])
    expect([...own.keys()]).toEqual([present(made.top[0]).blockId, second.kind === 'restore' ? second.blockId : ''])
    const out = applyOutlineOps(new Map([['home', [source]], ...own]), redo, made.rows)
    expect(present(out.get(present(made.top[0]).blockId)).map((r) => [r.block.content, r.facts?.children])).toEqual([['k', 1]])
  })

  it('gives no list for a row brought back that holds rows of its own', () => {
    const trashed = row('t', 'home', 'a1', { facts: facts(2) })
    const under = row('u', 't', 'a0', { facts: facts(0) })
    const ops: OutlineOp[] = [
      { kind: 'restore', blockId: 't', placementId: 'p-t', parentId: 'home', position: 'a1' },
      { kind: 'restore', blockId: 'u', placementId: 'p-u', parentId: 't', position: 'a0' },
    ]
    expect(restoredOwnLists(ops, new Map([['p-t', trashed], ['p-u', under]])).size).toBe(0)
  })
})

// The Library keeps its own order and files what leaves it (your note of
// 2026-11-23): a drop into its top level, or of a row leaving it, is the main
// process's to make. A drop elsewhere still goes at the key.
describe('a drop at the key and the Library', () => {
  it('leaves to the main process a drop into the Library and a row leaving it', () => {
    const page = row('page', LIBRARY_BLOCK_ID, 'a0')
    const note = row('note', 'home', 'a0')
    const other = row('other', 'home', 'a1')
    expect(dropEdit([note], LIBRARY_BLOCK_ID, null, [page], null)).toBeNull()
    expect(dropEdit([page], 'home', null, [note, other], null)).toBeNull()
    expect(dropEdit([other], 'home', null, [note, other], 'p-note')).not.toBeNull()
  })
})

