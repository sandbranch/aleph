// Lists as values (FX6, docs/plans/fx6-nodes-and-lists.md D1 to D6): a list
// where one value is taken runs the operator or the function once per item,
// and a formula whose body is a list has it as its result. Every case is
// read a row at a time and as a column at once, and the two agree.

import { describe, expect, it } from 'vitest'
import { formatOrgLink } from '../org-label.js'
import { LIST_HEAD, type FormulaListValue, type FormulaValue, type FormulaWorld } from '../types/formula.js'
import { evaluateText, oneValue, type FormulaEvaluated } from './evaluate.js'
import { DOT, testWorld, type TestNode, type TestWorldSpec, type WorldCounts } from './test-world.js'
import { date } from './values.js'

const L = (id: string): string => formatOrgLink(id, id)

function run(formula: string, spec: TestWorldSpec, counts?: WorldCounts): FormulaEvaluated {
  const result = evaluateText(formula, testWorld(spec, DOT, counts), DOT)
  if (result === null) throw new Error('no formula')
  return result
}

function show(v: FormulaValue): string {
  switch (v.kind) {
    case 'number':
      return String(v.value)
    case 'text':
      return JSON.stringify(v.value)
    case 'boolean':
      return v.value ? 'TRUE' : 'FALSE'
    case 'date':
      return v.day
    case 'error':
      return `${v.code} ${v.why}`
    case 'empty':
      return 'empty'
  }
}

/** A result as a short string: one value as `show` writes it, a list as its kind and every item, read from the whole list. */
function shown(result: FormulaEvaluated): string {
  if (result.value.kind !== 'list') return show(result.value)
  const list = result.list
  if (list === null) throw new Error('a list result with no list')
  return `${result.value.of} [${Array.from({ length: list.length }, (_, i) => show(list.value(i))).join(', ')}]`
}

/** A formula's result in both worlds, which must agree. */
function both(formula: string, spec: TestWorldSpec): string {
  const one = shown(run(formula, spec))
  expect(shown(run(formula, { ...spec, across: true })), formula).toBe(one)
  return one
}

function summary(result: FormulaEvaluated): FormulaListValue {
  if (result.value.kind !== 'list') throw new Error(`no list: ${show(result.value)}`)
  return result.value
}

// A page with three rows above the formula's own, and three rows before the page's.
const page: TestWorldSpec = {
  self: 'f',
  nodes: {
    f: { rows: ['a', 'b', 'c', 'f'], above: ['x', 'y', 'z'], parent: 'top' },
    a: { value: 3, fields: { hours: 1.5 } },
    b: { value: 4, fields: { hours: 2.25 } },
    c: { value: 5 },
    x: { value: 10 },
    y: { value: 20 },
    z: { value: 30 },
    two: { value: 'Two', rows: ['x', 'y'] },
    none: { value: 'None yet', rows: [] },
    digits: { value: 0 },
    big: { value: 'big' },
    small: { value: 'small' },
    top: { value: 'Top' },
  },
}

describe('a list where one value is taken (D4)', () => {
  it('runs an operator once per item, giving a list of plain values', () => {
    expect(both('=CHILDREN * 2', page)).toBe('values [6, 8, 10]')
    expect(both('=2 * CHILDREN', page)).toBe('values [6, 8, 10]')
    expect(both('=CHILDREN > 3', page)).toBe('values [FALSE, TRUE, TRUE]')
    expect(both('=CHILDREN & "h"', page)).toBe('values ["3h", "4h", "5h"]')
    expect(both('=-CHILDREN', page)).toBe('values [-3, -4, -5]')
    expect(both('=+CHILDREN', page)).toBe('values [3, 4, 5]')
    expect(both('=CHILDREN%', page)).toBe('values [0.03, 0.04, 0.05]')
    expect(both('=CHILDREN + ABOVE', page)).toBe('values [13, 24, 35]')
  })

  it('runs a function once per item', () => {
    expect(both('=ROUND(CHILDREN / 2; 0)', page)).toBe('values [2, 2, 3]')
    expect(both('=ROUND(CHILDREN; 0)', page)).toBe('values [3, 4, 5]')
    expect(both('=IF(CHILDREN > 3; "big"; "small")', page)).toBe('values ["small", "big", "big"]')
    expect(both('=IF(CHILDREN > 3; CHILDREN; 0)', page)).toBe('values [0, 4, 5]')
    expect(both('=ABS(0 - ABOVE)', page)).toBe('values [10, 20, 30]')
  })

  it('reads a property across CHILDREN and ABOVE as a list of plain values', () => {
    expect(both(`=CHILDREN[${L('hours')}] * 2`, page)).toBe('values [3, 4.5, 0]')
    expect(both(`=CHILDREN[${L('hours')}]`, page)).toBe('values [1.5, 2.25, empty]')
  })

  it('hands the list on to a function that takes one', () => {
    expect(both('=SUM(CHILDREN * 2)', page)).toBe('24')
    expect(both('=COUNT(CHILDREN > 3)', page)).toBe('3')
    expect(both('=MAX(ROUND(CHILDREN / 2; 0))', page)).toBe('3')
    expect(both('=SUM(IF(CHILDREN > 3; CHILDREN; 0))', page)).toBe('9')
    expect(both('=COUNTIF(CHILDREN * 2; ">6")', page)).toBe('2')
  })

  it('says two lists of different lengths differ', () => {
    expect(both(`=CHILDREN + SUM(${L('two')})`, page)).toBe('values [33, 34, 35]')
    const short: TestWorldSpec = { ...page, nodes: { ...page.nodes, f: { rows: ['a', 'b', 'f'], above: ['x', 'y', 'z'] } } }
    expect(both('=CHILDREN + ABOVE', short)).toBe('#VALUE! lists-differ')
    expect(both('=ROUND(ABOVE; CHILDREN)', short)).toBe('#VALUE! lists-differ')
    expect(both('=IF(ABOVE > 15; CHILDREN; 0)', short)).toBe('#VALUE! lists-differ')
    expect(both('=SUM(CHILDREN + ABOVE)', short)).toBe('#VALUE! lists-differ')
  })

  it('keeps an error in its own item, and stops at an error on an operator’s left', () => {
    const mixed: TestWorldSpec = { ...page, nodes: { ...page.nodes, b: { value: 'four' } } }
    expect(both('=CHILDREN * 2', mixed)).toBe('values [6, #VALUE! not-a-number, 10]')
    expect(both('=IFERROR(CHILDREN * 2; 0)', mixed)).toBe('values [6, 0, 10]')
    expect(both('=SUM(CHILDREN * 2)', mixed)).toBe('#VALUE! not-a-number')
    expect(both('=CHILDREN * NOPE', page)).toBe('values [#NAME? unknown-name, #NAME? unknown-name, #NAME? unknown-name]')
    const left = run('=NOPE * CHILDREN', page)
    expect(shown(left)).toBe('#NAME? unknown-name')
    expect(left.reads.rows.size).toBe(0)
  })

  it('gives an empty list for an empty one', () => {
    const empty: TestWorldSpec = { self: 'f', nodes: { f: { rows: ['f'] }, a: { value: 1 } } }
    expect(both('=CHILDREN * 2', empty)).toBe('values []')
    expect(both('=ROUND(CHILDREN; 0)', empty)).toBe('values []')
    expect(both('=SUM(CHILDREN * 2)', empty)).toBe('0')
    expect(both('=COUNT(CHILDREN * 2)', empty)).toBe('0')
    expect(both('=CHILDREN', empty)).toBe('nodes []')
  })

  it('keeps a list an error where one value has to stand (D5)', () => {
    expect(both('=ANCESTOR(CHILDREN)', page)).toBe('#VALUE! list-as-value')
    // A link to a plain node with rows is its value, as before: the error names the list it stands for, in each item too.
    expect(both(`=${L('two')} + 1`, page)).toBe('#VALUE! list-as-value')
    expect(both(`=CHILDREN + ${L('two')}`, page)).toBe('values [#VALUE! list-as-value, #VALUE! list-as-value, #VALUE! list-as-value]')
  })
})

