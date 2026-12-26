// A device's buckets (EA13, docs/plans/ea13-devices-in-sync.md, §2): kept in
// app data, in a database of their own (`workspaces/<key>/document.db`), a
// row a bucket holding its snapshot and the updates past it, and 64 of them
// loaded at most. A bucket that leaves the cache with eight updates or more
// has them folded into its snapshot, so a cold load replays few (EA7), and
// one the cache keeps is folded where it stands at 64.
//
// Each update this device makes waits in the outbox until the saves settle,
// when it joins the device's log in the folder (`folder.ts`), and leaves it
// only once the log holds it (`handOutbox`, #1921): a crash between the two,
// or a log that can't be written, loses nothing.
//
// Beside them, each record's projection: a hash of what the document holds
// for the block, and the names a label that follows it reads. A record the
// translator reads again that hashes the same is left, and its bucket stays
// unloaded: a rename reads the rows that show the name, as its relabel does,
// and loads only the node's bucket. A changed name has the rows whose label
// it reads read again.
//
// And this device's last edit of each row's text (EA13b, §5): the operation
// that set it, so a take can tell whether another device's text was written
// over it unseen, which leaves this one's text beside the row as a copy.

import Database from 'better-sqlite3'
import type { Database as Db } from 'better-sqlite3'
import { DOCUMENT_BUCKETS } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { loro, type Loro } from './loro.js'
import type { Lineage } from './lineage.js'

export const DOCUMENT_DB = 'document.db'

/** The buckets kept loaded between writes (EA7: about 40 MB at a million blocks). */
const CACHE = 64

/** A bucket leaving the cache with this many updates is folded into its snapshot. */
const FOLD_AT = 8

/** A bucket the cache keeps with this many is folded where it stands: a row typed into for an hour. */
const FOLD_HELD_AT = 64

const SCHEMA = `
CREATE TABLE IF NOT EXISTS buckets (bucket INTEGER PRIMARY KEY, snapshot BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS updates (bucket INTEGER NOT NULL, seq INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (bucket, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, bucket INTEGER NOT NULL, bytes BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projected (id TEXT PRIMARY KEY, hash TEXT NOT NULL, names TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS heard (device TEXT NOT NULL, day TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, offset INTEGER NOT NULL, folded INTEGER NOT NULL, PRIMARY KEY (device, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS texts (id TEXT PRIMARY KEY, peer TEXT NOT NULL, counter INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
`

/** What the document holds for a block, as `projected` keeps it. */
export interface Projection {
  hash: string
  /** The names a label that follows the block reads, as `DocumentReader.names` gives them. */
  names: string
}

/** The operation by which this device last set a row's text, and when. */
export interface OwnText {
  peer: `${number}`
  counter: number
  at: number
}

/** How far another device's log of a day was read. */
export interface Heard {
  size: number
  mtime: number
  offset: number
  folded: number
}

export class BucketStore {
  private readonly db: Db
  private readonly cache = new Map<number, Loro.LoroDoc>()
  /** The last row of the outbox this session's log took: a row's number is never given twice. */
  private handed = 0
  /**
   * The `meta` values read or written so far, null for a key with none: a save asks for them thirty times and more
   * (#1984). Null while the store is lent (`lend`), when every read goes to the table.
   */
  private known: Map<string, string | null> | null = new Map()
  /** Loads since the store opened, for the tests and the measure. */
  loads = 0

