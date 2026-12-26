// The watch on the workspace folder (LR1): a change found, settled and reloaded, and the
// changed files read in the jobs process.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { watch } from 'node:fs'
import { auditScope } from '../audit.js'
import { join } from 'node:path'
import { namedByLayout } from '@aleph/org'
import { PHONE_CAPTURES_DIR } from '@aleph/shared'
import { NEVER_IN_PART } from '../org-sync/reload-parts.js'
import { readOrgFileRecords } from '../org-file-state.js'
import { lastWrittenDir, listedByFolder, type FolderListing } from '../workspace-folder.js'
import { HISTORY_REPO } from '../history/workspace-history.js'
import { type SessionOpen, WATCH_WAITS, type ReloadResult, WATCH_SETTLE_MS } from './context.js'

/** A path in the folder that is a device's: its file or its log (EA13, `document/folder.ts`). */
const DEVICE_PATH = /^\.aleph[\\/]devices[\\/]/u

/** A path in the folder that is in the phone's captures' folder (M2, `phone-captures.ts`). */
const CAPTURE_PATH = new RegExp(`^${PHONE_CAPTURES_DIR}[\\\\/]`, 'u')

/**
 * How often the file's size and time are read besides the watch: macOS can
 * drop an event close to a watch's start, and a synced folder can report
 * late. A stat costs nothing.
 */
const WATCH_POLL_MS = 5000

