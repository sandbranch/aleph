// Which computer writes the folder's files (EA13b): this one's part in the role, its hand-over
// and its taking, and the files the layout leaves out that a sync service made.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { namedByLayout, splitWrittenMark } from '@aleph/org'
import { DocumentFolder } from '../document/folder.js'
import { lineageOf } from '../document/lineage.js'
import { rejoinedMark } from '../document/rejoined-mark.js'
import { WriterRole, type RoleHooks } from '../document/role.js'
import { blobId, readOrgFileRecords, takeAhead } from '../org-file-state.js'
import { type OrgFileStamp } from '../workspace-folder.js'
import { readTrashFile } from '../workspace-trash.js'
import { type SessionOpen, ORG_FLUSH_DEBOUNCE_MS } from './context.js'

export function installRole(s: SessionOpen): void {
  /** The tenure this computer took the role from: a file it named that arrives late is its write. */
  s.predecessor = null
  /** The role's hand-over under way (E103): History's versions going into the folder's copy, and whether they are named. */
  let handing: { versions: Promise<void> | null; done: boolean; toLog: boolean } | null = null
  const roleHooks: RoleHooks = {
    // The role given up to a computer used later, in phases (E103,
    // docs/plans/e103-role-handover.md), the process held by none: this
    // computer's last writes land through the saves and the catch-up it
    // runs every day, a save rendered in the jobs process and the
    // catch-up in its steps, with no cap on their time, so the versions
    // handed over hold no file half caught up (EA15b part 2c). No other
    // device's log is taken meanwhile. Then History commits what is
    // pending and writes the month's bundle in a child process, the files
    // sealed, and the role passes once its version is named.
    handOver: () => {
      if (s.stopped || !s.db.open || s.current?.ctx.db !== s.db) return 'done'
      handing ??= { versions: null, done: false, toLog: false }
      if (handing.versions === null) {
        // An edit a file changed outside Aleph would be written over by: it goes by this computer's log.
        const toSave = !handing.toLog && (s.dirty || s.writer.changed() || s.writer.ahead())
        if (s.reading !== null) {
          // A read of changed files in the jobs process isn't waited for
          // (E103, 2026-12-01): this computer's save lands past it, as the
          // close's does, and the read's answer, older than that save, is
          // dropped as it comes; the files it read are the next read's, the
          // next writer's once the role passes. The save writes no file
          // changed outside Aleph (LR1, F11): with one in its reach it
          // writes nothing, and the edit goes by this computer's log. The
          // catch-up waits for the read, as it does at a close.
          if (s.flight === null && s.timer === null && (toSave || s.saveOwed)) {
            s.saveOwed = false
            if (toSave) {
              const moved = s.movedIn(s.listFolder()).paths
              const reach = moved.length === 0 || s.writer.ahead() ? null : s.writer.reaching()
              if (moved.length > 0 && (reach === null || moved.some((path) => reach.has(path)))) handing.toLog = true
              else s.save('aleph', false)
            }
          }
          if (s.flight !== null || s.timer !== null || s.slicing !== null || (!handing.toLog && (s.dirty || s.writer.changed() || s.writer.ahead())))
            return 'writing'
        } else if (s.flight !== null || s.timer !== null || s.catchTimer !== null || s.slicing !== null || toSave || s.writer.labelsDue() || s.saveOwed) {
          if (toSave && s.timer === null && s.flight === null) s.armSave(0)
          if (s.writer.labelsDue() && s.catchTimer === null) s.armCatchUp(0)
          return 'writing'
        }
        if (s.versionWaits()) {
          s.history?.dropPending()
          s.historyOwed = true
        } else s.history?.commitPending()
        const h = handing
        h.versions = (s.history?.handOver(() => s.role.holding) ?? Promise.resolve())
          .catch((err: unknown) => {
            console.error('[history] the versions were not handed over:', err)
          })
          .then(() => {
            h.done = true
            s.devicesSoon()
          })
        return 'versions'
      }
      return handing.done ? 'done' : 'versions'
    },
    kept: () => {
      handing = null
      // A save that landed while the files were sealed held its files back,
      // as on a computer that reads them: this computer writes them again.
      if (s.stopped || !s.db.open || s.current?.ctx.db !== s.db) return
      const ahead = takeAhead(s.db)
      if (ahead.length === 0) return
      s.writer.touch(ahead)
      s.requestOrgSync()
    },
    // At the close, holding the process.
    flush: () => {
      // After the session's own last save (a close) there is nothing more to write.
      if (s.stopped || !s.db.open || s.current?.ctx.db !== s.db) return
      s.settle()
      if (s.timer !== null) clearTimeout(s.timer)
      s.timer = null
      // A file changed outside Aleph is never written over (LR1, F11):
      // when the save would write one, this computer writes nothing more.
      // The next writer reads the file, and the edit held here reaches it
      // by this computer's log, through the save armed below. The save
      // writes the files the edit reaches (`reaching`); with a whole
      // render owed, or a catch-up's steps rendered, any file.
      const changed = s.outside()
      const reach = changed.size === 0 || s.writer.ahead() ? null : s.writer.reaching()
      const over = changed.size > 0 && (reach === null || [...changed.keys()].some((path) => reach.has(path)))
      if (!over && (s.dirty || s.writer.changed() || s.writer.ahead())) s.save()
      // A rename's holders, written whole while this computer still writes
      // the files, so the versions handed over hold none half caught up
      // (EA15b part 2c). One a typing still defers waits for the next writer.
      // With a file changed outside Aleph it writes nothing, as at a close.
      s.catchUpNow(Infinity, Infinity, true)
      if (s.versionWaits()) {
        s.history?.dropPending()
        s.historyOwed = true
      } else s.history?.commitPending()
      // The versions so far reach the folder's copy, for the next writer to hold (EA13c).
      s.history?.handOverNow()
      if (over && s.dirty) s.armSave(ORG_FLUSH_DEBOUNCE_MS)
    },
    ready: (tenure) => {
      const records = readOrgFileRecords(s.db)
      for (const [path, blob] of Object.entries(tenure.files)) {
        if (blob === null ? !records.has(path) : records.get(path)?.blob === blob) continue
        // A file the index records otherwise: the watch takes it as named, with no read here (E103).
        s.watchSoon(0)
        return false
      }
      if (tenure.trash !== null) {
        const found = readTrashFile(s.folder)
        if (found.kind !== 'text' || found.sha256 !== tenure.trash) return false
      }
      // And the versions it named (EA13c, §10), the folder's copy read in a child process (E103).
      if (tenure.history !== undefined && s.history !== null) {
        const version = s.history.checkVersion(tenure.history)
        if (version !== true) return version === 'reading' ? 'reading' : false
      }
      return s.document === null || s.document.holds(tenure.heard)
    },
    took: (from) => {
      s.predecessor = from
      // History's versions continue the last writer's (EA13c, §10).
      if (from?.history !== undefined) s.history?.follow(from.history)
      // The merges this computer took while another wrote the files, settled now (EA13b, §5).
      if (s.document?.settleOwed() === true) s.requestOrgSync()
      // Every file it named is recorded already, with its blob and its copy:
      // `ready` waited for that, so none is read again (E103). The trash file is taken as named.
      if (from !== null)
        s.takeNamed(
          new Map(),
          () => false,
          (hash) => hash === from.trash,
        )
      // The folder's copies checked against the index (EA13c).
      s.copies.taken()
      // And the note of a rename's catch-up, which the last writer may
      // have written or taken away since this computer last read it.
      s.noteText = null
      s.syncLabelsNote()
      // What this computer held back while another wrote the files, and the trash file whole.
      const ahead = takeAhead(s.db)
      if (from === null && ahead.length === 0) {
        // A rename's holders this computer's index lists, with no save to
        // follow: they follow once the writes pause (EA15b part 2c).
        if (s.writer.labelsDue()) s.armCatchUp(ORG_FLUSH_DEBOUNCE_MS)
        return
      }
      s.writer.touch(ahead)
      s.requestOrgSync()
    },
    left: () => {
      handing = null
      s.predecessor = null
      // A rename's catch-up starts again in the next tenure: the other computer may write its holders meanwhile (#2062).
      s.writer.tenureEnded()
      // An edit made while the files were sealed goes by this computer's log.
      if (s.dirty) s.armSave(ORG_FLUSH_DEBOUNCE_MS)
    },
    heard: () => s.document?.heardVersion() ?? {},
    held: () => s.document?.held() ?? null,
    lineage: () => s.document?.lineage() ?? null,
    baseLineage: () => {
      const b = s.document?.folder.baseState()
      return b?.kind === 'whole' ? lineageOf(b.manifest) : null
    },
    base: () => s.document?.heldBase() ?? null,
    rejoined: () => (s.document === null ? {} : rejoinedMark(s.document.store)),
  }
  s.role = new WriterRole(new DocumentFolder(s.folder, s.identity.id), s.identity.name, roleHooks)
  /** Another computer writes the files as this one opens: the open writes none of them. */
  s.anotherWrites = s.role.anotherWrites()
  /** The role's first step is taken, after the open (EA13c). */
  s.roleDecided = false
  /** This session's own versions, as its saves land them (`save.ts`). */
  s.ownBlobs = new Set()
  /** Each file the layout leaves out, by its size and time when read: its blob, null for none. */
  const leftOutBlobs = new Map<string, OrgFileStamp & { blob: string | null; trash?: 'asked' | 'refused' }>()
  /**
   * The files of `listing` the layout leaves out, but for a sync service's
   * copies (EA13b, §6): a file whose text is a version a computer named,
   * made where two computers' writes met while cut off from each other.
   * The logs hold its edits. A copy of this computer's own version goes,
   * whether or not it writes the files: its own log holds the edits. One of
   * another computer's goes from the writer once its index holds that
   * computer's log past the version (#1845); until then nobody is told, and
   * it stays. A version nobody named is told as left out.
   */
  /** What becomes of a left-out file with `blob`: told as left out, taken away as a sync copy, or kept for now. */
  const copyStep = (blob: string | null): 'tell' | 'take' | 'keep' => {
    if (blob === null) return 'tell'
    const by = s.role.namedBy(blob)
    if (s.ownBlobs.has(blob) || by?.own === true) return 'take'
    if (by === null) return 'tell'
    return s.role.writing && (s.document === null || s.document.holds(by.heard)) ? 'take' : 'keep'
  }
  /**
   * Puts the copy at `path` in the Trash, once for the file as `known` read it:
   * the log says it went once the Trash has taken it, and says once that it
   * stays when the Trash refuses it, its blob kept so no later listing asks
   * again until the file changes (#1845).
   */
  const takeAway = (path: string, known: OrgFileStamp & { blob: string | null; trash?: 'asked' | 'refused' }) => {
    known.trash = 'asked'
    void s.removeCopy(join(s.folder, path)).then(
      () => {
        if (leftOutBlobs.get(path) === known) leftOutBlobs.delete(path)
        console.log(`[org] ${path}, a sync copy of a version the devices' logs hold, taken away`)
      },
      (err: unknown) => {
        known.trash = 'refused'
        console.error(`[org] ${path}, a sync copy of a version the devices' logs hold, stays: the Trash refused it:`, err)
      },
    )
  }
  s.leftOutBut = (listing: ReadonlyMap<string, OrgFileStamp>): string[] => {
    const out: string[] = []
    for (const [path, stamp] of listing) {
      if (namedByLayout(path)) continue
      let known = leftOutBlobs.get(path)
      if (known?.size !== stamp.size || known.mtimeMs !== stamp.mtimeMs) {
        let blob: string | null = null
        try {
          blob = blobId(splitWrittenMark(readFileSync(join(s.folder, path), 'utf8')).body)
        } catch {
          // why: a file gone since the listing has no blob, so it counts as left out and the next listing reads it again.
        }
        known = { ...stamp, blob }
        leftOutBlobs.set(path, known)
      }
      const step = copyStep(known.blob)
      if (step === 'tell') out.push(path)
      else if (step === 'take' && known.trash === undefined) takeAway(path, known)
    }
    return out
  }
}
