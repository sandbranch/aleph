// What the open's parts know of each other: the thresholds, the flags and timers of a save,
// a take, a read and a reload under way, the workspace's write line, and `cancel`, which
// stops them all.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { join } from 'node:path'
import { DB_FILENAME } from '../db/index.js'
import { sendChangeSet, sendEverything, sendLongWrite } from '../ipc/graph-changed.js'
import { WriteLine } from '../services/write-line.js'
import { forgetTagLineage } from '../services/tag-lineage.js'
import { keptTaking, markTaking, refusedTaking } from '../services/take-away.js'
import { EncodedText, markIndexDirty, readOrgFileRecords } from '../org-file-state.js'
import { trashRecord } from '../workspace-trash.js'
import { readAheadIfAny } from '../open-workspace.js'
import { PhoneCaptures } from '../phone-captures.js'
import { fetchKeptOnline, keptOnline } from '../workspace-folder.js'
import { type SessionOpen, UNREAD_FIRST_MS } from './context.js'
import { now as clockNow } from '@aleph/shared/clock'

/**
 * From how many bytes of rendered text a save's ids and writes go through
 * the thread pool (EA15b, part 1c, docs/plans/ea15-the-budgets.md). Below
 * it they cost a millisecond or two, and the save lands at once.
 * `ALEPH_SAVE_POOL_BYTES` sets another: 0 sends every save through the pool.
 */
const SAVE_POOL_BYTES = 1 << 20

/**
 * From how long a save that lands at once has held the process when it is
 * about to write its files: it asks again whether a file it writes changed
 * outside Aleph since its caller read the folder (LR1, backlog #90,
 * docs/plans/save-asks-again.md). A save that flies asks always. Under it
 * the stretch is the render's few milliseconds, and the ask, a look at each
 * file it writes, would cost every gesture's save its count of files.
 * `ALEPH_SAVE_ASK_AGAIN_MS` sets another: 0 has every save ask.
 */
const SAVE_ASK_AGAIN_MS = 100

/**
 * From how many bytes of unheard log another device's change is imported in
 * the jobs process and lands in steps (EA15b part 8c,
 * docs/plans/ea15-the-budgets.md; your answer of 2026-11-15: in place, in
 * small steps). Below it a take runs in one pass, as it always has. A row
 * is 150 to 320 bytes of log and costs a one-pass take 0.9 ms at 10,000
 * blocks and 1.5 ms at 100,000, with its change set a third more: 16 KiB is
 * some 55 rows, about 100 ms at 100,000 blocks, where the 512 KiB it was
 * held 1.1 s at 28,000 for a tag off 1,255 rows (part 7).
 * `ALEPH_TAKE_JOB_BYTES` sets another: 0 sends every take through the job.
 */
const TAKE_JOB_BYTES = 16 * 1024

/**
 * From how many blocks and lists named a save renders in the jobs process
 * (EA15b part 3, docs/plans/ea15-the-budgets.md, decision 21), counted from
 * the writer's trigger tables before any render. At 100,000 blocks a tag's
 * row costs the save 0.22 ms, so 500 rows hold the main process about
 * 110 ms. Only the debounced save goes there: one that must land before it
 * returns (a quit, `settle`, a catch-up's landing) renders here.
 * `ALEPH_SAVE_JOB_BLOCKS` sets another; a negative one sends no save there.
 */
const SAVE_JOB_BLOCKS = 500

/**
 * Files changed outside Aleph whose sizes pass this together are read in
 * the jobs process (EA15b part 4, docs/plans/ea15-the-budgets.md, decision
 * 14, `found-job.ts`). Reading, hashing and cutting a file hold the main
 * process about 6 ms a MB, and a fork holds it 50 to 170 ms (E43): under
 * the bound the watch's reload reads here. Only the watch's reload goes
 * there: one whose caller holds the process (a quit, History opening, a
 * catch-up's landing) reads here. `ALEPH_FOUND_JOB_BYTES` sets another: 0
 * sends every file the watch finds changed through the job.
 */