describe('what a list’s evaluation reads', () => {
  it('evaluates each argument once, however many items there are', () => {
    for (const across of [false, true]) {
      const counts: WorldCounts = { value: 0, rows: 0 }
      const spec: TestWorldSpec = across ? { ...page, across: true } : page
      const result = run(`=ROUND(CHILDREN; ${L('digits')})`, spec, counts)
      expect(shown(result)).toBe('values [3, 4, 5]')
      // The list once, its three rows once each, and the digits once for the three runs.
      expect(counts).toEqual({ value: 4, rows: 1 })
      expect([...result.reads.rows]).toEqual(['f'])
      expect([...result.reads.values]).toEqual(['digits'])
    }
  })

  it('reads a branch of IF once when several items take it, and never the branch none takes', () => {
    const counts: WorldCounts = { value: 0, rows: 0 }
    const result = run(`=IF(CHILDREN > 3; ${L('big')}; ${L('small')})`, page, counts)
    expect(shown(result)).toBe('values ["small", "big", "big"]')
    expect(counts).toEqual({ value: 5, rows: 1 })
    expect([...result.reads.values].sort()).toEqual(['big', 'small'])

    const all = run(`=IF(CHILDREN > 0; ${L('big')}; ${L('small')})`, page)
    expect(shown(all)).toBe('values ["big", "big", "big"]')
    expect([...all.reads.values]).toEqual(['big'])

    const one = run(`=IF(${L('a')} > 3; ${L('big')}; ${L('small')})`, page)
    expect(shown(one)).toBe('"small"')
    expect([...one.reads.values].sort()).toEqual(['a', 'small'])
  })

  it('records the lists and the properties read across them', () => {
    const { reads } = run(`=CHILDREN[${L('hours')}] * 2 + ABOVE`, { ...page, across: true })
    expect([...reads.rows]).toEqual(['f'])
    expect(reads.above).toBe(true)
    expect([...reads.fieldsAcross]).toEqual(['hours'])
  })
})

describe('a list as a formula’s result (D1, D2)', () => {
  it('keeps the nodes of CHILDREN and ABOVE, the formula’s own node left out', () => {
    const children = run('=CHILDREN', page)
    expect(shown(children)).toBe('nodes [3, 4, 5]')
    expect(summary(children)).toMatchObject({ kind: 'list', of: 'nodes', length: 3, nodes: ['a', 'b', 'c'] })
    expect(children.list?.rows).toEqual({ key: 'f', picks: null })
    expect([0, 1, 2].map((i) => children.list?.node(i))).toEqual(['a', 'b', 'c'])

    const self: TestWorldSpec = { ...page, nodes: { ...page.nodes, f: { rows: ['a', 'f', 'b'], above: ['x', 'f'] } } }
    expect(summary(run('=CHILDREN', self)).nodes).toEqual(['a', 'b'])
    expect(both('=CHILDREN * 2', self)).toBe('values [6, 8]')
    expect(both('=ABOVE', self)).toBe('nodes [10]')

    const above = run('=ABOVE', page)
    expect(summary(above).nodes).toEqual(['x', 'y', 'z'])
    expect(above.list?.rows).toEqual({ key: null, picks: null })
  })

  it('names the kept rows when the world lists them at once, which keeps no id', () => {
    const children = run('=CHILDREN', { ...page, across: true })
    expect(shown(children)).toBe('nodes [3, 4, 5]')
    expect(children.list?.rows).toEqual({ key: 'f', picks: null })
    expect(summary(children).of).toBe('nodes')
    expect(summary(children).nodes).toBeUndefined()
  })

  it('is a list of plain values once worked out per item, with no node and no rows', () => {
    const doubled = run('=CHILDREN * 2', page)
    expect(summary(doubled)).toMatchObject({ of: 'values', length: 3, head: [6, 8, 10].map((value) => ({ kind: 'number', value })) })
    expect(summary(doubled).nodes).toBeUndefined()
    expect(doubled.list?.rows).toBeNull()
    expect(doubled.list?.node(0)).toBeNull()
  })

  it('yields one node’s value, as a link does, and one value’s as before', () => {
    const one = run(`=${L('two')}`, page)
    expect(shown(one)).toBe('"Two"')
    expect(one.list).toBeNull()
    expect(shown(run('=PARENT', page))).toBe('"Top"')
    expect(shown(run(`=${L('none')}`, page))).toBe('"None yet"')
    expect(shown(run('=1 + 1', page))).toBe('2')
  })

  it('summarises a long list by its length and its first items, and reads the rest from the list', () => {
    const rows = Array.from({ length: 120 }, (_, i) => `r${i}`)
    const nodes: Record<string, TestNode> = { f: { rows } }
    rows.forEach((id, i) => (nodes[id] = { value: i }))
    for (const across of [false, true]) {
      const result = run('=CHILDREN + 1', across ? { self: 'f', nodes, across: true } : { self: 'f', nodes })
      const value = summary(result)
      expect(value.length).toBe(120)
      expect(value.head).toHaveLength(LIST_HEAD)
      expect(value.head[49]).toEqual({ kind: 'number', value: 50 })
      expect(result.list?.value(119)).toEqual({ kind: 'number', value: 120 })
    }
    expect(summary(run('=CHILDREN', { self: 'f', nodes })).nodes).toEqual(rows.slice(0, LIST_HEAD))
  })

  it('never gives the same result twice (D21)', () => {
    const first = summary(run('=CHILDREN', page))
    const second = summary(run('=CHILDREN', page))
    expect(second.rev).toBeGreaterThan(first.rev)
    expect({ ...second, rev: 0 }).toEqual({ ...first, rev: 0 })
  })

  it('holds dates and text as items', () => {
    const spec: TestWorldSpec = { self: 'f', nodes: { f: { rows: ['d', 't'] }, d: { value: date('2026-03-12') }, t: { value: 'Felt' } } }
    expect(both('=CHILDREN', spec)).toBe('nodes [2026-03-12, "Felt"]')
  })
})

