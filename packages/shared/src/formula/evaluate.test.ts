import { describe, expect, it } from 'vitest'
import { formatOrgLink } from '../org-label.js'
import type { FormulaResult } from '../types/formula.js'
import { formulaOptionsFor } from './canonical.js'
import { evaluateText } from './evaluate.js'
import { DOT, testWorld, type TestWorldSpec, type WorldCounts } from './test-world.js'
import { date } from './values.js'

const L = (id: string, label = id): string => formatOrgLink(id, label)

function run(formula: string, spec: TestWorldSpec = {}, options = DOT) {
  const result = evaluateText(formula, testWorld(spec, options), options)
  if (result === null) throw new Error('no formula')
  return result
}

/** The value as a short string: a number, "text", TRUE, a day, the error with its reason, or a list's items in brackets. */
function show(v: FormulaResult): string {
  switch (v.kind) {
    case 'list':
      return `[${v.head.map(show).join(', ')}]`
    case 'number':
      return String(v.value)
    case 'text':
      return JSON.stringify(v.value)
    case 'boolean':
      return v.value ? 'TRUE' : 'FALSE'
    case 'date':
      return v.minutes === undefined ? v.day : `${v.day}+${v.minutes}m`
    case 'error':
      return `${v.code} ${v.why}`
    case 'empty':
      return 'empty'
  }
}

const value = (formula: string, spec: TestWorldSpec = {}, options = DOT): string => show(run(formula, spec, options).value)

const budget: TestWorldSpec = {
  self: 'total',
  nodes: {
    expenses: { value: 'Expenses', rows: ['rent', 'food', 'note', 'bus', 'total'] },
    rent: { formula: 'Rent =800' },
    food: { value: 120 },
    note: { value: 'paid in cash' },
    bus: { value: 45 },
    income: { value: 2000 },
    empty: { value: 'Nothing', rows: [] },
    day: { value: date('2026-12-25') },
  },
}

