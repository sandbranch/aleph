// Every formula's value, kept in the main process as the change sets come
// (FX2, docs/plans/fx2-formula-rows.md 2.3 and 2.4).
//
// A formula reads what its evaluation reads: `IF`'s branch taken, the rows of
// the lists it read. No trigger can know that without evaluating, so the
// keeper holds it, built at each open from the formulas the index's kind
// finds (`readFormulas`). For each formula it holds its parse, its value (or
// pending), and what it read: the nodes whose value it read (its links, and
// the targets of the one-link rows it read through), the lists whose rows it
// read (a node's rows, `CHILDREN`, the list `ABOVE` reads in, a search node's
// results), and whether it read the clock. Reverse maps say who reads a node's
// value, who reads a list, who reads the clock.
//
// Each list read is kept as columns holding no id strings (`formula-columns.ts`):
// a row's identity, its own value as a kind in a byte and a number in a
// double, and a 32-bit hash of its block's id with the rows sorted by it. A
// binary search on the hash says at once whether a write names a row any
// formula reads, with no statement; the read of that row's cell confirms it
// by its identity, so two ids sharing a hash never mix their rows.
//
// `take` runs in the session's drain, after the kept searches: the formulas a
// change set changed or made, the rows it names read again in place, the
// lists it names read again (whole up to 500 rows; past that the rows it
// names placed by a binary search, and past 2,000 of them read whole, on the
// search thread past 5,000 rows), the readers of all of that marked stale,
// the stale set closed over the reverse maps, and each stale formula
// evaluated once. A formula met again while it is being evaluated is a
// cycle: each formula on the way shows `#REF!`, and so does every formula
// reading one. `take` gives the formulas whose values changed, which the
// change set names.
//
// The first build after an open runs as tasks, yielding every 8 ms; each formula is pending until its value lands, and the
// windows hear the global `formulas` at its end, or after a rebuild only what differs (`formula-rebuild.ts`).
// `formula-kept.test.ts` holds every kept value to a keeper built from scratch after each write of a walk.

import {
  FILE_FORMULA_OPTIONS,
  FORMULA_ERRORS,
  cellKeyParts,
  evaluateFormula,
  formulaOptionsOfNumbers,
  oneValue,
  parseFormula,
  type ChangeSet,
  type FormulaColumn,
  type FormulaItems,
  type FormulaList,
  type FormulaOptions,
  type FormulaPreview,
  type FormulaResult,
  type FormulaValue,
  type KeptFormula,
  type ParsedFormula,
  type SnapshotFormula,
  type SnapshotInline,
  nowDate,
} from '@aleph/shared'
import { numbersFromIndex, settingsFromIndex } from '../workspace-settings.js'
import { builtInColumn, builtInsMoved, type BuiltInHost } from './formula-built-ins.js'
import { CELL_FORMULA, type Cell } from './formula-cells.js'
import { CELL_STALE, rowHash, type ColumnCell, type FieldColumn, type KeptList, type RowHash } from './formula-columns.js'
import { readCells, readFormulas, readFormulasAmong, readRowBlock, type FormulaRead } from './formula-world.js'
import { CYCLE, EMPTY, Evaluating, Previewing, type KeeperReads, type Transient } from './formula-evaluating.js'
import { KeptFields, sameValue, todayIn, type DefState, type FieldChanges, type FieldWorld, type KeptF, type Reads } from './formula-fields.js'
import { ColumnWork, columnKey, columnKeyParts, isColumnKey, readFieldCells, type BuiltReads, type StoredReads } from './formula-field-columns.js'
import { KeptInline, type InlineRow } from './formula-inline.js'
import { ListResults, previewed } from './formula-list-results.js'
import { KeptLists, type FieldRows, type GraphRows, type Limits, type SearchRows, type TagRows, type WholeRows } from './formula-lists.js'
import { nodeFits, type NodeFit } from './formula-node-fits.js'
import { Pass } from './formula-pass.js'
import { Rebuilding } from './formula-rebuild.js'
import { ColumnView, sameEverywhere } from './formula-column-view.js'
import { Readers } from './formula-readers.js'
import { KeptAncestors } from './formula-ancestors.js'
import { readAcross, snapshotFormula } from './formula-snapshot-reads.js'
import { WriteHold } from './write-hold.js'
import type { Ctx, FieldsAcross } from './context.js'

/** A list read whole up to this length at a change: past it, the rows a change set names are placed alone. */
const WHOLE_LIST = 500
/** The rows a change set places in a long list at most: past them, the list is read whole. */
const MOVED_ROWS = 2_000
/** A whole read past this length goes to the search thread, where there is one. */
const THREAD_LIST = 5_000
/** The first build yields to the event loop between formulas once a slice has run this long, ms. */
const SLICE_MS = 8

/** What a change set names that the keeper reads; `formulaRows` and `formulaDefs` the drain's own (FX4 2.12: the properties). */
export type FormulaChanges = Pick<ChangeSet, 'results' | 'all'> & FieldChanges & { formulaRows?: readonly string[] }

export type { FieldRows, SearchRows, TagRows, WholeRows }

/** Formulas whose values changed outside a change set (a read that landed, the first build's end), or all of them. */
export type ValuesHeard = (ids: readonly string[] | 'all') => void

export type { NodeFit }