// A project under a top page, with two tasks beside the formula, a row deep
// under one, two notes that refer to the project, and a supplier it links.
const graph: TestWorldSpec = {
  self: 'f',
  nodes: {
    top: { value: 'Top', rows: ['project', 'aside'] },
    project: {
      value: 'Kiln rebuild',
      parent: 'top',
      rows: ['t1', 'f', 't2'],
      refs: ['n1', 'n2', 'f', 'old'],
      refsBy: { lead: ['n2'] },
      links: ['supplier', 'f'],
    },
    t1: { value: 3, parent: 'project', rows: ['deep'], fields: { hours: 2 } },
    deep: { value: 7, parent: 't1' },
    f: { parent: 'project', fields: { hours: 9 }, links: ['project'] },
    t2: { value: 4, parent: 'project', fields: { hours: 5 } },
    aside: { value: 'Aside', parent: 'top' },
    n1: { value: 10, fields: { hours: 1 } },
    n2: { value: 20, fields: { hours: 4 }, places: ['top', 'project'] },
    supplier: { value: 'Clay supplier' },
    old: { value: 1, gone: true },
  },
}
const P = L('project')
const H = L('hours')

describe('SIBLINGS and ANCESTORS (D9)', () => {
  it('lists the rows beside the formula, its own left out, and every node above it, nearest first', () => {
    expect(both('=SIBLINGS', graph)).toBe('nodes [3, 4]')
    expect(both('=SUM(SIBLINGS)', graph)).toBe('7')
    expect(both('=ANCESTORS', graph)).toBe('nodes ["Kiln rebuild", "Top"]')
    expect(both('=COUNT(ANCESTORS) + COUNTA(ANCESTORS)', graph)).toBe('2')
    expect(summary(run('=SIBLINGS', graph)).nodes).toEqual(['t1', 't2'])
    expect(summary(run('=ANCESTORS', graph)).nodes).toEqual(['project', 'top'])
  })

  it('reads a property across them, and runs an operator once per item', () => {
    expect(both(`=SIBLINGS[${H}]`, graph)).toBe('values [2, 5]')
    expect(both(`=SUM(SIBLINGS[${H}])`, graph)).toBe('7')
    expect(both('=SIBLINGS + 1', graph)).toBe('values [4, 5]')
    expect(both(`=SUM(FILTER(SIBLINGS; SIBLINGS > 3)[${H}])`, graph)).toBe('5')
    expect(both(`=ANCESTORS[${H}]`, graph)).toBe('values [empty, empty]')
  })

  it('says a node at the top has no parent, and lists nothing above it', () => {
    const top = { ...graph, self: 'top' }
    expect(both('=SIBLINGS', top)).toBe('#REF! no-ancestor')
    expect(both(`=SUM(SIBLINGS[${H}])`, top)).toBe('#REF! no-ancestor')
    expect(both('=ANCESTORS', top)).toBe('nodes []')
    expect(both('=COUNT(ANCESTORS)', top)).toBe('0')
  })

  it('is a list where a node is taken, which is #VALUE! (D5)', () => {
    expect(both('=REFS(SIBLINGS)', graph)).toBe('#VALUE! list-as-value')
    expect(both('=DESCENDANTS(ANCESTORS)', graph)).toBe('#VALUE! list-as-value')
  })
})

