// The save: what changed rendered and written, here, through the thread pool or in the jobs
// process, its landing and its record, and the debounce that asks for it.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { newBlockId, present, now as clockNow, nowDate } from '@aleph/shared'
import { appendFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { auditScope } from '../audit.js'
import { join } from 'node:path'
import { joinFolder, mergeOrg, splitText } from '@aleph/org'
import { type LabelsWritten, type RenderedOrg } from '../org-sync/org-writer.js'
import { renderFolder } from '../org-sync/sync.js'
import { graphOwed } from '../services/graph-kept.js'
import { inWindow, notifyGraphChanged } from '../ipc/graph-changed.js'
import {
  EncodedText,
  blobId,
  forgetOrgFiles,
  holdBack,
  markIndexDirty,
  readIndexZone,
  readOrgFileRecords,
  recordAhead,
  recordOrgFiles,
  type Unwritten,
} from '../org-file-state.js'
import { isUnread, landOrgFiles, stageTextsSync, unstage, withChanges, writeOrgFiles, type FolderChanges, type StagedTexts } from '../workspace-folder.js'
import { SaveFlight, onThread, type Landing, type SavedText } from '../save-flight.js'
import { TextParts } from '../org-sync/text-parts.js'
import { trashRecord, unwrittenAfter } from '../workspace-trash.js'
import { type RenderedTrash } from '../org-sync/trash-render.js'
import { type HistoryWriter } from '../history/workspace-history.js'
import { type SessionOpen, DOCUMENT_BACKLOG, ORG_FLUSH_DEBOUNCE_MS, conflictNote } from './context.js'

/** Or from how many files reached: the count a catch-up's landings keep ahead (`CATCH_UP_LAND_FILES`, `org-sync/step-costs.ts`). */
const SAVE_JOB_FILES = 8

/**
 * Or several files whose recorded sizes pass this together: what the writer
 * may hold between saves (`HELD_TEXT`). One large file alone renders here,
 * by heading.
 */
const SAVE_JOB_BYTES = 64 * 1024 * 1024

/**
 * Unbroken editing is committed this often (H1, docs/plans/history.md), so an
 * hour of typing isn't one version. Otherwise a version waits for the quiet
 * stretch the idle check takes.
 */
const HISTORY_MAX_WAIT_MS = 10 * 60_000

/** How many of this session's last landed blobs it knows as its own versions (#1845): a sync copy comes from a write within the offline spell. */
const OWN_BLOBS = 256

export function installSave(s: SessionOpen): void {
  const { startSaveBytes } = s

  // A save that differs from a full render is a bug in the writer: it is
  // written down where it can be found, and the full render is written.
  s.divergence = (path: string, saved: string, full: string) => {
    const a = saved.split('\n')
    const b = full.split('\n')
    const at = a.findIndex((line, i) => line !== b[i])
    const report =
      `${nowDate().toISOString()} the save of ${path} differs from a full render at line ${at + 1}\n` +
      `  saved: ${a.slice(Math.max(0, at - 2), at + 3).join('\n         ')}\n` +
      `  full:  ${b.slice(Math.max(0, at - 2), at + 3).join('\n         ')}\n`
    console.error(`[org] ${report}`)
    try {
      appendFileSync(join(s.dir, 'org-write-divergence.log'), report)
    } catch {
      // why: the report was printed with console.error just above; the log file is a second copy, and the writer resets either way.
    }
    s.writer.reset('a check found the file and the index apart')
  }

  // Every write records what it put in the files, in the same tick as the
  // renames that put them there, so nothing that reads the folder finds the
  // one without the other. The trash file goes first: a crash between the
  // two leaves no trashed row out of both (EA4). Only the files whose text
  // changed are written (EA12a), from the texts staged in app data (EA15b,
  // part 1c). `clean`: no write from the window landed since the render.
  const commit = (
    changes: ReadonlyMap<string, SavedText | null>,
    blobs: ReadonlyMap<string, string>,
    staged: StagedTexts,
    trash: RenderedTrash,
    unwritten: Unwritten,
    by: HistoryWriter,
    clean: boolean,
    labels: LabelsWritten,
    /** A large save's, from the jobs process: its texts never reached this process. */
    away = false,
  ) => {
    s.saveGen++
    // The note names a renamed node before any file shows its new name,
    // the trash file among them (EA15b part 2d).
    s.syncLabelsNote()
    s.trashFile.write(trash)
    // The copies of the files written are no render of what the folder
    // holds until they follow it: a stop between leaves them unmarked (EA15b).
    s.last.unmark(changes.keys())
    const placed = (of: Map<string, string>) => new Map([...changes].map(([path, text]) => [path, text === null ? null : present(of.get(path))]))
    // Marked as Aleph's write where a document records how the computers' edits combine (#1845).
    const { wrote, gone } = landOrgFiles(s.folder, s.staging, placed(staged.files), blobs, s.document !== null)
    recordOrgFiles(s.db, wrote, gone, unwritten, s.indexLoad, clockNow(), clean)
    // This computer's own versions, the last few hundred: a sync copy of one goes, whoever writes the files (#1845).
    for (const { blob } of wrote.values()) {
      s.ownBlobs.delete(blob)
      s.ownBlobs.add(blob)
      if (s.ownBlobs.size > OWN_BLOBS) s.ownBlobs.delete(present(s.ownBlobs.values().next().value))
    }
    // A renamed node whose every holder the files now hold leaves the list (EA15b part 2c).
    s.writer.landed(labels)
    // And the note, after the files that caught it up (EA15b part 2d).
    s.syncLabelsNote()
    // Written from the index, which holds the document's base (EA13d).
    s.document?.rendered()
    s.last.placeRendered(placed(staged.copies))
    for (const path of changes.keys()) s.savedSince.add(path)
    // The phone's captures the files now hold leave their files, and not before (M2).
    s.captures.written()
    // A save is the semantic index's cue: it embeds what changed once the saves settle.
    s.semantic?.saved()
    // And the phone's snapshot's, which follows once the saves settle (M2).
    s.snapshots.saved()
    // And the document's log takes what the document took since (EA13a).
    s.document?.saved()
    // A large save hands History no text, nor one whose month was written from its parts (E107): its version takes every file
    // the index records, from Aleph's copies, as the one after a rename's
    // catch-up does (EA15b part 3, decision 28).
    const fromCopies = away || [...changes.values()].some((text) => text instanceof TextParts)
    if (fromCopies && s.history !== null) {
      s.history.dropPending()
      s.historyOwed = true
    }
    // While a rename's holders are behind, the version waits for them (EA15b part 2c).
    const waits = s.versionWaits()
    if (s.history !== null && !fromCopies) {
      const texts = new Map([...changes].map(([path, text]) => [path, text instanceof EncodedText ? text.text : null]))
      // A filing of the phone's captures is a version of its own (M2),
      // or joins the one after the catch-up.
      if (by === 'phone' && !waits) {
        s.history.record(texts, 'phone', blobs)
      } else {
        s.history.saved(texts, blobs)
        if (!waits && ((s.cutAtSave && clean) || s.history.pendingFor() >= HISTORY_MAX_WAIT_MS)) s.history.commitPending()
      }
    }
    // A row left after the render: its edit is the next save's, and so is the cut.
    if (clean && !waits) s.cutAtSave = false
    // Named in this computer's file, after its log took the save: a computer taking the role checks both (EA13b).
    s.role.wrote(new Map([...changes].map(([path, text]) => [path, text === null ? null : present(blobs.get(path))])), trashRecord(s.db)?.sha256 ?? null)
    s.scheduleIdleCheck()
    // The version a large save owes, once nothing else holds it back, in a task of its own.
    if (fromCopies) {
      const on = s.db
      setImmediate(() => {
        if (!s.stopped && on.open && s.db === on && s.current?.ctx.db === on) s.caughtUp(false)
      })
    }
  }

  /**
   * A landing with the files the folder couldn't read taken out (#1345,
   * docs/plans/unread-files.md): no save writes one. Their staged texts go,
   * their copies are no render of the folder, and they are held back in
   * `org_files_ahead`, as a computer that doesn't write the files holds its
   * own, for the writer to render once they read (`releaseHeld`).
   */
  const holdUnread = (landing: Landing): Landing => {
    if (s.unread.size === 0) return landing
    const paths = [...landing.changes.keys()].filter((path) => isUnread(s.unread, path))
    if (paths.length === 0) return landing
    const changes = new Map(landing.changes)
    const blobs = new Map(landing.blobs)
    let staged = landing.staged
    if (staged !== null) staged = { files: new Map(staged.files), copies: new Map(staged.copies) }
    for (const path of paths) {
      changes.delete(path)
      blobs.delete(path)
      for (const file of [staged?.files.get(path), staged?.copies.get(path)]) if (file !== undefined) rmSync(file, { force: true })
      staged?.files.delete(path)
      staged?.copies.delete(path)
      s.held.add(path)
    }
    s.last.unmark(paths)
    const fresh = holdBack(s.db, paths)
    if (fresh.length > 0) console.warn(`[org] not written, since it could not be read: ${fresh.join(', ')}; each is written once it reads again`)
    return { changes, blobs, staged }
  }

  /** `commit` from texts in hand, holding the process: the idle check's full render. */
  s.commitNow = (changes: FolderChanges, trash: RenderedTrash, unwritten: Unwritten) => {
    const texts = new Map([...changes].map(([path, text]) => [path, text === null ? null : new EncodedText(text)]))
    const blobs = new Map<string, string>()
    const bytes = new Map<string, Uint8Array>()
    for (const [path, text] of texts) {
      if (text === null) continue
      blobs.set(path, text.blobNow())
      bytes.set(path, text.bytes)
    }
    // A file the folder couldn't read is no write's (#1345).
    const kept = holdUnread({ changes: texts, blobs, staged: stageTextsSync(s.staging, `c${++s.flights}`, bytes) })
    commit(kept.changes, kept.blobs, kept.staged ?? { files: new Map(), copies: new Map() }, trash, unwritten, 'aleph', !s.dirty, [])
  }

  /**
   * What a render changed in the folder: each file whose text differs from
   * the blob the index recorded, and each file it no longer writes; after
   * a render of the whole folder, each recorded file it left out too.
   */
  const changesFrom = <T>(files: ReadonlyMap<string, T | null>, whole: boolean, blobOf: (path: string, text: T) => string): Map<string, T | null> => {
    const changes = new Map<string, T | null>()
    const records = readOrgFileRecords(s.db)
    for (const [path, text] of files) {
      const record = records.get(path)
      if (text === null ? record !== undefined : record?.blob !== blobOf(path, text)) changes.set(path, text)
    }
    if (whole) for (const path of records.keys()) if (!files.has(path)) changes.set(path, null)
    return changes
  }

  /**
   * The files a save leaves apart from a full render (`full`), by the blob
   * `blob` says each holds after it, among `paths` and the render's own. A
   * file the folder couldn't read is held back, never written (#1345): its
   * record is the folder's, and it is no divergence.
   */
  const apartFrom = (paths: readonly string[], full: ReadonlyMap<string, string>, blob: (path: string) => string | null): string[] =>
    [...new Set([...paths, ...full.keys()])].filter((path) => {
      if (isUnread(s.unread, path)) return false
      const text = full.get(path)
      return blob(path) !== (text === undefined ? null : blobId(text))
    })

  /** What a large save's job staged and no landing took, removed: the files its label names. */
  const dropStaged = (label: string) => {
    try {
      for (const name of readdirSync(s.staging)) if (name.startsWith(`${label}g`)) rmSync(join(s.staging, name), { force: true })
    } catch {
      // why: with no staging folder nothing was staged; a copy left behind is a render no landing took, and the index still owes those changes to the next save.
    }
  }

  /**
   * A large save, rendered in the jobs process (EA15b part 3,
   * docs/plans/ea15-the-budgets.md, decisions 21 to 28, `save-job.ts`):
   * the writer hands over what its triggers recorded (`away`), and the
   * save lands here in one tick once the job answers, as any save
   * (`landSave`). Until then it is the save in flight: whatever must have
   * it landed (`settle`) stops the job, gives the writer its record back
   * and renders here. A write made meanwhile is the next save's, and the
   * index keeps its mark. False when the next render takes the folder
   * whole, which stays here (E47).
   *
   * A file changed outside Aleph while the job ran is never written over
   * (LR1): the job renders from the index and reads no file, so the
   * landing asks first, as a save here does before it renders. With one
   * of the files it staged changed, nothing of the flight lands: the
   * writer takes its record back, the file loads through the reload in
   * place, merged with what Aleph holds, and the reload's save renders
   * again. One the job did not stage is the watch's to load, after the
   * landing. A flight stopped for a save here (`finish`) asks about the
   * whole folder, and leaves the edit to the merge its caller, or the
   * save it arms, takes next.
   */
  const saveAway = (by: HistoryWriter): boolean => {
    if (s.jobs === undefined) return false
    const start = performance.now()
    const from = s.writer
    const on = s.db
    const ask = from.away()
    if (ask === null) return false
    // The ask took every write so far: one after it marks the index
    // again, and is the next save's.
    s.dirty = false
    s.aheadSince = null
    const label = `j${++s.flights}`
    const run = s.jobs.run({ kind: 'save', dir: s.dir, staging: s.staging, label, ...ask, writes: s.role.writing })
    const named = ask.recorded.changed.length + ask.recorded.parents.length
    /** Nothing of the flight lands: the job stopped, what it staged removed, and its record the writer's again, with whatever was written since. */
    const takeBack = () => {
      s.flight = null
      run.stop()
      dropStaged(label)
      from.giveBack(ask)
      s.dirty = true
    }
    const mine = {
      finish: () => {
        if (s.flight !== mine) return
        takeBack()
        // A file changed outside Aleph since the job started: nothing is
        // rendered over it. Whoever asked for the landing reads the folder
        // next and takes the merge (a reload, a quit); the save armed here
        // takes it otherwise.
        if (s.role.writing && s.outside().size > 0) {
          s.saveOwed = true
          afterFlight()
          return
        }
        s.save(by, true)
      },
    }
    s.flight = mine
    /** The job failed, or can't be landed: the save renders here. */
    const here = () => {
      try {
        mine.finish()
      } catch (err) {
        console.error('[org] a save failed:', err)
      }
    }
    const timing = { start, held: performance.now() - start }
    void run.done.then((result) => {
      if (s.flight !== mine) return
      if (s.stopped || !on.open || s.db !== on || s.current?.ctx.db !== on) return
      auditScope('org-save', () => {
        const saved = result.ok ? result.saved : undefined
        if (saved === undefined || saved.files === null || saved.trash === null || saved.unwritten === null) {
          if (!result.ok) console.error('[org] a large save failed in the jobs process; it renders here:', result.error)
          else if (saved !== undefined) from.reset("a file a render alone can't scope")
          here()
          return
        }
        const { files, trash, unwritten } = saved
        // A file the landing would write, changed outside Aleph while the
        // job ran (LR1): it loads first, and its reload's save writes what
        // the job rendered, and what the merge made of it.
        const met = s.role.writing ? s.outsideAmong(files.filter((file) => file.changed).map((file) => file.path)) : 0
        if (met > 0) {
          console.log(
            `[org] a large save found ${met} ${met === 1 ? 'file' : 'files'} changed outside Aleph as it landed; nothing of it is written, and the reload goes first`,
          )
          takeBack()
          // A take landing in ticks: the reload follows its end, as the watch's and the debounced save's do (#88).
          if (s.taking) s.saveOwed = true
          else
            try {
              s.saveOrMerge(false)
            } catch (err) {
              console.error('[org] background sync failed:', err)
            }
          // A reload that waits for a write still in progress outside landed nothing.
          if (s.flight === null) afterFlight()
          return
        }
        const staged: StagedTexts = { files: new Map(saved.staged?.files ?? []), copies: new Map(saved.staged?.copies ?? []) }
        // Every file as the save leaves the folder, against a full render,
        // as `save` compares: a landing no write has passed, with no
        // rename's holders behind.
        if (s.verifyEverySave && !s.dirty && !from.labelsBehind()) {
          const full = renderFolder(on)
          const records = readOrgFileRecords(on)
          const rendered = new Map(files.map((file) => [file.path, file.blob]))
          const blob = (path: string) => (rendered.has(path) ? (rendered.get(path) ?? null) : (records.get(path)?.blob ?? null))
          const apart = apartFrom([...records.keys(), ...rendered.keys()], full.files, blob)
          if (apart.length > 0) {
            const savedText = (path: string): string => {
              const at = staged.files.get(path)
              if (at === undefined) return rendered.get(path) === null ? '' : (s.last.read(path) ?? '')
              try {
                return readFileSync(at, 'utf8')
              } catch {
                // why: this text only fills the divergence report; the folder is rendered whole after it whatever the report shows.
                return ''
              }
            }
            // Written down, and the folder rendered whole here (`divergence` resets the writer).
            for (const path of apart) s.divergence(path, savedText(path), full.files.get(path) ?? '')
            unstage(staged)
            here()
            return
          }
        }
        const changes = new Map<string, EncodedText | null>()
        const blobs = new Map<string, string>()
        for (const file of files) {
          if (file.blob !== null) blobs.set(file.path, file.blob)
          if (file.changed) changes.set(file.path, file.blob === null ? null : s.AWAY)
        }
        from.tookAway(saved.keys)
        s.trashFile.take(trash)
        s.lastTrash = trash
        const how =
          `in the jobs process: ${named} blocks and lists named, ${saved.rendered} ${saved.rendered === 1 ? 'file' : 'files'} rendered, ` +
          `${(saved.chars / 1_048_576).toFixed(1)} M characters; the job reached ${Math.round(saved.ms.reach)} ms, rendered ${Math.round(saved.ms.render)} ms, ` +
          `staged ${Math.round(saved.ms.stage)} ms, trash ${Math.round(saved.ms.trash)} ms, heap ${saved.heapMB} MB`
        try {
          const rendered = new Set(files.filter((file) => file.blob !== null).map((file) => file.path))
          landSave({ changes, blobs, staged }, { trash, unwritten, by, how, timing, labels: [], rendered, away: true })
        } catch (err) {
          // As a save that fails as it lands (`SaveFlight`): its edits are
          // the next save's, whole, which a write or a quit asks for.
          unstage(staged)
          s.dirty = true
          from.reset('a write failed')
          afterFlight()
          console.error('[org] a save failed:', err)
        }
      })
    })
    return true
  }

  /**
   * Render what changed and write it; `by` names its version's writer.
   * The render is made here; its texts' ids and writes go through the
   * thread pool when they pass `poolBytes` and `wait` doesn't ask for the
   * save landed on return (EA15b, part 1c), and the save lands once they're
   * done (`landSave`). A save still landing lands first. A large one
   * renders in the jobs process (`saveAway`).
   */
  s.save = (by: HistoryWriter = 'aleph', wait = true, step = false, begun?: number) => {
    s.settle()
    // A large save renders in the jobs process (EA15b part 3): the
    // debounced one alone, which nothing waits for.
    const away = !wait && !step && s.jobs !== undefined && s.saveJobBlocks >= 0
    // A save nothing waits for leaves a large month the catch-up works on ahead (E107).
    const keep = !wait && !step
    if (away && s.writer.waiting() > s.saveJobBlocks && saveAway(by)) return
    // A landing of a rename's catch-up counts from the step that asked for it (EA15b part 2d).
    const start = begun ?? performance.now()
    let out: RenderedOrg
    // The render takes whatever the catch-up's steps rendered (EA15b part 2e).
    s.aheadSince = null
    try {
      // One that reaches more files than a save renders here gives its
      // record back and goes there too.
      const bounded = away ? s.writer.render({ files: SAVE_JOB_FILES, bytes: SAVE_JOB_BYTES }, keep) : s.writer.render(undefined, keep)
      if (bounded !== null) out = bounded
      else {
        if (saveAway(by)) return
        out = s.writer.render(undefined, keep)
      }
    } catch (err) {
      s.writer.reset('a render failed')
      throw err
    }
    // Not while a rename's holders are behind: the files keep the old name
    // there until the catch-up writes them (EA15b part 2c).
    if (s.verifyEverySave && !s.writer.labelsBehind()) {
      // Every file as the save leaves the folder, against a full render.
      const changes = new Map(
        [...changesFrom(out.files, out.whole, (_, text) => blobId(String(text)))].map(([path, text]) => [path, text === null ? null : String(text)]),
      )
      const full = renderFolder(s.db)
      const records = readOrgFileRecords(s.db)
      const blob = (path: string) => {
        if (!changes.has(path)) return records.get(path)?.blob ?? null
        const text = changes.get(path) ?? null
        return text === null ? null : blobId(text)
      }
      const apart = apartFrom([...records.keys(), ...changes.keys()], full.files, blob)
      if (apart.length > 0) {
        for (const path of apart) s.divergence(path, (changes.has(path) ? changes.get(path) : s.last.read(path)) ?? '', full.files.get(path) ?? '')
        out = { ...out, files: full.files, whole: true, carries: full.written, asked: null, touched: { ...out.touched, globals: true } }
      }
    }
    // The trash file beside them, and what neither holds (EA4).
    const trash = s.trashFile.render(out.carries, out.touched)
    const unwritten = unwrittenAfter(s.db, out, trash, s.lastTrash)
    s.lastTrash = trash
    // The render took every write so far: one after it marks the index
    // again, and is the next save's.
    s.dirty = false
    const how =
      (step ? "a rename's catch-up landing: " : '') +
      (out.full === null
        ? `${out.read} blocks and ${out.lists} child lists named, ${out.rendered} ${out.rendered === 1 ? 'file' : 'files'} rendered, ${String(out.rows)} rows read`
        : `everything rendered: ${out.full}`)
    const texts = new Map<string, SavedText | null>()
    // The texts' length stands in for their bytes: a save that flies has
    // them made on the save thread (EA15b part 2d), a month's from its parts (E107).
    let bytes = 0
    for (const [path, text] of out.files) {
      texts.set(path, typeof text === 'string' ? new EncodedText(text) : text)
      bytes += text?.length ?? 0
    }
    const whole = out.whole
    // The files this save rendered a text for: one a reload found outside may be the writer's again (`foundOutside`).
    const rendered = new Set([...out.files].filter(([, text]) => text !== null).map(([path]) => path))
    // How long the main process held for it before the pool took it; null while it lands at once.
    const timing = { start, held: null as number | null }
    /** Its bytes went through the pool: turns passed between the folder as its caller read it and its landing. */
    let flew = false
    const next = new SaveFlight(texts, s.staging, `s${++s.flights}`, {
      changes: (blobs) => changesFrom(texts, whole, (path) => present(blobs.get(path))),
      writes: () => s.role.writing,
      land: (landing) => {
        // A file it would write, changed outside Aleph while it flew, or while a long one rendered here (LR1, #90): nothing of it lands.
        if ((flew || performance.now() - start >= s.askAgainMs) && metOutside(landing)) return
        landSave(landing, { trash, unwritten, by, how, timing, labels: out.labels, rendered })
      },
      failed: () => {
        if (s.flight === next) s.flight = null
        // Its edits are the next save's, which a write or a quit asks for.
        s.dirty = true
        s.writer.reset('a write failed')
        afterFlight()
      },
      ...(startSaveBytes === undefined ? {} : onThread(() => (s.saveBytes ??= startSaveBytes()))),
    })
    s.flight = next
    if (wait || bytes < s.poolBytes) {
      next.finish()
      return
    }
    flew = true
    next.fly()
    timing.held = performance.now() - start
  }

  /**
   * A save that flew through the thread pool, about to land, whoever lands
   * it (the pool, or `settle`): whether a file it would write changed
   * outside Aleph while it flew (LR1). Its caller read the folder before
   * the render, and the flight lands some turns later, so the landing asks
   * again, about those files alone, as a large save's does (`saveAway`).
   * With one changed, nothing of the flight lands: what it staged is
   * removed, and its edits are the next save's, whole, as after a write
   * that failed. Whoever asked for the landing reads the folder next and
   * takes the merge (a reload, a quit); the save armed here takes it
   * otherwise, through the reload in place that goes before it. A file the
   * flight doesn't write is the watch's to load, after the landing. A save
   * that lands at once asks the same once it has held the process
   * `askAgainMs` (backlog #90): its render is the stretch since its caller's
   * read, in which another app can save the file; a shorter one asks nothing.
   */
  const metOutside = (landing: Landing): boolean => {
    if (!s.role.writing) return false
    const met = s.outsideAmong([...landing.changes.keys()])
    if (met === 0) return false
    console.log(
      `[org] a save found ${met} ${met === 1 ? 'file' : 'files'} changed outside Aleph as it landed; nothing of it is written, and the reload goes first`,
    )
    s.flight = null
    if (landing.staged !== null) unstage(landing.staged)
    s.dirty = true
    s.writer.reset('a save met a file changed outside Aleph')
    s.saveOwed = true
    afterFlight()
    return true
  }

  /**
   * A save's landing, in one tick (`SaveFlight`): the files written and
   * recorded, held back for the computer that writes them, or found as
   * they are.
   */
  const landSave = (
    given: Landing,
    at: {
      trash: RenderedTrash
      unwritten: Unwritten
      by: HistoryWriter
      how: string
      timing: { start: number; held: number | null }
      labels: LabelsWritten
      /** The files the save rendered a text for, whether or not the folder needed it written. */
      rendered: ReadonlySet<string>
      /** A large save's, from the jobs process: History takes its files from Aleph's copies. */
      away?: boolean
    },
  ) => {
    s.flight = null
    const landing = performance.now()
    // A file the folder couldn't read is no save's to write (#1345): the writer holds it back.
    const { changes, blobs, staged } = s.role.writing ? holdUnread(given) : given
    // A file a reload found outside whose render is the text found needs
    // no write, and its copy, the file as found, is the writer's render
    // again: the next save starts from it (EA15b part 4, E50). One the
    // save writes has its copy placed and marked below, as any.
    if (s.foundOutside.size > 0 && s.role.writing) {
      const alike = [...at.rendered].filter((path) => s.foundOutside.has(path) && !changes.has(path) && !isUnread(s.unread, path))
      if (alike.length > 0) s.last.markRendered(alike)
      for (const path of at.rendered) s.foundOutside.delete(path)
    }
    // A write from the window since the render: the index keeps its mark,
    // and a version cut waits for that write's save.
    const clean = !s.dirty
    const { trash, unwritten, by, how, timing, labels } = at
    const took = () => {
      const now = performance.now()
      const main = timing.held === null ? now - timing.start : timing.held + now - landing
      return `in ${Math.round(now - timing.start)} ms, ${Math.round(main)} ms of it on the main process`
    }
    try {
      if (!s.role.writing) {
        // Another computer writes the files (EA13b): those this one's render
        // reads otherwise are held back for when it takes the role, and its
        // log takes the edit, which the writer writes into them.
        // With what each was rendered to: the writer's file that arrives with it holds the edit (`takeNamed`, #1454),
        // after a relaunch as well (#2007).
        const renders = new Map<string, string | null>()
        for (const [path, text] of changes) {
          const blob = text === null ? null : blobs.get(path)
          if (blob !== undefined) renders.set(path, blob)
        }
        recordAhead(s.db, changes.keys(), unwritten, clean, renders)
        // Their copies are what the folder holds, and no render of the index (EA15b).
        s.last.unmark(changes.keys())
        if (clean) s.cutAtSave = false
        s.semantic?.saved()
        s.document?.saved()
        console.log(`[org] ${changes.size} ${changes.size === 1 ? 'file' : 'files'} held back for the computer that writes them ${took()} (${how})`)
        return
      }
      if (changes.size === 0) {
        // The texts the files hold already: nothing is written, and no
        // version, snapshot or semantic pass follows (E5,
        // docs/efficiency-audit.md). The index is recorded as matching the
        // files, and the trash file follows the index. The note of a
        // rename's catch-up follows it too, before and after (EA15b part 2d).
        s.syncLabelsNote()
        s.trashFile.write(trash)
        recordOrgFiles(s.db, new Map(), [], unwritten, s.indexLoad, clockNow(), clean)
        s.writer.landed(labels)
        s.syncLabelsNote()
        s.document?.rendered()
        // A reload's operations, which found the files as the index renders them, still reach the log (#1845).
        if (s.document?.pending() === true) s.document.saved()
        s.role.wrote(new Map(), trashRecord(s.db)?.sha256 ?? null)
        s.captures.written()
        const waits = s.versionWaits()
        if (s.history !== null && by !== 'phone' && !waits && ((s.cutAtSave && clean) || s.history.pendingFor() >= HISTORY_MAX_WAIT_MS))
          s.history.commitPending()
        if (clean && !waits) s.cutAtSave = false
        console.log(`[org] nothing to write ${took()} (${how})`)
        return
      }
      commit(changes, blobs, present(staged), trash, unwritten, by, clean, labels, at.away === true)
      console.log(`[org] saved ${changes.size} ${changes.size === 1 ? 'file' : 'files'} ${took()} (${how})`)
    } finally {
      afterFlight()
    }
  }

  /** A save on its way lands now, holding the process (`flight`). */
  s.settle = () => {
    s.flight?.finish()
  }

  /** The debounced save that came due while one flew follows it now; with none, a rename's catch-up takes its next step. */
  const afterFlight = () => {
    if (s.stopped) return
    // A large write that waited for the landing starts; the save owed follows its end.
    s.line.resume()
    if (!s.saveOwed) {
      s.armCatchUp()
      return
    }
    s.saveOwed = false
    if (s.timer === null) s.armSave(0)
  }

  // The first change after a write marks the index, so an open after a
  // crash knows it holds an edit the file lacks. Inside a transaction the
  // mark waits for it to end: a rollback would take the mark with it while
  // `dirty` kept it, and the next change would not mark again.
  s.markDirty = () => {
    if (s.dirty) return
    s.dirty = true
    const persist = () => {
      // A save since then, as a filing of the phone's captures makes at
      // once, wrote the change: nothing is left to mark.
      if (!s.db.open || !s.dirty) return
      try {
        markIndexDirty(s.db)
      } catch (err) {
        console.error('[org] failed to mark the index changed:', err)
      }
    }
    if (s.db.inTransaction) setImmediate(persist)
    else persist()
  }

  // Debounced: write commands return as soon as SQLite is updated and only
  // signal here, so file I/O never sits on the keystroke path.
  s.requestOrgSync = function requestOrgSync(): void {
    if (s.stopped) return
    // A write from a window is your gesture: the role follows it here (EA13b).
    if (inWindow()) {
      s.role.gesture()
      // The builds' steps wait a second past it (`./builds.ts`).
      s.gestureAt = performance.now()
    }
    // A write that changed what the trash holds: its held rows first, so
    // every read after it leaves them out (EA4).
    s.trashHeld.settle()
    // A write that changed nothing the file holds leaves no trace: no mark,
    // no save and no window told (E5, docs/efficiency-audit.md). An edit
    // still waiting for its save keeps it asked for. One the document keeps
    // beside the files (a graph node placed, an image resized: EA13c)
    // reaches its log once the writes pause.
    if (!s.dirty && !s.writer.changed()) {
      if (s.document?.pending() === true && !s.taking && !s.writing) {
        if (s.logTimer !== null) clearTimeout(s.logTimer)
        s.logTimer = setTimeout(() => {
          s.logTimer = null
          // Behind many records the log follows the translator's ticks, as
          // a save does (EA15b part 4b, E58): `saved()` reads whatever is
          // left in its caller's task.
          const log = (): void => {
            if (s.stopped || s.taking || s.writing || s.document === null) return
            if (s.document.backlog() > DOCUMENT_BACKLOG) {
              s.document.whenCaughtUp(log)
              return
            }
            s.document.saved()
          }
          log()
        }, ORG_FLUSH_DEBOUNCE_MS)
      }
      // One the kept graph took alone, a node's place, reaches the
      // windows' copies of it (EA14b).
      if (s.current !== null && graphOwed(s.current.ctx.db)) notifyGraphChanged()
      // A rename's edit that ended writing nothing more: its holders' files
      // follow once the writes pause (EA15b part 2c).
      if (s.writer.labelsDue()) s.armCatchUp(ORG_FLUSH_DEBOUNCE_MS)
      return
    }
    s.markDirty()
    s.armSave(ORG_FLUSH_DEBOUNCE_MS)
    // A write that stales the org file changed the graph: the window hears
    // it too, so a search node on screen runs again.
    notifyGraphChanged()
  }

  /**
   * The debounced save, `ms` from now. One that comes due while a save
   * flies follows its landing, and one that comes due behind the
   * document's records follows its translator (`DOCUMENT_BACKLOG`). It
   * lists the folder first, once, for the reload that goes before it
   * (LR1): files of `FOUND_JOB_BYTES` or more changed outside Aleph go to
   * the jobs process (`readAway`), and the rest are read here.
   */
  s.armSave = function armSave(ms: number): void {
    if (s.timer !== null) clearTimeout(s.timer)
    s.timer = setTimeout(() => {
      auditScope('org-save', () => {
        s.timer = null
        if (s.stopped) return
        // Changed files being read in the jobs process (EA15b part 4), or a reload in turns (part 4b): the save follows their landing.
        if (s.flight !== null || s.taking || s.writing || s.reloading()) {
          s.saveOwed = true
          return
        }
        // The document's records first, read by its ticks: the tick that
        // empties its queue calls the save back, with no timer (E25).
        if (s.document !== null && s.document.backlog() > DOCUMENT_BACKLOG) {
          s.saveOwed = true
          s.document.whenCaughtUp(s.afterTaking)
          return
        }
        try {
          // Large files changed outside Aleph are read in the jobs process,
          // as the watch reads them (EA15b part 4b, E59): the reload that
          // lands them takes the edit this save was for.
          const listing = s.listFolder()
          if (s.jobs !== undefined && s.role.writing && !s.readHere) {
            const moved = s.movedIn(listing)
            if (moved.paths.length > 0 && moved.bytes >= s.foundJobBytes) {
              s.readAway(listing, moved.paths, 0)
              return
            }
          }
          s.saveOrMerge(false, listing)
        } catch (err) {
          console.error('[org] background sync failed:', err)
        }
      })
    }, ms)
  }

  /**
   * At quit and at a switch: write what is pending, and check. A file
   * changed outside Aleph takes the pending edit through the merge, and
   * the next open loads the result, which the index lacks.
   */
  s.flush = () => {
    // A large write of your own, and the calls that wait behind it, first,
    // holding the process (EA15b part 3): the save below holds them all.
    s.line.finish()
    try {
      s.settle()
    } catch (err) {
      // Its edits are the save's below.
      console.error('[org] a save could not land:', err)
    }
    s.cancel()
    if (s.stopped) return
    // Widths and settings still waiting on their second (V2), and the
    // Graph's places, their texts made here while this computer still
    // writes the files (EA14d, part 5).
    s.copies.flushLayout()
    s.copies.flushPlacesNow()
    // Another computer writes the files (EA13b): this one's log takes what it holds.
    if (!s.role.writing) {
      if (s.dirty || s.writer.changed() || s.writer.ahead()) s.save()
      return
    }
    const changed = s.dirty ? s.outside() : new Map<string, string | null>()
    if (changed.size > 0) {
      mergeAtClose(s, changed)
      return
    }
    // A write path that forgot to signal still left its rows in the
    // writer's record: the save takes them, or finds nothing to write.
    if (s.dirty || s.writer.changed()) s.save()
    // What a rename's catch-up rendered lands too (EA15b part 2e). With a
    // file changed outside Aleph, the next launch's catch-up writes them.
    else if (s.writer.ahead() && s.outside().size === 0) s.save()
    // A save that met a file changed outside Aleph as it landed wrote
    // nothing (#90): the merge takes its edit, as one met before it does.
    if (s.dirty) {
      s.cancel()
      const met = s.outside()
      if (met.size > 0) {
        mergeAtClose(s, met)
        return
      }
    }
    // And the files the saves wrote are checked, as the idle check does.
    // Left alone when they agree, so a quit does not touch the files, and
    // when a file changed outside Aleph with nothing pending: the next
    // open loads it. And while a rename's holders are behind, which the
    // next launch writes (EA15b part 2c).
    if (s.outside().size > 0 || s.writer.labelsBehind()) return
    s.checkSaved()
  }
}

/**
 * At quit and at a switch, with an edit pending and files changed outside
 * Aleph (`changed`): the two merge by heading, the merge is written, and the
 * next open rebuilds from it.
 */
function mergeAtClose(s: SessionOpen, changed: Map<string, string | null>): void {
  const base = s.last.readAll(readOrgFileRecords(s.db).keys())
  const theirs = withChanges(base, changed)
  const full = renderFolder(s.db)
  const merged = mergeOrg(joinFolder(base).text, joinFolder(full.files).text, joinFolder(theirs).text, {
    newId: () => newBlockId(),
    conflictNote: conflictNote(nowDate()),
  })
  const files = splitText(merged.text, readIndexZone(s.db))
  const changes = new Map<string, string | null>()
  for (const [path, text] of files) if (theirs.get(path) !== text) changes.set(path, text)
  for (const path of theirs.keys()) if (!files.has(path)) changes.set(path, null)
  if (s.history !== null) {
    // Saves half caught up after a rename go uncommitted: the next
    // open, built from the merge, takes every file (EA15b part 2c).
    if (s.versionWaits()) s.history.dropPending()
    s.history.flushSync()
    s.history.recordSync(changed, 'outside')
  }
  // The trash file follows the merge, for that rebuild to load.
  s.trashFile.write(s.trashFile.render(full.written, { blocks: [], parents: [], globals: true }))
  // A file the folder couldn't read is never written over (#1345); History keeps the merge whole.
  const writable = new Map([...changes].filter(([path]) => !isUnread(s.unread, path)))
  s.last.unmark(writable.keys())
  writeOrgFiles(s.folder, s.staging, writable)
  if (writable.size < changes.size) {
    const left = [...changes.keys()].filter((path) => !writable.has(path))
    console.warn(`[org] not written at the close, since it could not be read: ${left.join(', ')}; History keeps the merge`)
  }
  s.history?.recordSync(changes, 'aleph')
  // The record goes, so the next open rebuilds from the files.
  forgetOrgFiles(s.db)
  s.dirty = false
}
