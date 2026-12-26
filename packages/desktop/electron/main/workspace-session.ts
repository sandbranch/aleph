// The open workspace: its index, its folder of org files, and the writer
// between them.
//
// One at a time. A switch writes what is pending, closes the current one and
// opens the other through the path a launch takes, so returning to a recent
// workspace opens the index it kept (docs/plans/p1-index-outlives-launch.md).
//
// A save renders only what changed (P2, docs/plans/p2-saves-write-what-changed.md,
// `OrgWriter`), writes only the files whose text changed (EA12a,
// docs/plans/ea12-the-folder-of-org-files.md), and first checks that the
// files still hold what Aleph last wrote. An edit made outside Aleph is never
// written over: a watcher on the workspace folder notices it within a
// second, and the index reloads from the files in place, merged by heading
// with any edit Aleph holds unsaved (LR1, docs/plans/live-reload.md). A save
// or a quit that finds a file changed first takes the same merge.
//
// The session's own is here: the lock, the status, an open in the jobs
// process, quit and close. What an open sets going is in `./session/`, one
// part a file, sharing one context (`session/context.ts`): the writer's role,
// what starts on the index, the kept views, the copies, the flags and the
// write line, the save, a rename's catch-up, History's versions, the idle
// check, the files changed outside, the reload, the swap, the devices'
// changes and the watch (code health, CH3 step 4).

import type { Database } from 'better-sqlite3'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { HOME_FILE, namedByLayout } from '@aleph/org'
import { hostTimeZone, settingsEqual, type AssetCleanupHold, type OpeningProgress, type UnreadFile, type WorkspaceStatus, present, now, nowDate } from '@aleph/shared'
import { loadBroadcast, loadFiles } from './org-sync/load-files.js'
import { type BehindEntry } from './services/labels-behind.js'
import { applyLibraryView } from './services/views.js'
import { settleCalendarTags } from './services/calendar-tags.js'
import { reloadByHeading } from './org-sync/reload-plan.js'
import type { Ctx } from './services/context.js'
import { notifyGraphChanged, sendEverything, setChangeSource } from './ipc/graph-changed.js'
import { joinWaiting } from './document/document.js'
import { deviceIdentity, thisComputerWord } from './document/device.js'
import { listDevices } from './document/role.js'
import { fileZone, homeTimeZone, keepSettingsIn, recordNumbers, settingsFromIndex, writeSettingsToIndex } from './workspace-settings.js'
import { acquireWorkspaceLock } from './workspace-lock.js'
import { keptIndexZone, openWorkspaceIndex, rebuildNeeded } from './open-workspace.js'
import { owedWaiting, startOwedSettle } from './open-settle.js'
import { type BaseWait, baseComing, baseWaitLimit, openedBoth, startBaseWait } from './base-wait.js'
import { writeStartupError } from './startup-log.js'
import type { OpenedByJob } from './open-job.js'
import type { StartRebuild } from './rebuild-behind.js'
import type { RunningJob, WorkspaceJobs } from './workspace-jobs.js'
import { LOAD_STAMP } from './org-sync/load-version.js'
import { createUnreadNotices, refusedBy, type UnreadListener } from './unread-notice.js'
import { LastWritten, holdsHome, lastWrittenDir, listOrgFiles, orgWriteStaging } from './workspace-folder.js'
import { GONE_LOOK_MS, findMoved, movePointers, type GoneFolder } from './workspace-moved.js'
import { canonicalPath } from './recents.js'
import type { SaveBytes } from './save-bytes.js'
import { workspaceIndexDir, workspaceKey } from './workspace-index.js'
import { settleAllLabels } from './services/labels.js'
import type { PreferenceStore } from './preferences.js'
import { HISTORY_REPO, historyBundleDir, WorkspaceHistory } from './history/workspace-history.js'
import { VersionIndexes } from './history/version-indexes.js'
import { type SessionOpen, ORG_FLUSH_DEBOUNCE_MS, type StartSemanticIndex, type StartSearchRuns, type StartSnapshots, type StartPlaces, type ReloadListener, type OpenWorkspace } from './session/context.js'
import { assetHold } from './session/asset-hold.js'
import { installRole } from './session/role.js'
import { installServices } from './session/services.js'
import { installDocument } from './session/document.js'
import { installKept } from './session/kept.js'
import { installCopies } from './session/copies.js'
import { installState } from './session/state.js'
import { installSave } from './session/save.js'
import { installCatchUp } from './session/catch-up.js'
import { installBuilds } from './session/builds.js'
import { installVersions } from './session/versions.js'
import { installCheck } from './session/check.js'
import { installOutside } from './session/outside.js'
import { installGone } from './session/gone.js'
import { installReturning } from './session/returning.js'
import { installReload } from './session/reload.js'
import { installSwap } from './session/swap.js'
import { installDevices } from './session/devices.js'
import { installWatch } from './session/watch.js'

