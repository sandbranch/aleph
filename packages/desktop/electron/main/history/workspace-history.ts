// A workspace's history: every version of its folder of org files, kept in
// a git repo of Aleph's own (H1, docs/plans/history.md; by file since EA12a,
// docs/plans/ea12-the-folder-of-org-files.md), with a copy the workspace
// folder carries (V2, docs/plans/v2-self-contained-workspace.md).
//
//   <userData>/workspaces/<key>/history.git   bare, one branch, the folder's files per tree
//   <folder>/.aleph/history/2026-11.bundle    a git bundle a month: what the months before lack
//
// Aleph commits the texts it wrote through git's plumbing (`hash-object`,
// `mktree`, `commit-tree`, `update-ref`), so git never reads or writes the
// workspace folder. A commit takes HEAD's tree and the files that changed
// since: it hashes those alone, and makes again the trees above them
// (`calendar/`'s, `library/`'s, the root's). Files whose blobs are HEAD's
// make no commit. Each commit's message names its writer, the build, the
// blocks whose own lines or child list changed (`Blocks:`) and every page
// above them (`Pages:`), read from the changed files, so a node's versions
// are one `git log --grep`. A large version's files are scanned in the jobs
// process (`./version-scan.ts`, EA15b part 2e), which reads both sides from
// the repo; a small one's, and any the process waits for, where the commit runs.
//
// Commits during the session run in child processes, one at a time, in the
// order they were asked for; at quit and at a switch every one still waiting
// runs while the process waits, in the same order. Each ends in a
// compare-and-swap of the branch, so a commit that lost a race to a newer
// one is dropped, never written over it.
// History never holds up a save: a failure is logged, and the next commit
// point tries again.
//
// The bundles are how the versions move with the folder: to a new Mac, to a
// moved folder's new key, into a zip. The open reads them in, in name order,
// before anything is committed, and a repo that lacks a bundle's versions
// fetches them: the branch moves forward when the bundle's descends from
// it, and a line that has diverged is kept under a ref of its own, which
// every later bundle carries. A write builds the bundle of the month it
// runs in alone (EA12d, docs/plans/ea12-the-folder-of-org-files.md; E20):
// the refs whose tips the months before don't reach, with the commits since
// their heads, so the bundles before stay as written and iCloud uploads a
// month of versions. It runs at close, after the last commit, and on the
// session's timer, built in app data and renamed in, since `git bundle
// create` takes a lock beside its output. A write is skipped when its refs
// are the month's bundle's already, and while that bundle holds versions
// the repo couldn't read in: writing over it would lose them.
//
// With other computers in the folder (EA13c, docs/plans/ea13-devices-in-sync.md,
// §10), one History: the computer that writes the files commits the
// versions and writes the bundles, naming the version its last bundle holds;
// the others commit nothing and read its bundles in as they land, so History
// on each shows the same versions. A computer takes the role once it holds
// the version the last writer named, so the versions keep one line. The
// computer giving the role up writes its bundle in a child process, and the
// one taking it reads the folder's copy in a child process while the role
// waits (E103, docs/plans/e103-role-handover.md): neither holds the process.
import { copyFileSync, existsSync, mkdirSync, promises as fsp, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { auditScope } from '../audit.js'
import { dirname, join } from 'node:path'
import {
  CALENDAR_DIR,
  DAYS_BLOCK_ID,
  LIBRARY_DIR,
  ROOT_BLOCK_ID,
  joinFolder,
  scanFile,
} from '@aleph/org'
import { blobId } from '../org-file-state.js'
import { SETTINGS_DIR } from '../workspace-settings.js'
import { writeWhole, type FolderChanges, type FolderTexts } from '../workspace-folder.js'
import { createGit, type Git } from './git.js'
import { parseBatch, scanChanged, type ScanFile, type Scanned } from './version-scan.js'
import type { HistoryEntry, HistoryPort } from '../services/context.js'

export const HISTORY_REPO = 'history.git'
const BRANCH = 'refs/heads/main'
const NO_COMMIT = '0'.repeat(40)
/** A line of versions from the bundle that diverged from the branch: one ref each, named by its last commit. */
const KEPT = 'refs/kept/'
/** The git commands every step of a write runs: the branch's commit, and a ref moved. */
const branchHead = () => ({ args: ['for-each-ref', '--format=%(objectname)', BRANCH] })
const updateRef = (...names: string[]) => ({ args: ['update-ref', ...names] })
/**
 * Where a bundle is built in app data. Close builds under a name of its
 * own: a background write it stops may still hold its lock for a moment.
 * So does the role's hand-over in the background, which a quit's hand-over
 * stops (E103).
 */
const BUILD = {
  background: 'history-background.bundle',
  close: 'history-close.bundle',
  handOver: 'history-handover.bundle',
  handOverBackground: 'history-handover-background.bundle',
}
/**
 * Where a commit's texts wait for `hash-object`, in app data, one folder a
 * driver as the bundle's builds: a background commit still running when
 * close commits reads its own texts.
 */
const TEXT = { background: 'history-background', close: 'history-close' }
import { hostTimeZone, wallTime, type HistoryWriter, present, now } from '@aleph/shared'
export type { HistoryWriter }

/** The workspace folder's copy of its history: a bundle a month. */
export function historyBundleDir(workspaceDir: string): string {
  return join(workspaceDir, SETTINGS_DIR, 'history')
}
const BUNDLE_NAME = /^\d{4}-\d{2}\.bundle$/u

/** The month bundles in `dir` (`historyBundleDir`), by name, in the order they are read. */
export function historyBundles(dir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) { // why: a folder with no history copy yet has no bundles; any other failure is printed, since the versions it holds go unread.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[history] the folder’s copy of the history could not be listed:', err)
    return []
  }
  return names.filter(name => BUNDLE_NAME.test(name)).sort()
}

/** The bundle a write at `ms` builds: its month's, in `zone`. */
export function monthBundle(ms: number, zone: string): string {
  const { y, m } = wallTime(ms, zone)
  return `${y}-${String(m).padStart(2, '0')}.bundle`
}

