// A comparison of a kept list's rows with one value, read at once from the
// rows' kinds and numbers (backlog #1713, docs/plans/formula-item-keystroke.md
// part 1): over random lists and columns of every kind a row holds, with the
// formula's own row among them, the evaluator gives through `compare` what it
// gives reading each row on its own.

import { describe, expect, it } from 'vitest'
import { evaluateText, FILE_FORMULA_OPTIONS, formatOrgLink, type FormulaColumn, type FormulaValue, type FormulaWorld } from '@aleph/shared'
import { seeded } from '../../../test-support/writer-workspace.js'
import { CELL_EMPTY, CELL_FORMULA, CELL_LINK, CELL_NUMBER, CELL_VALUE, type Cell } from './formula-cells.js'
import { ColumnView, RowsView } from './formula-column-view.js'
import { ColumnsBuilder, FieldColumn, KeptList, rowHash } from './formula-columns.js'

const OPS = ['=', '<>', '<', '>', '<=', '>='] as const
// Numbers one part in 2^48 apart, at the edge of LibreOffice's tolerance, and closer, inside it.
const NUMS = [0, 1, -1, 2.5, 1 + 2 ** -48, 1 - 2 ** -48, 1 + 2 ** -50, 1e6, 1e6 * (1 + 2 ** -48)]
const DAYS: FormulaValue[] = [
  { kind: 'date', day: '2026-03-01' },
  { kind: 'date', day: '2026-03-01', minutes: 600 },
  { kind: 'date', day: '2026-02-28' },
]
const OTHERS: FormulaValue[] = [
  { kind: 'text', value: 'a word' },
  { kind: 'text', value: '' },
  { kind: 'boolean', value: true },
  { kind: 'error', code: '#DIV/0!', why: 'division-by-zero' },
]
const EMPTY: FormulaValue = { kind: 'empty' }

/** What the evaluator gives of a formula. */
type FormulaEvaluated = NonNullable<ReturnType<typeof evaluateText>>

/** A row: its cell as the list keeps it, and the value a formula reads of it. */
interface Row {
  readonly cell: Cell
  readonly value: FormulaValue
}

const valueRow = (value: FormulaValue): Row => ({
  cell: value.kind === 'number' ? { kind: CELL_NUMBER, num: value.value } : value.kind === 'empty' ? { kind: CELL_EMPTY } : { kind: CELL_VALUE, value },
  value,
})