describe('REFS, LINKS, PLACES and DESCENDANTS (D10, D11, D13, D14)', () => {
  it('lists the nodes that refer to a node, the formula’s own and those gone left out', () => {
    expect(both(`=REFS(${P})`, graph)).toBe('nodes [10, 20]')
    expect(both(`=COUNT(REFS(${P}))`, graph)).toBe('2')
    expect(both(`=SUM(REFS(${P}))`, graph)).toBe('30')
    expect(summary(run(`=REFS(${P})`, graph)).nodes).toEqual(['n1', 'n2'])
    expect(both('=REFS(THIS)', graph)).toBe('nodes []')
    expect(both('=REFS(THIS)', { ...graph, self: 'project' })).toBe('nodes [10, 20, empty]')
  })

  it('lists those naming it in one property, with the property’s name', () => {
    expect(both(`=REFS(${P}; [${L('lead')}])`, graph)).toBe('nodes [20]')
    expect(both(`=REFS(${P}; [${L('owner')}])`, graph)).toBe('nodes []')
    expect(both(`=REFS(${P};)`, graph)).toBe('nodes [10, 20]')
    expect(both(`=REFS(${P}; [Lead])`, graph)).toBe('#NAME? unknown-field')
    expect(both(`=REFS(${P}; 3)`, graph)).toBe('#VALUE! wrong-type')
    expect(both(`=REFS(${P}; [@${L('hours')}])`, graph)).toBe('#VALUE! wrong-type')
    expect(both(`=REFS(${P}; 1/0)`, graph)).toBe('#DIV/0! division-by-zero')
  })

  it('lists what a node links, where it is placed, and every node under it', () => {
    expect(both(`=LINKS(${P})`, graph)).toBe('nodes ["Clay supplier"]')
    expect(both('=LINKS(THIS)', graph)).toBe('nodes ["Kiln rebuild"]')
    expect(both(`=PLACES(${L('t1')})`, graph)).toBe('nodes ["Kiln rebuild"]')
    expect(both(`=PLACES(${L('n2')})`, graph)).toBe('nodes ["Top", "Kiln rebuild"]')
    expect(both(`=PLACES(${L('top')})`, graph)).toBe('nodes []')
    expect(both(`=DESCENDANTS(${P})`, graph)).toBe('nodes [3, 7, 4]')
    expect(both(`=DESCENDANTS(${L('top')})`, graph)).toBe('nodes ["Kiln rebuild", 3, 7, 4, "Aside"]')
    expect(both('=DESCENDANTS(THIS)', graph)).toBe('nodes []')
    expect(summary(run(`=DESCENDANTS(${P})`, graph)).nodes).toEqual(['t1', 'deep', 't2'])
  })

  it('takes THIS, PARENT, ANCESTOR(…) and a name LET binds to one as its node', () => {
    expect(both('=COUNT(REFS(PARENT))', graph)).toBe('2')
    expect(both('=COUNT(REFS(ANCESTOR(1)))', graph)).toBe('2')
    expect(both('=DESCENDANTS(ANCESTOR(2))', graph)).toBe('nodes ["Kiln rebuild", 3, 7, 4, "Aside"]')
    expect(both('=LET(n; PARENT; SUM(REFS(n)) + COUNT(DESCENDANTS(n)))', graph)).toBe('33')
    expect(both(`=LET(n; ${P}; m; n; COUNT(LINKS(m)))`, graph)).toBe('0')
    expect(both('=COUNT(DESCENDANTS(THIS))', { ...graph, self: 't1' })).toBe('1')
    expect(both('=REFS(ANCESTOR(5))', graph)).toBe('#REF! no-ancestor')
    expect(both('=REFS(PARENT)', { ...graph, self: 'top' })).toBe('#REF! no-ancestor')
  })

  it('says what is no node where one is taken (D10), a list among them (D5), and keeps an error as it is', () => {
    expect(both('=REFS(3)', graph)).toBe('#VALUE! not-a-node')
    expect(both('=LINKS("Kiln rebuild")', graph)).toBe('#VALUE! not-a-node')
    expect(both(`=PLACES(${P} & "")`, graph)).toBe('#VALUE! not-a-node')
    expect(both('=DESCENDANTS(LET(n; PARENT; 2))', graph)).toBe('#VALUE! not-a-node')
    expect(both('=REFS(;)', graph)).toBe('#VALUE! not-a-node')
    expect(both('=REFS(CHILDREN)', graph)).toBe('#VALUE! list-as-value')
    expect(both(`=LINKS(REFS(${P}))`, graph)).toBe('#VALUE! list-as-value')
    expect(both('=REFS(FILTER(SIBLINGS; SIBLINGS > 1))', graph)).toBe('#VALUE! list-as-value')
    expect(both('=LET(r; CHILDREN; REFS(r))', graph)).toBe('#VALUE! list-as-value')
    expect(both('=REFS(1/0)', graph)).toBe('#DIV/0! division-by-zero')
    expect(both('=REFS(nope)', graph)).toBe('#NAME? unknown-name')
    expect(both('=LET(n; 1; REFS(m))', graph)).toBe('#NAME? unknown-name')
    expect(both(`=REFS(${L('old')})`, graph)).toBe('#REF! trashed')
    expect(both(`=DESCENDANTS(${L('nowhere')})`, graph)).toBe('#REF! trashed')
    expect(both('=REFS()', graph)).toBe('#ERROR! arguments')
    expect(both(`=LINKS(${P}; ${P})`, graph)).toBe('#ERROR! arguments')
  })

  it('gives a list of nodes: a property is read across it, and the list functions keep its nodes', () => {
    expect(both(`=REFS(${P})[${H}]`, graph)).toBe('values [1, 4]')
    expect(both(`=SUM(REFS(${P})[${H}])`, graph)).toBe('5')
    expect(both(`=SUM(FILTER(REFS(${P}); REFS(${P})[${H}] > 2)[${H}])`, graph)).toBe('4')
    expect(both(`=SORT(DESCENDANTS(${P}); 1; -1)`, graph)).toBe('nodes [7, 4, 3]')
    expect(both(`=SUM(DESCENDANTS(${P})[${H}])`, graph)).toBe('7')
    expect(both(`=REFS(${P})[@${H}]`, graph)).toBe('#VALUE! list-as-value')
    expect(summary(run(`=FILTER(REFS(${P}); REFS(${P}) > 10)`, graph)).nodes).toEqual(['n2'])
    // An item where one value is taken is its node's value, as a link's is: a list is compared with a node by their values.
    expect(both(`=FILTER(DESCENDANTS(${P}); DESCENDANTS(${P}) = ${L('t2')})`, graph)).toBe('nodes [4]')
  })

  it('records each list it reads by its source’s key', () => {
    for (const across of [false, true]) {
      const spec = across ? { ...graph, across: true as const } : graph
      const reads = run(`=COUNT(REFS(${P})) + COUNT(REFS(${P}; [${L('lead')}])) + COUNT(LINKS(THIS)) + COUNT(PLACES(PARENT))`, spec).reads
      expect([...reads.rows].sort()).toEqual(['links:f', 'places:project', 'refs:project', 'refs:project lead'])
      const tree = run(`=COUNT(DESCENDANTS(THIS)) + COUNT(ANCESTORS) + COUNT(SIBLINGS) + SUM(SIBLINGS[${H}])`, spec).reads
      expect([...tree.rows].sort()).toEqual(['ancestors:f', 'descendants:f', 'project'])
      expect([...tree.fieldsAcross]).toEqual(['hours'])
      expect(reads.values.size + tree.values.size).toBe(0)
    }
  })
})

