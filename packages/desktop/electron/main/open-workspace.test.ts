// Opening a workspace: each row of the launch table in
// docs/plans/p1-index-outlives-launch.md, At launch; each row of the rules
// for the folder's copies in docs/plans/v2-self-contained-workspace.md; and
// each of the trash file's (docs/plans/ea4-trash-from-the-index.md).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { DB_FILENAME, INDEX_VERSION, openDatabase } from './db/index.js'
import { formatOrgTimestamp } from '@aleph/org'
import { DEFAULT_WORKSPACE_SETTINGS, LIBRARY_BLOCK_ID, hostTimeZone, present } from '@aleph/shared'
import { loadWorkspace } from './org-sync/load.js'
import { blobId, markIndexDirty, readOrgFileRecords, readOrgFileState, recordIndexZone } from './org-file-state.js'
import { keptIndexZone, openWorkspaceIndex, writeWorkspaceFiles, type OpenOptions } from './open-workspace.js'
import { reloadByHeading } from './org-sync/reload-plan.js'
import type { Ctx } from './services/context.js'
import { getOrCreateDate } from './services/calendar-dates.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { trashBlock } from './services/trash.js'
import { WorkspaceCopies } from './workspace-files.js'
import { settingsFromIndex, writeSettingsToIndex } from './workspace-settings.js'
import { PlacesCopy, placesFile, placesHere } from './graph-places.js'
import { placeGroup } from '@aleph/shared'
import { readFolderText, writeFolderText } from './org-sync/test-support.js'
import { LastWritten, lastWrittenDir, type FolderChanges, type FolderTexts } from './workspace-folder.js'
import { LABELS_NOTE_FILE, renderLabelsNote, writeLabelsNote } from './labels-note.js'
import { holderLabels } from '../../test-support/org-text.js'
import { readEverything, refuseList, refuseReads } from '../../test-support/unreadable-files.js'
import { downloadReads, forgetDataless, isMadeDataless, makeDataless } from '../../test-support/dataless-files.js'
import { askCloudForFile, downloadByReading, isOnlineOnly } from './platform.js'

// A file the open can't read, for any user (MD2, docs/test-audit.md), and one whose bytes are online only (#1399).
vi.mock('node:fs', async (original) =>
  (await import('../../test-support/dataless-files.js')).withDataless(
    (await import('../../test-support/unreadable-files.js')).withUnreadable(await original<typeof import('node:fs')>()),
  ),
)

