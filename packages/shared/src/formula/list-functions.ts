// The list functions (FX6, docs/plans/fx6-nodes-and-lists.md D6, D12):
// FILTER, SORT, SORTBY and UNIQUE, with LibreOffice 24.8's signatures, over
// a list, which has one column. Each gives items of the list it was given,
// kept or put in another order (`pick`), so a list of nodes stays one of
// nodes. A list function runs once: a list where it takes one value is
// `#VALUE!` (D5), which the evaluator's call says. Where Aleph differs from
// LibreOffice on purpose: an empty list is a list (D6), and a list has no
// second column to sort by or to compare.
//
// REFS, LINKS, PLACES and DESCENDANTS (D10, D11, D13, D14) are Aleph's own:
// each takes a node and gives a list of nodes read from the graph, the
// formula's own node left out.
//
// DAYOF (D16, D17) is Aleph's own too: the Calendar day a node sits in, as a
// date, and for a list of nodes a list of dates. It stands here since it
// answers with one value or a list, by what it is given.

import type { FormulaSignature, FormulaSource, FormulaValue } from '../types/formula.js'
import type { Arg, FormulaCall, List } from './call.js'
import { toBoolean, toNumber } from './coerce.js'
import { BUILT_IN_FIELDS } from './sources.js'
import { itemAt, lengthOf, listOf, pick, scalar } from './spread.js'
import { compareValues, ERRORS, type ErrorValue } from './values.js'

/** A function that gives a list, or a value or a list by what it is given: its signature, and what it makes of a call. */
export interface ListFunction extends FormulaSignature {
  list(call: FormulaCall): Arg
}

const isError = (x: object): x is ErrorValue => 'code' in x

/** Argument `i` where a list is taken, one value a list of that one; the error it is, if it is one. */
function listArg(call: FormulaCall, i: number): List | ErrorValue {
  const arg = call.list(i)
  if (arg.kind === 'list') return arg
  return arg.v.kind === 'error' ? arg.v : listOf([arg.v])
}

/** Every item of a list, read once. */
function valuesOf(list: List): FormulaValue[] {
  return Array.from({ length: lengthOf(list) }, (_, i) => itemAt(list, i))
}

/** Argument `i` as a test, false when it is left out; the error it holds, if any. */
function flag(call: FormulaCall, i: number): boolean | ErrorValue {
  if (i >= call.count || call.missing(i)) return false
  return toBoolean(call.value(i).v)
}

/** Argument `i` as one of the numbers SORT and SORTBY take there, 1 when it is left out; any other number is `bad-order`. */
function choice(call: FormulaCall, i: number, allowed: readonly number[]): number | ErrorValue {
  if (i >= call.count || call.missing(i)) return 1
  const n = toNumber(call.value(i).v, call.options.decimalMark)
  if (typeof n !== 'number') return n
  return allowed.includes(n) ? n : ERRORS.badOrder
}

const ASCENDING_ONLY = [1]
const ORDERS = [1, -1]

/** Where a value stands among the kinds no comparison orders: numbers, then dates, then text, then errors. */
function rank(v: FormulaValue): number {
  if (v.kind === 'error') return 3
  if (v.kind === 'text') return 2
  return v.kind === 'date' ? 1 : 0
}

/** Two items in sorting order: as `compareValues` orders them; two kinds it leaves apart by their rank, and two errors as they stood. */
function order(a: FormulaValue, b: FormulaValue): number {
  const c = compareValues(a, b)
  return typeof c === 'number' ? c : rank(a) - rank(b)
}

/** The indexes of `length` items in the order `compare` gives them; equal items keep the order they stood in. */
function sortedIndexes(length: number, compare: (i: number, j: number) => number): number[] {
  return Array.from({ length }, (_, i) => i).sort(compare)
}

/** The values a sort reads, and whether smallest (1) or largest (-1) comes first. */
interface SortKey {
  readonly values: readonly FormulaValue[]
  readonly direction: number
}

/** `list` in the order of `keys`, the first deciding and each next one breaking its ties. */
function sortedBy(list: List, keys: readonly SortKey[]): List {
  const item = (key: SortKey, i: number): FormulaValue => key.values[i] ?? { kind: 'empty' }
  return pick(
    list,
    sortedIndexes(lengthOf(list), (i, j) => {
      for (const key of keys) {
        const c = key.direction * order(item(key, i), item(key, j))
        if (c !== 0) return c
      }
      return 0
    }),
  )
}

