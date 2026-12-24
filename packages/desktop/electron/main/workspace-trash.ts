// The trash file in the workspace folder, `.aleph/trash.org` (EA4,
// docs/plans/ea4-trash-from-the-index.md): what the Trash holds, as Org, so a
// rebuild loads it beside the org file and a new Mac or a moved folder finds
// it. The index records its hash as it records the other copies'
// (`aleph_file_state`, V2, `workspace-files.ts`). At an open:
//   - as recorded: the index stands;
//   - changed since, or never recorded (another Mac, a moved folder, the
//     backlog's script, a hand edit): the index is rebuilt from the two
//     files, the trash file's entries joined by this Mac's own newer than its
//     record, rendered from the old index;
//   - missing or unreadable: the index stands, and its trash is written;
//   - kept online only (#1400): the index stands, its record stays, and
//     nothing writes it until it is back.
// A session writes it after a save that touched what it reads, before the
// org file, so a crash between the two leaves no trashed row out of both. A
// file changed outside Aleph since this Mac's record is never written over:
// the next open or reload joins it.

import type { Database } from 'better-sqlite3'
import { TAGS_BLOCK_ID, parse } from '@aleph/org'
import { hashText, holdsRows, isAnchor, leftOut, type Unwritten } from './org-file-state.js'
import { renderTrash, type Carried, type RenderedTrash } from './org-sync/trash-render.js'
import type { RenderedOrg, Touched } from './org-sync/org-writer.js'
import { forgetFile, readRecords, readText, recordFile, writeCopyText, type FileRecord, type FoundText } from './workspace-files.js'
import { present, now as clockNow } from '@aleph/shared'
import { statement } from './db/statements.js'
import { keepTrash, takeKeptTrash } from './trash-kept.js'

export const TRASH_FILE = 'trash.org'

/** The trash file in `folder`, as it is now; an unreadable one is logged. */
export function readTrashFile(folder: string): FoundText {
  const found = readText(folder, TRASH_FILE)
  if (found.kind === 'unreadable') {
    console.error(`[workspace] .aleph/${TRASH_FILE} could not be read; the index’s trash stands, and the next write replaces it:`, found.error)
  }
  return found
}

/** What this Mac last wrote or read of the trash file, in `db`. */
export function trashRecord(db: Database): FileRecord | null {
  return readRecords(db).get(TRASH_FILE) ?? null
}

/** Whether the index's trash stands against `found`: the file as recorded, or none to read. */
export function trashFileStands(record: FileRecord | null, found: FoundText): boolean {
  return found.kind !== 'text' || (record !== null && found.sha256 === record.sha256)
}

/**
 * The trash file a rebuild loads: the folder's when it stands as recorded;
 * when another writer changed it, the folder's joined by this Mac's entries
 * newer than its record, from the index it kept (`own`); the index's own when
 * the folder's is missing or unreadable.
 */
export function trashToLoad(found: FoundText, record: FileRecord | null, own: (() => RenderedTrash) | null): string {
  if (found.kind !== 'text') return own?.().text ?? ''
  if (record !== null && found.sha256 === record.sha256) return found.text
  return own === null ? found.text : joinTrash(found.text, own(), record?.writtenAt ?? -Infinity)
}

/** `text` with the entries of `own` it lacks that went after `since`, those first, as the file lists newest first. */
export function joinTrash(text: string, own: RenderedTrash, since: number): string {
  // Its entries' ids alone are read, and no time: any zone reads them.
  const there = new Set(
    parse(text, 'UTC')
      .filter(b => b.level === 1 && b.id !== null)
      .map(b => present(b.id)),
  )
  return own.entries.filter(e => e.at > since && !there.has(e.id)).map(e => e.text).join('') + text
}

/**
 * Bring the folder's trash file to `trash`, unless another writer changed it
 * since this Mac's record, or since an open read it (`read`, its hash then:
 * the open loaded that file). True once it is in step.
 */
