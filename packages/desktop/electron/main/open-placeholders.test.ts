// An open of a workspace with a file a sync service keeps online only by putting another file in its place
// (#1363, docs/plans/icloud-placeholders.md, for macOS 13's hidden `.<name>.icloud`; #1942,
// docs/plans/sync-placeholders.md, for Nextcloud's `<name>.nextcloud`). The file is unread, as #1345 built it: its
// rows stay, nothing is written over or beside it, and a rebuild asks iCloud for it, then reads Aleph's copy of a
// recorded file a placeholder of any service still holds, and leaves the file alone (#1942, decision 8). Moved out of
// open-workspace.test.ts, which sits at its size ceiling, when #1942 ran its cases over a second service.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { LIBRARY_BLOCK_ID, hostTimeZone } from '@aleph/shared'
import { loadWorkspace } from './org-sync/load.js'
import { markIndexDirty, readOrgFileRecords, recordIndexZone } from './org-file-state.js'
import { openWorkspaceIndex, type OpenOptions } from './open-workspace.js'
import type { Ctx } from './services/context.js'
import { updateBlock } from './services/block-edits.js'
import { writeFolderText } from './org-sync/test-support.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'
import { askCloudForFile } from './platform.js'

// No test can reach a sync service: a case brings an evicted file back itself.
vi.mock('./platform.js', async (original) => ({ ...(await original<typeof import('./platform.js')>()), askCloudForFile: vi.fn() }))

afterEach(() => {
  vi.mocked(askCloudForFile).mockReset()
})

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-09-29 Tue 09:00]\n:END:\n`
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping\n${drawer(NOTE)}`

const PAGE = 'b6000000-0000-4000-a000-000000000006'
const ROW = 'b7000000-0000-4000-a000-000000000007'
/** A drawer made in October: the Library files the page in `library/2026-10.org`. */
const october = (id: string) => drawer(id).replace('2026-09-29 Tue', '2026-10-05 Mon')
/** ORG with a Library page of October holding one row: a month file in `library/`. */
const WITH_MONTH = `${ORG}** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${october(PAGE)}**** Buy oat milk\n${october(ROW)}`
const MONTH = join('library', '2026-10.org')