describe('links and lists', () => {
  it('reads a linked number and a linked formula', () => {
    expect(value(`=${L('food')}*2`, budget)).toBe('240')
    expect(value(`=${L('rent')}*12`, budget)).toBe('9600')
  })

  it('takes a plain node for its rows where either is taken, and skips what is no number', () => {
    expect(value(`=SUM(${L('expenses')})`, budget)).toBe('965')
    expect(value(`=${L('income')}-SUM(${L('expenses')})`, budget)).toBe('1035')
    expect(value(`=COUNT(${L('expenses')})`, budget)).toBe('3')
    expect(value(`=COUNTA(${L('expenses')})`, budget)).toBe('4')
  })

  it('takes a valued node for its value where either is taken', () => {
    expect(value(`=SUM(${L('food')};${L('bus')})`, budget)).toBe('165')
    expect(value(`=SUM(${L('rent')})`, budget)).toBe('800')
  })

  it('leaves the formula out of every list it reads, so it never sums itself', () => {
    expect(value(`=SUM(${L('expenses')})`, budget)).toBe('965')
    expect(value('=SUM(CHILDREN)', { self: 'p', nodes: { p: { rows: ['a', 'p'] }, a: { value: 2 } } })).toBe('2')
  })

  it('says a list stood where one value is taken', () => {
    expect(value(`=${L('expenses')}+1`, budget)).toBe('#VALUE! list-as-value')
    expect(value(`=${L('note')}+1`, budget)).toBe('#VALUE! not-a-number')
    // CHILDREN alone is a list, the formula's result (FX6): `lists.test.ts` holds the rest.
    expect(value('=CHILDREN', { self: 'p', nodes: { p: { rows: ['a', 'b'] }, a: { value: 2 }, b: { value: 3 } } })).toBe('[2, 3]')
    expect(value(`="Spent: "&${L('expenses')}`, budget)).toBe('"Spent: Expenses"')
  })

  it('reads the positional words', () => {
    const spec: TestWorldSpec = {
      self: 't',
      nodes: { t: { rows: ['a', 'b'], above: ['x', 'y'] }, a: { value: 1 }, b: { value: 2 }, x: { value: 10 }, y: { value: 'z' } },
    }
    expect(value('=SUM(CHILDREN)', spec)).toBe('3')
    expect(value('=SUM(ABOVE)', spec)).toBe('10')
    expect(value('=COUNTA(ABOVE)', spec)).toBe('2')
    expect(value('=THIS', spec)).toBe('#REF! cycle')
  })

  it('reads THIS as the row’s typed text where the world has it, always as text (backlog #31, D2)', () => {
    const typed = (text: string, formula: string): string => value(formula, { self: 't', typed: text, nodes: { t: { value: 'Built' } } })
    expect(typed('Kickoff', '=THIS')).toBe('"Kickoff"')
    expect(typed('Kickoff', '=THIS & "!"')).toBe('"Kickoff!"')
    expect(typed('Kickoff', '=TEXTJOIN(" — "; TRUE; THIS; "x")')).toBe('"Kickoff — x"')
    expect(typed('Kickoff', '=COUNTA(THIS)')).toBe('1')
    expect(typed('', '=LEN(THIS)')).toBe('0')
    // A typed number or truth reads as typed.
    expect(typed('2026', '=THIS')).toBe('"2026"')
    expect(typed('True', '=THIS')).toBe('"True"')
    // Without it, THIS where a value or a list is taken is `#REF!` as before, in each way it is asked.
    const spec: TestWorldSpec = { self: 't', nodes: { t: { value: 'Built' } } }
    expect(value('=THIS & "!"', spec)).toBe('#REF! cycle')
    expect(value('=CONCAT(THIS)', spec)).toBe('#REF! cycle')
    expect(value('=TEXTJOIN(", "; TRUE; THIS)', spec)).toBe('#REF! cycle')
  })

  it('reads fields: its own, a node’s, and across a list', () => {
    const spec: TestWorldSpec = {
      self: 'inv',
      nodes: {
        inv: { fields: { price: 10, qty: 3 } },
        flat: { value: 2, fields: { price: 700 } },
        orders: { value: 'Orders', rows: ['o1', 'o2'] },
        o1: { fields: { price: 5 } },
        o2: { fields: { price: 7 } },
      },
    }
    expect(value(`=[@${L('price')}]*[@${L('qty')}]`, spec)).toBe('30')
    expect(value(`=${L('flat')}[${L('price')}]`, spec)).toBe('700')
    expect(value(`=SUM(${L('orders')}[${L('price')}])`, spec)).toBe('12')
    expect(value(`=SUM(${L('flat')}[${L('price')}])`, spec)).toBe('700')
  })

  describe('property references (FX4)', () => {
    // An invented #invoice tag: Price and Qty stored, Total held per node.
    // The lists are read from a day, since a list leaves the formula's own node out.
    const invoices: TestWorldSpec = {
      self: 'day',
      nodes: {
        inv1: { value: 'Invoice 1', fields: { price: 12, qty: 3, total: 36 }, rows: ['line1', 'line2'] },
        inv2: { value: 'Invoice 2', fields: { price: 10, qty: { kind: 'empty' }, total: 10 } },
        inv3: { value: 'Invoice 3', fields: { price: 4 } },
        memo: { value: 'Memo' },
        line1: { value: 5 },
        line2: { value: 7 },
        invoice: { value: 'invoice', carriers: ['inv1', 'inv2', 'inv3'] },
        list: { value: 'Invoices', rows: ['inv1', 'inv2', 'inv3', 'memo'] },
      },
    }
    const onInvoice: TestWorldSpec = { ...invoices, self: 'inv1' }

    it('multiplies two of the node’s own properties', () => {
      expect(value(`=[@${L('price')}]*[@${L('qty')}]`, onInvoice)).toBe('36')
    })

    it('counts an empty value as 0 in arithmetic', () => {
      expect(value(`=[@${L('price')}]*[@${L('qty')}]`, { ...invoices, self: 'inv2' })).toBe('0')
      expect(value(`=[@${L('price')}]+[@${L('qty')}]`, { ...invoices, self: 'inv2' })).toBe('10')
    })

    it('reads a property the node doesn’t have as empty', () => {
      expect(value(`=[@${L('qty')}]`, { ...invoices, self: 'memo' })).toBe('0')
      expect(value(`=[@${L('qty')}]+1`, { ...invoices, self: 'memo' })).toBe('1')
      expect(value(`=COUNTA(${L('memo')}[${L('qty')}])`, invoices)).toBe('0')
    })

    it('sums a property across a list’s rows, a row lacking it adding nothing', () => {
      expect(value(`=SUM(${L('list')}[${L('total')}])`, invoices)).toBe('46')
      expect(value(`=COUNT(${L('list')}[${L('total')}])`, invoices)).toBe('2')
      expect(value(`=SUM(${L('list')}[${L('price')}])`, invoices)).toBe('26')
    })

    it('reads a tag node’s carriers as its rows', () => {
      expect(value(`=SUM(${L('invoice')}[${L('price')}])`, invoices)).toBe('26')
      expect(value(`=COUNTA(${L('invoice')}[${L('price')}])`, invoices)).toBe('3')
      expect(value('=SUM(CHILDREN)', onInvoice)).toBe('12')
      const { reads } = run(`=SUM(${L('invoice')}[${L('total')}])`, invoices)
      expect([...reads.rows]).toEqual(['invoice'])
      expect([...reads.fieldsAcross]).toEqual(['total'])
    })

    it('gives the same values read a row at a time and as a column at once (step 7)', () => {
      const withText: TestWorldSpec = { ...invoices, nodes: { ...invoices.nodes, inv3: { value: 'Invoice 3', fields: { price: 'four', total: 2.5 } } } }
      const formulas = [
        `=SUM(${L('list')}[${L('total')}])`,
        `=SUM(4;${L('list')}[${L('total')}];1)`,
        `=AVERAGE(${L('list')}[${L('total')}])`,
        `=AVERAGE(${L('memo')}[${L('total')}])`,
        `=MIN(${L('invoice')}[${L('price')}])`,
        `=MAX(${L('invoice')}[${L('price')}];50)`,
        `=MIN(${L('memo')}[${L('price')}])`,
        `=COUNT(${L('list')}[${L('qty')}])`,
        `=COUNTA(${L('list')}[${L('price')}])`,
        `=SUMIF(${L('list')}[${L('price')}];">5")`,
        `=SUM(${L('gone')}[${L('price')}])`,
        '=SUM(CHILDREN[price])',
      ]
      for (const spec of [invoices, onInvoice, withText]) {
        const nodes = { ...spec.nodes, gone: { gone: true as const } }
        for (const f of formulas) expect(value(f, { ...spec, nodes, across: true }), f).toBe(value(f, { ...spec, nodes }))
      }
      expect(run(`=SUM(${L('invoice')}[${L('total')}])`, { ...invoices, across: true }).reads.rows).toEqual(new Set(['invoice']))
    })

    it('gives #NAME? for a name in brackets that links no property', () => {
      expect(value('=[@Price]*2', onInvoice)).toBe('#NAME? unknown-field')
      expect(value(`=SUM(${L('list')}[Total])`, invoices)).toBe('#NAME? unknown-field')
      expect(value('=SUM(CHILDREN[Total])', onInvoice)).toBe('#NAME? unknown-field')
      expect(value('=IFERROR([@Unit price];1)', onInvoice)).toBe('1')
    })
  })

  it('gives the same values with a list’s rows read one by one and at once, its text counted and never added (step 7)', () => {
    const mixed: TestWorldSpec = {
      self: 't',
      nodes: {
        t: { rows: ['a', 'b', 'c', 't'], above: ['x', 'y', 'z'] },
        a: { value: 1 },
        b: { value: 'two' },
        c: { formula: '=3' },
        x: { value: 10 },
        y: { value: 'z' },
        z: { value: date('2026-12-25') },
        words: { value: 'Words', rows: ['b', 'y', 'none'] },
        none: {},
        gone: { gone: true },
      },
    }
    const formulas = [
      `=SUM(${L('expenses')})`,
      `=COUNT(${L('expenses')})`,
      `=COUNTA(${L('expenses')})`,
      `=AVERAGE(${L('expenses')};5)`,
      `=MIN(${L('expenses')})`,
      `=MAX(${L('expenses')})`,
      `=COUNTIF(${L('expenses')};"paid*")`,
      `=SUMIF(${L('expenses')};">100")`,
      `=SUM(${L('words')})`,
      `=COUNTA(${L('words')})`,
      `=MAX(${L('words')})`,
      `=AVERAGE(${L('words')})`,
      `=SUM(${L('empty')})`,
      `=SUM(${L('gone')})`,
      '=SUM(CHILDREN)',
      '=COUNTA(CHILDREN)',
      '=SUM(ABOVE)',
      '=COUNT(ABOVE)',
      '=COUNTA(ABOVE)',
      '=MAX(ABOVE)',
    ]
    for (const spec of [budget, mixed]) {
      const nodes = { ...budget.nodes, ...mixed.nodes, ...spec.nodes }
      for (const f of formulas) expect(value(f, { ...spec, nodes, across: true }), f).toBe(value(f, { ...spec, nodes }))
    }
    expect(value(`=COUNTA(${L('words')})`, { ...mixed, across: true })).toBe('2')
    expect(value(`=SUM(${L('words')})`, { ...mixed, across: true })).toBe('0')
    const { reads } = run(`=SUM(${L('expenses')})+SUM(ABOVE)`, { ...budget, across: true })
    expect([...reads.rows]).toEqual(['expenses'])
    expect(reads.above).toBe(true)
    expect(reads.fieldsAcross.size).toBe(0)
  })

  it('carries a node gone and a cycle as #REF!', () => {
    const spec: TestWorldSpec = {
      self: 'a',
      nodes: { a: { formula: `=${L('b')}+1` }, b: { formula: `=${L('a')}+1` }, gone: { gone: true } },
    }
    expect(value(`=${L('gone')}+1`, spec)).toBe('#REF! trashed')
    expect(value(`=SUM(${L('gone')})`, spec)).toBe('#REF! trashed')
    expect(value(`=${L('b')}`, { ...spec, self: 'a' })).toBe('#REF! cycle')
  })

  it('reads a web link as no block', () => {
    expect(value('=[[https://example.com][x]]+1')).toBe('#VALUE! not-a-block')
  })
})

