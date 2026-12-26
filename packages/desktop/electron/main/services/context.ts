// Shared service context and row mappers.
//
// Services hold ALL local business logic (rule §1/§2). The IPC layer is
// routing only — it destructures arguments and calls a service function.

import type { Database } from 'better-sqlite3'
import type {
  BuiltPlace,
  FormulaWhy,
  ActivityReport,
  Block,
  BlockKind,
  BlockView,
  CalendarDay,
  ContentKind,
  FormulaFitNode,
  FormulaItems,
  FormulaPreview,
  FormulaValue,
  GraphLineFilter,
  GraphLinesWhole,
  HistoryWriter,
  KeptFormula,
  LongWriteKind,
  OpenedVersion,
  Placement,
  RankInput,
  SearchQuery,
  SemanticHit,
  SemanticStatus,
  SnapshotFormula,
  SnapshotInline,
  ViewGroup,
  WorkspaceDevices,
} from '@aleph/shared'
import { readNames } from './names.js'
import type { RelatedFrame } from './related-frame.js'

/**
 * What every service function needs: the database, and a way to tell the
 * background flusher the org file is stale.
 *
 * `requestOrgSync` is the port of `OrgSyncTx.try_send(())`. It must stay
 * non-blocking — the whole point of the debounced flusher is that a write
 * command returns as soon as SQLite is updated, keeping file I/O off the
 * keystroke path.
 */
export interface Ctx {
  db: Database
  requestOrgSync: () => void
  /**
   * The open workspace's write line (EA15b part 3, `write-line.ts`): a large
   * write of your own runs through it in slices, and every other call waits
   * its turn behind it. Absent in tests and in a past version, where every
   * write runs in one go.
   */
  line?: WriteLinePort
  /** The open workspace's semantic index; absent in tests and without a model. */
  semantic?: SemanticPort
  /**
   * The open workspace's search results, kept current as the writes come
   * (EA8, `search-kept.ts`); absent in tests and in a past version, where a
   * search runs its query whole.
   */
  searches?: SearchesPort
  /**
   * The open workspace's long sorted lists and the Library's orphans, kept
   * as the writes come (EA10, `list-kept.ts`); absent in tests and in a
   * past version, where a read sorts its list whole.
   */
  lists?: ListsPort
  /**
   * The open workspace's nodes many values name, their holders kept in
   * References' order as the writes come (EA15b part 9, `holders-kept.ts`);
   * absent in tests and in a past version, where a read reads them whole.
   */
  holders?: HoldersPort
  /**
   * The open workspace's pages whose names many rows say, their Unlinked
   * mentions kept in their order as the writes come (EA15b part 10,
   * `unlinked-kept.ts`); absent in tests and in a past version, where a
   * read reads them whole.
   */
  unlinked?: UnlinkedPort
  /**
   * The open workspace's long pages, what Related reads of each one's
   * subtree kept as the writes come (`related-frame.ts`, backlog #1976);
   * absent in tests and in a past version, where Related reads it whole.
   */
  related?: RelatedPort
  /**
   * The open workspace's Calendar days, kept in date order as the writes come
   * (`days-kept.ts`, E110); absent in tests and in a past version, where a read
   * reads them whole.
   */
  days?: { list(db: Database): Promise<CalendarDay[]> }
  /**
   * The Graph's lines read whole on the search thread, null when it can't
   * (`graph-lines.ts`); absent in tests and in a past version, where the
   * asker reads them itself.
   */
  graphLines?: (filter: GraphLineFilter) => Promise<GraphLinesWhole | null>
  /**
   * The open workspace's filtered lists, the rows each shows kept as the
   * writes come (`list-filter.ts`, docs/plans/view-filter.md); absent in
   * tests that read no filtered list.
   */
  filters?: FiltersPort
  /**
   * The open workspace's formulas, their values kept as the writes come
   * (`formula-kept.ts`, FX2); absent in tests that read no formula and in a
   * past version, where a formula row carries no value.
   */
  formulas?: FormulasPort
  /**
   * The app a connection you turned on writes for (the MCP, the API): a row
   * it makes says so, and its edit of yours marks it until your next
   * (docs/plans/mcp-and-api.md, F6). Absent for your own writes.
   */
  actor?: string
  /** The open workspace's key, which a copy of rows stamps on its payload. */
  workspace?: string
  /** The open workspace's activity log; absent in tests. */
  activity?: ActivityPort
  /**
   * The workspace's folder in app data, beside its index: what is the
   * workspace's and no part of the file (the sidebar's settings). Absent in
   * tests.
   */
  indexDir?: string
  /**
   * The workspace's folder: what is the workspace's beside its files, in
   * `.aleph/` (the Library's view, EA12c). Absent in tests.
   */
  folder?: string
  /**
   * This computer among the workspace's devices (EA13b, docs/plans/ea13-devices-in-sync.md,
   * §5): its name, and who last changed a row's text from another device,
   * and when, as the takes heard it. Absent in tests and without a document.
   */
  devices?: DevicesView
    /** The open workspace's history (H1, docs/plans/history.md); absent without git. */
  history?: HistoryPort
  /** The versions a node's history has open for reading (H2). */
  versions?: VersionsPort
  /**
   * The index is a past version's copy (H2): Aleph's upkeep runs on it, but
   * a day is found, never made, so a page can't exist there alone.
   */
  pastVersion?: true
  /**
   * You left a row: what you wrote becomes a version, at the save it waits
   * for, or now when nothing waits (docs/plans/history.md, When it commits).
   */
  cutVersion?: () => void
  /**
   * History is opening: a save still waiting goes now, and what the saves
   * wrote becomes a version, so the newest version is the page as you left it.
   */
  settleVersion?: () => Promise<void>
}

