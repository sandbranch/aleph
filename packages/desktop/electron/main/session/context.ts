// What the parts of an open workspace share (`../workspace-session.ts`, `open`): the constants,
// types and small helpers more than one part uses, and the context each part reads and adds to.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was.
import type { Database } from 'better-sqlite3'
import { type FSWatcher } from 'node:fs'
import { type PartRead } from '@aleph/org'
import type { WorkspaceReload } from '@aleph/shared'
import { type BehindEntry } from '../services/labels-behind.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { SnapshotWriter } from '../org-sync/snapshot.js'
import { type SnapshotBuilds } from '../org-sync/snapshot-builds.js'
import { PlacesCopy, type PlacesTexts } from '../graph-places.js'
import type { Ctx } from '../services/context.js'
import type { SemanticIndex } from '../services/semantic-search.js'
import { TakeLine } from '../document/take-line.js'
import { type BuildLine } from './build-line.js'
import { WriteLine } from '../services/write-line.js'
import { ChangeSets } from '../change-sets.js'
import { WorkspaceDocument } from '../document/document.js'
import { WriterRole, type Tenure } from '../document/role.js'
import { SearchKeeper } from '../services/search-kept.js'
import { ListKeeper } from '../services/list-kept.js'
import { HolderKeeper } from '../services/holders-kept.js'
import { UnlinkedKeeper } from '../services/unlinked-kept.js'
import type { RelatedFrames } from '../services/related-frame.js'
import { DaysKeeper } from '../services/days-kept.js'
import { ListFilters } from '../services/list-filter.js'
import type { FormulaKeeper } from '../services/formula-kept.js'
import type { SearchRuns } from '../services/search-runs.js'
import type { OpenedByJob } from '../open-job.js'
import type { RebuildBehind, StartRebuild } from '../rebuild-behind.js'
import type { RunningJob, WorkspaceJobs } from '../workspace-jobs.js'
import { type FoundFile } from '../found-job.js'
import { EncodedText, readOrgFileRecords, type OrgFileRecord, type Unwritten } from '../org-file-state.js'
import { LastWritten, type FileMark, type FolderChanges, type FolderListing, type OrgFileStamp } from '../workspace-folder.js'
import type { SaveBytes } from '../save-bytes.js'
import { WorkspaceCopies } from '../workspace-files.js'
import { TrashFile } from '../workspace-trash.js'
import { TrashHeldWatch } from '../services/trash-held.js'
import { type Carried, type RenderedTrash } from '../org-sync/trash-render.js'
import { type ActivityLog } from '../services/activity-log.js'
import type { OpenedWorkspace } from '../open-workspace.js'
import type { DeviceIdentity } from '../document/device.js'
import type { ChangeSetBody } from '../change-sets.js'
import type { PreferenceStore } from '../preferences.js'
import { WorkspaceHistory, type HistoryWriter } from '../history/workspace-history.js'
import { PhoneCaptures } from '../phone-captures.js'

/** How long the flusher waits for quiet before writing the org file. */
export const ORG_FLUSH_DEBOUNCE_MS = 1000

/**
 * A save that comes due with more ids than this still to translate into the
 * document waits for the translator (EA15b part 3,
 * docs/plans/ea15-the-budgets.md, E25). A landing ends with the document's
 * log, which must hold what the files hold when the role names them
 * (`role.wrote`, `heardVersion`), so the log step translated whatever the
 * ticks had not reached, in one task: 1,866 ms after a tag came off 5,110
 * rows at 100,000 blocks. The wait moves before the save, the ticks do the
 * reading, and the landing's step translates the few left.
 */
export const DOCUMENT_BACKLOG = 20

/**
 * Starts a workspace's semantic index from its folder's files, or returns
 * null (no model, tests). Given by the app, which knows where the worker and
 * the model are.
 */
export type StartSemanticIndex = (files: {
  indexPath: string
  vectorsPath: string
  rebuilt: boolean
  onPassed: (related: string[], queries: string[]) => void
}) => SemanticIndex | null

