// The properties a formula reads across a list's rows (FX4,
// docs/plans/fx4-formulas-in-fields.md 2.13): `SUM([[#invoice]][Total])`.
//
// A kept list holds a column for each property read across it
// (`FieldColumn` in `formula-columns.ts`), row for row with the list:
// - a stored property's row is its first value's cell, as a link to the value
//   block reads it, and the value block's hash, read for the rows named in one
//   statement by their rowids (`readFieldRows`): here, or on the search thread
//   past 5,000 rows. The order of 2.9 holds: a node without the property is
//   empty, a Set by variable gives its date;
// - a computed property's row is the property's formula worked out with THIS
//   its node, kept as a cell kind and a number, under the stack key
//   `list:<list> <definition>` (`columnKey`). THIS's properties are read from
//   the list's own columns, so a plain formula costs no statement a row.
//
// A row is read or worked out again when a formula next reads it: its node
// named in `fields`, `tags`, `blocks` or `lists`, or its value block in
// `blocks`, makes it stale, found by the hashes with no statement.
//
// A computed property whose formula reads a list from the graph with THIS
// (`=COUNTA(REFS(THIS))`, FX6, D22) keeps no list for a row: each row reads
// its node's list when it is worked out (`RowEvaluating`), and a change set
// finds the rows to work out again from what it names (`graphStale`), a
// statement for each kind of list such a column reads.

import type { Database } from 'better-sqlite3'
import {
  FORMULA_ERRORS,
  ancestorReadsOf,
  evaluateFormula,
  oneValue,
  rowValue,
  type FieldSetBy,
  type FormulaNode,
  type FormulaOptions,
  type FormulaSource,
  type FormulaValue,
} from '@aleph/shared'
import { statement } from '../db/statements.js'
import { CELL_EMPTY, CELL_FORMULA, CELL_NUMBER, CELL_VALUE, cellOf, packCell, type Cell } from './formula-cells.js'
import { FieldColumn, hashOrder, keptNumbersOf, rowHash, type ColumnCell, type KeptList, type KeptNumbers, type RowHash } from './formula-columns.js'
import { withRoom } from './formula-row-arrays.js'
import { RowEvaluating, chainKey, type GraphNow, type KeeperReads } from './formula-evaluating.js'
import { ANCESTOR_LEVELS, readAncestorsOf, type AncestorRead } from './formula-world.js'
import { BINDING_TAGS, variableValue, type DefState, type FieldChanges, type KeptF, type Reads } from './formula-fields.js'
import type { Ctx } from './context.js'
import { whileFits, type Fits } from './formula-slices.js'

/** A computed property's column across a list: its key on the keeper's stack and among the values read. */
export function columnKey(list: string, def: string): string {
  return `list:${list} ${def}`
}

/** Whether a key is a list's column. */
export function isColumnKey(key: string): boolean {
  return key.startsWith('list:')
}

/** The list and the definition a column's key names: the definition after the last space, since a list read from the graph may hold one in its key (`refs:<id> <def>`, FX6). */
export function columnKeyParts(key: string): { list: string; def: string } | null {
  if (!isColumnKey(key)) return null
  const space = key.lastIndexOf(' ')
  return space < 0 ? null : { list: key.slice(5, space), def: key.slice(space + 1) }
}

/** A stored property read for some rows of a list, sent between threads. */
export interface FieldRequest {
  /** Whether the rows are kept by their blocks' rowids (a search node's results, a tag's carriers), else by their placements'. */
  readonly byBlock: boolean
  /** The rows asked for; the list's own rowids, all of them, for a column read whole. */
  readonly rowids: Float64Array | readonly number[]
  readonly def: string
  readonly setBy: FieldSetBy | null
  readonly mark: '.' | ','
  readonly zone: string | null
}

/** What `readFieldRows` gives, by the request's rows: each one's cell kind, number and value block's hash, and the formula values' ids. No text: a row's is read from its value block when a formula asks (`readFieldCells`). */
export interface FieldRead {
  readonly kinds: Uint8Array
  readonly nums: Float64Array
  readonly hashes: Int32Array
  readonly formulas: Array<[number, string]>
  /** The rows in hash order, made with the read where it runs (`readFieldRows`): a column read whole takes it as it is. */
  readonly order?: Int32Array
  /** Its numbers as a column keeps them, added where the read runs; null when a row is no whole number. */
  readonly numbers?: KeptNumbers | null
}