const FOUND_JOB_BYTES = 16 * 1024 * 1024

export function installState(s: SessionOpen): void {
  const { startSaveBytes } = s
  // Every save checks every one; the e2e harness sets it.
  s.verifyEverySave = process.env['ALEPH_VERIFY_ORG_WRITES'] === '1'
  s.poolBytes = Number(process.env['ALEPH_SAVE_POOL_BYTES'] ?? SAVE_POOL_BYTES)
  s.askAgainMs = Number(process.env['ALEPH_SAVE_ASK_AGAIN_MS'] ?? SAVE_ASK_AGAIN_MS)
  s.takeJobBytes = Number(process.env['ALEPH_TAKE_JOB_BYTES'] ?? TAKE_JOB_BYTES)
  s.saveJobBlocks = Number(process.env['ALEPH_SAVE_JOB_BLOCKS'] ?? SAVE_JOB_BLOCKS)
  s.foundJobBytes = Number(process.env['ALEPH_FOUND_JOB_BYTES'] ?? FOUND_JOB_BYTES)
  /** Stands for a text the jobs process rendered and staged (EA15b part 3): this process never held it. */
  s.AWAY = new EncodedText('')
  // And every reload by heading against a fresh load (EA11).
  s.verifyingReloads = process.env['ALEPH_VERIFY_RELOAD'] === '1'
  s.dirty = false
  s.timer = null
  /** The document's log, waiting on a write the files don't hold (EA13c). */
  s.logTimer = null
  s.idleTimer = null
  /** The session closed, or its index failed to reopen after a reload: nothing more is written. */
  s.stopped = false
  /** A row was left with its edit still to be saved: that save cuts a version. */
  s.cutAtSave = false
  /**
   * A save whose ids and writes are in the thread pool (EA15b, part 1c,
   * `SaveFlight`): until it lands, its render's edits are in neither the
   * folder nor `dirty`. Whatever reads the folder, its record, Aleph's
   * copies or History's pending versions lands it first (`settle`).
   * A large save rendering in the jobs process is the save in flight too
   * (EA15b part 3, `saveAway`): its `finish` stops the job and renders here.
   */
  s.flight = null
  /** The save thread, started at the first save that flies (EA15b part 2d). */
  s.saveBytes = null
  /** The debounced save came due while one flew: it follows the landing. */
  s.saveOwed = false
  /**
   * The next step of a rename's catch-up (EA15b part 2c): the holders'
   * headings the files take a few at a time once the writes pause.
   */
  s.catchTimer = null
  /** A catch-up's save waited for a file still being written outside Aleph, this many times (EA15b part 2e, F10). */
  s.landWaited = 0
  /** When the first step rendered since the last save's render (EA15b part 2e); null with nothing rendered since. */
  s.aheadSince = null
  /** The idle check met a rename's holders still behind: it runs once they're written. */
  s.checkOwed = false
  /** The rebuild behind the window waits for them too: it reads the files. */
  s.rebuildOwed = false
  /**
   * Another device's large change is on its way in (EA15b part 8c): the
   * import in the jobs process, then the apply in ticks here. Saves, the
   * document's own work, the role's steps and the watcher's reloads wait
   * for the landing; the index keeps every edit meanwhile.
   */
  s.taking = false
  /**
   * A large write of your own runs in slices (EA15b part 3,
   * `services/write-line.ts`): one transaction held open across ticks.
   * What a take parks waits for it too, and whatever else would write the
   * index on a timer or an event, or read it whole: a rollback would take
   * such a write with it, and a reader would hold half a write.
   */
  s.writing = false
  /**
   * The workspace's write line: every call waits its turn in it, and a
   * large write runs through it. It starts one only with no save in flight
   * and no take applying, since a save's landing writes its record into
   * the index, which a rollback would take back with the files written.
   */
  s.line = new WriteLine({
    ready: () => s.flight === null && !s.taking,
    begin: () => {
      s.writing = true
      s.document?.park()
      // No whole run starts on the search thread until it ends: the thread
      // reads committed rows alone, and would miss the slices made so far.
      for (const kept of [s.searches, s.lists, s.holders, s.unlinked, s.days, s.formulas]) kept.hold()
      s.filters.holdRuns()
      // The rows held for a redo, as they stand: a rollback puts them back so.
      markTaking(s.db)
    },
    end: (committed) => {
      s.writing = false
      s.document?.unpark()
      if (committed) keptTaking(s.db)
      if (!committed) {
        // What a step kept in memory of the rows it wrote went with them:
        // the tags' lineage, read inside the transaction, and the rows an
        // undo began holding or a redo brought back.
        forgetTagLineage(s.db)
        refusedTaking(s.db)
        // What its slices told the kept views and the windows never was: all read again.
        s.changes.dropAll()
        s.clearKept()
        sendEverything()
        // The index's mark went with the rollback when a slice's write was
        // the first since the last save: an edit still to save keeps it.
        if (s.dirty && s.db.open) {
          try {
            markIndexDirty(s.db)
          } catch (err) {
            console.error('[org] failed to mark the index changed:', err)
          }
        }
      }
      // The runs that waited start now, on the write committed or rolled back.
      for (const kept of [s.searches, s.lists, s.holders, s.unlinked, s.days, s.formulas]) kept.unhold()
      s.filters.unholdRuns()
      // A reload of many headings lands with its commit, before a save or a call that waited (`slicing`).
      try {
        s.slicing?.ended(committed)
      } catch (err) {
        console.error('[org] the reload from the file failed:', err)
      }
      s.afterTaking()
    },
    changed: () => {
      s.requestOrgSync()
      sendChangeSet()
    },
    progress: sendLongWrite,
    // The WAL's checkpoint after a large write, on the save thread's own
    // connection (EA15b part 16, E95).
    ...(startSaveBytes === undefined ? {} : { checkpoint: () => (s.saveBytes ??= startSaveBytes()).checkpoint(join(s.dir, DB_FILENAME)) }),
  })
  /**
   * Files changed outside Aleph are being read in the jobs process (EA15b
   * part 4, `readAway`): the debounced save, a rename's catch-up, the idle
   * check, a take, a filing of the phone's captures and a swap wait for
   * its answer to land, the index keeping every edit meanwhile, and a
   * second change found sets `again`. A caller that holds the process
   * stops it and reads here (`stopReading`). `gen` is `saveGen` as it
   * started: an answer from before another save is dropped.
   */
  s.reading = null
  /** The jobs process's read failed: the watch's next one is made here. */
  s.readHere = false
  /**
   * A reload from outside runs in turns (EA15b part 4b, step 7,
   * `reloadFiles`): its tries each a task, the write line held between
   * them, and a try of many headings in slices on the line (part 4, step
   * 7). The line tells it each such try's end, in the tick of its commit
   * or its rollback: the foreign keys go back on, and a try that committed
   * lands there (its records, its copies, its save), so a quit that
   * finishes the write finds the files recorded as the index holds them.
   * Null once it is over, or given up: a quit, a switch or a rebuild takes
   * it (`cancel`), and it ends at its next turn, a try rolled back then
   * followed by none.
   */
  s.slicing = null
  /**
   * A reload from outside is under way: its files read in the jobs
   * process (`reading`), or its tries and slices running (`slicing`).
   * What would write the index or the files, or read them whole, waits
   * for its landing: the debounced save, a rename's catch-up, the idle
   * check, a take, a filing of the phone's captures, a swap, the watch.
   * The writer's role waits for the tries and slices alone (`slicing`):
   * a reload still reading asks the role at its landing.
   */
  s.reloading = () => s.reading !== null || s.slicing !== null
  /** The import running in the jobs process, stopped at a switch or quit. */
  s.takeRun = null
  /** The idle check's render running in the jobs process (part 8d). */
  s.checkRun = null
  /** Saves landed since the session opened: a check whose count moved reads a changed index, and starts again. */
  s.saveGen = 0
  /** Names each save's staged files apart. */
  s.flights = 0
  s.watcher = null
  s.watchTimer = null
  s.devicesTimer = null
  s.watchPoll = null
  /** The phone's captures (M2), filed as they arrive: watched while the file is. */
  s.captures = new PhoneCaptures(s.folder, (file) => s.fileFromPhone(file))
  /** What the open couldn't read (#1345), each read again once its first wait is out. */
  const now = clockNow()
  s.unread = new Map([...s.opened.unread].map(([key, code]) => [key, { code, wait: UNREAD_FIRST_MS, next: now + UNREAD_FIRST_MS, since: now }]))
  // A file kept online only is fetched at once, and the window hears of it only if it stays so (#1363, #1399).
  fetchKeptOnline(new Map([...s.opened.unread].filter(([, code]) => keptOnline(code)).map(([key, code]) => [join(s.folder, key), code])))
  s.noticeUnread(new Map([...s.opened.unread].filter(([, code]) => !keptOnline(code))))
  /** The files the index holds back: those it couldn't write are written once they read (`releaseHeld`). */
  s.held = new Set(readAheadIfAny(s.opened.db))
  /** The recorded files the folder lacks: the first reload that finds one gone starts its minute (#2019). */
  s.gone = new Map()
  // Holding the role as it opens, its tenure names each file as the open recorded it (#1845).
  s.role.opened(new Map([...readOrgFileRecords(s.db)].map(([path, r]) => [path, r.blob])), trashRecord(s.db)?.sha256 ?? null)

  s.cancel = () => {
    // A take's import in the jobs process goes with the session's timers;
    // one transaction means it leaves nothing half-written (part 8c). The
    // idle check's job reads only (part 8d).
    s.takeRun?.stop()
    s.takeRun = null
    s.takeLine.end('cancelled')
    s.checkRun?.stop()
    s.checkRun = null
    // The read of changed files there goes too: whoever holds the process reads them here (EA15b part 4).
    s.stopReading()
    // And a reload in turns ends at its next turn, followed by no further try: the line finished its write, or rolled it back.
    s.slicing = null
    if (s.timer !== null) clearTimeout(s.timer)
    s.timer = null
    if (s.catchTimer !== null) clearTimeout(s.catchTimer)
    s.catchTimer = null
    if (s.buildTimer !== null) clearTimeout(s.buildTimer)
    s.buildTimer = null
    s.buildLine.end('cancelled')
    if (s.logTimer !== null) clearTimeout(s.logTimer)
    s.logTimer = null
    if (s.idleTimer !== null) clearTimeout(s.idleTimer)
    s.idleTimer = null
    if (s.watchTimer !== null) clearTimeout(s.watchTimer)
    s.watchTimer = null
    if (s.watchPoll !== null) clearInterval(s.watchPoll)
    s.watchPoll = null
    if (s.devicesTimer !== null) clearTimeout(s.devicesTimer)
    s.devicesTimer = null
    s.watcher?.close()
    s.watcher = null
    s.captures.stop()
    if (s.laterTimer !== null) clearTimeout(s.laterTimer)
    s.laterTimer = null
    s.later = new Set()
    if (s.midnightTimer !== null) clearTimeout(s.midnightTimer)
    s.midnightTimer = null
    // A build behind the window, made moot by a rebuild, a switch or a quit.
    s.behind?.stop()
    s.behind = null
    if (s.swapTimer !== null) clearTimeout(s.swapTimer)
    s.swapTimer = null
    // The save thread goes with them; a save that flies after starts it again.
    s.saveBytes?.stop()
    s.saveBytes = null
  }
}
