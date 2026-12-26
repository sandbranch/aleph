// The reload in place (LR1): the files changed outside Aleph loaded into the index, merged with
// an edit Aleph holds unsaved, its rebuild when the files are refused, and its check.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import type { Database } from 'better-sqlite3'
import { newBlockId, present, now as clockNow, nowDate } from '@aleph/shared'
import { appendFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { changedSections, flattenOrgLabel, joinFolder, mergeOrg, namedByLayout, scanSections, type PartRead } from '@aleph/org'
import type { ReloadPlace } from '@aleph/shared'
import { buildAncestorPaths } from '../services/ancestor-paths.js'
import { openDatabase } from '../db/index.js'
import { loadBroadcast, loadFiles } from '../org-sync/load-files.js'
import { reloadByFiles, reloadByFilesLong, type FilesPlan, type FilesReload, type FilesReloaded } from '../org-sync/reload-files.js'
import { textsInPart } from '../org-sync/reload-parts.js'
import { aboveTheMonths } from '../org-sync/repeated-dates.js'
import type { Reloaded } from '../org-sync/reload-types.js'
import { renderFolder, renderWorkspace } from '../org-sync/sync.js'
import { renderFiles } from '../org-sync/file-scope.js'
import { FilesCarry } from '../org-sync/files-carry.js'
import type { Ctx } from '../services/context.js'
import { notifyGraphChanged, sendEverything } from '../ipc/graph-changed.js'
import { LONG_ROWS } from '../services/write-line.js'
import { namedIn } from '../document/role.js'
import { applyLibraryView } from '../services/views.js'
import { settingsFromIndex } from '../workspace-settings.js'
import { openWorkspaceIndex } from '../open-workspace.js'
import { type FoundFile } from '../found-job.js'
import { LOAD_STAMP } from '../org-sync/load-version.js'
import { readIndexZone, readOrgFileRecords, recordFound, type OrgFileRecord } from '../org-file-state.js'
import { listWholeFolder, readOrgTexts, stampsOf, withChanges, type FolderListing } from '../workspace-folder.js'
import { recordFile } from '../workspace-files.js'
import { TRASH_FILE, readTrashFile, trashFileStands, trashRecord, trashToLoad } from '../workspace-trash.js'
import { renderTrash, type Carried } from '../org-sync/trash-render.js'
import { type SessionOpen, type ReloadResult, Stale, conflictNote, recordedBlobs, type Found } from './context.js'
import { statement } from '../db/statements.js'
import { rowsBackNote, withBack } from './returning.js'
import { nameRebuilt } from './document.js'

/**
 * A reload's places for the toast (your answer of 2026-11-13): each the row
 * that holds what changed, its label and its path, as a search result shows
 * them, most rows first.
 */
function reloadPlaces(db: Database, found: ReadonlyArray<{ id: string; rows: number }>): ReloadPlace[] {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const live = found.filter((p) => statement(db, 'SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)').get(p.id) !== undefined)
  const parentOf = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1', { pluck: true })
  const contentOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
  const parents = live.map((p) => (parentOf.get(p.id) as string | null | undefined) ?? null)
  const paths = buildAncestorPaths(ctx, parents)
  return live
    .map((p, i) => ({
      blockId: p.id,
      label: flattenOrgLabel((contentOf.get(p.id) as string | undefined) ?? ''),
      ancestors: (parents[i] !== null ? paths.get(present(parents[i])) : undefined) ?? [],
      rows: p.rows,
    }))
    .sort((x, y) => y.rows - x.rows)
}

/** A reload in slices was given up, at a quit, a switch or a rebuild: whoever holds the process reads the files. */
class Abandoned extends Error {}

export function installReload(s: SessionOpen): void {
  /**
   * Files changed outside Aleph: reload the index from them, in place,
   * with no question and no window reload (LR1, docs/plans/live-reload.md).
   * Nothing pending: the files load as they are. Aleph holding an edit it
   * hasn't saved: the two merge by heading (`mergeOrg`), base what Aleph
   * last wrote (`LastWritten`), ours a full render, theirs the files, each
   * joined into one text, and the merge loads; a heading changed on both
   * sides keeps Aleph's text, the files' beside it as a copy. The history
   * keeps the files' version, then the one Aleph writes back.
   *
   * The index takes them by heading (EA11,
   * docs/plans/ea11-a-reload-that-takes-what-changed.md): what differs
   * between what Aleph last wrote and the files is written through the
   * session's triggers, so the windows hear a change set naming what
   * changed, and the save after it writes back what the load's passes
   * changed. Files it can't take so build the index again.
   *
   * `final` loads a file that doesn't end its last line, which otherwise
   * waits for the next quiet stretch as a write still in progress.
   *
   * The save after it starts each changed file from the text Aleph's last
   * save wrote (`OrgWriter.prime`, EA15b part 4, E50), taken before the
   * copy moves to the file as found: it renders the headings the reload
   * wrote. It is landed on return unless `wait` is false, the watch's,
   * whose bytes may go through the thread pool as a debounced save's do.
   *
   * `away` is what the jobs process read of the files the watch found
   * changed (`readAway`, EA15b part 4): the reload takes its parts, and
   * reads a text of those files only where it needs one whole (a file
   * asked for, a merge with an unsaved edit that reaches it). `'wait'` is
   * its answer too when such a file is another by then. Without `away`
   * the files are read here, and a read still running there stops: the
   * caller holds the process.
   *
   * On the watch's path, and the debounced save's (part 4b, E59), a reload
   * goes in turns once a try asks for more files, reads texts past a
   * million characters, or writes `LONG_ROWS` headings or more (part 4b,
   * step 7): the answer is then a promise, of null when a quit, a switch
   * or a rebuild took it over. The write line is held from the first turn
   * to the landing (`WriteLine.reserve`, `slicing`), each try a task of
   * its own, and the window shows the line from the first turn. A try of
   * `LONG_ROWS` headings or more is a large write on the line, of kind
   * `outside`, in slices as a large write of your own (part 4, step 7),
   * and lands in the tick of its commit; a shorter one is written in its
   * try's task. A try asks for the files it needs before its first write;
   * one that finds a need only its writes reveal (a field renamed) rolls
   * back, every window reads everything, and the next try follows in the
   * next task. What waited (a save, a catch-up) follows the reload's end
   * (`afterReading`). A caller that holds the process runs it in one go.
   */
  s.reloadFiles = (
    final: boolean,
    listing: FolderListing | undefined,
    wait: boolean,
    away?: { files: readonly FoundFile[]; ms: number },
  ): ReloadResult | Promise<ReloadResult | null> => {
    if (s.stopped || !s.db.open) return 'unchanged'
    if (away === undefined) s.stopReading()
    // A save still landing lands first: the files and their record hold it.
    s.settle()
    /** What Aleph last wrote to each changed file, as the reload read it: the writer starts from the ones its saves rendered. */
    const baseRead = new Map<string, string>()
    // Each changed file's blob id and bytes come from its one read: its
    // record, its copy, the role's file and History take them (EA15b part 4, E49).
    const changed = away === undefined ? s.foundHere(listing) : s.foundAway(away.files, listing)
    // A file found gone that the folder holds again, changed or not (#2019).
    s.goneBack(changed)
    if (changed.size === 0) return 'unchanged'
    // The devices' files first: a writer that another computer's file
    // says has lost the role finds out before it reads a file (EA13b, §6).
    s.role.tick()
    /** Whether the file at `path` says by its written mark that an Aleph wrote it, here or on another computer (#1845). */
    const markedByAleph = (path: string) => changed.get(path)?.mark.valid === true
    // Another computer writes the files: what it named, or what its mark
    // says an Aleph wrote, is recorded as written, and an edit made outside
    // Aleph left to it.
    if (!s.role.writing) {
      // A version Aleph wrote that would bring rows back stays unrecorded: the writer reads it, or this computer once it takes the role (#2019).
      const bringsBackHere = (path: string) => {
        const file = changed.get(path)
        return file !== null && file !== undefined && s.bringsBackHere(path, file)
      }
      s.takeNamed(
        changed,
        (path, blob) => (s.role.named(path, blob) || markedByAleph(path)) && !bringsBackHere(path),
        (hash) => s.role.namedTrash(hash),
      )
      return 'unchanged'
    }
    // A file whose mark says an Aleph wrote it is that Aleph's write,
    // whatever arrived before or after it (#1845); so is a file the last
    // writer named that arrived after this computer took the role, and one
    // named by a computer that wrote the files alongside this one, cut off
    // from it: recorded, and written again from the index, which takes its
    // edits by its log.
    const writers = [...(s.predecessor === null ? [] : [s.predecessor]), ...s.role.alongside()]
    const takes = (path: string, blob: string | null) => markedByAleph(path) || writers.some((t) => namedIn(t, path, blob))
    // Such a file brings back the rows it holds that the index holds in no live place, from the Trash here, and those
    // deleted for good through the reload by heading, which reads it whole (#2019, docs/plans/returning-files.md).
    let back: Map<string, ReadonlySet<string>>
    try {
      back = s.bringBack(changed, takes)
    } catch (err) {
      if (err instanceof Stale) return 'wait'
      throw err
    }
    const late = s.takeNamed(
      changed,
      (path, blob) => !back.has(path) && takes(path, blob),
      (hash) => writers.some((t) => t.trash === hash),
    )
    if (late.length > 0) {
      for (const path of late) changed.delete(path)
      s.writer.touch(late)
      s.requestOrgSync()
      if (changed.size === 0) return 'unchanged'
    }
    // A file gone from the folder keeps its rows: absence carries no edit, and the writer writes it again once its wait is out (#2019).
    s.keepGone(changed)
    if (changed.size === 0) return 'unchanged'
    if (!final && [...changed.values()].some((file) => file !== null && !file.ended)) return 'wait'
    const start = performance.now()
    const pending = s.dirty || s.timer !== null
    // The files the unsaved edit reaches: a read of others takes Aleph's
    // copies as the text the index holds, with no render and no merge
    // (EA15b part 4, E52). Null, a render of the whole folder is owed.
    const reach = pending ? s.writer.reaching() : null
    const mine = (paths: ReadonlySet<string>) => pending && (reach === null || [...paths].some((path) => reach.has(path)))
    /** What the last read cut down to the headings that differ, and whether one merged an unsaved edit. */
    const inPart = { files: 0, headings: 0, kept: 0, ms: 0 }
    let merged = false
    let unsaved = false
    // A rename's holders not all written: the files keep its old name there (EA15b part 2c).
    const holdersBehind = s.writer.labelsBehind()
    const records = readOrgFileRecords(s.db)
    // A mark that no longer names its file's text: an edit made outside Aleph, read by heading against Aleph's
    // copy, which is the version it started from only where the index records the mark's (#1845).
    for (const [path, file] of changed) {
      if (file === null || file.mark.valid || file.mark.base === null || file.mark.base === records.get(path)?.blob) continue
      console.log(`[org] ${path} was edited outside Aleph from a version this computer doesn't hold; read against its own copy`)
    }
    // What Aleph holds unsaved, the merge's `ours`: each file the reload
    // reads, rendered alone from the index (EA12b), which the reload rolls
    // back to before each read; the save after it still hears the writes.
    // Whether the files carry a block, for the trash file's places.
    const carries = new FilesCarry(s.db, new Map())
    const ours = (paths: ReadonlySet<string>): Map<string, string> => {
      const alone = renderFiles(s.db, paths) ?? new Map([...renderFolder(s.db).files].filter(([path]) => paths.has(path)))
      return new Map([...alone].filter((e): e is [string, string] => e[1] !== null))
    }
    const trash = trashForReload(pending ? carries : null, () => carries)
    if (s.history !== null) {
      // The files as found, for their version: a text for each. One whose
      // blob the jobs process stored in the repository comes with its blob alone (EA15b part 4).
      const texts = new Map<string, string | null>()
      const blobs = new Map<string, string>()
      const stored = new Set<string>()
      try {
        for (const [path, file] of changed) {
          if (file !== null) blobs.set(path, file.record.blob)
          if (file?.stored === true) stored.add(path)
          texts.set(path, file === null ? null : file.stored ? '' : file.text())
        }
      } catch (err) {
        if (err instanceof Stale) return 'wait'
        throw err
      }
      // Aleph's last save first, then the files as found. With a rename's
      // holders behind, Aleph's saves join the version after the catch-up,
      // which takes every file (EA15b part 2c).
      if (holdersBehind || s.historyOwed) {
        s.history.dropPending()
        s.historyOwed = true
      } else s.history.commitPending()
      s.history.record(texts, 'outside', blobs, stored)
    }

    // By heading, in place, reading the changed files and what they ask
    // for (EA12a): what Aleph last wrote to each, and the files as found,
    // each changed one cut down to the headings that differ (EA15b part
    // 4), or whole and merged by heading with an unsaved edit that
    // reaches one of the files read.
    /** False once a reload in slices was given up: its next try reads nothing. */
    let live = () => true
    const reload: FilesReload = {
      changed,
      all: new Set([...records.keys(), ...changed.keys()]),
      texts: (paths, whole, keep, open) => {
        if (!live()) throw new Abandoned()
        unsaved = mine(paths)
        // A file that brings rows back is read whole, through the merge, with those rows grafted into the files' side (#2019).
        merged = unsaved || [...paths].some((path) => back.has(path))
        // The parts the jobs process cut stand for both texts of their
        // files, which stay unread. One the read asks for whole is
        // read, and so is every one when an unsaved edit reaches the
        // files read. One a try asks headings of is read too, and cut
        // again here with those headings kept (EA15b part 4c, decision
        // 6): the jobs process cut it without them, and is not asked again.
        const made = new Map<string, PartRead>()
        if (!merged) {
          for (const path of paths) {
            const part = changed.get(path)?.part ?? null
            if (part !== null && !whole.has(path) && !keep.has(path)) made.set(path, part)
          }
        }
        const base = s.last.readAll([...paths].filter((path) => records.has(path) && !made.has(path)))
        for (const [path, text] of base) if (changed.has(path)) baseRead.set(path, text)
        const theirs = withChanges(base, s.textsOf(new Map([...changed].filter(([path]) => paths.has(path) && !made.has(path)))))
        if (!merged) {
          const at = performance.now()
          const part = textsInPart(base, theirs, whole, made, keep, open)
          inPart.files = part.parts.size
          inPart.headings = part.headings
          inPart.kept = part.kept
          inPart.ms = performance.now() - at
          return {
            before: joinFolder(part.before).text,
            after: joinFolder(part.after).text,
            conflicts: 0,
            parts: part.parts,
            ajar: part.ajar,
            windowed: part.windowed,
          }
        }
        const own = ours(paths)
        const held = joinFolder(own).text
        const both = mergeOrg(joinFolder(base).text, held, joinFolder(withBack(s.db, theirs, own, back)).text, {
          newId: () => newBlockId(),
          conflictNote: conflictNote(nowDate()),
        })
        return { before: held, after: both.text, conflicts: both.conflicts.length }
      },
      trash: { before: pending ? renderTrash(s.db, carries).text : s.heldTrash(() => carries), after: trash },
    }

    /**
     * The index took the files: their records, Aleph's copies, the role's
     * file, the save that writes back what the passes changed, and the
     * toast. `sliced`: the reload ran in turns or in slices (part 4b,
     * step 7), so the files were read a
     * while ago, and one that changed again since is never written over
     * (LR1): no save lands with the reload, and the debounced one follows,
     * which reads the folder first and merges such a file with what the
     * index holds. It follows the document's translator too, which has
     * the reload's headings to read (EA15b part 4b, E58).
     */
    const landReload = (byHeading: Extract<FilesReloaded, { ok: true }>, sliced: boolean): 'reloaded' => {
      // The files hold theirs: the save compares with them, and writes the
      // merge and what the passes changed, or nothing.
      if (s.timer !== null) clearTimeout(s.timer)
      s.timer = null
      const found = new Map<string, OrgFileRecord>()
      for (const [path, file] of changed) if (file !== null) found.set(path, file.record)
      recordFound(
        s.db,
        found,
        [...changed].filter(([, file]) => file === null).map(([path]) => path),
      )
      // The trash file the reload took in is the one this Mac knows now, so
      // the next save writes the index's trash over it. Left on Aleph's last
      // write, the record called every later write another writer's and
      // refused it until the next open (2026-11-22, a trash by `pnpm backlog`).
      if (trashTaken !== null && trashRecord(s.db)?.sha256 !== trashTaken) recordFile(s.db, TRASH_FILE, trashTaken, clockNow())
      trashTaken = null
      // The writer holds each from the text its last save wrote, before the copy moves (EA15b part 4, E50):
      // read here where the reload did not, since the jobs process's part held it (decision 17).
      const kept = [...changed].filter(([, file]) => file !== null).map(([path]) => path)
      s.writer.prime(kept, (path) => (s.last.isRendered(path) ? (baseRead.get(path) ?? s.last.read(path)) : null))
      for (const path of kept) s.foundOutside.add(path)
      const above = aboveTheMonths(kept)
      if (above.length > 0) s.writer.touch(above, false)
      s.keepFound(changed)
      // Named as taken in, for the computers that don't write the files to record (EA13b).
      s.role.wrote(new Map([...changed].map(([path, file]) => [path, file === null ? null : file.record.blob])))
      // The idle check renders them as the index now holds them.
      for (const path of changed.keys()) s.savedSince.add(path)
      s.trashHeld.settle()
      const again = sliced && movedSince(changed)
      if (again || (sliced && !s.verifyingReloads)) {
        // After a reload in slices the debounced save writes back what the
        // passes changed (EA15b part 4b, E58). It waits for the document's
        // translator, which has every heading of the reload to read
        // (`DOCUMENT_BACKLOG`), and it reads the folder first, so a file
        // that changed again is merged (LR1). A save that came due while
        // the slices ran is this one, which takes every write so far.
        s.saveOwed = false
        s.markDirty()
        s.armSave(0)
      } else {
        s.save('aleph', wait || s.verifyingReloads)
      }
      if (!s.versionWaits()) s.history?.commitPending()
      // The phone's snapshot and the semantic index follow the files, as
      // they follow a save (M2, EA9).
      s.snapshots.saved()
      s.semantic?.saved()
      s.scheduleIdleCheck()
      if (s.verifyingReloads && !again && !s.writer.labelsBehind()) verifyReload()
      if (inPart.files > 0) {
        console.log(
          `[org] read ${inPart.files} changed ${inPart.files === 1 ? 'file' : 'files'} in part in ${Math.round(inPart.ms)} ms: ${inPart.kept} of ${inPart.headings} headings`,
        )
      }
      console.log(
        `[org] reloaded ${changed.size} ${changed.size === 1 ? 'file' : 'files'} by heading in ${Math.round(performance.now() - start)} ms` +
          ` (${byHeading.read} of ${records.size} files read, ${byHeading.whole} whole, in ${byHeading.tries} ${byHeading.tries === 1 ? 'try' : 'tries'}, ${byHeading.headings} headings and ${byHeading.lists} lists written, ${byHeading.outside} headings changed outside` +
          `${unsaved ? `, merged with an unsaved edit, ${byHeading.conflicts} conflicts` : ''}` +
          rowsBackNote(back) +
          `${away === undefined ? '' : `, read in the jobs process in ${Math.round(away.ms)} ms`}` +
          `${sliced ? ', in slices' : ''})`,
      )
      s.onReload({
        changed: byHeading.changed,
        headings: byHeading.outside,
        conflicts: byHeading.conflicts,
        places: reloadPlaces(s.db, byHeading.places),
        at: clockNow(),
        versioned: s.history !== null,
      })
      // The windows hear what the writes changed, as for any write.
      notifyGraphChanged()
      return 'reloaded'
    }

    /** The files refused by heading: the index is built again from every file. */
    const rebuild = (reason: string): ReloadResult => {
      let conflicts = 0
      console.error(`[org] the reload by heading refused the files (${reason}); the index is built again`)
      // Built again from every file: what Aleph last wrote and the files as
      // found, whole, and the merge with an unsaved edit, whole.
      const base = s.last.readAll(records.keys())
      let whole: Map<string, string | null>
      try {
        whole = s.textsOf(changed)
      } catch (err) {
        if (err instanceof Stale) return 'wait'
        throw err
      }
      // A rename's holders still behind take the index's name through the
      // merge, as an unsaved edit does: the files keep the old one (EA15b part
      // 2c); so does a file that brings rows back, with them grafted (#2019).
      const own = pending || holdersBehind || back.size > 0 ? renderFolder(s.db).files : null
      const theirs = own === null ? withChanges(base, whole) : withBack(s.db, withChanges(base, whole), own, back)
      const baseText = joinFolder(base).text
      let content = joinFolder(theirs).text
      if (own !== null) {
        const merged = mergeOrg(baseText, joinFolder(own).text, content, {
          newId: () => newBlockId(),
          conflictNote: conflictNote(nowDate()),
        })
        content = merged.text
        conflicts = merged.conflicts.length
      }
      const sections = changedSections(scanSections(baseText), scanSections(joinFolder(theirs).text))

      // The index is built again from the files, beside the old one, which
      // must be closed first; files that won't load leave it as it was.
      s.releaseIndex()
      const opened = openWorkspaceIndex(s.dir, s.folder, {
        load: s.load,
        loadVersion: LOAD_STAMP,
        zone: s.zone,
        rebuild: true,
        trash,
        ...(pending || back.size > 0 ? { content } : {}),
      })
      if (!opened.ok) {
        console.error('[org] the files changed outside Aleph and would not load; the index stays as it was:', opened.error)
        try {
          s.takeIndex(openDatabase(s.dir))
        } catch (err) {
          console.error('[org] the index failed to reopen; nothing more is written this session:', err)
          s.stopped = true
          return 'failed'
        }
        s.startWatching()
        s.armMidnight()
        // The edit Aleph held is still in the index; a save waits for the
        // next change to the files, and quit merges it then.
        return 'failed'
      }
      s.takeIndex(opened.db)
      // What the rebuild dropped of what the old index held goes from the record too (#2016, #2031).
      nameRebuilt(s, opened.dropped, true)
      applyLibraryView(opened.db, settingsFromIndex(opened.db).library, clockNow())
      // What the load wrote back, as the files now hold it, named for the others (EA13b).
      const rebuilt = readOrgFileRecords(s.db)
      s.role.wrote(new Map([...changed.keys()].map((path) => [path, rebuilt.get(path)?.blob ?? null])), trashRecord(s.db)?.sha256 ?? null)
      // Built by this build's load: nothing is left to rebuild behind.
      s.indexLoad = LOAD_STAMP
      s.dirty = false
      s.cutAtSave = false
      // What the load wrote back: the merge, the ids it gave new headings.
      s.history?.catchUp(recordedBlobs(s.db), (path) => s.last.fileOf(path))
      s.historyOwed = false
      s.semantic?.reopened()
      s.searchRuns?.reopened()
      s.snapshotBuilds.reopened()
      s.placesTexts.reopened()
      s.startWatching()
      s.armMidnight()
      s.scheduleIdleCheck()
      console.log(
        `[org] reloaded from the files in ${Math.round(performance.now() - start)} ms` +
          ` (${sections.blocks.size} headings changed outside${pending ? `, merged with an unsaved edit, ${conflicts} conflicts` : ''})`,
      )
      s.onReload({ changed: [...sections.blocks], headings: sections.blocks.size, conflicts, places: [], at: clockNow(), versioned: s.history !== null })
      // The index was built whole: its change set names everything.
      sendEverything()
      // The phone's snapshot follows the files, as it follows a save (M2).
      s.snapshots.saved()
      return 'reloaded'
    }

    const refused = (err: unknown) => (err instanceof Error ? (err.stack ?? err.message) : String(err))
    let byHeading: FilesReloaded
    try {
      byHeading = reloadByFiles(s.db, reload, { syncTagTemplate: loadBroadcast, ...(wait ? {} : { long: LONG_ROWS }) })
    } catch (err) {
      // why: a Stale file waits for the next read, no try having written anything; any other error goes to rebuild, which logs it and builds the index from the files.
      if (err instanceof Stale) return 'wait'
      return rebuild(refused(err))
    }
    if (byHeading.ok) return landReload(byHeading, false)
    if (byHeading.long === undefined) return rebuild(byHeading.reason)

    // In turns (EA15b part 4b, step 7): the line is held from here to the
    // landing, since a try's plan stands only while the index is as it
    // read it. A try of many headings is a large write on the line, of
    // kind `outside`, under the reservation's id: the window's line goes
    // from reading to its count in place.
    const on = s.db
    const held = s.line.reserve('outside')
    /** The try the line runs: its plan, and what its steps returned once they had. */
    let attempt: { plan: FilesPlan; result: Reloaded | null } | null = null
    let landed = false
    const sliced = {
      ended: (committed: boolean) => {
        const tried = attempt
        if (tried === null) return
        attempt = null
        // On again before anything else writes: a call that waited, a save, the next try.
        on.pragma('foreign_keys = ON')
        if (!committed || !tried.result?.ok) return
        landed = true
        const { plan } = tried
        landReload({ ...tried.result, conflicts: plan.conflicts, read: plan.read, whole: plan.whole, tries: plan.tries }, true)
      },
    }
    s.slicing = sliced
    live = () => s.slicing === sliced && !s.stopped && s.db === on && on.open
    /** Whether it was given up; otherwise it is over, and what follows is its caller's. */
    const over = (): boolean => {
      if (s.slicing !== sliced) return true
      s.slicing = null
      return s.stopped || s.db !== on || !on.open
    }
    return reloadByFilesLong(
      on,
      reload,
      { syncTagTemplate: loadBroadcast, long: LONG_ROWS },
      (plan) => {
        if (!live()) return Promise.reject(new Abandoned())
        const tried: { plan: FilesPlan; result: Reloaded | null } = { plan, result: null }
        const steps = (function* (): Generator<number, Reloaded, void> {
          tried.result = yield* plan.steps
          return tried.result
        })()
        attempt = tried
        // Off for the try's own transaction: a heading read anew is deleted and inserted (`reloadByHeading`).
        on.pragma('foreign_keys = OFF')
        return s.line.long(on, { kind: 'outside', total: plan.size, steps, id: held.id }, (fn) => fn())
      },
      // A turn: the task ends here. Given up meanwhile, the reload ends with it and reads nothing more.
      () =>
        held.pause().then(() => {
          if (!live()) throw new Abandoned()
        }),
    ).then(
      (result) => {
        held.release()
        if (over()) return null
        // In turns, the files were read a while ago: it lands as a reload in slices does, its plan long or short.
        const did = result.ok ? (landed ? 'reloaded' : landReload(result, true)) : rebuild(result.reason)
        // A save or a catch-up that waited follows, whatever the reload's end was.
        s.afterReading(false)
        return did
      },
      (err: unknown) => {
        held.release()
        if (over() || err instanceof Abandoned) return null
        const did = err instanceof Stale ? 'wait' : rebuild(refused(err))
        s.afterReading(false)
        return did
      },
    )
  }

  /** A reload that holds the process: a save that lands on return, a catch-up's landing, History opening. It runs in one go. */
  s.reloadFromFile = (final: boolean, listing?: FolderListing): ReloadResult => {
    const result = s.reloadFiles(final, listing, true)
    if (result instanceof Promise) throw new Error('a reload that holds the process ran in slices')
    return result
  }

  /**
   * Whether a file of `files` is no longer as it was read: its size or
   * time moved, it went, or one found gone is back.
   */
  const movedSince = (files: ReadonlyMap<string, Found | null>): boolean => {
    const now = stampsOf(s.folder, [...files.keys()])
    for (const [path, file] of files) {
      const stamp = now.get(path)
      if (file === null ? stamp !== undefined : stamp?.size !== file.record.size || stamp.mtimeMs !== file.record.mtimeMs) return true
    }
    return false
  }

  /**
   * The hash of the trash file the last reload took in from the folder, for
   * its landing to record (`landReload`): null when it loaded its own.
   */
  let trashTaken: string | null = null

  /**
   * The trash file a reload loads (EA4): the session's own when a save is
   * on its way (`ours`, what its full render wrote), joined to another
   * writer's file; otherwise the folder's, joined so.
   */
  const trashForReload = (ours: Carried | null, written: () => Carried = () => new FilesCarry(s.db, new Map())): string => {
    const found = readTrashFile(s.folder)
    const record = trashRecord(s.db)
    const own = () => renderTrash(s.db, ours ?? written())
    if (ours !== null && trashFileStands(record, found)) {
      trashTaken = null
      return own().text
    }
    // The folder's file, or this Mac's entries joined to it: the reload
    // takes it in, and its landing records it (`trashTaken`).
    trashTaken = found.kind === 'text' ? found.sha256 : null
    return trashToLoad(found, record, own)
  }

  /**
   * The trash file's text the index holds: the folder's, when it is the one
   * this Mac last wrote, or a render of the index's.
   */
  s.heldTrash = (written: () => Carried = () => new FilesCarry(s.db, new Map())): string => {
    const found = readTrashFile(s.folder)
    if (found.kind === 'text' && trashFileStands(trashRecord(s.db), found)) return found.text
    return renderTrash(s.db, written()).text
  }

  /** What Aleph last wrote to the files, as the one text a load reads. */
  s.lastText = (): string => joinFolder(s.last.readAll(readOrgFileRecords(s.db).keys())).text

  /**
   * The e2e harness's check (`ALEPH_VERIFY_RELOAD`): after a reload by
   * heading and its save, a fresh index of the files holds what the session's
   * does. A difference is written down where it can be found.
   */
  const verifyReload = () => {
    const scratch = join(s.dir, 'reload-check')
    try {
      rmSync(scratch, { recursive: true, force: true })
      const fresh = openDatabase(scratch)
      try {
        const found = readTrashFile(s.folder)
        const files = readOrgTexts(s.folder, [...listWholeFolder(s.folder).keys()].filter(namedByLayout))
        // A file gone from the folder keeps its rows (#2019): Aleph's copy stands for it.
        for (const [path, text] of s.last.readAll(s.gone.keys())) files.set(path, text)
        loadFiles(fresh, joinFolder(files).text, { zone: readIndexZone(s.db), trash: found.kind === 'text' ? found.text : '' })
        const ours = renderWorkspace(s.db)
        const theirs = renderWorkspace(fresh)
        const oursTrash = renderTrash(s.db, ours.written).text
        const theirsTrash = renderTrash(fresh, theirs.written).text
        if (ours.text !== theirs.text || oursTrash !== theirsTrash) {
          const a = ours.text.split('\n')
          const b = theirs.text.split('\n')
          const at = a.findIndex((line, i) => line !== b[i])
          const report =
            `${nowDate().toISOString()} a reload by heading differs from a load of the files` +
            (at === -1
              ? ' in the trash\n'
              : ` at line ${at + 1}\n  reloaded: ${a.slice(Math.max(0, at - 2), at + 3).join('\n            ')}\n  loaded:   ${b.slice(Math.max(0, at - 2), at + 3).join('\n            ')}\n`)
          console.error(`[org] ${report}`)
          appendFileSync(join(s.dir, 'reload-divergence.log'), report)
        }
      } finally {
        fresh.close()
      }
    } catch (err) {
      console.error('[org] the reload check failed:', err)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }

  /**
   * A save, or the reload that takes its edit when the file changed
   * outside Aleph; landed on return unless `wait` is false, the debounced
   * save's, whose bytes may go through the thread pool. The debounced
   * save's reload runs as the watch's does (EA15b part 4b, E59): one that
   * writes `LONG_ROWS` headings or more goes through the write line in
   * slices, and its landing arms the save that takes the edit this one
   * was for (`landReload`). `listing`: the folder as its caller listed it.
   */
  s.saveOrMerge = (wait = true, listing?: FolderListing) => {
    const result = wait ? s.reloadFromFile(false) : s.reloadFiles(false, listing, false)
    if (result instanceof Promise) {
      void result.then(
        (did) => {
          // A file that changed again before a try read it: the save is asked for again.
          if (did === 'wait') s.requestOrgSync()
        },
        (err: unknown) => {
          console.error('[org] the reload from the file failed:', err)
        },
      )
      return
    }
    if (result === 'unchanged') {
      if (s.dirty && !s.stopped) s.save('aleph', wait)
      return
    }
    // A write still in progress: the save tries again after it.
    if (result === 'wait') s.requestOrgSync()
  }
}