describe('operators', () => {
  it('compute as LibreOffice does, a boolean the number 1 or 0', () => {
    expect(value('=-2^2')).toBe('4')
    expect(value('=2^3^2')).toBe('64')
    expect(value('=0.1+0.2=0.3')).toBe('TRUE')
    expect(value('=0.1+0.2-0.3')).toBe('0')
    expect(value('=1/0')).toBe('#DIV/0! division-by-zero')
    expect(value('=0^-1')).toBe('#NUM! out-of-range')
    expect(value('=(-8)^0.5')).toBe('#NUM! out-of-range')
    expect(value('=23%*200')).toBe('46')
    expect(value('="a"<1')).toBe('FALSE')
    expect(value('="a"="A"')).toBe('TRUE')
    expect(value('=TRUE>1')).toBe('FALSE')
    expect(value('=TRUE=1')).toBe('TRUE')
    expect(value('=1&"x"&TRUE')).toBe('"1x1"')
    expect(value('="3"+1')).toBe('4')
    expect(value('="x"+1')).toBe('#VALUE! not-a-number')
  })

  it('writes a number joined to text in the decimal mark', () => {
    expect(value('=1,5&""', {}, formulaOptionsFor(','))).toBe('"1,5"')
  })

  it('takes the first error, left to right', () => {
    expect(value('=1/0+NOPE()')).toBe('#DIV/0! division-by-zero')
    expect(value('=NOPE()+1/0')).toBe('#NAME? unknown-name')
  })

  it('shows an empty result as 0, as a cell does', () => {
    expect(value(`=${L('blank')}`, { nodes: { blank: {} } })).toBe('0')
  })
})

