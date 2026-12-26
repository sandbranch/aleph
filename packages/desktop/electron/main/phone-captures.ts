// The phone's captures (M2, docs/plans/m2-snapshot-and-captures.md): each a
// file of its own, `captures/<id>.json` in the workspace folder, the id being
// the draft's. The phone writes it; the desktop files it at the end of its
// day, then deletes it.
//
// A watch on `captures/` hears a file arrive, and the session's 5 s poll reads
// the folder too: a watch can miss an event, and the folder doesn't exist
// until the phone's first capture, so the session's watch on the workspace
// hands it the first one (#2027). A file is read as soon as it arrives, since
// the phone writes each capture in one rename, and asynchronously: an iCloud
// file downloads as it is read, and a synchronous read would hold the main
// process meanwhile. Events that come while a pass runs, or while another
// waits, wait for 300 ms of quiet, so a burst files together. A file that
// doesn't parse at once may still be syncing: it is read again after the
// quiet, and one that doesn't parse then waits for the next pass; one that
// never parses stays where it is, logged once, and is never deleted. A
// hidden or temporary file is never read.
//
// A pass files what it read in the order it was captured, through the
// session (`FileCaptures`), which saves and commits what Aleph holds first
// and saves the filing at once, a version of its own. Each file goes once the
// org file is written with its capture (`written`, from the session's
// commit): a crash between the two leaves the file, whose id the next pass
// finds taken. A capture whose id is a block already, live or in the trash,
// files nothing, and its file goes, as an empty one's does.
//
// The windows hear the filing as a write another window made (W1): each
// reads again what it shows, and none holds an undo step for it; History is
// its undo. Filing the phone's captures is the user's own upkeep, so it is
// automatic (rule 11).

import { rmSync, watch, type FSWatcher } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { auditScope } from './audit.js'
import { join } from 'node:path'
import { isPhoneCapture, PHONE_CAPTURES_DIR, type PhoneCapture } from '@aleph/shared'
import { asWindow } from './ipc/graph-changed.js'
import type { Ctx } from './services/context.js'
import { fileCapture } from './services/quick-capture.js'

/** After the last event in the folder, how long a pass waits for quiet. */
const SETTLE_MS = 300

/**
 * The window the filing's writes name: none of the app's, so each window
 * reads again what it shows, as for a write another window made
 * (`ipc/graph-changed.ts`). A window's id is never negative.
 */
const NO_WINDOW = -1

/**
 * Files a pass's captures through the session: `file` runs with the
 * session's context as it is then, and returns how many rows it filed. False
 * when they wait for a later pass: the org file changed outside Aleph and is
 * still to load, or the session has stopped.
 */
export type FileCaptures = (file: (ctx: Ctx) => number) => boolean

/** A capture's file, as a pass read it. */
interface Read {
  name: string
  path: string
  /** Its size and time, to know it again unchanged. */
  stamp: string
  capture: PhoneCapture
}

/** Whether a name in the folder is a capture's: never a hidden or a temporary file. */
function isCaptureName(name: string): boolean {
  return !name.startsWith('.') && !name.endsWith('.tmp') && name.endsWith('.json')
}

/** Oldest first; two made in the same millisecond, by id. */
function byTime(a: Read, b: Read): number {
  const x = a.capture.draft
  const y = b.capture.draft
  return x.createdAt !== y.createdAt ? x.createdAt - y.createdAt : x.id < y.id ? -1 : x.id > y.id ? 1 : 0
}

/**
 * The intake of one session's workspace folder. The session starts it beside
 * its watch on the org file and stops it with that watch, and calls
 * `written` after each write of the org file. Nothing here throws: a pass
 * that fails is logged, and the next one tries again.
 */
