// What a function sees of its call (FX1): its arguments, each evaluated
// when the function asks, in the slot it asks for, so `IF` and `IFERROR`
// evaluate only what they use and read only what they evaluate.

import type { FormulaColumn, FormulaOptions, FormulaSource, FormulaValue } from '../types/formula.js'
import type { ErrorValue } from './values.js'

/** One value. `direct` when typed or computed in the formula; a link's value is not (a reference, as a cell's is). */
export interface Scalar {
  readonly kind: 'scalar'
  readonly v: FormulaValue
  readonly direct: boolean
  /** The node a link read it from, so an error can say a list stood where a number was taken. */
  readonly from?: string
}

/** Where a list of nodes comes from (FX6): the list its nodes are rows of (null: the rows above the formula), which of its rows, in order (null: all), and each item's node. */
export interface ListFrom {
  readonly key: string | null
  readonly picks: readonly number[] | null
  /** Item `i`'s node; null when the world that listed it keeps no id for it. */
  node(i: number): string | null
}

/**
 * A list's items, the formula's own node left out; a list read at once (FX4)
 * keeps its column, whose numbers the aggregates read with no item made. A
 * list of nodes says where they come from (`from`); one without is of plain
 * values (FX6, D3).
 */
export interface List {
  readonly kind: 'list'
  readonly items: readonly FormulaValue[]
  readonly column?: FormulaColumn
  readonly from?: ListFrom
  /** A comparison's truths read at once from a column (backlog #1713), 1 or 0 an item: FILTER reads them with no item made. */
  readonly mask?: Uint8Array
}

export type Arg = Scalar | List

export interface FormulaCall {
  /** How many arguments were given. */
  readonly count: number
  /** Whether argument `i` was left empty or not given. */
  missing(i: number): boolean
  /** Argument `i` where one value is taken. Given a list, the function runs once per item, and this is the item's value (FX6, D4). */
  value(i: number): Scalar
  /** Argument `i` where a list is taken. */
  list(i: number): Arg
  /** Argument `i` where a value or a list is taken. */
  either(i: number): Arg
  /** Argument `i` where a node is taken (FX6, D10): its id, from a link, THIS, PARENT, ANCESTOR(…) or a name LET binds to one; the error any other is. */
  node(i: number): string | ErrorValue
  /** The property argument `i` names, `[field]` (D11), by its definition's id; null for anything else. */
  fieldRef(i: number): string | null
  /** A list read from the graph (D13, D14): its nodes, the formula's own left out. */
  source(source: FormulaSource): Arg
  /**
   * A column of argument `i`, by its id, a built-in one's (D16): the node's
   * own where the argument names one node, as `node[@field]` reads it; each
   * node's, a list of plain values, where it is a list of nodes. A plain
   * value there is no node, and a list of them holds none.
   */
  fieldOf(i: number, field: string): Arg
  /** Today; marks the evaluation as reading the clock. */
  today(): string
  readonly options: FormulaOptions
}