export function writeTrashFile(db: Database, folder: string, trash: RenderedTrash, now: number = clockNow(), read?: string): boolean {
  const record = trashRecord(db)
  const hash = hashText(trash.text)
  if (record?.sha256 === hash) return true
  const found = readText(folder, TRASH_FILE)
  // A trash file kept online only is never written over (#1400): the next write after it is back writes it.
  if (found.kind === 'away') return false
  if (found.kind === 'text') {
    if (found.sha256 === hash) {
      recordFile(db, TRASH_FILE, hash, now)
      return true
    }
    if (found.sha256 !== record?.sha256 && found.sha256 !== read) return false
  } else if (found.kind === 'missing' && trash.text === '') {
    // An empty trash with no file makes none.
    forgetFile(db, TRASH_FILE)
    return true
  }
  writeCopyText(folder, TRASH_FILE, trash.text)
  recordFile(db, TRASH_FILE, hash, now)
  return true
}

/**
 * The blocks the next open drops (`org_unwritten`): those the org file
 * leaves out that hold rows (`leftOut`) and the trash file doesn't hold, and
 * every block in the trash the trash file leaves out, with its trash row.
 */
export function unwrittenBeside(db: Database, leftOut: readonly string[], trash: RenderedTrash): string[] {
  const out = new Set(leftOut.filter(id => !trash.held.has(id)))
  for (const id of statement(db, 'SELECT block_id FROM trash', { pluck: true }).all() as string[]) {
    if (!trash.held.has(id)) out.add(id)
  }
  return [...out]
}

/**
 * `unwrittenBeside`'s answer for the blocks in `asked` alone, the ones a
 * save's writes may have moved in or out of the files (EA12b): each block
 * the index holds that the files leave out, holding rows, and the trash file
 * doesn't hold, and each trash row the trash file leaves out.
 */
function unwrittenAmong(db: Database, asked: readonly string[], carries: Carried, trash: RenderedTrash): string[] {
  if (asked.length === 0) return []
  const json = JSON.stringify(asked)
  const live = new Set(statement(db, 'SELECT id FROM blocks WHERE id IN (SELECT value FROM json_each(?))', { pluck: true }).all(json) as string[])
  const trashed = new Set(statement(db, 'SELECT block_id FROM trash WHERE block_id IN (SELECT value FROM json_each(?))', { pluck: true }).all(json) as string[])
  const holds = holdsRows(db)
  return asked.filter(id => {
    if (trash.held.has(id)) return false
    // A trash row the trash file leaves out, a block of its own or not.
    if (trashed.has(id)) return true
    return live.has(id) && !isAnchor(id) && !carries.has(id) && holds(id)
  })
}

/**
 * What the files leave out after a render (`org_unwritten`): every block
 * after a whole one; after one by file (EA12b), the blocks its writes may
 * have moved, and every block of the trash file when it rendered again
 * (`before`, the trash file the last save rendered).
 */
export function unwrittenAfter(
  db: Database,
  out: Pick<RenderedOrg, 'asked' | 'moved' | 'carries'>,
  trash: RenderedTrash,
  before: RenderedTrash | null,
): Unwritten {
  if (out.asked === null) return { all: unwrittenBeside(db, leftOut(db, out.carries), trash) }
  // What the files left out before, which a block placed again brings back;
  // and what lies under a block the files no longer carry, which goes with it.
  const asked = new Set([...out.asked, ...(statement(db, 'SELECT block_id FROM org_unwritten', { pluck: true }).all() as string[])])
  const gone = out.moved.filter(id => !out.carries.has(id))
  if (gone.length > 0) {
    for (const id of statement(db, 'WITH RECURSIVE under(id) AS (SELECT block_id FROM placements WHERE parent_id IN (SELECT value FROM json_each(?)) ' +
          'UNION SELECT p.block_id FROM placements p JOIN under ON p.parent_id = under.id) SELECT id FROM under', { pluck: true })
      .all(JSON.stringify(gone)) as string[]) {
      asked.add(id)
    }
  }
  if (trash !== before) {
    for (const id of statement(db, 'SELECT block_id FROM trash', { pluck: true }).all() as string[]) asked.add(id)
    for (const id of trash.held) asked.add(id)
    for (const id of before?.held ?? []) asked.add(id)
  }
  const ids = [...asked]
  return { asked: ids, left: unwrittenAmong(db, ids, out.carries, trash) }
}