/** This computer among the workspace's devices, as a service reads it. */
interface DevicesView {
  name: string
  /** The device whose take last changed `id`'s text, and when that edit was made; null when none did lately. */
  textFrom(id: string): { by: string; at: number } | null
  /** Every device that shares the workspace, this computer first (EA13c). */
  list(): WorkspaceDevices
}

// --- the open workspace's parts, as a service asks them ----------------------
//
// Each part `Ctx` may carry is typed here by what services ask of it, and the
// class that fills the field implements that (`implements SearchesPort`, …).
// So this file imports nothing from services/ or history/ but the leaf
// names.ts, and a module that imports it joins no import loop through it
// (docs/plans/open-services-loop.md, Cut A). A call that needs a method a port
// lacks fails the type check, and the port gains it.

/** The write line (`write-line.ts`). */
export interface WriteLinePort {
  /** `go` now when the line is free, else after the large write ahead of it. */
  turn<T>(go: () => T): T | Promise<Awaited<T>>
  /** A large write of your own, run in slices. */
  long<T>(db: Database, steps: WriteSteps<T>, asCaller: <R>(fn: () => R) => R): Promise<T>
  /** Whether a call made now would wait: a large write runs or waits to start, the line is held for a reload's turns, or calls wait behind one. */
  readonly busy: boolean
  /** A large write's cancel, asked for: true when the write takes it. */
  cancel(id: number): boolean
  finish(): void
}

/**
 * A write as steps. Each `yield` is a place it may pause, and gives how
 * many of `total` are done; the generator's return is the call's answer. A
 * step never yields with a statement's iterator open, and reads nothing
 * through another connection.
 */
export interface WriteSteps<T> {
  kind: LongWriteKind
  total: number
  steps: Generator<number, T, void>
  /** A write that goes on under a line already held (`WriteLine.reserve`) takes its id. */
  id?: number
}

