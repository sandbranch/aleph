// The first open, run as a job (EA15b part 8a, docs/plans/ea15-the-budgets.md):
// a workspace whose index can only be rebuilt (`rebuildNeeded`) is built here,
// in the jobs process, while the session answers the window. The job reads
// everything from the disk itself — the org files, the old index (read-only,
// for what a load can't rebuild), History's bundles, the device files for
// what the role allows — and runs the same open the session would
// (`openWorkspaceIndex`), History's record of the files as found included.
// The session then opens the result through its normal path, which finds a
// kept index.

import { mkdirSync } from 'node:fs'
import type { OpeningProgress } from '@aleph/shared'
import { deviceIdentity } from './document/device.js'
import { WorkspaceDocument, documentSeeded } from './document/document.js'
import { DocumentFolder } from './document/folder.js'
import type { Dropped } from './document/triggers.js'
import { WriterRole, type RoleHooks } from './document/role.js'
import { WorkspaceHistory, historyBundleDir } from './history/workspace-history.js'
import { holdWorkspaceFiles, openWorkspaceIndex, writeWorkspaceFiles, type LaunchPath } from './open-workspace.js'
import { loadFiles } from './org-sync/load-files.js'
import { LOAD_STAMP } from './org-sync/load-version.js'
import { readOrgFileRecords } from './org-file-state.js'
import { LastWritten, lastWrittenDir } from './workspace-folder.js'
import { now } from '@aleph/shared/clock'

/** How long the job's rebuild waits for iCloud to download the files it keeps online only (#1363): the two minutes the open gives a base arriving (`base-wait.ts`). */
const CLOUD_WAIT_MS = 120_000

/** The open to run: the workspace, and what the session knows that the disk doesn't. */
export interface OpenJob {
  kind: 'open'
  /** The workspace's index folder in app data. */
  dir: string
  /** The workspace folder. */
  folder: string
  /** The home zone the files' times read in. */
  zone: string
  /** This build (`buildStamp`), which History names in each version. */
  build: string
  /** The bundled git; null keeps no history, as in the session. */
  gitPath: string | null
  /** Build the index again whatever the record says (Rebuild Index). */
  rebuild: boolean
}

/** What the job's open found, for the session's continuation. */
export interface OpenedByJob {
  path: LaunchPath
  ms: number
  /** The files the layout doesn't name, which the load left out. */
  leftOut: string[]
  /** The rebuild replaced an index that held files back (EA13b). */
  heldBack: boolean
  /**
   * The job did the document's heavy work — a join of the base and the logs,
   * or the whole document read into a rebuilt index (EA15b part 8b) — and
   * wrote what it changed to the files, so the session's own document open
   * finds nothing left.
   */
  documentDone: boolean
  /** What the rebuild built the index without, of what the old one left out of the files (#2016): the session names it for the record. */
  dropped?: Dropped
}

/**
 * A wait as the load starts, ms, which the tests set to see the opening card
 * at its lengths (EA15d, `e2e/opening-card.spec.ts`), as
 * `ALEPH_SLICE_PAUSE_MS` slows a large write.
 */