export type { StartSemanticIndex, StartSearchRuns, StartSnapshots, StartPlaces, ReloadListener } from './session/context.js'

interface OpenRequest {
  /** Build the index again from the file, whatever its record says. */
  rebuild?: boolean
  /** The open after the wait for the workspace's base (`./base-wait.ts`): it waits no more, and may join in the jobs process. */
  waitedForBase?: boolean
}

/** How often the wait for the workspace's base reads the folder, ms. */
const BASE_POLL_MS = 1000

/**
 * Hears the files in the folder that the layout doesn't name, which the load
 * leaves out (EA12a): `home 2.org`, iCloud's conflict copy. Given by the app,
 * which tells the windows; true when a window heard them.
 */
export type LeftOutListener = (files: string[]) => boolean
export type { UnreadListener }

/** The opening state's phase while the folder holds its first read (`openOnceAnswered`). */
const FOLDER_PHASE = 'folder'

export interface WorkspaceSession {
  /** Null while no workspace is open: the setup screen runs without one. */
  getCtx(): Ctx | null
  getStatus(): WorkspaceStatus
  /** The folder of the workspace open or opening, for what reads it: null while the folder doesn't answer (`openOnceAnswered`). */
  getFolder(): string | null
  getOrgPath(): string
  /** Open the workspace `status` names, when it is ready, closing any other. */
  open(status: WorkspaceStatus, request?: OpenRequest): void
  /**
   * A folder that holds its first read (#34, `./folder-answer.ts`): the
   * window shows the opening state until `answer`, then `next`'s workspace
   * opens, unless another was opened meanwhile.
   */
  openOnceAnswered(dir: string, answer: Promise<void>, next: () => WorkspaceStatus): void
  /** Write the file now if the index has changed since the last write. */
  flush(): void
  /** The final save, as `flush` makes it, and whether it succeeded: false when it failed. */
  flushChecked(): boolean
  /** Flush, then close the index and let the file go. */
  close(): void
  /**
   * At quit: the final save, then the phone's snapshot with its searches run
   * again, waiting `ms` for them at most (M2), then close.
   */
  quit(ms: number): Promise<void>
  /**
   * What a window's check found it showed unlike a fresh read (EA6, under
   * ALEPH_VERIFY_CHANGES): written beside the change sets' own misses, for
   * the e2e harness to fail the spec on.
   */
  reportWindowMiss(text: string): void
  /**
   * The files the load left out that no window has heard of yet, each once a
   * session: a window asks as it starts, since the open's come before it.
   */
  takeLeftOut(): string[]
  /**
   * The files and folders the session couldn't read that no window has heard
   * of yet, each once a session (#1362): a window asks as it starts.
   */
  takeUnread(): UnreadFile[]
  /** Whether this computer writes the folder's files now (EA13b, `document/role.ts`). */
  writesFiles(): boolean
  /** Why this computer may not tell which attachments nothing names, or null when it may (backlog #1353, `./session/asset-hold.ts`). */
  assetHold(): AssetCleanupHold | null
  /** The person's skip of the wait for the workspace's base: the open goes on now (#1378, `./base-wait.ts`). */
  skipBaseWait(): void
}

