// What a version changed, file by file (EA15b part 2e,
// docs/plans/ea15-the-budgets.md): each changed file's text before and after
// scanned by heading, and the blocks and pages that read differently. A
// commit names them in its message. The scan's cost is the files' size
// (182 ms at 56,000 blocks for the version after a rename's catch-up), so a
// large version's runs in the jobs process, which reads both texts from the
// repo itself; a small one's runs where the commit does. A commit that holds
// its process (the open's job, a quit, a switch) runs the large scan in place
// (macedotavares/aleph-backlog#1322). The large scan reads the texts in calls of git of 64 MB at most, a larger one alone, as bytes,
// each text made on its own (EA15b part 12, E87): 16 files a call, read as
// one text, passed git's 512 MB at a million blocks, where one Library
// month holds 116 million characters.

import { LIBRARY_BLOCK_ID, LIBRARY_DIR, changedSections, scanFile } from '@aleph/org'
import { createGit, maxOutput } from './git.js'
import { present } from '@aleph/shared'

/** A file a version changed: its blob before and after, null where the version has none. */
export interface ScanFile {
  path: string
  before: string | null
  after: string | null
}

export interface ScanJob {
  kind: 'scan'
  /** The bundled git, and the workspace's repo. */
  gitPath: string
  repo: string
  files: ScanFile[]
}

/** What a file's change changed: its node, the blocks that read differently, and the pages above them. */
export interface Scanned {
  path: string
  node: string
  blocks: string[]
  pages: string[]
}

/** The bytes of texts a large scan reads in one call of git, at most: a larger text is read alone. */
const SCAN_CALL_BYTES = 64 * 1024 * 1024

/** A version whose changed files' new texts pass this many characters has them scanned as a large one. */
const SCAN_JOB_CHARS = 1024 * 1024

/** A large version's scan, asked of whoever runs the commit's plan: answered as `Scanned[]` in JSON. */
export interface ScanCall {
  scan: ScanFile[]
}

/** What a scan asks as the commit's plan runs: the texts before, of git, or the whole of a large one. */
type ScanStep = ScanCall | { args: string[]; input: string }

/**
 * A version's changed files scanned, as a part of the commit's plan. `texts`
 * holds the new texts the commit wrote, by path. A file with none counts as
 * large, since its size isn't known here: one removed, whose old text may be
 * a whole month, and one the jobs process stored, which was large enough to
 * be read there. The large scan reads the sizes itself.
 */
export function* scanVersion(files: ScanFile[], texts: ReadonlyMap<string, string>): Generator<ScanStep, Scanned[], string> {
  const chars = files.reduce((n, { path }) => n + (texts.get(path)?.length ?? SCAN_JOB_CHARS), 0)
  if (chars >= SCAN_JOB_CHARS) return JSON.parse(yield { scan: files }) as Scanned[]
  const ids = files.flatMap(f => (f.before === null ? [] : [f.before]))
  const read = ids.length === 0 ? new Map<string, string>() : parseBatch(yield { args: ['cat-file', '--batch'], input: `${ids.join('\n')}\n` })
  for (const { path, after } of files) if (after !== null) read.set(after, present(texts.get(path)))
  return scanChanged(files, read)
}

/** `cat-file --batch`'s answer as each blob's text, by its id: each header names its size in bytes. */
export function parseBatch(out: string | Buffer): Map<string, string> {
  const bytes = typeof out === 'string' ? Buffer.from(out, 'utf8') : out
  const texts = new Map<string, string>()
  let at = 0
  while (at < bytes.length) {
    const eol = bytes.indexOf(10, at)
    if (eol === -1) break
    const [id, type, size] = bytes.toString('utf8', at, eol).split(' ')
    at = eol + 1
    if (type !== 'blob' || size === undefined) continue
    const end = at + Number(size)
    texts.set(present(id), bytes.toString('utf8', at, end))
    at = end + 1
  }
  return texts
}

/** Each of `files` scanned, its texts read from `texts` by blob. */
function scanChanged(files: readonly ScanFile[], texts: ReadonlyMap<string, string>): Scanned[] {
  return files.map(file => {
    const parent = file.path.startsWith(`${LIBRARY_DIR}/`) ? LIBRARY_BLOCK_ID : ''
    const a = scanFile(file.before === null ? '' : (texts.get(file.before) ?? ''), parent)
    const b = scanFile(file.after === null ? '' : (texts.get(file.after) ?? ''), parent)
    const c = changedSections(a.sections, b.sections)
    return { path: file.path, node: b.node !== '' ? b.node : a.node, blocks: [...c.blocks], pages: [...c.pages] }
  })
}

/** `cat-file --batch-check`'s answer: each blob's size in bytes, by its id. */
function parseSizes(out: string): Map<string, number> {
  const sizes = new Map<string, number>()
  for (const line of out.split('\n')) {
    const [id, type, size] = line.split(' ')
    if (type === 'blob' && size !== undefined) sizes.set(present(id), Number(size))
  }
  return sizes
}

/**
 * The large scan, in the jobs process or in place: the texts' sizes read first, then the files scanned a group at a
 * time, their texts read in calls of `callBytes` at most, a larger text
 * alone, so it holds one group's texts at a time. No call asks for more than
 * half of what git may answer.
 */
export function runVersionScan(job: ScanJob, callBytes = Math.min(SCAN_CALL_BYTES, maxOutput() / 2)): Scanned[] {
  const git = createGit(job.gitPath, job.repo)
  const blobsOf = (f: ScanFile) => [f.before, f.after].filter((id): id is string => id !== null)
  const all = [...new Set(job.files.flatMap(blobsOf))]
  const sizes = all.length === 0 ? new Map<string, number>() : parseSizes(git.runSync(['cat-file', '--batch-check'], `${all.join('\n')}\n`))
  const sizeOf = (id: string) => sizes.get(id) ?? 0
  /** The texts of `ids`, a call of git for each run of them that fits `callBytes`. */
  const read = (ids: readonly string[]): Map<string, string> => {
    const texts = new Map<string, string>()
    let call: string[] = []
    let bytes = 0
    const flush = () => {
      if (call.length === 0) return
      for (const [id, text] of parseBatch(git.runSyncBytes(['cat-file', '--batch'], `${call.join('\n')}\n`))) texts.set(id, text)
      call = []
      bytes = 0
    }
    for (const id of ids) {
      if (call.length > 0 && bytes + sizeOf(id) > callBytes) flush()
      call.push(id)
      bytes += sizeOf(id)
    }
    flush()
    return texts
  }
  const out: Scanned[] = []
  let group: ScanFile[] = []
  let bytes = 0
  const scan = () => {
    if (group.length === 0) return
    out.push(...scanChanged(group, read([...new Set(group.flatMap(blobsOf))])))
    group = []
    bytes = 0
  }
  for (const file of job.files) {
    const size = blobsOf(file).reduce((n, id) => n + sizeOf(id), 0)
    if (group.length > 0 && bytes + size > callBytes) scan()
    group.push(file)
    bytes += size
  }
  scan()
  return out
}