export interface HistoryOptions {
  /** The bundled git. */
  gitPath: string
  /** The workspace's index folder in app data; the repo is `history.git` in it. */
  dir: string
  /** This build (`buildStamp`), named in every commit. */
  build: string
  /**
   * The workspace folder's copy of the history (`historyBundleDir`): read in
   * at open, written at close and by `bundle()`. None is kept without it.
   */
  bundles?: string
  /**
   * The folder's bundles were read into the repo moments ago — the jobs
   * process's open did it (EA15b part 8) — so the open skips its own
   * synchronous read-in, a stretch of git spawns that held the process. The
   * next background write or take reads them again.
   */
  bundlesRead?: boolean
  /** The workspace's home zone, which names a write's month; the Mac's without it. */
  zone?: string
  /**
   * Whether this computer commits versions and writes the folder's bundles
   * now: the one that writes the files (EA13b, EA13c,
   * docs/plans/ea13-devices-in-sync.md, §6, §10); always, without it.
   */
  writes?: () => boolean
  /** A bundle written or found current: the version it holds, which the writer names (EA13c). */
  bundled?: (head: string) => void
  /** A read of the folder's bundles a version's check waits on ended (`checkVersion`, E103): the role can ask again. */
  readIn?: () => void
  /**
   * The scan of a large version's changed files, in the jobs process
   * (EA15b part 2e, `./version-scan.ts`); without it, or when it fails, the
   * commit scans them itself.
   */
  scan?: (files: ScanFile[]) => Promise<Scanned[]>
  now?: () => number
}

/** Past this many loose objects (three a commit), the repo is packed. */
const LOOSE_OBJECTS = 60
/** Or past this many KiB of them: a large file's versions are big until packed. */
const LOOSE_KIB = 32 * 1024

/** The commit as the generator asks for it: a git command and its input. */
interface GitCall {
  args: string[]
  input?: string
  /** The commit's date, in ms: when its text was saved. */
  date?: number
}

/**
 * Or texts written for git to read: through the thread pool in the
 * background (EA15b, part 1c), holding the process otherwise.
 */
interface TextsCall {
  texts: ReadonlyArray<readonly [file: string, text: string]>
}

/**
 * Or a file moved into place: a bundle built in app data renamed into the
 * folder, through the thread pool in the background (E103: replacing a
 * month's bundle of 1.9 GB took 285 ms on the main process).
 */
interface MoveCall {
  move: { from: string; to: string }
}

type PlanStep = GitCall | TextsCall | ScanCall | MoveCall

/** The scan of a version's changed files, asked of the jobs process: answered as JSON, or '' for the commit to scan them. */
interface ScanCall {
  scan: ScanFile[]
}

/** A version whose changed files' new texts pass this many characters has them scanned in the jobs process. */
const SCAN_JOB_CHARS = 1024 * 1024

/** A version's files: each one's blob, by its path in the folder. */
type Tree = Map<string, string>

interface Committed {
  commit: string
  tree: Tree
}

/**
 * What a commit takes: the files that changed since HEAD (a text, or null
 * for one gone), with the blob ids a save hashed already (EA15b, part 1c),
 * or the whole folder (`all`), whatever HEAD holds. `stored` names the
 * files whose blob the repository holds already, written there by the jobs
 * process that read them (EA15b part 4, `found-job.ts`): each comes with
 * its blob id and no text.
 */
type Asked = { changes: FolderChanges; blobs?: ReadonlyMap<string, string>; stored?: ReadonlySet<string> } | { all: FolderTexts }

/** A commit asked for and not done yet. */
interface Waiting {
  asked: Asked
  writer: HistoryWriter
  at: number
  done: boolean
  /** Committed by a commit that held the process (a handover, a close) while it ran in the background. */
  taken: boolean
  /**
   * The commit as its own plan (an open's catch-up, EA15b part 8), computed
   * from HEAD when it runs; `asked` is unused beside it.
   */
  plan?: (textDir: string) => Generator<PlanStep, Committed | null, string>
}

/** A month's bundle as this session last read it in or wrote it. */
interface Bundled {
  /** Its refs, a `<commit> <ref>` line each, sorted. */
  refs: string
  /** Its file's size and time: another Mac's write changes it. */
  stamp: string
  /** Whether the repo holds its versions: a bundle read in or written. */
  read: boolean
}

/**
 * A version's first line, a whole sentence per case (docs/plans/copy-rewrite.md):
 * how many nodes changed, and where the change came from when it wasn't Aleph.
 * `History starts` also marks the first version for `parseEntry`.
 */
function summaryOf(writer: HistoryWriter, first: boolean, n: number): string {
  if (first) return 'History starts'
  const count = n.toLocaleString('en')
  if (writer === 'outside') return n === 0 ? 'The files changed outside Aleph' : n === 1 ? '1 node changed outside Aleph' : `${count} nodes changed outside Aleph`
  if (writer === 'phone') return n === 0 ? 'The files changed on the phone' : n === 1 ? '1 node changed on the phone' : `${count} nodes changed on the phone`
  return n === 0 ? 'The files changed' : n === 1 ? '1 node changed' : `${count} nodes changed`
}

function message(writer: HistoryWriter, build: string, first: boolean, blocks: Set<string>, pages: Set<string>): string {
  const n = blocks.size
  const lines = [summaryOf(writer, first, n), '', `Writer: ${writer}`, `Build: ${build}`]
  if (!first) {
    if (n > 0) lines.push(`Blocks: ${[...blocks].join(' ')}`)
    if (pages.size > 0) lines.push(`Pages: ${[...pages].join(' ')}`)
  }
  return `${lines.join('\n')}\n`
}

/** Read a commit's message back into its writer and lists. */
function parseEntry(commit: string, at: number, body: string): HistoryEntry {
  const field = (name: string) => {
    const line = body.split('\n').find(l => l.startsWith(`${name}: `))
    return line === undefined ? null : line.slice(name.length + 2)
  }
  const first = body.startsWith('History starts')
  const named = field('Writer')
  const writer: HistoryWriter = named === 'outside' || named === 'phone' ? named : 'aleph'
  const list = (name: string) => (field(name) ?? '').split(' ').filter(s => s !== '')
  return { commit, at, writer, blocks: first ? null : list('Blocks'), pages: first ? [] : list('Pages') }
}

