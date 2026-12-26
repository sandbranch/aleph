// The properties a formula reads (FX4, docs/plans/fx4-formulas-in-fields.md
// 2.8, 2.9 and 2.12), held beside the keeper's formulas (`formula-kept.ts`).
//
// - Each definition read is kept: whether it is live, its Set by, and, while
//   it is set by a formula, its formula row (its first formula child) and that
//   row's text parsed once. `columnFor` is the one place a node's formula is
//   found, so a later formula on one tag's binding changes it alone.
// - Whether a node has a property (a tag of it binds the property, through
//   Extends too, or it holds a row of it), its first value's block and whether
//   it holds a second are read in one statement and kept until a change set
//   names the node. Where a list is taken, a property holding several values
//   gives them all (`values`, backlog #31), read when asked and kept nowhere.
// - A cell, the value a property's formula works out for one node, is kept as
//   a formula is, under its key (`formulaCellKey`), with THIS its node. It is
//   made when something reads it and kept until a rebuild, or until its node
//   stops having the property. It holds its value and the ids of the value
//   blocks it read (2.12, `KeptCell`): its node's slots come with its
//   evaluation, read in one statement for every cell a pass works out or a
//   window asks for (`prefetch`), and are kept nowhere; its own node and the
//   definitions it read are found by its key and by its definition, with no
//   entry of its own.
// - Reverse maps say who read a node's properties (`byHolder`) and who read a
//   definition (`byDef`); `take` marks them stale from the change set's
//   `fields`, `tags`, `blocks` and the definitions it names.
//
// THIS for a formula is the row itself while it has a place; a formula value,
// placed nowhere, is its first live holder's (`selfOf`).

import type { Database } from 'better-sqlite3'
import {
  FILE_FORMULA_OPTIONS,
  FORMULA_ERRORS,
  FORMULA_KIND,
  cellKeyParts,
  dayString,
  formulaCellKey,
  graphReadsOf,
  hostTimeZone,
  oneValue,
  parseFormula,
  rowValue,
  titleSetByRead,
  wallTime,
  type ChangeSet,
  type FieldSetBy,
  type FormulaResult,
  type FormulaSource,
  type FormulaValue,
  type KeptFormula,
  type ParsedFormula,
  type PrimitiveType,
} from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx } from './context.js'
import { firstLiveFieldHolder } from './node-places.js'
import { fieldSetBy } from './property-definitions.js'
import type { Cell } from './formula-cells.js'
import { liveCell, readRowsNow, readRowsOfMany, type FormulaRead } from './formula-world.js'
import { TitleRows } from './formula-title-rows.js'

const EMPTY: FormulaValue = { kind: 'empty' }

/** What one formula or cell read, the last time it was evaluated. */
export interface Reads {
  values: Iterable<string>
  lists: Iterable<string>
  /** The lists among them read whole; the others up to the formula's place (ABOVE). */
  whole: ReadonlySet<string>
  clock: boolean
  /** The nodes whose properties it read, and the definitions. */
  holders: Iterable<string>
  defs: Iterable<string>
  /** What its reads of the nodes above walked (#1576, `formula-ancestors.ts`); absent when it read none. */
  ancestry?: Ancestry
}

/** What a read of the nodes above walked: a move of `placed`, a tag on `tagged`, a change to `lineage` makes it run again (#1576, D13). */
export interface Ancestry {
  readonly placed: Iterable<string>
  readonly tagged: Iterable<string>
  readonly lineage: Iterable<string>
}

const NONE: readonly string[] = []
const NO_SET: ReadonlySet<string> = new Set()

/** Whether ids are none. */
function isEmpty(ids: Iterable<string>): boolean {
  for (const _ of ids) return false
  return true
}

/** A formula the keeper holds, or a cell: a formula's id, or a cell's key. */
export interface KeptF {
  readonly id: string
  content: string
  parsed: ParsedFormula | null
  /** Null while pending. A formula row's may be a list's summary (FX6, D20); a cell's is one value. */
  value: FormulaResult | null
  stale: boolean
  reads: Reads | null
  /** Whether a formula has a place of its own; undefined until read. */
  placed?: boolean
  /** THIS, once read: the row, or a formula value's first live holder. */
  self?: string
  /** A formula value's holders' keys, which go out with its value (2.14). */
  holders?: readonly string[]
}

/**
 * A cell kept (2.12): its value, and what it read. A cell that read values
 * alone, as most do (its node's Price and Quantity), keeps their ids and
 * nothing else: the first two in fields of its own, since an array for them
 * is 64 bytes a cell (FX4 step 7).
 */
export class KeptCell implements KeptF {
  value: FormulaValue | null = null
  stale = true
  private first: string | null = null
  private second: string | null = null
  /** The values past the second, or everything it read when that is more than values; null with no read kept. */
  private rest: readonly string[] | Reads | null = null

  constructor(
    readonly id: string,
    public content: string,
    public parsed: ParsedFormula | null,
  ) {}

