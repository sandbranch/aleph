// A kept list's rows read at once (FX4,
// docs/plans/fx4-formulas-in-fields.md 2.13, step 7): what `FormulaWorld.across`
// gives the evaluator for `SUM([[#invoice]][Total])` (`ColumnView`, a
// property across the rows) and for `SUM([[Expenses]])` (`RowsView`, the rows'
// own values). A column is read or worked out once for the whole list
// (`formula-kept.ts`); the numbers are summed straight from the typed arrays
// and the text rows counted by their kind, so SUM, AVERAGE, COUNT, COUNTA,
// MIN and MAX make no value a row and read no text. A row that is a date, a
// truth, a link or an error, a formula row whose result is one, or a row
// still stale sends the evaluator a row at a time, through `at`. A
// comparison of the rows with one value (`list > 5`) is read from the same
// arrays by their kinds (`compare`, backlog #1713), as one loop.

import {
  approxAdd,
  compareHeld,
  comparisonHolds,
  heldOperand,
  type ComparisonOp,
  type FormulaColumn,
  type FormulaNumbers,
  type FormulaValue,
  type HeldItem,
} from '@aleph/shared'
import { CELL_DATE, CELL_DATE_TIME, CELL_EMPTY, CELL_FORMULA, CELL_NUMBER, CELL_TEXT } from './formula-cells.js'
import { numbersOf, type FieldColumn, type KeptList } from './formula-columns.js'

/** How a view's rows are read for the evaluator. */
export interface ColumnReader {
  /** A formula row of the list, read by its id; with none, by its index as any row (a built-in column holds every row's own, FX6 D16). */
  byId?(id: string): FormulaValue
  /** Any other row, by its index in the list. */
  row(i: number): FormulaValue
}

/** A column of one value for every row: a definition gone gives each row `#REF!`. */
export function sameEverywhere(length: number, value: FormulaValue): FormulaColumn {
  return { length, at: () => value, numbers: () => (value.kind === 'empty' ? NO_NUMBERS : null) }
}

/** The numbers of a column of empty items: none. */
const NO_NUMBERS: FormulaNumbers = { count: 0, sum: 0, min: 0, max: 0, texts: 0 }

/** Items as a column, its numbers read a row at a time: a preview's. */
export function itemsColumn(items: readonly FormulaValue[]): FormulaColumn {
  return { length: items.length, at: (i) => items[i] ?? { kind: 'empty' }, numbers: () => null }
}

/** The rows before `upTo` that are the formula's own node's, in order: those a view of the list leaves out. */
export function ownRowsOf(list: KeptList, upTo: number, self: string): number[] {
  const out: number[] = []
  for (const [i, id] of list.formulaAt) if (id === self && i < upTo && list.kinds[i] === CELL_FORMULA) out.push(i)
  return out.sort((a, b) => a - b)
}

/** The rows before `upTo`, those of the formula's own node left out (the evaluator never reads its own row); null when none is. */
function rowsLeftOf(list: KeptList, upTo: number, self: string): Int32Array | null {
  const out = ownRowsOf(list, upTo, self)
  if (out.length === 0) return null
  const skip = new Set(out)
  const rows = new Int32Array(upTo - skip.size)
  let j = 0
  for (let i = 0; i < upTo; i++) if (!skip.has(i)) rows[j++] = i
  return rows
}

/** Whether a formula row of the list stands in its rows before `upTo`. */
function holdsFormulaRows(list: KeptList, upTo: number): boolean {
  for (const i of list.formulaAt.keys()) if (i < upTo && list.kinds[i] === CELL_FORMULA) return true
  return false
}

/** A column's byte as a comparison reads it with no row made (`compareHeld`); null for a row read on its own: a truth, a link, another value, a formula's, a stale row. */
function heldOf(kind: number | undefined): HeldItem | null {
  switch (kind) {
    case CELL_NUMBER:
      return 'number'
    case CELL_EMPTY:
      return 'empty'
    case CELL_TEXT:
      return 'text'
    case CELL_DATE:
    case CELL_DATE_TIME:
      return 'date'
    default:
      return null
  }
}