export class WorkspaceHistory implements HistoryPort {
  private readonly git: Git
  /** Upkeep's own runner, and the background bundle's: close stops them, never a commit. */
  private readonly upkeepGit: Git
  private readonly opts: HistoryOptions
  private readonly now: () => number
  /** HEAD as this session last committed it, with the scan of its text. */
  private head: Committed | null = null
  /** The commits asked for, run one after another. */
  private chain: Promise<void> = Promise.resolve()
  /** Those not done yet, which close commits while the process waits. */
  private waiting: Waiting[] = []
  /** What the saves wrote since the last commit, file by file. */
  private pending: Map<string, string | null> | null = null
  /** The blob id of each pending text, as its save hashed it. */
  private pendingBlobs = new Map<string, string>()
  private pendingSince: number | null = null
  private closed = false
  /** The folder's bundles as last read in or written, by name; null until they are read in. */
  private bundled: Map<string, Bundled> | null = null
  private bundleTimer: NodeJS.Timeout | null = null
  /**
   * A read of the folder's bundles running in the background (EA13c): the
   * versions the writer made since, or the version a computer taking the
   * role checks for (E103). One at a time.
   */
  private reading: Promise<void> | null = null
  /** A version's check found a read running that was no check of its own: the next read's end tells the role. */
  private checkWaits = false
  /** The versions a check found the repo holds. */
  private readonly held = new Set<string>()
  /** Each version's check's last answer, while a newer read runs. */
  private readonly lastAnswer = new Map<string, boolean>()
  /** A quit's hand-over, holding the process, took over from the one in the background: its failure is no loss. */
  private superseded = false
  /**
   * The open moved the branch to a bundle's in the folder (a new Mac, a moved
   * folder, another Mac's versions): the last version was written
   * elsewhere, so a file that differs from it changed outside Aleph.
   */
  fromBundle = false

  private constructor(git: Git, opts: HistoryOptions) {
    this.git = git
    this.upkeepGit = createGit(opts.gitPath, join(opts.dir, HISTORY_REPO))
    this.opts = opts
    this.now = opts.now ?? now
  }

  /**
   * Open the workspace's history, made if it is new, with the folder's
   * bundles read in; null when git can't run.
   */
  static open(opts: HistoryOptions): WorkspaceHistory | null {
    const repo = join(opts.dir, HISTORY_REPO)
    const git = createGit(opts.gitPath, repo)
    try {
      if (!existsSync(join(repo, 'HEAD'))) {
        git.runSync(['init', '--bare', '--quiet', '--template=', '--initial-branch=main'])
        // Aleph packs the repo itself, off the main process.
        git.runSync(['config', 'gc.auto', '0'])
      }
    } catch (err) {
      console.error('[history] git did not start; no history is kept this session:', err)
      return null
    }
    const history = new WorkspaceHistory(git, opts)
    if (opts.bundles !== undefined && opts.bundlesRead !== true) history.fromBundle = history.driveSync(history.readBundles(opts.bundles))
    return history
  }

  /** What a save wrote, file by file, with the blob ids it hashed. It is committed at the next commit point. */
  saved(changes: FolderChanges, blobs?: ReadonlyMap<string, string>): void {
    if (changes.size === 0) return
    this.pending ??= new Map()
    for (const [path, text] of changes) {
      this.pending.set(path, text)
      const blob = blobs?.get(path)
      if (blob === undefined) this.pendingBlobs.delete(path)
      else this.pendingBlobs.set(path, blob)
    }
    this.pendingSince ??= this.now()
  }

  /** How long the pending text has waited, in ms; 0 when there is none. */
  pendingFor(): number {
    return this.pendingSince === null ? 0 : this.now() - this.pendingSince
  }

  /** Commit what the saves wrote, in the background. */
  commitPending(): void {
    const taken = this.takePending()
    if (taken !== null) this.ask(taken, 'aleph')
  }

  /**
   * Let go of what the saves wrote since the last commit, uncommitted: they
   * may hold a file half caught up after a rename (EA15b part 2c), and the
   * version that follows the catch-up (`catchUp`) takes every file the index
   * records, these among them.
   */
  dropPending(): void {
    this.takePending()
  }

  /**
   * Commit the files that changed, as `writer`, in the background, after
   * what was asked before; `blobs`, the ids a save hashed. A path of
   * `stored` has its blob in the repository already, named in `blobs`: its
   * text here is unread, and the commit writes none (EA15b part 4).
   */
  record(changes: FolderChanges, writer: HistoryWriter, blobs?: ReadonlyMap<string, string>, stored?: ReadonlySet<string>): void {
    this.ask(blobs === undefined ? { changes } : stored === undefined || stored.size === 0 ? { changes, blobs } : { changes, blobs, stored }, writer)
  }

  /** Commit the whole folder as `writer`, whatever HEAD holds: an open's, which read every file. */
  recordAll(files: FolderTexts, writer: HistoryWriter): void {
    this.ask({ all: files }, writer)
  }

  /** Whether this computer commits versions now (EA13c). */
  private commits(): boolean {
    return this.opts.writes?.() !== false
  }

  private ask(asked: Asked, writer: HistoryWriter): void {
    if (this.closed || !this.commits()) return
    const item: Waiting = { asked, writer, at: this.now(), done: false, taken: false }
    this.queue(item, 'history-commit', async () => {
      const made = await this.drive(this.plan(asked, writer, item.at, join(this.opts.dir, TEXT.background)))
      if (made !== null) await this.upkeep()
    }, '[history] a version was not kept:')
  }

  /**
   * `item` run on the chain, behind what was asked before it, as `scope`;
   * nothing when a commit that held the process (a close, a handover) took
   * it first. `failed` begins the error's line when it throws.
   */
  private queue(item: Waiting, scope: string, run: () => Promise<void>, failed: string): void {
    this.waiting.push(item)
    this.chain = this.chain
      .then(() => auditScope(scope, async () => {
        if (this.closed || item.done) return
        try {
          await run()
        } finally {
          item.done = true
          this.waiting = this.waiting.filter(w => w !== item)
        }
      }))
      .catch((err: unknown) => {
        // A commit close or a handover made while this one ran wins the race: no loss.
        if (!this.closed && !item.taken) console.error(failed, err)
      })
  }

  /**
   * Commit the files that changed as `writer` now, holding the process: at
   * quit and at a switch, and for an outside edit settled then. A background
   * commit still running is left to lose its race.
   */
  recordSync(changes: FolderChanges, writer: HistoryWriter, at = this.now()): void {
    if (this.closed) return
    // What was asked before goes first.
    this.drainSync()
    this.commitSync({ changes }, writer, at)
  }

