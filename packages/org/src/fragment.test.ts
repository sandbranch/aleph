import { describe, expect, it } from 'vitest'
import { FILE_FORMULA_OPTIONS, formulaOptionsFor, hostTimeZone, present } from '@aleph/shared'
import { parseFragment, textFragmentRoots } from './fragment.js'
import { serializeSubtree } from './serialize-subtree.js'
import { emptySerializeData, placementKey } from './serialize-types.js'

/** The Mac's zone: the times these tests write and read are its. */
const ZONE = hostTimeZone()

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const C = 'cccccccc-0000-4000-8000-000000000003'
const D = 'dddddddd-0000-4000-8000-000000000004'
const P = 'eeeeeeee-0000-4000-8000-000000000005'

function shape(nodes: ReturnType<typeof parseFragment>['roots']): unknown[] {
  return nodes.map(n => (n.children.length === 0 ? n.block.content : [n.block.content, shape(n.children)]))
}

describe('parseFragment', () => {
  it('nests by stars, the shallowest headings as roots wherever they start', () => {
    const { roots } = parseFragment('** one\n*** two\n**** three\n** four\n', ZONE)
    expect(shape(roots)).toEqual([['one', [['two', ['three']]]], 'four'])
  })

  it('puts a heading that skips a level under the nearest shallower one', () => {
    const { roots } = parseFragment('* one\n**** deep\n** two\n', ZONE)
    expect(shape(roots)).toEqual([['one', ['deep', 'two']]])
  })

  it('reads drawers, tags, task keywords and notes as a load does', () => {
    const { roots } = parseFragment(
      `* TODO Call Ana  :task:\n:PROPERTIES:\n:ID: ${A}\n:END:\nbring the plan\n`,
      ZONE,
    )
    const block = present(roots[0]).block
    expect(block).toMatchObject({ id: A, content: 'Call Ana', tags: ['task'], task: 'todo', note: 'bring the plan' })
  })

  it('keeps the lines before the first heading apart', () => {
    const { roots, preamble } = parseFragment('loose line\n* row\n', ZONE)
    expect(shape(roots)).toEqual(['row'])
    expect(preamble).toBe('loose line\n')
  })

  it('reads a code block that lost its drawer as code', () => {
    const { roots } = parseFragment('* \n#+begin_src js\nconst a = 1\n,* not a heading\n#+end_src\nits note\n', ZONE)
    expect(roots).toHaveLength(1)
    expect(present(roots[0]).block).toMatchObject({
      kind: 'code',
      codeHeader: 'js',
      content: 'const a = 1\n* not a heading',
      note: 'its note',
    })
  })

  it('reads Windows line endings', () => {
    expect(shape(parseFragment('* one\r\n** two\r\n', ZONE).roots)).toEqual([['one', ['two']]])
  })
})

describe('serializeSubtree', () => {
  function data() {
    const d = emptySerializeData(ZONE)
    d.blocks.set(A, ['Meeting', 0, 0])
    d.blocks.set(B, ['Agreed on budget', 0, 0])
    d.blocks.set(C, ['José', 0, 0])
    d.blocks.set(D, ['Bruno', 0, 0])
    d.children.set(A, [B, C])
    d.tags.set(C, ['pessoa'])
    d.notes.set(B, 'a note')
    d.referencePlacements.add(placementKey(D, P))
    return d
  }

  it('writes a block in full, a child that lives elsewhere as a placement line', () => {
    const headings: Array<{ blockId: string; parentId: string }> = []
    const text = serializeSubtree(data(), [{ blockId: A, parentId: P, asLink: false }], {
      drawers: true,
      childAsLink: id => id === C,
      headings,
    })
    expect(text).toContain(`* Meeting\n:PROPERTIES:\n:ID: ${A}\n`)
    expect(text).toContain(`** Agreed on budget\n:PROPERTIES:\n:ID: ${B}\n`)
    expect(text).toContain(':END:\na note\n')
    expect(text).toContain(`** [[id:${C}][José]]\n`)
    expect(headings).toEqual([
      { blockId: A, parentId: P },
      { blockId: B, parentId: A },
      { blockId: C, parentId: A },
    ])
  })

  it('writes a clone root as a link line in its own scheme', () => {
    const text = serializeSubtree(data(), [{ blockId: D, parentId: P, asLink: true }], {
      drawers: true,
      childAsLink: () => false,
    })
    expect(text).toBe(`* [[ref:${D}][Bruno]]\n`)
  })

  it('leaves the drawers out of the plain flavour, and keeps tags and notes', () => {
    const text = serializeSubtree(data(), [{ blockId: A, parentId: P, asLink: false }], {
      drawers: false,
      childAsLink: () => false,
    })
    expect(text).toBe('* Meeting\n** Agreed on budget\na note\n** José  :pessoa:\n')
  })

  it('round-trips through parseFragment', () => {
    const text = serializeSubtree(data(), [{ blockId: A, parentId: P, asLink: false }], {
      drawers: true,
      childAsLink: id => id === C,
    })
    const { roots } = parseFragment(text, ZONE)
    expect(shape(roots)).toEqual([['Meeting', ['Agreed on budget', `[[id:${C}][José]]`]]])
    expect(present(roots[0]).block.id).toBe(A)
    expect(present(present(roots[0]).children[0]).block.note).toBe('a note')
    expect(present(present(roots[0]).children[1]).block.id).toBeNull()
  })

  it('writes a child that is its own ancestor as a link', () => {
    const d = data()
    d.children.set(B, [A])
    const text = serializeSubtree(d, [{ blockId: A, parentId: P, asLink: false }], {
      drawers: false,
      childAsLink: () => false,
    })
    expect(text).toContain(`*** [[id:${A}][Meeting]]\n`)
  })
})

describe('textFragmentRoots', () => {
  const levels = (nodes: ReturnType<typeof textFragmentRoots>): unknown[] =>
    nodes.map(n => [n.block.level, n.block.content, n.block.task, levels(n.children)])

  it('reads a plain outline as rows, its depth as levels and its task boxes as tasks', () => {
    const roots = textFragmentRoots('- Packing\n  - [ ] tent\n  - [x] stove\n- Route\n', ZONE, FILE_FORMULA_OPTIONS)
    expect(levels(roots)).toEqual([
      [1, 'Packing', null, [
        [2, 'tent', 'todo', []],
        [2, 'stove', 'done', []],
      ]],
      [1, 'Route', null, []],
    ])
  })

  it('keeps a formula in a sentence on every line, its body stored at the workspace’s marks (backlog #1570)', () => {
    const roots = textFragmentRoots('- first {=1+2} apples\n  - second {=sum(1,5;2)} pears\n', ZONE, formulaOptionsFor(','))
    expect(levels(roots)).toEqual([[1, 'first {=1+2} apples', null, [[2, 'second {=SUM(1.5;2)} pears', null, []]]]])
    // Plain lines, no list marks, as another app copies them.
    expect(levels(textFragmentRoots('third {=3+4}\nfourth {=5*5}', ZONE, FILE_FORMULA_OPTIONS))).toEqual([
      [1, 'third {=3+4}', null, []],
      [1, 'fourth {=5*5}', null, []],
    ])
  })

  it('reads Org headings as the file would, the lines before the first as rows ahead of them', () => {
    const roots = textFragmentRoots('A line before\n** Trip\n*** Tickets\n', ZONE, FILE_FORMULA_OPTIONS)
    expect(shape(roots)).toEqual(['A line before', ['Trip', ['Tickets']]])
    expect(roots.map(n => n.block.level)).toEqual([1, 2])
  })
})