/** The open workspace's formulas, their values kept current. */
export class FormulaKeeper implements KeeperReads {
  private readonly formulas = new Map<string, KeptF>()
  /** The lists read, by their nodes (`formula-lists.ts`). */
  private readonly kept: KeptLists
  private readonly builtIns: BuiltInHost
  private readonly byValue = new Readers()
  private readonly byList = new Readers()
  private readonly byClock = new Set<string>()
  /** Who reads the nodes above them (#1576). */
  private readonly ancestors = new KeptAncestors()
  /** The properties read, and the cells of the properties set by a formula (FX4). */
  readonly fields = new KeptFields()
  /** The lists' computed property columns (FX4 2.13). */
  private readonly columns = new ColumnWork()
  /** A formula by its id, a cell by its key, or a list's computed column by its. */
  private readonly entry = (id: string): KeptF | undefined => this.formulas.get(id) ?? this.fields.cell(id) ?? this.columns.entry(id) ?? this.inline.cell(id)
  /** The cells of the nodes read by link, by id; null for one gone. */
  private readonly direct = new Map<string, Cell | null>()
  /** The cells of the formulas in sentences (FX5, `formula-inline.ts`). */
  private readonly inline = new KeptInline({ keeper: this, direct: this.direct, byValue: this.byValue, opened: () => this.opened })
  /** The formulas being evaluated, innermost last, and those found in a cycle among them. */
  private readonly stack: string[] = []
  private readonly inCycle = new Set<string>()
  /** What is kept of a list result, its items for a formula that links it, and a window's pages (FX6, `formula-list-results.ts`). */
  private readonly results = new ListResults(this, this.formulas, this.stack, this.inCycle, { direct: this.direct, byValue: this.byValue })
  private options: FormulaOptions = FILE_FORMULA_OPTIONS
  private todayIs = ''
  private zone: string | null = null
  private opened = false
  private generation = 0
  private readonly rebuilding = new Rebuilding()
  /** The first build's tasks, and the reads out on the thread, settled together. */
  private readonly out = new Set<Promise<void>>()
  private readonly gate = new WriteHold()
  private readonly searchRows: SearchRows | null
  private readonly heard: ValuesHeard
  private readonly limits: Limits
  private readonly hash: RowHash

  /**
   * `wholeRows`: where a long list is read whole, the search thread; without it, here. `searchRows`: a search node's results.
   * `heard`: the formulas whose values changed outside a change set. `limits`: the lengths a test lowers, so its lists take
   * the long path. `hash`: how a row's id is hashed, `rowHash`; a test gives a weaker one, so ids share hashes. `wholeRows`
   * hashes by the same (the search thread by `rowHash`), as do `tagRows`, `graphRows` and `fieldRows`, which read a tag's carriers, a
   * graph list (FX6) and a property's rows there.
   */
  constructor({
    wholeRows = null,
    tagRows = null,
    graphRows = null,
    fieldRows = null,
    searchRows = null,
    heard = () => {},
    limits = {},
    hash = rowHash,
  }: {
    wholeRows?: WholeRows | null
    tagRows?: TagRows | null
    graphRows?: GraphRows | null
    fieldRows?: FieldRows | null
    searchRows?: SearchRows | null
    heard?: ValuesHeard
    limits?: Partial<Limits>
    hash?: RowHash
  } = {}) {
    this.searchRows = searchRows
    this.heard = heard
    this.limits = { whole: WHOLE_LIST, moved: MOVED_ROWS, thread: THREAD_LIST, ...limits }
    this.hash = hash
    const host = {
      generation: () => this.generation,
      mark: () => this.options.decimalMark,
      zone: () => this.zone,
      gate: this.gate,
      track: (p: Promise<void>) => {
        this.track(p)
      },
      landed: (ctx: Ctx, node: string) => {
        this.landed(ctx, this.byList.of(node))
      },
    }
    this.kept = new KeptLists(host, { wholeRows, tagRows, graphRows, fieldRows, searchRows, limits: this.limits, hash })
    this.builtIns = { ...host, kept: (node) => this.kept.all.get(node), thread: this.limits.thread, hash }
  }

  /** No read starts on the search thread until a large write of your own ends (`WriteHold`). */
  hold(): void {
    this.gate.hold()
  }

  unhold(): void {
    this.gate.unhold()
  }

  /**
   * At an open: every formula found and pending, the workspace's marks and
   * today read, and the first build started as tasks. `now` is the clock a
   * test sets.
   */
  open(ctx: Ctx, now: Date = nowDate()): void {
    this.reset()
    const db = ctx.db
    const settings = settingsFromIndex(db)
    this.options = formulaOptionsOfNumbers(settings.numbers)
    this.zone = settings.timeZone
    this.todayIs = todayIn(now, this.zone)
    this.fields.open(db)
    for (const [id, content, placed] of readFormulas(db)) this.register(id, content, placed)
    this.opened = true
    if (this.formulas.size > 0) this.build(ctx)
  }

  /** Every value worked out again: the index built again, a rollback, a take landed; the windows hear what differs (`formula-rebuild.ts`). Opened again in a task, on the context `ctx` gives then. */
  rebuild(ctx: () => Ctx | null): void {
    this.rebuilding.begin(this.formulas)
    this.reset()
    const generation = this.generation
    const opening = new Promise<void>((resolve) => {
      setImmediate(() => {
        try {
          const now = ctx()
          if (generation === this.generation && now?.db.open === true) {
            this.open(now)
            if (this.formulas.size === 0) this.rebuilding.end(this.formulas, this.heard)
          }
        } finally {
          if (generation === this.generation && !this.opened) this.rebuilding.drop() // The index closed: the next open tells every value.
          resolve()
        }
      })
    })
    this.track(opening)
  }

  /** Nothing kept: the session closed, or a rebuild begins. */
  clear(): void {
    this.rebuilding.drop()
    this.reset()
  }