  /**
   * At an open: what Aleph last wrote, when HEAD lacks it (a crash before
   * its commit), committed behind the chain, as the background commits are
   * (EA15b part 8): a git spawn holds the process longer than a frame, and
   * the open's path stays clear. A close before it ran commits it while the
   * process waits (`drainSync`). `blobs` names each file the index recorded; `copyOf`, where Aleph's copy
   * of one HEAD holds otherwise lies: git reads it there, and the jobs process scans it, so no heap holds a month (E107).
   */
  catchUp(blobs: ReadonlyMap<string, string>, copyOf: (path: string) => string | null): void {
    if (this.closed || blobs.size === 0 || !this.commits()) return
    const at = this.now()
    const item: Waiting = {
      asked: { changes: new Map() },
      writer: 'aleph',
      at,
      done: false,
      taken: false,
      plan: textDir => this.catchUpPlan(blobs, copyOf, at, textDir),
    }
    this.queue(item, 'history-commit', async () => {
      const made = await this.drive(present(item.plan)(join(this.opts.dir, TEXT.background)))
      if (made !== null) await this.upkeep()
    }, '[history] a version was not kept:')
  }

  /** The catch-up's commit, from HEAD as it stands when it runs; nothing when HEAD holds every blob. */
  private *catchUpPlan(
    blobs: ReadonlyMap<string, string>,
    copyOf: (path: string) => string | null,
    at: number,
    textDir: string,
  ): Generator<PlanStep, Committed | null, string> {
    let tree: Tree
    let head: string
    try {
      head = (yield branchHead()).trim()
      tree = head === '' ? new Map() : this.head?.commit === head ? this.head.tree : parseTree(yield { args: ['ls-tree', '-r', '-z', head] })
    } catch (err) {
      console.error('[history] HEAD could not be read; the files are not checked against it:', err)
      return null
    }
    const differ = [...blobs].filter(([path, blob]) => tree.get(path) !== blob).map(([path]) => path)
    const gone = [...tree.keys()].filter(path => !blobs.has(path))
    if (differ.length === 0 && gone.length === 0) return null
    const copies = differ.filter(path => copyOf(path) !== null)
    const hashed = copies.length === 0 ? [] : (yield { args: ['hash-object', '-w', '--no-filters', '--stdin-paths'], input: `${copies.map(copyOf).join('\n')}\n` }).trim().split('\n')
    const changes = new Map<string, string | null>([...copies.map(path => [path, ''] as const), ...gone.map(path => [path, null] as const)])
    return yield* this.plan({ changes, blobs: new Map(copies.map((path, i) => [path, hashed[i] ?? ''])), stored: new Set(copies) }, 'aleph', at, textDir)
  }