  get reads(): Reads | null {
    const rest = this.rest
    if (rest === null) return null
    if (!Array.isArray(rest)) return rest as Reads
    const values = [...(this.first === null ? NONE : [this.first]), ...(this.second === null ? NONE : [this.second]), ...(rest as readonly string[])]
    return { values, lists: NONE, whole: NO_SET, clock: false, holders: NONE, defs: NONE }
  }

  /** Kept as the ids of the values read when that is all; its own node and its definitions are found by its key, and left out. */
  set reads(r: Reads | null) {
    this.first = null
    this.second = null
    this.rest = null
    if (r === null) return
    const own = cellKeyParts(this.id)?.holder
    const holders = [...r.holders].filter((h) => h !== own)
    if (r.clock || r.whole.size > 0 || !isEmpty(r.lists) || holders.length > 0 || r.ancestry !== undefined) {
      this.rest = { ...r, holders, defs: NONE }
      return
    }
    const [first = null, second = null, ...rest] = r.values
    this.first = first
    this.second = second
    this.rest = rest.length === 0 ? NONE : rest
  }
}

/** A definition as the keeper reads it. */
export interface DefState {
  readonly live: boolean
  readonly setBy: FieldSetBy | null
  /** Its formula, while it is live and set by one and has a formula row. */
  readonly column: {
    readonly row: string
    readonly content: string
    readonly parsed: ParsedFormula | null
    /** The kinds of list it reads from the graph with THIS (FX6, D22): a column's rows read these when asked and keep none. */
    readonly graph: ReadonlyArray<FormulaSource['kind']>
  } | null
}

/** A node and one property, as a read finds them. */
export interface Slot {
  /** The node gone, or in the Trash. */
  readonly gone: boolean
  /** Whether the node has the property (2.2). */
  readonly has: boolean
  /** Its first value's block, and the value's text for one that has none. */
  readonly value: string | null
  readonly text: string | null
  /** Whether it holds a second value: a list taken reads them all (backlog #31). */
  readonly more: boolean
  readonly created: number
  readonly updated: number
  readonly closed: number | null
  /** The value block's cell, when it was read with the slot (null for one gone). */
  readonly cell?: Cell | null
}

/** What a property read records and asks of the world reading it. */
export interface FieldWorld {
  readonly self: string
  readonly holders: Set<string>
  readonly defs: Set<string>
  /** THIS's slots, read with its cell's evaluation: none kept. */
  slots: ReadonlyMap<string, Slot> | null
  /** A block's value, read as a link reads it: the value block's. A formula value's may be a list (FX6). */
  value(node: string): FormulaResult
  /** A value block's value from its cell, read with its slot: recorded as `value` records it. */
  valueOf(node: string, cell: Cell | null): FormulaResult
  /** A cell's value, kept or worked out. */
  cellValue(key: string): FormulaValue
}

/** What a change set names that the properties and the tags' lists hear (2.12, 2.13): the main process's `formulaDefs` and `formulaTags` among them. */
export type FieldChanges = Pick<ChangeSet, 'blocks' | 'places' | 'lists'> &
  Partial<Pick<ChangeSet, 'fields' | 'tags' | 'tagNames' | 'refs'>> & { formulaDefs?: readonly string[]; formulaTags?: readonly string[] }

/** A definition as the keeper reads it, for each id of `d(id)`: its type, its Set by, whether it is live, and its first live formula row with that row's text. */
const DEF_COLUMNS = 'pd.type, pd.set_by, pd.id IS NOT NULL AND pd.id NOT IN (SELECT block_id FROM trash), f.id, f.content'
const DEF_JOINS =
  'LEFT JOIN property_definitions pd ON pd.id = d.id ' +
  'LEFT JOIN blocks f ON f.id = (SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
  `WHERE p.parent_id = d.id AND b.kind = '${FORMULA_KIND}' AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position LIMIT 1)`
const DEF_SELECT = `SELECT d.id, ${DEF_COLUMNS} FROM d ${DEF_JOINS}`
const DEFS_NAMED = `WITH d(id) AS (SELECT value FROM json_each(?)) ${DEF_SELECT}`
const DEFS_BY_FORMULA = `WITH d(id) AS (SELECT id FROM property_definitions WHERE set_by = 'formula') ${DEF_SELECT}`

/** What `DEF_COLUMNS` give of one definition. */
type DefRow = readonly [type: PrimitiveType | null, setBy: string | null, live: number, row: string | null, content: string | null]

/** A definition's state from its row: its formula parsed while it is live, set by one and has a formula row. */
function defStateOf([type, raw, live, row, content]: DefRow): DefState {
  const setBy = type === null ? null : fieldSetBy(raw, type)
  if (live !== 1 || setBy !== 'formula' || row === null || content === null) return { live: live === 1, setBy, column: null }
  const parsed = parseFormula(content, FILE_FORMULA_OPTIONS)
  const body = parsed?.body ?? null
  return { live: true, setBy, column: { row, content, parsed, graph: body === null ? [] : graphReadsOf(body) } }
}