describe('dates, never as serial numbers', () => {
  it('subtracts, shifts and compares', () => {
    expect(value(`=${L('day')}-TODAY()`, budget)).toBe('24')
    expect(value(`=${L('day')}+7`, budget)).toBe('2027-01-01')
    expect(value(`=7+${L('day')}`, budget)).toBe('2027-01-01')
    expect(value(`=${L('day')}-0.5`, budget)).toBe('2026-12-24+720m')
    expect(value(`=${L('day')}>TODAY()`, budget)).toBe('TRUE')
    expect(value(`=${L('day')}*2`, budget)).toBe('#VALUE! wrong-type')
    expect(value(`=${L('day')}>1`, budget)).toBe('#VALUE! wrong-type')
    expect(value(`=TODAY()&""`, budget)).toBe('"2026-12-01"')
  })

  it('gives dates from MIN and MAX, and skips them in SUM', () => {
    const spec: TestWorldSpec = {
      nodes: { due: { value: 'Due', rows: ['d1', 'd2', 'n'] }, d1: { value: date('2026-03-01') }, d2: { value: date('2026-01-15') }, n: { value: 4 } },
    }
    const dates: TestWorldSpec = { nodes: { due: { value: 'Due', rows: ['d1', 'd2'] }, d1: { value: date('2026-03-01') }, d2: { value: date('2026-01-15') } } }
    expect(value(`=MAX(${L('due')})`, dates)).toBe('2026-03-01')
    expect(value(`=MIN(${L('due')})`, dates)).toBe('2026-01-15')
    expect(value(`=MAX(${L('due')})`, spec)).toBe('#VALUE! wrong-type')
    expect(value(`=SUM(${L('due')})`, spec)).toBe('4')
    expect(value(`=COUNT(${L('due')})`, spec)).toBe('3')
    expect(value('=SUM(TODAY())')).toBe('#VALUE! wrong-type')
  })
})