/** Search by meaning (`semantic-search.ts`). */
export interface SemanticPort {
  /** The blocks nearest `query` in meaning; `within` keeps the search to those blocks. */
  search(query: string, limit: number, within?: readonly string[]): Promise<SemanticHit[]>
  /**
   * A search node's clause by meaning: what `search` answers, kept by the
   * worker, which names the clause's text when a pass changes it (EA9).
   */
  pool(query: string, limit: number): Promise<SemanticHit[]>
  /** The blocks nearest a page's rank vector (RB1): its own and its descendants', a level a list. */
  related(blockId: string, levels: string[][], decay: number, limit: number): Promise<SemanticHit[]>
  /**
   * Each row block's cosine with each column block by their rank vectors
   * (TQ2): `scores[r * cols.length + c]`, NaN where either has no vector.
   */
  similarity(rows: RankInput[], cols: RankInput[], decay: number): Promise<Float32Array>
  status(): Promise<SemanticStatus>
}

/** The search results kept (`search-kept.ts`). */
export interface SearchesPort {
  ids(ctx: Ctx, nodeId: string, query: SearchQuery): Promise<string[] | null>
  /** Local midnight: a query that reads the clock runs whole at its next ask; the nodes it names. */
  midnight(): string[]
  /** How many results the node's query holds now, read in memory; null when they aren't held (FX3, the formula picker's count). */
  heldCount(nodeId: string): number | null
}

/** The formulas' values kept (`formula-kept.ts`, FX2). */
interface FormulasPort {
  /** A formula row's value or pending; undefined for a block that is no formula. */
  fact(id: string): KeptFormula | undefined
  /** Each id's value as a link to it yields it. */
  valuesOf(ctx: Ctx, ids: readonly string[]): Record<string, KeptFormula>
  /** A page of a list formula's items, the formula worked out again past its first page (FX6). */
  readItems(ctx: Ctx, id: string, from: number, count: number): FormulaItems
  isFormula(node: string): boolean
  /** The named formulas' results as shown at rest; those still pending are left out. */
  snapshotOf(ids: readonly string[]): Map<string, SnapshotFormula>
  /** Each node as the formula picker's fit rule reads it, with its value as a link yields it; null for one gone (FX3). */
  cellsOf(ctx: Ctx, ids: readonly string[], options?: { values?: boolean }): Map<string, { readonly fit: FormulaFitNode; readonly value: KeptFormula } | null>
  /** Every formula that reads the node, directly or through others (FX3). */
  dependentsOf(id: string): ReadonlySet<string>
  /** A formula body worked out as the node's, keeping nothing (FX3); `inline` for a formula in the node's text (FX5). */
  preview(ctx: Ctx, self: string, body: string, inline?: boolean): Promise<FormulaPreview>
  /** The formulas in the named rows' texts as shown at rest, each row's in its text's order; one still pending holds neither value nor error (FX5). */
  inlineSnapshotOf(ctx: Ctx, ids: readonly string[]): Map<string, SnapshotInline[]>
  /** The values of the formulas in rows' texts, by row and key, their cells kept (FX5). */
  inlineFacts(ctx: Ctx, rows: ReadonlyArray<{ readonly id: string; readonly content: string }>): Map<string, Record<string, KeptFormula>>
  /** How many rows a kept list holds, when it is read; null otherwise. */
  keptLength(node: string): number | null
  /** The workspace's decimal mark, as the keeper reads numbers. */
  decimalMark(): '.' | ','
  /** A node's property as a formula reads it, worked out without keeping where no cell is kept (FX4). */
  fieldNow(ctx: Ctx, holder: string, def: string): KeptFormula
  /** Nodes' properties worked out now, a row a node, their slots read together, nothing kept (FX4: the picker's values, a snapshot's nodes no column holds). */
  fieldsNow(ctx: Ctx, holders: readonly string[], defs: readonly string[]): KeptFormula[][]
  /** Properties set by a formula as the columns across their tags' carriers hold them, read and worked out first where they are not yet, and kept until the next call names others (FX4, the snapshot). Null when `stop` ends the run. */
  fieldsAcross(ctx: Ctx, defs: readonly string[], stop: () => boolean): Promise<FieldsAcross | null>
}

