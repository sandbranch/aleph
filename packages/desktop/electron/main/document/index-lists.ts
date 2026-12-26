// The long lists as the index holds them, kept by change (backlog #1978, E46).
//
// At each write under a list, the translator read the index's whole list
// again: 42 to 53 ms of the main process for a page of 100,000 rows, for a
// write that changed one row of it. So a list of `KEPT_FROM` entries or more
// is kept here as the index held it at its last read, and triggers on the
// session's connection record each block whose placement under a kept list
// changes, whatever made the change: the session's writes, a take's, the
// applier's (the list feed below). A read takes the recorded blocks out of
// the copy and puts back each one the list still holds just after the row
// the index orders before it. SQLite finds that row, so the order is the
// index's own, ties among equal positions included.
//
// A copy is read whole again when it can't be trusted: its watch is gone
// (the triggers were installed again), a row's place isn't in it, or more
// rows changed than a whole read costs. Inside a transaction a list is read
// whole and the copy left as it is, since a rollback would leave the copy
// ahead of the index. The Calendar's, a year's and a month's lists leave out
// what the files leave out, which follows what is under their rows, and the
// roots' list may hold a block twice: those are short, and always read whole.

import type { Database } from 'better-sqlite3'
import { DOCUMENT_ROOTS, type DocumentEntry } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { KEPT_FROM, KEPT_LISTS } from './kept-lists.js'
import type { DocumentReader } from './reader.js'

/** More changed rows than this, and a list is read whole: each costs a lookup, and a whole read about 0.45 µs a row. */
const PATCH_MOST = 200

/**
 * The list feed: the parents watched, and the blocks whose placement under one changed since the copy took
 * them. Each placement row names its old parent and its new one, so a row moved between two kept lists is
 * named in both. With `recursive_triggers` on (`db/index.ts`), a row an `INSERT OR REPLACE` takes away is named
 * too. The `NOT EXISTS` stands in for a conflict clause, which an upsert's own would override (`triggers.ts`).
 */
const FEED: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS temp.document_list_watch (parent TEXT PRIMARY KEY) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS temp.document_list_change (parent TEXT NOT NULL, block TEXT NOT NULL, PRIMARY KEY (parent, block)) WITHOUT ROWID',
  `CREATE TEMP TRIGGER IF NOT EXISTS document_list_feed_insert AFTER INSERT ON main.placements
     WHEN new.parent_id IN (SELECT parent FROM temp.document_list_watch)
   BEGIN
     INSERT INTO temp.document_list_change (parent, block) SELECT new.parent_id, new.block_id
       WHERE NOT EXISTS (SELECT 1 FROM temp.document_list_change WHERE parent = new.parent_id AND block = new.block_id);
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS document_list_feed_delete AFTER DELETE ON main.placements
     WHEN old.parent_id IN (SELECT parent FROM temp.document_list_watch)
   BEGIN
     INSERT INTO temp.document_list_change (parent, block) SELECT old.parent_id, old.block_id
       WHERE NOT EXISTS (SELECT 1 FROM temp.document_list_change WHERE parent = old.parent_id AND block = old.block_id);
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS document_list_feed_update AFTER UPDATE ON main.placements
     WHEN (old.block_id IS NOT new.block_id OR old.parent_id IS NOT new.parent_id OR old.position IS NOT new.position
           OR old.is_reference IS NOT new.is_reference)
       AND (old.parent_id IN (SELECT parent FROM temp.document_list_watch) OR new.parent_id IN (SELECT parent FROM temp.document_list_watch))
   BEGIN
     INSERT INTO temp.document_list_change (parent, block) SELECT old.parent_id, old.block_id
       WHERE old.parent_id IN (SELECT parent FROM temp.document_list_watch)
         AND NOT EXISTS (SELECT 1 FROM temp.document_list_change WHERE parent = old.parent_id AND block = old.block_id);
     INSERT INTO temp.document_list_change (parent, block) SELECT new.parent_id, new.block_id
       WHERE new.parent_id IN (SELECT parent FROM temp.document_list_watch)
         AND NOT EXISTS (SELECT 1 FROM temp.document_list_change WHERE parent = new.parent_id AND block = new.block_id);
   END`,
]