describe('functions', () => {
  it('check how many arguments they take', () => {
    expect(value('=SUM()')).toBe('#ERROR! arguments')
    expect(value('=ROUND(1;2;3)')).toBe('#ERROR! arguments')
    expect(value('=TODAY(1)')).toBe('#ERROR! arguments')
    expect(value('=NOPE(1)')).toBe('#NAME? unknown-name')
    expect(value('=Renda+1')).toBe('#NAME? unknown-name')
  })

  it('follow LibreOffice on typed values', () => {
    expect(value('=SUM("3";1)')).toBe('#VALUE! not-a-number')
    expect(value('=SUM(TRUE;1)')).toBe('2')
    expect(value('=AVERAGE("x")')).toBe('#VALUE! not-a-number')
    expect(value('=ROUND(2.5;0)&"|"&ROUND(-2.5;0)')).toBe('"3|-3"')
    expect(value('=ROUND(2.5;)')).toBe('3')
    expect(value('=IF(1>2;"a")')).toBe('FALSE')
    expect(value('=IF("x";1;2)')).toBe('#VALUE! wrong-type')
    expect(value('=AND(1;TRUE)')).toBe('TRUE')
    expect(value('=OR(0;FALSE)')).toBe('FALSE')
    expect(value('=AND("x")')).toBe('#VALUE! wrong-type')
    expect(value('=NOT(0)')).toBe('TRUE')
    expect(value('=IFERROR(1/0;"none")')).toBe('"none"')
    expect(value('=ABS(-3)')).toBe('3')
    expect(value('=AVERAGE(1;2;3;4)')).toBe('2.5')
    expect(value('=MIN(4;2;8)&"|"&MAX(4;2;8)')).toBe('"2|8"')
    expect(value('=COUNT(1;"2";"x";TRUE)')).toBe('3')
    expect(value('=COUNTA(1;"";"x")')).toBe('3')
  })

  it('match criteria', () => {
    const spec: TestWorldSpec = {
      nodes: {
        list: { value: 'List', rows: ['a', 'b', 'c', 'd', 'e', 'f'] },
        a: { value: 1 },
        b: { value: 5 },
        c: { value: 10 },
        d: { value: 'Apple' },
        e: { value: 'apricot' },
        f: {},
        amounts: { value: 'Amounts', rows: ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'] },
        x1: { value: 100 },
        x2: { value: 200 },
        x3: { value: 300 },
        x4: { value: 400 },
        x5: { value: 500 },
        x6: { value: 600 },
        short: { value: 'Short', rows: ['x1'] },
      },
    }
    expect(value(`=COUNTIF(${L('list')};">4")`, spec)).toBe('2')
    expect(value(`=COUNTIF(${L('list')};5)`, spec)).toBe('1')
    expect(value(`=COUNTIF(${L('list')};"ap*")`, spec)).toBe('2')
    expect(value(`=COUNTIF(${L('list')};"APPLE")`, spec)).toBe('1')
    expect(value(`=COUNTIF(${L('list')};"a?ple")`, spec)).toBe('1')
    expect(value(`=COUNTIF(${L('list')};"<>5")`, spec)).toBe('5')
    expect(value(`=COUNTIF(${L('list')};"")`, spec)).toBe('1')
    expect(value(`=SUMIF(${L('list')};">=5";${L('amounts')})`, spec)).toBe('500')
    expect(value(`=SUMIF(${L('list')};">1")`, spec)).toBe('15')
    expect(value(`=SUMIF(${L('list')};">1";${L('short')})`, spec)).toBe('#VALUE! lists-differ')
  })
})

describe('what an evaluation read', () => {
  it('names the values, lists and clock it read', () => {
    const { reads } = run(`=SUM(${L('expenses')})+${L('income')}+SUM(ABOVE)-[@${L('f')}]`, budget)
    expect([...reads.values].sort()).toEqual(['expenses', 'income'])
    expect([...reads.rows]).toEqual(['expenses'])
    expect(reads.above).toBe(true)
    expect(reads.clock).toBe(false)
    expect(run('=TODAY()').reads.clock).toBe(true)
  })

  it('reads only the branch IF takes', () => {
    const spec: TestWorldSpec = { nodes: { t: { value: 1 }, a: { value: 2 }, b: { value: 3 } } }
    const { reads } = run(`=IF(${L('t')}>0;${L('a')};${L('b')})`, spec)
    expect([...reads.values].sort()).toEqual(['a', 't'])
  })

  it('asks for a long list once, and for each row once', () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => `r${i}`)
    const nodes: Record<string, { value?: number | string; rows?: string[] }> = { big: { value: 'Big', rows } }
    for (const id of rows) nodes[id] = { value: 1 }
    const counts: WorldCounts = { value: 0, rows: 0 }
    const result = evaluateText(`=SUM(${L('big')})`, testWorld({ nodes }, DOT, counts), DOT)
    expect(result?.value).toEqual({ kind: 'number', value: 100_000 })
    expect(counts.rows).toBe(1)
    expect(counts.value).toBe(100_001)
  })
})