export function installWatch(s: SessionOpen): void {
  // The folder, and the layout's folders in it, since a sync service or an
  // editor often replaces a file by a rename, which a watch on the file
  // itself loses. Aleph's own saves fire it too, and find the files as
  // they left them.
  s.startWatching = () => {
    if (s.watcher !== null || s.watchPoll !== null || s.stopped) return
    // And the phone's captures' folder, whose waiting captures file now (M2).
    s.captures.start()
    try {
      s.watcher = watch(s.folder, { recursive: true }, (_event, file) => {
        // Another device's log or file: its writes, and the role, taken
        // as they land rather than at the poll (EA13b).
        if (file !== null && DEVICE_PATH.test(file)) {
          s.devicesSoon()
          return
        }
        // A phone's capture: the intake files it now, and watches its folder from here on, so a
        // folder the phone makes after the open waits for no poll (#2027).
        if (file !== null && CAPTURE_PATH.test(file)) {
          s.captures.heard(file.slice(PHONE_CAPTURES_DIR.length + 1))
          return
        }
        // A file the layout doesn't name is read for its name alone: the
        // window hears of one the load leaves out.
        if (file !== null && !namedByLayout(file) && !listedByFolder(file)) return
        s.watchSoon(0)
      })
      s.watcher.on('error', (err) => {
        console.error('[org] the watch on the workspace folder failed:', err)
      })
    } catch (err) {
      console.error('[org] the workspace folder can’t be watched; edits made outside Aleph load at the next check:', err)
    }
    s.watchPoll = setInterval(() => {
      auditScope('watch-poll', () => {
        // A folder gone from its path is looked for beside itself (#1694), and nothing else here reads it meanwhile.
        if (!s.folderHere()) return
        // The poll reads the captures' folder too, and the other devices' logs
        // and files, which may pass the role (EA13b).
        s.captures.poll()
        s.takeFromDevices()
        // The role waits for a save in flight, a take, a large write or a reload in turns (`slicing`) to land: the
        // next poll steps. A reload whose files the jobs process reads lets it pass: its landing asks the role first.
        if (s.flight === null && !s.taking && !s.writing && s.slicing === null) s.role.tick()
        // The writer's versions, as its bundles land (EA13c).
        if (!s.role.writing && !s.role.handingOver) s.history?.takeBundles()
        if (s.watchTimer !== null || s.stopped || !s.db.open || s.flight !== null || s.reloading()) return
        // A file that couldn't be read is read again once its wait is out, and no sooner (#1345), or a file kept online only came, came due or went (#1363, #1399).
        const found = s.listFolder()
        s.noticeLeftOut(s.leftOutBut(found.files))
        if (s.movedIn(found).paths.length > 0 || s.cloudNews(found)) s.watchSoon(0)
        // A file held back that reads again is written, though nothing else changed.
        if (s.held.size > 0) s.releaseHeld()
      })
    }, WATCH_POLL_MS)
    s.watchPoll.unref()
  }
  s.watchSoon = (waited: number) => {
    if (s.watchTimer !== null) clearTimeout(s.watchTimer)
    s.watchTimer = setTimeout(() => {
      auditScope('watch-reload', () => {
        s.watchTimer = null
        if (s.current?.ctx.db !== s.db || s.stopped) return
        // Changed files are being read in the jobs process (EA15b part 4): a change since follows their landing.
        if (s.reading !== null) {
          s.reading.again = true
          return
        }
        // A save still landing, a take (part 8c), a large write of your own (EA15b part 3) or a reload in turns
        // (part 4b), whose tries read the files as they were found: the reload waits for it.
        if (s.flight !== null || s.taking || s.writing || s.slicing !== null) {
          s.watchSoon(waited)
          return
        }
        try {
          const listing = s.listFolder()
          s.noticeLeftOut(s.leftOutBut(listing.files))
          // Large files are read in the jobs process, by the computer that
          // writes the files (EA15b part 4); one whose read failed there is read here.
          const here = s.readHere
          s.readHere = false
          if (s.jobs !== undefined && s.role.writing && !here) {
            const moved = s.movedIn(listing)
            if (moved.paths.length > 0 && moved.bytes >= s.foundJobBytes) {
              s.readAway(listing, moved.paths, waited)
              return
            }
          }
          const result = s.reloadFiles(waited >= WATCH_WAITS, listing, false)
          // A write still in progress outside: read again shortly.
          const after = (did: ReloadResult | null) => {
            if (did === 'wait') s.watchSoon(waited + 1)
          }
          // Many headings land in slices (EA15b part 4, step 7): what follows waits for the last.
          if (result instanceof Promise)
            void result.then(after, (err: unknown) => {
              console.error('[org] the reload from the file failed:', err)
            })
          else after(result)
        } catch (err) {
          console.error('[org] the reload from the file failed:', err)
        }
      })
    }, WATCH_SETTLE_MS)
  }

  /**
   * The read of changed files in the jobs process, stopped: a caller that
   * holds the process (a quit, a switch, History opening, a catch-up's
   * landing) reads them itself (EA15b part 4, decision 16).
   */
  s.stopReading = function stopReading(): void {
    if (s.reading === null) return
    const { run, label } = s.reading
    s.reading = null
    run.stop()
    s.dropFound(label)
    // A save that waited for it is due now, where its caller's own save doesn't take it first.
    if (s.saveOwed && !s.stopped) {
      s.saveOwed = false
      if (s.timer === null) s.armSave(0)
    }
  }

  /**
   * Large files changed outside Aleph, read in the jobs process (EA15b
   * part 4, docs/plans/ea15-the-budgets.md, decisions 14 to 18,
   * `found-job.ts`): it hashes each of `moved`, answers one only touched
   * with its record, cuts a changed one against Aleph's copy, stages its
   * bytes as the next copy and stores them in History's repository. No
   * text crosses, and the reload lands here from the parts, in its turn
   * on the write line. Until then the session is `reading`. An answer
   * from before another save is dropped with what it staged, and the
   * watch reads again; a job that fails leaves the next read to this
   * process.
   */
  s.readAway = (listing: FolderListing, moved: readonly string[], waited: number): void => {
    if (s.jobs === undefined) return
    // A save still landing lands first: the files, their record and Aleph's copies hold it.
    s.settle()
    const start = performance.now()
    const on = s.db
    const records = readOrgFileRecords(s.db)
    const label = `f${++s.flights}`
    const files = moved.map((path) => ({ path, blob: records.get(path)?.blob ?? null, inPart: records.has(path) && !NEVER_IN_PART.has(path) }))
    const run = s.jobs.run({
      kind: 'found',
      folder: s.folder,
      copies: lastWrittenDir(s.dir),
      staging: s.staging,
      label,
      files,
      // The computer that commits the versions has the file as found stored for the next one.
      history: s.history === null || s.gitPath === null ? null : { gitPath: s.gitPath, repo: join(s.dir, HISTORY_REPO) },
    })
    const mine = { run, again: false, gen: s.saveGen, label }
    s.reading = mine
    const many = `${files.length} changed ${files.length === 1 ? 'file' : 'files'}`
    const gone = () => s.stopped || !on.open || s.db !== on || s.current?.ctx.db !== on
    /** Nothing of the answer is taken: what it staged goes, and the watch reads again. */
    const drop = (here: boolean) => {
      s.reading = null
      s.dropFound(label)
      if (gone()) return
      s.readHere = here
      s.watchSoon(0)
      s.afterReading(false)
    }
    void run.done.then((result) => {
      if (s.reading !== mine) return
      if (gone()) {
        drop(false)
        return
      }
      const found = result.ok ? result.found : undefined
      if (found === undefined) {
        console.error(`[org] the read of ${many} in the jobs process failed; they are read here:`, result.ok ? 'no answer' : result.error)
        drop(true)
        return
      }
      const ms = performance.now() - start
      /** The reload from what the job read, in its turn: behind a large write of your own, when one runs. */
      const land = () => {
        auditScope('watch-reload', () => {
          // Stopped while it waited its turn: whoever stopped it read the files.
          if (s.reading !== mine) return
          if (gone()) {
            drop(false)
            return
          }
          // A save landed since the job started: the records and the copies it read are older ones.
          if (s.saveGen !== mine.gen) {
            console.log(`[org] a save landed while the jobs process read ${many}; its answer is dropped, and they are read again`)
            drop(false)
            return
          }
          s.reading = null
          // A save that came due meanwhile is the reload's own, which takes every write so far (`afterReading`, with none).
          s.saveOwed = false
          /** What follows the reload: at once, or after its last slice when it writes many headings (step 7). */
          const after = (did: ReloadResult | null) => {
            // A copy no reload placed (a file left to the next read, a reload that waits, failed or was given up).
            s.dropFound(label)
            // Given up at a quit, a switch or a rebuild: whoever took it over goes on from there.
            if (did === null) return
            if (did === 'wait') s.watchSoon(waited + 1)
            s.afterReading(mine.again)
          }
          let result: ReloadResult | Promise<ReloadResult | null>
          try {
            result = s.reloadFiles(waited >= WATCH_WAITS, listing, false, { files: found, ms })
          } catch (err) {
            console.error('[org] the reload from the file failed:', err)
            result = 'failed'
          }
          if (result instanceof Promise) {
            void result.then(after, (err: unknown) => {
              console.error('[org] the reload from the file failed:', err)
              after('failed')
            })
          } else after(result)
        })
      }
      void s.line.turn(land)
    })
  }

  /**
   * What waited for a read in the jobs process, or for a reload in turns,
   * follows it: a save owed, or with none a rename's catch-up, and the
   * idle check; with `again`, a change the watch found meanwhile is read.
   */
  s.afterReading = (again: boolean): void => {
    if (s.stopped || s.reloading()) return
    // The reload's own save took every write so far, and its landing is
    // followed as any (`afterFlight`). With none, or none flying, a write
    // still to save is saved now.
    if (s.flight === null && s.timer === null) {
      s.saveOwed = false
      if (s.dirty || s.writer.changed()) s.armSave(0)
      else s.armCatchUp()
    }
    s.scheduleIdleCheck()
    if (again) s.watchSoon(0)
  }
}
