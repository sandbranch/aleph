// The trash file's last render, kept across a launch (backlog #1988).
//
// A session renders the trash file (`.aleph/trash.org`) again only when a
// write touched what its last render read (`TrashFile`, `workspace-trash.ts`).
// That render lived in memory alone, so the first save after a launch
// rendered the whole trash, one round of statements per heading, whatever
// it touched: about 4,100 statements for a trash of 700 headings. The
// session's close now keeps the render beside the index, in app data, as the
// writer keeps its copies of the folder's files (`LastWritten`), and the next
// open takes it back.
//
// A kept render is only ever taken for the index it was rendered from. It
// carries a stamp of the index as the close left it: the folder's record
// (`org_file_state`: its hash, size, time and load), the trash file's record,
// and the build. The close keeps it only when the index holds no edit the
// files lack and the trash file's record is this render's text. Every later
// write of the files' record (a save, an open's recovery after a crash, a
// rebuild, another computer's trash file taken) moves the stamp, and a new
// build changes it, so the render is dropped and the first save renders
// whole, as before. The open takes the file away as it reads it: a session
// that stops before its close leaves none for the next launch to trust.
// The idle check still renders the trash afresh after the saves, and heals
// a file that lags the index (`TrashFile.check`).

import type { Database } from 'better-sqlite3'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildStamp, hashText, readOrgFileState } from './org-file-state.js'
import type { FileRecord } from './workspace-files.js'
import type { RenderedTrash } from './org-sync/trash-render.js'

/** The file, in the index's folder in app data: never in the workspace folder, which syncs. */
const KEPT = 'trash-render.json'

/** The kept file's shape: one of another shape is dropped. 3 since it holds both the dates it read (#1944) and the places it names (#1983). */
const VERSION = 3

/** Where the session whose index lives in `indexDir` keeps the trash file's last render. */
export function keptTrashPath(indexDir: string): string {
  return join(indexDir, KEPT)
}

/** The index as a render is kept for: any write of the files' record, or another build, changes it. */
interface Stamp {
  files: string
  size: number
  writtenAt: number
  load: string
  trash: string | null
  trashAt: number | null
  build: string
}

interface KeptTrash {
  v: number
  stamp: Stamp
  entries: RenderedTrash['entries']
  held: string[]
  trashed: string[]
  reads: string[]
  /** `RenderedTrash.dates` as pairs (#1944): each year, month and day the render read, and whether the file carried it. */
  dates: Array<[string, boolean]>
  places: RenderedTrash['places']
}

/** The stamp of `db` now, beside the trash file's `record`; null while it holds an edit the files lack, or no record of them. */
function stampOf(db: Database, record: FileRecord | null): Stamp | null {
  const state = readOrgFileState(db)
  if (state === null || state.dirty) return null
  return {
    files: state.sha256,
    size: state.size,
    writtenAt: state.writtenAt,
    load: state.loadVersion,
    trash: record?.sha256 ?? null,
    trashAt: record?.writtenAt ?? null,
    build: buildStamp(),
  }
}

/** Whether a trash file of `text` is the one the stamp's record names: its hash, or no file for an empty trash. */
function recorded(stamp: Stamp, text: string): boolean {
  return stamp.trash === hashText(text) || (stamp.trash === null && text === '')
}

function sameStamp(a: Stamp, b: Stamp): boolean {
  return (
    a.files === b.files &&
    a.size === b.size &&
    a.writtenAt === b.writtenAt &&
    a.load === b.load &&
    a.trash === b.trash &&
    a.trashAt === b.trashAt &&
    a.build === b.build
  )
}

/**
 * Keep `trash` at `path`, when it is the render of `db` as it stands: no edit
 * the files lack, and the trash file's `record` its text. Otherwise any kept
 * render goes. Written whole through a rename: a stop leaves the old file or
 * the new.
 */
export function keepTrash(db: Database, path: string, trash: RenderedTrash | null, record: FileRecord | null): void {
  const stamp = trash === null ? null : stampOf(db, record)
  if (trash === null || stamp === null || !recorded(stamp, trash.text)) {
    rmSync(path, { force: true })
    return
  }
  const kept: KeptTrash = {
    v: VERSION,
    stamp,
    entries: trash.entries,
    held: [...trash.held],
    trashed: [...trash.trashed],
    reads: [...trash.reads],
    dates: [...trash.dates],
    places: trash.places,
  }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(kept), 'utf8')
    renameSync(tmp, path)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

/**
 * The render kept at `path`, taken away as it is read: the trash file's
 * render for `db` when its stamp is `db`'s now, with the trash file's
 * `record`; null otherwise.
 */
export function takeKeptTrash(db: Database, path: string, record: FileRecord | null): RenderedTrash | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    // why: no file is the common case, a session that kept none; any other failure is printed, and the first save renders the trash whole.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[workspace] the trash file’s kept render could not be read:', err)
    return null
  }
  rmSync(path, { force: true })
  let kept: KeptTrash
  try {
    kept = JSON.parse(raw) as KeptTrash
  } catch (err) {
    console.error('[workspace] the trash file’s kept render could not be parsed:', err)
    return null
  }
  const now = stampOf(db, record)
  if (kept.v !== VERSION || now === null || !sameStamp(kept.stamp, now)) return null
  const text = kept.entries.map((e) => e.text).join('')
  if (!recorded(now, text)) return null
  return {
    text,
    held: new Set(kept.held),
    trashed: new Set(kept.trashed),
    reads: new Set(kept.reads),
    dates: new Map(kept.dates),
    places: kept.places,
    entries: kept.entries,
  }
}
