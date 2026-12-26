// Lists inside a formula (FX6, docs/plans/fx6-nodes-and-lists.md D3, D4,
// D20): what makes one, what reads one item of it, and how an operator or a
// function given a list where it takes one value runs once per item. Pure:
// nothing here reads the world.

import { LIST_HEAD, type FormulaColumn, type FormulaList, type FormulaListValue, type FormulaValue } from '../types/formula.js'
import type { Arg, List, ListFrom, Scalar } from './call.js'
import { bool, EMPTY, ERRORS } from './values.js'

/** One value: typed or computed in the formula (`direct`), or read through a link. */
export function scalar(v: FormulaValue, direct = true): Scalar {
  return { kind: 'scalar', v, direct }
}

/** A list of items: of nodes when `from` says where they come from, of plain values without it. */
export function listOf(items: readonly FormulaValue[], from?: ListFrom): List {
  return from === undefined ? { kind: 'list', items } : { kind: 'list', items, from }
}

/** A column as a list: its items made only when a function reads them one by one; of nodes when `from` says where they come from; a comparison's with its `mask`. */
export function columnList(column: FormulaColumn, from: ListFrom | null, mask?: Uint8Array): List {
  let items: FormulaValue[] | null = null
  return {
    kind: 'list',
    column,
    ...(from === null ? {} : { from }),
    ...(mask === undefined ? {} : { mask }),
    get items(): readonly FormulaValue[] {
      items ??= Array.from({ length: column.length }, (_, i) => column.at(i))
      return items
    },
  }
}

const TRUE = bool(true)
const FALSE = bool(false)

/** A comparison's truths as a list of plain values (backlog #1713): its items the shared TRUE and FALSE, and its mask for FILTER. */
export function maskList(mask: Uint8Array): List {
  const column: FormulaColumn = { length: mask.length, at: (i) => (mask[i] === 1 ? TRUE : FALSE), numbers: () => null }
  return columnList(column, null, mask)
}

/** How many items a list holds, with no item made. */
export function lengthOf(list: List): number {
  return list.column?.length ?? list.items.length
}

/** Item `i`'s value, read from the list's column when it has one, so a few items read make no others. */
export function itemAt(list: List, i: number): FormulaValue {
  return list.column === undefined ? (list.items[i] ?? EMPTY) : list.column.at(i)
}

/**
 * The items of `list` at `indexes`, in that order (FX6 step 2): what FILTER
 * keeps, and what SORT, SORTBY and UNIQUE order. A list of nodes stays one:
 * its picks name the same rows of the list its nodes are rows of, counted
 * with the formula's own node left out, as every list counts them. An item
 * is read from `list` when it is asked for, and the aggregates read them one
 * by one.
 */
export function pick(list: List, indexes: readonly number[]): List {
  const at = (i: number): number => indexes[i] ?? -1
  const column: FormulaColumn = {
    length: indexes.length,
    at: (i) => (i < indexes.length ? itemAt(list, at(i)) : EMPTY),
    numbers: () => null,
  }
  const from = list.from
  if (from === undefined) return columnList(column, null)
  const rows = from.picks
  return columnList(column, {
    key: from.key,
    picks: rows === null ? indexes : indexes.map((i) => rows[i] ?? -1),
    node: (i) => (i < indexes.length ? from.node(at(i)) : null),
  })
}

/** Item `i` of a list where one value is taken: read through the list, as a link's value is. */
function itemScalar(list: List, i: number): Scalar {
  return scalar(itemAt(list, i), false)
}

/**
 * The runs of an operator or a function over the lists it was given where it
 * takes one value (D4): once when it met none; else once per item, each list
 * giving that run its item, and the results a list of plain values. Lists of
 * different lengths are `#VALUE!`. With an empty list it runs once on empty
 * values, to meet the lists it would, and gives an empty list.
 */
export class PerItem {
  /** The lists' one length; null while none was met. */
  private length: number | null = null
  private differ = false
  /** The item this run reads. */
  private at = 0

  /** An argument where one value is taken: itself, or its item of this run. */
  item(arg: Arg): Scalar {
    if (arg.kind === 'scalar') return arg
    const length = lengthOf(arg)
    if (this.length === null) this.length = length
    else if (length !== this.length) this.differ = true
    return this.at < length ? itemScalar(arg, this.at) : scalar(EMPTY, false)
  }

  /** `run` once, and when it met a list once more for each item after the first. */
  all(run: () => Scalar): Arg {
    const first = run()
    if (this.length === null) return first
    const items: FormulaValue[] = this.length > 0 ? [first.v] : []
    for (this.at = 1; this.at < this.length && !this.differ; this.at++) items.push(run().v)
    return this.differ ? scalar(ERRORS.listsDiffer) : listOf(items)
  }
}

/** `fn` over its operands, each where one value is taken: once, or once per item when a list is among them (D4). */
export function perItem(operands: readonly Arg[], fn: (...values: Scalar[]) => Scalar): Arg {
  if (operands.every((operand) => operand.kind === 'scalar')) return fn(...operands)
  const runs = new PerItem()
  return runs.all(() => fn(...operands.map((operand) => runs.item(operand))))
}

/** A list as a formula's items: its values, its nodes, and the kept rows they are. */
export function asFormulaList(list: List): FormulaList {
  const from = list.from
  return {
    length: lengthOf(list),
    value: (i) => itemAt(list, i),
    node: (i) => from?.node(i) ?? null,
    rows: from === undefined ? null : { key: from.key, picks: from.picks },
  }
}

/**
 * A formula's items as a list inside the formula that links it (D15): what
 * `asFormulaList` gave of them, read back. Its numbers are read an item at a
 * time.
 */
export function fromFormulaList(items: FormulaList): List {
  const column: FormulaColumn = { length: items.length, at: (i) => items.value(i), numbers: () => null }
  const rows = items.rows
  return columnList(column, rows === null ? null : { key: rows.key, picks: rows.picks, node: (i) => items.node(i) })
}

/**
 * A list result's summary (D20): its length and its first `LIST_HEAD` items,
 * never the whole list. A list of nodes names those items' ids when the world
 * that listed them keeps ids; a world that keeps none (FX2's keeper, whose
 * rows are numbers) finds them from `list.rows`.
 */
export function listSummary(list: FormulaList, rev: number): FormulaListValue {
  const shown = Math.min(list.length, LIST_HEAD)
  const head = Array.from({ length: shown }, (_, i) => list.value(i))
  const base = { kind: 'list' as const, length: list.length, head, rev }
  if (list.rows === null) return { ...base, of: 'values' }
  const nodes: string[] = []
  for (let i = 0; i < shown; i++) {
    const id = list.node(i)
    if (id === null) return { ...base, of: 'nodes' }
    nodes.push(id)
  }
  return { ...base, of: 'nodes', nodes }
}