// No test can reach iCloud (#1363) or another sync service (#1399): a case brings an evicted file back itself.
vi.mock('./platform.js', async (original) => ({
  ...(await original<typeof import('./platform.js')>()),
  askCloudForFile: vi.fn(),
  isOnlineOnly: vi.fn(),
  downloadByReading: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(isOnlineOnly).mockImplementation(isMadeDataless)
})

afterEach(() => {
  readEverything()
  forgetDataless()
  vi.mocked(askCloudForFile).mockReset()
  vi.mocked(isOnlineOnly).mockReset()
  vi.mocked(downloadByReading).mockReset()
})

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
// Two rows to trash, and one another Mac trashed, in the order their ids sort.
const ROW_A = 'b1000000-0000-4000-a000-000000000001'
const ROW_B = 'b2000000-0000-4000-a000-000000000002'
const OTHER = 'b3000000-0000-4000-a000-000000000003'
// A block nothing holds.
const GONE = 'b4000000-0000-4000-a000-000000000004'
// A row the Graph draws: tagged (EA14d, part 5).
const DRAWN = 'b5000000-0000-4000-a000-000000000005'
// Whole minutes: the trash file keeps when each went to the minute (EA4).
const MINUTE = 60_000
const ORG = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: [2026-09-29 Tue 09:00]
:END:
** Home
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000008
:CREATED: [2026-09-29 Tue 09:00]
:END:
*** A note worth keeping
:PROPERTIES:
:ID: ${NOTE}
:CREATED: [2026-09-29 Tue 09:00]
:END:
*** Row A
:PROPERTIES:
:ID: ${ROW_A}
:CREATED: [2026-09-29 Tue 09:00]
:END:
*** Row B
:PROPERTIES:
:ID: ${ROW_B}
:CREATED: [2026-09-29 Tue 09:00]
:END:
*** A row the Graph draws :t:
:PROPERTIES:
:ID: ${DRAWN}
:CREATED: [2026-09-29 Tue 09:00]
:END:
`

/**
 * A workspace folder written from ORG, and its index's folder: `org` is its
 * home.org, where the rows live (EA12a).
 */
function withDirs<T>(fn: (dir: string, org: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'aleph-open-workspace-'))
  try {
    writeFolderText(join(root, 'workspace'), ORG)
    return fn(join(root, 'index'), join(root, 'workspace', 'home.org'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** Counts the loads, so a case can say whether the open ran one. */
function options(extra: Partial<OpenOptions> = {}): OpenOptions & { loads: () => number } {
  let loads = 0
  return {
    load: (db, content, trash) => {
      loads += 1
      loadWorkspace(db, content, { trash })
    },
    loadVersion: 'load:1',
    zone: hostTimeZone(),
    loads: () => loads,
    ...extra,
  }
}

function open(dir: string, org: string, opts: OpenOptions): { db: Database; path: string } {
  const opened = openWorkspaceIndex(dir, dirname(org), opts)
  if (!opened.ok) throw opened.error
  return opened
}

const contentOf = (db: Database, id: string) =>
  db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined

/** A service context whose writes mark the index, as the session's does. */
const marking = (db: Database): Ctx => ({ db, requestOrgSync: () => { markIndexDirty(db) } })

/** The folder's copy `name`, as JSON. */
const copyOf = (org: string, name: string) =>
  JSON.parse(readFileSync(join(dirname(org), '.aleph', name), 'utf8')) as Record<string, unknown>
/** `value` as the folder's copy `name`, written by another Mac. */
const putCopy = (org: string, name: string, value: unknown) => {
  mkdirSync(join(dirname(org), '.aleph'), { recursive: true })
  writeFileSync(join(dirname(org), '.aleph', name), `${JSON.stringify(value)}\n`)
}
/** The files a session's save and quit write: the org files, the trash file first, and the copies, the Graph's places' groups with them. */
const save = (db: Database, org: string, now?: number) => {
  writeWorkspaceFiles(db, dirname(org), indexOf(org), 'load:1', now ?? Date.now(), readOrgFileRecords(db), false)
  const copies = new WorkspaceCopies(db, dirname(org), undefined, heard => new PlacesCopy(db, dirname(org), placesHere(() => db), heard))
  copies.install()
  copies.flushLayout(now)
  copies.close()
}
/** The Graph's places' group file `id` is written in (EA14d, part 5). */
const placesOf = (id: string) => placesFile(placeGroup(id))
/** `places` as the groups' files, written by another Mac: each id in its group's file. */
const putPlaces = (org: string, places: Record<string, [number, number]>) => {
  const byGroup = new Map<string, Record<string, [number, number]>>()
  for (const [id, xy] of Object.entries(places)) byGroup.set(placesOf(id), { ...byGroup.get(placesOf(id)), [id]: xy })
  for (const [name, value] of byGroup) {
    mkdirSync(join(dirname(org), '.aleph', 'graph-places'), { recursive: true })
    writeFileSync(join(dirname(org), '.aleph', name), `${JSON.stringify(value)}\n`)
  }
}
/** The index folder beside the workspace `org` lives in. */
const indexOf = (org: string) => join(dirname(dirname(org)), 'index')
/** What a load of the folder reads: its files joined. */
const text = (org: string) => readFolderText(dirname(org))
/** A history that notes each version asked of it, its writer and its texts. */
const noting = (into: (writer: string, text: string) => void): NonNullable<OpenOptions['history']> => ({
  record: (changes: FolderChanges, writer) => { into(writer, [...changes.values()].join('')) },
  recordAll: (files: FolderTexts, writer) => { into(writer, [...files.values()].join('')) },
  catchUp: () => {},
})
/** `id` to the trash, as a session's delete puts it, gone at `at`. */
const trashIt = (db: Database, id: string, at: number) => {
  trashBlock(marking(db), id)
  db.prepare('UPDATE trash SET trashed_at = ? WHERE block_id = ?').run(at, id)
}
const trashOf = (db: Database) => db.prepare('SELECT block_id, trashed_at FROM trash ORDER BY block_id').all()
const trashFile = (org: string) => join(dirname(org), '.aleph', 'trash.org')
/** The folder's trash file, or null when it has none. */
const trashText = (org: string): string | null => (existsSync(trashFile(org)) ? readFileSync(trashFile(org), 'utf8') : null)
/** `text` as the folder's trash file, written by another Mac. */
const putTrash = (org: string, text: string) => {
  mkdirSync(join(dirname(org), '.aleph'), { recursive: true })
  writeFileSync(trashFile(org), text)
}
/** An entry of the trash file, as another Mac writes one: a row under Home, first there. */
const entry = (id: string, at: number, title: string) =>
  `* ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-09-29 Tue 09:00]\n:UPDATED: [2026-09-29 Tue 09:00]\n` +
  `:TRASHED: ${formatOrgTimestamp(at, hostTimeZone())}\n:TRASHED_FROM: [[id:${HOME}][Home]]\n:END:\n`
const positionsOf = (db: Database) => db.prepare('SELECT node_id, x, y FROM graph_node_positions ORDER BY node_id').all()
/** A drawn node's place: its own over its layout's. */
const drawnAt = (db: Database, id: string) =>
  db
    .prepare('SELECT COALESCE(p.x, l.x), COALESCE(p.y, l.y) FROM graph_nodes n LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot WHERE n.id = ?')
    .raw()
    .get(id)
const widthsOf = (db: Database) => db.prepare('SELECT block_id, path, width FROM asset_widths ORDER BY block_id, path').all()

describe('opening a workspace', () => {
  it('builds an index the first time, writes the file, and records it', () => {
    withDirs((dir, org) => {
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(opts.loads()).toBe(1)
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      expect(readOrgFileState(db)).toMatchObject({ dirty: false, loadVersion: 'load:1' })
      db.close()
    })
  })

  // EA15b part 2d: the rebuild's write renders every file from the index
  // the session opens, so its copies are the writer's render, and a first
  // save into a file starts from its copy where it rendered the file whole.
  it("a rebuild marks the copies it writes as the writer's render", () => {
    withDirs((dir, org) => {
      const { db, path } = open(dir, org, options())
      expect(path).toBe('rebuilt')
      const copies = new LastWritten(lastWrittenDir(dir))
      const paths = [...readOrgFileRecords(db).keys()]
      expect(paths.length).toBeGreaterThan(0)
      for (const p of paths) expect(copies.rendered(p), p).toBe(readFileSync(join(dirname(org), p), 'utf8'))
      db.close()
    })
  })

  // Case B (EA15b part 2d): a quit or a crash mid-catch-up leaves holders
  // whose lines still read the name their node had, and the note beside
  // them. A rebuild reads the note: those labels follow the node, the index
  // lists it as behind, and the open's write brings the lines up to date.
  // Without the note the same lines read as labels of your own.
  it("a rebuild reads the note of a rename's catch-up", () => {
    const NODE = 'c1000000-0000-4000-a000-000000000001'
    const ROWS = ['c2000000-0000-4000-a000-000000000002', 'c3000000-0000-4000-a000-000000000003']
    const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-09-29 Tue 09:00]\n${extra}:END:\n`
    const behindText =
      `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
      `** Home\n${drawer(HOME)}` +
      `*** New\n${drawer(NODE)}` +
      `*** Row one\n${drawer(present(ROWS[0]), `:fase: [[id:${NODE}][Old]]\n`)}` +
      `*** Row two\n${drawer(present(ROWS[1]), `:fase: [[id:${NODE}][Old]]\n`)}` +
      `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
      `*** fase\n${drawer('c4000000-0000-4000-a000-000000000004', ':TYPE: free\n')}`
    const root = mkdtempSync(join(tmpdir(), 'aleph-open-workspace-'))
    try {
      const openIn = (name: string, noted: boolean) => {
        const folder = join(root, name, 'workspace')
        writeFolderText(folder, behindText)
        if (noted) writeLabelsNote(folder, renderLabelsNote(new Map([[NODE, { name: 'New', was: ['Old'] }]])))
        const versions: string[] = []
        const opened = openWorkspaceIndex(
          join(root, name, 'index'),
          folder,
          options({
            load: (db, content, trash, behind) => { loadWorkspace(db, content, { trash, behind }) },
            history: noting(writer => versions.push(writer)),
          }),
        )
        if (!opened.ok) throw opened.error
        // Each holder's line for the node: a drawer's, as the files were found,
        // or a Properties outline's (docs/plans/fields-as-rows.md), its link.
        const lines = holderLabels(readFolderText(folder), 'fase', NODE).map(label => `[[id:${NODE}][${label}]]`)
        const labels = opened.db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().all(NODE)
        const listed = opened.db.prepare('SELECT id FROM labels_behind').pluck().all()
        const names = opened.db.prepare('SELECT name FROM labels_behind_names WHERE id = ?').pluck().all(NODE)
        const out = { path: opened.path, lines, labels, listed, names, versions, noted: existsSync(join(folder, '.aleph', LABELS_NOTE_FILE)) }
        opened.db.close()
        return out
      }
      expect(openIn('noted', true)).toEqual({
        path: 'rebuilt',
        // The open's write leaves both lines reading the node's name.
        lines: [`[[id:${NODE}][New]]`, `[[id:${NODE}][New]]`],
        labels: ['', ''],
        listed: [NODE],
        names: ['Old'],
        // The files as found, half caught up, are no version of their own.
        versions: [],
        // The note stays for the session, whose catch-up takes it away.
        noted: true,
      })
      expect(openIn('bare', false)).toEqual({
        path: 'rebuilt',
        lines: [`[[id:${NODE}][Old]]`, `[[id:${NODE}][Old]]`],
        labels: ['Old', 'Old'],
        listed: [],
        names: [],
        versions: ['aleph'],
        noted: false,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('opens the index as it was when the file is as Aleph wrote it', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      const before = text(org)
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('kept')
      expect(opts.loads()).toBe(0)
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      expect(text(org)).toBe(before)
      db.close()
    })
  })

  it('rebuilds from the file when it changed outside Aleph', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      writeFileSync(org, readFileSync(org, 'utf8').replace('A note worth keeping', 'Edited in Emacs'))
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(opts.loads()).toBe(1)
      expect(contentOf(db, NOTE)).toBe('Edited in Emacs')
      db.close()
    })
  })

  // EA11 (docs/plans/ea11-a-reload-that-takes-what-changed.md): by heading,
  // from what the kept index holds to the file, with no load.
  it('takes a file changed outside Aleph by heading, when it can', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      writeFileSync(org, readFileSync(org, 'utf8').replace('A note worth keeping', 'Edited in Emacs'))
      const opts = options({ reload: (db, before, after) => reloadByHeading(db, before, after) })
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('reloaded')
      expect(opts.loads()).toBe(0)
      expect(contentOf(db, NOTE)).toBe('Edited in Emacs')
      // And opens as it is after, the record naming the file.
      db.close()
      const again = options()
      const kept = open(dir, org, again)
      expect(kept.path).toBe('kept')
      expect(again.loads()).toBe(0)
      kept.db.close()
    })
  })

  it('builds the index again when Aleph stopped before its last write and the file changed', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      updateBlock(marking(first), NOTE, 'Typed a second before the crash', null)
      first.close()
      writeFileSync(org, readFileSync(org, 'utf8').replace('A note worth keeping', 'Edited in Emacs'))
      const opts = options({ reload: (db, before, after) => reloadByHeading(db, before, after) })
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(contentOf(db, NOTE)).toBe('Edited in Emacs')
      db.close()
    })
  })

  it('writes an edit the file lacks when Aleph stopped before its last write', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      updateBlock(marking(first), NOTE, 'Typed a second before the crash', null)
      first.close()
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('recovered')
      expect(opts.loads()).toBe(0)
      expect(text(org)).toContain('Typed a second before the crash')
      expect(readOrgFileState(db)?.dirty).toBe(false)
      // The file written is no save's render: its copy stays unmarked, and the others keep the rebuild's mark.
      const copies = new LastWritten(lastWrittenDir(dir))
      const wrote = [...readOrgFileRecords(db).keys()].filter(p => readFileSync(join(dirname(org), p), 'utf8').includes('Typed a second before the crash'))
      expect(wrote).toHaveLength(1)
      expect(copies.rendered(present(wrote[0]))).toBeNull()
      expect(copies.read(present(wrote[0]))).toContain('Typed a second before the crash')
      db.close()
    })
  })

  it('lets the file win when both changed, and keeps the index’s version in the history first', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      updateBlock(marking(first), NOTE, 'Typed a second before the crash', null)
      first.close()
      writeFileSync(org, readFileSync(org, 'utf8').replace('A note worth keeping', 'Edited in Emacs'))
      const recorded: Array<[string, string]> = []
      const { db, path } = open(dir, org, options({ history: noting((writer, t) => recorded.push([writer, t])) }))
      expect(path).toBe('rebuilt')
      expect(contentOf(db, NOTE)).toBe('Edited in Emacs')
      // Aleph's version, then the file as found: no question, nothing aside.
      expect(recorded.map(([writer]) => writer)).toEqual(['aleph', 'outside'])
      expect(present(recorded[0])[1]).toContain('Typed a second before the crash')
      expect(present(recorded[1])[1]).toContain('Edited in Emacs')
      expect(readdirSync(dir).filter(f => f.endsWith('.org'))).toEqual([])
      db.close()
    })
  })

  it('loads a file changed outside Aleph while it was closed, as an edit made outside', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      writeFileSync(org, readFileSync(org, 'utf8').replace('A note worth keeping', 'Edited in Emacs'))
      const recorded: string[] = []
      const { db, path } = open(dir, org, options({ history: noting(writer => recorded.push(writer)) }))
      expect(path).toBe('rebuilt')
      expect(recorded).toEqual(['outside'])
      expect(contentOf(db, NOTE)).toBe('Edited in Emacs')
      expect(readOrgFileRecords(db).get('home.org')?.blob).toBe(blobId(readFileSync(org, 'utf8')))
      db.close()
    })
  })

  it('loads the text it is given in place of the file’s, and writes the file only then', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      const merged = text(org).replace('A note worth keeping', 'Merged in Aleph')
      const { db, path } = open(dir, org, options({ rebuild: true, content: merged }))
      expect(path).toBe('rebuilt')
      expect(contentOf(db, NOTE)).toBe('Merged in Aleph')
      expect(text(org)).toContain('Merged in Aleph')
      db.close()
    })
  })

  it('rebuilds an index another version of the load built, after writing what it held', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      updateBlock(marking(first), NOTE, 'Typed a second before the crash', null)
      first.close()
      const opts = options({ loadVersion: 'load:2' })
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(opts.loads()).toBe(1)
      expect(contentOf(db, NOTE)).toBe('Typed a second before the crash')
      expect(readOrgFileState(db)?.loadVersion).toBe('load:2')
      db.close()
    })
  })

  // A rebuild runs at every load-version raise: its rows stay, and the open's write puts the file back (#2019, decision 11).
  it('a rebuild reads Aleph’s copy of a recorded file the folder lacks, and writes it back', () => {
    withDirs((dir, org) => {
      const PAGE = 'b6000000-0000-4000-a000-000000000006'
      const ROW = 'b7000000-0000-4000-a000-000000000007'
      const at = (id: string, created: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [${created}]\n:END:\n`
      writeFolderText(
        dirname(org),
        `${ORG}** Library\n${at(LIBRARY_BLOCK_ID, '2026-09-29 Tue 09:00')}*** A page of October\n${at(PAGE, '2026-10-05 Mon 09:00')}**** Buy oat milk\n${at(ROW, '2026-10-05 Mon 09:00')}`,
      )
      const month = join(dirname(org), 'library', '2026-10.org')
      expect(readFileSync(month, 'utf8')).toContain('Buy oat milk')
      open(dir, org, options()).db.close()
      rmSync(month)
      const { db, path } = open(dir, org, options({ rebuild: true }))
      expect(path).toBe('rebuilt')
      expect(contentOf(db, PAGE)).toBe('A page of October')
      expect(contentOf(db, ROW)).toBe('Buy oat milk')
      expect(existsSync(month) && readFileSync(month, 'utf8').includes('Buy oat milk')).toBe(true)
      db.close()
    })
  })

  it('rebuilds when asked, whatever the record says', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      const opts = options({ rebuild: true })
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(opts.loads()).toBe(1)
      db.close()
    })
  })

  it('drops a day the file leaves out, at a kept open and at a rebuild, and makes it again with its date’s id (#1350)', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      // A day visited and left empty, and one written on in the same month.
      const empty = getOrCreateDate(marking(first), 2026, 10, 23)
      const written = getOrCreateDate(marking(first), 2026, 10, 22)
      createBlock(marking(first), 'Lunch', null, written.dayId, 'a0')
      save(first, org)
      expect(text(org)).not.toContain('2026-10-23 Friday')
      first.close()

      // A launch: the open drops what the file leaves out, as a load of it would.
      const kept = open(dir, org, options())
      expect(kept.path).toBe('kept')
      expect(contentOf(kept.db, empty.dayId)).toBeUndefined()
      expect(contentOf(kept.db, written.dayId)).toBe('2026-10-22 Thursday')
      // The date visited again: the day comes back with its date's id.
      expect(getOrCreateDate(marking(kept.db), 2026, 10, 23)).toEqual(empty)
      save(kept.db, org)
      kept.db.close()

      // A rebuild from the files drops it too, and the written day keeps the file's id.
      const rebuilt = open(dir, org, options({ rebuild: true }))
      expect(rebuilt.path).toBe('rebuilt')
      expect(contentOf(rebuilt.db, empty.dayId)).toBeUndefined()
      expect(getOrCreateDate(marking(rebuilt.db), 2026, 10, 22)).toEqual(written)
      const days = rebuilt.db
        .prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position')
        .pluck()
        .all(empty.monthId)
      expect(days).toEqual(['2026-10-22 Thursday'])
      rebuilt.db.close()
    })
  })

  it('rebuilds an index with no record of the file', () => {
    withDirs((dir, org) => {
      const bare = openDatabase(dir)
      bare.close()
      const { db, path } = open(dir, org, options())
      expect(path).toBe('rebuilt')
      db.close()
    })
  })

  it('builds a corrupt index again from the file', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      writeFileSync(join(dir, DB_FILENAME), 'this is not a database, not any more')
      const { db, path } = open(dir, org, options())
      expect(path).toBe('rebuilt')
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      db.close()
    })
  })

  it('keeps the trash, positions and widths through a rebuild, and gives the folder their copies', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      trashIt(first, NOTE, MINUTE * 7)
      save(first, org)
      first.prepare('INSERT INTO graph_node_positions (node_id, x, y, updated_at) VALUES (?, 10, 20, 0)').run(NOTE)
      first.prepare("INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', 300, 0)").run(NOTE)
      first.close()
      const { db } = open(dir, org, options({ rebuild: true }))
      // The trashed row, with its rows, from the trash file (EA4).
      expect(trashOf(db)).toEqual([{ block_id: NOTE, trashed_at: MINUTE * 7 }])
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      expect(positionsOf(db)).toEqual([{ node_id: NOTE, x: 10, y: 20 }])
      expect(widthsOf(db)).toEqual([{ block_id: NOTE, path: 'assets/a.png', width: 300 }])
      // The trash file stays; the widths had no file yet: the open wrote it.
      // The places' groups are the session's to write (graph-places.test.ts).
      expect(trashText(org)).toContain(`:ID: ${NOTE}`)
      expect(copyOf(org, 'image-widths.json')).toEqual({ [NOTE]: { 'assets/a.png': 300 } })
      db.close()
    })
  })

  // The windows key rows, and their collapse state, by placement (LR1: a
  // reload is a rebuild, and the rows stay mounted through it).
  it('keeps each placement’s id through a rebuild', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      const ids = first.prepare('SELECT block_id, parent_id, id FROM placements ORDER BY block_id').all()
      first.close()
      const { db } = open(dir, org, options({ rebuild: true }))
      expect(db.prepare('SELECT block_id, parent_id, id FROM placements ORDER BY block_id').all()).toEqual(ids)
      db.close()
    })
  })

  it('rebuilds an index at another version, keeping its trash and graph positions', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      first.prepare('INSERT INTO graph_node_positions (node_id, x, y, updated_at) VALUES (?, 10, 20, 0)').run(NOTE)
      trashIt(first, ROW_A, MINUTE * 7)
      save(first, org)
      // As an index from before the baseline reads: its tables, version 0.
      first.pragma('user_version = 0')
      first.close()
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(opts.loads()).toBe(1)
      expect(db.pragma('user_version', { simple: true })).toBe(INDEX_VERSION)
      expect(positionsOf(db)).toEqual([{ node_id: NOTE, x: 10, y: 20 }])
      expect(trashOf(db)).toEqual([{ block_id: ROW_A, trashed_at: MINUTE * 7 }])
      expect(contentOf(db, ROW_A)).toBe('Row A')
      // And the folder has them, for an open with no index at all.
      expect(trashText(org)).toContain(`:ID: ${ROW_A}`)
      expect(copyOf(org, placesOf(NOTE))).toEqual({ [NOTE]: [10, 20] })
      db.close()
    })
  })

  it('keeps a trashed block with what hung under it, which the trash file holds (EA4)', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      const ctx = marking(first)
      first.prepare(
        "INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES ('child-1', 'Under the note', NULL, 0, 0)",
      ).run()
      first.prepare(
        "INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES ('pl-child-1', 'child-1', ?, 'a0', 0)",
      ).run(NOTE)
      trashBlock(ctx, NOTE)
      save(first, org)
      first.close()

      const { db, path } = open(dir, org, options())
      expect(path).toBe('kept')
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      expect(contentOf(db, 'child-1')).toBe('Under the note')
      // The note is the entry, and the row under it is held with it.
      expect(db.prepare('SELECT block_id, root_id FROM trash ORDER BY root_id IS NOT NULL').all()).toEqual([
        { block_id: NOTE, root_id: null },
        { block_id: 'child-1', root_id: NOTE },
      ])
      expect(db.prepare('SELECT COUNT(*) FROM org_unwritten').pluck().get()).toBe(0)
      expect(text(org)).not.toContain(NOTE)
      expect(trashText(org)).toContain(':ID: child-1')
      // A rebuild from the two files holds the same.
      const again = open(dir, org, options({ rebuild: true })).db
      expect(contentOf(again, 'child-1')).toBe('Under the note')
      again.close()
      db.close()
    })
  })

  it("stops, and leaves the file and the old index alone, when the file won't load", () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      const written = text(org)
      const opened = openWorkspaceIndex(dir, dirname(org), options({
        rebuild: true,
        load: () => {
          throw new Error('the parser tripped')
        },
      }))
      expect(opened.ok).toBe(false)
      expect(text(org)).toBe(written)
      expect(existsSync(join(dir, `${DB_FILENAME}.new`))).toBe(false)
      const { db, path } = open(dir, org, options())
      expect(path).toBe('kept')
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      db.close()
    })
  })

  // The home file there, and unreadable for any user, as MD2's mock gives it: the open stops with the read's own
  // failure. A folder that doesn't exist, the case's fixture until 2026-12-03, stopped it for any reason (MD9,
  // docs/test-audit.md).
  it('stops when the file itself can’t be read', () => {
    withDirs((dir, org) => {
      refuseReads(org)
      expect(openWorkspaceIndex(dir, dirname(org), options())).toMatchObject({ ok: false, error: { code: 'EACCES', path: org } })
    })
  })

  // #1345 (docs/plans/unread-files.md): a file the kept index records that won't read is unread, never gone. The
  // index keeps its rows, the open names it, and the file is left as it is.
  it('keeps the index’s rows of a recorded file it can’t read, and names it unread', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      const edited = readFileSync(org, 'utf8').replace('A note worth keeping', 'Edited in Emacs')
      writeFileSync(org, edited)
      refuseReads(org)
      const opened = openWorkspaceIndex(dir, dirname(org), options())
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('kept')
      expect(contentOf(opened.db, NOTE)).toBe('A note worth keeping')
      expect(opened.unread).toEqual(new Map([['home.org', 'EACCES']]))
      opened.db.close()
      readEverything()
      expect(readFileSync(org, 'utf8')).toBe(edited)
    })
  })

  it('refuses a rebuild while a place of the folder won’t list', () => {
    withDirs((dir, org) => {
      mkdirSync(join(dirname(org), 'calendar'))
      refuseList(join(dirname(org), 'calendar'))
      expect(openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))).toMatchObject({ ok: false, error: { code: 'EACCES' } })
    })
  })

  it('holds back an edit the file lacks when the file won’t read, and writes nothing over it', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      updateBlock(marking(first), NOTE, 'Typed a second before the crash', null)
      first.close()
      // The same text written again: its time moves, so the open reads it.
      const same = readFileSync(org, 'utf8')
      writeFileSync(org, same)
      const later = new Date(statSync(org).mtimeMs + 5000)
      utimesSync(org, later, later)
      refuseReads(org)
      const opened = openWorkspaceIndex(dir, dirname(org), options())
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('recovered')
      expect(opened.db.prepare('SELECT path FROM org_files_ahead').pluck().all()).toEqual(['home.org'])
      opened.db.close()
      readEverything()
      expect(readFileSync(org, 'utf8')).toBe(same)
      expect(readFileSync(org, 'utf8')).not.toContain('Typed a second before the crash')
    })
  })

  // #1363 and #1942: a file a sync service keeps online only by a placeholder in its place is in open-placeholders.test.ts.

  it('a kept open that falls through to a rebuild reads a file whose bytes are online only, and names it unread no more (#1399)', () => {
    withDirs((dir, org) => {
      // An index read in another zone than this open's: the kept open falls through to a rebuild.
      const first = open(dir, org, options()).db
      recordIndexZone(first, 'Asia/Tokyo')
      first.close()
      makeDataless(org)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ zone: 'Europe/Lisbon' }))
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('rebuilt')
      expect(opened.unread).toEqual(new Map())
      expect(contentOf(opened.db, NOTE)).toBe('A note worth keeping')
      // The rebuild's read, on this process (follow-up 1 of docs/plans/icloud-placeholders-reads.md).
      expect(downloadReads(org)).toBe(1)
      opened.db.close()
    })
  })
})

describe('the folder’s copies at an open (V2), and the trash file (EA4)', () => {
  it('as recorded: the index stands, and a trash the index moved ahead of is written', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      trashIt(first, ROW_A, MINUTE * 7)
      save(first, org)
      // Trashed a second before Aleph stopped: the files lack it.
      trashIt(first, ROW_B, MINUTE * 8)
      first.close()
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('recovered')
      expect(opts.loads()).toBe(0)
      expect(trashOf(db)).toEqual([
        { block_id: ROW_A, trashed_at: MINUTE * 7 },
        { block_id: ROW_B, trashed_at: MINUTE * 8 },
      ])
      expect(trashText(org)).toContain(`:ID: ${ROW_B}`)
      expect(text(org)).not.toContain(ROW_B)
      db.close()
    })
  })

  it('changed outside since this Mac wrote it: the file wins, joined by this Mac’s newer entries', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      trashIt(first, ROW_A, MINUTE * 7)
      first.prepare('INSERT INTO graph_node_positions (node_id, x, y, updated_at) VALUES (?, 10, 20, 0)').run(NOTE)
      save(first, org, MINUTE * 100)
      // Trashed after that write, and never written.
      trashIt(first, ROW_B, MINUTE * 200)
      first.close()
      // Another Mac emptied Row A, trashed a row of its own, and laid the
      // Graph out again, the note being no node of it.
      putTrash(org, entry(OTHER, MINUTE * 50, 'Another Mac’s row'))
      putPlaces(org, { [NOTE]: [30, 40], [DRAWN]: [70, 80] })
      const { db, path } = open(dir, org, options())
      expect(path).toBe('rebuilt')
      expect(trashOf(db)).toEqual([
        { block_id: ROW_B, trashed_at: MINUTE * 200 },
        { block_id: OTHER, trashed_at: MINUTE * 50 },
      ])
      expect(contentOf(db, OTHER)).toBe('Another Mac’s row')
      expect(contentOf(db, ROW_B)).toBe('Row B')
      expect(contentOf(db, ROW_A)).toBeUndefined()
      // A drawn node takes the file's layout; the note's own place stands,
      // which the shared document carries between computers (EA14d, part 5).
      expect(drawnAt(db, DRAWN)).toEqual([70, 80])
      expect(positionsOf(db)).toEqual([{ node_id: NOTE, x: 10, y: 20 }])
      // The join is the file now, newest first.
      const text = present(trashText(org))
      expect(text.indexOf(ROW_B)).toBeLessThan(text.indexOf(OTHER))
      expect(text).not.toContain(ROW_A)
      db.close()
    })
  })

  it('never recorded, as on a new Mac or in a moved folder: a fresh index takes the folder’s, less what nothing holds', () => {
    withDirs((dir, org) => {
      putTrash(org, entry(OTHER, MINUTE * 7, 'Trashed elsewhere') + entry(NOTE, MINUTE * 9, 'A note worth keeping'))
      putPlaces(org, { [NOTE]: [1, 2], [GONE]: [3, 4], 'tag:x': [5, 6], [DRAWN]: [7, 8] })
      putCopy(org, 'image-widths.json', {
        [NOTE]: { 'assets/a.png': 300 },
        [OTHER]: { 'assets/b.png': 200 },
        [GONE]: { 'assets/c.png': 100 },
      })
      const { db, path } = open(dir, org, options())
      expect(path).toBe('rebuilt')
      // The org file holds the note: its entry goes, and the note stays.
      expect(trashOf(db)).toEqual([{ block_id: OTHER, trashed_at: MINUTE * 7 }])
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      // A node the Graph draws takes its place as its layout, one it doesn't
      // draw as its own, and an id the index doesn't hold takes none
      // (EA14d, part 5).
      expect(drawnAt(db, DRAWN)).toEqual([7, 8])
      expect(positionsOf(db)).toEqual([{ node_id: NOTE, x: 1, y: 2 }])
      // A width goes with its block when the index doesn't hold it.
      expect(widthsOf(db)).toEqual([
        { block_id: NOTE, path: 'assets/a.png', width: 300 },
        { block_id: OTHER, path: 'assets/b.png', width: 200 },
      ])
      expect(trashText(org)).not.toContain(`:ID: ${NOTE}`)
      expect(copyOf(org, 'image-widths.json')).toEqual({ [NOTE]: { 'assets/a.png': 300 }, [OTHER]: { 'assets/b.png': 200 } })
      db.close()
    })
  })

  it('missing: the index stands, and the file is written again', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      trashIt(first, ROW_A, MINUTE * 7)
      save(first, org)
      first.close()
      rmSync(trashFile(org))
      const { db, path } = open(dir, org, options())
      expect(path).toBe('kept')
      expect(trashOf(db)).toEqual([{ block_id: ROW_A, trashed_at: MINUTE * 7 }])
      expect(trashText(org)).toContain(`:ID: ${ROW_A}`)
      db.close()
    })
  })

  it('unreadable: the index stands, the failure is logged, and the index’s trash replaces it', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      withDirs((dir, org) => {
        const first = open(dir, org, options()).db
        trashIt(first, ROW_A, MINUTE * 7)
        save(first, org)
        first.close()
        refuseReads(trashFile(org))
        const { db, path } = open(dir, org, options())
        expect(path).toBe('kept')
        expect(trashOf(db)).toEqual([{ block_id: ROW_A, trashed_at: MINUTE * 7 }])
        expect(errors.mock.calls.some(call => String(call[0]).includes('trash.org'))).toBe(true)
        expect(trashText(org)).toContain(`:ID: ${ROW_A}`)
        db.close()
      })
    } finally {
      errors.mockRestore()
    }
  })

  it('a trash file changed outside for a block the org file holds: rebuilt, and the org file wins', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      putTrash(org, entry(NOTE, MINUTE * 9, 'A note worth keeping'))
      const opts = options()
      const { db, path } = open(dir, org, opts)
      expect(path).toBe('rebuilt')
      expect(opts.loads()).toBe(1)
      expect(trashOf(db)).toEqual([])
      expect(contentOf(db, NOTE)).toBe('A note worth keeping')
      expect(trashText(org)).toBe('')
      db.close()
    })
  })

  it('loads the trash text it is given in place of the folder’s, as a reload does', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      const joined = text(org).replace(/\*\*\* Row A\n:PROPERTIES:\n[^]*?:END:\n/u, '')
      const { db } = open(dir, org, options({ rebuild: true, content: joined, trash: entry(ROW_A, MINUTE * 3, 'Row A') }))
      expect(trashOf(db)).toEqual([{ block_id: ROW_A, trashed_at: MINUTE * 3 }])
      expect(trashText(org)).toContain(`:ID: ${ROW_A}`)
      db.close()
    })
  })

  it('reconciles at Rebuild Index and at a reload, as at a launch', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      save(first, org)
      first.close()
      // Another Mac's layout, each time, of the node the Graph draws.
      putPlaces(org, { [DRAWN]: [30, 40] })
      const rebuilt = open(dir, org, options({ rebuild: true })).db
      expect(drawnAt(rebuilt, DRAWN)).toEqual([30, 40])
      rebuilt.close()
      putPlaces(org, { [DRAWN]: [50, 60] })
      const merged = text(org).replace('A note worth keeping', 'Merged in Aleph')
      const reloaded = open(dir, org, options({ rebuild: true, content: merged })).db
      expect(drawnAt(reloaded, DRAWN)).toEqual([50, 60])
      reloaded.close()
    })
  })

  it('a settings file whose keys name no setting: Rebuild Index keeps the index’s settings, and the next write puts them back (backlog #1367)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      withDirs((dir, org) => {
        const first = open(dir, org, options()).db
        writeSettingsToIndex(first, { ...DEFAULT_WORKSPACE_SETTINGS, name: 'A made-up garden', emoji: '🌵' }, 0)
        save(first, org)
        first.close()
        putCopy(org, 'settings.json', { colour: 'teal' })
        const rebuilt = open(dir, org, options({ rebuild: true })).db
        expect(settingsFromIndex(rebuilt)).toMatchObject({ name: 'A made-up garden', emoji: '🌵' })
        expect(errors.mock.calls.some(call => String(call[0]).includes('.aleph/settings.json could not be read'))).toBe(true)
        save(rebuilt, org)
        expect(copyOf(org, 'settings.json')).toEqual({ name: 'A made-up garden', emoji: '🌵' })
        rebuilt.close()
      })
    } finally {
      errors.mockRestore()
    }
  })

  it('writes nothing into the folder for copies with nothing in them', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      open(dir, org, options({ rebuild: true })).db.close()
      expect(existsSync(join(dirname(org), '.aleph'))).toBe(false)
    })
  })
})

describe('the zone the kept index was read in (backlog #1346)', () => {
  it('reads the zone an index recorded, without writing it, and none with no index', () => {
    withDirs((dir) => {
      expect(keptIndexZone(dir)).toBeNull()
      const db = openDatabase(dir)
      recordIndexZone(db, 'Asia/Tokyo')
      db.close()
      expect(keptIndexZone(dir)).toBe('Asia/Tokyo')
    })
  })
})
