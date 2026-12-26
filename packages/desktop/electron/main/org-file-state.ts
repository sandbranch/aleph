// What the index knows about the folder's org files (P1,
// docs/plans/p1-index-outlives-launch.md; by file since EA12a,
// docs/plans/ea12-the-folder-of-org-files.md).
//
// The index outlives the launch, so every write records what it put in each
// file it wrote (`org_files`): its text's git blob id (`blobId`), which
// History's trees name too, and the file's size and time once written, by
// its path inside the folder. The folder's own record
// (`org_file_state`) holds the hash of them all, when, and the load's
// version that built the index (`org-sync/load-version.ts`, EA11). A launch
// that finds every file with its size and time, and the same version, opens
// the index with no load and no file read (`open-workspace.ts`). `dirty`
// says the index has changed since, which after a crash means it holds an
// edit the files lack.
//
// Each write also records the blocks it left out of the files that still
// hold rows (`org_unwritten`): an empty calendar day, a trashed block the
// trash file leaves out (EA4, `workspace-trash.ts`). The next load of the
// files would not have them, so the next open drops them
// (`org-sync/compact.ts`).

import type { Database } from 'better-sqlite3'
import { createHash, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ANCHOR_IDS } from '@aleph/org'
import { hostTimeZone, present, now as clockNow } from '@aleph/shared'
import { statement } from './db/statements.js'

export interface OrgFileState {
  /** The hash of every file's blob (`folderHash`). */
  sha256: string
  /** Every file's size, together. */
  size: number
  writtenAt: number
  dirty: boolean
  /** The load's version that built the index (`LOAD_STAMP`), in the column `build`. */
  loadVersion: string
}

