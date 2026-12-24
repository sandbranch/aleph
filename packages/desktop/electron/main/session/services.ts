// What an open starts on its index: the semantic index and the threads, the activity log, the
// writer, the change sets and the kept graph.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { join } from 'node:path'
import { DB_FILENAME } from '../db/index.js'
import { OrgWriter, labelsBehind } from '../org-sync/org-writer.js'
import { buildsOwed } from '../services/built-settle.js'
import type { Database } from 'better-sqlite3'
import { snapshotsHere } from '../org-sync/snapshot-builds.js'
import { placesHere } from '../graph-places.js'
import { keepGraph, settleGraph, takeGraphDelta } from '../services/graph-kept.js'
import { sendMeaning, sendSearchResults } from '../ipc/graph-changed.js'
import { ChangeSets } from '../change-sets.js'
import { applyLibraryView } from '../services/views.js'
import { settleCalendarTags } from '../services/calendar-tags.js'
import { settingsFromIndex } from '../workspace-settings.js'
import { LOAD_STAMP } from '../org-sync/load-version.js'
import { openActivityLog } from '../services/activity-log.js'
import { type SessionOpen, recordedBlobs } from './context.js'
import { now } from '@aleph/shared/clock'

/**
 * How often the history's copy in the workspace folder is brought up to
 * date, besides at a switch and at quit (V2,
 * docs/plans/v2-self-contained-workspace.md).
 */
const HISTORY_BUNDLE_MS = 30 * 60_000

/** Whether History's first version waits at the open: a rename's holders behind, or rows' text left to build. */
const versionWaitsAtOpen = (db: Database): boolean => labelsBehind(db) || buildsOwed(db)

export function installServices(s: SessionOpen): void {
  s.db = s.opened.db
  // The Library's view, which no file holds, from the settings (EA12c),
  // which the index keeps since EA13c.
  applyLibraryView(s.db, settingsFromIndex(s.db).library, now())
  // The tag each Calendar level gives its nodes, from the same settings
  // (`services/calendar-tags.ts`): an index kept across a launch holds them
  // already, and a settings file edited while Aleph was closed moves them here.
  settleCalendarTags(s.db)
  /**
   * The load's version that built the index, which every save records: this
   * build's, or another until the rebuild behind the window swaps (EA11).
   */
  s.indexLoad = s.opened.builtBy ?? LOAD_STAMP
  /** The files the saves and reloads wrote since the idle check last ran: the ones it renders (EA12a). */
  s.savedSince = new Set<string>()
  /**
   * The files a reload found changed outside Aleph whose copies are the
   * files as found, until a save renders them (EA15b part 4, E50): one
   * whose render is the text found is the writer's render again (`landSave`).
   */
  s.foundOutside = new Set<string>()
  /** The trash file as the last save rendered it: a new render asks again about every block it holds (EA12b). */
  s.lastTrash = null
  // What the open wrote (a rebuild's rewrite, a recovery) is a version
  // of its own, after the files as found. A rename's holders an earlier
  // session left behind wait for their catch-up first (EA15b part 2c), and
  // rows' text left to build for their steps (docs/plans/built-text.md, D9).
  /** History's next version takes every file the index records, once a rename's holders are written and the rows built (`caughtUp`). */
  s.historyOwed = versionWaitsAtOpen(s.db)
  if (!s.historyOwed) s.history?.catchUp(recordedBlobs(s.db), (path) => s.last.fileOf(path))
  // The folder's copy of the history is written every half hour, and at
  // the switch or the quit that closes it.
  s.history?.bundleEvery(HISTORY_BUNDLE_MS)
  // Vectors beside the index, in a file no rebuild touches
  // (docs/plans/s2-semantic-index.md); an index built again has each checked (EA9).
  s.semantic =
    s.startSemantic?.({
      indexPath: join(s.dir, DB_FILENAME),
      vectorsPath: join(s.dir, 'vectors.db'),
      // A reload by heading at the open told it nothing: each is checked.
      // The jobs process building the index counts as a rebuild (part 8a).
      rebuilt: s.opened.path === 'rebuilt' || s.opened.path === 'reloaded' || s.builtByJob !== null,
      // A pass's end names the Related lists and the search nodes by
      // meaning it could have changed, with the index's status (EA9).
      onPassed: (related, queries) => {
        if (s.current === null) return
        sendMeaning(related)
        const nodes = s.searches.byMeaning(queries)
        if (nodes.length === 0) return
        s.snapshots.searchesChanged(nodes)
        sendSearchResults(nodes)
      },
    }) ?? null
  // And the thread a search query runs whole on (EA8).
  s.searchRuns = s.startSearchRuns?.(join(s.dir, DB_FILENAME)) ?? null
  // And the thread the phone's snapshot is built on (EA12b).
  const liveDb = () => (s.stopped || !s.db.open ? null : s.db)
  s.snapshotBuilds = s.startSnapshots?.(join(s.dir, DB_FILENAME), s.folder, liveDb) ?? snapshotsHere(s.folder, liveDb)
  s.placesTexts = s.startPlaces?.(join(s.dir, DB_FILENAME), liveDb) ?? placesHere(liveDb)
  // The activity log, in a file of its own beside them.
  s.activity = null
  if (s.preferences !== undefined) {
    try {
      s.activity = openActivityLog(s.dir, { preferences: s.preferences })
    } catch (err) {
      console.error('[activity] the log failed to open; nothing is recorded:', err)
    }
  }
  // From here every write the session makes is recorded for the writer:
  // the open's own writes are in the file already. A file it doesn't hold
  // starts from the text its last save wrote (EA15b).
  s.renderedBase = (path: string) => s.last.rendered(path)
  s.writer = new OrgWriter(s.db, null, s.renderedBase)
  s.writer.install()
  // And for the windows, which hear what each write changed (EA6). Every
  // change set is held against a diff of the tables with the e2e
  // harness's ALEPH_VERIFY_CHANGES.
  s.verifying = process.env['ALEPH_VERIFY_CHANGES'] === '1'
  s.changesLog = s.verifying ? join(s.dir, 'change-set-misses.log') : null
  s.changes = new ChangeSets(s.db, s.changesLog)
  s.changes.install()
  // The kept graph settled as the session opens (EA14b): an index made
  // before it builds it here, where a keystroke would have. Unless the
  // Graph is off on this computer (Settings › Features).
  keepGraph(s.db, s.preferences?.get().features.graph ?? true)
  settleGraph(s.db)
  takeGraphDelta(s.db)
}
