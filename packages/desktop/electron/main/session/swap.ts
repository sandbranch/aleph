// The index let go and taken (a reload's rebuild), and the rebuild behind the window swapped
// in (EA11).
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import type { Database } from 'better-sqlite3'
import { auditScope } from '../audit.js'
import { DB_FILENAME, openDatabase, removeIndex } from '../db/index.js'
import { loadBroadcast } from '../org-sync/load-files.js'
import { behindNote } from '../services/labels-behind.js'
import { reloadByHeading } from '../org-sync/reload-plan.js'
import type { WorkspaceTexts } from '../org-sync/reload-types.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { sendEverything, setChangeSource } from '../ipc/graph-changed.js'
import { ChangeSets } from '../change-sets.js'
import { carryLocalState, replaceIndex } from '../open-workspace.js'
import { droppedBy, heldBy, idsIn } from '../local-state.js'
import type { Dropped } from '../document/triggers.js'
import { LOAD_STAMP } from '../org-sync/load-version.js'
import { holdsBack, readIndexZone, readOrgFileRecords, readOrgFileState, recordOrgFiles } from '../org-file-state.js'
import { ORG_FLUSH_DEBOUNCE_MS, type SessionOpen } from './context.js'
import { installBesideIndex } from './copies.js'
import { nameRebuilt } from './document.js'

/** How long the swap of an index built behind the window waits before it asks again whether a large write has ended (EA15b part 3). */
const SWAP_RETRY_MS = 100

export function installSwap(s: SessionOpen): void {
  /** Let go of the index: its timers, triggers, copies' writes and connection. */
  s.releaseIndex = () => {
    try {
      s.settle()
    } catch (err) {
      console.error('[org] a save could not land before the index was let go:', err)
    }
    s.cancel()
    // The document takes what the old index's writes left it.
    s.document?.flush()
    s.writer.uninstall()
    s.changes.uninstall()
    s.trashHeld.uninstall()
    // Positions and widths still waiting reach their files.
    s.copies.close()
    s.db.close()
  }

  /**
   * Take `next` as the index: the session's triggers, keepers and copies on
   * it. `intoIndex`: built from files that may lack this computer's edits,
   * it takes them from the document (EA13b).
   */
  s.takeIndex = (next: Database, intoIndex = false) => {
    s.db = next
    // A take mid-apply when the index was rebuilt: its record stays for
    // the next open; nothing of it reaches this fresh index (part 8c).
    s.taking = false
    // Built again: the first save renders the folder whole.
    s.writer = new OrgWriter(s.db, 'the index was built again', s.renderedBase)
    s.writer.install()
    s.changes = new ChangeSets(s.db, s.changesLog)
    s.changes.install()
    setChangeSource(s.keeping(s.changes))
    s.clearKept()
    installBesideIndex(s)
    // The document reads the new index whole: it was built from the files.
    s.document?.reopened(s.db, intoIndex)
    if (s.current !== null) s.current.ctx = { ...s.current.ctx, db: s.db }
    // The rows' text its load left to build follows once the writes pause (docs/plans/built-text.md, D9).
    s.armBuilds(ORG_FLUSH_DEBOUNCE_MS)
  }

  /**
   * Another version of the load built the index (EA11, §2): it serves, and
   * a worker builds a fresh one from the files as they read now. Once it is
   * done, `swapBehind` brings it up to the files and swaps it in.
   */
  s.behind = null
  /** The swap of the index built behind the window, tried again after a large write (EA15b part 3). */
  s.swapTimer = null
  s.rebuildBehind = () => {
    if (s.startRebuild === undefined || s.stopped) return
    // The files keep a renamed node's old name in its holders until the
    // catch-up writes them: a load would read it as a label of your own (EA15b part 2c).
    if (s.writer.labelsBehind()) {
      s.rebuildOwed = true
      return
    }
    // A file held back since it couldn't be read: Aleph's copy of it lacks the edit the index holds (#1345).
    if (s.role.writing && s.held.size > 0) {
      s.rebuildOwed = true
      return
    }
    const files = { text: s.lastText(), trash: s.heldTrash(), zone: readIndexZone(s.db) }
    const started = performance.now()
    console.log(`[startup] the index was built by ${s.indexLoad}; building it again behind the window for ${LOAD_STAMP}`)
    const job = s.startRebuild({ dir: s.dir, name: `${DB_FILENAME}.behind`, ...files, behind: [...behindNote(s.db)] })
    s.behind = job
    void job.done.then((result) => {
      if (s.behind !== job) return
      s.behind = null
      if (s.stopped || s.indexLoad === LOAD_STAMP) {
        removeIndex(s.dir, `${DB_FILENAME}.behind`)
        return
      }
      if (!result.ok) {
        console.error('[org] the rebuild behind the window failed; the index serves as it is, and the next open tries again:', result.error)
        removeIndex(s.dir, `${DB_FILENAME}.behind`)
        return
      }
      auditScope('rebuild-behind', () => {
        swapBehind(files, started)
      })
    })
  }

  /**
   * The fresh index takes what the session wrote while it was built, by
   * heading, each place keeping the id the kept index gave it, and what a
   * load can't rebuild that changed meanwhile; then it takes the kept
   * one's place, and every window reads everything again.
   */
  const swapBehind = (files: WorkspaceTexts, started: number) => {
    const name = `${DB_FILENAME}.behind`
    // A take landing in ticks (part 8c): the built index would miss it.
    // It goes, and the next open rebuilds behind again.
    if (s.taking) {
      console.log('[org] the index built behind the window met a take landing; it goes, and the next open tries again')
      removeIndex(s.dir, name)
      return
    }
    // A large write of your own in slices (EA15b part 3), changed files
    // being read in the jobs process (part 4) or a reload in turns (part
    // 4b): the swap waits for its end.
    if (s.writing || s.reloading()) {
      s.swapTimer = setTimeout(() => {
        s.swapTimer = null
        if (!s.stopped && s.db.open)
          auditScope('rebuild-behind', () => {
            swapBehind(files, started)
          })
      }, SWAP_RETRY_MS)
      return
    }
    // What the session holds reaches the files first.
    s.settle()
    if (s.timer !== null) {
      clearTimeout(s.timer)
      s.timer = null
      s.saveOrMerge()
    } else if (s.dirty) {
      s.saveOrMerge()
    }
    if (s.stopped) {
      removeIndex(s.dir, name)
      return
    }
    const swapStart = performance.now()
    let fresh: Database
    try {
      fresh = openDatabase(s.dir, name)
    } catch (err) {
      console.error('[org] the index built behind the window would not open; the index serves as it is:', err)
      removeIndex(s.dir, name)
      return
    }
    let dropped: Dropped
    try {
      const liveId = s.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck()
      const caught = reloadByHeading(
        fresh,
        files,
        { text: s.lastText(), trash: s.heldTrash() },
        {
          syncTagTemplate: loadBroadcast,
          placementId: (blockId, parentId) => liveId.get(blockId, parentId) as string | undefined,
        },
      )
      if (!caught.ok) throw new Error(caught.reason)
      carryLocalState(fresh, s.db)
      // What the built index lacks of what the kept one holds goes from the record too (#2031): read while both are open, the session's own days carried first. An index still holding an edit the files lack names only what Aleph's last write held.
      dropped = droppedBy(fresh, heldBy(s.db), readOrgFileState(s.db)?.dirty === true ? idsIn(s.lastText()) : null)
      fresh.close()
    } catch (err) {
      try {
        fresh.close()
      } catch {
        // why: the index built behind the window is closed only to be removed below; the failure that led here is logged next, and the live index serves as it is.
      }
      console.error('[org] the index built behind the window could not catch up; the index serves as it is:', err)
      removeIndex(s.dir, name)
      return
    }
    // Built from what the folder's files hold: without the role, or with
    // files held back, they lack edits the document holds (EA13b).
    if (!swapIn(s, name, !s.role.writing || holdsBack(s.db), dropped)) return
    s.indexLoad = LOAD_STAMP
    // What the new load's passes changed reaches the files, and the record
    // names this load from here.
    saveAfterSwap(s)
    if (!s.versionWaits()) s.history?.commitPending()
    s.semantic?.reopened()
    s.searchRuns?.reopened()
    s.snapshotBuilds.reopened()
    s.placesTexts.reopened()
    s.startWatching()
    s.armMidnight()
    s.scheduleIdleCheck()
    console.log(
      `[org] the index built behind the window took over: ${Math.round(swapStart - started)} ms to build, ` +
        `${Math.round(performance.now() - swapStart)} ms to catch up and swap`,
    )
    sendEverything()
    s.snapshots.saved()
  }
}