/** What a write put in one of the folder's files. */
export interface OrgFileRecord {
  /** Its text's git blob id (`blobId`). */
  blob: string
  /** The file's size and time once written, which an open compares without reading it. */
  size: number
  mtimeMs: number
}

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** A text's blob id, as `git hash-object` names it in the repo's SHA-1: History's trees name a file by it. */
export function blobId(text: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(text, 'utf8')}\0`)
    .update(text, 'utf8')
    .digest('hex')
}

/** The blob id of a file's bytes as they lie: `blobId` of the text they hold, where they are UTF-8, with no text made (EA15b part 4, E49). */
export function blobOfBytes(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

/**
 * A text a save writes, encoded once (EA15b, part 1c,
 * docs/plans/ea15-the-budgets.md): its bytes, which both its writes take,
 * and its blob id, hashed in the thread pool (`blob`) or here (`blobNow`).
 * At 106 MB the encoding holds the main process 18 ms under Node, the hash's
 * start 15 to 21 (it copies the bytes), where `blobId` took 50 a call.
 *
 * The bytes are made at their first use (part 2d, decision 9): under
 * Electron the encoding costs about 1.65 ms a MB, so a large save's are made
 * on the save thread and handed over (`took`), and whatever asks first here
 * (`bytes`, `blob`, `blobNow`) makes them on the main process when the
 * thread hasn't.
 */
export class EncodedText {
  /** What git hashes: the header, then the file's bytes. Null until made or taken. */
  private framed: Buffer | null = null
  /** How many of `framed`'s bytes are the file's. */
  private size = 0
  private id: string | null = null

  constructor(readonly text: string) {}

  /** Whether its bytes exist yet, made here or taken from the save thread. */
  get made(): boolean {
    return this.framed !== null
  }

  /** The file's bytes. */
  get bytes(): Buffer {
    const framed = this.encoded()
    return framed.subarray(framed.length - this.size)
  }

  /**
   * The save thread's bytes for this text: `framed` holds the header then
   * the file's `size` bytes, and `blob` is its id. The first bytes it has
   * stay: ones made here meanwhile are the same, and may be in use.
   */
  took(framed: Buffer, blob: string, size: number): void {
    if (this.framed !== null) return
    this.framed = framed
    this.size = size
    this.id = blob
  }

  /** Its blob id, hashed in the thread pool. */
  async blob(): Promise<string> {
    this.id ??= Buffer.from(await webcrypto.subtle.digest('SHA-1', this.encoded())).toString('hex')
    return this.id
  }

  /** Its blob id, hashed now when the pool hasn't. */
  blobNow(): string {
    this.id ??= createHash('sha1').update(this.encoded()).digest('hex')
    return this.id
  }

  private encoded(): Buffer {
    if (this.framed === null) {
      const size = Buffer.byteLength(this.text, 'utf8')
      const header = `blob ${size}\0`
      const framed = Buffer.allocUnsafe(header.length + size)
      framed.write(header, 0, 'latin1')
      framed.write(this.text, header.length, 'utf8')
      this.framed = framed
      this.size = size
    }
    return this.framed
  }
}

/** The folder's hash: each file's path and blob, in the paths' order. */
export function folderHash(records: ReadonlyMap<string, { blob: string }>): string {
  const hash = createHash('sha256')
  for (const path of [...records.keys()].sort()) hash.update(`${path} ${present(records.get(path)).blob}\n`)
  return hash.digest('hex')
}

export function readOrgFileState(db: Database): OrgFileState | null {
  const row = statement(db, 'SELECT sha256, size, written_at, dirty, build FROM org_file_state WHERE id = 1').get() as
    | { sha256: string; size: number; written_at: number; dirty: number; build: string }
    | undefined
  if (row === undefined) return null
  return { sha256: row.sha256, size: row.size, writtenAt: row.written_at, dirty: row.dirty !== 0, loadVersion: row.build }
}

/**
 * The zone the index read the files' times in, which every render writes
 * them in (docs/plans/home-time-zone.md); an index with none was read in the
 * Mac's.
 */
export function readIndexZone(db: Database): string {
  return (statement(db, 'SELECT zone FROM index_zone WHERE id = 1', { pluck: true }).get() as string | undefined) ?? hostTimeZone()
}

/** Record the zone a load read the files' times in. */
export function recordIndexZone(db: Database, zone: string): void {
  statement(db, 'INSERT INTO index_zone (id, zone) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET zone = excluded.zone').run(zone)
}

/** Each file the last writes put in the folder, by its path inside it. */
export function readOrgFileRecords(db: Database): Map<string, OrgFileRecord> {
  const rows = statement(db, 'SELECT path, blob, size, mtime_ms FROM org_files').all() as Array<{
    path: string
    blob: string
    size: number
    mtime_ms: number
  }>
  return new Map(rows.map((r) => [r.path, { blob: r.blob, size: r.size, mtimeMs: r.mtime_ms }]))
}

/**
 * Record what the folder's files now hold, and the index as matching them:
 * `wrote`, the files a write put there, `gone`, those it removed; the others
 * keep their records.
 *
 * Call it in the same synchronous tick as the renames that put the texts
 * in the folder. A write from the window that landed after the render the
 * texts came from (a save whose bytes went through the thread pool, EA15b,
 * part 1c) makes it not `clean`: the index keeps its mark, since it holds
 * an edit the files lack.
 */
export function recordOrgFiles(
  db: Database,
  wrote: ReadonlyMap<string, OrgFileRecord>,
  gone: Iterable<string>,
  unwritten: Unwritten,
  loadVersion: string,
  now: number = clockNow(),
  clean = true,
): void {
  db.transaction(() => {
    const record = statement(
      db,
      'INSERT INTO org_files (path, blob, size, mtime_ms) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(path) DO UPDATE SET blob = excluded.blob, size = excluded.size, mtime_ms = excluded.mtime_ms',
    )
    for (const [path, r] of wrote) record.run(path, r.blob, r.size, r.mtimeMs)
    const forget = statement(db, 'DELETE FROM org_files WHERE path = ?')
    for (const path of gone) forget.run(path)
    const all = readOrgFileRecords(db)
    const size = [...all.values()].reduce((sum, r) => sum + r.size, 0)
    statement(
      db,
      'INSERT INTO org_file_state (id, sha256, size, written_at, dirty, build) VALUES (1, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, ' +
        'written_at = excluded.written_at, dirty = excluded.dirty, build = excluded.build',
    ).run(folderHash(all), size, now, clean ? 0 : 1, loadVersion)
    recordUnwritten(db, unwritten)
  })()
}

/** What the files leave out, recorded (`org_unwritten`): whole, or for the blocks a save asked about again. */
export function recordUnwritten(db: Database, unwritten: Unwritten): void {
  const insert = statement(db, 'INSERT OR IGNORE INTO org_unwritten (block_id) VALUES (?)')
  if ('all' in unwritten) {
    statement(db, 'DELETE FROM org_unwritten').run()
    for (const id of unwritten.all) insert.run(id)
  } else {
    statement(db, 'DELETE FROM org_unwritten WHERE block_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(unwritten.asked))
    for (const id of unwritten.left) insert.run(id)
  }
}

/**
 * What the files leave out (`org_unwritten`): every block, after a full
 * render; or, after a save by file (EA12b), the blocks it asked about again
 * and which of them the files leave out.
 */
export type Unwritten = { all: readonly string[] } | { asked: readonly string[]; left: readonly string[] }

/**
 * The files a reload took from the folder as it found them, recorded as
 * what the folder holds, the index's own record left as it is: the save
 * after the reload records that.
 */
export function recordFound(db: Database, found: ReadonlyMap<string, OrgFileRecord>, gone: Iterable<string>): void {
  db.transaction(() => {
    const record = statement(
      db,
      'INSERT INTO org_files (path, blob, size, mtime_ms) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(path) DO UPDATE SET blob = excluded.blob, size = excluded.size, mtime_ms = excluded.mtime_ms',
    )
    for (const [path, r] of found) record.run(path, r.blob, r.size, r.mtimeMs)
    const forget = statement(db, 'DELETE FROM org_files WHERE path = ?')
    for (const path of gone) forget.run(path)
  })()
}

/**
 * A save on a computer that doesn't write the files (EA13b,
 * docs/plans/ea13-devices-in-sync.md, §6): the files its render reads
 * otherwise than their records kept to write once it holds the role, what
 * they leave out recorded, and the index as saved, since its log holds the
 * edit; still marked when a write landed after the render (`clean`, as
 * `recordOrgFiles` takes it). With each file's render (`renders`, the blob
 * it was rendered to, null for one the render leaves out): the writer's
 * file that arrives holding it takes the mark (`readAheadRender`, #2007). A
 * path it doesn't name keeps no render.
 */
export function recordAhead(
  db: Database,
  paths: Iterable<string>,
  unwritten: Unwritten,
  clean = true,
  renders: ReadonlyMap<string, string | null> = new Map(),
): void {
  db.transaction(() => {
    const upsert = statement(
      db,
      `INSERT INTO org_files_ahead (path, rendered, rendered_blob) VALUES (?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET rendered = excluded.rendered, rendered_blob = excluded.rendered_blob`,
    )
    for (const path of paths) {
      const blob = renders.get(path)
      upsert.run(path, blob === undefined ? 0 : 1, blob ?? null)
    }
    if (clean) statement(db, 'UPDATE org_file_state SET dirty = 0 WHERE id = 1').run()
    recordUnwritten(db, unwritten)
  })()
}

/** Whether the index holds files back: edits the folder's files lack, which its document holds. */
export function holdsBack(db: Database): boolean {
  return statement(db, 'SELECT 1 FROM org_files_ahead LIMIT 1', { pluck: true }).get() !== undefined
}

/**
 * Files a save left unwritten since the folder couldn't read them (#1345,
 * docs/plans/unread-files.md), held back as a computer that doesn't write
 * the files holds its own: the writer renders them once they read. The paths
 * newly held.
 */
export function holdBack(db: Database, paths: Iterable<string>): string[] {
  return db.transaction(() => {
    const insert = db.prepare('INSERT OR IGNORE INTO org_files_ahead (path) VALUES (?)')
    // One held already keeps no render: it waits for the folder's read (#2007).
    const forget = db.prepare('UPDATE org_files_ahead SET rendered = 0, rendered_blob = NULL WHERE path = ?')
    const held: string[] = []
    for (const path of paths) {
      if (insert.run(path).changes > 0) held.push(path)
      else forget.run(path)
    }
    return held
  })()
}

/**
 * What a computer that doesn't write the files rendered of a file it held
 * back (#2007): the blob, null for a file the render leaves out, undefined
 * for a file not held back or one whose render isn't known (held since the
 * folder couldn't read it, or held at an open).
 */
export function readAheadRender(db: Database, path: string): string | null | undefined {
  const row = statement(db, 'SELECT rendered, rendered_blob AS blob FROM org_files_ahead WHERE path = ?').get(path) as
    | { rendered: number; blob: string | null }
    | undefined
  return row === undefined || row.rendered === 0 ? undefined : row.blob
}

/** The files held back, taken: the writer renders them at its next save. With `only`, those of them alone. */
export function takeAhead(db: Database, only?: readonly string[]): string[] {
  return db.transaction(() => {
    const paths = statement(db, 'SELECT path FROM org_files_ahead ORDER BY path', { pluck: true }).all() as string[]
    if (only === undefined) {
      statement(db, 'DELETE FROM org_files_ahead').run()
      return paths
    }
    const forget = statement(db, 'DELETE FROM org_files_ahead WHERE path = ?')
    const taken = paths.filter((path) => only.includes(path))
    for (const path of taken) forget.run(path)
    return taken
  })()
}

/** Forget every file's record: the next open reads the folder. */
export function forgetOrgFiles(db: Database): void {
  db.transaction(() => {
    db.prepare('DELETE FROM org_files').run()
    db.prepare('DELETE FROM org_file_state').run()
  })()
}

/** The index has changed since the file was last written. */
export function markIndexDirty(db: Database): void {
  statement(db, 'UPDATE org_file_state SET dirty = 1 WHERE id = 1').run()
}

/** The blocks the last write left out that still hold rows. */
export function unwrittenBlocks(db: Database): string[] {
  return db.prepare('SELECT block_id FROM org_unwritten').pluck().all() as string[]
}

/**
 * Every block the text leaves out that the next open drops (`dropsAtOpen`):
 * one that holds anything, a placement, either end of one, a tag, a property,
 * a query, a definition or a tag's settings, and a stub nothing names.
 */
export function leftOut(db: Database, written: { has(id: string): boolean }): string[] {
  const ids = db.prepare('SELECT id FROM blocks').pluck().all() as string[]
  const candidates = ids.filter((id) => !written.has(id) && !ANCHORS.has(id))
  if (candidates.length === 0) return []
  return candidates.filter(dropsAtOpen(db))
}

/**
 * Whether a block the text leaves out goes at the next open, as a load of
 * the files would leave it out: it holds rows (`holdsRows`), or it is a stub
 * nothing names. A stub a value or a link names is the shape a load gives a
 * block the file only links to, and needs nothing done. One nothing names is
 * a node a field held and no longer does (a value left empty, a removal an
 * undo made, a node made for a pick to land on), which a load never makes.
 * The index keeps it for the session's undo. Until #2016 the next open kept
 * it too, so it stood in the index and in the shared record, in no file,
 * until a rebuild left it in the record alone.
 */
export function dropsAtOpen(db: Database): (id: string) => boolean {
  const holds = holdsRows(db)
  const named = statement(
    db,
    "SELECT EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = @id) OR EXISTS (SELECT 1 FROM block_links WHERE target = @id AND kind = 'id')",
    { pluck: true },
  )
  return (id) => holds(id) || named.get({ id }) !== 1
}

const ANCHORS = new Set<string>(ANCHOR_IDS)

/** Whether a block the text leaves out matters to a load: an anchor never does. */
export function isAnchor(id: string): boolean {
  return ANCHORS.has(id)
}

/**
 * Whether a block holds anything a load would build from the file. A block
 * the text leaves out that holds nothing is a stub (`dropsAtOpen` says which
 * stubs go at the next open).
 */
function holdsRows(db: Database): (id: string) => boolean {
  const holds = statement(
    db,
    'SELECT EXISTS (SELECT 1 FROM placements WHERE block_id = @id OR parent_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = @id AND implied = 0) ' +
      'OR EXISTS (SELECT 1 FROM block_properties WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM block_hidden_fields WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM block_template_declines WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM block_search_queries WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM block_trails WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM block_views WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM property_definitions WHERE id = @id) ' +
      'OR EXISTS (SELECT 1 FROM tag_colors WHERE tag_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM tag_extends WHERE tag_id = @id OR parent_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM tag_tasks WHERE tag_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM tag_clippings WHERE tag_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM tag_text_formulas WHERE tag_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM built_rows WHERE block_id = @id) ' +
      'OR EXISTS (SELECT 1 FROM tag_children WHERE tag_id = @id OR child_id = @id)',
    { pluck: true },
  )
  return (id) => holds.get({ id }) === 1
}

let stamp: string | null = null

/**
 * The build, as the hash of the main process's bundle (`packages/org` and
 * `packages/shared` are bundled in), which History names in each version.
 * The index records the load's version instead (`org-sync/load-version.ts`,
 * EA11): until then an index another build loaded was rebuilt.
 */
export function buildStamp(): string {
  if (stamp === null) {
    try {
      stamp = createHash('sha256')
        .update(readFileSync(fileURLToPath(import.meta.url)))
        .digest('hex')
        .slice(0, 16)
    } catch {
      // why: the stamp only names the build in History's versions; a bundle that can't be read is named 'unknown', and nothing is written from it.
      stamp = 'unknown'
    }
  }
  return stamp
}