export class PhoneCaptures {
  private readonly dir: string
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private stopped = true
  /** A pass is under way; `again`: another was asked for meanwhile. */
  private running = false
  private again = false
  /**
   * A pass at once found a file it couldn't read, which may still be syncing,
   * or a capture's filing waited (an edit made outside Aleph still loading):
   * the folder is read again after the quiet.
   */
  private doubted = false
  /** Files whose captures the index holds, by path: they go once the org file holds them too. */
  private readonly filed = new Map<string, Read>()
  /** Files that didn't read, by name: the stamp they last failed at, and whether that was logged. */
  private readonly unread = new Map<string, { stamp: string; logged: boolean }>()
  /** Files a pass leaves alone while they stay as they are, by name: refused by the filing, or not deleted. */
  private readonly stuck = new Map<string, string>()

  constructor(
    folder: string,
    private readonly file: FileCaptures,
  ) {
    this.dir = join(folder, PHONE_CAPTURES_DIR)
  }

  /** Watch the folder, and file what waits in it. */
  start(): void {
    this.stopped = false
    this.watchFolder()
    this.soon(false)
  }

  /** The session's poll: the folder is read, and watched once it exists. */
  poll(): void {
    if (this.stopped) return
    this.watchFolder()
    this.soon(false)
  }

  /**
   * The session's watch on the workspace saw `name` change in the folder
   * (#2027): the folder is watched from now on, and a capture is read. The
   * folder's own watch may hear it too, or may have started too late to (the
   * phone's rename comes a moment after the temporary file that started it):
   * a second call while the first's pass runs makes one more pass after the
   * quiet, which finds nothing new.
   */
  heard(name: string): void {
    if (this.stopped) return
    this.watchFolder()
    if (isCaptureName(name)) this.soon(true)
  }

  /** The org file was written: the captures the index holds are in it, and their files go. */
  written(): void {
    for (const [path, read] of this.filed) {
      try {
        rmSync(path, { force: true })
      } catch (err) {
        this.stuck.set(read.name, read.stamp)
        console.error(`[captures] ${PHONE_CAPTURES_DIR}/${read.name} is filed and could not be deleted; it is left as it is:`, err)
      }
    }
    this.filed.clear()
  }

  /** Stop watching. A pass under way files nothing more; what it filed still goes at the next write. */
  stop(): void {
    this.stopped = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    this.watcher?.close()
    this.watcher = null
  }

  private watchFolder(): void {
    if (this.watcher !== null) return
    let watcher: FSWatcher
    try {
      watcher = watch(this.dir, (_event, name) => {
        if (name === null || isCaptureName(name)) this.soon(true)
      })
    } catch {
      // why: with no folder yet, or a watch the system refuses, the session's 5 s poll still reads the folder and asks for the watch again.
      return
    }
    watcher.on('error', err => {
      console.error(`[captures] the watch on ${PHONE_CAPTURES_DIR}/ stopped; the poll reads the folder, and watches it again:`, err)
      watcher.close()
      if (this.watcher === watcher) this.watcher = null
    })
    this.watcher = watcher
  }

  /**
   * A pass: at once when none runs or waits, so a lone capture lands without a
   * wait (#2027); otherwise after the quiet. `heard`: a watch heard a capture
   * arrive, so a filing that waits is tried again after the quiet, which a
   * poll's leaves to the next poll (on a computer that doesn't write the
   * files, every filing waits).
   */
  private soon(heard: boolean): void {
    if (this.stopped) return
    if (this.timer === null && !this.running) void auditScope('captures-poll', () => this.pass(true, heard))
    else this.afterQuiet()
  }