// A person four rows name: a meeting in a day, one three levels under that
// day beside the formula, one in a later day, and a note under no day.
const meetings: TestWorldSpec = {
  self: 'f',
  nodes: {
    march: { value: date('2026-03-12'), day: '2026-03-12', rows: ['review', 'agenda'] },
    april: { value: date('2026-04-02'), day: '2026-04-02', rows: ['kickoff'] },
    review: { value: 'Review', parent: 'march', fields: { hours: 2 } },
    agenda: { value: 'Agenda', parent: 'march', rows: ['topics'] },
    topics: { value: 'Topics', parent: 'agenda', rows: ['budget', 'f'] },
    budget: { value: 'Budget', parent: 'topics', fields: { hours: 1 } },
    f: { parent: 'topics' },
    kickoff: { value: 'Kick-off', parent: 'april', fields: { hours: 3 } },
    loose: { value: 'A loose note' },
    rui: { value: 'Rui', refs: ['review', 'kickoff', 'budget', 'loose', 'old'] },
    old: { value: 1, gone: true },
  },
}
const RUI = L('rui')

describe('DAYOF (D16, D17)', () => {
  it('gives the Calendar day a node sits in: a row in a day, and one three levels under it', () => {
    expect(both(`=DAYOF(${L('review')})`, meetings)).toBe('2026-03-12')
    expect(both(`=DAYOF(${L('budget')})`, meetings)).toBe('2026-03-12')
    expect(both(`=DAYOF(${L('kickoff')})`, meetings)).toBe('2026-04-02')
    expect(both(`=DAYOF(${L('kickoff')}) - DAYOF(${L('review')})`, meetings)).toBe('21')
  })

  it('is empty under no day, and for a day itself, which sits in none', () => {
    expect(both(`=COUNT(DAYOF(${L('review')})) * 10 + COUNT(DAYOF(${L('loose')}))`, meetings)).toBe('10')
    expect(both(`=DAYOF(${L('loose')})`, meetings)).toBe('0')
    expect(both(`=DAYOF(${L('loose')}) & "|"`, meetings)).toBe('"|"')
    expect(both(`=COUNT(DAYOF(${L('march')}))`, meetings)).toBe('0')
  })

  it('takes THIS, PARENT, ANCESTOR(…) and a name LET binds to a node', () => {
    expect(both('=DAYOF(THIS)', meetings)).toBe('2026-03-12')
    expect(both('=DAYOF(PARENT)', meetings)).toBe('2026-03-12')
    expect(both('=DAYOF(ANCESTOR(2))', meetings)).toBe('2026-03-12')
    expect(both('=COUNT(DAYOF(ANCESTOR(3)))', meetings)).toBe('0')
    expect(both(`=LET(n; ${L('kickoff')}; DAYOF(n))`, meetings)).toBe('2026-04-02')
    expect(both('=DAYOF(ANCESTOR(9))', meetings)).toBe('#REF! no-ancestor')
  })

  it('gives a list of dates for a list of nodes, empty where a node sits in no day', () => {
    expect(both(`=DAYOF(REFS(${RUI}))`, meetings)).toBe('values [2026-03-12, 2026-04-02, 2026-03-12, empty]')
    expect(both('=DAYOF(SIBLINGS)', meetings)).toBe('values [2026-03-12]')
    expect(both('=DAYOF(ANCESTORS)', meetings)).toBe('values [2026-03-12, 2026-03-12, empty]')
    expect(both(`=DAYOF(CHILDREN)`, { ...meetings, self: 'april' })).toBe('values [2026-04-02]')
    expect(both(`=LET(r; REFS(${RUI}); DAYOF(r))`, meetings)).toBe('values [2026-03-12, 2026-04-02, 2026-03-12, empty]')
    expect(both(`=COUNT(DAYOF(REFS(${RUI})))`, meetings)).toBe('3')
  })

  it('gives the latest day among the nodes that name a node: MAX(DAYOF(REFS(THIS)))', () => {
    const rui = { ...meetings, self: 'rui' }
    expect(both('=MAX(DAYOF(REFS(THIS)))', rui)).toBe('2026-04-02')
    expect(both('=MIN(DAYOF(REFS(THIS)))', rui)).toBe('2026-03-12')
    expect(both(`=MAX(DAYOF(REFS(${RUI})))`, meetings)).toBe('2026-04-02')
    // A person nothing names: no day, which MAX gives as 0.
    expect(both(`=MAX(DAYOF(REFS(${L('loose')})))`, meetings)).toBe('0')
  })

  it('reads the days of the nodes a list function kept, by the list’s picks', () => {
    expect(both(`=DAYOF(FILTER(REFS(${RUI}); REFS(${RUI})[${H}] > 1))`, meetings)).toBe('values [2026-03-12, 2026-04-02]')
    expect(both(`=DAYOF(SORTBY(REFS(${RUI}); REFS(${RUI})[${H}]; -1))`, meetings)).toBe('values [2026-04-02, 2026-03-12, 2026-03-12, empty]')
    expect(both(`=LET(r; REFS(${RUI}); FILTER(r; DAYOF(r) = DAYOF(${L('kickoff')})))`, meetings)).toBe('nodes ["Kick-off"]')
  })

  it('says a list of plain values holds no node (not-nodes), a plain value is none, and keeps an error as it is', () => {
    expect(both('=DAYOF(SIBLINGS & "")', meetings)).toBe('#VALUE! not-nodes')
    expect(both(`=DAYOF(REFS(${RUI})[${H}])`, meetings)).toBe('#VALUE! not-nodes')
    expect(both('=DAYOF(DAYOF(SIBLINGS))', meetings)).toBe('#VALUE! not-nodes')
    expect(both('=DAYOF(5)', meetings)).toBe('#VALUE! not-a-node')
    expect(both('=DAYOF("Review")', meetings)).toBe('#VALUE! not-a-node')
    expect(both(`=DAYOF(DAYOF(${L('review')}))`, meetings)).toBe('#VALUE! not-a-node')
    expect(both(`=DAYOF(${L('old')})`, meetings)).toBe('#REF! trashed')
    expect(both('=DAYOF(1/0)', meetings)).toBe('#DIV/0! division-by-zero')
    expect(both('=DAYOF()', meetings)).toBe('#ERROR! arguments')
    expect(both(`=DAYOF(${RUI}; ${RUI})`, meetings)).toBe('#ERROR! arguments')
  })

  it('records the node whose day it read, or the list and the built-in column across it', () => {
    for (const across of [false, true]) {
      const spec = across ? { ...meetings, across: true as const } : meetings
      const one = run(`=DAYOF(${L('review')}) - DAYOF(THIS)`, spec).reads
      expect(one.rows.size + one.fieldsAcross.size + one.values.size).toBe(0)
      const many = run(`=MAX(DAYOF(REFS(${RUI})))`, spec).reads
      expect([...many.rows]).toEqual(['refs:rui'])
      expect([...many.fieldsAcross]).toEqual(['@day'])
    }
  })
})