const FEED_GONE: readonly string[] = [
  'DROP TRIGGER IF EXISTS temp.document_list_feed_insert',
  'DROP TRIGGER IF EXISTS temp.document_list_feed_delete',
  'DROP TRIGGER IF EXISTS temp.document_list_feed_update',
  'DROP TABLE IF EXISTS temp.document_list_change',
  'DROP TABLE IF EXISTS temp.document_list_watch',
]

/** The list feed on the session's connection, installed with the document's other triggers (`DocumentTriggers`). */
export function installListFeed(db: Database): void {
  for (const sql of FEED) db.exec(sql)
}

/** The list feed taken off the connection: every copy kept over it is read whole at its next read. */
export function uninstallListFeed(db: Database): void {
  for (const sql of FEED_GONE) db.exec(sql)
}

/** A changed block's placement under the list, as the index holds it now. */
interface Placed {
  b: string
  r: number
  position: string
  at: number
}

/** What the copies spared, counted: for tests, which hold a write under a long list to the rows it changed. */
export interface IndexListCounts {
  /** Lists of `KEPT_FROM` entries or more read whole from the index. */
  whole: number
  /** Rows the feed recorded that a copy took by patch. */
  patched: number
}

export class IndexLists {
  /** Each list kept, the one read last at the end. */
  private readonly kept = new Map<string, readonly DocumentEntry[]>()
  private readonly counted: IndexListCounts = { whole: 0, patched: 0 }

  constructor(
    private readonly db: Database,
    private readonly reader: DocumentReader,
  ) {}

  /** `parent`'s child list as the index holds it now: what `DocumentReader.list` reads, from the copy where one is kept. */
  read(parent: string): readonly DocumentEntry[] {
    if (this.db.inTransaction) return this.whole(parent)
    if (!this.fed()) {
      this.kept.clear()
      return this.whole(parent)
    }
    if (parent === DOCUMENT_ROOTS || this.reader.listLevel(parent) !== null) {
      if (this.kept.has(parent)) this.forget(parent)
      return this.whole(parent)
    }
    const had = this.kept.get(parent)
    const patched = had === undefined || !this.watched(parent) ? null : this.patched(parent, had)
    if (patched !== null) {
      this.keep(parent, patched)
      return patched
    }
    this.forget(parent)
    const entries = this.whole(parent)
    if (entries.length >= KEPT_FROM) {
      statement(this.db, 'INSERT OR IGNORE INTO temp.document_list_watch (parent) VALUES (?)').run(parent)
      this.keep(parent, entries)
    }
    return entries
  }

  /** What the copies spared since this began, counted: for tests. */
  counts(): IndexListCounts {
    return { ...this.counted }
  }

  /** `parent`'s list read whole from the index; a long one is counted. */
  private whole(parent: string): readonly DocumentEntry[] {
    const entries = this.reader.list(parent)
    if (entries.length >= KEPT_FROM) this.counted.whole++
    return entries
  }

  /** Whether `entries` is the copy kept of `parent`'s list: the index's own, which holds each block once (`uq_placements_block_parent`). */
  holds(parent: string, entries: readonly DocumentEntry[]): boolean {
    return this.kept.get(parent) === entries
  }

  /** Whether the feed is on the connection. */
  private fed(): boolean {
    return statement(this.db, "SELECT 1 FROM sqlite_temp_master WHERE type = 'table' AND name = 'document_list_watch'").get() !== undefined
  }

  private watched(parent: string): boolean {
    return statement(this.db, 'SELECT 1 FROM temp.document_list_watch WHERE parent = ?').get(parent) !== undefined
  }