function testPause(): void {
  const ms = Number(process.env.ALEPH_OPEN_PAUSE_MS ?? '')
  if (Number.isFinite(ms) && ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** The role's hooks never run here: the job holds no tenure and never ticks. */
const NO_ROLE: RoleHooks = {
  flush: () => {},
  handOver: () => 'done',
  kept: () => {},
  ready: () => true,
  took: () => {},
  left: () => {},
  heard: () => ({}),
  held: () => null,
  lineage: () => null,
  baseLineage: () => null,
  base: () => null,
  rejoined: () => ({}),
}

/**
 * The open, run. `progress` hears each phase as it starts, with no count:
 * each phase's time goes to passes over the whole workspace (the load's
 * inserts, kept graph and repairs; the join's comparison of every node; the
 * write's render of every file), and a count of the files read or the
 * changes taken in would race to its end in the first moments and stand
 * there (EA15d, measured at 25,000 blocks; the plan's Built section).
 */
export function runOpenJob(job: OpenJob, progress: (p: OpeningProgress) => void): OpenedByJob {
  mkdirSync(job.dir, { recursive: true })
  // What the role allows, read from the device files through the same rules
  // as the session's open; the job writes nothing of the role's.
  const identity = deviceIdentity(job.dir)
  const role = new WriterRole(new DocumentFolder(job.folder, identity.id), identity.name, NO_ROLE)
  const anotherWrites = role.anotherWrites()
  progress({ phase: 'history' })
  // The job owns history.git until the handover: its bundles read in, the
  // files as found recorded, and the open's write caught up, exactly as the
  // session's open does. The session's own history opens after, finds the
  // bundles read and HEAD current, and goes on from there.
  const history =
    job.gitPath === null
      ? null
      : WorkspaceHistory.open({
          gitPath: job.gitPath,
          dir: job.dir,
          build: job.build,
          bundles: historyBundleDir(job.folder),
          zone: job.zone,
          writes: () => !anotherWrites,
        })
  try {
    progress({ phase: 'load' })
    testPause()
    const opened = openWorkspaceIndex(job.dir, job.folder, {
      load: (db, content, trash, behind) => { loadFiles(db, content, { zone: job.zone, trash, behind }) },
      loadVersion: LOAD_STAMP,
      zone: job.zone,
      rebuild: job.rebuild,
      cloudWaitMs: CLOUD_WAIT_MS,
      ...(history === null ? {} : { history }),
      named: role.openNamed(anotherWrites),
    })
    if (!opened.ok) {
      throw opened.error instanceof Error ? opened.error : new Error(String(opened.error))
    }
    // The document's heavy work, here too (part 8b): a computer whose
    // document isn't seeded joins it from the base and the logs, and a
    // rebuilt index that may lack this computer's edits takes them back
    // (`intoIndex`). The seed of a first computer and a whole re-read stay
    // with the session, which runs them in ticks. The join's writes reach
    // the files as the session's save would take them, or are held back for
    // the computer that writes them, and the document's log and record
    // follow, so the session's own document open finds nothing left.
    let documentDone = false
    const intoIndex = opened.path === 'rebuilt' && (anotherWrites || opened.heldBack === true)
    {
      const seeded = documentSeeded(job.dir)
      const probe = new DocumentFolder(job.folder, identity.id)
      const whole = probe.latestBase()
      // A log past the base kept online only is waited for first (#1392, `base-wait.ts`): the join would show older text.
      const base = whole !== null && probe.logsAwayPast(whole).length === 0 ? whole : null
      if ((!seeded && base !== null) || (seeded && intoIndex)) {
        // Constructed only when it will open: a close without an open would
        // flush triggers that were never installed.
        const document = new WorkspaceDocument(opened.db, {
          dir: job.dir,
          folder: job.folder,
          zone: job.zone,
          later: fn => { fn() },
          writes: () => !anotherWrites,
        })
        try {
          progress({ phase: 'join' })
          document.open({ intoIndex })
          progress({ phase: 'write' })
          const onDisk = new Map([...readOrgFileRecords(opened.db)].map(([path, r]) => [path, { blob: r.blob }]))
          if (anotherWrites) holdWorkspaceFiles(opened.db, job.folder, job.dir, LOAD_STAMP, now(), onDisk)
          else writeWorkspaceFiles(opened.db, job.folder, job.dir, LOAD_STAMP, now(), onDisk, false, undefined, false, opened.unread)
          // The log takes what the join left it, and the document has seen
          // the files the index now projects.
          document.saved()
          documentDone = true
        } finally {
          document.close()
        }
      }
    }
    // What the open and the join wrote is a version of its own, after the
    // files as found.
    const last = new LastWritten(lastWrittenDir(job.dir))
    history?.catchUp(new Map([...readOrgFileRecords(opened.db)].map(([path, r]) => [path, r.blob])), path => last.fileOf(path))
    const { path, ms, leftOut, heldBack, dropped } = opened
    opened.db.close()
    return { path, ms, leftOut, heldBack: heldBack === true, documentDone, ...(dropped === undefined ? {} : { dropped }) }
  } finally {
    history?.close()
  }
}