/** A kept list's rows `0` to `upTo` (ABOVE reads up to the formula's place) as the evaluator reads them one at a time, the formula's own left out. */
abstract class ListView {
  readonly length: number
  protected readonly rows: Int32Array | null
  /** Whether a formula row of the list stands in the rows read. */
  protected readonly formulaRows: boolean

  constructor(
    protected readonly list: KeptList,
    protected readonly upTo: number,
    self: string,
    private readonly reader: ColumnReader,
  ) {
    this.rows = rowsLeftOf(list, upTo, self)
    this.length = this.rows?.length ?? upTo
    this.formulaRows = holdsFormulaRows(list, upTo)
  }

  at(j: number): FormulaValue {
    const i = this.rows === null ? j : (this.rows[j] ?? 0)
    const formula = this.list.kinds[i] === CELL_FORMULA ? this.list.formulaAt.get(i) : undefined
    return formula === undefined || this.reader.byId === undefined ? this.reader.row(i) : this.reader.byId(formula)
  }

  /** The kinds and numbers its rows are compared by, row for row with the list. */
  protected abstract held(): { readonly kinds: Uint8Array; readonly nums: Float64Array }

  /**
   * Whether each row compares so with `value`, 1 or 0, read from the kinds
   * and numbers held (backlog #1713); null against text, an empty value or an
   * error, or at a row the kinds can't answer for, a formula row of the list
   * among them: the evaluator then reads every row on its own.
   */
  compare(op: ComparisonOp, value: FormulaValue): Uint8Array | null {
    const to = heldOperand(value)
    if (to === null) return null
    const { kinds, nums } = this.held()
    const listKinds = this.list.kinds
    const out = new Uint8Array(this.length)
    for (let j = 0; j < this.length; j++) {
      const i = this.rows === null ? j : (this.rows[j] ?? 0)
      const item = listKinds[i] === CELL_FORMULA ? null : heldOf(kinds[i])
      const c = item === null ? null : compareHeld(item, nums[i] ?? 0, to)
      if (c === null) return null
      out[j] = comparisonHolds(op, c) ? 1 : 0
    }
    return out
  }
}

/** A column's numbers as they are added up, a row at a time. */
interface Adding {
  count: number
  sum: number
  min: number
  max: number
  texts: number
}

/** One number added into a column's numbers, in the column's order. */
function addNumber(acc: Adding, n: number): void {
  acc.sum = approxAdd(acc.sum, n)
  acc.count++
  if (n < acc.min) acc.min = n
  if (n > acc.max) acc.max = n
}

/** A formula row's result added into a column's numbers; false when it is anything but a number, text or empty. */
function addResult(acc: Adding, v: FormulaValue): boolean {
  if (v.kind === 'text') acc.texts++
  else if (v.kind === 'number') addNumber(acc, v.value)
  else return v.kind === 'empty'
  return true
}

/** A kept list's own rows. */
export class RowsView extends ListView implements FormulaColumn {
  protected held(): KeptList {
    return this.list
  }

  /** The numbers by the rows' kinds: a formula row by its result, which is read; null when a row or a result is anything but a number, text or empty. */
  numbers(): FormulaNumbers | null {
    const { kinds, nums } = this.list
    if (!this.formulaRows) return numbersOf(kinds, nums, this.upTo)
    const acc: Adding = { count: 0, sum: 0, min: Infinity, max: -Infinity, texts: 0 }
    for (let j = 0; j < this.length; j++) {
      const i = this.rows === null ? j : (this.rows[j] ?? 0)
      const kind = kinds[i]
      if (kind === CELL_TEXT) acc.texts++
      else if (kind === CELL_NUMBER) addNumber(acc, nums[i] ?? 0)
      else if (kind === CELL_FORMULA ? !addResult(acc, this.at(j)) : kind !== CELL_EMPTY) return null
    }
    return acc.count === 0 ? { ...acc, min: 0, max: 0 } : acc
  }
}

/** A kept list's column of one property. */
export class ColumnView extends ListView implements FormulaColumn {
  constructor(
    list: KeptList,
    private readonly column: FieldColumn,
    upTo: number,
    self: string,
    reader: ColumnReader,
  ) {
    super(list, upTo, self, reader)
  }

  numbers(): FormulaNumbers | null {
    if (this.formulaRows) return null
    return this.column.numbersUpTo(this.upTo)
  }

  protected held(): FieldColumn {
    return this.column
  }
}
