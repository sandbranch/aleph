// The columns Aleph keeps of every node, as the formulas' keeper reads them
// (FX6, docs/plans/fx6-nodes-and-lists.md D16, D17, D23). A built-in column
// is read through the world's `field` and `across` as a property is, by a
// reserved id (`FORMULA_BUILT_IN_FIELDS`); each has its reader in the table
// here, so another joins as a row of it.
//
// `@day`, which DAYOF reads: the Calendar day a node sits in, as a date. The
// walk starts at the node's first place's parent and steps up through first
// places, by the formulas' own rule (`firstPlace`: the oldest placement, the
// Library, Favorites and the Trash left out), to the first Calendar day (a
// row of a month of a year of the Calendar, `calendarDayDate`'s test), to
// Root, to a node with no place or to 100 levels. Empty with no day above:
// a day sits in none, and neither does a month. A node gone or in the Trash
// is `#REF!`.
//
// One node's day is read in one statement, and what its walk passed is
// recorded on the evaluation as a read of the nodes above is (`placed`), the
// node and the day it reached among the nodes whose properties it read
// (`holders`): a move of a node walked, the node trashed or restored, or the
// day's heading written again works the formula out again.
//
// Across a kept list it is a column of the list (D23), row for row: the
// stale rows read in one statement up to 5,000 of them, and in 8 ms slices
// of 64 rows past that, the list's readers pending meanwhile. The rows of
// one parent share a walk. The column keeps the hashes of the nodes its
// walks passed and of the days they reached, and no id. A change set stales
// it with no statement: a row it names in `places`, found by its hash; the
// whole column when `places` names a node walked, or `blocks` a day reached.
// A row whose node a change set names in `blocks` is stale already
// (`KeptLists.take`).

import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, FORMULA_BUILT_IN_FIELDS, FORMULA_ERRORS, LIBRARY_BLOCK_ID, ROOT_BLOCK_ID, type FormulaValue } from '@aleph/shared'
import { DAYS_BLOCK_ID } from '@aleph/org'
import { statement } from '../db/statements.js'
import { dayIso } from './calendar-blocks.js'
import { CELL_EMPTY, CELL_VALUE, type Cell } from './formula-cells.js'
import { FieldColumn, type KeptList, type RowHash } from './formula-columns.js'
import { Slice } from './formula-slices.js'
import { ANCESTOR_LEVELS, STEP_UP } from './formula-world.js'
import type { Ctx } from './context.js'

/** A long column is filled this many rows a statement, as many statements a turn as fit a slice (`formula-slices.ts`). */
const SLICE_ROWS = 64

const EMPTY: FormulaValue = { kind: 'empty' }

/** What a read of one node's built-in column records: an evaluation's walked nodes and the nodes whose properties it read (`Evaluating`). */
export interface WalkRecord {
  readonly placed: Set<string>
  readonly holders: Set<string>
}

/** What a change set names that the built-in columns hear. */
export interface BuiltInChanges {
  readonly places: readonly string[]
  readonly blocks: readonly string[]
}

/** What the fill of a long column asks of the keeper. */
export interface BuiltInHost {
  /** Counts the keeper's opens: a fill that goes on after another is let go. */
  generation(): number
  track(p: Promise<void>): void
  /** A column across `node`'s list landed: its readers worked out. */
  landed(ctx: Ctx, node: string): void
  /** The list the keeper keeps under a key now. */
  kept(node: string): KeptList | undefined
  /** How many stale rows are filled at once, here. */
  readonly thread: number
  readonly hash: RowHash
}

/** How rows of a list's built-in column are read: the keeper's hash, and for a list a row read for itself (D22) the evaluation that hears what the walks passed. */
export interface BuiltInFill {
  readonly hash: RowHash
  readonly record?: WalkRecord
}

/** A node's day as a read finds it: the date, empty under no day, `#REF!` for a node gone; the nodes the walk passed above the node, nearest first; the day it reached. */
interface DayRead {
  readonly value: FormulaValue
  readonly walked: readonly string[]
  readonly day: string | null
}

const GONE: DayRead = { value: FORMULA_ERRORS.trashed, walked: [], day: null }
const NO_PLACE: DayRead = { value: EMPTY, walked: [], day: null }

/** How a read names its nodes: by their ids, by the rowids of their placements (a node's rows), or of their blocks (a tag's carriers, a search's results, a graph list). */
type RowsBy = 'node' | 'placement' | 'block'

const ROW_NODE: Readonly<Record<RowsBy, string>> = {
  node: 'j.value',
  placement: '(SELECT block_id FROM placements WHERE rowid = j.value)',
  block: '(SELECT id FROM blocks WHERE rowid = j.value)',
}

/** Whether node `x` is a Calendar day: a row of a month of a year of the Calendar. */
const IS_DAY = (x: string): string =>
  'EXISTS (SELECT 1 FROM placements d JOIN placements m ON m.block_id = d.parent_id ' +
  `JOIN placements y ON y.block_id = m.parent_id AND y.parent_id = '${DAYS_BLOCK_ID}' WHERE d.block_id = ${x})`