/**
 * A world as the keeper's is for a sentence's row or a cell's node: its
 * lists read at once keep THIS, and it says where THIS stands among them.
 */
function keepingThis(spec: TestWorldSpec): FormulaWorld {
  const world = testWorld(spec)
  const rowsOf = (of: string | null): ReadonlyArray<string | number> | null => (of === null ? world.above(world.self) : world.rows(of))
  return {
    ...world,
    across(of, field) {
      const rows = rowsOf(of)
      if (rows === null) return null
      const items = rows.map((row) => (field === null ? oneValue(world.value(row)) : world.field(row, field)))
      return { length: items.length, at: (i) => items[i] ?? { kind: 'empty' }, numbers: () => null }
    },
    selfRows: (of) => (world.rows(of) ?? []).flatMap((row, i) => (row === world.self ? [i] : [])),
  }
}

describe('a list that leaves THIS out whatever it is (D9, D14)', () => {
  const kept = (formula: string, spec = graph): string => {
    const result = evaluateText(formula, keepingThis(spec), DOT)
    if (result === null) throw new Error('no formula')
    return shown(result)
  }

  it('leaves THIS out of SIBLINGS and of a list read from the graph where the world’s lists keep it, as the picks of the list', () => {
    for (const formula of [
      '=SIBLINGS',
      `=SIBLINGS[${H}]`,
      `=SUM(FILTER(SIBLINGS; SIBLINGS > 3)[${H}])`,
      `=REFS(${P})`,
      `=REFS(${P})[${H}]`,
      `=SUM(FILTER(REFS(${P}); REFS(${P})[${H}] > 2)[${H}])`,
      `=LINKS(${P})`,
      `=DESCENDANTS(${P})`,
      `=SORT(DESCENDANTS(${L('top')}); 1; -1)`,
      `=SUM(DESCENDANTS(${P})[${H}])`,
      '=ANCESTORS',
    ]) {
      expect(kept(formula), formula).toBe(shown(run(formula, graph)))
    }
    const result = evaluateText('=SIBLINGS', keepingThis(graph), DOT)
    expect(result?.list?.rows).toEqual({ key: 'project', picks: [0, 2] })
    expect(evaluateText(`=DESCENDANTS(${P})`, keepingThis(graph), DOT)?.list?.rows).toEqual({ key: 'descendants:project', picks: [0, 1, 3] })
  })

  it('reads the built-in column of the same rows: the days of SIBLINGS and of a graph list, THIS left out', () => {
    for (const formula of ['=DAYOF(SIBLINGS)', `=DAYOF(DESCENDANTS(${L('march')}))`, `=MAX(DAYOF(DESCENDANTS(${L('agenda')})))`, '=DAYOF(ANCESTORS)']) {
      expect(kept(formula, meetings), formula).toBe(shown(run(formula, meetings)))
    }
    expect(kept(`=DAYOF(DESCENDANTS(${L('march')}))`, meetings)).toBe('values [2026-03-12, 2026-03-12, 2026-03-12, 2026-03-12]')
  })

  it('keeps THIS in CHILDREN’s and a link’s rows there, as the world gives them, and picks nothing where THIS stands in no row', () => {
    expect(kept(`=SUM(${P}[${H}])`)).toBe('16')
    expect(kept(`=COUNTA(${P}[${H}])`)).toBe('3')
    expect(evaluateText(`=REFS(${L('t1')})`, keepingThis(graph), DOT)?.list?.rows).toEqual({ key: 'refs:t1', picks: null })
    expect(evaluateText('=SIBLINGS', keepingThis({ ...graph, self: 'aside' }), DOT)?.list?.rows).toEqual({ key: 'top', picks: [0] })
  })
})

describe('a list where one value has to stand', () => {
  it('is #VALUE! through oneValue, and one value is itself', () => {
    expect(oneValue(run('=CHILDREN * 2', page).value)).toEqual({ kind: 'error', code: '#VALUE!', why: 'list-as-value' })
    expect(oneValue(run('=SUM(CHILDREN)', page).value)).toEqual({ kind: 'number', value: 12 })
  })

  it('is #VALUE! for a row whose formula gives a list, read as an item of the list it is a row of: a list holds no list (D3)', () => {
    expect(both(`=SUM(${L('shed')})`, shed)).toBe('#VALUE! list-as-value')
    expect(both('=SUM(IFERROR(SIBLINGS; 0))', { ...shed, self: 'felt' })).toBe('13')
  })
})

// A project with three tasks, the list of the open ones kept by a formula beside them, and a list of plain values.
const shed: TestWorldSpec = {
  self: 'ask',
  nodes: {
    shed: { value: 'Shed', rows: ['door', 'felt', 'roof', 'open'] },
    door: { value: 5, fields: { hours: 2, status: 'Open' }, parent: 'shed' },
    felt: { value: 3, fields: { hours: 1.5, status: 'Done' }, parent: 'shed' },
    roof: { value: 8, fields: { hours: 4, status: 'Open' }, parent: 'shed' },
    open: { formula: `=FILTER(SIBLINGS; SIBLINGS[${L('status')}] = "Open")`, parent: 'shed', rows: ['note'], fields: { hours: 9 }, refs: ['ask'] },
    note: { value: 'Chase the roofer first' },
    doubled: { formula: '=CHILDREN * 2', rows: ['door', 'felt', 'roof'] },
    total: { formula: '=SUM(CHILDREN)', rows: ['door', 'felt'] },
    earlier: { formula: '=ABOVE', above: ['door', 'felt'], parent: 'shed' },
    loose: { formula: '=ABOVE', above: ['door', 'felt'] },
    ping: { formula: `=FILTER(${L('pong')}; ${L('pong')} > 1)` },
    pong: { formula: `=SORT(${L('ping')})` },
    ask: { value: '' },
  },
}