// One property for every row (`@def`), or each row naming its own: one statement reads a row's every stored property a list keeps.
const ONE_DEF = 'WITH r(k, rid, def) AS (SELECT key, value, @def FROM json_each(@rows)) '
const EACH_DEF = "WITH r(k, rid, def) AS (SELECT key, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(@rows)) "
const fieldRows = (join: string, rows: string) =>
  rows +
  'SELECT r.k, b.created_at, b.updated_at, b.closed_at, ' +
  'EXISTS (SELECT 1 FROM block_properties WHERE block_id = b.id AND property_id = r.def) ' +
  `OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = b.id AND tag IN (${BINDING_TAGS.replaceAll('@def', 'r.def')})), ` +
  'v.ref_block_id, v.value, vb.content, vb.kind, vb.id IN (SELECT block_id FROM trash) ' +
  `FROM r ${join} LEFT JOIN block_property_values v ON v.id = (` +
  'SELECT fv.id FROM block_properties bp JOIN block_property_values fv ON fv.property_id = bp.id ' +
  'WHERE bp.block_id = b.id AND bp.property_id = r.def ORDER BY fv.position, fv.rowid LIMIT 1) ' +
  'LEFT JOIN blocks vb ON vb.id = v.ref_block_id'
const PLACED = 'JOIN placements p ON p.rowid = r.rid JOIN blocks b ON b.id = p.block_id'
const BY_BLOCK = 'JOIN blocks b ON b.rowid = r.rid'
const FIELD_ROWS = { placed: [fieldRows(PLACED, ONE_DEF), fieldRows(PLACED, EACH_DEF)], byBlock: [fieldRows(BY_BLOCK, ONE_DEF), fieldRows(BY_BLOCK, EACH_DEF)] }

type FieldRow = [number, number, number, number | null, number, string | null, string | null, string | null, string | null, number | null]

const EMPTY_CELL: Cell = { kind: CELL_EMPTY }
const EMPTY_VALUE: FormulaValue = { kind: 'empty' }

/** A row's value as the read gives it, by 2.9's order: its cell, a formula value's id, its value block's hash. */
function rowCell(row: FieldRow, req: FieldRequest, hash: RowHash): { cell: Cell; formula: string | null; hash: number } {
  const [, created, updated, closed, has, ref, text, content, kind, trashed] = row
  if (has !== 1) return { cell: EMPTY_CELL, formula: null, hash: 0 }
  if (req.setBy !== null && req.setBy !== 'formula')
    return { cell: computedCell(variableValue(req.setBy, { created, updated, closed }, req.zone)), formula: null, hash: 0 }
  if (ref !== null) {
    if (content === null) return { cell: EMPTY_CELL, formula: null, hash: hash(ref) }
    if (trashed === 1) return { cell: { kind: CELL_VALUE, value: FORMULA_ERRORS.trashed }, formula: null, hash: hash(ref) }
    const cell = cellOf(content, kind, req.mark)
    return { cell, formula: cell.kind === CELL_FORMULA ? ref : null, hash: hash(ref) }
  }
  return { cell: text === null ? EMPTY_CELL : computedCell(rowValue(text, req.mark)), formula: null, hash: 0 }
}

/** A stored property for the request's rows, in one statement; a row gone is empty. */
export function readFieldRows(db: Database, req: FieldRequest, hash: RowHash = rowHash): FieldRead {
  const read = readFieldRowsOf(db, [req], hash)[0] ?? emptyRead(0)
  // The hash order and the numbers made where the read runs: on the thread, a whole column's sort and sum stay off the main process.
  return { ...read, order: hashOrder(read.hashes), numbers: keptNumbersOf(read.kinds, read.nums) }
}

function emptyRead(n: number): FieldRead {
  return {
    kinds: withRoom(new Uint8Array(0), n).fill(CELL_EMPTY),
    nums: withRoom(new Float64Array(0), n),
    hashes: withRoom(new Int32Array(0), n),
    formulas: [],
  }
}