export function createWorkspaceSession(
  appDataDir: string,
  /** This build (`buildStamp`), which History names in each version. */
  build: string,
  startSemantic?: StartSemanticIndex,
  /** Hears each reload from the file; the app tells the windows. */
  onReload: ReloadListener = () => {},
  /** The app's preferences, for the activity log; without them, as in tests, none is kept. */
  preferences?: PreferenceStore,
  /** The bundled git, for the history; without it no history is kept. */
  gitPath: string | null = null,
  /** The search thread; without it the main process runs every search (tests). */
  startSearchRuns?: StartSearchRuns,
  /**
   * The rebuild behind the window (EA11, §2); without it, an index another
   * version of the load built is rebuilt at the open.
   */
  startRebuild?: StartRebuild,
  /** Hears the files the load leaves out; the app tells the windows. */
  onLeftOut: LeftOutListener = () => false,
  /** The snapshot's thread; without it the main process builds the snapshot (tests). */
  startSnapshots?: StartSnapshots,
  /**
   * Takes away a sync service's copy of a version the logs hold (EA13b): the app puts it in the system's Trash.
   * It settles once the copy is gone, and fails when the Trash refuses it (a volume with no Trash).
   */
  removeCopy: (file: string) => Promise<void> = file => {
    rmSync(file, { force: true })
    return Promise.resolve()
  },
  /** The Graph's places' thread; without it the main process makes their texts (tests). */
  startPlaces?: StartPlaces,
  /**
   * The workspace's large jobs' host (EA15b part 8,
   * docs/plans/ea15-the-budgets.md): an open that can only rebuild the index
   * runs there while this process answers. Without it, as in tests, every
   * open runs here.
   */
  jobs?: WorkspaceJobs,
  /** Hears the status change: an opening workspace's progress, and its landing. The app tells the windows. */
  onStatus: (status: WorkspaceStatus) => void = () => {},
  /** The save thread; without it the main process makes a save's bytes (tests). */
  startSaveBytes?: () => SaveBytes,
  /** Hears the files the session couldn't read; the app tells the windows. */
  onUnread: UnreadListener = () => false,
  /** Hears the workspace followed to its folder renamed or moved beside itself (#1694); the app starts the windows over on it. */
  onMoved: (status: WorkspaceStatus) => void = () => {},
): WorkspaceSession {
  let status: WorkspaceStatus = { path: null, dir: null, status: 'not_configured' }
  let current: OpenWorkspace | null = null
  /** An open building its index in the jobs process (EA15b part 8a), with the workspace's lock held for it. */
  let opening: { token: object; run: RunningJob; lock: { release: () => void }; folder: string; progress?: OpeningProgress } | null = null
  /** The lock a finished job hands its continuation, which re-enters `open` with it. */
  let heldLock: { folder: string; release: () => void } | null = null
  /** What the job's open found, consumed by the continuation's `open`. */
  let jobOpened: OpenedByJob | null = null
  /** The status as the window reads it, the opening's progress carried with it. */
  const statusNow = (): WorkspaceStatus =>
    opening?.progress === undefined ? status : { ...status, progress: opening.progress }
  /** The files left out that a window has heard of, or will: each is told once a session. */
  let toldLeftOut = new Set<string>()
  /** The ones no window has heard of yet, for the next to ask (`takeLeftOut`). */
  let pendingLeftOut: string[] = []
  /** The files the session couldn't read, each told once a session (#1362). */
  const unreadNotices = createUnreadNotices(onUnread)
  /** The wait for the workspace's base, while it runs: the window's skip ends it. */
  let baseWait: BaseWait | null = null

  /** Tell the files in `paths` the layout doesn't name that no window has heard of. */
  const noticeLeftOut = (paths: Iterable<string>) => {
    const fresh = [...paths].filter(p => !namedByLayout(p) && !toldLeftOut.has(p)).sort()
    if (fresh.length === 0) return
    for (const p of fresh) toldLeftOut.add(p)
    if (!onLeftOut(fresh)) pendingLeftOut.push(...fresh)
  }

  /**
   * The fields the last session owed, when more than a turn (E104,
   * docs/plans/e104-relaunch-fields-owed.md, `./open-settle.ts`): the first
   * turn runs here, and when nodes remain the window shows the opening state
   * while the rest go a chunk a turn. The continuation re-enters `open` with
   * the lock (`handed`), which skips both gates, and the open finds the log
   * empty. A turn that fails is logged and the open settles the rest inline;
   * a switch or a quit stops the turns (`close`). True when the turns run on.
   */
  function settleOwedFirst(next: WorkspaceStatus, folder: string, dir: string, lock: { release: () => void }): boolean {
    if (!owedWaiting(dir)) return false
    let run: RunningJob | null = null
    const token = {}
    // Its count, a turn at a time (EA15d): the first turn's comes before the window hears of the opening.
    const first: { progress?: OpeningProgress } = {}
    const heard = (progress: OpeningProgress) => {
      if (opening === null) {
        first.progress = progress
        return
      }
      if (opening.token !== token) return
      opening.progress = progress
      onStatus(statusNow())
    }
    try {
      run = startOwedSettle(dir, heard)
    } catch (err) {
      console.error('[startup] the fields the last session owed could not be settled before the open; the open settles them:', err)
    }
    if (run === null) return false
    opening = { token, run, lock, folder, ...first }
    status = { path: next.path, dir: next.dir, status: 'opening' }
    onStatus(statusNow())
    void run.done.then(result => {
      if (opening?.token !== token) return
      const o = opening
      opening = null
      if (!result.ok && result.error !== 'stopped') {
        console.error('[startup] the turns of the fields owed failed; the open settles the rest:', result.error)
      }
      if (!result.ok && result.error === 'stopped') return
      heldLock = { folder, release: o.lock.release }
      try {
        open(next, {})
      } catch (err) {
        console.error('[startup] the workspace failed to open after the turns of the fields owed:', err)
      }
      letHeldGo()
      onStatus(statusNow())
    })
    return true
  }

  function openOnceAnswered(folder: string, answer: Promise<void>, next: () => WorkspaceStatus): void {
    const held: WorkspaceStatus = { path: null, dir: folder, status: 'opening', progress: { phase: FOLDER_PHASE } }
    status = held
    void answer.then(() => {
      if (status !== held) return
      try {
        open(next())
      } catch (err) {
        const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
        console.error('[startup] the workspace failed to open once its folder answered:', detail)
        writeStartupError(appDataDir, detail)
        status = { path: null, dir: folder, status: 'unreadable' }
      }
      // Its folder found somewhere else, the windows start over on it, as `follow` has them.
      if (status.movedFrom === undefined) onStatus(statusNow())
      else onMoved(statusNow())
    })
  }

  /** The lock handed to a continuation, let go when the open did not take it. */
  function letHeldGo(): void {
    if (heldLock === null) return
    heldLock.release()
    heldLock = null
  }

  /**
   * A computer new to the workspace waits for the workspace's base (#1365,
   * #1378, docs/plans/seeded-apart-rejoin.md, step 5): a base whole is joined
   * in the jobs process at once; a base arriving, or another computer's folder
   * with none yet, holds the open on the opening state until the base is
   * whole, the person skips, or the limit runs out. The continuation re-enters
   * `open` with the lock and `waitedForBase`. A switch or a quit stops the
   * wait (`close`), which lets the lock go. True when the open goes on later.
   */
  function waitForBaseFirst(
    next: WorkspaceStatus,
    at: { folder: string; dir: string; lock: { release: () => void }; builtByJob: OpenedByJob | null },
  ): boolean {
    const { folder, dir, lock } = at
    const limitMs = baseWaitLimit()
    mkdirSync(dir, { recursive: true })
    const device = deviceIdentity(dir).id
    const coming = baseComing(dir, folder, device)
    if (coming.kind === 'none' || (coming.kind !== 'whole' && limitMs === 0)) return false
    const goOn = () => {
      heldLock = { folder, release: lock.release }
      // What the job before the wait built, which the open after it reads (`builtByJob`).
      jobOpened = at.builtByJob
      try {
        open(next, { waitedForBase: true })
      } catch (err) {
        console.error('[startup] the workspace failed to open after the wait for its base:', err)
      }
      // Not consumed (a throw before the lock step): let it go.
      letHeldGo()
      jobOpened = null
      onStatus(statusNow())
    }
    if (coming.kind === 'whole') {
      goOn()
      return true
    }
    const token = {}
    // Its first report comes before the window hears of the opening.
    let first: OpeningProgress = { phase: 'base' }
    const wait = startBaseWait({
      dir,
      folder,
      device,
      limitMs,
      pollMs: BASE_POLL_MS,
      heard: progress => {
        if (opening === null) {
          first = progress
          return
        }
        if (opening.token !== token) return
        opening.progress = progress
        onStatus(statusNow())
      },
    })
    baseWait = wait
    opening = { token, run: wait.run, lock, folder, progress: first }
    status = { path: next.path, dir: next.dir, status: 'opening' }
    onStatus(statusNow())
    void wait.run.done.then(result => {
      if (baseWait === wait) baseWait = null
      if (opening?.token !== token || !result.ok) return
      opening = null
      goOn()
    })
    return true
  }

  /**
   * Whether the open workspace's folder still holds `home.org` at its path,
   * asked at each poll (#1694, `./workspace-moved.ts`). Gone, it is looked for
   * beside itself at each poll and followed to the one folder there that
   * holds it; after `GONE_LOOK_MS` with none, or with two, the window says
   * Aleph can't find it.
   */
  function folderWatch(folder: string, dir: string): () => boolean {
    const gone: GoneFolder = { from: folder, stood: canonicalPath(folder), index: dir }
    let since: number | null = null
    return () => {
      if (holdsHome(folder)) {
        since = null
        return true
      }
      since ??= now()
      const to = findMoved(gone)
      if (to !== null) follow(gone, to)
      else if (now() - since >= GONE_LOOK_MS) lose(folder)
      return false
    }
  }

  /** The workspace followed to `to`, where its folder stands now (#1694): closed, its pointers moved, opened there, and the windows start over on it. */
  function follow(gone: GoneFolder, to: string): void {
    console.warn(`[workspace] ${gone.from} is gone, and the workspace's folder is at ${to}: it opens there`)
    close()
    try {
      movePointers(appDataDir, gone, to)
    } catch (err) {
      console.error(`[workspace] the workspace's pointers could not move to ${to}:`, err)
      lose(gone.from)
      return
    }
    open({ path: join(to, HOME_FILE), dir: to, status: 'ready', movedFrom: gone.from })
    onMoved(statusNow())
  }

  /** The workspace's folder gone, with no one folder beside it holding it (#1694): closed, and the window says Aleph can't find it. */
  function lose(folder: string): void {
    console.warn(`[workspace] ${folder} is gone, and no one folder beside it holds the workspace`)
    close()
    status = { path: null, dir: folder, status: 'missing' }
    onStatus(statusNow())
  }

  function open(next: WorkspaceStatus, request: OpenRequest = {}): void {
    // A rebuild reads the files: a rename's holders reach them first, whole (EA15b part 2c).
    if (request.rebuild === true && current !== null) {
      try {
        finalSave()
        current.catchUp(Infinity)
      } catch (err) {
        console.error('[org] the catch-up before the rebuild failed:', err)
      }
    }
    close()
    status = next
    toldLeftOut = new Set()
    pendingLeftOut = []
    unreadNotices.reset()
    if (next.status !== 'ready' || next.path === null) return
    const homePath = next.path
    // The workspace folder (docs/plans/workspace-vault.md), its files the
    // layout's (EA12a).
    const folder = next.dir ?? dirname(homePath)

    // One writer per workspace: another copy of Aleph with its own data
    // directory may have this workspace open already (./workspace-lock.ts).
    // A continuation after the jobs process built the index re-enters here
    // with the lock in hand (EA15b part 8a).
    const handed = heldLock !== null && heldLock.folder === folder ? heldLock : null
    if (heldLock !== null && handed === null) heldLock.release()
    heldLock = null
    const lock = handed !== null ? ({ held: true, release: handed.release } as const) : acquireWorkspaceLock(folder)
    if (!lock.held) {
      status = { path: homePath, dir: next.dir, status: 'in_use' }
      return
    }

    // `dir` here is the workspace's INDEX folder in app data.
    const dir = workspaceIndexDir(appDataDir, folder)
    // The zone the files write every time in, wherever the Mac is
    // (docs/plans/home-time-zone.md). An index read in another is read again.
    // Read without a write: the file's, else the kept index's, else the Mac's.
    // A folder recording none has it recorded once the index keeps the settings.
    const zone = fileZone(folder) ?? keptIndexZone(dir) ?? hostTimeZone()

    // What the jobs process's open found, when this is its continuation.
    const builtByJob = jobOpened
    jobOpened = null
    // A workspace whose index can only be rebuilt is built in the jobs
    // process (EA15b part 8a), and one whose document waits for a join of
    // the base and the logs joins there too (8b): the open returns at once,
    // the window shows the opening state with how far the job has got, and
    // the continuation re-enters here once it lands, where it finds a kept
    // index and a joined document.
    if (jobs !== undefined && (handed === null || request.waitedForBase === true) && (rebuildNeeded(dir, zone, request.rebuild === true) || joinWaiting(dir, folder))) {
      console.log(`[startup] ${folder}: the index can only be rebuilt; the jobs process builds it`)
      const token = {}
      const run = jobs.run(
        { kind: 'open', dir, folder, zone, build, gitPath, rebuild: request.rebuild === true },
        progress => {
          if (opening?.token !== token) return
          opening.progress = progress
          onStatus(statusNow())
        },
      )
      opening = { token, run, lock, folder }
      status = { path: homePath, dir: next.dir, status: 'opening' }
      onStatus(statusNow())
      void run.done.then(result => {
        if (opening?.token !== token) return
        const o = opening
        opening = null
        if (!result.ok) {
          o.lock.release()
          if (result.error === 'stopped') return
          console.error('[startup] the jobs process could not build the index:', result.error)
          writeStartupError(appDataDir, result.error)
          status = { path: homePath, dir: next.dir, status: 'unreadable', ...(o.progress === undefined ? {} : { failedIn: o.progress.phase }), ...(result.unreadFile === undefined ? {} : { unreadFile: result.unreadFile }) }
          onStatus(statusNow())
          return
        }
        const opened = result.opened ?? null
        if (opened !== null) console.log(`[startup] the jobs process built the index in ${opened.ms} ms (${opened.path})`)
        heldLock = { folder, release: o.lock.release }
        // A join after the wait for the base: what the job before the wait built rides along.
        jobOpened = openedBoth(builtByJob, opened)
        try {
          open(next, request.waitedForBase === true ? { waitedForBase: true } : {})
        } catch (err) {
          console.error('[startup] the workspace failed to open on the index the jobs process built:', err)
        }
        // Not consumed (a throw before the lock step): let them go.
        if (heldLock !== null) {
          heldLock.release()
          heldLock = null
        }
        jobOpened = null
        onStatus(statusNow())
      })
      return
    }
    if (request.waitedForBase !== true && waitForBaseFirst(next, { folder, dir, lock, builtByJob })) return
    if (handed === null && request.rebuild !== true && settleOwedFirst(next, folder, dir, lock)) return
    // The trash file's text rides along (EA4); a past version, read for
    // History, has none. And the note a rename's catch-up left in the
    // folder, which a rebuild from the files reads (EA15b part 2d).
    const load = (db: Database, content: string, trash?: string, behind?: ReadonlyMap<string, BehindEntry>) =>
      { loadFiles(db, content, { zone, ...(trash === undefined ? {} : { trash }), ...(behind === undefined ? {} : { behind }) }) }
    // What Aleph last wrote to each file, beside the index (EA12a), and
    // where a save of several files waits to land.
    const last = new LastWritten(lastWrittenDir(dir))
    const staging = orgWriteStaging(dir)
    // Which computer writes the files (EA13b, docs/plans/ea13-devices-in-sync.md,
    // §6): this one's part, read before the open, which takes what a writer
    // named as written. Its steps call the session's own, defined below.
    mkdirSync(dir, { recursive: true })
    const identity = deviceIdentity(dir)
    // What the open's parts share (`./session/context.ts`): the session's own, what the open
    // has in hand so far, and the rest as each part adds it, in the order below.
    const s = {
      appDataDir,
      startSemantic,
      onReload,
      preferences,
      gitPath,
      startSearchRuns,
      startRebuild,
      startSnapshots,
      removeCopy,
      startPlaces,
      jobs,
      startSaveBytes,
      noticeLeftOut,
      noticeUnread: unreadNotices.note,
      folderHere: folderWatch(folder, dir),
      get current() {
        return current
      },
      folder,
      dir,
      zone,
      builtByJob,
      load,
      last,
      staging,
      identity,
    } as SessionOpen
    installRole(s)
    // Every version of the file, in a repo beside the index (H1,
    // docs/plans/history.md), with the copy the folder carries read in
    // before the file as found is committed: a moved folder, or a new Mac,
    // brings its versions (V2, docs/plans/v2-self-contained-workspace.md).
    s.history = null
    if (gitPath !== null) {
      s.history = WorkspaceHistory.open({
        gitPath,
        dir,
        build,
        bundles: historyBundleDir(folder),
        // The jobs process's open read them in moments ago (part 8).
        bundlesRead: builtByJob !== null,
        zone,
        // The computer that writes the files commits the versions and writes
        // the bundles (EA13c, §10); until the role's first step, one that
        // finds no other writing counts as writing, so the open's versions
        // are kept.
        // A writer handing the role over holds it until History's versions
        // are named: a quit meanwhile commits them and writes their bundle (E103).
        writes: () => s.role.holding || (!s.roleDecided && !s.anotherWrites),
        bundled: head => { s.role.wroteHistory(head) },
        // The folder's copy read in for the role's check: the role asks again (E103).
        readIn: () => { s.devicesSoon() },
        // A large version's scan runs in the jobs process (EA15b part 2e).
        ...(jobs === undefined
          ? {}
          : {
              scan: files =>
                jobs.run({ kind: 'scan', gitPath, repo: join(dir, HISTORY_REPO), files }).done.then(result => {
                  if (!result.ok) throw new Error(result.error)
                  if (result.scanned === undefined) throw new Error('the scan gave no answer')
                  return result.scanned
                }),
            }),
      })
    }
    const opened = openWorkspaceIndex(dir, folder, {
      load,
      reload: (d, before, after) => reloadByHeading(d, before, after, { syncTagTemplate: loadBroadcast }),
      loadVersion: LOAD_STAMP,
      zone,
      behind: startRebuild !== undefined,
      // The jobs process built or joined the index moments ago (part 8).
      fresh: builtByJob !== null,
      rebuild: request.rebuild === true,
      ...(s.history === null ? {} : { history: s.history }),
      named: s.role.openNamed(s.anotherWrites),
    })
    if (!opened.ok) {
      s.history?.close()
      // Nothing is written: the file stays as it is (./open-workspace.ts).
      const detail = opened.error instanceof Error ? (opened.error.stack ?? opened.error.message) : String(opened.error)
      console.error('[org] the workspace could not be loaded:', detail)
      writeStartupError(appDataDir, detail)
      status = { path: homePath, dir: next.dir, status: 'unreadable', ...refusedBy(opened.error) }
      lock.release()
      return
    }
    s.opened = opened
    // Written down as well as printed: a packaged app's output goes nowhere,
    // and this is how a launch on the user's machine says which path it took.
    console.log(`[startup] ${folder}: index ${opened.path} in ${opened.ms} ms`)
    if (opened.leftOut.length > 0) console.log(`[startup] left out of the load, which the layout doesn't name: ${opened.leftOut.join(', ')}`)
    if (opened.leftOut.length > 0) noticeLeftOut(s.leftOutBut(listOrgFiles(folder).files))
    try {
      writeFileSync(
        join(dir, 'last-open.json'),
        `${JSON.stringify(
          {
            path: opened.path,
            ms: opened.ms,
            at: nowDate().toISOString(),
            ...(builtByJob === null ? {} : { job: { path: builtByJob.path, ms: builtByJob.ms } }),
          },
          null,
          2,
        )}\n`,
      )
    } catch {
      // why: last-open.json is a diagnostic of the launch's path; without it the workspace opens the same and no user data is lost.
    }
    installServices(s)
    installDocument(s)
    installKept(s)
    installCopies(s)
    installState(s)
    installSave(s)
    installCatchUp(s)
    installBuilds(s)
    installVersions(s)
    installCheck(s)
    installOutside(s)
    installGone(s)
    installReturning(s)
    installReload(s)
    installSwap(s)
    installDevices(s)
    installWatch(s)

    // The workspace's settings are the index's while the session is open
    // (EA13c): a window reads and writes them there, and its focus has the
    // writer read an edit made in the file by hand.
    keepSettingsIn(folder, {
      read: () => settingsFromIndex(s.db),
      write: next => {
        if (!writeSettingsToIndex(s.db, next, now())) return
        // A Calendar level's tag chosen or cleared: its nodes carry what the setting says now, and the windows read them again.
        settleCalendarTags(s.db)
        notifyGraphChanged()
        s.requestOrgSync()
        s.numbersMayHaveChanged()
      },
      // Checking writes the index: a large write of your own in slices goes first, and the next ask checks (EA15b part 3).
      check: () => {
        if (s.writing) return
        const was = s.copies.checkSettings()
        if (was === null) return
        // An edit made in the file by hand, taken (backlog #1403): the Library's view follows its setting, as at an open (EA12c), and the document's log takes the rows.
        const { library, calendarTags } = settingsFromIndex(s.db)
        if (!settingsEqual(was.library, library)) applyLibraryView(s.db, library, now())
        if (!settingsEqual(was.calendarTags, calendarTags)) {
          settleCalendarTags(s.db)
          notifyGraphChanged()
        }
        s.requestOrgSync()
        s.numbersMayHaveChanged()
      },
    })
    // A folder whose settings record no zone records the one the open read in, now in the index.
    homeTimeZone(folder, zone)
    // Likewise the numbers: the Mac's region's marks, recorded once (FX2 step 8).
    recordNumbers(folder)

    current = {
      ctx: {
        db: s.db,
        requestOrgSync: s.requestOrgSync,
        line: s.line,
        cutVersion: s.cutVersion,
        settleVersion: s.settleVersion,
        ...(s.semantic === null ? {} : { semantic: s.semantic }),
        searches: s.searches,
        lists: s.lists,
        holders: s.holders,
        unlinked: s.unlinked,
        related: s.related,
        days: s.days,
        ...(s.searchRuns === null ? {} : { graphLines: filter => s.searchRuns?.graphLines(filter) ?? Promise.resolve(null) }),
        filters: s.filters,
        formulas: s.formulas,
        workspace: workspaceKey(folder),
        indexDir: dir,
        folder,
        ...(s.activity === null ? {} : { activity: s.activity }),
        ...(s.document === null
          ? {}
          : {
              devices: {
                name: s.document.identity.name,
                textFrom: (id: string) => present(s.document).textFrom(id),
                list: () => ({ thisComputer: thisComputerWord(), devices: listDevices(s.role, present(s.document).folder, present(s.document).identity.name, now()) }),
              },
            }),
        ...(s.history === null
          ? {}
          : {
              history: s.history,
              // A past version's graph is left to a read that needs it (EA14b).
              versions: new VersionIndexes(s.history, (db, content) => { loadFiles(db, content, { zone, graph: false, days: false }) }, workspaceKey(folder)),
            }),
      },
      homePath,
      release: lock.release,
      cancel: s.cancel,
      flush: s.flush,
      catchUp: deadline => {
        // The rows' text left to build first, for half the time, so the save the catch-up makes takes them (D9).
        s.buildNow((performance.now() + deadline) / 2)
        return s.catchUpNow(deadline, Infinity, true)
      },
      versionWaits: s.versionWaits,
      writer: () => s.writer,
      changes: () => s.changes,
      copies: () => s.copies,
      trashHeld: () => s.trashHeld,
      trashFile: () => s.trashFile,
      document: s.document,
      role: s.role,
      snapshots: s.snapshots,
      semantic: s.semantic,
      searchRuns: s.searchRuns,
      snapshotBuilds: s.snapshotBuilds,
      placesTexts: s.placesTexts,
      history: s.history,
      windowMisses: s.verifying ? join(dir, 'window-change-misses.log') : null,
    }
    // What the other devices wrote since this one last ran, then the role,
    // before the first save (EA13b).
    s.takeFromDevices()
    s.role.tick()
    s.roleDecided = true
    // The note of a rename's catch-up, as the index lists it, once the role is known (EA15b part 2d).
    s.syncLabelsNote()
    s.startWatching()
    s.armMidnight()
    // Every formula found, and its value worked out in tasks after the open (FX2).
    s.formulas.open(current.ctx)
    if (s.indexLoad !== LOAD_STAMP) s.rebuildBehind()
    // A rename's holders an earlier session left behind (a quit or a crash
    // mid-catch-up) follow once the launch's writes pause (EA15b part 2c).
    s.armCatchUp(ORG_FLUSH_DEBOUNCE_MS)
    // And the rows' text a load, a quit or a crash left to build (docs/plans/built-text.md, D9).
    s.armBuilds(ORG_FLUSH_DEBOUNCE_MS)
    // A snapshot of another file than the one the index holds (an edit made
    // while Aleph was closed) is written again.
    void s.snapshots.opened()
    // A window open across the switch reads everything; one that loads reads it anyway.
    sendEverything()
  }

  function finalSave(): boolean {
    if (current === null) return true
    try {
      // A large write of your own in slices ends first, holding the process
      // (EA15b part 3): a quit, a switch and a close write it whole.
      current.ctx.line?.finish()
      // A rename still being typed relabels before the final save
      // (docs/plans/other-names.md).
      settleAllLabels(current.ctx)
      current.flush()
      return true
    } catch (err) {
      console.error('[org] final sync failed:', err)
      return false
    }
  }

  function flush(): void {
    if (current === null) return
    finalSave()
    // The phone's snapshot, after the final save.
    current.snapshots.flush()
  }

  /** The final save alone, for a caller that must know it landed before it moves the folder. */
  function flushChecked(): boolean {
    return finalSave()
  }

  async function quit(ms: number): Promise<void> {
    const quitting = current
    if (quitting === null) return
    const started = performance.now()
    finalSave()
    // A rename's holders, as far as half the hold allows; the rest at the
    // next launch (EA15b part 2c).
    try {
      quitting.catchUp(started + ms / 2)
    } catch (err) {
      console.error('[org] the catch-up at quit failed:', err)
    }
    // The phone's snapshot runs its searches again for that save (M2).
    await quitting.snapshots.finish(Math.max(0, ms - (performance.now() - started)))
    // Unless a switch closed it meanwhile.
    if (current === quitting) close()
  }

  function close(): void {
    // An open still building in the jobs process: the job goes, and the next
    // open starts over (`index.db.new` left behind is removed then).
    if (opening !== null) {
      const o = opening
      opening = null
      o.run.stop()
      o.lock.release()
    }
    if (current === null) return
    flush()
    const { ctx, release, semantic, searchRuns, snapshotBuilds, placesTexts, history, versionWaits } = current
    const writer = current.writer()
    const changes = current.changes()
    const copies = current.copies()
    const trashHeld = current.trashHeld()
    const trashFile = current.trashFile()
    const document = current.document
    const role = current.role
    // The settings are the folder's file's again (EA13c).
    if (ctx.folder !== undefined) keepSettingsIn(ctx.folder, null)
    // The final save scheduled an idle check; the index it would read is
    // about to close.
    current.cancel()
    // And the phone's snapshot writes nothing more.
    current.snapshots.close()
    current = null
    // The last version, committed while the process waits, then the
    // folder's copy of the history, before the index and the lock go; the
    // versions open for reading go with the session. Saves half caught up
    // after a rename go uncommitted: the next launch's catch-up ends in a
    // version of every file (EA15b part 2c).
    ctx.versions?.closeAll()
    if (versionWaits()) history?.dropPending()
    history?.close()
    // The role given up, after History's last bundle and before the document closes (EA13b).
    role.close()
    semantic?.stop()
    searchRuns?.stop()
    snapshotBuilds.stop()
    // The places' last texts are made here, at the copies' close below.
    placesTexts.stop()
    ctx.activity?.close()
    try {
      // The folder's copies, last, while the index is still open, and the
      // document, whose log takes what it holds.
      copies.close()
      document?.close()
      // The trash file's last render, for the next launch's first save (#1988).
      trashFile.keep()
      writer.uninstall()
      setChangeSource(null)
      changes.uninstall()
      trashHeld.uninstall()
      ctx.db.close()
    } catch (err) {
      console.error('[org] failed to close the index:', err)
    }
    release()
  }

  return {
    getCtx: () => current?.ctx ?? null,
    getStatus: statusNow,
    getFolder: () => (status.progress?.phase === FOLDER_PHASE ? null : status.dir),
    getOrgPath: () => current?.homePath ?? '',
    open,
    openOnceAnswered,
    flush,
    flushChecked,
    close,
    quit,
    reportWindowMiss: (text: string) => {
      const log = current?.windowMisses ?? null
      if (log !== null) appendFileSync(log, text.endsWith('\n') ? text : `${text}\n`)
    },
    takeLeftOut: () => {
      const files = pendingLeftOut
      pendingLeftOut = []
      return files
    },
    takeUnread: unreadNotices.take,
    writesFiles: () => current?.role.writing ?? false,
    assetHold: () => (current === null ? 'not-writer' : assetHold(current.role, current.document)),
    skipBaseWait: () => {
      baseWait?.skip()
    },
  }
}