  /** Whether the numbers the index records differ from those the values were worked out by: then they are worked out again. */
  numbersChanged(ctx: Ctx): boolean {
    if (!this.opened) return false
    const next = formulaOptionsOfNumbers(numbersFromIndex(ctx.db))
    if (next.decimalMark === this.options.decimalMark && next.separator === this.options.separator) return false
    this.rebuilding.drop() // No window reads everything for this: they hear every value.
    this.open(ctx)
    return true
  }

  /** Every read and task out, settled: for tests and the perf run. */
  async settled(): Promise<void> {
    while (this.out.size > 0) await Promise.all([...this.out])
  }

  /** What the keeper holds, counted: for tests and the perf run, which hold a preview to keeping nothing. */
  sizes() {
    return {
      formulas: this.formulas.size,
      lists: this.kept.all.size,
      cells: this.direct.size,
      byValue: this.byValue.size,
      byList: this.byList.size,
      fieldCells: this.fields.count(),
      columns: this.columns.count(),
      inlineCells: this.inline.size(),
      ancestors: this.ancestors.size,
    }
  }

  /** What a change set changed: the formulas whose values it changed. */
  take(ctx: Ctx, changes: FormulaChanges): string[] {
    if (changes.all === true) {
      this.rebuild(() => ctx)
      return []
    }
    if (!this.opened) return []
    const rows = changes.formulaRows ?? []
    if (this.formulas.size === 0 && rows.length === 0 && this.fields.idle() && (changes.formulaDefs ?? []).length === 0 && this.inline.idle()) return []
    const pass = new Pass(this.entry)
    const now = rows.length > 0 ? this.takeFormulaRows(ctx, rows, pass) : new Map<string, FormulaRead>()
    const named = [...new Set([...changes.blocks, ...changes.places])]
    const { cells, again } = this.takeNamed(changes, named, pass)
    this.ancestors.take(changes, (id) => pass.mark(id))
    for (const f of this.inline.take(ctx.db, named, new Set(changes.places), (id) => pass.mark(id))) this.setReads(f, null)
    const defs = this.fields.take(ctx.db, changes, rows, now, (id) => pass.mark(id))
    this.columns.dropDefs(this.kept.all.values(), defs, (f) => {
      this.setReads(f, null)
    })
    for (const node of this.kept.take(ctx, { changes, named, again, cells })) this.listStale(node, pass)
    for (const node of builtInsMoved(this.kept.all.values(), changes, this.hash)) this.listStale(node, pass)
    for (const node of this.columns.graphStale(ctx.db, this.kept.all, changes, this.hash)) this.listStale(node, pass)
    return this.settle(ctx, pass)
  }

  /**
   * The blocks a change set names: their kept cells let go, their readers
   * stale, a formula placed elsewhere stale (ABOVE reads beside its place);
   * the rows a formula reads to read again, and the lists to read again (a
   * list's node trashed or restored, a list whose rows changed).
   */
  private takeNamed(changes: FormulaChanges, named: readonly string[], pass: Pass): { cells: string[]; again: Set<string> } {
    const blocks = new Set(changes.blocks)
    const places = new Set(changes.places)
    const cells: string[] = []
    const again = new Set<string>()
    for (const id of named) {
      this.direct.delete(id)
      this.readersStale(id, pass)
      if (places.has(id)) this.placedAgain(id, pass)
      if (this.kept.heldAnywhere(id)) cells.push(id)
      if (blocks.has(id) && this.kept.all.has(id)) again.add(id)
    }
    for (const node of changes.lists) {
      if (node === null) continue
      // A list read when asked and kept nowhere (a cell's CHILDREN): its readers stale at once.
      if (this.kept.all.has(node)) again.add(node)
      else this.listStale(node, pass)
    }
    return { cells, again }
  }

  /** A formula placed elsewhere, stale (ABOVE reads beside its place), its THIS read again (FX4 2.8): a value's holders changed with it. */
  private placedAgain(id: string, pass: Pass): void {
    const f = this.formulas.get(id)
    if (f !== undefined) {
      delete f.placed
      delete f.self
    }
    pass.mark(id)
  }

  /** The formulas made, changed, turned back, trashed or restored, read again; their readers stale. What the read found. */
  private takeFormulaRows(ctx: Ctx, rows: readonly string[], pass: Pass): Map<string, FormulaRead> {
    const now = readFormulasAmong(ctx.db, rows)
    for (const id of rows) {
      const read = now.get(id)
      const f = this.formulas.get(id)
      this.direct.delete(id)
      this.readersStale(id, pass)
      if (read === undefined) {
        if (f !== undefined) this.unregister(f)
      } else if (f === undefined) {
        this.register(id, read.content, read.placed)
        pass.mark(id)
      } else {
        if (f.content !== read.content) {
          f.content = read.content
          f.parsed = parseFormula(read.content, FILE_FORMULA_OPTIONS)
        }
        // Made a formula again, or written: its THIS read again too.
        this.placedAgain(id, pass)
        f.placed = read.placed
      }
    }
    return now
  }

  /** Who reads `id`'s value, and every list holding it as a formula row, stale. */
  private readersStale(id: string, pass: Pass): void {
    for (const r of this.byValue.of(id)) pass.mark(r)
    for (const list of this.kept.all.values()) if (list.formulaRows.has(id)) this.listStale(list.node, pass)
  }

  private listStale(node: string, pass: Pass): void {
    for (const r of this.byList.of(node)) pass.mark(r)
  }

