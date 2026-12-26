// A formula whose result is a list, in the keeper (FX6,
// docs/plans/fx6-nodes-and-lists.md D5, D15, D20, D21; the keeper is
// `formula-kept.ts`).
//
// The keeper keeps a list result's summary and no item (`kept`): its length,
// its first 50 values, the ids of its first 50 nodes, and a counter that
// differs at each evaluation, so a list always counts as changed and its
// readers and the windows read it again. A property's formula keeps `#VALUE!`
// for a list, and a formula in a sentence keeps the list in words.
//
// Whatever needs the items works the formula out again, on the keeper's
// stack, so a formula met on its own way is a cycle:
//
// - A formula that links it (`itemsFor`, D15). The items come in a world of
//   the linked formula's own, whose reads the asking world records and whose
//   pending it shares. A list of nodes names the rows of a kept list as its
//   own formula sees them: the rows up to its place for ABOVE, its own row
//   left out. The asking formula sees the whole list with its own row left
//   out, so each item is found again there, and the asking formula's own row
//   is no item.
// - A window showing more than the first page (`readItems`): the first page
//   comes from the summary, and costs no evaluation.

import {
  cellKeyParts,
  evaluateFormula,
  formulaShown,
  inlineKeyParts,
  oneValue,
  type FormulaItems,
  type FormulaList,
  type FormulaListValue,
  type FormulaOptions,
  type FormulaResult,
  type FormulaValue,
  type ParsedFormula,
} from '@aleph/shared'
import type { Ctx } from './context.js'
import type { Cell } from './formula-cells.js'
import { ownRowsOf } from './formula-column-view.js'
import type { KeptList } from './formula-columns.js'
import type { Cycles } from './formula-cycles.js'
import { Evaluating, type KeeperReads } from './formula-evaluating.js'
import type { KeptF } from './formula-fields.js'
import type { Readers } from './formula-readers.js'
import { readRowBlocks } from './formula-world.js'

/** What a formula with no list gives a window asking for its items. */
const NO_ITEMS: FormulaItems = { of: 'values', total: 0, values: [] }
const PENDING: FormulaItems = { pending: true }
const NO_NODE = (): null => null

/** A list result's rows: the kept list its nodes are rows of, and which. */
type Rows = NonNullable<FormulaList['rows']>

/** A kept list as one formula reads it: its rows before `upTo`, the formula's own left out. */
interface View {
  readonly list: KeptList
  readonly upTo: number
  /** The formula's own rows among them, in order. */
  readonly own: readonly number[]
}

/** The view `world`'s formula has of the list `key` names (null: the rows above it); null while the list can't be read. */
function viewOf(world: Evaluating, key: string | null): View | null {
  const { list, upTo } = world.listRead(key)
  if (list?.state !== 'ready') return null
  const rows = Math.min(upTo, list.length)
  return { list, upTo: rows, own: ownRowsOf(list, rows, world.self) }
}

/** The list's row that row `at` of a view is. */
function rowOf(own: readonly number[], at: number): number {
  let row = at
  for (const left of own) if (left <= row) row++
  return row
}

/** The row of a view that the list's row `row` is; -1 for the formula's own. */
function rowIn(own: readonly number[], row: number): number {
  let at = row
  for (const left of own) {
    if (left === row) return -1
    if (left < row) at--
  }
  return at
}

/** The list's row that item `i` of a list result is, in the view of the formula that worked it out. */
const itemRow = (view: View, rows: Rows, i: number): number => rowOf(view.own, rows.picks === null ? i : (rows.picks[i] ?? -1))

/** The nodes of items `from` to `to` of a list result `world` worked out, read in one statement; a row gone since is left out. Null while its kept list can't be read. */
function idsOf(ctx: Ctx, world: Evaluating, rows: Rows, from: number, to: number): string[] | null {
  const view = viewOf(world, rows.key)
  if (view === null) return null
  const rowids: number[] = []
  for (let i = from; i < to; i++) rowids.push(view.list.rowids[itemRow(view, rows, i)] ?? 0)
  return readRowBlocks(ctx.db, view.list.byBlock, rowids).filter((id): id is string => id !== null)
}

/**
 * A formula's list as the formula `asker` works out reads it (D15); null
 * while its kept list can't be read. Plain values come as they are. Nodes
 * are named again as rows of the whole kept list with the asker's own row
 * left out, and an item that is the asker's own row is left out.
 */
function forAsker(list: FormulaList, inner: Evaluating, asker: Evaluating): FormulaList | null {
  const rows = list.rows
  if (rows === null) return list
  const theirs = viewOf(inner, rows.key)
  if (theirs === null) return null
  const key = theirs.list.node
  const own = ownRowsOf(theirs.list, theirs.list.length, asker.self)
  // The two formulas see the same rows: the picks stand as they are.
  const same = theirs.own.length === 0 && own.length === 0 && (rows.picks !== null || theirs.upTo === theirs.list.length)
  if (same) return { length: list.length, value: (i) => list.value(i), node: NO_NODE, rows: { key, picks: rows.picks } }
  const items: number[] = []
  const picks: number[] = []
  for (let i = 0; i < list.length; i++) {
    const at = rowIn(own, itemRow(theirs, rows, i))
    if (at < 0) continue
    items.push(i)
    picks.push(at)
  }
  return { length: items.length, value: (i) => list.value(items[i] ?? -1), node: NO_NODE, rows: { key, picks } }
}