  private commitSync(asked: Asked, writer: HistoryWriter, at: number): void {
    if (!this.commits()) return
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        this.driveSync(this.plan(asked, writer, at, join(this.opts.dir, TEXT.close)))
        return
      } catch (err) {
        // A background commit moved the branch first: plan again from it.
        this.head = null
        if (attempt === 1) console.error('[history] a version was not kept:', err)
      }
    }
  }

  /** Commit what is waiting and what is pending now, holding the process. */
  flushSync(): void {
    if (this.closed) return
    this.drainSync()
    const taken = this.takePending()
    if (taken !== null) this.commitSync(taken, 'aleph', this.now())
  }

  /** Write the month's bundle in the background, after the commits asked for so far. */
  bundle(): void {
    const dir = this.opts.bundles
    if (this.closed || dir === undefined || !this.commits()) return
    this.chain = this.chain
      .then(() => this.drive(this.writeBundle(dir, join(this.opts.dir, BUILD.background)), this.upkeepGit))
      .catch((err: unknown) => {
        if (!this.closed) console.error('[history] the folder’s copy of the history was not written:', err)
      })
  }

  /**
   * The role given up (EA13c, E103): the month's bundle written in a child
   * process, after the commits asked for so far, and moved into the folder
   * only while `land` says this computer's tenure still holds, so a bundle
   * late past the role's wait never lands over the next writer's. The
   * version it holds is named (`bundled`) once it lands. Settles when the
   * hand-over ends, rejected when it failed.
   */
  handOver(land: () => boolean): Promise<void> {
    const dir = this.opts.bundles
    if (this.closed || dir === undefined) return Promise.resolve()
    this.superseded = false
    const step = this.chain.then(() =>
      auditScope('history-handover', () => this.drive(this.writeBundle(dir, join(this.opts.dir, BUILD.handOverBackground), land), this.upkeepGit)),
    )
    this.chain = step.catch((err: unknown) => {
      if (!this.closed && !this.superseded) console.error('[history] the folder’s copy of the history was not written at the handover:', err)
    })
    return step
  }

  /**
   * The role given up at a close: what waits committed and the month's
   * bundle written now, holding the process, so the next writer's versions
   * follow this one's. A hand-over in the background is stopped first.
   */
  handOverNow(): void {
    if (this.closed || this.opts.bundles === undefined || !this.commits()) return
    this.superseded = true
    this.upkeepGit.stopAll()
    this.flushSync()
    try {
      this.driveSync(this.writeBundle(this.opts.bundles, join(this.opts.dir, BUILD.handOver)))
    } catch (err) {
      console.error('[history] the folder’s copy of the history was not written at the handover:', err)
    }
  }

  /**
   * The folder's bundles read in, in the background, on a computer that
   * doesn't write them (EA13c): the versions the writer made since come in.
   */
  takeBundles(): void {
    const dir = this.opts.bundles
    if (this.closed || dir === undefined || this.commits() || this.reading !== null) return
    this.reading = this.drive(this.readBundles(dir), this.upkeepGit)
      .then(() => {})
      .catch((err: unknown) => {
        if (!this.closed) console.error('[history] the folder’s copy of the history could not be read in:', err)
      })
      .finally(() => {
        this.reading = null
        if (this.checkWaits && !this.closed) {
          this.checkWaits = false
          this.opts.readIn?.()
        }
      })
  }

  /**
   * Whether the repo holds `commit`, the version the last writer named,
   * answered at once (E103): `'reading'` while the folder's bundles are read
   * in, in a child process, the first time it is asked; after that the
   * last answer while a new read runs. The read's end calls `readIn`.
   */
  checkVersion(commit: string): boolean | 'reading' {
    if (this.closed) return false
    if (this.held.has(commit)) return true
    if (this.reading === null) {
      this.reading = auditScope('history-read', () => this.drive(this.versionPlan(commit), this.upkeepGit))
        .catch((err: unknown) => { if (!this.closed) console.error('[history] the version the last writer named could not be checked; the version reads as not held:', err); return false })
        .then(holds => {
          this.lastAnswer.set(commit, holds)
          if (holds) this.held.add(commit)
        })
        .finally(() => {
          this.reading = null
          this.checkWaits = false
          if (!this.closed) this.opts.readIn?.()
        })
    } else this.checkWaits = true
    return this.lastAnswer.has(commit) ? false : 'reading'
  }

  /** Whether the repo reaches `commit`, the folder's bundles read in first when it doesn't. */
  private *versionPlan(commit: string): Generator<GitCall, boolean, string> {
    if (yield* this.reaches([commit])) return true
    if (this.opts.bundles !== undefined) yield* this.readBundles(this.opts.bundles)
    return yield* this.reaches([commit])
  }

  /**
   * The role taken (EA13c): the branch follows the version the last writer
   * named. A line this computer made apart from it (two computers that met
   * for the first time, each keeping its open's version) is kept beside, as
   * a diverged line from a bundle is. It waits its turn behind the commits
   * asked before it, and the commits asked after it follow it; a close runs
   * it still waiting, in its turn (E103).
   */
  follow(commit: string): void {
    if (this.closed) return
    const item: Waiting = {
      asked: { changes: new Map() },
      writer: 'aleph',
      at: this.now(),
      done: false,
      taken: false,
      plan: () => this.followThen(commit),
    }
    this.queue(item, 'history-read', async () => {
      await this.drive(present(item.plan)(''))
    }, '[history] the versions could not follow the last writer’s:')
  }

  /** `followPlan`, as a waiting item's plan: it commits nothing. */
  private *followThen(commit: string): Generator<PlanStep, Committed | null, string> {
    yield* this.followPlan(commit)
    return null
  }

  private *followPlan(commit: string): Generator<GitCall, void, string> {
    // Not here after the role's wait: the line stays as it is.
    if (!(yield* this.reaches([commit]))) return
    const main = (yield branchHead()).trim()
    if (main === commit || (main !== '' && (yield* this.holds(main, commit)))) return
    if (main !== '') yield updateRef(`${KEPT}${main}`, main)
    yield updateRef(BRANCH, commit, main === '' ? NO_COMMIT : main)
    this.head = null
    console.log(`[history] the versions follow the last writer’s${main === '' ? '' : `; this computer’s own kept as ${KEPT}${main}`}`)
  }

  /** Write the month's bundle every `ms`, in the background, until close. */
  bundleEvery(ms: number): void {
    if (this.closed || this.opts.bundles === undefined) return
    if (this.bundleTimer !== null) clearInterval(this.bundleTimer)
    this.bundleTimer = setInterval(() => { auditScope('history-bundle', () => { this.bundle() }) }, ms)
    this.bundleTimer.unref()
  }

  /**
   * Flush, write the month's bundle, and stop: no more commits, and a
   * repack or a background bundle in progress is stopped.
   */
  close(): void {
    if (this.closed) return
    if (this.bundleTimer !== null) clearInterval(this.bundleTimer)
    this.bundleTimer = null
    this.upkeepGit.stopAll()
    this.flushSync()
    // After the last commit, while the process waits.
    if (this.opts.bundles !== undefined && this.commits()) {
      try {
        this.driveSync(this.writeBundle(this.opts.bundles, join(this.opts.dir, BUILD.close)))
      } catch (err) {
        console.error('[history] the folder’s copy of the history was not written:', err)
      }
    }
    this.closed = true
  }

  /** The background commits not done yet, made now, in their order. */
  private drainSync(): void {
    const waiting = this.waiting
    this.waiting = []
    for (const item of waiting) {
      if (item.done) continue
      item.done = true
      item.taken = true
      if (item.plan !== undefined) {
        try {
          this.driveSync(item.plan(join(this.opts.dir, TEXT.close)))
        } catch (err) {
          console.error('[history] a version was not kept:', err)
        }
        continue
      }
      this.commitSync(item.asked, item.writer, item.at)
    }
  }

  /** Every commit that names `blockId`, newest first, and the first version. */
  async versionsOf(blockId: string): Promise<HistoryEntry[]> {
    return (await this.versionsOfMany([blockId])).get(blockId) ?? []
  }

  /**
   * Each block's versions, as `versionsOf` gives them, in one read of the
   * log for all of them: the Trash asks for every block it holds at once
   * (review, 2026-10-09; a log per block took seconds on a long list).
   */
  async versionsOfMany(blockIds: readonly string[]): Promise<Map<string, HistoryEntry[]>> {
    const out = new Map<string, HistoryEntry[]>()
    if (blockIds.length === 0) return out
    await this.chain
    // Several --grep patterns match any of them.
    const log = await this.git.run([
      'log',
      '--format=%H%x1f%ct%x1f%B%x1e',
      '--fixed-strings',
      ...blockIds.map(id => `--grep=${id}`),
      BRANCH,
    ])
    const entries = parseLog(log)
    const root = await this.rootEntries()
    for (const id of blockIds) {
      // What the one-id grep matched: the message names the block, or a
      // page above it.
      const own = entries.filter(e => e.blocks === null || e.blocks.includes(id) || e.pages.includes(id))
      for (const r of root) if (!own.some(e => e.commit === r.commit)) own.push(r)
      out.set(id, own)
    }
    return out
  }

  /** The first version, which every block's versions end with. Read once. */
  private rootPromise: Promise<HistoryEntry[]> | null = null
  private rootEntries(): Promise<HistoryEntry[]> {
    this.rootPromise ??= this.git
      .run(['log', '--format=%H%x1f%ct%x1f%B%x1e', '--max-parents=0', BRANCH])
      .then(parseLog)
    return this.rootPromise
  }

  /** The folder's files at `commit`, by their paths. */
  async filesAt(commit: string): Promise<Map<string, string>> {
    const tree = parseTree(await this.git.run(['ls-tree', '-r', '-z', '--end-of-options', commit]))
    const texts = parseBatch(await this.git.run(['cat-file', '--batch'], `${[...tree.values()].join('\n')}\n`))
    return new Map([...tree].map(([path, blob]) => [path, texts.get(blob) ?? '']))
  }

  /** The one text a load of the files at `commit` reads (`joinFolder`). */
  async textAt(commit: string): Promise<string> {
    return joinFolder(await this.filesAt(commit)).text
  }

  /** The version before `commit`, or null for the first. */
  async parentOf(commit: string): Promise<string | null> {
    const out = await this.git.run(['rev-list', '--parents', '-n', '1', '--end-of-options', commit])
    return out.trim().split(' ')[1] ?? null
  }

  /** Wait for the commits asked for so far, and a read of the folder's bundles running: tests, and H2's reads. */
  settled(): Promise<void> {
    return Promise.all([this.chain, this.reading ?? undefined]).then(() => {})
  }

  private takePending(): { changes: FolderChanges; blobs: ReadonlyMap<string, string> } | null {
    const changes = this.pending
    const blobs = this.pendingBlobs
    this.pending = null
    this.pendingBlobs = new Map()
    this.pendingSince = null
    return changes === null ? null : { changes, blobs }
  }

  /**
   * One commit, as the git commands it takes. Driven in the background or
   * holding the process; the answers are git's output. Returns null when
   * every file's blob is HEAD's already.
   *
   * git reads each text from a file in `textDir`. Fed through a pipe, a
   * text waited on the event loop for each chunk, behind the snapshot's
   * queries: 147 s at 100,000 blocks for git's 0.4 s (E1,
   * docs/efficiency-audit.md).
   */
  private *plan(asked: Asked, writer: HistoryWriter, at: number, textDir: string): Generator<PlanStep, Committed | null, string> {
    const head = (yield branchHead()).trim()
    let before: Tree = new Map()
    if (head !== '') before = this.head?.commit === head ? this.head.tree : parseTree(yield { args: ['ls-tree', '-r', '-z', head] })
    // The texts this commit writes: each whose blob HEAD lacks.
    const texts = new Map<string, string>()
    // And the files whose text the repository holds already, which it reads from there.
    const stored = 'stored' in asked ? asked.stored : undefined
    const held = new Set<string>()
    const after: Tree = new Map('all' in asked ? [] : before)
    for (const [path, text] of 'all' in asked ? asked.all : asked.changes) {
      if (text === null) {
        after.delete(path)
        continue
      }
      const named = 'blobs' in asked ? asked.blobs?.get(path) : undefined
      const blob = named ?? blobId(text)
      after.set(path, blob)
      // One the repository holds already, under the blob named for it, is not written again.
      if (named !== undefined && stored?.has(path) === true) held.add(path)
      else if (before.get(path) !== blob) texts.set(path, text)
    }
    if (sameTree(before, after)) {
      this.head = { commit: head, tree: before }
      return null
    }
    // The new blobs, in one call.
    if (texts.size > 0) {
      mkdirSync(textDir, { recursive: true })
      const files = [...texts.keys()].map((_, i) => join(textDir, `${i}.org`))
      try {
        yield { texts: [...texts.values()].map((text, i) => [present(files[i]), text] as const) }
        yield { args: ['hash-object', '-w', '--no-filters', '--', ...files] }
      } finally {
        rmSync(textDir, { recursive: true, force: true })
      }
    }
    // The trees: each folder's, then the root's.
    const root = new Map<string, string>()
    const folders = new Map<string, Map<string, string>>()
    for (const [path, blob] of after) {
      const slash = path.indexOf('/')
      if (slash === -1) root.set(path, `100644 blob ${blob}\t${path}`)
      else {
        const folder = path.slice(0, slash)
        let entries = folders.get(folder)
        if (entries === undefined) folders.set(folder, (entries = new Map()))
        entries.set(path.slice(slash + 1), `100644 blob ${blob}\t${path.slice(slash + 1)}`)
      }
    }
    for (const [folder, entries] of folders) {
      const tree = (yield { args: ['mktree'], input: `${[...entries.values()].join('\n')}\n` }).trim()
      root.set(folder, `040000 tree ${tree}\t${folder}`)
    }
    const tree = (yield { args: ['mktree'], input: `${[...root.values()].join('\n')}\n` }).trim()
    // What changed, file by file, read from the texts before and after.
    const blocks = new Set<string>()
    const pages = new Set<string>()
    if (head !== '') {
      const changed = [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path))
      const files: ScanFile[] = changed.map(path => ({ path, before: before.get(path) ?? null, after: after.get(path) ?? null }))
      // A large version's scan is the jobs process's, which reads both texts from the repo.
      let scanned: Scanned[] | null = null
      let chars = 0
      // A file stored by the jobs process was large enough to be read there: its scan is too.
      for (const path of changed) chars += held.has(path) ? SCAN_JOB_CHARS : (texts.get(path)?.length ?? 0)
      if (chars >= SCAN_JOB_CHARS) {
        const answer = yield { scan: files }
        if (answer !== '') scanned = JSON.parse(answer) as Scanned[]
      }
      if (scanned === null) {
        // The texts before, and those the repository alone holds, read from it in one call.
        const ids = [...changed.filter(path => before.has(path)).map(path => present(before.get(path))), ...changed.filter(path => held.has(path)).map(path => present(after.get(path)))]
        const was = ids.length === 0 ? new Map<string, string>() : parseBatch(yield { args: ['cat-file', '--batch'], input: `${ids.join('\n')}\n` })
        for (const [path, text] of texts) was.set(present(after.get(path)), text)
        scanned = scanChanged(files, was)
      }
      for (const s of scanned) {
        for (const id of s.blocks) blocks.add(id)
        for (const id of s.pages) pages.add(id)
        if (s.blocks.length === 0 && s.pages.length === 0) continue
        // Above the file's node, the nodes of the files above it.
        if (s.node !== '') pages.add(s.node)
        for (const id of yield* this.above(s.path, after, texts)) pages.add(id)
      }
      pages.delete('')
    }
    const msg = message(writer, this.opts.build, head === '', blocks, pages)
    const commit = (
      yield { args: ['commit-tree', tree, ...(head === '' ? [] : ['-p', head]), '-F', '-'], input: msg, date: at }
    ).trim()
    yield updateRef(BRANCH, commit, head === '' ? NO_COMMIT : head)
    const done = { commit, tree: after }
    this.head = done
    return done
  }

  /** The node of each blob read for it, by the blob: a month's year, found from its file. */
  private readonly nodes = new Map<string, string>()

  /**
   * The nodes above the file at `path`'s own, by the layout: Root above an
   * anchor's, the Calendar above a year's, and a month's year, read from its
   * file in the tree.
   */
  private *above(path: string, tree: Tree, texts: ReadonlyMap<string, string>): Generator<GitCall, string[], string> {
    if (!path.includes('/')) return [ROOT_BLOCK_ID]
    if (path.startsWith(`${LIBRARY_DIR}/`)) return [ROOT_BLOCK_ID]
    const month = /^calendar\/(\d{4})-\d{2}\.org$/u.exec(path)
    if (month === null) return [DAYS_BLOCK_ID, ROOT_BLOCK_ID]
    const yearPath = `${CALENDAR_DIR}/${String(month[1])}.org`
    const blob = tree.get(yearPath)
    if (blob === undefined) return [DAYS_BLOCK_ID, ROOT_BLOCK_ID]
    let year = this.nodes.get(blob)
    if (year === undefined) {
      const text = texts.get(yearPath) ?? (yield { args: ['cat-file', 'blob', blob] })
      year = scanFile(text, '').node
      this.nodes.set(blob, year)
    }
    return [year, DAYS_BLOCK_ID, ROOT_BLOCK_ID]
  }

  /**
   * Read in the folder's bundles, in name order, each one new to this
   * session or changed since (another Mac's write). One that fails is read
   * again once one before it comes in, which may hold what it needs; until
   * one is read, it is never written over. Returns whether the branch moved.
   */
  private *readBundles(dir: string): Generator<GitCall, boolean, string> {
    const bundled = (this.bundled ??= new Map())
    const names = historyBundles(dir)
    for (const name of bundled.keys()) if (!names.includes(name)) bundled.delete(name)
    let moved = false
    let readIn = false
    for (const name of names) {
      const path = join(dir, name)
      const stamp = stampOf(path)
      const was = bundled.get(name)
      if (stamp === null || (was?.stamp === stamp && (was.read || !readIn))) continue
      try {
        const read = yield* this.readBundle(path)
        bundled.set(name, { refs: read.refs, stamp, read: true })
        moved ||= read.moved
        readIn = true
      } catch (err) {
        bundled.set(name, { refs: '', stamp, read: false })
        console.error(`[history] ${name} in the folder’s copy of the history could not be read in; it is not written over:`, err)
      }
    }
    return moved
  }

  /**
   * Read in the versions a bundle holds and the repo lacks: the branch
   * moves forward to the bundle's when it descends from it, and a line that
   * has diverged is kept under a ref of its own. Returns its refs, and
   * whether the branch moved.
   */
  private *readBundle(path: string): Generator<GitCall, { refs: string; moved: boolean }, string> {
    const refs = refLines(yield { args: ['bundle', 'list-heads', path] })
    const heads = refs.map(line => line.split(' ') as [commit: string, ref: string])
    // The branch first, so the other lines are measured against where it lands.
    heads.sort(([, a], [, b]) => Number(b === BRANCH) - Number(a === BRANCH))
    let moved = false
    if (heads.length > 0 && !(yield* this.reaches(heads.map(([commit]) => commit)))) {
      // The objects alone: each line's ref is placed below.
      const quietly = ['--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance']
      yield { args: ['fetch', ...quietly, path, ...heads.map(([, ref]) => ref)] }
      let main = (yield branchHead()).trim()
      for (const [commit, ref] of heads) {
        if (main !== '' && (yield* this.holds(main, commit))) continue
        if (ref === BRANCH && (main === '' || (yield* this.holds(commit, main)))) {
          yield updateRef(BRANCH, commit, main === '' ? NO_COMMIT : main)
          main = commit
          moved = true
          continue
        }
        // A line this repo keeps already, which the copy carries again.
        if (yield* this.reaches([commit])) continue
        yield updateRef(`${KEPT}${commit}`, commit)
        console.log(`[history] a line in the folder’s copy diverged from this history; kept as ${KEPT}${commit}`)
      }
      if (moved) console.log('[history] the versions in the folder’s copy of the history came in')
    }
    return { refs: refs.join('\n'), moved }
  }

  /** Whether the repo's refs reach every one of `commits`; not when it lacks one. */
  private *reaches(commits: readonly string[]): Generator<GitCall, boolean, string> {
    try {
      return (yield { args: ['rev-list', '-n', '1', ...commits, '--not', '--all'] }).trim() === ''
    } catch { // why: rev-list fails on a commit the repo has never had, which is the answer asked for: the refs do not reach it.
      return false
    }
  }

  /** Whether `commit` is `tip` or one of its ancestors. */
  private *holds(tip: string, commit: string): Generator<GitCall, boolean, string> {
    return (yield { args: ['rev-list', '-n', '1', commit, '--not', tip] }).trim() === ''
  }

  /**
   * Write the month's bundle: the refs whose tips the bundles named before
   * it don't reach, with the commits since their heads, built at `build`, in
   * app data, then renamed in. A bundle another Mac wrote since is read in
   * first; the write is skipped when its refs are the month's bundle's
   * already, or when there are none. It lands only when `land` says so as
   * it is built (the role's hand-over, E103), and names its version then.
   */
  private *writeBundle(dir: string, build: string, land: () => boolean = () => true): Generator<GitCall | MoveCall, void, string> {
    yield* this.readBundles(dir)
    const bundled = present(this.bundled)
    const name = monthBundle(this.now(), this.opts.zone ?? hostTimeZone())
    const month = bundled.get(name)
    if (month?.read === false) return
    // The heads of the months before, those whose versions the repo holds.
    const before = new Set<string>()
    for (const [other, b] of bundled) {
      if (other >= name || !b.read || b.refs === '') continue
      for (const line of b.refs.split('\n')) before.add(line.slice(0, line.indexOf(' ')))
    }
    const refs = refLines(
      yield { args: ['for-each-ref', '--format=%(objectname) %(refname)', ...[...before].flatMap(c => ['--no-merged', c])] },
    ).join('\n')
    if (refs === '' || refs === month?.refs) {
      yield* this.nameBundled()
      return
    }
    const path = join(dir, name)
    // Left by a write that was stopped before it could let it go.
    rmSync(`${build}.lock`, { force: true })
    yield { args: ['bundle', 'create', '--quiet', build, '--all', ...[...before].map(c => `^${c}`)] }
    let moved = false
    try {
      // A background write close overtook leaves close's in place (`drive`
      // stops at the move), and a hand-over whose tenure ended leaves the
      // next writer's.
      if (land()) {
        yield { move: { from: build, to: path } }
        moved = true
      }
    } finally {
      rmSync(build, { force: true })
    }
    if (!moved) return
    const stamp = stampOf(path)
    if (stamp !== null) bundled.set(name, { refs, stamp, read: true })
    yield* this.nameBundled()
  }

  /** The version the folder's bundles hold now, named (EA13c): the branch, which a write leaves in them. */
  private *nameBundled(): Generator<GitCall, void, string> {
    if (this.opts.bundled === undefined) return
    const head = (yield branchHead()).trim()
    if (head !== '') this.opts.bundled(head)
  }

  /** A large version's scan, in the jobs process and again there on a failure (EA15b part 12, E87); with no jobs host (tests) the commit scans itself. */
  private async scanOut(request: Extract<PlanStep, { scan: unknown }>['scan'], stop: () => never): Promise<string> {
    if (this.opts.scan === undefined) return ''
    let out = ''
    for (let tries = 0; tries < 2 && out === ''; tries++) {
      try {
        out = JSON.stringify(await this.opts.scan(request))
      } catch (err) {
        if (!this.closed) console.error(`[history] the scan of a large version failed in the jobs process; ${tries === 0 ? 'it runs again there' : 'the version names none of its changes'}:`, err)
      }
      if (this.closed) stop()
    }
    return out === '' ? '[]' : out
  }

  /**
   * Run `plan`'s git calls in the background. A failed call is thrown into
   * the plan, which may expect it; after close, the plan stops.
   */
  private async drive<T>(plan: Generator<PlanStep, T, string>, git: Git = this.git): Promise<T> {
    // After close the plan takes no further step: a step may make a folder of
    // texts, or write into one. Its `finally` blocks run, so what it made goes.
    const stop = (): never => {
      plan.return(undefined as T)
      throw new Error('the history was closed')
    }
    let step = plan.next()
    while (!step.done) {
      if (this.closed) stop()
      if ('texts' in step.value) {
        // A text a turn: its bytes are made here, 1.65 ms a MB under Electron (EA15b part 2e).
        for (const [file, text] of step.value.texts) {
          await writeWhole(file, Buffer.from(text, 'utf8'))
          if (this.closed) stop()
        }
        step = plan.next('')
        continue
      }
      if ('scan' in step.value) {
        step = plan.next(await this.scanOut(step.value.scan, stop))
        continue
      }
      if ('move' in step.value) {
        // A background write close overtook leaves close's in place.
        if (this.closed) stop()
        await moveIntoAsync(step.value.move.from, step.value.move.to)
        step = plan.next('')
        continue
      }
      const { args, input, date } = step.value
      let out: string
      try {
        out = await git.run(args, input, date)
      } catch (err) { // why: a failed git call is thrown into the plan, which handles the calls it expects to fail and throws the rest out of drive.
        if (this.closed) stop()
        step = plan.throw(err)
        continue
      }
      if (this.closed) stop()
      step = plan.next(out)
    }
    return step.value
  }

  /** The same, holding the process: at open, at a switch and at quit. */
  private driveSync<T>(plan: Generator<PlanStep, T, string>): T {
    let step = plan.next()
    while (!step.done) {
      if ('texts' in step.value) {
        for (const [file, text] of step.value.texts) writeFileSync(file, text)
        step = plan.next('')
        continue
      }
      // Holding the process already: the commit scans its files itself.
      if ('scan' in step.value) {
        step = plan.next('')
        continue
      }
      if ('move' in step.value) {
        moveInto(step.value.move.from, step.value.move.to)
        step = plan.next('')
        continue
      }
      const { args, input, date } = step.value
      let out: string
      try {
        out = this.git.runSync(args, input, date)
      } catch (err) { // why: a failed git call is thrown into the plan, which handles the calls it expects to fail and throws the rest out of driveSync.
        step = plan.throw(err)
        continue
      }
      step = plan.next(out)
    }
    return step.value
  }

  /** Pack the loose versions once they pass the thresholds. */
  private async upkeep(): Promise<void> {
    const counts = await this.git.run(['count-objects', '-v'])
    const read = (name: string) => Number(new RegExp(`^${name}: (\\d+)`, 'm').exec(counts)?.[1] ?? 0)
    if (read('count') < LOOSE_OBJECTS && read('size') < LOOSE_KIB) return
    const start = this.now()
    await this.upkeepGit.run(['repack', '-a', '-d', '-q'])
    await this.upkeepGit.run(['prune', '--expire=now'])
    console.log(`[history] packed in ${this.now() - start} ms`)
  }
}