/** A workspace folder written from `text`, and its index's folder: `org` is its home.org (EA12a). */
function withDirs<T>(fn: (dir: string, org: string) => T, text = ORG): T {
  const root = mkdtempSync(join(tmpdir(), 'aleph-open-placeholders-'))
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

const contentOf = (db: Database, id: string) => db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined

/** A service context whose writes mark the index, as the session's does. */
const marking = (db: Database): Ctx => ({
  db,
  requestOrgSync: () => {
    markIndexDirty(db)
  },
})

for (const [service, code] of [
  ['iCloud', 'CLOUD_ONLY'],
  ['Nextcloud', 'NEXTCLOUD_ONLY'],
] as const) {
  describe(`an open with a file ${service} keeps online only (${service === 'iCloud' ? '#1363' : '#1942'})`, () => {
    it(`keeps the index’s rows of a home.org ${service} keeps online only, and names it unread`, () => {
      withDirs((dir, org) => {
        open(dir, org, options()).db.close()
        evict(org, service)
        const opened = openWorkspaceIndex(dir, dirname(org), options())
        if (!opened.ok) throw opened.error
        expect(opened.path).toBe('kept')
        expect(contentOf(opened.db, NOTE)).toBe('A note worth keeping')
        expect(opened.unread).toEqual(new Map([['home.org', code]]))
        opened.db.close()
        expect(existsSync(org)).toBe(false)
      })
    })

    it(`holds back an edit the index holds for a file ${service} keeps online only, and writes nothing beside its placeholder`, () => {
      withDirs((dir, org) => {
        const first = open(dir, org, options()).db
        updateBlock(marking(first), NOTE, 'Typed a second before the crash', null)
        first.close()
        evict(org, service)
        const opened = openWorkspaceIndex(dir, dirname(org), options())
        if (!opened.ok) throw opened.error
        expect(opened.path).toBe('recovered')
        expect(opened.db.prepare('SELECT path FROM org_files_ahead').pluck().all()).toEqual(['home.org'])
        opened.db.close()
        expect(existsSync(org)).toBe(false)
        expect(existsSync(placeholderOf(org, service))).toBe(true)
        download(org)
        expect(readFileSync(org, 'utf8')).not.toContain('Typed a second before the crash')
      })
    })
  })
}

describe('a rebuild with a file iCloud keeps online only (#1363)', () => {
  it('a rebuild asks iCloud for the file and waits for it', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      evict(org)
      vi.mocked(askCloudForFile).mockImplementation((file) => {
        download(file)
      })
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true, cloudWaitMs: 5_000 }))
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('rebuilt')
      expect(contentOf(opened.db, NOTE)).toBe('A note worth keeping')
      expect(askCloudForFile).toHaveBeenCalledExactlyOnceWith(org)
      opened.db.close()
    })
  })

  // #1942, decision 8: once the wait is out, the rebuild reads Aleph's copy of the recorded file, as it reads one the folder lacks.
  it('a rebuild reads Aleph’s copy of a file iCloud still keeps once its wait is out, and writes nothing beside its placeholder', () => {
    withDirs((dir, org) => {
      open(dir, org, options()).db.close()
      evict(org)
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true, cloudWaitMs: 1_000 }))
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('rebuilt')
      expect(contentOf(opened.db, NOTE)).toBe('A note worth keeping')
      expect(askCloudForFile).toHaveBeenCalledExactlyOnceWith(org)
      opened.db.close()
      expect(existsSync(org)).toBe(false)
      expect(existsSync(placeholderOf(org))).toBe(true)
      download(org)
    })
  })

  it('a kept open that falls through to a rebuild reads a file iCloud brings down in its wait, and names it unread no more', () => {
    withDirs((dir, org) => {
      // An index read in another zone than this open's: the kept open falls through to a rebuild.
      const first = open(dir, org, options()).db
      recordIndexZone(first, 'Asia/Tokyo')
      first.close()
      evict(org)
      vi.mocked(askCloudForFile).mockImplementation((file) => {
        download(file)
      })
      const opened = openWorkspaceIndex(dir, dirname(org), options({ zone: 'Europe/Lisbon', cloudWaitMs: 5_000 }))
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('rebuilt')
      expect(opened.unread).toEqual(new Map())
      expect(readOrgFileRecords(opened.db).has('home.org')).toBe(true)
      opened.db.close()
    })
  })
})

describe('a rebuild with a file a sync service keeps online only (#1942)', () => {
  it('a rebuild reads Aleph’s copy of a month Nextcloud keeps online only, writes nothing beside its placeholder, and a second open serves the kept index', () => {
    withDirs((dir, org) => {
      const month = join(dirname(org), MONTH)
      open(dir, org, options()).db.close()
      evict(month, 'Nextcloud')
      const opened = openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))
      if (!opened.ok) throw opened.error
      expect(opened.path).toBe('rebuilt')
      expect(contentOf(opened.db, PAGE)).toBe('A page of October')
      expect(contentOf(opened.db, ROW)).toBe('Buy oat milk')
      expect(opened.unread).toEqual(new Map([['library/2026-10.org', 'NEXTCLOUD_ONLY']]))
      opened.db.close()
      expect(existsSync(month)).toBe(false)
      expect(readdirSync(dirname(month)).filter((name) => name.includes('2026-10'))).toEqual([basename(placeholderOf(month, 'Nextcloud'))])
      const again = open(dir, org, options())
      expect(again.path).not.toBe('rebuilt')
      expect(contentOf(again.db, ROW)).toBe('Buy oat milk')
      again.db.close()
    }, WITH_MONTH)
  })

  for (const [service, code] of [
    ['iCloud', 'CLOUD_ONLY'],
    ['Nextcloud', 'NEXTCLOUD_ONLY'],
  ] as const) {
    it(`a rebuild still refuses a file under a ${service} placeholder that the index never recorded`, () => {
      withDirs((dir, org) => {
        // A fresh folder, never opened: the month stands as the service's placeholder alone.
        const month = join(dirname(org), MONTH)
        rmSync(month)
        writeFileSync(placeholderOf(month, service), ' ')
        expect(openWorkspaceIndex(dir, dirname(org), options({ rebuild: true }))).toMatchObject({ ok: false, error: { code } })
      }, WITH_MONTH)
    })
  }
})