describe('a link to a formula whose result is a list (D15)', () => {
  const O = L('open')
  const HOURS = L('hours')

  it('is the list where one value is taken, where a list is, and where either is', () => {
    expect(both(`=${O}`, shed)).toBe('nodes [5, 8]')
    expect(both(`=${O} * 2`, shed)).toBe('values [10, 16]')
    expect(both(`=COUNT(${O})`, shed)).toBe('2')
    expect(both(`=SUM(${O})`, shed)).toBe('13')
    expect(both(`=FILTER(${O}; ${O} > 5)`, shed)).toBe('nodes [8]')
    expect(both(`=SUM(${L('doubled')})`, shed)).toBe('32')
    expect(both(`=COUNTIF(${L('doubled')}; ">8")`, shed)).toBe('2')
  })

  it('keeps its nodes: the result names them, and they are rows of the list the formula read', () => {
    for (const across of [false, true]) {
      const result = run(`=${O}`, across ? { ...shed, across } : shed)
      expect(summary(result)).toMatchObject({ of: 'nodes', length: 2, nodes: ['door', 'roof'] })
      expect(result.list?.rows).toEqual({ key: 'shed', picks: [0, 2] })
      expect(run(`=SORT(${O}; 1; -1)`, across ? { ...shed, across } : shed).list?.rows).toEqual({ key: 'shed', picks: [2, 0] })
    }
  })

  it('reads a property across its items, and its node’s own after [@', () => {
    expect(both(`=${O}[${HOURS}]`, shed)).toBe('values [2, 4]')
    expect(both(`=SUM(${O}[${HOURS}])`, shed)).toBe('6')
    expect(both(`=SUM(FILTER(${O}; ${O} > 5)[${HOURS}])`, shed)).toBe('4')
    expect(both(`=LET(r; ${O}; SUM(r[${HOURS}]) + COUNT(r))`, shed)).toBe('8')
    expect(both(`=${O}[@${HOURS}]`, shed)).toBe('9')
    expect(both(`=${L('doubled')}[${HOURS}]`, shed)).toBe('#VALUE! not-nodes')
  })

  it('still names the node where a node is taken, and a formula with one value keeps the link’s rule', () => {
    expect(both(`=REFS(${O})`, { ...shed, self: 'elsewhere' })).toBe('nodes [""]')
    expect(both(`=${L('total')}`, shed)).toBe('8')
    expect(both(`=COUNTIF(${L('total')}; ">4")`, shed)).toBe('1')
    expect(both(`=SUM(${L('total')}[${HOURS}])`, shed)).toBe('0')
    expect(both(`=SUMIF(${L('total')}[${HOURS}]; ">1")`, shed)).toBe('3.5')
  })

  it('leaves the formula asking out, its other items found again in the asker’s rows of the same list', () => {
    const asking: TestWorldSpec = { ...shed, self: 'roof' }
    expect(both(`=${O}`, asking)).toBe('nodes [5]')
    expect(both(`=SUM(${O}[${HOURS}])`, asking)).toBe('2')
    expect(run(`=${O}`, asking).list?.rows).toEqual({ key: 'shed', picks: [0] })
  })

  it('finds the rows above another formula in that formula’s parent, and gives them as plain values with none', () => {
    expect(both(`=${L('earlier')}`, shed)).toBe('nodes [5, 3]')
    expect(both(`=SUM(${L('earlier')}[${HOURS}])`, shed)).toBe('3.5')
    expect(both(`=${L('loose')}`, shed)).toBe('values [5, 3]')
  })

  it('is #REF! when two list formulas link each other', () => {
    expect(both(`=${L('pong')}`, { ...shed, self: 'ping' })).toBe('#REF! cycle')
    expect(both(`=${L('ping')}`, shed)).toBe('#REF! cycle')
    expect(both(`=SUM(${L('pong')})`, shed)).toBe('#REF! cycle')
  })

  it('gives the items through the world: none for a node that is no formula, and none while the formula is being read', () => {
    const world = testWorld(shed)
    expect(world.items('door')).toBeNull()
    expect(world.items('open')?.length).toBe(2)
    expect(world.value('open')).toMatchObject({ kind: 'list', of: 'nodes', length: 2 })
    expect(testWorld(shed, DOT, { value: 0, rows: 0 }, new Set(['open'])).items('open')).toBeNull()
  })
})

describe('a property with several values (backlog #31)', () => {
  const people = `[@${formatOrgLink('who', 'People')}]`
  const meeting: TestWorldSpec = {
    self: 'm',
    nodes: {
      m: { value: 'Kickoff', fields: { who: ['Rita Moura', 'Tomás Vale'], cost: [3, 4], one: ['Ada'], none: [] } },
    },
  }
  const across: TestWorldSpec = { ...meeting, across: true }

  it('is every value in order where a list is taken', () => {
    expect(shown(run(`=TEXTJOIN(", "; TRUE; ${people})`, across))).toBe('"Rita Moura, Tomás Vale"')
    expect(shown(run(`=COUNTA(${people})`, across))).toBe('2')
    expect(shown(run(`=SUM([@${formatOrgLink('cost', 'Cost')}])`, across))).toBe('7')
    expect(shown(run(`=SORT(${people}; 1; -1)`, across))).toBe('values ["Tomás Vale", "Rita Moura"]')
    // On THIS written out, and through a name LET binds to THIS.
    expect(shown(run(`=TEXTJOIN("/"; TRUE; THIS[${formatOrgLink('who', 'People')}])`, across))).toBe('"Rita Moura/Tomás Vale"')
    expect(shown(run(`=LET(r; THIS; TEXTJOIN("/"; TRUE; r[@${formatOrgLink('who', 'People')}]))`, across))).toBe('"Rita Moura/Tomás Vale"')
  })

  it('is its first value where one value is taken', () => {
    expect(shown(run(`=${people}`, across))).toBe('"Rita Moura"')
    expect(shown(run(`=${people} & "!"`, across))).toBe('"Rita Moura!"')
    expect(shown(run(`=LEN(${people})`, across))).toBe('10')
  })

  it('is one value with one value or none, a list of plain values holding no node', () => {
    expect(shown(run(`=TEXTJOIN(", "; TRUE; [@${formatOrgLink('one', 'One')}])`, across))).toBe('"Ada"')
    expect(shown(run(`=TEXTJOIN(", "; TRUE; [@${formatOrgLink('none', 'None')}])`, across))).toBe('""')
    expect(shown(run(`=SORT(${people})[${formatOrgLink('email', 'Email')}]`, across))).toBe('#VALUE! not-nodes')
  })

  it('is its first value in a world read a row at a time', () => {
    expect(shown(run(`=TEXTJOIN(", "; TRUE; ${people})`, meeting))).toBe('"Rita Moura"')
  })
})

