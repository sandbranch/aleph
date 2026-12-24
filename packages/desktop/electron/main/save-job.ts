// A large save's render, in the jobs process (EA15b part 3,
// docs/plans/ea15-the-budgets.md, decisions 21 to 24).
//
// A save that names many blocks (a tag deleted from the rows that carry it,
// a thousand rows pasted) or reaches many files costs the main process its
// rows and its files, and holds every reached file's text there at once:
// 1,121 ms after a tag came off 5,110 rows at 100,000 blocks. Here it reads
// the index over a read-only connection, finds the files the recorded
// writes reach (`touchedFiles`, the writer's own), renders each whole and
// alone (`renderFiles`, the idle check's), stages the ones whose text moved,
// and answers with their blob ids, the trash file's render and what the
// files leave out. The session lands it in one tick, as any save
// (`saveAway` in `session/save.ts`). No file's text crosses between
// the processes.
//
// It renders a group of files at a time, stages the group and lets its
// texts go, keeping each file's ids for the trash file's render: 8 files a
// group, or fewer once the sizes the index records for them pass 32 M. The
// recorded sizes stand in for the texts' lengths, which a group's render
// only gives once it has run.
//
// Everything is read in one read transaction: the files, the trash file and
// what they leave out are the index as it stood at one moment, whatever is
// written while the job runs. A write made meanwhile is the next save's.

import { join } from 'node:path'
import Sqlite from 'better-sqlite3'
import type { Database } from 'better-sqlite3'
import { DB_FILENAME } from './db/index.js'
import { registerIndexFunctions } from './db/links.js'
import { registerQueryFunctions } from './db/query-functions.js'
import { EncodedText, readOrgFileRecords, type OrgFileRecord, type Unwritten } from './org-file-state.js'
import { renderFiles } from './org-sync/file-scope.js'
import { FilesCarry } from './org-sync/files-carry.js'
import { idsIn } from './org-sync/text-parts.js'
import { touchedFiles, type SaveAsk } from './org-sync/org-writer.js'
import { yearsOf } from './org-sync/year-files.js'
import { renderTrash, type RenderedTrash } from './org-sync/trash-render.js'
import { stageTextsSync, unstage } from './workspace-folder.js'
import { unwrittenAfter } from './workspace-trash.js'
import { deferLabels } from './services/labels.js'

/** The files a group renders at most (decision 23). */
export const SAVE_GROUP_FILES = 8
/** A group closes once its files' recorded sizes pass this. */
const SAVE_GROUP_CHARS = 32 * 1024 * 1024

export interface SaveJob extends SaveAsk {
  kind: 'save'
  /** The workspace's index folder in app data. */
  dir: string
  /** Where a save stages its files. */
  staging: string
  /** Names its staged files apart from every other save's. */
  label: string
  /** Whether this computer writes the files: the texts that changed are staged. */
  writes: boolean
}

export interface SavedAway {
  /**
   * Each file the save reached: its text's blob id, null for a file the
   * render writes nothing to, and whether that differs from the index's
   * record. Null when the files hold a shape a render alone can't scope:
   * the session renders the folder whole.
   */
  files: Array<{ path: string; blob: string | null; changed: boolean }> | null
  /** The staged file and the staged copy of each text that changed, by path; null with none staged. */
  staged: { files: Array<[string, string]>; copies: Array<[string, string]> } | null
  trash: RenderedTrash | null
  unwritten: Unwritten | null
  /** Each live definition's drawer key, as the job read them. */
  keys: Array<[string, string]>
  /** For the log: the files rendered, their characters, the job's own times in ms, and its heap at the end. */
  rendered: number
  chars: number
  ms: { reach: number; render: number; stage: number; trash: number }
  heapMB: number
}