  /** Local midnight: every formula that reads the clock worked out again; the formulas whose values changed. */
  midnight(ctx: Ctx, now: Date = nowDate()): string[] {
    if (!this.opened) return []
    this.todayIs = todayIn(now, this.zone)
    const pass = new Pass(this.entry)
    for (const id of this.byClock) pass.mark(id)
    return this.settle(ctx, pass)
  }

  /** A formula row's fact, as a row a list read brings carries it; undefined for a block that is no formula. */
  fact(id: string): KeptFormula | undefined {
    const f = this.entry(id)
    if (f === undefined) return undefined
    return f.value === null ? { pending: true } : { value: f.value }
  }

  /** Each id's value as a link to it yields it: a formula's kept result, or pending; any other node's own value. A formula in a sentence's by its key, its cell made when none is kept (FX5 2.15). */
  valuesOf(ctx: Ctx, ids: readonly string[]): Record<string, KeptFormula> {
    const { out, rest } = this.inline.valuesOf(ctx, ids)
    const asked = this.opened ? rest.filter((id) => this.entry(id) === undefined) : []
    // The keys' nodes' slots read together, a statement for each definition, and kept nowhere (FX4 step 7).
    this.fields.prefetch(ctx.db, asked, this.options.decimalMark, true)
    try {
      for (const id of rest) {
        const fact = this.fact(id)
        if (fact !== undefined || !this.opened) {
          out[id] = fact ?? { pending: true }
          continue
        }
        const parts = cellKeyParts(id)
        // A key reads the node's property, as `[@…]` would (FX4 2.14): a cell is kept from then on.
        const world = new Evaluating(this, ctx, parts?.holder ?? id, this.todayIs)
        if (parts !== null) world.slots = this.fields.batchOf(parts.holder)
        const value = parts === null ? world.value(id) : this.fields.asked(ctx.db, parts, world.field(parts.holder, parts.def))
        out[id] = world.pending ? { pending: true } : { value }
        // A cell no formula reads isn't kept.
        for (const read of world.values) if (!this.byValue.has(read)) this.direct.delete(read)
      }
    } finally {
      this.fields.endBatch()
    }
    this.rebuilding.answered(out)
    return out
  }

  /** The values of the formulas in rows' texts, by row and key, as a list's read gives them (FX5 2.15): none before an open. */
  inlineFacts(ctx: Ctx, rows: readonly InlineRow[]): Map<string, Record<string, KeptFormula>> {
    return this.inline.facts(ctx, rows)
  }

  /** Each node as the formula picker reads it (FX3 2.3, `formula-node-fits.ts`); null for a node gone. `values: false` works out no value. */
  cellsOf(ctx: Ctx, ids: readonly string[], options?: { values?: boolean }): Map<string, NodeFit | null> {
    const host = { keeper: this, direct: this.direct, byValue: this.byValue, valuesOf: (c: Ctx, of: readonly string[]) => this.valuesOf(c, of) }
    return nodeFits(host, ctx, ids, options)
  }

  /**
   * Every formula that reads `id`'s value, directly or through others (FX3
   * 2.4): by a link, or through a list it reads holding a formula that
   * reads it. A list read up to the reader's place (ABOVE) holds only the
   * formulas above the reader. The reverse maps walked, in memory: nothing
   * is evaluated or changed.
   */
  dependentsOf(id: string): Set<string> {
    const out = new Set<string>()
    // An array's iterator walks what is pushed onto it as it goes.
    const queue = [id]
    for (const read of queue) {
      for (const r of this.readersOf(read)) {
        if (out.has(r)) continue
        out.add(r)
        queue.push(r)
      }
    }
    return out
  }

  /** The formulas that read `id`'s value: by a link, or through a list holding it as a row they read. */
  private readersOf(id: string): string[] {
    const readers = [...this.byValue.of(id)]
    for (const list of this.kept.all.values()) {
      if (list.formulaRows.has(id)) for (const r of this.byList.of(list.node)) if (this.readsRow(r, list, id)) readers.push(r)
    }
    return readers
  }

  /** Whether `reader`, reading `list`, reads its formula row `row`: whole, or `row` above the reader's first row in it. */
  private readsRow(reader: string, list: KeptList, row: string): boolean {
    const reads = this.formulas.get(reader)?.reads
    if (reads === null || reads === undefined || reads.whole.has(list.node)) return true
    let rowAt = Infinity
    let readerAt = Infinity
    for (const [i, id] of list.formulaAt) {
      if (id === row) rowAt = Math.min(rowAt, i)
      if (id === reader) readerAt = Math.min(readerAt, i)
    }
    return rowAt < readerAt
  }

  /**
   * `body` worked out as if it were `self`'s formula, keeping nothing (FX3
   * 2.4): no list, no cell, no reader. A list it doesn't keep is read when
   * it has 5,000 rows or fewer, a kept one summed up to 100,000; past them,
   * too long. A search node's results it doesn't keep are asked of the kept
   * searches, then the body worked out again. `inline`: a formula in a sentence, which nothing reads, so no read of it is a cycle (FX5 2.16).
   */
  async preview(ctx: Ctx, self: string, body: string, inline = false): Promise<FormulaPreview> {
    const parsed = parseFormula(`=${body}`, FILE_FORMULA_OPTIONS)
    if (parsed === null || !this.opened) return { pending: true }
    const t = this.transient(new Set(inline ? [] : [self, ...this.dependentsOf(self)]))
    for (let round = 0; ; round++) {
      const world = new Previewing(this, ctx, self, this.todayIs, t)
      const value = previewed(evaluateFormula(parsed, world, this.options).value, inline, this.options.decimalMark)
      if (world.tooLong) return { tooLong: true }
      if (world.wanted.size === 0 || round > 0 || this.searchRows === null) return world.pending || world.wanted.size > 0 ? { pending: true } : { value }
      for (const node of world.wanted) {
        t.lists.delete(node)
        t.searched.set(node, (await this.searchRows(ctx, node)) ?? [])
      }
      if (!ctx.db.open) return { pending: true }
    }
  }