/** The named definitions, or with null every one set by a formula, in one statement. */
function readDefs(db: Database, ids: readonly string[] | null): Map<string, DefState> {
  const rows = (
    ids === null ? statement(db, DEFS_BY_FORMULA, { raw: true }).all() : statement(db, DEFS_NAMED, { raw: true }).all(JSON.stringify(ids))
  ) as Array<[string, ...DefRow]>
  const out = new Map<string, DefState>()
  for (const [id, ...row] of rows) out.set(id, defStateOf(row))
  return out
}

function sameDef(a: DefState, b: DefState): boolean {
  return a.live === b.live && a.setBy === b.setBy && a.column?.row === b.column?.row && a.column?.content === b.column?.content
}

/** The tags that bind `@def`, through their lineage, and a tag with no live block by its own bindings, as a node's read counts them. */
export const BINDING_TAGS = 'SELECT tag FROM effective_tag_properties WHERE property_id = @def UNION SELECT tag FROM tag_properties WHERE property_id = @def'

const SLOT =
  'SELECT b.id IN (SELECT block_id FROM trash), b.created_at, b.updated_at, b.closed_at, ' +
  'EXISTS (SELECT 1 FROM block_properties WHERE block_id = b.id AND property_id = @def) ' +
  `OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = b.id AND tag IN (${BINDING_TAGS})), ` +
  // Whether the node holds two values or more of the property, by the index's mark (v69): a list taken reads them all (backlog #31).
  'v.ref_block_id, v.value, sp.id IS NOT NULL FROM blocks b LEFT JOIN block_property_values v ON v.id = (' +
  'SELECT fv.id FROM block_properties bp JOIN block_property_values fv ON fv.property_id = bp.id ' +
  'WHERE bp.block_id = b.id AND bp.property_id = @def ORDER BY fv.position, fv.rowid LIMIT 1) ' +
  'LEFT JOIN block_properties sp ON sp.block_id = b.id AND sp.property_id = @def AND sp.several = 1 WHERE b.id = @holder'

/** A node's values of one property in order, each its block's text and kind, whether in the Trash, and its own text. */
const VALUES =
  'SELECT v.ref_block_id, v.value, vb.content, vb.kind, vb.id IN (SELECT block_id FROM trash) FROM block_properties bp ' +
  'JOIN block_property_values v ON v.property_id = bp.id LEFT JOIN blocks vb ON vb.id = v.ref_block_id ' +
  'WHERE bp.block_id = ? AND bp.property_id = ? ORDER BY v.position, v.rowid'

const GONE: Slot = { gone: true, has: false, value: null, text: null, more: false, created: 0, updated: 0, closed: null }

/** A node and one property, in one statement. */
function readSlot(db: Database, holder: string, def: string): Slot {
  const row = statement(db, SLOT, { raw: true }).get({ holder, def }) as
    | [number, number, number, number | null, number, string | null, string | null, number]
    | undefined
  if (row === undefined) return GONE
  const [trashed, created, updated, closed, has, value, text, more] = row
  return { gone: trashed === 1, has: has === 1, value, text, more: more === 1, created, updated, closed }
}

/** Each holder's slots of each definition; `withDefs`: each definition's state with them (`DEF_COLUMNS`), for a read that may name definitions not kept yet. */
const slotsOf = (withDefs: boolean) =>
  'WITH h(holder) AS (SELECT value FROM json_each(@holders)), d(id) AS (SELECT value FROM json_each(@defs)), ' +
  // The tags binding each definition, read once for every holder.
  'dt(def, tag) AS MATERIALIZED (SELECT property_id, tag FROM effective_tag_properties WHERE property_id IN (SELECT id FROM d) ' +
  'UNION SELECT property_id, tag FROM tag_properties WHERE property_id IN (SELECT id FROM d)) ' +
  'SELECT h.holder, d.id, b.id IN (SELECT block_id FROM trash), b.created_at, b.updated_at, b.closed_at, ' +
  'EXISTS (SELECT 1 FROM block_properties WHERE block_id = b.id AND property_id = d.id) ' +
  'OR EXISTS (SELECT 1 FROM block_tags bt JOIN dt ON dt.tag = bt.tag WHERE bt.block_id = b.id AND dt.def = d.id), ' +
  `v.ref_block_id, v.value, vb.content, vb.kind, vb.id IN (SELECT block_id FROM trash), sp.id IS NOT NULL${withDefs ? `, ${DEF_COLUMNS}` : ''} ` +
  'FROM h CROSS JOIN d JOIN blocks b ON b.id = h.holder LEFT JOIN block_property_values v ON v.id = (' +
  'SELECT fv.id FROM block_properties bp JOIN block_property_values fv ON fv.property_id = bp.id ' +
  'WHERE bp.block_id = b.id AND bp.property_id = d.id ORDER BY fv.position, fv.rowid LIMIT 1) LEFT JOIN blocks vb ON vb.id = v.ref_block_id ' +
  // Whether the holder holds two values or more of the definition, by the index's mark (v69, backlog #31).
  `LEFT JOIN block_properties sp ON sp.block_id = b.id AND sp.property_id = d.id AND sp.several = 1${withDefs ? ` ${DEF_JOINS}` : ''}`