/**
 * The index built behind the window takes the kept one's place: built from
 * what the folder's files hold, it lacks, without the role or with files held
 * back, edits the document holds (`intoIndex`, EA13b). What the kept index
 * held that the built one lacks goes from the record too, unless the document
 * is read into it (#2016, #2031). False when the built index would not open.
 */
function swapIn(s: SessionOpen, name: string, intoIndex: boolean, dropped: Dropped): boolean {
  s.releaseIndex()
  replaceIndex(s.dir, name)
  try {
    s.takeIndex(openDatabase(s.dir), intoIndex)
  } catch (err) {
    console.error('[org] the index failed to open after the swap; nothing more is written this session:', err)
    s.stopped = true
    return false
  }
  nameRebuilt(s, dropped, !intoIndex)
  return true
}

/**
 * The save after the swap, which lands at once and so asks the folder
 * nothing: a file changed outside Aleph since the swap's last read of the
 * folder, as long ago as its catch-up took, is read in by heading first, and
 * the merge saved (LR1, backlog #89). The record names the load first,
 * marked until a save lands, since this one may not: a computer that doesn't
 * write the files records none (#2063), and a write can fail (#2069). A
 * failure is logged and the swap goes on; the edit waits for the next save.
 */
function saveAfterSwap(s: SessionOpen): void {
  recordOrgFiles(s.db, new Map(), [], { asked: [], left: [] }, s.indexLoad, undefined, false)
  try {
    if (s.role.writing && s.outsideAmong([...readOrgFileRecords(s.db).keys()]) > 0) {
      s.dirty = true
      s.saveOrMerge()
    } else {
      s.save()
    }
  } catch (err) {
    console.error('[org] the save after the swap failed; its edits are the next save’s:', err)
  }
}