  /** What a preview reads, for it alone; `loops` read by it, a cycle. */
  private transient(loops: ReadonlySet<string>): Transient {
    return { options: this.options, hash: this.hash, nodes: new Map(), lists: new Map(), searched: new Map(), loops, cells: new Set() }
  }

  /** The workspace's decimal mark, as the keeper reads numbers. */
  decimalMark(): '.' | ',' {
    return this.options.decimalMark
  }

  /** A node's cell as the keeper holds it, read nowhere: a formula's, or one it keeps; undefined for one it doesn't hold. */
  keptCell(node: string): Cell | null | undefined {
    if (this.formulas.has(node)) return { kind: CELL_FORMULA }
    return this.direct.get(node)
  }

  /** The list of a node's rows the keeper keeps, read nowhere. */
  keptList(node: string): KeptList | undefined {
    return this.kept.all.get(node)
  }

  /** How many rows a kept list holds, when it is read: a search node's results among them. */
  keptLength(node: string): number | null {
    const list = this.kept.all.get(node)
    return list?.state === 'ready' ? list.length : null
  }

  /** The formulas in the named rows' texts as the snapshot carries them, each row's in its text's order (FX5 2.17). */
  readonly inlineSnapshotOf = (ctx: Ctx, ids: readonly string[]): Map<string, SnapshotInline[]> => this.inline.snapshotOf(ctx, ids, this.options)

  /** The named formulas' results as the snapshot carries them (2.10): those still pending are left out. */
  snapshotOf(ids: readonly string[]): Map<string, SnapshotFormula> {
    const out = new Map<string, SnapshotFormula>()
    for (const id of ids) {
      const f = this.formulas.get(id)
      if (f?.value === undefined || f.value === null) continue
      out.set(id, snapshotFormula(f.content, f.value, this.options))
    }
    return out
  }

  isFormula(node: string): boolean {
    return this.formulas.has(node)
  }

  /** A node's cell, read once and kept until a change set names it. */
  cell(ctx: Ctx, node: string): Cell | null {
    if (this.formulas.has(node)) return { kind: CELL_FORMULA }
    if (this.direct.has(node)) return this.direct.get(node) ?? null
    const cell = readCells(ctx.db, [node], this.options.decimalMark).get(node)?.cell ?? null
    this.direct.set(node, cell)
    return cell
  }

  /** A formula's result for a world reading it, a list's summary for a list (FX6, D20): evaluated first when stale; a cycle when it is on the way; pending travels. */
  resultFor(ctx: Ctx, id: string, world: { pending: boolean }): FormulaResult {
    const f = this.entry(id)
    if (f === undefined) return EMPTY
    if (this.stack.includes(id)) return this.cycleThrough(id)
    if (f.stale) this.evaluate(ctx, f)
    if (f.value === null) {
      world.pending = true
      return EMPTY
    }
    return f.value
  }

  /** The items of the list formula `id` for the formula `world` works out, which links it (FX6, D15). */
  readonly itemsFor = (ctx: Ctx, id: string, world: Evaluating): FormulaList | null => this.results.itemsFor(ctx, id, world, this.options)

  /** A page of the list formula `id`'s items, for a window (FX6, D20): pending before an open. */
  readItems(ctx: Ctx, id: string, from: number, count: number): FormulaItems {
    return this.opened ? this.results.readItems({ ctx, options: this.options, today: this.todayIs }, id, from, count) : { pending: true }
  }

  /** A cycle through `id`, on the stack: each formula from it on shows `#REF!`. */
  private cycleThrough(id: string): FormulaValue {
    for (let i = this.stack.indexOf(id); i < this.stack.length; i++) this.inCycle.add(this.stack[i] ?? '')
    return CYCLE
  }

  /** The list of `node`'s rows, kept, read now when no formula read it yet. */
  listFor(ctx: Ctx, node: string): KeptList {
    return this.kept.listFor(ctx, node)
  }

  /** The rows of a kept list that are `id`'s and no formula's (FX6, `KeptLists.rowsBeing`). */
  rowsBeing(ctx: Ctx, list: KeptList, id: string): readonly number[] {
    return this.kept.rowsBeing(ctx, list, id)
  }

  /** A node's property as a formula reads it (FX4 2.9), recorded on `world`. */
  fieldOf(ctx: Ctx, owner: string, def: string, world: FieldWorld): FormulaValue {
    return this.fields.read(ctx.db, owner, def, world, { mark: this.options.decimalMark, zone: this.zone })
  }

  /** A cell's result for a world reading it: made, kept and worked out when no cell is kept yet. */
  cellResult(ctx: Ctx, key: string, world: { pending: boolean }): FormulaValue {
    this.fields.ensureCell(ctx.db, key)
    return oneValue(this.resultFor(ctx, key, world))
  }

  /** The formula a cell's key works out, parsed; null for a definition with none. */
  columnOf(ctx: Ctx, key: string): ParsedFormula | null {
    const parts = cellKeyParts(key)
    return parts === null ? null : (this.fields.columnFor(ctx.db, parts.holder, parts.def)?.parsed ?? null)
  }