/**
 * Starts the thread that runs a workspace's search queries whole (EA8), or
 * returns null (tests), where the main process runs them. Given by the app,
 * which knows where the thread's code is.
 */
export type StartSearchRuns = (indexPath: string) => SearchRuns | null

/** The snapshot's thread (EA12b), for the index at `indexPath` and the workspace at `folder`. */
export type StartSnapshots = (indexPath: string, folder: string, db: () => Database | null) => SnapshotBuilds

/** Starts the thread the Graph's places' texts are made on (EA14d, part 5), for the index at `indexPath`. */
export type StartPlaces = (indexPath: string, db: () => Database | null) => PlacesTexts

/** After the last event for the file, how long the watcher waits for quiet (LR1). */
export const WATCH_SETTLE_MS = 300

/** How many quiet stretches a file that doesn't end its last line gets to finish. */
export const WATCH_WAITS = 3

/**
 * A file the folder couldn't read is read again after this long, then after
 * twice the wait each time it fails again, up to `UNREAD_MAX_MS` (#1345,
 * docs/plans/unread-files.md). A place that won't list is tried at every
 * listing: a listing costs little.
 */
export const UNREAD_FIRST_MS = 5_000
export const UNREAD_MAX_MS = 60_000

/** How long a file kept online only (#1363, #1399) stays unread before the window hears of it: a download in progress is no failure. */
export const CLOUD_NOTICE_MS = 60_000

/**
 * How long a recorded org file the folder lacks is waited for before the
 * computer that writes the files writes it again from the index (#2019,
 * docs/plans/returning-files.md, decision 3): a minute, or `ALEPH_GONE_MS`.
 * A sync service's round takes 10 to 30 s.
 */
export function goneWaitLimit(): number {
  const set = process.env.ALEPH_GONE_MS ?? ''
  const ms = Number(set)
  return set !== '' && Number.isFinite(ms) && ms >= 0 ? ms : 60_000
}

/** A place or a file the folder couldn't read: the error's code, the wait before the next read, and when that read is due. */
interface UnreadEntry {
  code: string
  wait: number
  next: number
  /** When it started failing with this code: the window hears of a file kept online only (#1363, #1399) once it has stood `CLOUD_NOTICE_MS`. */
  since: number
}

/** Hears the index reloaded from the file. Given by the app, which tells the windows. */
export type ReloadListener = (reload: WorkspaceReload) => void

/** The first line of the copy a conflict keeps beside Aleph's block (LR1, question 3). */
export function conflictNote(now: Date): string {
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return `Changed outside Aleph at ${time}. The node above keeps the edit made in Aleph.`
}

export interface OpenWorkspace {
  ctx: Ctx
  /** The workspace's `home.org`. */
  homePath: string
  release: () => void
  /** Cancel the debounced write, the idle check and the watcher. */
  cancel: () => void
  /** Write what is pending, and check the file against a full render. */
  flush: () => void
  /**
   * A rename's catch-up (EA15b part 2c), its steps taken now, holding the
   * process, until `deadline` (`performance.now()`'s clock) or the end: a
   * quit's, as far as its hold allows, and a rebuild's, whole.
   */
  catchUp: (deadline: number) => void
  /**
   * Whether History's next version waits for a rename's catch-up: a file
   * half caught up reads the old name as a label of your own (EA15b part 2c).
   */
  versionWaits: () => boolean
  /** The writer of the index open now: a reload builds a new index, and a new writer. */
  writer: () => OrgWriter
  /** The record of what the writes change, for the windows (EA6), new with each index too. */
  changes: () => ChangeSets
  /** The folder's copies beside the index open now (V2), new with each index too. */
  copies: () => WorkspaceCopies
  /** The watch on what the trash holds (EA4), new with each index too. */
  trashHeld: () => TrashHeldWatch
  /** The trash file beside the index open now (EA4), new with each index too. */
  trashFile: () => TrashFile
  /** The document your devices keep in step (EA13a); null when it failed to open. */
  document: WorkspaceDocument | null
  /** Which computer writes the files (EA13b). */
  role: WriterRole
  /** The phone's snapshot (M2): one for the session, reading the index open now at each call. */
  snapshots: SnapshotWriter
  semantic: SemanticIndex | null
  /** The thread that runs search queries whole (EA8). */
  searchRuns: SearchRuns | null
  /** The thread the phone's snapshot is built on (EA12b). */
  snapshotBuilds: SnapshotBuilds
  /** The thread the Graph's places' texts are made on (EA14d, part 5). */
  placesTexts: PlacesTexts
  history: WorkspaceHistory | null
  /** Where the windows' check writes what they showed wrongly; null with no check. */
  windowMisses: string | null
}