describe('a comparison of a list with one value, read at once from its column (backlog #1713)', () => {
  const OPS = ['=', '<>', '<', '>', '<=', '>='] as const
  // Numbers one part in 2^48 apart, at the edge of LibreOffice's tolerance, and closer, inside it.
  const NUMS = [
    0,
    1,
    -1,
    2.5,
    3,
    1 + 2 ** -48,
    1 - 2 ** -48,
    1 + 2 ** -50,
    1 - 2 ** -51,
    1 + 2 ** -46,
    1e6,
    1e6 * (1 + 2 ** -48),
    -1e6 * (1 - 2 ** -48),
    0.1 + 0.2,
    0.3,
  ]
  const TEXTS = ['', 'apple', 'Zebra', '5']
  const DATES = [date('2026-03-01'), date('2026-03-01', 600), date('2026-02-28'), date('2026-03-02', 1)]
  const OTHERS: FormulaValue[] = [
    { kind: 'boolean', value: true },
    { kind: 'boolean', value: false },
    { kind: 'error', code: '#DIV/0!', why: 'division-by-zero' },
  ]
  const EMPTY_VALUE: FormulaValue = { kind: 'empty' }

  // A seeded walk, so a failure repeats.
  let seed = 1713
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed % n
  }
  const one = <T>(xs: readonly T[]): T => xs[rand(xs.length)] as T
  const numberItem = (): FormulaValue => ({ kind: 'number', value: one(NUMS) })
  const textItem = (): FormulaValue => ({ kind: 'text', value: one(TEXTS) })
  /** An item of a list of numbers, text and empty items (the column answers), of dates and empty ones (it answers against a date), or of every kind (it may not). */
  const itemOf = (mix: number): FormulaValue => {
    const pick = rand(mix === 2 ? 6 : 3)
    if (mix === 1) return pick === 0 ? EMPTY_VALUE : one(DATES)
    return [numberItem, textItem, () => EMPTY_VALUE, () => one(DATES), () => one(OTHERS), numberItem][pick]?.() ?? EMPTY_VALUE
  }
  const operandOf = (): FormulaValue => [numberItem, numberItem, () => one(DATES), textItem, () => EMPTY_VALUE, () => one(OTHERS)][rand(6)]?.() ?? EMPTY_VALUE

  /** A world whose columns count the comparisons they answered at once. */
  function counted(spec: TestWorldSpec, hits: { n: number }): FormulaWorld {
    const world = testWorld(spec, DOT)
    const across = world.across
    if (across === undefined) return world
    world.across = (of, field) => {
      const column = across(of, field)
      const compare = column?.compare
      if (column === null || compare === undefined) return column
      return {
        ...column,
        compare: (op, value) => {
          const mask = compare(op, value)
          if (mask !== null) hits.n++
          return mask
        },
      }
    }
    return world
  }

  function shownIn(formula: string, world: FormulaWorld): string {
    const result = evaluateText(formula, world, DOT)
    if (result === null) throw new Error('no formula')
    return shown(result)
  }

  it('gives what the items read one by one give, over random columns of every kind, every operator, the value on either side', () => {
    const hits = { n: 0 }
    let asked = 0
    for (let trial = 0; trial < 400; trial++) {
      const mix = rand(3)
      const length = rand(9)
      const nodes: Record<string, TestNode> = {}
      const rows: string[] = []
      for (let i = 0; i < length; i++) {
        nodes[`r${String(i)}`] = { value: itemOf(mix), fields: { hours: itemOf(mix) } }
        rows.push(`r${String(i)}`)
      }
      // The formula's own row in the middle, which every list leaves out.
      rows.splice(rand(length + 1), 0, 'f')
      nodes['f'] = { rows }
      nodes['v'] = { value: operandOf() }
      const spec: TestWorldSpec = { self: 'f', nodes }
      for (const op of OPS) {
        for (const list of ['CHILDREN', `CHILDREN[${L('hours')}]`]) {
          for (const formula of [`=${list} ${op} ${L('v')}`, `=${L('v')} ${op} ${list}`, `=FILTER(CHILDREN; ${list} ${op} ${L('v')})`]) {
            const byItem = shownIn(formula, testWorld(spec, DOT))
            expect(shownIn(formula, counted({ ...spec, across: true }, hits)), `${formula} over ${JSON.stringify(nodes)}`).toBe(byItem)
            asked++
          }
        }
      }
    }
    // The column answered a good share at once, so the walk held the new path, not only the old one.
    expect(hits.n).toBeGreaterThan(asked / 6)
  })

  it('answers a column of numbers, text and empty items at once, and FILTER keeps what the mask holds', () => {
    const spec: TestWorldSpec = {
      self: 'f',
      across: true,
      nodes: {
        f: { rows: ['a', 'f', 'b', 'c', 'd'] },
        a: { value: 3 },
        b: { value: 'six' },
        c: { value: { kind: 'empty' } },
        d: { value: 1 + 2 ** -50 },
        one: { value: 1 },
      },
    }
    const hits = { n: 0 }
    expect(shownIn('=CHILDREN > 2', counted(spec, hits))).toBe('values [TRUE, TRUE, FALSE, FALSE]')
    expect(shownIn(`=${L('one')} = CHILDREN`, counted(spec, hits))).toBe('values [FALSE, FALSE, FALSE, TRUE]')
    expect(shownIn('=FILTER(CHILDREN; 2 <= CHILDREN)', counted(spec, hits))).toBe('nodes [3, "six"]')
    expect(hits.n).toBe(3)
    // Text, an error or an empty value on the other side: the items are read one by one.
    expect(shownIn('=CHILDREN = "six"', counted(spec, hits))).toBe('values [FALSE, TRUE, FALSE, FALSE]')
    expect(hits.n).toBe(3)
  })
})