/** The indexes of the tests that hold, as IF reads a test, an item at a time; the first error among them, if any. */
function passing(tests: List, length: number): number[] | ErrorValue {
  const kept: number[] = []
  for (let i = 0; i < length; i++) {
    const passes = toBoolean(itemAt(tests, i))
    if (typeof passes !== 'boolean') return passes
    if (passes) kept.push(i)
  }
  return kept
}

/** The indexes a comparison's mask holds 1 at (backlog #1713): its truths read with no item made. */
function maskedIndexes(mask: Uint8Array): number[] {
  const kept: number[] = []
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1) kept.push(i)
  return kept
}

/** `FILTER(list; test; [fallback])`: the items whose test holds, as IF reads a test. Nothing passing is an empty list (D6), or the fallback when one is given. */
function filter(call: FormulaCall): Arg {
  const list = listArg(call, 0)
  if (isError(list)) return scalar(list)
  const tests = listArg(call, 1)
  if (isError(tests)) return scalar(tests)
  const length = lengthOf(list)
  if (lengthOf(tests) !== length) return scalar(ERRORS.listsDiffer)
  const kept = tests.mask === undefined ? passing(tests, length) : maskedIndexes(tests.mask)
  if (isError(kept)) return scalar(kept)
  if (kept.length === 0 && call.count > 2 && !call.missing(2)) return call.value(2)
  return pick(list, kept)
}

/** `SORT(list; [index]; [order])`: smallest first, or largest first with -1. A list has one column, so the index is 1. */
function sort(call: FormulaCall): Arg {
  const list = listArg(call, 0)
  if (isError(list)) return scalar(list)
  const index = choice(call, 1, ASCENDING_ONLY)
  if (typeof index !== 'number') return scalar(index)
  const direction = choice(call, 2, ORDERS)
  if (typeof direction !== 'number') return scalar(direction)
  return sortedBy(list, [{ values: valuesOf(list), direction }])
}

/** `SORTBY(list; by; [order]; …)`: the list in the order of other lists of its length, each with its own order. */
function sortBy(call: FormulaCall): Arg {
  const list = listArg(call, 0)
  if (isError(list)) return scalar(list)
  const keys: SortKey[] = []
  for (let i = 1; i < call.count; i += 2) {
    const by = listArg(call, i)
    if (isError(by)) return scalar(by)
    if (lengthOf(by) !== lengthOf(list)) return scalar(ERRORS.listsDiffer)
    const direction = choice(call, i + 1, ORDERS)
    if (typeof direction !== 'number') return scalar(direction)
    keys.push({ values: valuesOf(by), direction })
  }
  return sortedBy(list, keys)
}

/** The group each node of a list is in: its node's, or its row's where the world names rows by no id. */
function nodeGroups(list: List): number[] {
  const groups = new Map<string | number, number>()
  return Array.from({ length: lengthOf(list) }, (_, i) => {
    const key = list.from?.node(i) ?? list.from?.picks?.[i] ?? i
    const group = groups.get(key) ?? groups.size
    groups.set(key, group)
    return group
  })
}

/** The group each value is in: values that compare equal share one, and an error is alone in its own. */
function valueGroups(values: readonly FormulaValue[]): number[] {
  const at = (i: number): FormulaValue => values[i] ?? { kind: 'empty' }
  const groups = new Array<number>(values.length).fill(0)
  let group = -1
  let first = -1
  for (const i of sortedIndexes(values.length, (a, b) => order(at(a), at(b)))) {
    if (first < 0 || compareValues(at(first), at(i)) !== 0) {
      group++
      first = i
    }
    groups[i] = group
  }
  return groups
}