  /** A node's property worked out now, a cell kept used where there is one, nothing kept (FX4 2.16); `t` what the call's other reads read. */
  fieldNow(ctx: Ctx, holder: string, def: string, t = this.transient(new Set())): KeptFormula {
    if (!this.opened) return { pending: true }
    const world = new Previewing(this, ctx, holder, this.todayIs, t)
    world.slots = this.fields.batchOf(holder)
    const value = world.field(holder, def)
    return world.pending || world.tooLong || world.wanted.size > 0 ? { pending: true } : { value }
  }

  /** Nodes' properties `defs` worked out now as `fieldNow` does, a row a node, their slots read in one statement and kept nowhere (FX4 step 11: the picker's values, a snapshot's nodes no column holds). */
  fieldsNow(ctx: Ctx, holders: readonly string[], defs: readonly string[]): KeptFormula[][] {
    if (this.opened) this.fields.prefetchSlots(ctx.db, holders, defs, this.options.decimalMark)
    const t = this.transient(new Set())
    try {
      return holders.map((h) => defs.map((def) => this.fieldNow(ctx, h, def, t)))
    } finally {
      this.fields.endBatch()
    }
  }

  /** Properties set by a formula across the nodes that have them, from their tags' columns, which stay kept until the next call names others (the snapshot, `formula-snapshot-reads.ts`). */
  fieldsAcross(ctx: Ctx, defs: readonly string[], stop: () => boolean): Promise<FieldsAcross | null> {
    return readAcross(this, ctx, this.opened ? defs : [], stop)
  }

  /** `def`'s column across the carriers of `tag` worked out as far as it goes now; `out` while a read of the list or of a column of it, or the column's slices, are out. */
  columnAcross(ctx: Ctx, tag: string, def: string): { list: KeptList; out: boolean } {
    const list = this.kept.listFor(ctx, tag)
    const d = this.fields.def(ctx.db, def)
    const out = () => list.state === 'reading' || list.out || [...list.columns.values()].some((c) => c.out)
    if (!out() && list.state === 'ready' && d.live && d.column !== null) this.workOut(ctx, list, this.columns.of(list, def, true), d)
    return { list, out: out() }
  }

  /** The lists kept whoever reads them: the snapshot's, from one to the next. */
  holdLists(nodes: ReadonlySet<string>): void {
    this.kept.held = nodes
  }

  /** Settles when a read or a task that is out lands; null with none out. */
  next(): Promise<void> | null {
    return this.out.size === 0 ? null : Promise.race([...this.out])
  }

  /** The block of a kept list's row, by its index, in one statement: a preview's, which keeps no column. */
  rowBlock(ctx: Ctx, list: KeptList, i: number): string | null {
    return readRowBlock(ctx.db, list.byBlock, list.rowids[i] ?? 0)
  }

  /** A property of a kept list's row, from the list's column of it (FX4 2.13): read, or worked out, when stale; pending while it is out. */
  fieldAt(ctx: Ctx, list: KeptList, i: number, def: string, world: Evaluating): FormulaValue {
    world.defs.add(def)
    const d = this.fields.def(ctx.db, def)
    if (!d.live) return FORMULA_ERRORS.fieldGone
    const column = this.columns.of(list, def, d.setBy === 'formula')
    if (column.computed) {
      const key = columnKey(list.node, def)
      world.values.add(key)
      if (column.kinds[i] === CELL_STALE && this.stack.includes(key)) return this.cycleThrough(key)
      this.workOut(ctx, list, column, d)
    } else this.columns.refresh(ctx.db, list, column, d.setBy, this.storedReads(ctx))
    const got = column.out ? null : world.columnRow(list, column, i)
    if (got !== null) return got
    world.pending = true
    return EMPTY
  }

  /** A property across a kept list's rows before `upTo`, its column read or worked out once for them all (FX4 step 7); pending while it is out. */
  across(ctx: Ctx, list: KeptList, upTo: number, def: string, world: Evaluating): FormulaColumn {
    world.defs.add(def)
    const d = this.fields.def(ctx.db, def)
    if (!d.live) return sameEverywhere(upTo, FORMULA_ERRORS.fieldGone)
    const column = this.columns.of(list, def, d.setBy === 'formula')
    let cycle = false
    if (column.computed) {
      const key = columnKey(list.node, def)
      world.values.add(key)
      if (!this.stack.includes(key)) this.workOut(ctx, list, column, d)
      else if (column.stale > 0) cycle = this.cycleThrough(key) === CYCLE
    } else this.columns.refresh(ctx.db, list, column, d.setBy, this.storedReads(ctx))
    // Rows still out: the formula is pending, and its value is let go, so none is made a row.
    if (!cycle && (column.out || column.stale > 0)) {
      world.pending = true
      return sameEverywhere(upTo, EMPTY)
    }
    return new ColumnView(list, column, upTo, world.self, {
      byId: (id) => world.field(id, def),
      row: (i) => {
        const got = world.columnRow(list, column, i)
        if (got !== null) return got
        // A row still stale: a cycle while the column is being worked out, else pending.
        if (cycle) return CYCLE
        world.pending = true
        return EMPTY
      },
    })
  }

  /** A built-in column across a kept list (FX6, D23, `formula-built-ins.ts`), its stale rows filled here or in slices; its readers worked out when a long one lands. */
  builtIn(ctx: Ctx, list: KeptList, def: string): FieldColumn {
    return builtInColumn(this.builtIns, ctx, list, def)
  }

  /** A stored column's rows read from their value blocks, in one statement: a formula asked a value the column holds none of (FX4 step 7). */
  fieldCells(ctx: Ctx, list: KeptList, column: FieldColumn, rows: readonly number[]): ColumnCell[] {
    const d = this.fields.def(ctx.db, column.def)
    const rowids = rows.map((i) => list.rowids[i] ?? 0)
    return readFieldCells(ctx.db, {
      byBlock: list.byBlock,
      rowids,
      def: column.def,
      setBy: d.live ? d.setBy : null,
      mark: this.options.decimalMark,
      zone: this.zone,
    })
  }