/**
 * A file found changed outside Aleph, as a reload takes it (EA15b part 4):
 * read in this process, its text in hand, or read in the jobs process
 * (`found-job.ts`), which cut it against Aleph's copy (`part`), staged its
 * bytes as the next copy (`copy`) and stored them in History's repository
 * (`stored`). The reload then reads its text only where it needs the file
 * whole.
 */
export interface Found {
  /** Its blob, and its size and time as it was read. */
  record: OrgFileRecord
  /** Its last line ends: a file still being written often doesn't. */
  ended: boolean
  /** The file and Aleph's copy of it, each cut down to what differs, where the jobs process made them and they stand for both texts. */
  part: PartRead | null
  /** Its text: the one in hand, or the folder's file read now, which throws `Stale` when it is no longer the file that was read. */
  text(): string
  /** Its bytes, where they are in hand and are the text's own. */
  bytes: Uint8Array | null
  copy: string | null
  stored: boolean
  /** What its written mark says (#1845): its text, its bytes and its blob are the rest's. */
  mark: FileMark
}

/** A file the jobs process read is another by now: nothing of that read is taken, and the next one reads it. */
export class Stale extends Error {}

/** What a reload from the files did: `wait` is tried again, `failed` left the index as it was. */
export type ReloadResult = 'unchanged' | 'reloaded' | 'wait' | 'failed'

/** Each file's blob as the index recorded it: what History compares its HEAD with (EA12a). */
export function recordedBlobs(db: Database): Map<string, string> {
  return new Map([...readOrgFileRecords(db)].map(([path, r]) => [path, r.blob]))
}

/**
 * One open's context. `open` in `../workspace-session.ts` makes it with the session's own and
 * what it has in hand, then each part adds what it makes, in the order `open` calls them: a part
 * reads another's only inside a function called later, once every part is in. A name that is
 * assigned again (the index, its writer, a flag, a timer) is read from here each time.
 */