  constructor(
    path: string,
    /** This process's peer: each start takes its own (§1), and a rejoin another (`forget`). */
    public peer: bigint,
    readonly n: number = DOCUMENT_BUCKETS,
  ) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(SCHEMA)
  }

  /** A bucket, loaded when the cache doesn't hold it, and the most recently used now. */
  doc(b: number): Loro.LoroDoc {
    const hit = this.cache.get(b)
    if (hit !== undefined) {
      this.cache.delete(b)
      this.cache.set(b, hit)
      return hit
    }
    const doc = this.load(b)
    doc.setPeerId(this.peer)
    this.cache.set(b, doc)
    return doc
  }

  /** A bucket as the store holds it, loaded apart from the cache: the caller lets it go. */
  load(b: number): Loro.LoroDoc {
    const snapshot = statement(this.db, 'SELECT snapshot FROM buckets WHERE bucket = ?', { pluck: true }).get(b) as Buffer | undefined
    const doc = snapshot === undefined ? new loro.LoroDoc() : loro.LoroDoc.fromSnapshot(snapshot)
    const updates = statement(this.db, 'SELECT bytes FROM updates WHERE bucket = ? ORDER BY seq', { pluck: true }).all(b) as Buffer[]
    if (updates.length > 0) doc.importBatch(updates)
    this.loads++
    return doc
  }

  /** A bucket's update this device made: kept past its snapshot, and in the outbox for the log. */
  keep(b: number, update: Uint8Array): void {
    const seq = (statement(this.db, 'SELECT ifnull(max(seq), 0) + 1 FROM updates WHERE bucket = ?', { pluck: true }).get(b) as number)
    statement(this.db, 'INSERT INTO updates (bucket, seq, bytes) VALUES (?, ?, ?)').run(b, seq, update)
    statement(this.db, 'INSERT INTO outbox (bucket, bytes) VALUES (?, ?)').run(b, update)
    const held = this.cache.get(b)
    if (held !== undefined && seq >= FOLD_HELD_AT) this.fold(b, held)
  }

  /**
   * Another device's updates to a bucket, which the caller imported into
   * `doc(b)`: kept past its snapshot, and in no outbox, since its own log
   * holds them.
   */
  keepTaken(b: number, updates: readonly Uint8Array[]): void {
    let seq = statement(this.db, 'SELECT ifnull(max(seq), 0) FROM updates WHERE bucket = ?', { pluck: true }).get(b) as number
    for (const update of updates) statement(this.db, 'INSERT INTO updates (bucket, seq, bytes) VALUES (?, ?, ?)').run(b, ++seq, update)
    const held = this.cache.get(b)
    if (held !== undefined && seq >= FOLD_HELD_AT) this.fold(b, held)
  }

  /** How far this device read another's log of a day: its size and time then, the end of its last whole record, and whether it was folded. */
  heard(device: string, day: string): Heard | undefined {
    return statement(this.db, 'SELECT size, mtime, offset, folded FROM heard WHERE device = ? AND day = ?').get(device, day) as Heard | undefined
  }

  /** Each device's last day of log this device read, and how far. */
  lastHeard(): Map<string, { day: string; offset: number }> {
    const rows = statement(this.db, 'SELECT device, day, offset FROM heard h WHERE day = (SELECT max(day) FROM heard WHERE device = h.device)')
      .all() as Array<{ device: string; day: string; offset: number }>
    return new Map(rows.map(r => [r.device, { day: r.day, offset: r.offset }]))
  }

  /** Whether this device read `device`'s log of `day` to `end` at least: whole once folded, or a later day's. */
  heardTo(device: string, day: string, end: number): boolean {
    const h = this.heard(device, day)
    if (h !== undefined && (h.folded === 1 || h.offset >= end)) return true
    return statement(this.db, 'SELECT 1 FROM heard WHERE device = ? AND day > ?', { pluck: true }).get(device, day) !== undefined
  }

  setHeard(device: string, day: string, h: Heard): void {
    statement(this.db, 'INSERT OR REPLACE INTO heard (device, day, size, mtime, offset, folded) VALUES (?, ?, ?, ?, ?, ?)')
      .run(device, day, h.size, h.mtime, h.offset, h.folded)
  }

  /**
   * A bucket's updates folded into its snapshot. Another device's operations
   * still waiting for one they build on, which a snapshot leaves out, stay
   * past it as its one update: a computer joining reads one device's log
   * before another's, and a fold between them lost them.
   */
  private fold(b: number, doc: Loro.LoroDoc): void {
    const snapshot = doc.export({ mode: 'snapshot' })
    const pending = doc.exportPendingUpdates()
    this.transaction(() => {
      statement(this.db, 'INSERT OR REPLACE INTO buckets (bucket, snapshot) VALUES (?, ?)').run(b, snapshot)
      statement(this.db, 'DELETE FROM updates WHERE bucket = ?').run(b)
      if (pending !== undefined) statement(this.db, 'INSERT INTO updates (bucket, seq, bytes) VALUES (?, 1, ?)').run(b, pending)
    })
  }

  /** `fn` in one transaction of the store. One that throws takes its `meta` writes back, so what was known of them goes. */
  transaction<T>(fn: () => T): T {
    try {
      return this.db.transaction(fn)()
    } catch (err) {
      this.known?.clear()
      throw err
    }
  }

  /** The least recently used buckets go, down to the cache's size. */
  trim(): void {
    for (const [b, doc] of this.cache) {
      if (this.cache.size <= CACHE) break
      this.cache.delete(b)
      this.evict(b, doc)
    }
  }

  /** A bucket leaving the cache, its updates folded into its snapshot when they're many. */
  private evict(b: number, doc: Loro.LoroDoc): void {
    const count = statement(this.db, 'SELECT count(*) FROM updates WHERE bucket = ?', { pluck: true }).get(b) as number
    if (count >= FOLD_AT) this.fold(b, doc)
    doc.free()
  }

  /** Every cached bucket goes. */
  drop(): void {
    for (const [b, doc] of this.cache) this.evict(b, doc)
    this.cache.clear()
  }

  /**
   * Every cached bucket freed with no fold, and a new peer from now: another
   * connection wrote every bucket anew (a rejoin, #1378), which hold none of
   * this peer's operations, and the others may hold them still.
   */
  forget(peer: bigint): void {
    for (const doc of this.cache.values()) doc.free()
    this.cache.clear()
    this.peer = peer
  }

  /**
   * A bucket's whole state: its snapshot, the stored one when nothing is past
   * it, and the operations still waiting for one they build on, which the
   * snapshot leaves out.
   */
  snapshot(b: number): { snapshot: Uint8Array; pending?: Uint8Array } | null {
    const updates = statement(this.db, 'SELECT count(*) FROM updates WHERE bucket = ?', { pluck: true }).get(b) as number
    if (updates === 0) {
      const stored = statement(this.db, 'SELECT snapshot FROM buckets WHERE bucket = ?', { pluck: true }).get(b) as Buffer | undefined
      return stored === undefined ? null : { snapshot: new Uint8Array(stored) }
    }
    const cached = this.cache.get(b)
    const doc = cached ?? this.load(b)
    const snapshot = doc.export({ mode: 'snapshot' })
    const pending = doc.exportPendingUpdates()
    if (cached === undefined) doc.free()
    return pending === undefined ? { snapshot } : { snapshot, pending }
  }

  /** A bucket's snapshot written whole, as a seed makes it, with nothing past it. */
  replace(b: number, snapshot: Uint8Array): void {
    const cached = this.cache.get(b)
    if (cached !== undefined) {
      cached.free()
      this.cache.delete(b)
    }
    statement(this.db, 'INSERT OR REPLACE INTO buckets (bucket, snapshot) VALUES (?, ?)').run(b, snapshot)
    statement(this.db, 'DELETE FROM updates WHERE bucket = ?').run(b)
  }

  /** A bucket emptied: a seed that writes nothing in it. */
  clear(b: number): void {
    const cached = this.cache.get(b)
    if (cached !== undefined) {
      cached.free()
      this.cache.delete(b)
    }
    statement(this.db, 'DELETE FROM buckets WHERE bucket = ?').run(b)
    statement(this.db, 'DELETE FROM updates WHERE bucket = ?').run(b)
  }

  /** Whether updates wait in the outbox for the log. */
  owesLog(): boolean {
    return statement(this.db, 'SELECT 1 FROM outbox LIMIT 1').get() !== undefined
  }

  /**
   * The updates waiting for the log given to `append`, in order, and forgotten
   * once it returns (#1921). One that throws leaves them all for the next
   * call, and an update that came meanwhile waits for it too. Rows a failed
   * delete left are not given again; a stop before the delete has the next
   * session append them twice, which every reader takes as nothing.
   */
  handOutbox(append: (records: Array<[bucket: number, update: Uint8Array]>) => void): void {
    const rows = statement(this.db, 'SELECT bucket, bytes, seq FROM outbox WHERE seq > ? ORDER BY seq', { raw: true }).all(this.handed) as Array<[number, Buffer, number]>
    const last = rows.at(-1)
    if (last !== undefined) {
      append(rows.map(([b, bytes]) => [b, new Uint8Array(bytes)]))
      this.handed = last[2]
    }
    if (this.owesLog()) statement(this.db, 'DELETE FROM outbox WHERE seq <= ?').run(this.handed)
  }

  /** The updates waiting for the log, in order, and forget them: a rejoin's, which move to another store (#1378). */
  takeOutbox(): Array<[bucket: number, update: Uint8Array]> {
    return this.transaction(() => {
      const rows = statement(this.db, 'SELECT bucket, bytes FROM outbox ORDER BY seq', { raw: true }).all() as Array<[number, Buffer]>
      if (rows.length > 0) statement(this.db, 'DELETE FROM outbox').run()
      return rows.map(([b, bytes]) => [b, new Uint8Array(bytes)] as [number, Uint8Array])
    })
  }

  /** The outbox written anew: what a rejoin made again, for the log (#1378). */
  replaceOutbox(records: ReadonlyArray<readonly [bucket: number, update: Uint8Array]>): void {
    this.transaction(() => {
      statement(this.db, 'DELETE FROM outbox').run()
      for (const [b, bytes] of records) statement(this.db, 'INSERT INTO outbox (bucket, bytes) VALUES (?, ?)').run(b, bytes)
    })
  }

  /** Every log of another device this device read, and how far. */
  allHeard(): Array<[device: string, day: string, h: Heard]> {
    const rows = statement(this.db, 'SELECT device, day, size, mtime, offset, folded FROM heard ORDER BY device, day').all() as Array<{ device: string; day: string } & Heard>
    return rows.map(({ device, day, ...h }) => [device, day, h])
  }

  /** How far this device read the others' logs, written anew: a rejoin read them all again (#1378). */
  replaceHeard(rows: ReadonlyArray<readonly [device: string, day: string, h: Heard]>): void {
    this.transaction(() => {
      statement(this.db, 'DELETE FROM heard').run()
      for (const [device, day, h] of rows) this.setHeard(device, day, h)
    })
  }

  /** What the document holds for `id`, as last written; undefined for a block it holds no record of. */
  projection(id: string): Projection | undefined {
    return statement(this.db, 'SELECT hash, names FROM projected WHERE id = ?').get(id) as Projection | undefined
  }

  /** A record's projection, as just written; null for a record taken away. */
  project(id: string, p: Projection | null): void {
    if (p === null) statement(this.db, 'DELETE FROM projected WHERE id = ?').run(id)
    else statement(this.db, 'INSERT OR REPLACE INTO projected (id, hash, names) VALUES (?, ?, ?)').run(id, p.hash, p.names)
  }

  /** This device's last edit of `id`'s text, while no other device is known to have seen it. */
  ownText(id: string): OwnText | undefined {
    return statement(this.db, 'SELECT peer, counter, at FROM texts WHERE id = ?').get(id) as OwnText | undefined
  }

  setOwnText(id: string, t: OwnText): void {
    statement(this.db, 'INSERT OR REPLACE INTO texts (id, peer, counter, at) VALUES (?, ?, ?, ?)').run(id, t.peer, t.counter, t.at)
  }

  /** `id`'s last edit seen by another device, or kept as a copy: nothing to tell any more. */
  forgetOwnText(id: string): void {
    statement(this.db, 'DELETE FROM texts WHERE id = ?').run(id)
  }

  /** The edits older than `at`: every device has long heard them, or never will before the base holds them. */
  forgetOwnTextsBefore(at: number): void {
    statement(this.db, 'DELETE FROM texts WHERE at < ?').run(at)
  }

  /** Every bucket, update and projection gone: a seed writes them again. */
  clearAll(): void {
    for (const doc of this.cache.values()) doc.free()
    this.cache.clear()
    this.transaction(() => {
      for (const table of ['buckets', 'updates', 'projected', 'heard', 'texts']) statement(this.db, `DELETE FROM ${table}`).run()
    })
  }

  /** The buckets that hold anything, in order: all, or those from `from` up to `to`. */
  stored(from = 0, to = this.n): number[] {
    return statement(this.db, 'SELECT bucket FROM buckets WHERE bucket >= @from AND bucket < @to UNION SELECT bucket FROM updates WHERE bucket >= @from AND bucket < @to ORDER BY 1')
      .pluck()
      .all({ from, to }) as number[]
  }

  /** Another connection may write the store from now (a large take's import, EA15b part 8c): every `meta` read goes to the table until `takeBack`. */
  lend(): void {
    this.known = null
  }

  /** The other connection is done: `meta` is read from the table once more, and known from then. */
  takeBack(): void {
    this.known = new Map()
  }

  /** Whether another connection may be writing the store. */
  get lent(): boolean {
    return this.known === null
  }

  meta(key: string): string | null {
    const known = this.known?.get(key)
    if (known !== undefined) return known
    const value = (statement(this.db, 'SELECT value FROM meta WHERE key = ?', { pluck: true }).get(key) as string | undefined) ?? null
    this.known?.set(key, value)
    return value
  }

  setMeta(key: string, value: string | null): void {
    if (value === null) statement(this.db, 'DELETE FROM meta WHERE key = ?').run(key)
    else statement(this.db, 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value)
    this.known?.set(key, value)
  }

  /** The document's lineage (`lineage.ts`): its seed's peer and when the seed began. */
  setLineage(l: Lineage): void {
    this.setMeta('seed', l.seed)
    this.setMeta('seededAt', String(l.at))
  }

  get cached(): number {
    return this.cache.size
  }

  close(): void {
    this.drop()
    this.db.close()
  }
}