  /** How a stored column is read: the lists' reads, with each definition's Set by. */
  private storedReads(ctx: Ctx): StoredReads {
    return this.kept.storedReads(ctx, (def) => {
      const d = this.fields.def(ctx.db, def)
      return d.live ? d.setBy : undefined
    })
  }

  /** A computed column's stale rows worked out: here, or in 8 ms slices past 500 of them. A column marked stale works out every row. */
  private workOut(ctx: Ctx, list: KeptList, column: FieldColumn, d: DefState): void {
    const f = this.columns.entryOf(columnKey(list.node, column.def))
    if (f.stale) {
      column.allStale()
      f.stale = false
      this.columns.renew(f.id)
    }
    if (column.out || column.stale === 0) return
    if (column.stale > this.limits.whole && !list.now) this.workLater(ctx, list, column, d)
    else this.workRows(ctx, { list, column, d }, column.staleRows())
  }

  /**
   * Rows of a computed column worked out with its key on the stack: a cycle
   * through it gives them `#REF!`. Worked out in slices, the formulas waiting
   * on the column go on the stack beneath it, as they stand there when it is
   * worked out in one go: a row reading one of them is a cycle too.
   */
  private workRows(ctx: Ctx, at: { list: KeptList; column: FieldColumn; d: DefState }, rows: readonly number[], waiting: readonly string[] = []): void {
    const { list, column, d } = at
    const key = columnKey(list.node, column.def)
    this.stack.push(...waiting, key)
    let reads: BuiltReads
    try {
      reads = this.columns.build({ keeper: this, ctx, today: this.todayIs, options: this.options, hash: this.hash }, list, column, d.column, rows)
    } finally {
      this.stack.length -= waiting.length + 1
      // Those waiting are not being worked out: a cycle found through them is the column's.
      for (const id of waiting) this.inCycle.delete(id)
    }
    if (this.inCycle.delete(key)) this.columns.cycle(column, rows)
    const f = this.columns.entryOf(key)
    if (f.reads === reads.union) this.index(f.id, reads.added, true)
    else this.setReads(f, reads.union)
  }

  /** A long computed column worked out in 8 ms slices, its readers pending meanwhile and worked out once it lands. */
  private workLater(ctx: Ctx, list: KeptList, column: FieldColumn, d: DefState): void {
    const generation = this.generation
    const key = columnKey(list.node, column.def)
    column.out = true
    let worked = false
    const done = new Promise<void>((resolve) => {
      const slice = () => {
        if (generation !== this.generation || !ctx.db.open || this.kept.all.get(list.node) !== list || list.columns.get(column.def) !== column) {
          resolve()
          return
        }
        const start = performance.now()
        column.out = false
        let stuck = false
        const waiting = this.waitingOn(key)
        while (column.stale > 0 && !stuck && performance.now() - start <= SLICE_MS) {
          const before = column.stale
          this.workRows(ctx, { list, column, d }, column.staleRows(64), waiting)
          worked ||= column.stale < before
          // Rows whose reads are out stay stale: they are worked out again when those land.
          stuck = column.stale === before
        }
        if (column.stale > 0 && !stuck) {
          column.out = true
          setImmediate(slice)
          return
        }
        resolve()
        if (worked) this.landed(ctx, this.byValue.of(key), key)
      }
      setImmediate(slice)
    })
    this.track(done)
  }

  /** The formulas that read a column's value, and those that read them, and so on: what waits on it while it is out. */
  private waitingOn(key: string): string[] {
    const pass = new Pass(this.entry)
    for (const r of this.byValue.of(key)) pass.mark(r)
    this.close(pass)
    pass.stale.delete(key)
    return [...pass.stale]
  }

  /**
   * What landed outside a change set: `readers` worked out, and the windows
   * told of the values it changed. A column landing (`own`) is not worked out
   * again by its own readers: one that reads it back is a cycle its rows hold.
   */
  private landed(ctx: Ctx, readers: Iterable<string>, own?: string): void {
    const pass = new Pass(this.entry)
    for (const r of readers) pass.mark(r)
    const changed = this.settle(ctx, pass, own)
    if (changed.length > 0) this.heard(changed)
  }

  // --- the work -------------------------------------------------------------------

  private reset(): void {
    this.generation++
    this.opened = false
    this.formulas.clear()
    this.kept.clear()
    this.byValue.clear()
    this.byList.clear()
    this.byClock.clear()
    this.ancestors.clear()
    this.direct.clear()
    this.fields.reset()
    this.columns.reset()
    this.inline.reset()
    this.inCycle.clear()
    this.stack.length = 0
  }

  private register(id: string, content: string, placed: boolean): void {
    this.formulas.set(id, { id, content, parsed: parseFormula(content, FILE_FORMULA_OPTIONS), value: null, stale: true, reads: null, placed })
  }

  private unregister(f: KeptF): void {
    this.setReads(f, null)
    this.formulas.delete(f.id)
  }