export function runSaveJob(job: SaveJob): SavedAway {
  const db = new Sqlite(join(job.dir, DB_FILENAME), { readonly: true, fileMustExist: true })
  try {
    // The serializer's reads may call the index's registered functions.
    registerIndexFunctions(db)
    registerQueryFunctions(db)
    // A typing's labels wait in the main process, keyed by its connection: this one takes them as they stand (#1789).
    for (const [id, from] of job.deferred) deferLabels(db, id, from)
    return db.transaction(() => renderAway(db, job))()
  } finally {
    try {
      db.close()
    } catch {
      // why: the job's handle is read-only, so a failed close leaves nothing unwritten, and the job's process ends with it.
    }
  }
}

/** `paths` in groups of `SAVE_GROUP_FILES` at most, a group closed early once its files' recorded sizes pass `SAVE_GROUP_CHARS`. */
function groupsOf(paths: readonly string[], records: ReadonlyMap<string, OrgFileRecord>): string[][] {
  const groups: string[][] = []
  let group: string[] = []
  let size = 0
  for (const path of paths) {
    group.push(path)
    size += records.get(path)?.size ?? 0
    if (group.length < SAVE_GROUP_FILES && size <= SAVE_GROUP_CHARS) continue
    groups.push(group)
    group = []
    size = 0
  }
  if (group.length > 0) groups.push(group)
  return groups
}

function renderAway(db: Database, job: SaveJob): SavedAway {
  const start = performance.now()
  const reached = touchedFiles(db, job.recorded, job.keys === null ? null : new Map(job.keys))
  const keys = [...reached.keys]
  const records = readOrgFileRecords(db)
  const ms = { reach: performance.now() - start, render: 0, stage: 0, trash: 0 }
  const files: NonNullable<SavedAway['files']> = []
  /** Each rendered file's ids, null for one the render writes nothing to: all that is kept of its text. */
  const ids = new Map<string, ReadonlySet<string> | null>()
  const staged: NonNullable<SavedAway['staged']> = { files: [], copies: [] }
  let chars = 0
  let groups = 0
  const heapMB = () => Math.round(process.memoryUsage().heapUsed / 1_048_576)

  /** Render `paths` a group at a time, each group staged before the next is read; false for a shape a render alone can't scope. */
  const render = (paths: readonly string[]): boolean => {
    for (const group of groupsOf(paths, records)) {
      const at = performance.now()
      const texts = renderFiles(db, group)
      if (texts === null) return false
      const rendered = performance.now()
      ms.render += rendered - at
      const bytes = new Map<string, Uint8Array>()
      for (const [path, text] of texts) {
        const encoded = text === null ? null : new EncodedText(text)
        const blob = encoded?.blobNow() ?? null
        const record = records.get(path)
        const changed = blob === null ? record !== undefined : record?.blob !== blob
        files.push({ path, blob, changed })
        ids.set(path, text === null ? null : idsIn(text))
        chars += text?.length ?? 0
        if (changed && encoded !== null && job.writes) bytes.set(path, encoded.bytes)
      }
      if (bytes.size > 0) {
        const group = stageTextsSync(job.staging, `${job.label}g${groups}`, bytes)
        staged.files.push(...group.files)
        staged.copies.push(...group.copies)
      }
      groups++
      ms.stage += performance.now() - rendered
    }
    return true
  }
  const unscoped = (): SavedAway => {
    unstage({ files: new Map(staged.files), copies: new Map(staged.copies) })
    return { files: null, staged: null, trash: null, unwritten: null, keys, rendered: 0, chars: 0, ms, heapMB: heapMB() }
  }

  if (!render([...new Set([...reached.paths, ...job.forced])])) return unscoped()
  // A month's file that went or came may take its year's with it.
  if (!render(yearsOf(ids, records).filter(path => !ids.has(path)))) return unscoped()

  const at = performance.now()
  const carries = FilesCarry.ofIds(db, ids)
  const trash = renderTrash(db, carries)
  // With no trash file to compare with, every block the trash holds is asked about again.
  const unwritten = unwrittenAfter(db, { asked: reached.asked, moved: reached.moved, carries }, trash, null)
  ms.trash = performance.now() - at
  return {
    files,
    staged: staged.files.length === 0 ? null : staged,
    trash,
    unwritten,
    keys,
    rendered: files.length,
    chars,
    ms,
    heapMB: heapMB(),
  }
}