/**
 * The walks above `@rows` in one statement, as the chains above a column's
 * rows are read (`formula-world.ts`, `CHAIN`): each node's step up, then the
 * walk above each parent once, however many nodes share it, each step the
 * first place, to the first Calendar day, to Root, to a node with no place
 * or to `@max` levels. Rows of kind 0 name a row's node, its parent and
 * whether it is live; rows of kind 1 a walk's nodes, the parent at depth 1,
 * a day with its heading.
 */
const daysSql = (by: RowsBy): string =>
  'WITH RECURSIVE ' +
  `r(k, node) AS (SELECT j.value, ${ROW_NODE[by]} FROM json_each(@rows) j), ` +
  `first(k, node, id) AS MATERIALIZED (SELECT r.k, r.node, (${STEP_UP('r.node')}) FROM r), ` +
  `up(start, id, depth) AS (SELECT DISTINCT id, id, 1 FROM first WHERE id IS NOT NULL UNION ALL SELECT up.start, (${STEP_UP('up.id')}), up.depth + 1 FROM up ` +
  `WHERE up.id IS NOT NULL AND up.id != @root AND up.depth < @max AND NOT ${IS_DAY('up.id')}) ` +
  'SELECT 0, first.k, first.node, first.id, EXISTS (SELECT 1 FROM blocks b WHERE b.id = first.node AND b.id NOT IN (SELECT block_id FROM trash)), NULL FROM first ' +
  `UNION ALL SELECT 1, up.start, NULL, up.id, up.depth, CASE WHEN ${IS_DAY('up.id')} THEN (SELECT b.content FROM blocks b WHERE b.id = up.id) END FROM up ORDER BY 1, 2, 5`

/** A row of the statement: its kind, a row's key or a walk's start, the row's node, its parent or the walk's node, whether it is live or the depth, a day's heading. */
type DayRow = [0 | 1, string | number, string | null, string | null, number, string | null]

/** The day each of `keys` sits in, in one statement. */
function readDays(db: Database, by: RowsBy, keys: ReadonlyArray<string | number>): Map<string | number, DayRead> {
  const rows = statement(db, daysSql(by), { raw: true }).all({
    rows: JSON.stringify(keys),
    root: ROOT_BLOCK_ID,
    max: ANCESTOR_LEVELS,
    library: LIBRARY_BLOCK_ID,
    favorites: FAVORITES_BLOCK_ID,
  }) as DayRow[]
  const walks = new Map<string, { walked: string[]; heading: string | null }>()
  for (const [kind, start, , id, , heading] of rows) {
    if (kind === 0 || id === null || id === ROOT_BLOCK_ID) continue
    let walk = walks.get(String(start))
    if (walk === undefined) walks.set(String(start), (walk = { walked: [], heading: null }))
    walk.walked.push(id)
    // The walk ends at a day, so the last node's heading says whether it reached one.
    walk.heading = heading
  }
  const above = new Map<string, DayRead>()
  const out = new Map<string | number, DayRead>()
  for (const [kind, key, node, parent, live] of rows) {
    if (kind !== 0) break
    if (node === null || live === 0) out.set(key, GONE)
    else if (parent === null) out.set(key, NO_PLACE)
    else {
      let read = above.get(parent)
      if (read === undefined) above.set(parent, (read = dayRead(walks.get(parent))))
      out.set(key, read)
    }
  }
  return out
}

/** A walk as a read gives it: the day's date when it reached one whose heading is a date. */
function dayRead(walk: { walked: string[]; heading: string | null } | undefined): DayRead {
  if (walk === undefined) return NO_PLACE
  const iso = walk.heading === null ? null : dayIso(walk.heading)
  return {
    value: iso === null ? EMPTY : { kind: 'date', day: iso },
    walked: walk.walked,
    day: walk.heading === null ? null : (walk.walked.at(-1) ?? null),
  }
}

/** The Calendar day `node` sits in (D17), read now in one statement, what the walk passed recorded on `record`. */
export function dayOf(ctx: Ctx, node: string, record: WalkRecord): FormulaValue {
  const read = readDays(ctx.db, 'node', [node]).get(node) ?? GONE
  record.holders.add(node)
  record.placed.add(node)
  for (const id of read.walked) record.placed.add(id)
  if (read.day !== null) record.holders.add(read.day)
  return read.value
}

/**
 * Rows of a list's `@day` column read in one statement: each row's day, the
 * hashes of what the walks passed and reached kept with the column. With a
 * record, the nodes passed above the rows and the days reached are the
 * evaluation's reads too, as one node's are (`dayOf`): the rows themselves a
 * change set reaches by the list they are in.
 */