/** The rows the requests name read in one statement, the rows kept by the same rowids: each given to `each` with its request's index and its place among that request's rows. */
function eachFieldRow(db: Database, reqs: readonly FieldRequest[], each: (j: number, k: number, row: FieldRow, req: FieldRequest) => void): void {
  const first = reqs[0]
  if (first === undefined) return
  const one = reqs.length === 1
  const at: Array<[number, number]> = []
  const asked: Array<number | [number, string]> = []
  reqs.forEach((req, j) => {
    for (let k = 0; k < req.rowids.length; k++) {
      const rowid = req.rowids[k] ?? 0
      at.push([j, k])
      asked.push(one ? rowid : [rowid, req.def])
    }
  })
  if (asked.length === 0) return
  const sql = (first.byBlock ? FIELD_ROWS.byBlock : FIELD_ROWS.placed)[one ? 0 : 1] ?? ''
  const rows = statement(db, sql, { raw: true }).all({ rows: JSON.stringify(asked), ...(one ? { def: first.def } : {}) }) as FieldRow[]
  for (const row of rows) {
    const [j, k] = at[row[0]] ?? [0, 0]
    const req = reqs[j]
    if (req !== undefined) each(j, k, row, req)
  }
}

/** Stored properties for the requests' rows, the rows kept by the same rowids, in one statement; a read for each request. */
function readFieldRowsOf(db: Database, reqs: readonly FieldRequest[], hash: RowHash = rowHash): FieldRead[] {
  const outs = reqs.map((req) => emptyRead(req.rowids.length))
  eachFieldRow(db, reqs, (j, k, row, req) => {
    const out = outs[j]
    if (out === undefined) return
    const { cell, formula, hash: h } = rowCell(row, req, hash)
    const packed = packCell(cell)
    out.kinds[k] = packed.kind
    out.nums[k] = packed.num
    out.hashes[k] = h
    if (formula !== null) out.formulas.push([k, formula])
  })
  return outs
}

/**
 * A stored property's cells for the request's rows, with their values, in
 * one statement: what a column keeps none of (a text, a link's target),
 * read when a formula asks for it (FX4 step 7, `formula-rows-asked.ts`). A
 * row gone is empty.
 */
export function readFieldCells(db: Database, req: FieldRequest): ColumnCell[] {
  const out = new Array<ColumnCell>(req.rowids.length).fill({ cell: EMPTY_CELL })
  eachFieldRow(db, [req], (_, k, row) => {
    const { cell, formula } = rowCell(row, req, rowHash)
    out[k] = formula === null ? { cell } : { cell, formula }
  })
  return out
}

/** A read set into the column, `rows` the column's rows the request named, in its order (null: every row, read whole). */
function applyFieldRead(column: FieldColumn, rows: readonly number[] | null, read: FieldRead): void {
  if (rows === null && column.stale === column.length) {
    column.fill(read)
    return
  }
  rows ??= Array.from({ length: column.length }, (_, i) => i)
  const formulas = new Map(read.formulas)
  for (let k = 0; k < rows.length; k++) {
    const i = rows[k] ?? 0
    column.put(i, read.kinds[k] ?? CELL_EMPTY, read.nums[k] ?? 0, formulas.get(k) ?? null, read.hashes[k] ?? 0)
  }
}

/** The list's stored columns besides `column` whose stale rows are read here, each with its request. */
function otherParts(
  list: KeptList,
  column: FieldColumn,
  req: FieldRequest,
  how: StoredReads,
): Array<{ column: FieldColumn; rows: number[]; req: FieldRequest }> {
  const out: Array<{ column: FieldColumn; rows: number[]; req: FieldRequest }> = []
  for (const other of list.columns.values()) {
    if (other === column || other.computed || other.out || other.stale === 0 || other.stale > how.thread) continue
    const setBy = how.setByOf(other.def)
    if (setBy === undefined || setBy === 'formula') continue
    const rows = other.staleRows()
    out.push({ column: other, rows, req: { ...req, rowids: rows.map((i) => list.rowids[i] ?? 0), def: other.def, setBy } })
  }
  return out
}

/** A computed row's value as a column keeps it. */
function computedCell(value: FormulaValue): Cell {
  if (value.kind === 'number') return { kind: CELL_NUMBER, num: value.value }
  if (value.kind === 'empty') return EMPTY_CELL
  return { kind: CELL_VALUE, value }
}

const rowHolders = (join: string) =>
  'WITH r(k, rid) AS (SELECT key, value FROM json_each(@rows)) SELECT r.k, b.id, ' +
  'EXISTS (SELECT 1 FROM block_properties WHERE block_id = b.id AND property_id = @def) ' +
  `OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = b.id AND tag IN (${BINDING_TAGS})), ` +
  // Each property the node holds two values or more of (backlog #31), one row each, by the index's mark (v69, backlog #1292).
  `mp.property_id FROM r ${join} LEFT JOIN block_properties mp ON mp.block_id = b.id AND mp.several = 1`