const SLOTS = slotsOf(false)
const SLOTS_WITH_DEFS = slotsOf(true)

type SlotRow = [
  string,
  string,
  number,
  number,
  number,
  number | null,
  number,
  string | null,
  string | null,
  string | null,
  string | null,
  number | null,
  number,
]

/**
 * Each holder's slots of each definition, the value blocks' cells with them,
 * in one statement; a holder gone has none. `states`: each definition's
 * state is read with them and given to it, once a definition.
 */
function readSlots(
  db: Database,
  holders: readonly string[],
  defs: readonly string[],
  mark: '.' | ',',
  states?: (def: string, state: DefRow) => void,
): Map<string, Map<string, Slot>> {
  const out = new Map<string, Map<string, Slot>>()
  const sql = states === undefined ? SLOTS : SLOTS_WITH_DEFS
  const rows = statement(db, sql, { raw: true }).all({ holders: JSON.stringify(holders), defs: JSON.stringify(defs) }) as Array<[...SlotRow, ...DefRow]>
  const first = rows[0]?.[0]
  for (const [holder, def, trashed, created, updated, closed, has, value, text, content, kind, gone, more, ...state] of rows) {
    let byDef = out.get(holder)
    if (byDef === undefined) out.set(holder, (byDef = new Map<string, Slot>()))
    const cell = value === null ? null : content === null || gone === 1 ? null : liveCell(db, value, content, kind, mark)
    byDef.set(def, { gone: trashed === 1, has: has === 1, value, text, more: more === 1, created, updated, closed, cell })
    if (holder === first) states?.(def, state)
  }
  return out
}

/** A Set by variable's date for one node, by its times, in the workspace's zone; empty for one it has none of. */
export function variableValue(setBy: FieldSetBy, slot: Pick<Slot, 'created' | 'updated' | 'closed'>, zone: string | null): FormulaValue {
  const ms = setBy === 'created' ? slot.created : setBy === 'edited' ? slot.updated : setBy === 'done' ? slot.closed : null
  if (ms === null) return EMPTY
  const at = wallTime(ms, zone ?? hostTimeZone())
  return { kind: 'date', day: dayString(at), minutes: at.h * 60 + at.min }
}

/** Today in `zone`, `2026-12-09`. */
export function todayIn(now: Date, zone: string | null): string {
  return dayString(wallTime(now.getTime(), zone ?? hostTimeZone()))
}

/** Whether two results are the same, pending included. */
export function sameValue(a: FormulaResult | null, b: FormulaResult | null): boolean {
  if (a === null || b === null) return a === b
  return JSON.stringify(a) === JSON.stringify(b)
}

const HOLDERS_OF_VALUE =
  'SELECT (SELECT 1 FROM placements WHERE block_id = @id LIMIT 1), json_group_array(json_array(h.block_id, h.property_id)) FROM (' +
  'SELECT bp.block_id, bp.property_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
  'WHERE v.ref_block_id = @id AND bp.block_id NOT IN (SELECT block_id FROM trash) ORDER BY v.created_at, v.rowid) h'

/**
 * THIS for a block read as a formula reads from it (2.8; FX5 2.13 for a row
 * holding formulas in its text): the block itself while it has a place; a
 * value, placed nowhere, its home (`firstLiveFieldHolder`), and itself with none. With
 * it, whether it has a place and, for a value, its holders' cell keys.
 */
export function firstHolderOf(db: Database, id: string): { placed: boolean; holders: string[]; self: string } {
  const [has, held] = statement(db, HOLDERS_OF_VALUE, { raw: true }).get({ id }) as [number | null, string]
  const pairs = (JSON.parse(held) as Array<[string | null, string | null]>).filter((p): p is [string, string] => p[0] !== null && p[1] !== null)
  const placed = has === 1
  // A value two nodes hold reads from its home, where its path runs (#1993).
  const home = placed ? id : new Set(pairs.map(([holder]) => holder)).size > 1 ? firstLiveFieldHolder(db, id) : (pairs[0]?.[0] ?? null)
  return { placed, holders: placed ? [] : pairs.map(([holder, def]) => formulaCellKey(holder, def)), self: home ?? id }
}