/**
 * The trash file beside a session's index. A save renders it again when the
 * writes since the last touched what it reads, a block in or out of the
 * trash, a definition or a tag, and writes it, before the org file, when its
 * text changed. With `kept`, the last render outlives the launch
 * (`trash-kept.ts`, #1988): the session's close keeps it there, and the
 * next session's first save starts from it, when the index is still the one
 * it was rendered from.
 */
export class TrashFile {
  private last: RenderedTrash | null = null
  private refused = false

  constructor(
    private readonly db: Database,
    private readonly folder: string,
    private readonly kept: string | null = null,
  ) {
    if (kept !== null) this.last = takeKeptTrash(db, kept, trashRecord(db))
  }

  /** At the session's close, after its final save: the last render kept for the next launch, when it is the index's. */
  keep(): void {
    if (this.kept === null || !this.db.open) return
    try {
      keepTrash(this.db, this.kept, this.last, trashRecord(this.db))
    } catch (err) {
      console.error('[workspace] the trash file’s render could not be kept for the next launch:', err)
    }
  }

  /** The trash beside an org file carrying `written`, after writes that touched `touched`. */
  render(written: Carried, touched: Touched): RenderedTrash {
    if (this.last === null || this.reaches(this.last, touched)) this.last = renderTrash(this.db, written)
    return this.last
  }

  /** A render made elsewhere, a large save's in the jobs process (EA15b part 3): the next save compares with it. */
  take(trash: RenderedTrash): void {
    this.last = trash
  }

  /** The idle check's: rendered afresh, and written when the file lags it. */
  check(written: Carried): RenderedTrash {
    const fresh = renderTrash(this.db, written)
    if (this.last !== null && this.last.text !== fresh.text) {
      console.error('[workspace] the trash file lagged the index: a write it should have heard; written again')
    }
    this.last = fresh
    this.write(fresh)
    return fresh
  }

  /** Write `trash` when its text moved off the file this Mac left; refused when another writer changed the file. */
  write(trash: RenderedTrash, now: number = clockNow()): void {
    try {
      if (writeTrashFile(this.db, this.folder, trash, now)) {
        this.refused = false
        return
      }
      if (!this.refused) console.error(`[workspace] .aleph/${TRASH_FILE} changed outside Aleph, or is kept online only: it is left as it is`)
      this.refused = true
    } catch (err) {
      console.error(`[workspace] .aleph/${TRASH_FILE} could not be written:`, err)
    }
  }

  private reaches(last: RenderedTrash, touched: Touched): boolean {
    if (touched.globals) return true
    const ids = [...touched.blocks, ...touched.parents]
    if (ids.length === 0) return false
    if (ids.some(id => last.reads.has(id))) return true
    // Into the trash, or a definition or tag, whose names and keys it writes.
    return (
      statement(
        this.db,
        'WITH t(id) AS (SELECT value FROM json_each(?)) ' +
          'SELECT EXISTS (SELECT 1 FROM trash WHERE block_id IN (SELECT id FROM t)) ' +
          'OR EXISTS (SELECT 1 FROM property_definitions WHERE id IN (SELECT id FROM t)) ' +
          'OR EXISTS (SELECT 1 FROM placements WHERE parent_id = ? AND block_id IN (SELECT id FROM t))',
        { pluck: true },
      ).get(JSON.stringify(ids), TAGS_BLOCK_ID) === 1
    )
  }
}