function fillDays(db: Database, list: KeptList, column: FieldColumn, rows: readonly number[], { hash, record }: BuiltInFill): void {
  const rowids = rows.map((i) => list.rowids[i] ?? 0)
  const read = readDays(db, list.byBlock ? 'block' : 'placement', rowids)
  const seen = new Set<DayRead>()
  for (const [k, i] of rows.entries()) {
    const got = read.get(rowids[k] ?? 0) ?? GONE
    const cell: Cell = got.value.kind === 'empty' ? { kind: CELL_EMPTY } : { kind: CELL_VALUE, value: got.value }
    column.set(i, cell, null, 0)
    if (seen.has(got)) continue
    seen.add(got)
    for (const id of got.walked) {
      column.walked.add(hash(id))
      record?.placed.add(id)
    }
    if (got.day === null) continue
    column.reached.add(hash(got.day))
    record?.holders.add(got.day)
  }
}

/** What a change set makes stale of a list's `@day` column, by the hashes of what it names; whether anything is. */
function daysMoved(list: KeptList, column: FieldColumn, places: readonly number[], blocks: readonly number[]): boolean {
  if (places.some((h) => column.walked.has(h)) || blocks.some((h) => column.reached.has(h))) {
    column.allStale()
    column.walked.clear()
    column.reached.clear()
    return true
  }
  let any = false
  for (const h of places) {
    for (const i of list.rowsHashed(h)) {
      column.staleRow(i)
      any = true
    }
  }
  return any
}

/** A built-in column: one node's value, rows of a kept list's column of it, and what a change set makes stale of that column. */
interface BuiltIn {
  one(ctx: Ctx, node: string, record: WalkRecord): FormulaValue
  fill(db: Database, list: KeptList, column: FieldColumn, rows: readonly number[], how: BuiltInFill): void
  moved(list: KeptList, column: FieldColumn, places: readonly number[], blocks: readonly number[]): boolean
}

/** The built-in columns, by their reserved ids: FX7's join here. */
const BUILT_INS: ReadonlyMap<string, BuiltIn> = new Map([[FORMULA_BUILT_IN_FIELDS.day, { one: dayOf, fill: fillDays, moved: daysMoved }]])

/** One node's built-in column `def`, read now and recorded on `record`. */
export function builtInOf(ctx: Ctx, def: string, node: string, record: WalkRecord): FormulaValue {
  return BUILT_INS.get(def)?.one(ctx, node, record) ?? FORMULA_ERRORS.fieldGone
}

/** Rows of a list's built-in column read here, in one statement: the kept column's stale rows, or the whole column of a preview or of a list a row read for itself. */
export function fillBuiltIn(db: Database, list: KeptList, column: FieldColumn, rows: readonly number[], how: BuiltInFill): void {
  if (rows.length > 0) BUILT_INS.get(column.def)?.fill(db, list, column, rows, how)
}

/**
 * The built-in column `def` across a kept list (D23), made with every row
 * stale when the list holds none, its stale rows filled: here up to 5,000 of
 * them, and in 8 ms slices past that, the column out and the list's readers
 * pending until it lands.
 */
export function builtInColumn(host: BuiltInHost, ctx: Ctx, list: KeptList, def: string): FieldColumn {
  let column = list.columns.get(def)
  if (column === undefined) {
    column = new FieldColumn(def, true, list.length)
    list.columns.set(def, column)
  }
  if (column.out || column.stale === 0) return column
  if (column.stale <= host.thread) fillBuiltIn(ctx.db, list, column, column.staleRows(), host)
  else fillLater(host, ctx, list, column)
  return column
}

/** A long column filled in 8 ms slices; let go when the keeper opens again, or the list or the column is kept no more. */
function fillLater(host: BuiltInHost, ctx: Ctx, list: KeptList, column: FieldColumn): void {
  const generation = host.generation()
  column.out = true
  const done = new Promise<void>((resolve) => {
    const slice = () => {
      if (generation !== host.generation() || !ctx.db.open || host.kept(list.node) !== list || list.columns.get(column.def) !== column) {
        resolve()
        return
      }
      const time = new Slice()
      while (column.stale > 0 && time.fits()) fillBuiltIn(ctx.db, list, column, column.staleRows(SLICE_ROWS), host)
      if (column.stale > 0) {
        setImmediate(slice)
        return
      }
      column.out = false
      resolve()
      host.landed(ctx, list.node)
    }
    setImmediate(slice)
  })
  host.track(done)
}

/**
 * The built-in columns of the kept lists a change set reaches, their rows
 * stale, with no statement and no hash made when no list holds one: the
 * lists whose readers are stale.
 */
export function builtInsMoved(lists: Iterable<KeptList>, changes: BuiltInChanges, hash: RowHash): string[] {
  const out: string[] = []
  if (changes.places.length === 0 && changes.blocks.length === 0) return out
  let hashes: { places: number[]; blocks: number[] } | null = null
  for (const list of lists) {
    if (list.state !== 'ready' || list.columns.size === 0) continue
    for (const [def, builtIn] of BUILT_INS) {
      const column = list.columns.get(def)
      if (column === undefined) continue
      hashes ??= { places: changes.places.map(hash), blocks: changes.blocks.map(hash) }
      if (builtIn.moved(list, column, hashes.places, hashes.blocks) && !out.includes(list.node)) out.push(list.node)
    }
  }
  return out
}
