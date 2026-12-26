// The files changed outside Aleph, read in the jobs process (EA15b part 4,
// docs/plans/ea15-the-budgets.md): each file whose size or time moved is read
// as bytes and hashed as it lies; one only touched answers with its record;
// one changed is cut against the text Aleph last wrote to it (`readInPart`,
// a list that changed at one end by its window, part 4c),
// its bytes staged as Aleph's next copy of it, and stored in History's
// repository, so the session reloads from the parts and holds neither text.
// A reload's cost on the main process is then what changed, whatever the
// file's size (E31, docs/efficiency-audit.md).
//
// The session sends the files here once their sizes pass `FOUND_JOB_BYTES`
// together; under it the fork costs more than the read, and the session
// reads them itself (`changedFiles`), as it does wherever the process is
// held. With `here`, a caller in the session's own process keeps each
// changed file's texts, and nothing is staged.
//
// A file's written mark is taken off as it is read (backlog #1845,
// docs/plans/sync-order.md): its blob, its text and its staged copy are the
// rest's, and a found file says what its mark names (`mark`).

import { isUtf8 } from 'node:buffer'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readInPart, splitWrittenMarkBytes, type PartRead } from '@aleph/org'
import { createGit } from './history/git.js'
import { blobId, blobOfBytes, type OrgFileRecord } from './org-file-state.js'
import { type FileMark } from './workspace-folder.js'

export interface FoundJob {
  kind: 'found'
  /** The workspace folder, Aleph's copies of what it last wrote to it, and where a save stages its texts. */
  folder: string
  copies: string
  staging: string
  /** A name no other write staging now takes. */
  label: string
  /** Each file whose size or time moved: its recorded blob, null for one the index doesn't record, and whether it is read in part. */
  files: Array<{ path: string; blob: string | null; inPart: boolean }>
  /** The bundled git and the workspace's repository, when this computer commits versions. */
  history: { gitPath: string; repo: string } | null
  /** Keep each changed file's text and stage nothing: the session's own process, which holds it anyway. */
  here?: boolean
}

export type FoundFile =
  | { path: string; state: 'gone' }
  /** A read that failed with anything but a missing file (#1345): the file keeps its rows, and is read again later. */
  | { path: string; state: 'unread'; code: string }
  | { path: string; state: 'same'; record: OrgFileRecord }
  | {
      path: string
      state: 'found'
      record: OrgFileRecord
      /** Its last line ends: a file still being written often doesn't. */
      ended: boolean
      /** The file and Aleph's copy of it, each cut down to what differs; null for a file read whole. */
      part: PartRead | null
      /** The text found and the copy's, kept only `here`. */
      text: string | null
      base: string | null
      bytes: Uint8Array | null
      /** Its bytes staged as Aleph's next copy, and whether History's repository holds them. */
      copy: string | null
      stored: boolean
      /** What its written mark says. */
      mark: FileMark
    }

/** The name of the `n`th copy a job labelled `label` stages, and whether `name` is one of them: the session removes those no reload took. */
const foundCopyName = (label: string, n: number): string => `${label}-${n}.copy.org`
export const isFoundCopy = (label: string, name: string): boolean => name.startsWith(`${label}-`) && name.endsWith('.copy.org')

export function runFoundJob(job: FoundJob): FoundFile[] {
  const out: FoundFile[] = []
  let n = 0
  for (const file of job.files) {
    const at = join(job.folder, file.path)
    let read: Buffer
    let stat: { size: number; mtimeMs: number }
    try {
      // The stamp first: a write that lands between the two leaves a stamp
      // older than the text, and the next listing reads the file again.
      stat = statSync(at)
      read = readFileSync(at)
    } catch (err) {
      // why: only a missing file is reported gone, and only a recorded one: the session keeps its rows (#2019). Any other failure is the file unread (#1345), which keeps its rows too.
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') out.push({ path: file.path, state: 'unread', code: code ?? 'unknown' })
      else if (file.blob !== null) out.push({ path: file.path, state: 'gone' })
      continue
    }
    const { body: bytes, mark } = splitWrittenMarkBytes(read)
    let blob = blobOfBytes(bytes)
    if (blob === file.blob) {
      out.push({ path: file.path, state: 'same', record: { blob, size: stat.size, mtimeMs: stat.mtimeMs } })
      continue
    }
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
    // Bytes that are no UTF-8 read as a text that encodes otherwise: its blob is the text's, as `changedFiles` has it.
    const asLies = isUtf8(bytes)
    if (!asLies) blob = blobId(text)
    if (blob === file.blob) {
      out.push({ path: file.path, state: 'same', record: { blob, size: stat.size, mtimeMs: stat.mtimeMs } })
      continue
    }
    let base: string | null = null
    if (file.inPart) {
      try {
        base = readFileSync(join(job.copies, file.path), 'utf8')
      } catch {
        // why: the copy of what Aleph last wrote only lets the file be read in part; with none, part stays null and the reload reads the file whole.
        base = null
      }
    }
    const part = base === null ? null : readInPart(base, text, { window: true })
    let copy: string | null = null
    let stored = false
    if (job.here !== true) {
      mkdirSync(job.staging, { recursive: true })
      copy = join(job.staging, foundCopyName(job.label, n++))
      writeFileSync(copy, asLies ? bytes : text)
      if (job.history !== null) {
        const git = createGit(job.history.gitPath, job.history.repo)
        stored = git.runSync(['hash-object', '-w', '--no-filters', '--', copy]).trim() === blob
      }
    }
    out.push({
      path: file.path,
      state: 'found',
      record: { blob, size: stat.size, mtimeMs: stat.mtimeMs },
      ended: text.length === 0 || text.endsWith('\n'),
      part,
      text: job.here === true ? text : null,
      base: job.here === true ? base : null,
      bytes: job.here === true && asLies ? bytes : null,
      copy,
      stored,
      mark: { base: mark, valid: mark === blob },
    })
  }
  return out
}