export interface SessionOpen {
  // The session's own, as `createWorkspaceSession` was given them, and the workspace open now.
  readonly appDataDir: string
  readonly startSemantic: StartSemanticIndex | undefined
  readonly onReload: ReloadListener
  readonly preferences: PreferenceStore | undefined
  readonly gitPath: string | null
  readonly startSearchRuns: StartSearchRuns | undefined
  readonly startRebuild: StartRebuild | undefined
  readonly startSnapshots: StartSnapshots | undefined
  readonly removeCopy: (file: string) => Promise<void>
  readonly startPlaces: StartPlaces | undefined
  readonly jobs: WorkspaceJobs | undefined
  readonly startSaveBytes: (() => SaveBytes) | undefined
  readonly current: OpenWorkspace | null
  readonly noticeLeftOut: (paths: Iterable<string>) => void
  /** Tells the windows the files the session couldn't read, each once a session (#1362). */
  readonly noticeUnread: (found: ReadonlyMap<string, string>) => void
  /** Whether the folder still holds `home.org` at its path; gone, it is looked for beside itself, and followed or said to be gone (#1694). */
  readonly folderHere: () => boolean
  // What `open` has in hand before its parts.
  readonly folder: string
  readonly dir: string
  readonly zone: string
  readonly builtByJob: OpenedByJob | null
  readonly load: (db: Database, content: string, trash?: string, behind?: ReadonlyMap<string, BehindEntry>) => void
  readonly last: LastWritten
  readonly staging: string
  readonly identity: DeviceIdentity
  // `./role.ts`
  predecessor: Tenure | null
  role: WriterRole
  anotherWrites: boolean
  roleDecided: boolean
  leftOutBut: (listing: ReadonlyMap<string, OrgFileStamp>) => string[]
  // `open` itself: History, and the index as opened.
  history: WorkspaceHistory | null
  opened: Extract<OpenedWorkspace, { ok: true }>
  // `./services.ts`
  db: Database
  indexLoad: string
  savedSince: Set<string>
  foundOutside: Set<string>
  lastTrash: RenderedTrash | null
  historyOwed: boolean
  semantic: SemanticIndex | null
  searchRuns: SearchRuns | null
  snapshotBuilds: SnapshotBuilds
  placesTexts: PlacesTexts
  activity: ActivityLog | null
  renderedBase: (path: string) => string | null
  writer: OrgWriter
  verifying: boolean
  changesLog: string | null
  changes: ChangeSets
  // `./document.ts`
  document: WorkspaceDocument | null
  // `./kept.ts`
  searches: SearchKeeper
  lists: ListKeeper
  holders: HolderKeeper
  unlinked: UnlinkedKeeper
  related: RelatedFrames
  days: DaysKeeper
  filters: ListFilters
  formulas: FormulaKeeper
  later: Set<string>
  laterTimer: NodeJS.Timeout | null
  midnightTimer: NodeJS.Timeout | null
  armMidnight: () => void
  keeping: (from: ChangeSets) => { drain: () => ChangeSetBody | null }
  clearKept: () => void
  numbersMayHaveChanged: () => void
  // `./copies.ts`
  copiesRole: {
    writes: () => boolean
    named: (name: string, hash: string) => boolean
    wrote: (name: string, hash: string) => void
    wroteAll: (copies: ReadonlyArray<readonly [string, string]>) => void
    paused: () => boolean
  }
  placesOf: (on: Database) => (heard: () => void) => PlacesCopy
  copies: WorkspaceCopies
  trashFile: TrashFile
  trashHeld: TrashHeldWatch
  snapshots: SnapshotWriter
  // `./state.ts`
  verifyEverySave: boolean
  poolBytes: number
  askAgainMs: number
  takeJobBytes: number
  saveJobBlocks: number
  foundJobBytes: number
  AWAY: EncodedText
  verifyingReloads: boolean
  dirty: boolean
  timer: NodeJS.Timeout | null
  logTimer: NodeJS.Timeout | null
  idleTimer: NodeJS.Timeout | null
  stopped: boolean
  cutAtSave: boolean
  flight: { finish(): void } | null
  saveBytes: SaveBytes | null
  saveOwed: boolean
  catchTimer: NodeJS.Timeout | null
  landWaited: number
  aheadSince: number | null
  checkOwed: boolean
  rebuildOwed: boolean
  taking: boolean
  writing: boolean
  line: WriteLine
  reading: { run: RunningJob; again: boolean; gen: number; label: string } | null
  readHere: boolean
  slicing: { ended(committed: boolean): void } | null
  reloading: () => boolean
  takeRun: RunningJob | null
  checkRun: RunningJob | null
  saveGen: number
  flights: number
  watcher: FSWatcher | null
  watchTimer: NodeJS.Timeout | null
  devicesTimer: NodeJS.Timeout | null
  watchPoll: NodeJS.Timeout | null
  captures: PhoneCaptures
  cancel: () => void
  /** What the folder couldn't read, by a place or a file's path (#1345). */
  unread: Map<string, UnreadEntry>
  /** The files a save held back since they couldn't be read: written once they read (`releaseHeld`). */
  held: Set<string>
  /** The recorded files the folder lacks, by the time this session first found each gone (#2019). */
  gone: Map<string, number>
  /** The last blobs this session's saves landed, oldest first (`OWN_BLOBS`): a sync copy of one is this computer's own version (#1845). */
  ownBlobs: Set<string>
  // `./save.ts`
  divergence: (path: string, saved: string, full: string) => void
  commitNow: (changes: FolderChanges, trash: RenderedTrash, unwritten: Unwritten) => void
  save: (by?: HistoryWriter, wait?: boolean, step?: boolean, begun?: number) => void
  settle: () => void
  markDirty: () => void
  requestOrgSync: () => void
  armSave: (ms: number) => void
  flush: () => void
  // `./catch-up.ts`
  noteText: string | null
  syncLabelsNote: () => void
  armCatchUp: (ms?: number) => void
  catchUpNow: (deadline: number, steps?: number, closing?: boolean) => boolean
  caughtUp: (closing: boolean) => void
  // `./builds.ts`
  buildTimer: NodeJS.Timeout | null
  gestureAt: number
  buildLine: BuildLine
  armBuilds: (ms?: number) => void
  buildsDue: () => boolean
  buildNow: (deadline: number) => boolean
  buildAll: () => Promise<void>
  // `./versions.ts`
  cutVersion: () => void
  versionWaits: () => boolean
  settleVersion: () => Promise<void>
  // `./check.ts`
  checkSaved: () => void
  scheduleIdleCheck: () => void
  // `./outside.ts`
  listFolder: () => FolderListing
  noteUnread: (found: ReadonlyMap<string, string>, scope: ReadonlySet<string> | null) => void
  releaseHeld: () => void
  outside: (listing?: FolderListing, blobs?: Map<string, string>, found?: Map<string, Uint8Array>, marks?: Map<string, FileMark>) => Map<string, string | null>
  outsideAmong: (paths: readonly string[]) => number
  takeNamed: (
    changed: ReadonlyMap<string, Found | null>,
    named: (path: string, blob: string | null) => boolean,
    namedTrash: (hash: string) => boolean,
  ) => string[]
  foundHere: (listing?: FolderListing) => Map<string, Found | null>
  foundAway: (files: readonly FoundFile[], listing?: FolderListing) => Map<string, Found | null>
  keepFound: (files: ReadonlyMap<string, Found | null>) => void
  textsOf: (files: ReadonlyMap<string, Found | null>) => Map<string, string | null>
  movedIn: (listing: FolderListing) => { paths: string[]; bytes: number }
  cloudNews: (listing: FolderListing) => boolean
  dropFound: (label: string) => void
  // `./gone.ts`
  goneBack: (changed: ReadonlyMap<string, Found | null>) => void
  keepGone: (changed: Map<string, Found | null>) => void
  // `./returning.ts`
  bringBack: (changed: ReadonlyMap<string, Found | null>, takes: (path: string, blob: string) => boolean) => Map<string, ReadonlySet<string>>
  bringsBackHere: (path: string, file: Found) => boolean
  // `./reload.ts`
  reloadFiles: (
    final: boolean,
    listing: FolderListing | undefined,
    wait: boolean,
    away?: { files: readonly FoundFile[]; ms: number },
  ) => ReloadResult | Promise<ReloadResult | null>
  reloadFromFile: (final: boolean, listing?: FolderListing) => ReloadResult
  heldTrash: (written?: () => Carried) => string
  lastText: () => string
  saveOrMerge: (wait?: boolean, listing?: FolderListing) => void
  // `./swap.ts`
  releaseIndex: () => void
  takeIndex: (next: Database, intoIndex?: boolean) => void
  behind: RebuildBehind | null
  swapTimer: NodeJS.Timeout | null
  rebuildBehind: () => void
  // `./devices.ts`
  fileFromPhone: (file: (ctx: Ctx) => number) => boolean
  takeFromDevices: () => void
  takeLine: TakeLine
  afterTaking: () => void
  devicesSoon: () => void
  // `./watch.ts`
  startWatching: () => void
  watchSoon: (waited: number) => void
  stopReading: () => void
  readAway: (listing: FolderListing, moved: readonly string[], waited: number) => void
  afterReading: (again: boolean) => void
}