const ROW_HOLDERS_PLACED = rowHolders('JOIN placements p ON p.rowid = r.rid JOIN blocks b ON b.id = p.block_id')
const ROW_HOLDERS_BY_BLOCK = rowHolders('JOIN blocks b ON b.rowid = r.rid')

/** A row's node as a column's batch reads it: whether it has the property, and the properties `links` names it holds several values of. */
interface RowHolder {
  readonly id: string
  readonly has: boolean
  readonly several: string[]
}

/** The nodes of a list's rows by their rowids, each with whether it has the property and which of `links` it holds several values of, in one statement; null for a row gone. */
function readRowHolders(db: Database, byBlock: boolean, rowids: readonly number[], def: string, links: readonly string[]): Array<RowHolder | null> {
  const out = new Array<RowHolder | null>(rowids.length).fill(null)
  if (rowids.length === 0) return out
  // The index marks the properties a node holds several values of (v69), so
  // no row counts its values: a node comes once for each marked property,
  // and the ones the formula links are kept.
  const rows = statement(db, byBlock ? ROW_HOLDERS_BY_BLOCK : ROW_HOLDERS_PLACED, { raw: true }).all({
    rows: JSON.stringify(rowids),
    def,
  }) as Array<[number, string, number, string | null]>
  const linked = new Set(links)
  for (const [k, id, has, marked] of rows) {
    let holder = out[k]
    if (holder === null || holder === undefined) out[k] = holder = { id, has: has === 1, several: [] }
    if (marked !== null && linked.has(marked)) holder.several.push(marked)
  }
  return out
}

/** What a property's formula links: the properties whose several values a row's node may hold. */
function linksOf(formula: DefState['column']): readonly string[] {
  return formula?.parsed?.links ?? []
}

/** The properties each node of a batch holds several values of, by `holder + ' ' + def`: a row's formula reads those as lists (backlog #31). */
function severalOf(holders: ReadonlyArray<RowHolder | null>): Set<string> {
  const out = new Set<string>()
  for (const holder of holders) for (const def of holder?.several ?? []) out.add(`${holder?.id ?? ''} ${def}`)
  return out
}

/** What a column's stored read asks of the keeper: where a long one is read, and what lands it. */
export interface StoredReads {
  readonly mark: '.' | ','
  readonly zone: string | null
  readonly hash: RowHash
  /** Rows past which a read goes to the search thread, where there is one. */
  readonly thread: number
  /** The read on the search thread; null where there is none. */
  readonly fieldRows: ((req: FieldRequest) => Promise<FieldRead | null>) | null
  /** A definition's Set by, as the keeper holds it; undefined for one gone. */
  setByOf(def: string): FieldSetBy | null | undefined
  /** `read` out, `land` given its result when it comes back to a keeper still open; the list's readers worked out then. */
  late(list: KeptList, read: () => Promise<FieldRead>, land: (read: FieldRead | null) => void): void
}

/** What a computed column's rows are worked out with. */
export interface RowWork {
  readonly keeper: KeeperReads
  readonly ctx: Ctx
  readonly today: string
  readonly options: FormulaOptions
  /** The keeper's hash of a row's id: a list a row reads for itself is hashed as the kept ones are. */
  readonly hash: RowHash
  /** Asked before each row by a slice's work (`formula-slices.ts`): the rows after its no stay stale. */
  readonly fits?: Fits | undefined
}

/** A column's reads as its rows add to them: sets the column owns, grown in place. */
interface ColumnReads {
  values: Set<string>
  lists: Set<string>
  whole: Set<string>
  clock: boolean
  holders: Set<string>
  defs: Set<string>
  /** What the rows' reads of the nodes above walked (#1576): every row's own node among them, so a move works the column out again. */
  ancestry: { placed: Set<string>; tagged: Set<string>; lineage: Set<string> }
}

const noReads = (): ColumnReads => ({
  values: new Set(),
  lists: new Set(),
  whole: new Set(),
  clock: false,
  holders: new Set(),
  defs: new Set(),
  ancestry: { placed: new Set(), tagged: new Set(), lineage: new Set() },
})

/** What a batch of rows read: the column's reads, and those of them new with the batch, for the keeper to index alone. */
export interface BuiltReads {
  readonly union: Reads
  readonly added: Reads
}