describe('the nodes above (#1576)', () => {
  // An invented invoice with its own Total and two lines with theirs; a
  // meeting two levels above a task; the Calendar's day above a row.
  const tree: TestWorldSpec = {
    self: 'line1',
    nodes: {
      cal: { value: 'Calendar' },
      day: { value: date('2026-12-18'), parent: 'cal' },
      inv: { value: 'Invoice 7', parent: 'day', rows: ['line1', 'line2'], fields: { price: 12, total: 450 }, tags: ['invoice'] },
      line1: { value: 'Line one', parent: 'inv', fields: { total: 300, hours: 3 } },
      line2: { value: 'Line two', parent: 'inv', fields: { total: 180 } },
      count: { value: 2 },
      words: { value: 'two' },
      invoice: { value: 'invoice', carriers: ['inv'] },
      bill: { value: 'bill', carriers: [] },
      meeting: { value: 'meeting', carriers: [] },
      gone: { value: 'gone', carriers: [], gone: true },
    },
    extends: { bill: ['invoice'] },
  }
  const both = (formula: string, spec: TestWorldSpec = tree): string => {
    const one = value(formula, spec)
    expect(value(formula, { ...spec, across: true }), formula).toBe(one)
    return one
  }

  it('reads the parent’s own property, and a node’s own after any owner', () => {
    expect(both(`=PARENT[@${L('price')}]`)).toBe('12')
    expect(both(`=[@${L('hours')}]*PARENT[@${L('price')}]`)).toBe('36')
    expect(both(`=THIS[@${L('hours')}]`)).toBe('3')
    expect(both(`=${L('inv')}[@${L('total')}]`)).toBe('450')
  })

  it('counts levels up from THIS, and reads a node above as a link reads it', () => {
    expect(both('=ANCESTOR(2)')).toBe('2026-12-18')
    expect(both('=ANCESTOR(1)&""')).toBe('"Invoice 7"')
    expect(both('=PARENT&""')).toBe('"Invoice 7"')
    expect(both(`=ANCESTOR(${L('count')})`)).toBe('2026-12-18')
  })

  it('reads the parent’s rows where a list is taken, THIS left out', () => {
    expect(both(`=COUNTA(PARENT)`)).toBe('1')
    expect(both(`=SUM(PARENT[${L('total')}])`)).toBe('180')
  })

  it('follows the link’s rule for [Field] with no @ (ASK FIRST 1, answer A)', () => {
    expect(both(`=PARENT[${L('total')}]`)).toBe('450')
    expect(both(`=SUM(PARENT[@${L('total')}])`)).toBe('450')
  })

  it('finds the nearest carrier of a tag, or of one that extends it', () => {
    expect(both(`=ANCESTOR(${L('invoice')})[@${L('price')}]`)).toBe('12')
    expect(both(`=ANCESTOR(${L('bill')})[@${L('price')}]`)).toBe('12')
  })

  it('says why no node is there', () => {
    expect(both('=ANCESTOR(4)')).toBe('#REF! no-ancestor')
    expect(both('=PARENT', { ...tree, self: 'cal' })).toBe('#REF! no-ancestor')
    expect(both(`=ANCESTOR(${L('meeting')})`)).toBe('#REF! untagged')
    for (const n of ['0', '-1', '1.5']) expect(both(`=ANCESTOR(${n})`)).toBe('#NUM! not-a-level')
    expect(both('=ANCESTOR()')).toBe('#ERROR! arguments')
    expect(both('=ANCESTOR(1;2)')).toBe('#ERROR! arguments')
    expect(both(`=ANCESTOR(${L('words')})`)).toBe('#VALUE! not-a-number')
    expect(both(`=ANCESTOR(${L('gone')})`)).toBe('#REF! trashed')
  })
})