/** Properties set by a formula as the keeper's columns across their tags' carriers hold them (`formula-snapshot-reads.ts`). */
export interface FieldsAcross {
  /** The values of `def` for nodes named by their blocks' rowids, read from the columns as they stand now; undefined for a node no column holds a value of. */
  at(def: string, rowids: ArrayLike<number>): Array<FormulaValue | undefined>
}

/** The long sorted lists and the Library's orphans kept (`list-kept.ts`). */
export interface ListsPort {
  ready(ctx: Ctx, parentId: string, view: BlockView, orphansOnly: boolean): Promise<boolean>
  kept(ctx: Ctx, parentId: string, view: BlockView, orphansOnly: boolean, shows?: (block: string) => boolean): KeptOrder | null
  orphans(ctx: Ctx): ReadonlySet<string>
}

/** A kept order as a window reads it, synchronously, as it is now. */
export interface KeptOrder {
  length: number
  /** A row's index, by its placement or by its block's first row; -1 when it isn't in the list. */
  indexOf(id: string, byBlock: boolean): number
  /** The rows from `start`, `count` of them at most: each one's placement, its group, and whether it heads it. */
  window(start: number, count: number): Array<{ placement: string; group: ViewGroup | null; headed: boolean }>
  /** Where the group holding the row at `index` starts: what a numbered window counts from. */
  groupStart(index: number): number
  /** The blocks of the rows from `start` to `end`, in the order kept. */
  blocks(start: number, end: number): string[]
}

/** The holders of nodes many values name, kept (`holders-kept.ts`). */
export interface HoldersPort {
  ready(ctx: Ctx, nodeId: string): Promise<boolean>
  keptOf(nodeId: string): readonly HolderEntry[] | null
}

/** One value holding a node, as References lists it. */
export interface HolderEntry {
  /** The field's name, as its holder's row keeps it. */
  key: string
  propertyId: string | null
  holder: string
  /** The value's id. */
  value: string
  /** The holder's last edit. */
  at: number
  /** The value names the node itself; false for a value that mentions it beside other words, and for a Date value covering a day. */
  direct: boolean
  /** The section its field lists the holder under, for a direct value; null where it stays in References. */
  section: string | null
}

/** The Unlinked mentions of pages many rows name, kept (`unlinked-kept.ts`). */
export interface UnlinkedPort {
  ready(ctx: Ctx, pageId: string): Promise<boolean>
  placesOf(pageId: string): readonly string[] | null
}

/** The long pages' frames for Related, kept by change (`related-frame.ts`). */
interface RelatedPort {
  read(db: Database, page: string, depth: number): RelatedFrame
}

/** The filtered lists, the rows each shows kept (`list-filter.ts`). */
export interface FiltersPort {
  readonly library: LibraryFilterPort
  get(list: string): KeptFilterView | null
  ready(ctx: Ctx, list: string): Promise<KeptFilterView | null>
  hold(ctx: Ctx, list: string, row: string | null): Array<string | null>
}

/** A filtered list as its readers take it. */
interface KeptFilterView {
  /** Every row under the list, by its id. */
  readonly rows: ReadonlyMap<string, { readonly block: string }>
  /** The rows the query matches. */
  readonly matchedRows: number
  /** Each list's shown rows, by its block. */
  readonly shownIn: ReadonlyMap<string, string[]>
}

/** The Library's filter (`library-filter.ts`). */
export interface LibraryFilterPort {
  get(): { readonly matched: ReadonlySet<string> } | null
  shows(block: string): boolean
  shownIds(): string[]
}