  /** A pass, once the folder has been quiet for `SETTLE_MS`. */
  private afterQuiet(): void {
    if (this.stopped) return
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void auditScope('captures-poll', () => this.pass(false, false))
    }, SETTLE_MS)
  }

  /**
   * `atOnce`: the pass came with the event, so a file that doesn't read yet
   * may still be syncing. `retry`: a filing that waits is tried again after
   * the quiet.
   */
  private async pass(atOnce: boolean, retry: boolean): Promise<void> {
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    this.doubted = false
    try {
      const found = await this.read(atOnce)
      if (found.length > 0 && !this.stopped) {
        const done = auditScope('captures', () => this.fileAll(found))
        if (!done && retry) this.doubted = true
      }
    } catch (err) {
      // A save that failed leaves the files: the next pass finds them filed, and its save carries them.
      console.error('[captures] the pass failed; the next one tries again:', err)
    } finally {
      this.running = false
      if (this.again || this.doubted) {
        this.again = false
        this.doubted = false
        this.afterQuiet()
      }
    }
  }

  /** The folder's captures that read, oldest first. */
  private async read(atOnce: boolean): Promise<Read[]> {
    let names: string[]
    try {
      names = (await readdir(this.dir)).filter(isCaptureName)
    } catch (err) {
      // why: with no folder yet the phone has sent nothing; any other failure is printed, and the captures stay in the folder for the next pass.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[captures] ${PHONE_CAPTURES_DIR}/ could not be listed; the next pass tries again:`, err)
      return []
    }
    // A file that left the folder is forgotten.
    const present = new Set(names)
    for (const map of [this.unread, this.stuck]) {
      for (const name of map.keys()) if (!present.has(name)) map.delete(name)
    }
    const found = await Promise.all(names.map(name => this.readOne(name, atOnce)))
    return found.filter((r): r is Read => r !== null).sort(byTime)
  }

  private async readOne(name: string, atOnce: boolean): Promise<Read | null> {
    const path = join(this.dir, name)
    let stamp = ''
    let text: string
    try {
      const s = await stat(path)
      stamp = `${s.size}:${s.mtimeMs}`
      if (this.stuck.get(name) === stamp) return null
      // Filed, and waiting for the write that carries it: read again only if it changed.
      if (this.filed.get(path)?.stamp === stamp) return null
      text = await readFile(path, 'utf8')
    } catch (err) {
      // why: a file gone since the listing was filed or taken back; any other failure goes to didNotRead, which prints it once for each version of the file, and the file stays.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      this.didNotRead(name, stamp, err, atOnce)
      return null
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (err) {
      // why: didNotRead prints it once for each version of the file, which stays in the folder until it reads.
      this.didNotRead(name, stamp, err, atOnce)
      return null
    }
    if (!isPhoneCapture(raw)) {
      // A file that parses is whole: what it holds won't change as it syncs.
      this.didNotRead(name, stamp, new Error('it holds no capture this build reads'), false)
      return null
    }
    this.unread.delete(name)
    return { name, path, stamp, capture: raw }
  }

  /**
   * A file that doesn't read waits for the next pass, as one still syncing
   * does. Found the same at the next, it isn't being written: it is logged,
   * once, and stays where it is. A pass that came with the event judges
   * only a file it has seen before: a new one is read again after the quiet.
   */
  private didNotRead(name: string, stamp: string, err: unknown, atOnce: boolean): void {
    const last = this.unread.get(name)
    if (atOnce && last?.stamp !== stamp) {
      this.doubted = true
      return
    }
    if (last?.stamp !== stamp) {
      this.unread.set(name, { stamp, logged: false })
      return
    }
    if (last.logged) return
    last.logged = true
    console.error(`[captures] ${PHONE_CAPTURES_DIR}/${name} can’t be read as a capture; it stays where it is:`, err)
  }

  /**
   * File what a pass read, oldest first, through the session. The files go
   * once the org file holds their captures: at the filing's save, or now
   * when nothing was filed, since the session saved what it held first.
   * False when the filing waits for a later pass.
   */
  private fileAll(found: Read[]): boolean {
    let filed = 0
    const done = this.file(ctx =>
      asWindow(NO_WINDOW, () => {
        for (const read of found) {
          const { day, draft } = read.capture
          try {
            const row = fileCapture(ctx, draft, { day, id: draft.id, createdAt: Math.round(draft.createdAt) })
            if (row !== null) filed += 1
          } catch (err) {
            // Refused by the services: left as it is until it changes.
            this.stuck.set(read.name, read.stamp)
            console.error(`[captures] ${PHONE_CAPTURES_DIR}/${read.name} could not be filed; it is left as it is:`, err)
            continue
          }
          // Filed now, filed before, or empty: it goes once the file holds what the index does.
          this.filed.set(read.path, read)
        }
        return filed
      }),
    )
    if (done && filed === 0) this.written()
    return done
  }
}
