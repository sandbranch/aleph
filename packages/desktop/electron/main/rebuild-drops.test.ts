// What an open's rebuild names for the shared record (backlog #2031): every
// block the index before it held that the new index lacks, with the lists it
// stood in (`droppedBy`). A heading deleted in another editor while Aleph was
// closed is named. When the rebuild can't vouch for the old index (it held an
// edit the files lack, or a file it recorded loaded from neither the folder
// nor Aleph's copy), only what Aleph's last write of the files held is named
// (`lastWriteIds`), so a row typed in the second before a crash keeps its
// record. `document/devices-rebuild-drops.test.ts` follows the names into the
// record across two computers.

import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { LIBRARY_BLOCK_ID, hostTimeZone } from '@aleph/shared'
import { loadWorkspace } from './org-sync/load.js'
import { markIndexDirty } from './org-file-state.js'
import { openWorkspaceIndex, type OpenOptions } from './open-workspace.js'
import type { Ctx } from './services/context.js'
import { createBlock } from './services/block-edits.js'
import { positionAfterLast } from './services/positions.js'
import { trashBlock } from './services/trash.js'
import { lastWrittenDir } from './workspace-folder.js'
import { writeFolderText } from './org-sync/test-support.js'
import { removed } from '../../test-support/reload-harness.js'
import { evict } from '../../test-support/icloud-placeholders.js'

// No test can reach a sync service.
vi.mock('./platform.js', async (original) => ({ ...(await original<typeof import('./platform.js')>()), askCloudForFile: vi.fn() }))

const HOME_ID = '00000000-0000-0000-0000-000000000008'
const NOTE = 'aa000000-0000-4000-a000-000000000001'
const ANOTHER = 'aa000000-0000-4000-a000-000000000002'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-09-29 Tue 09:00]\n:END:\n`
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer(HOME_ID)}*** A note worth keeping\n${drawer(NOTE)}*** Another note\n${drawer(ANOTHER)}`

const PAGE = 'b6000000-0000-4000-a000-000000000006'
const ROW = 'b7000000-0000-4000-a000-000000000007'
/** A drawer made in October: the Library files the page in `library/2026-10.org`. */
const october = (id: string) => drawer(id).replace('2026-09-29 Tue', '2026-10-05 Mon')
/** ORG with a Library page of October holding one row: a month file in `library/`. */
const WITH_MONTH = `${ORG}** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${october(PAGE)}**** Buy oat milk\n${october(ROW)}`
const MONTH = join('library', '2026-10.org')

/** A workspace folder written from `text`, and its index's folder: `org` is its home.org (EA12a). */
function withDirs<T>(fn: (dir: string, org: string) => T, text = ORG): T {
  const root = mkdtempSync(join(tmpdir(), 'aleph-rebuild-drops-'))
  try {
    writeFolderText(join(root, 'workspace'), text)
    return fn(join(root, 'index'), join(root, 'workspace', 'home.org'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function options(extra: Partial<OpenOptions> = {}): OpenOptions {
  return {
    load: (db, content, trash) => {
      loadWorkspace(db, content, { trash })
    },
    loadVersion: 'load:1',
    zone: hostTimeZone(),
    ...extra,
  }
}

function open(dir: string, org: string, opts: OpenOptions): { db: Database; path: string } {
  const opened = openWorkspaceIndex(dir, dirname(org), opts)
  if (!opened.ok) throw opened.error
  return opened
}

/** A service context whose writes mark the index, as the session's does. */
const marking = (db: Database): Ctx => ({
  db,
  requestOrgSync: () => {
    markIndexDirty(db)
  },
})

/** The heading of `id` deleted from `home.org`, as another editor deletes it. */
function deletedOutside(org: string, id: string): void {
  writeFileSync(org, removed(id)({ text: readFileSync(org, 'utf8'), trash: '' }).text)
}

describe("an open's rebuild names what the old index held and the new one lacks (#2031)", () => {
  it('a heading deleted outside Aleph while it was closed is named as dropped by the rebuild', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      deletedOutside(org, ANOTHER)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))
      if (!opened.ok) throw opened.error
      expect(opened.dropped?.blocks).toContain(ANOTHER)
      expect(opened.dropped?.blocks).not.toContain(NOTE)
      expect(opened.dropped?.lists).toContain(HOME_ID)
      opened.db.close()
    })
  })

  it('after a crash and an edit outside, the rebuild names the heading deleted outside, and keeps the row typed in the second before the crash', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      const typed = createBlock(marking(first), 'Typed a second before the crash', null, HOME_ID, positionAfterLast(first, HOME_ID)).block.id
      // No save: the index stays dirty, as a crash leaves it.
      first.close()
      deletedOutside(org, ANOTHER)
      const opened = openWorkspaceIndex(dir, dirname(org), options())
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('rebuilt')
      expect(opened.dropped?.blocks).toContain(ANOTHER)
      expect(opened.dropped?.blocks).not.toContain(typed)
      opened.db.close()
    })
  })
})

describe("what an open's rebuild keeps in the record (#2031)", () => {
  const holds = (db: Database, id: string) => db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined

  it("a recorded file away from the folder, with Aleph's copy, keeps its rows", () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      rmSync(join(dirname(org), MONTH))
      deletedOutside(org, ANOTHER)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))
      if (!opened.ok) throw opened.error
      expect(opened.dropped?.blocks).toContain(ANOTHER)
      expect(opened.dropped?.blocks).not.toContain(PAGE)
      expect(opened.dropped?.blocks).not.toContain(ROW)
      expect(holds(opened.db, ROW)).toBe(true)
      opened.db.close()
    }, WITH_MONTH)
  })

  it("a recorded file away with no copy names only what Aleph's last write held", () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      rmSync(join(dirname(org), MONTH))
      rmSync(join(lastWrittenDir(dir), MONTH))
      deletedOutside(org, ANOTHER)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))
      if (!opened.ok) throw opened.error
      expect(opened.dropped?.blocks).toContain(ANOTHER)
      expect(opened.dropped?.blocks).not.toContain(PAGE)
      expect(opened.dropped?.blocks).not.toContain(ROW)
      opened.db.close()
    }, WITH_MONTH)
  })

  it('a file a sync service keeps online only keeps its rows', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      evict(join(dirname(org), MONTH), 'Nextcloud')
      deletedOutside(org, ANOTHER)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))
      if (!opened.ok) throw opened.error
      expect(opened.dropped?.blocks).toContain(ANOTHER)
      expect(opened.dropped?.blocks).not.toContain(ROW)
      opened.db.close()
    }, WITH_MONTH)
  })

  it('a row in the Trash stays', () => {
    withDirs((dir, org) => {
      const first = open(dir, org, options()).db
      trashBlock(marking(first), NOTE)
      first.close()
      // The open after the trash writes the trash file.
      open(dir, org, options()).db.close()
      deletedOutside(org, ANOTHER)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))
      if (!opened.ok) throw opened.error
      expect(opened.dropped?.blocks).toContain(ANOTHER)
      expect(opened.dropped?.blocks).not.toContain(NOTE)
      expect(opened.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(NOTE)).toBeDefined()
      opened.db.close()
    }, WITH_MONTH)
  })
})