/** The activity log (`activity-log.ts`). */
export interface ActivityPort {
  /** An event the renderer reports. */
  report(report: ActivityReport): void
  /**
   * Before an IPC call: for a write, what logs it once the call returns; null
   * for a read. `index` is the workspace's index, read for a placement the
   * call may move or remove.
   */
  beforeCall(index: Database, channel: string, args: Record<string, unknown>): ((result: unknown) => void) | null
  /** The window gained or lost focus. */
  windowFocus(focused: boolean): void
  /** The system's idle time, in seconds, read while the window has focus. */
  idleSample(seconds: number): void
  /** The screen locked or unlocked, the machine slept or woke. */
  system(what: 'lock' | 'unlock' | 'suspend' | 'resume'): void
  /** A window's page process ended, and the window loaded its page again or stopped on the plain page (`page-ends.ts`). */
  pageGone(gone: { window: string; reason: string; exitCode: number; answer: 'reload' | 'stop' }): void
  isRecording(): boolean
  setRecording(on: boolean): void
  /**
   * The views' nodes, the latest first, up to `limit`, with ids below
   * `beforeId` when given: what Recent reads.
   */
  recentViews(limit: number, beforeId?: number): Array<{ id: number; block: string }>
  /**
   * Each page open between `from` and `to`, with the days of `zone` it was
   * open and for how long, idle time out: what the weekly review reads.
   */
  visits(from: number, to: number, zone: string): PageVisits[]
  /** Ends what is open, records the close, and closes the file. */
  close(): void
}

/** A page's time open, by day (`activity-visits.ts`). */
export interface PageVisits {
  page: string
  days: Array<{ day: string; ms: number }>
}

/** The workspace's history (`history/workspace-history.ts`). */
export interface HistoryPort {
  versionsOf(blockId: string): Promise<HistoryEntry[]>
  /** Commit what the saves wrote, in the background. */
  commitPending(): void
  /** Wait for the commits asked for so far. */
  settled(): Promise<void>
}

/** A version, as the log reads it back. */
export interface HistoryEntry {
  commit: string
  /** When it was committed, in ms. */
  at: number
  writer: HistoryWriter
  /** Blocks whose own lines or child list changed; null for the first version. */
  blocks: string[] | null
  /** Pages above them. */
  pages: string[]
}

/** The versions open for reading (`history/version-indexes.ts`). */
export interface VersionsPort {
  /** A context on the version `scope` names. */
  ctx(scope: string): Ctx
  openVersion(commit: string, blockId: string): Promise<OpenedVersion>
  cleanDb(scope: string): Database
  closeAll(): void
}

// --- row shapes as SQLite returns them -------------------------------------

export interface BlockRow {
  id: string
  content: string
  type: string | null
  kind: string | null
  created_at: number
  updated_at: number
  template_tag?: string | null
  template_source_id?: string | null
  note?: string | null
  task_state?: string | null
  closed_at?: number | null
  code_header?: string | null
  clip_place?: string | null
  clip_document?: string | null
  aliases?: string | null
  /** A built row's typed text and its parts, as `builtSql` gives them. */
  built?: string | null
}

export interface PlacementRow {
  id: string
  block_id: string
  parent_id: string | null
  position: string
  created_at: number
  is_reference?: number
}

// --- mappers ---------------------------------------------------------------

/**
 * The block of a positional row (`rawAll`, `rawGet`) whose first six columns
 * are `id, content, type, created_at, updated_at, kind`, in that order. A
 * search's row has its own layout (`blockOfRow` in `result-rows.ts`).
 */
export function blockOfColumns(row: readonly unknown[]): Block {
  return {
    id: row[0] as string,
    content: row[1] as string,
    type: row[2] as ContentKind | null,
    kind: row[5] as BlockKind | null,
    createdAt: row[3] as number,
    updatedAt: row[4] as number,
  }
}

/**
 * A row's line of `built_rows` (backlog #31): a built row's typed text, its
 * parts (D11), its tag and the reason its last build failed; a stopped row's
 * tag. One JSON array, what a row's reads select beside its block.
 */
export const builtSql = (id: string): string =>
  `(SELECT json_array(r.stopped, r.tag_id, r.typed, r.place, r.before, r.after, r.error) FROM built_rows r WHERE r.block_id = ${id})`

type BuiltColumn = [stopped: number, tag: string | null, typed: string, place: BuiltPlace, before: string, after: string, error: FormulaWhy | null]