/** `UNIQUE(list; [by column]; [once])`: each item once, where it first stands; with `once`, the items that stand once alone. Nodes by node, values as they compare. */
function unique(call: FormulaCall): Arg {
  const list = listArg(call, 0)
  if (isError(list)) return scalar(list)
  const byColumn = flag(call, 1)
  if (typeof byColumn !== 'boolean') return scalar(byColumn)
  // A list has one column: compared by column, it would be one item.
  if (byColumn) return scalar(ERRORS.wrongType)
  const once = flag(call, 2)
  if (typeof once !== 'boolean') return scalar(once)
  const groups = list.from === undefined ? valueGroups(valuesOf(list)) : nodeGroups(list)
  const sizes = new Map<number, number>()
  for (const group of groups) sizes.set(group, (sizes.get(group) ?? 0) + 1)
  const seen = new Set<number>()
  const kept: number[] = []
  groups.forEach((group, i) => {
    if (seen.has(group)) return
    seen.add(group)
    if (!once || sizes.get(group) === 1) kept.push(i)
  })
  return pick(list, kept)
}

/** `REFS(node; [property])`: the nodes that link to a node or name it in a property; with a property, `[field]`, those naming it there. */
function refs(call: FormulaCall): Arg {
  const of = call.node(0)
  if (typeof of !== 'string') return scalar(of)
  if (call.count < 2 || call.missing(1)) return call.source({ kind: 'refs', of })
  const field = call.fieldRef(1)
  if (field !== null) return call.source({ kind: 'refs', of, field })
  // Anything but a property's name: the error it is, or a value where a name goes.
  const given = call.value(1).v
  return scalar(given.kind === 'error' ? given : ERRORS.wrongType)
}

/** A function of one node that gives a list read from the graph, by its kind. */
function fromGraph(kind: Exclude<FormulaSource['kind'], 'refs' | 'ancestors'>): (call: FormulaCall) => Arg {
  return (call) => {
    const of = call.node(0)
    return typeof of === 'string' ? call.source({ kind, of }) : scalar(of)
  }
}

/** `DAYOF(node)`: the Calendar day a node sits in, empty under no day; given a list of nodes, each one's day. Read as the built-in column `@day`. */
function dayOf(call: FormulaCall): Arg {
  return call.fieldOf(0, BUILT_IN_FIELDS.day)
}

const LIST: FormulaSignature['args'][number] = { name: 'list', slot: 'list', takes: 'any' }
const NODE: FormulaSignature['args'][number] = { name: 'node', slot: 'node', takes: 'any' }

export const LIST_FUNCTIONS: readonly ListFunction[] = [
  {
    name: 'FILTER',
    args: [LIST, { name: 'test', slot: 'list', takes: 'test' }, { name: 'fallback', slot: 'value', takes: 'any', optional: true }],
    gives: 'list',
    list: filter,
  },
  {
    name: 'SORT',
    args: [LIST, { name: 'index', slot: 'value', takes: 'number', optional: true }, { name: 'order', slot: 'value', takes: 'number', optional: true }],
    gives: 'list',
    list: sort,
  },
  {
    name: 'SORTBY',
    args: [LIST, { name: 'by', slot: 'list', takes: 'any', repeat: true }, { name: 'order', slot: 'value', takes: 'number', optional: true, repeat: true }],
    gives: 'list',
    list: sortBy,
  },
  {
    name: 'UNIQUE',
    args: [LIST, { name: 'by column', slot: 'value', takes: 'test', optional: true }, { name: 'once', slot: 'value', takes: 'test', optional: true }],
    gives: 'list',
    list: unique,
  },
  { name: 'REFS', args: [NODE, { name: 'property', slot: 'field', takes: 'any', optional: true }], gives: 'list', list: refs },
  { name: 'LINKS', args: [NODE], gives: 'list', list: fromGraph('links') },
  { name: 'PLACES', args: [NODE], gives: 'list', list: fromGraph('places') },
  { name: 'DESCENDANTS', args: [NODE], gives: 'list', list: fromGraph('descendants') },
  { name: 'DAYOF', args: [NODE], gives: 'date', list: dayOf },
]

/**
 * LET's signature (D8): the picker offers it with the functions and the hint
 * shows it, though it is syntax (`parse.ts`), so it has no function behind it.
 * Its pairs repeat, and the calculation closes it.
 */
export const LET_SIGNATURE: FormulaSignature = {
  name: 'LET',
  args: [
    { name: 'name', slot: 'value', takes: 'any', repeat: true },
    { name: 'value', slot: 'either', takes: 'any', repeat: true },
    { name: 'calculation', slot: 'either', takes: 'any' },
  ],
  gives: 'value',
}
