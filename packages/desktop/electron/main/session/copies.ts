// The folder's copies of what no file holds, the trash file, the watch on what the trash holds,
// and the phone's snapshot.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import type { Database } from 'better-sqlite3'
import { SnapshotWriter, type SnapshotSession } from '../org-sync/snapshot.js'
import { PlacesCopy } from '../graph-places.js'
import { workspaceSettings } from '../workspace-settings.js'
import { keptSiteIcons } from '../site-icons.js'
import { keptLinkPreviews } from '../link-previews-kept.js'
import { WorkspaceCopies } from '../workspace-files.js'
import { TrashFile } from '../workspace-trash.js'
import { keptTrashPath } from '../trash-kept.js'
import { TrashHeldWatch } from '../services/trash-held.js'
import { snapshotLists, snapshotListsNow } from '../services/formula-snapshot-reads.js'
import type { FormulaKeeper } from '../services/formula-kept.js'
import { type SessionOpen } from './context.js'

/** What the phone's snapshot reads of the formulas' keeper; the phone's fixtures (`snapshot.test.ts`) read it so too. */
export function snapshotFormulaReads(formulas: FormulaKeeper): Pick<SnapshotSession, 'formulas' | 'inline' | 'lists' | 'listsNow'> {
  return {
    // Each formula's result as the keeper holds it (FX2): one still pending is written without.
    formulas: (ids) => formulas.snapshotOf(ids),
    // And each formula in a sentence, worked out when the snapshot asks (FX5).
    inline: (ctx, ids) => formulas.inlineSnapshotOf(ctx, ids),
    // And the first items of each formula whose value is a list, a long list worked out again for it (FX6).
    lists: (ctx, ids, stop) => snapshotLists(formulas, ctx, ids, stop),
    listsNow: (ctx, ids) => snapshotListsNow(formulas, ctx, ids),
  }
}

export function installCopies(s: SessionOpen): void {
  // And heard for the folder's copies (V2): positions and widths a second
  // after their last change. The trash file follows each save (EA4).
  // The computer that writes the files writes them, naming each (EA13c).
  s.copiesRole = {
    writes: () => s.role.writing,
    named: (name: string, hash: string) => s.role.namedCopy(name, hash),
    wrote: (name: string, hash: string) => {
      s.role.wroteCopy(name, hash)
    },
    wroteAll: (copies: ReadonlyArray<readonly [string, string]>) => {
      s.role.wroteCopies(copies)
    },
    // Writing a copy records it in the index: it waits for a large write's end (EA15b part 3).
    paused: () => s.writing,
  }
  // And the Graph's places, in 64 files, their texts made on a thread (EA14d, part 5).
  s.placesOf = (on: Database) => (heard: () => void) => new PlacesCopy(on, s.folder, s.placesTexts, heard, s.copiesRole)
  installBesideIndex(s)
  // The phone's snapshot of the graph (M2, docs/plans/m2-snapshot-and-captures.md),
  // written into `.aleph/` once the saves settle, and at quit. It reads the
  // index and the writer open now, which a reload replaces, at each call.
  s.snapshots = new SnapshotWriter({
    folder: s.folder,
    // The computer that writes the files writes it (EA13b).
    ctx: () => (s.stopped || !s.db.open || !s.role.writing ? null : (s.current?.ctx ?? null)),
    builds: () => s.snapshotBuilds,
    pending: () => s.dirty || s.timer !== null || s.flight !== null || s.saveOwed || s.taking || s.writing,
    // The sites' icons and the cards' pages, as app data keeps them, read once a snapshot (backlog #1772).
    web: () => ({ siteIcons: keptSiteIcons(s.appDataDir, workspaceSettings(s.folder).previews), linkPreviews: keptLinkPreviews(s.appDataDir) }),
    // Each formula's result, the sentences' formulas and the formulas' lists, from the keeper.
    ...snapshotFormulaReads(s.formulas),
  })
}

/**
 * What lives beside the index open now, new with each index: the folder's
 * copies (V2), the trash file and the watch on what the trash holds (EA4).
 */
export function installBesideIndex(s: SessionOpen): void {
  s.copies = new WorkspaceCopies(s.db, s.folder, s.copiesRole, s.placesOf(s.db))
  s.copies.install()
  // The trash file, from its last render that the last session's close kept, when it is this index's (#1988).
  s.trashFile = new TrashFile(s.db, s.folder, keptTrashPath(s.dir))
  // And the rows the trash holds follow its entries (EA4).
  s.trashHeld = new TrashHeldWatch(s.db)
  s.trashHeld.install()
}