  /** The stale set closed over who reads what, each evaluated once (a column landing, `own`, left as it landed); the formulas whose values changed. */
  private settle(ctx: Ctx, pass: Pass, own?: string): string[] {
    this.close(pass)
    for (const id of pass.stale) {
      const f = this.entry(id)
      if (f !== undefined && id !== own) f.stale = true
    }
    // The cells' nodes' slots read together, a statement for each definition (FX4 step 7).
    this.fields.prefetch(ctx.db, pass.stale, this.options.decimalMark)
    try {
      for (const id of pass.stale) {
        const f = this.entry(id)
        if (f?.stale === true) this.evaluate(ctx, f)
      }
    } finally {
      this.fields.endBatch()
    }
    this.dropUnread()
    const changed = new Set<string>()
    for (const id of pass.stale) {
      const f = this.entry(id)
      if (f === undefined || sameValue(pass.before.get(id) ?? null, f.value)) continue
      changed.add(id)
      // A formula value's holders show it too (FX4 2.14).
      for (const key of f.holders ?? []) changed.add(key)
    }
    this.fields.dropOrphans((f) => {
      this.setReads(f, null)
    })
    return [...changed]
  }

  /** Everything that reads a stale formula's value, or a list holding it, marked stale too, and so on. */
  private close(pass: Pass): void {
    // An array's iterator walks what is pushed onto it as it goes.
    const queue = [...pass.stale]
    for (const id of queue) {
      const readers = [...this.byValue.of(id)]
      for (const list of this.kept.all.values()) if (list.formulaRows.has(id)) readers.push(...this.byList.of(list.node))
      for (const r of readers) if (pass.mark(r)) queue.push(r)
    }
  }

  private evaluate(ctx: Ctx, f: KeptF): void {
    if (isColumnKey(f.id)) {
      this.columnStale(f)
      return
    }
    this.stack.push(f.id)
    const world = new Evaluating(this, ctx, this.fields.selfOf(ctx.db, f), this.todayIs)
    world.slots = this.fields.slotsOf(ctx.db, f, this.options.decimalMark)
    world.ownRows = world.slots !== null
    if (world.ownRows) world.rowsRead = (node) => this.fields.rowsOf(ctx.db, node, this.options.decimalMark)
    let value: FormulaResult = FORMULA_ERRORS.parse
    let clock = false
    let values: Iterable<string> = []
    try {
      const gate = this.fields.gate(ctx.db, f, world)
      if (gate !== undefined) value = gate
      else if (f.parsed !== null) {
        const ran = evaluateFormula(f.parsed, world, this.options)
        value = this.results.kept(ctx, f, world, ran)
        clock = ran.reads.clock
        values = ran.reads.values
      }
    } finally {
      this.stack.pop()
    }
    if (this.inCycle.delete(f.id)) value = CYCLE
    f.value = world.pending ? null : value
    f.stale = false
    this.setReads(f, world.readsOf(values, clock))
  }

  private setReads(f: KeptF, reads: Reads | null): void {
    if (f.reads !== null) this.index(f.id, f.reads, false)
    f.reads = reads
    if (reads !== null) this.index(f.id, reads, true)
  }

  /** `id`'s reads indexed in the reverse maps, or let go with `add` false: a column's batch of rows adds its own alone. */
  private index(id: string, reads: Reads, add: boolean): void {
    const keep = add ? 'add' : 'remove'
    for (const node of reads.values) this.byValue[keep](node, id)
    for (const node of reads.lists) this.byList[keep](node, id)
    if (reads.clock) this.byClock[add ? 'add' : 'delete'](id)
    if (reads.ancestry !== undefined) this.ancestors.index(id, reads.ancestry, add)
    this.fields.index(id, reads, add)
  }

  /** A list's computed column marked stale: every row worked out again when it is next read, its reads replaced as they are. */
  private columnStale(f: KeptF): void {
    const parts = columnKeyParts(f.id)
    if (parts !== null) this.kept.all.get(parts.list)?.columns.get(parts.def)?.allStale()
    f.stale = false
    this.columns.renew(f.id)
  }

  /** The lists no formula reads any more, let go, and the columns' entries no list holds. */
  private dropUnread(): void {
    for (const [node, list] of this.kept.all) {
      if (this.byList.has(node) || this.kept.held.has(node)) continue
      list.set(null)
      this.kept.all.delete(node)
    }
    this.columns.dropUnheld(this.kept.all, (f) => {
      this.setReads(f, null)
    })
  }

  /** The first build: each pending formula evaluated, a slice of 8 ms at a time. */
  private build(ctx: Ctx): void {
    const generation = this.generation
    const done = new Promise<void>((resolve) => {
      const slice = () => {
        if (generation !== this.generation || !ctx.db.open) {
          resolve()
          return
        }
        const start = performance.now()
        for (const f of this.formulas.values()) {
          if (!f.stale) continue
          this.evaluate(ctx, f)
          if (performance.now() - start > SLICE_MS) {
            setImmediate(slice)
            return
          }
        }
        this.dropUnread()
        resolve()
        this.rebuilding.end(this.formulas, this.heard)
      }
      setImmediate(slice)
    })
    this.track(done)
  }

  private track(p: Promise<void>): void {
    this.out.add(p)
    void p.finally(() => this.out.delete(p))
  }
}

/**
 * Each id's value as a link to it yields it (`read_formula_values`): a
 * formula's kept result or pending, any other node's own value. Nothing
 * with no keeper, as in a past version.
 */
export function readFormulaValues(ctx: Ctx, ids: readonly string[]): Record<string, KeptFormula> {
  return ctx.formulas?.valuesOf(ctx, ids) ?? {}
}

/** Items `from` to `from + count` of a list formula (`read_formula_items`, FX6 D20): none with no keeper, as in a past version. */
export function readFormulaItems(ctx: Ctx, id: string, from: number, count: number): FormulaItems {
  return ctx.formulas?.readItems(ctx, id, from, count) ?? { of: 'values', total: 0, values: [] }
}