/** Items `from` to `to` of a kept summary, when it holds them all: the first page, which costs no evaluation. */
function headPage(kept: FormulaListValue, from: number, to: number): FormulaItems | null {
  if (to > kept.head.length) return null
  if (kept.of === 'values') return { of: 'values', total: kept.length, values: kept.head.slice(from, to) }
  // A summary that names fewer nodes than it holds values lost a row: the list is worked out again.
  if (kept.nodes?.length !== kept.head.length) return null
  return { of: 'nodes', total: kept.length, ids: kept.nodes.slice(from, to) }
}

/** A list as the text a sentence shows it by (D26): its words, as a row shows them at rest. One value is itself. */
function listInWords(result: FormulaResult, decimalMark: '.' | ','): FormulaValue {
  return result.kind === 'list' ? { kind: 'text', value: formulaShown(result, { decimalMark }).text } : result
}

/** A preview's result (FX3 2.4), kept nowhere: a row's as it is, a list its summary with no node named; a sentence's list in words (`inline`). */
export function previewed(result: FormulaResult, inline: boolean, decimalMark: '.' | ','): FormulaResult {
  return inline ? listInWords(result, decimalMark) : result
}

/** The keeper's cells of the nodes read by link, with who reads them: a window's page keeps none. */
export interface ReadCells {
  readonly direct: Map<string, Cell | null>
  readonly byValue: Pick<Readers, 'has'>
}

/** The keeper's marks, today and index, as a window's read of a page finds them. */
export interface PageRead {
  readonly ctx: Ctx
  readonly options: FormulaOptions
  readonly today: string
}

/** The list results of the keeper's formulas: what is kept of one, its items for a formula that links it, and a window's pages. */
export class ListResults {
  /** `cycles`: the keeper's formulas being worked out, and those found in a cycle among them. */
  constructor(
    private readonly keeper: KeeperReads,
    private readonly formulas: ReadonlyMap<string, KeptF>,
    private readonly cycles: Cycles,
    private readonly cells: ReadCells,
  ) {}

  /**
   * What the keeper keeps of what `f`'s evaluation in `world` gave (D5, D20):
   * one value as it is; a list as its summary, its first nodes named by their
   * ids, read in one statement; `#VALUE!` for a property's formula; the list
   * in words for a formula in a sentence.
   */
  kept(ctx: Ctx, f: KeptF, world: Evaluating, ran: { readonly value: FormulaResult; readonly list: FormulaList | null }): FormulaResult {
    const { value, list } = ran
    if (value.kind !== 'list') return value
    if (cellKeyParts(f.id) !== null) return oneValue(value)
    if (inlineKeyParts(f.id) !== null) return listInWords(value, this.keeper.decimalMark())
    // A result still pending is let go: no statement for it.
    if (list?.rows == null || world.pending) return value
    const nodes = idsOf(ctx, world, list.rows, 0, value.head.length)
    return nodes === null ? value : { ...value, nodes }
  }

  /**
   * The items of the formula `id`, whose result is a list, for the formula
   * `asker` works out (D15): worked out again in a world of its own. Null for
   * a cycle, which the keeper marks, and while a read is out, which the asker
   * shares.
   */
  itemsFor(ctx: Ctx, id: string, asker: Evaluating, options: FormulaOptions): FormulaList | null {
    const f = this.formulas.get(id)
    if (f === undefined || f.parsed === null) return null
    if (this.cycles.has(id)) {
      // Met again on its own way: the keeper marks the cycle from it on.
      this.keeper.resultFor(ctx, id, asker)
      return null
    }
    const inner = asker.inner(f.self ?? id)
    const list = this.worked(id, f.parsed, inner, options)
    return list === null ? null : forAsker(list, inner, asker)
  }

  /**
   * Items `from` to `from + count` of the formula `id`'s list, for a window
   * (D20, `read_formula_items`): from the kept summary when it holds them,
   * else worked out again, a list of nodes' ids read in one statement.
   * Nothing is kept. Pending while the formula is; no item for a formula
   * whose result is one value.
   */
  readItems(at: PageRead, id: string, from: number, count: number): FormulaItems {
    const f = this.formulas.get(id)
    if (f === undefined) return NO_ITEMS
    const waits = { pending: false }
    const kept = this.keeper.resultFor(at.ctx, id, waits)
    if (waits.pending) return PENDING
    if (kept.kind !== 'list' || f.parsed === null) return NO_ITEMS
    const start = Math.max(from, 0)
    const page = headPage(kept, start, Math.max(Math.min(start + count, kept.length), start))
    if (page !== null) return page
    const world = new Evaluating(this.keeper, at.ctx, f.self ?? id, at.today)
    try {
      const list = this.worked(id, f.parsed, world, at.options)
      if (world.pending) return PENDING
      if (list === null) return NO_ITEMS
      const end = Math.max(Math.min(start + count, list.length), start)
      if (list.rows === null) return { of: 'values', total: list.length, values: Array.from({ length: end - start }, (_, i) => list.value(start + i)) }
      const ids = idsOf(at.ctx, world, list.rows, start, end)
      return ids === null ? PENDING : { of: 'nodes', total: list.length, ids }
    } finally {
      // A cell no formula reads isn't kept.
      for (const read of world.values) if (!this.cells.byValue.has(read)) this.cells.direct.delete(read)
    }
  }

  /** The formula `id` worked out again in `world`, on the keeper's stack: its list; null for one value, and for a cycle through it. */
  private worked(id: string, parsed: ParsedFormula, world: Evaluating, options: FormulaOptions): FormulaList | null {
    this.cycles.push(id)
    let list: FormulaList | null
    let cycle: boolean
    try {
      list = evaluateFormula(parsed, world, options).list
    } finally {
      cycle = this.cycles.pop()
    }
    return cycle ? null : list
  }
}