describe('a comparison over a kept list’s rows (backlog #1713)', () => {
  for (const seed of [0x1713, 0x1292]) {
    it(`gives what the rows read one by one give, its own row left out (seed ${seed.toString(16)})`, () => {
      const rnd = seeded(seed)
      const one = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T
      const numberValue = (): FormulaValue => ({ kind: 'number', value: one(NUMS) })
      /** A row of a list of numbers, text and empty rows (mix 0), of dates and empty ones (1), or of every kind, links and formulas among them (2). */
      const rowOf = (mix: number): Row => {
        if (mix === 1) return valueRow(rnd() < 0.3 ? EMPTY : one(DAYS))
        const k = Math.floor(rnd() * (mix === 0 ? 3 : 8))
        if (k === 5) return { cell: { kind: CELL_LINK, target: 'elsewhere' }, value: numberValue() }
        if (k === 6) return { cell: { kind: CELL_FORMULA }, value: numberValue() }
        return valueRow(
          [numberValue, () => one(OTHERS.slice(0, 2)), () => EMPTY, () => one(DAYS), () => one(OTHERS), numberValue, numberValue, numberValue][k]?.() ?? EMPTY,
        )
      }
      let asked = 0
      let atOnce = 0
      for (let trial = 0; trial < 150; trial++) {
        const mix = Math.floor(rnd() * 3)
        const rows = Array.from({ length: Math.floor(rnd() * 8) }, () => rowOf(mix))
        const fields = rows.map(() => rowOf(mix))
        const self = Math.floor(rnd() * (rows.length + 1))
        rows.splice(self, 0, { cell: { kind: CELL_FORMULA }, value: EMPTY })
        fields.splice(self, 0, valueRow(EMPTY))
        const ids = rows.map((_, i) => (i === self ? 'self' : `r${String(i)}`))
        const built = new ColumnsBuilder(rowHash)
        for (const [i, row] of rows.entries()) built.push(ids[i] ?? '', i + 1, row.cell)
        const list = new KeptList('list')
        list.set(built.done())
        list.state = 'ready'
        const column = new FieldColumn('hours', true, list.length)
        for (const [i, row] of fields.entries()) column.set(i, row.cell, row.cell.kind === CELL_FORMULA ? `c${String(i)}` : null, 0)
        const formulaValue = (id: string): FormulaValue =>
          id.startsWith('c') ? (fields[Number(id.slice(1))]?.value ?? EMPTY) : (rows[ids.indexOf(id)]?.value ?? EMPTY)
        const views = {
          rows: () => new RowsView(list, list.length, 'self', { byId: formulaValue, row: (i) => rows[i]?.value ?? EMPTY }),
          field: () =>
            new ColumnView(list, column, list.length, 'self', {
              byId: (id) => formulaValue(`c${String(ids.indexOf(id))}`),
              row: (i) => fields[i]?.value ?? EMPTY,
            }),
        }
        const operand = rnd() < 0.7 ? (rnd() < 0.6 ? numberValue() : one(DAYS)) : one([...OTHERS, EMPTY])
        for (const op of OPS) {
          for (const list of ['CHILDREN', `CHILDREN[${formatOrgLink('hours', 'Hours')}]`]) {
            for (const formula of [
              `=${list} ${op} ${formatOrgLink('v', 'V')}`,
              `=${formatOrgLink('v', 'V')} ${op} ${list}`,
              `=FILTER(CHILDREN; ${list} ${op} ${formatOrgLink('v', 'V')})`,
            ]) {
              const counted = { n: 0 }
              const byRow = shown(evaluated(formula, worldOf(operand, views, false, counted)))
              const at = `${formula} against ${JSON.stringify(operand)} over ${JSON.stringify(rows.map((r) => r.value))} / ${JSON.stringify(fields.map((r) => r.value))}, own row ${String(self)}`
              expect(shown(evaluated(formula, worldOf(operand, views, true, counted))), at).toBe(byRow)
              asked++
              atOnce += counted.n
            }
          }
        }
      }
      // A good share was answered at once, so the walk held the new path, not only the old one.
      expect(atOnce).toBeGreaterThan(asked / 6)
    })
  }
})

/** A world of one list, `self`'s rows, and one node `v` holding the operand: its columns answer a comparison at once, or only a row at a time. */
function worldOf(
  operand: FormulaValue,
  views: { rows: () => FormulaColumn; field: () => FormulaColumn },
  atOnce: boolean,
  counted: { n: number },
): FormulaWorld {
  const columnOf = (view: FormulaColumn): FormulaColumn => {
    const compare = view.compare?.bind(view)
    if (!atOnce || compare === undefined) return { length: view.length, at: (i) => view.at(i), numbers: () => null }
    return {
      length: view.length,
      at: (i) => view.at(i),
      numbers: () => null,
      compare: (op, value) => {
        const mask = compare(op, value)
        if (mask !== null) counted.n++
        return mask
      },
    }
  }
  return {
    self: 'self',
    value: (id) => (id === 'v' ? operand : EMPTY),
    items: () => null,
    isFormula: () => false,
    rows: () => [],
    above: () => [],
    field: () => EMPTY,
    ancestor: () => ({ none: 'top' }),
    today: '2026-12-25',
    across: (_of, field) => columnOf(field === null ? views.rows() : views.field()),
  }
}

function evaluated(formula: string, world: FormulaWorld): FormulaEvaluated {
  const result = evaluateText(formula, world, FILE_FORMULA_OPTIONS)
  if (result === null) throw new Error('no formula')
  return result
}

/** A result as a string: one value, or every item of a list. */
function shown(result: FormulaEvaluated): string {
  const list = result.list
  if (result.value.kind !== 'list' || list === null) return JSON.stringify(result.value)
  return JSON.stringify(Array.from({ length: list.length }, (_, i) => list.value(i)))
}