/** The keeper's properties: definitions, nodes' slots, cells and who read them. */
export class KeptFields {
  private readonly defs = new Map<string, DefState>()
  /** The formula rows of the definitions set by a formula, to their definition. */
  private readonly columnRows = new Map<string, string>()
  /** The formula rows of the tags whose formula builds their rows' text (backlog #31, D1). */
  private readonly titleRows = new TitleRows()
  private readonly slots = new Map<string, Map<string, Slot>>()
  /** The cells kept, by key, and how many of each definition. */
  private readonly cells = new Map<string, KeptCell>()
  private readonly cellDefs = new Map<string, number>()
  /** The definitions the cells of each definition read: a change to one works its cells out again. */
  private readonly cellReads = new Map<string, Set<string>>()
  /** The slots of the cells a pass works out, read together (`prefetch`). */
  private batch = new Map<string, Map<string, Slot>>()
  /** The rows of the batch's nodes, read together the first time one cell reads its node's (`CHILDREN`). */
  private batchRows: Map<string, Array<[string, Cell]>> | null = null
  readonly byHolder = new Map<string, Set<string>>()
  readonly byDef = new Map<string, Set<string>>()
  /** Cells whose node no longer has the property: let go once the pass settles. */
  private readonly orphans = new Set<string>()
  /**
   * The keys with no cell that a window may still show, by definition, their
   * nodes: a cell let go, and a key a window read that kept none (its
   * definition set by a formula with no row, its node without the property).
   * A window reads a key once and then only as a change set names it, so a
   * change that could give one a value makes its cell again, which names it
   * (backlog #1556).
   */
  private readonly lapsed = new Map<string, Set<string>>()

  /** At an open: every definition set by a formula read, so its formula row is known for what it is. */
  open(db: Database): void {
    this.reset()
    for (const [id, state] of readDefs(db, null)) this.setDef(id, state)
    this.titleRows.open(db)
  }

  reset(): void {
    this.defs.clear()
    this.columnRows.clear()
    this.titleRows.reset()
    this.slots.clear()
    this.cells.clear()
    this.cellDefs.clear()
    this.cellReads.clear()
    this.batch.clear()
    this.batchRows = null
    this.byHolder.clear()
    this.byDef.clear()
    this.orphans.clear()
    this.lapsed.clear()
  }

  /** How many cells are kept. */
  count(): number {
    return this.cells.size
  }

  /** Whether a change set needs nothing of these: no cell, no one reading a property. */
  idle(): boolean {
    return this.cells.size === 0 && this.byHolder.size === 0 && this.byDef.size === 0 && this.lapsed.size === 0
  }

  /** Whether the block is a property's formula row, which has no value of its own (2.11, `per-node`). */
  isColumn(id: string): boolean {
    return this.columnRows.has(id)
  }

  /** The formula `holder`'s cell of `def` works out: the definition's (2.1). */
  columnFor(db: Database, _holder: string, def: string): DefState['column'] {
    return this.def(db, def).column
  }

  /** A cell kept, by its key. */
  cell(key: string): KeptF | undefined {
    return this.cells.get(key)
  }

  /** The cell of `key`, made pending when none is kept; undefined when its definition has no formula. */
  ensureCell(db: Database, key: string): KeptF | undefined {
    const kept = this.cell(key)
    if (kept !== undefined) return kept
    const parts = cellKeyParts(key)
    if (parts === null) return undefined
    const column = this.columnFor(db, parts.holder, parts.def)
    if (column === null) return undefined
    const made = new KeptCell(key, column.content, column.parsed)
    this.cells.set(key, made)
    this.cellDefs.set(parts.def, (this.cellDefs.get(parts.def) ?? 0) + 1)
    return made
  }

  /** A window's read of a key, `value` what it gave: a key of a property set by a formula that kept no cell is remembered (`lapsed`). */
  asked(db: Database, parts: { holder: string; def: string }, value: FormulaValue): FormulaValue {
    if (this.def(db, parts.def).setBy === 'formula' && !this.cells.has(formulaCellKey(parts.holder, parts.def))) this.lapse(parts.holder, parts.def)
    return value
  }

  private lapse(holder: string, def: string): void {
    let holders = this.lapsed.get(def)
    if (holders === undefined) this.lapsed.set(def, (holders = new Set()))
    holders.add(holder)
  }

  /** The lapsed keys of the definitions and the nodes a change set names, their cells made again where their definition has a formula, and marked. */
  private revive(db: Database, defs: readonly string[], nodes: ReadonlySet<string>, mark: (id: string) => boolean): void {
    for (const def of defs) for (const holder of [...(this.lapsed.get(def) ?? [])]) this.again(db, def, holder, mark)
    for (const [def, holders] of [...this.lapsed]) {
      // The fewer of the two walked: a change set names few nodes, a definition may hold many keys.
      for (const holder of nodes.size < holders.size ? nodes : [...holders]) if (nodes.has(holder) && holders.has(holder)) this.again(db, def, holder, mark)
    }
  }

  /** A lapsed key's cell made again and marked, so the pass works it out and names it; it stays lapsed while its definition has no formula. */
  private again(db: Database, def: string, holder: string, mark: (id: string) => boolean): void {
    const key = formulaCellKey(holder, def)
    if (this.ensureCell(db, key) === undefined) return
    const holders = this.lapsed.get(def)
    holders?.delete(holder)
    if (holders?.size === 0) this.lapsed.delete(def)
    mark(key)
  }