  /** `parent`'s copy, the one read last; past `KEPT_LISTS`, the one read longest ago goes. */
  private keep(parent: string, entries: readonly DocumentEntry[]): void {
    this.kept.delete(parent)
    this.kept.set(parent, entries)
    for (const old of this.kept.keys()) {
      if (this.kept.size <= KEPT_LISTS) break
      this.forget(old)
    }
  }

  /** `parent`'s copy and its watch gone, with what the feed recorded under it. */
  private forget(parent: string): void {
    this.kept.delete(parent)
    statement(this.db, 'DELETE FROM temp.document_list_watch WHERE parent = ?').run(parent)
    statement(this.db, 'DELETE FROM temp.document_list_change WHERE parent = ?').run(parent)
  }

  /**
   * `had` with the blocks the feed recorded under `parent` taken out, and each one the index still places
   * under it put back after the row the index orders before it; null where a whole read is wanted. The rows
   * put back go in the index's order, so the row before one is a row of the copy or the one put back last.
   */
  private patched(parent: string, had: readonly DocumentEntry[]): readonly DocumentEntry[] | null {
    const changed = statement(this.db, 'SELECT block FROM temp.document_list_change WHERE parent = ?', { pluck: true }).all(parent) as string[]
    if (changed.length === 0) return had
    if (changed.length > PATCH_MOST) return null
    // CROSS JOIN starts from the few rows the feed recorded: left to choose, SQLite walked the whole list by
    // its position index, 12 ms at 100,000 rows.
    const placed = statement(
      this.db,
      `SELECT p.block_id AS b, p.is_reference AS r, p.position AS position, p.rowid AS at
         FROM temp.document_list_change c CROSS JOIN placements p ON p.block_id = c.block AND p.parent_id = c.parent
        WHERE c.parent = ? ORDER BY p.position, p.rowid`,
    ).all(parent) as Placed[]
    statement(this.db, 'DELETE FROM temp.document_list_change WHERE parent = ?').run(parent)
    const gone = new Set(changed)
    const entries = putBack(
      had.filter((e) => !gone.has(e.b)),
      placed,
      (row) => this.before(parent, row),
    )
    if (entries !== null) this.counted.patched += changed.length
    return entries
  }

  /**
   * The block the index orders just before `row` under `parent`, by position and then rowid as
   * `DocumentReader.list` does; null for the first. SQLite compares the positions, as its order does.
   */
  private before(parent: string, row: Placed): string | null {
    const b = statement(
      this.db,
      `SELECT block_id FROM placements WHERE parent_id = ? AND position <= ? AND (position < ? OR rowid < ?)
        ORDER BY position DESC, rowid DESC LIMIT 1`,
      { pluck: true },
    ).get(parent, row.position, row.position, row.at) as string | undefined
    return b ?? null
  }
}

/**
 * `rest` with each row of `placed` put back just after the block `before` names for it, or first; null when
 * that block isn't where it can be. The rows come in the index's order, so the block before one is the row put
 * back last, or an entry of `rest` at or past the one before which the last went.
 */
function putBack(rest: readonly DocumentEntry[], placed: readonly Placed[], before: (row: Placed) => string | null): DocumentEntry[] | null {
  const pieces: DocumentEntry[][] = []
  // The entries of `rest` before `start` are in `pieces`, and the row put back last follows them.
  let start = 0
  let last: string | null = null
  for (const row of placed) {
    const after = before(row)
    if (after !== last) {
      const at = after === null ? -1 : indexFrom(rest, after, start)
      if (at < start) return null
      pieces.push(rest.slice(start, at + 1))
      start = at + 1
    }
    pieces.push([row.r === 1 ? { b: row.b, r: 1 } : { b: row.b }])
    last = row.b
  }
  pieces.push(rest.slice(start))
  return ([] as DocumentEntry[]).concat(...pieces)
}

/** Where `b` stands in `entries`, from `from` on; -1 for nowhere there. */
function indexFrom(entries: readonly DocumentEntry[], b: string, from: number): number {
  for (let i = from; i < entries.length; i++) if (entries[i]?.b === b) return i
  return -1
}