/**
 * What one row read, added to the column's and to the batch's new ones, its
 * node's own properties and value left out (a change to them names the row,
 * worked out again alone), and the column itself (a row reading its own
 * property is a cycle). In place: a column of a million rows costs a
 * million additions, never a copy a row.
 */
function addRow(
  union: ColumnReads,
  added: ColumnReads,
  row: RowEvaluating,
  ran: { values: ReadonlySet<string>; clock: boolean },
  own: { holder: string; key: string },
): void {
  const add = (field: 'values' | 'lists' | 'whole' | 'holders' | 'defs', from: Iterable<string>, mine: boolean) => {
    for (const id of from) {
      if (mine && (id === own.holder || id === own.key)) continue
      if (union[field].has(id)) continue
      union[field].add(id)
      added[field].add(id)
    }
  }
  add('values', ran.values, true)
  add('values', row.values, true)
  // A row's own rows (`CHILDREN`) stay among the lists read: the keeper keeps them, and a read of them that lands works the column out again.
  add('lists', row.lists, false)
  add('whole', row.whole, false)
  add('holders', row.holders, true)
  add('defs', row.defs, true)
  for (const part of ['placed', 'tagged', 'lineage'] as const) {
    for (const id of row[part]) {
      if (union.ancestry[part].has(id)) continue
      union.ancestry[part].add(id)
      added.ancestry[part].add(id)
    }
  }
  if ((ran.clock || row.clock) && !union.clock) union.clock = added.clock = true
}

/** A kind of list a formula reads from the graph. */
type GraphKind = FormulaSource['kind']

// The ids bound as a JSON list (`named`), and with them the holder of each value one of them is the block of (`src`): a value's block written changes its holder's property, and names the block alone.
const NAMED =
  'named(id) AS (SELECT value FROM json_each(?)), src(id) AS (SELECT id FROM named UNION SELECT bp.block_id FROM named ' +
  'CROSS JOIN block_property_values v ON v.ref_block_id = named.id CROSS JOIN block_properties bp ON bp.id = v.property_id)'
const VALUES_OF_SRC = 'FROM src CROSS JOIN block_properties bp ON bp.block_id = src.id CROSS JOIN block_property_values v ON v.property_id = bp.id'
const idLink = (l: string): string => `${l}.source_kind = 'block' AND ${l}.kind = 'id'`

/** The nodes the named ones link to in their text, name in a value, or mention in a value's block: the nodes whose `refs:` list may hold one of them, in the Trash or with no row too. */
const NAMED_REACH =
  `WITH ${NAMED} SELECT l.target FROM src CROSS JOIN block_links l ON l.source_id = src.id AND ${idLink('l')} ` +
  `UNION SELECT v.ref_block_id ${VALUES_OF_SRC} WHERE v.ref_block_id IS NOT NULL ` +
  `UNION SELECT w.target ${VALUES_OF_SRC} CROSS JOIN block_links w ON w.source_id = v.ref_block_id AND ${idLink('w')}`

/** The named nodes, the nodes whose text links to one, and the holders of a value naming any of these: the nodes whose `links:` list may hold one of them. */
const NAMED_REACHED_BY =
  `WITH ${NAMED}, near(id) AS (SELECT id FROM src UNION SELECT l.source_id FROM src CROSS JOIN block_links l ON l.target = src.id AND ${idLink('l')}) ` +
  'SELECT id FROM near UNION SELECT bp.block_id FROM near CROSS JOIN block_property_values v ON v.ref_block_id = near.id ' +
  'CROSS JOIN block_properties bp ON bp.id = v.property_id'

/** The named nodes' children, and the nodes their values name: the nodes whose `places:` list may hold one of them. */
const NAMED_HOLD =
  `WITH ${NAMED} SELECT p.block_id FROM src CROSS JOIN placements p ON p.parent_id = src.id ` +
  `UNION SELECT v.ref_block_id ${VALUES_OF_SRC} WHERE v.ref_block_id IS NOT NULL`

/** The named nodes and every node above one, by any of its rows, 100 levels at most: the nodes whose `descendants:` list may hold one of them. */
const NAMED_ABOVE =
  `WITH RECURSIVE ${NAMED}, up(id, depth) AS (SELECT id, 0 FROM src UNION SELECT p.parent_id, up.depth + 1 FROM up ` +
  `CROSS JOIN placements p ON p.block_id = up.id WHERE up.depth < ${String(ANCESTOR_LEVELS)} AND p.parent_id IS NOT NULL) SELECT DISTINCT id FROM up`