function parseLog(out: string): HistoryEntry[] {
  return out
    .split('\x1e')
    .map(r => r.replace(/^\n/, ''))
    .filter(r => r !== '')
    .map(r => {
      const [commit, ct, body] = r.split('\x1f')
      return parseEntry(present(commit), Number(ct) * 1000, body ?? '')
    })
}

/** Refs as `bundle list-heads` and `for-each-ref` print them, `<commit> <ref>` a line: HEAD left out, sorted. */
function refLines(out: string): string[] {
  return out
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.endsWith(' HEAD'))
    .sort()
}

/** A file's size and time, to notice it changed; null when there is none. */
function stampOf(path: string): string | null {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat === undefined ? null : `${stat.size}:${stat.mtimeMs}`
}

/**
 * Rename `from` over `to`, making `to`'s folder and `.aleph` above it when
 * they are new, though never the workspace folder above them. Across two
 * volumes, a copy beside `to` is renamed over it.
 */
function moveInto(from: string, to: string): void {
  for (const dir of [dirname(dirname(to)), dirname(to)]) if (!existsSync(dir)) mkdirSync(dir)
  try {
    renameSync(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    const copy = `${to}.tmp`
    try {
      copyFileSync(from, copy)
      renameSync(copy, to)
    } finally {
      rmSync(copy, { force: true })
    }
  }
}

/** `moveInto` through the thread pool: the main process holds no rename or copy of a large bundle (E103). */
async function moveIntoAsync(from: string, to: string): Promise<void> {
  for (const dir of [dirname(dirname(to)), dirname(to)]) if (!existsSync(dir)) await fsp.mkdir(dir)
  try {
    await fsp.rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    const copy = `${to}.tmp`
    try {
      await fsp.copyFile(from, copy)
      await fsp.rename(copy, to)
    } finally {
      await fsp.rm(copy, { force: true })
    }
  }
}

/** `ls-tree -r -z`'s listing as each file's blob, by its path. */
function parseTree(out: string): Tree {
  const tree: Tree = new Map()
  for (const entry of out.split('\0')) {
    const m = /^\d+ blob ([0-9a-f]{40})\t(.+)$/su.exec(entry)
    if (m !== null) tree.set(present(m[2]), present(m[1]))
  }
  return tree
}

function sameTree(a: Tree, b: Tree): boolean {
  if (a.size !== b.size) return false
  for (const [path, blob] of a) if (b.get(path) !== blob) return false
  return true
}