  /** A definition, read once and kept until a change set names it. */
  def(db: Database, id: string): DefState {
    const kept = this.defs.get(id)
    if (kept !== undefined) return kept
    const read = readDefs(db, [id]).get(id) ?? { live: false, setBy: null, column: null }
    this.setDef(id, read)
    return read
  }

  /** A node's slot: THIS's from the world reading it, else read once and kept until a change set names the node. */
  private slot(db: Database, holder: string, def: string, world?: Pick<FieldWorld, 'self' | 'slots'>): Slot {
    const own = world?.self === holder ? world.slots?.get(def) : undefined
    if (own !== undefined) return own
    let byDef = this.slots.get(holder)
    const kept = byDef?.get(def)
    if (kept !== undefined) return kept
    const read = readSlot(db, holder, def)
    if (byDef === undefined) this.slots.set(holder, (byDef = new Map<string, Slot>()))
    byDef.set(def, read)
    return read
  }

  private setDef(id: string, state: DefState): void {
    const was = this.defs.get(id)?.column?.row
    if (was !== undefined) this.columnRows.delete(was)
    this.defs.set(id, state)
    if (state.column !== null) this.columnRows.set(state.column.row, id)
  }

  /**
   * `owner`'s property `def` as a formula reads it (2.9): `#REF!` for a
   * definition gone, empty for a node without the property, the cell for one
   * set by a formula, a variable's date, else its first value as a link to
   * the value's block reads it, `#VALUE!` for a formula value whose result is
   * a list (FX6, D5). The owner and the definition are recorded.
   */
  read(db: Database, owner: string, def: string, world: FieldWorld, how: { mark: '.' | ','; zone: string | null }): FormulaValue {
    world.holders.add(owner)
    world.defs.add(def)
    const d = this.def(db, def)
    if (!d.live) return FORMULA_ERRORS.fieldGone
    const slot = this.slot(db, owner, def, world)
    if (slot.gone) return FORMULA_ERRORS.trashed
    if (!slot.has) return EMPTY
    if (d.setBy === 'formula') return d.column === null ? EMPTY : world.cellValue(formulaCellKey(owner, def))
    if (d.setBy !== null) return variableValue(d.setBy, slot, how.zone)
    if (slot.value !== null) return oneValue(slot.cell === undefined ? world.value(slot.value) : world.valueOf(slot.value, slot.cell))
    return slot.text === null ? EMPTY : rowValue(slot.text, how.mark)
  }

  /**
   * Every value of `owner`'s property `def`, in order, where a list is taken
   * (backlog #31): each value block's as a link to it reads it, a value with
   * no block its text. Null where its one value stands: a definition gone or
   * set by something, a node gone or without the property, or holding one
   * value or none, which the slot says with no statement. The owner, the
   * definition and each value block are recorded, as `read` records them.
   */
  values(db: Database, owner: string, def: string, world: FieldWorld, mark: '.' | ','): FormulaValue[] | null {
    const d = this.def(db, def)
    if (!d.live || d.setBy !== null) return null
    const slot = this.slot(db, owner, def, world)
    if (slot.gone || !slot.has || !slot.more) return null
    world.holders.add(owner)
    world.defs.add(def)
    const rows = statement(db, VALUES, { raw: true }).all(owner, def) as Array<[string | null, string, string | null, string | null, number | null]>
    return rows.map(([block, text, content, kind, trashed]) => {
      if (block === null) return rowValue(text, mark)
      const cell = content === null || trashed === 1 ? null : liveCell(db, block, content, kind, mark)
      return oneValue(world.valueOf(block, cell))
    })
  }

  /**
   * What stands before evaluating a kept formula or cell: a property's own
   * formula row has no value (`per-node`), nor a tag's text formula row
   * (`title`); a cell whose node no longer has the property, or whose
   * definition has no formula, is empty and let go once the pass settles.
   * Undefined: evaluate it.
   */
  gate(db: Database, f: KeptF, world: Pick<FieldWorld, 'self' | 'slots' | 'holders' | 'defs'>): FormulaValue | undefined {
    const parts = cellKeyParts(f.id)
    if (parts === null) {
      const def = this.columnRows.get(f.id)
      if (def === undefined) return this.titleRows.tagOf(f.id) === undefined ? undefined : this.titleGate(db, f, world)
      world.defs.add(def)
      return FORMULA_ERRORS.perNode
    }
    world.holders.add(parts.holder)
    world.defs.add(parts.def)
    const d = this.def(db, parts.def)
    const slot = d.live && d.column !== null ? this.slot(db, parts.holder, parts.def, world) : null
    if (slot !== null && !slot.gone && slot.has) return undefined
    this.orphans.add(f.id)
    return EMPTY
  }

  /**
   * A tag's text formula row (backlog #31, D2): `title`, naming a property it
   * links that something sets (a formula or a system variable), which the
   * parse can't tell from one you fill in. Each definition linked is read, so
   * a change to its Set by works the row out again.
   */
  private titleGate(db: Database, f: KeptF, world: Pick<FieldWorld, 'defs'>): FormulaValue {
    for (const link of f.parsed?.links ?? []) {
      const d = this.def(db, link)
      if (!d.live) continue
      world.defs.add(link)
      if (d.setBy !== null) return { ...FORMULA_ERRORS.title, read: titleSetByRead(d.setBy) }
    }
    return FORMULA_ERRORS.title
  }