/**
 * The nodes whose list of `kind` a change set may have changed, or a row of
 * it (FX6, D22): in one statement over the ids the change set names, none
 * when it names none.
 */
function graphNamed(db: Database, kind: GraphKind, changes: FieldChanges): string[] {
  const named = [...new Set([...changes.blocks, ...(changes.fields ?? []), ...(changes.tags ?? []), ...changes.places])]
  const read = (sql: string, ids: readonly string[]): string[] =>
    ids.length === 0 ? [] : (statement(db, sql, { pluck: true }).all(JSON.stringify(ids)) as string[])
  switch (kind) {
    case 'refs':
      return [...(changes.refs ?? []), ...read(NAMED_REACH, named)]
    case 'links':
      return read(NAMED_REACHED_BY, named)
    case 'places':
      return [...changes.places, ...read(NAMED_HOLD, named)]
    case 'descendants':
      return read(NAMED_ABOVE, [...new Set([...named, ...changes.lists.filter((id) => id !== null)])])
    default:
      return []
  }
}

/** The rows of `list` whose ids hash to one of `hashes`, stale in every column of it; whether any was. */
function staleHashed(list: KeptList, hashes: readonly number[]): boolean {
  let any = false
  for (const h of hashes) {
    for (const i of list.rowsHashed(h)) {
      list.staleRow(i)
      any = true
    }
  }
  return any
}

/** Every row of `list`'s computed columns, stale: one of them may read another's value at its row. Whether it has a row. */
function staleComputed(list: KeptList): boolean {
  for (const column of list.columns.values()) if (column.computed) column.allStale()
  return list.length > 0
}

/**
 * The property columns of the keeper's lists: each computed one's entry,
 * kept under its key as a formula is, so the keeper's reverse maps mark it
 * stale when what its rows read changes.
 */
export class ColumnWork {
  private readonly entries = new Map<string, KeptF>()
  /** Each entry's reads, owned here so a batch adds to them in place; one no longer the entry's starts afresh. */
  private readonly unions = new Map<string, ColumnReads>()
  /** The kept lists' columns whose formula reads the graph with THIS (FX6, D22), by their keys: each with the kinds of list it reads. */
  private readonly graphs = new Map<string, readonly GraphKind[]>()

  reset(): void {
    this.entries.clear()
    this.unions.clear()
    this.graphs.clear()
  }

  /** A computed column's entry, by its key. */
  entry(key: string): KeptF | undefined {
    return this.entries.get(key)
  }

  /** How many columns' entries are kept. */
  count(): number {
    return this.entries.size
  }

  /** The column of `def` across `list`, made with every row stale when there is none. */
  of(list: KeptList, def: string, computed: boolean): FieldColumn {
    let column = list.columns.get(def)
    if (column?.computed !== computed) {
      column = new FieldColumn(def, computed, list.length)
      list.columns.set(def, column)
    }
    return column
  }

  /** A computed column's entry, made when there is none: its reads are its rows'. */
  entryOf(key: string): KeptF {
    let f = this.entries.get(key)
    if (f === undefined) this.entries.set(key, (f = { id: key, content: '', parsed: null, value: EMPTY_VALUE, stale: false, reads: null }))
    return f
  }

  /** A stored column's stale rows read: here in one statement, or on the search thread past its length. */
  refresh(db: Database, list: KeptList, column: FieldColumn, setBy: FieldSetBy | null, how: StoredReads): void {
    if (column.out || column.stale === 0) return
    // Every row stale (a column new to the list): the list's rowids asked as they stand, and the read taken whole.
    const rows = column.stale === column.length ? null : column.staleRows()
    const rowids = rows === null ? list.rowids : rows.map((i) => list.rowids[i] ?? 0)
    const req: FieldRequest = { byBlock: list.byBlock, rowids, def: column.def, setBy, mark: how.mark, zone: how.zone }
    // A list a row read for itself is read here whatever its length: no keeper keeps it, so no read on the thread would land for it.
    if (how.fieldRows === null || list.now || rowids.length <= how.thread) {
      // The list's other stored columns with rows stale come in the same statement: a row new to the list is stale in each.
      const parts = [{ column, rows, req }, ...otherParts(list, column, req, how)]
      const reads = readFieldRowsOf(
        db,
        parts.map((p) => p.req),
        how.hash,
      )
      parts.forEach((p, j) => {
        applyFieldRead(p.column, p.rows, reads[j] ?? emptyRead(p.req.rowids.length))
      })
      return
    }
    column.out = true
    const version = list.version
    how.late(
      list,
      async () => (await how.fieldRows?.(req)) ?? readFieldRows(db, req, how.hash),
      (read) => {
        column.out = false
        // Read for rows the list has since moved: they stay stale, and are read again.
        if (read !== null && list.version === version && list.columns.get(column.def) === column) applyFieldRead(column, rows, read)
      },
    )
  }