/** A row's `builtSql` column read onto its block: `built` while a tag builds it, `buildStopped` once an edit outside Aleph stopped it. */
export function withBuilt(block: Block, column: unknown): void {
  if (typeof column !== 'string') return
  const [stopped, tag, typed, place, before, after, error] = JSON.parse(column) as BuiltColumn
  if (stopped === 0) block.built = { tag, typed, place, before, after, error }
  else if (tag !== null) block.buildStopped = { tag }
}

/**
 * SQLite gives snake_case columns; the shared types are camelCase and are the
 * contract the renderer already programs against. Mapping in one place keeps
 * every service honest about that boundary.
 */
export function toBlock(row: BlockRow): Block {
  const block: Block = {
    id: row.id,
    content: row.content,
    type: (row.type as ContentKind | null) ?? null,
    kind: (row.kind as BlockKind | null) ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  // The Rust skips serializing this when absent, so an undefined stays
  // undefined rather than becoming an explicit null.
  if (row.template_tag !== undefined && row.template_tag !== null) {
    block.templateTag = row.template_tag
  }
  // Only the queries that select it carry a note (`getBlock`, `getChildren`).
  if (row.note !== undefined && row.note !== null && row.note !== '') block.note = row.note
  // The same two queries carry the task state (O8).
  if (row.task_state === 'todo' || row.task_state === 'done') block.task = row.task_state
  // And when a done task was ticked.
  if (row.task_state === 'done' && typeof row.closed_at === 'number') block.closedAt = row.closed_at
  // And a code block's header (C3).
  if (row.code_header !== undefined && row.code_header !== null && row.code_header !== '') {
    block.codeHeader = row.code_header
  }
  // And a clipping's place (MD2), and the PDF it came from (MD2b).
  if (row.clip_place !== undefined && row.clip_place !== null && row.clip_place !== '') {
    block.clipPlace = row.clip_place
  }
  if (row.clip_document !== undefined && row.clip_document !== null && row.clip_document !== '') {
    block.clipDocument = row.clip_document
  }
  // Its other names, where the query selects them (`getBlock`).
  const aliases = readNames(row.aliases)
  if (aliases.length > 0) block.aliases = aliases
  // A built row's typed text (backlog #31), where the query selects it.
  withBuilt(block, row.built)
  return block
}

export function toPlacement(row: PlacementRow): Placement {
  return {
    id: row.id,
    blockId: row.block_id,
    parentId: row.parent_id,
    position: row.position,
    createdAt: row.created_at,
    isReference: (row.is_reference ?? 0) !== 0,
  }
}

/** The column list every `toBlock` caller must select, in order. */
export const BLOCK_COLUMNS =
  'id, content, type, kind, created_at, updated_at, template_tag, template_source_id'

/** The column list every `toPlacement` caller must select. */
export const PLACEMENT_COLUMNS = 'id, block_id, parent_id, position, created_at, is_reference'

/**
 * Errors thrown by services. The `NotFound:` / `Database error:` prefixes are
 * the Rust's, kept so anything matching on them still matches.
 */
export class AppError extends Error {
  constructor(
    readonly kind: 'Database' | 'NotFound' | 'InvalidInput' | 'Io',
    message: string,
  ) {
    super(
      `${kind === 'Database' ? 'Database error' : kind === 'Io' ? 'I/O error' : kind}: ${describe(message)}`,
    )
    this.name = 'AppError'
  }

  static notFound(what: string): AppError {
    return new AppError('NotFound', what)
  }

  static invalidInput(what: string): AppError {
    return new AppError('InvalidInput', what)
  }
}

/**
 * Every `notFound` call site passes an identifier, and an identifier can
 * arrive blank — the renderer sends `''` for a block it has not resolved yet.
 * That produced `NotFound: ` with nothing after the colon, which says only
 * that something, somewhere, was missing. Name the shape of the hole instead.
 */
function describe(message: string): string {
  if (message === '') return '(empty identifier)'
  if (message.trim() === '') return `(blank identifier, ${message.length} chars)`
  return message
}