  /**
   * The slots a cell's evaluation reads of its node: its definition's and
   * those its formula links, from the pass's batch, else read now in one
   * statement. Null for a formula, which reads its slots as any node's.
   */
  slotsOf(db: Database, f: KeptF, mark: '.' | ','): ReadonlyMap<string, Slot> | null {
    const parts = cellKeyParts(f.id)
    if (parts === null || !(f instanceof KeptCell)) return null
    const got = this.batch.get(parts.holder)
    if (got?.has(parts.def) === true) return got
    return readSlots(db, [parts.holder], [parts.def, ...(f.parsed?.links ?? [])], mark).get(parts.holder) ?? new Map<string, Slot>()
  }

  /**
   * The slots of `holders` for `defs` and for the properties their formulas
   * link, through the formulas those link too, in one statement, kept until
   * `endBatch` and nowhere after (FX4 step 11): the picker's values for one
   * node's properties, and the snapshot's nodes no tag's column holds. Every
   * definition set by a formula is kept from the open, so the links are known
   * with no read.
   */
  prefetchSlots(db: Database, holders: readonly string[], defs: readonly string[], mark: '.' | ','): void {
    // A set's iterator walks what is added to it as it goes.
    const all = new Set(defs)
    for (const def of all) for (const link of this.defs.get(def)?.column?.parsed?.links ?? []) all.add(link)
    // A definition not kept yet is kept from this read, as one read alone is: no statement a definition.
    const keep = (def: string, state: DefRow) => {
      if (!this.defs.has(def)) this.setDef(def, defStateOf(state))
    }
    for (const [holder, slots] of readSlots(db, holders, [...all], mark, keep)) this.batchMore(holder, slots)
  }

  /**
   * The slots the cells of `keys` read of their nodes, in one statement for
   * each definition (FX4 step 7), kept until `endBatch` and nowhere after:
   * each cell's property, and those its formula links. `asked`: a window's
   * keys (2.14), which are no cells yet; a pass's stale set names kept cells
   * among formulas, and those alone are read.
   */
  prefetch(db: Database, keys: Iterable<string>, mark: '.' | ',', asked = false): void {
    const byDef = new Map<string, string[]>()
    for (const key of keys) {
      const parts = asked || this.cells.has(key) ? cellKeyParts(key) : null
      if (parts === null) continue
      const holders = byDef.get(parts.def)
      if (holders === undefined) byDef.set(parts.def, [parts.holder])
      else holders.push(parts.holder)
    }
    for (const [def, holders] of byDef) {
      const links = this.def(db, def).column?.parsed?.links ?? []
      for (const [holder, slots] of readSlots(db, holders, [def, ...links], mark)) this.batchMore(holder, slots)
    }
  }

  /** A node's slots added to the batch: a node with cells of two definitions holds the slots of both. */
  private batchMore(holder: string, slots: Map<string, Slot>): void {
    const held = this.batch.get(holder)
    if (held === undefined) this.batch.set(holder, slots)
    else for (const [def, slot] of slots) held.set(def, slot)
  }

  /** A node's slots in the batch being read, for the world of a window's read of one of its keys. */
  batchOf(holder: string): ReadonlyMap<string, Slot> | null {
    return this.batch.get(holder) ?? null
  }

  endBatch(): void {
    if (this.batch.size > 0) this.batch = new Map()
    this.batchRows = null
  }

  /** A node's rows as a cell reads them (`CHILDREN`): a node of the pass's batch with every other one's, in one statement; any other alone. Null for a node gone. */
  rowsOf(db: Database, node: string, mark: '.' | ','): Array<[string, Cell]> | null {
    const slots = this.batch.get(node)
    if (slots === undefined) return readRowsNow(db, node, mark)
    for (const slot of slots.values()) if (slot.gone) return null
    this.batchRows ??= readRowsOfMany(db, [...this.batch.keys()], mark)
    return this.batchRows.get(node) ?? []
  }

  /** THIS for `f` (2.8): a cell's node; a formula with a place, itself; a formula value, its first live holder. */
  selfOf(db: Database, f: KeptF): string {
    const parts = cellKeyParts(f.id)
    if (parts !== null) return parts.holder
    if (f.self !== undefined) return f.self
    if (f.placed === true) {
      f.self = f.id
      f.holders = []
      return f.id
    }
    const { placed, holders, self } = firstHolderOf(db, f.id)
    f.placed = placed
    f.holders = holders
    f.self = self
    return self
  }