  /**
   * A computed column's rows worked out, THIS each one's node: a node
   * without the property empty, a row whose read is out left stale. What
   * they read is added to the entry's reads, which `setReads` indexes.
   */
  build(work: RowWork, list: KeptList, column: FieldColumn, formula: DefState['column'], rows: readonly number[]): BuiltReads {
    const key = columnKey(list.node, column.def)
    let union = this.unions.get(key)
    if (union === undefined || this.entryOf(key).reads !== union) this.unions.set(key, (union = noReads()))
    const added = noReads()
    const holders = readRowHolders(
      work.ctx.db,
      list.byBlock,
      rows.map((i) => list.rowids[i] ?? 0),
      column.def,
      linksOf(formula),
    )
    const several = severalOf(holders)
    let world: RowEvaluating | null = null
    const chains = formula?.parsed?.body ? batchChains(work.ctx.db, formula.parsed.body, holders) : null
    // The lists the formula reads from the graph with THIS are read by each row (D22). A row of such a list keeps its own, as any formula: the rules of `graphStale` reach one row's lists and no further.
    const reads = formula === null || formula.graph.length === 0 || list.now ? null : formula.graph
    const graph: GraphNow | null =
      reads === null
        ? null
        : {
            kinds: reads,
            hash: work.hash,
            adopt: (read, def, row) => {
              this.adopt(read, def, row)
            },
          }
    if (reads !== null) this.graphs.set(key, reads)
    for (const k of whileFits(rows.length, work.fits)) {
      const i = rows[k] ?? 0
      const holder = holders[k]
      if (holder === null || holder === undefined || !holder.has || formula === null) {
        column.set(i, EMPTY_CELL, null, 0)
        continue
      }
      if (formula.parsed === null) {
        column.set(i, computedCell(FORMULA_ERRORS.parse), null, 0)
        continue
      }
      if (world === null) world = new RowEvaluating(work.keeper, work.ctx, holder.id, work.today, { list, i })
      else world.moveTo(holder.id, i)
      world.chains = chains
      world.graph = graph
      world.several = several
      const ran = evaluateFormula(formula.parsed, world, work.options)
      // A row whose read is out stays stale; what it read is kept all the same, so its landing works the column out again.
      // A property's formula that gives a list is `#VALUE!` (FX6, D5).
      if (!world.pending) column.set(i, computedCell(oneValue(ran.value)), null, 0)
      addRow(union, added, world, ran.reads, { holder: holder.id, key })
    }
    return { union, added }
  }

  /**
   * A column worked out across a list a row read for itself (FX6, D22) is
   * the row's own read: what `def`'s rows read across `list`, and what the
   * columns of the same list they read at their rows did, taken into `row`.
   * No keeper keeps the list, so its columns' entries go with the next pass
   * (`dropUnheld`), and the row's column is who hears a change.
   */
  private adopt(list: KeptList, def: string, row: RowEvaluating): void {
    const taken = new Set<string>()
    const take = (key: string): void => {
      if (taken.has(key)) return
      taken.add(key)
      row.values.delete(key)
      const reads = this.entries.get(key)?.reads
      if (reads === null || reads === undefined) return
      for (const id of reads.values) {
        if (columnKeyParts(id)?.list === list.node) take(id)
        else row.values.add(id)
      }
      for (const id of reads.lists) row.lists.add(id)
      for (const id of reads.whole) row.whole.add(id)
      for (const id of reads.holders) row.holders.add(id)
      for (const id of reads.defs) row.defs.add(id)
      for (const part of ['placed', 'tagged', 'lineage'] as const) for (const id of reads.ancestry?.[part] ?? []) row[part].add(id)
      row.clock ||= reads.clock
    }
    take(columnKey(list.node, def))
  }