  /** `id`'s reads of nodes and definitions indexed, or let go with `add` false. */
  index(id: string, reads: Reads, add: boolean): void {
    const parts = this.cells.has(id) ? cellKeyParts(id) : null
    for (const holder of reads.holders) if (holder !== parts?.holder) this.keep(this.byHolder, holder, id, add)
    if (parts === null) {
      for (const def of reads.defs) this.keep(this.byDef, def, id, add)
      return
    }
    // A cell's definitions are held by its definition's, and held on: a change to one is rare, and works out every cell of it.
    let read = this.cellReads.get(parts.def)
    if (read === undefined) this.cellReads.set(parts.def, (read = new Set()))
    if (add) for (const def of reads.defs) read.add(def)
  }

  /** The cells kept of a node, each of its definitions. */
  private cellsOfHolder(holder: string): string[] {
    const out: string[] = []
    for (const def of this.cellDefs.keys()) {
      const key = formulaCellKey(holder, def)
      if (this.cells.has(key)) out.push(key)
    }
    return out
  }

  private keep(map: Map<string, Set<string>>, key: string, id: string, add: boolean): void {
    let set = map.get(key)
    if (add) {
      if (set === undefined) map.set(key, (set = new Set()))
      set.add(id)
      return
    }
    if (set === undefined) return
    set.delete(id)
    if (set.size === 0) map.delete(key)
  }

  /**
   * What a change set changed of the properties read (2.12): the definitions
   * it names read again, in one statement, those whose state changed marking
   * their readers, their formula rows and their cells stale; each node it
   * names let go of its slots, its readers stale. `rows`: the formula rows it
   * names, with `now` as a read finds them. No statement when nothing named
   * is held. The definitions whose state changed, which the lists' columns
   * of them let go.
   */
  take(db: Database, changes: FieldChanges, rows: readonly string[], now: ReadonlyMap<string, FormulaRead>, mark: (id: string) => boolean): string[] {
    this.titleRows.take(db, changes.formulaTags ?? [], rows, (id) => now.get(id)?.parent, mark)
    const named = this.defsNamed(changes, rows, now)
    const changed: string[] = []
    if (named.size > 0) for (const [id, next] of readDefs(db, [...named])) if (this.defChanged(id, next, mark)) changed.push(id)
    const nodes = new Set([...(changes.fields ?? []), ...(changes.tags ?? []), ...changes.blocks])
    for (const id of nodes) {
      this.slots.delete(id)
      for (const r of this.byHolder.get(id) ?? []) mark(r)
      for (const key of this.cellsOfHolder(id)) mark(key)
    }
    if (this.lapsed.size > 0) this.revive(db, changed, nodes, mark)
    return changed
  }

  /** The definitions a change set names that are held: by their settings, their block, their rows, or a formula row under one. */
  private defsNamed(changes: FieldChanges, rows: readonly string[], now: ReadonlyMap<string, FormulaRead>): Set<string> {
    const named = new Set(changes.formulaDefs ?? [])
    const held = (id: string | null | undefined) => {
      if (id !== null && id !== undefined && this.defs.has(id)) named.add(id)
    }
    for (const id of changes.blocks) held(id)
    for (const id of changes.places) held(id)
    for (const id of changes.lists) held(id)
    for (const id of rows) {
      held(this.columnRows.get(id))
      held(now.get(id)?.parent)
    }
    return named
  }

  /** A definition read again: whether its state changed, its readers, formula rows and cells marked then. */
  private defChanged(id: string, next: DefState, mark: (id: string) => boolean): boolean {
    const was = this.defs.get(id)
    this.setDef(id, next)
    if (was !== undefined && sameDef(was, next)) return false
    for (const r of this.byDef.get(id) ?? []) mark(r)
    if (was?.column?.row !== next.column?.row) {
      if (was?.column) mark(was.column.row)
      if (next.column) mark(next.column.row)
    }
    const readers = new Set([...this.cellReads].filter(([, read]) => read.has(id)).map(([def]) => def))
    for (const cell of this.cells.values()) {
      const def = cellKeyParts(cell.id)?.def
      if (def === id && next.column !== null) {
        cell.content = next.column.content
        cell.parsed = next.column.parsed
      }
      if (def === id || (def !== undefined && readers.has(def))) mark(cell.id)
    }
    return true
  }

  /** The cells found orphaned in a pass, let go: `drop` takes their reads away. */
  dropOrphans(drop: (f: KeptF) => void): void {
    for (const key of this.orphans) {
      const f = this.cell(key)
      const parts = cellKeyParts(key)
      if (f === undefined || parts === null) continue
      drop(f)
      this.cells.delete(key)
      this.lapse(parts.holder, parts.def)
      const left = (this.cellDefs.get(parts.def) ?? 1) - 1
      if (left > 0) this.cellDefs.set(parts.def, left)
      else this.cellDefs.delete(parts.def)
    }
    this.orphans.clear()
  }
}

/**
 * A node's property as an app reads it through the connection (FX4 2.16):
 * worked out now by the keeper, a cell kept used where there is one, nothing
 * kept; null with no keeper.
 */
export function fieldValueForConnection(ctx: Ctx, holder: string, def: string): KeptFormula | null {
  return ctx.formulas?.fieldNow(ctx, holder, def) ?? null
}