  /**
   * The rows a change set makes stale in the columns whose formula reads the
   * graph with THIS (FX6, D22), which keep no list that would say so. By the
   * kind of list a column reads, the rows of:
   * - `refs`: the ids in `refs`, and the nodes each id named in `blocks`,
   *   `fields`, `tags` or `places` links to or names;
   * - `links`: each of those ids, the nodes linking to it and the holders of
   *   a value naming it;
   * - `places`: the ids in `places`, each named id's children and the nodes
   *   its values name;
   * - `descendants`: each named id, and each in `lists`, with the nodes above it.
   * A named id that is a value's block stands for the value's holder too:
   * while a value is typed, the change set names its block alone. A
   * definition whose settings changed makes every row of a column reading
   * `refs` or `links` stale: a property set by a variable or a formula names
   * no node (D19). A row is found by its id's hash, stale in every column of
   * its list, as a row a change set names is. One indexed statement for each
   * kind a kept column reads, none with no such column. The lists whose rows
   * went stale.
   */
  graphStale(db: Database, lists: ReadonlyMap<string, KeptList>, changes: FieldChanges, hash: RowHash): string[] {
    if (this.graphs.size === 0) return []
    const named = new Map<GraphKind, number[]>()
    const hashesOf = (kind: GraphKind): number[] => {
      let hashes = named.get(kind)
      if (hashes === undefined) named.set(kind, (hashes = [...new Set(graphNamed(db, kind, changes))].map(hash)))
      return hashes
    }
    const defs = (changes.formulaDefs ?? []).length > 0
    const out: string[] = []
    for (const [key, kinds] of this.graphs) {
      const parts = columnKeyParts(key)
      const list = parts === null ? undefined : lists.get(parts.list)
      if (list?.state !== 'ready' || list.columns.get(parts?.def ?? '')?.computed !== true) continue
      let any = false
      if (defs && kinds.some((kind) => kind === 'refs' || kind === 'links')) any = staleComputed(list)
      else for (const kind of kinds) any = staleHashed(list, hashesOf(kind)) || any
      if (any) out.push(list.node)
    }
    return out
  }

  /**
   * A column's reads begun again: the rows worked out next replace those it
   * holds, which stay indexed until then, so a list its rows read stays kept
   * while they wait for a slice (a list let go and read again each time would
   * never land in time).
   */
  renew(key: string): void {
    this.unions.delete(key)
  }

  /** The rows worked out while a cycle ran through the column: each shows `#REF!`. */
  cycle(column: FieldColumn, rows: readonly number[]): void {
    for (const i of rows) column.set(i, computedCell(FORMULA_ERRORS.cycle), null, 0)
  }

  /** The columns of the definitions named let go on every list, with their entries; the entries let go are given to `drop`. */
  dropDefs(lists: Iterable<KeptList>, defs: readonly string[], drop: (f: KeptF) => void): void {
    if (defs.length === 0) return
    for (const list of lists) {
      for (const def of defs) {
        list.columns.delete(def)
        this.dropEntry(columnKey(list.node, def), drop)
      }
    }
  }

  /** The entries of columns no list holds any more, let go. */
  dropUnheld(lists: ReadonlyMap<string, KeptList>, drop: (f: KeptF) => void): void {
    for (const key of [...this.entries.keys()]) {
      const parts = columnKeyParts(key)
      const column = parts === null ? undefined : lists.get(parts.list)?.columns.get(parts.def)
      if (column?.computed !== true) this.dropEntry(key, drop)
    }
  }

  private dropEntry(key: string, drop: (f: KeptF) => void): void {
    const f = this.entries.get(key)
    if (f === undefined) return
    drop(f)
    this.entries.delete(key)
    this.unions.delete(key)
    this.graphs.delete(key)
  }
}

/**
 * The chains a property's formula reads above THIS with a count or a tag
 * written in it, for every row of a batch at once, one statement each
 * (#1576, step 3); null when it reads none.
 */
function batchChains(
  db: Database,
  body: FormulaNode,
  holders: ReadonlyArray<{ readonly id: string; readonly has: boolean } | null | undefined>,
): Map<string, AncestorRead> | null {
  const bys = ancestorReadsOf(body)
  if (bys.length === 0) return null
  const nodes = holders.flatMap((h) => (h?.has === true ? [h.id] : []))
  const out = new Map<string, AncestorRead>()
  for (const by of bys) for (const [node, read] of readAncestorsOf(db, nodes, by)) out.set(chainKey(node, by), read)
  return out
}
