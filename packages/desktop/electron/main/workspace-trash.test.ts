// The trash file in the folder (EA4, docs/plans/ea4-trash-from-the-index.md):
// what a rebuild loads, the join of another writer's file with this Mac's
// newer entries, the write that never goes over a file changed outside, and
// a session's saves and reloads.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFolderText, writeFolderText } from './org-sync/test-support.js'
import Sqlite from 'better-sqlite3'
import type { Database } from 'better-sqlite3'
import { formatOrgTimestamp } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { DB_FILENAME, openDatabase } from './db/index.js'
import { registerIndexFunctions } from './db/links.js'
import { registerQueryFunctions } from './db/query-functions.js'
import { hashText, markIndexDirty } from './org-file-state.js'
import { loadWorkspace } from './org-sync/load.js'
import { renderWorkspace } from './org-sync/sync.js'
import { renderTrash } from './org-sync/trash-render.js'
import { trashBlock, trashBlocks } from './services/trash.js'
import { updateBlock } from './services/block-edits.js'
import { readTrashWindows } from './services/trash-view.js'
import { readRecords } from './workspace-files.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { TRASH_FILE, TrashFile, joinTrash, readTrashFile, trashFileStands, trashToLoad, writeTrashFile } from './workspace-trash.js'
import { keptTrashPath } from './trash-kept.js'
import { countedAsync } from '../../test-support/counted.js'
import { readEverything, refuseReads } from '../../test-support/unreadable-files.js'
import { waitUntil as until, watchArmed } from '../../test-support/session-waits.js'
import { askCloudForFile, downloadByReading, isOnlineOnly } from './platform.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'
import { downloadReads, forgetDataless, isMadeDataless, makeDataless, materialize } from '../../test-support/dataless-files.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
// A file the write can't read, for any user (MD2, docs/test-audit.md), and one whose bytes are online only (#1399).
vi.mock('node:fs', async (original) =>
  (await import('../../test-support/dataless-files.js')).withDataless(
    (await import('../../test-support/unreadable-files.js')).withUnreadable(await original<typeof import('node:fs')>()),
  ),
)
vi.mock('./platform.js', async (original) => ({
  ...(await original<typeof import('./platform.js')>()),
  askCloudForFile: vi.fn(),
  isOnlineOnly: vi.fn(),
  downloadByReading: vi.fn(),
}))

const HOME = '00000000-0000-0000-0000-000000000008'
const A = 'aa000000-0000-4000-a000-000000000001'
const B = 'bb000000-0000-4000-a000-000000000002'
const C = 'cc000000-0000-4000-a000-000000000003'
const MINUTE = 60_000
const h = (lvl: number, title: string, id: string) =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-20 Tue 09:00]\n:UPDATED: [2026-10-20 Tue 09:00]\n:END:\n`
const ORG = h(1, 'Root', '00000000-0000-0000-0000-000000000001') + h(2, 'Home', HOME) + h(3, 'A', A) + h(3, 'B', B)
/** An entry as another writer puts one in the file: a row under Home, first there. */
const entry = (id: string, at: number, title: string) =>
  `* ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-20 Tue 09:00]\n:UPDATED: [2026-10-20 Tue 09:00]\n` +
  `:TRASHED: ${formatOrgTimestamp(at, hostTimeZone())}\n:TRASHED_FROM: [[id:${HOME}][Home]]\n:END:\n`

let root: string
const dbs: Database[] = []
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-workspace-trash-'))
  // The workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(root, 'home.org'), '')
  vi.mocked(isOnlineOnly).mockImplementation(isMadeDataless)
})

afterEach(() => {
  session?.close()
  session = null
  for (const db of dbs.splice(0)) if (db.open) db.close()
  readEverything()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  forgetDataless()
  vi.mocked(askCloudForFile).mockReset()
  vi.mocked(isOnlineOnly).mockReset()
  vi.mocked(downloadByReading).mockReset()
})

const file = () => join(root, '.aleph', TRASH_FILE)
const put = (text: string) => {
  mkdirSync(join(root, '.aleph'), { recursive: true })
  writeFileSync(file(), text)
}
/** An index of ORG, the folder being `root`. */
function index(): Database {
  const db = openDatabase(join(root, 'index'))
  loadWorkspace(db, ORG)
  dbs.push(db)
  return db
}
const trashed = (db: Database) => {
  const ctx = { db, requestOrgSync: () => {} }
  return (at: number, ...ids: string[]) => {
    for (const id of ids) {
      trashBlock(ctx, id)
      db.prepare('UPDATE trash SET trashed_at = ? WHERE block_id = ?').run(at, id)
    }
  }
}
const own = (db: Database) => renderTrash(db, renderWorkspace(db).written)

describe('what a rebuild loads', () => {
  it('the folder’s file as recorded; the index’s own when it is missing or unreadable', () => {
    const db = index()
    trashed(db)(MINUTE * 7, A)
    expect(writeTrashFile(db, root, own(db), MINUTE * 10)).toBe(true)
    const record = readRecords(db).get(TRASH_FILE) ?? null
    const text = readFileSync(file(), 'utf8')
    const found = { kind: 'text' as const, text, sha256: present(record).sha256 }
    expect(trashToLoad(found, record, () => { throw new Error('not read') })).toBe(text)
    expect(trashToLoad({ kind: 'missing' }, record, () => own(db))).toBe(text)
    expect(trashToLoad({ kind: 'unreadable', error: new Error('no') }, record, null)).toBe('')
  })

  it('another writer’s file, joined by this Mac’s entries newer than its record, newest first', () => {
    const db = index()
    const trash = trashed(db)
    trash(MINUTE * 7, A)
    trash(MINUTE * 200, B)
    const theirs = entry(C, MINUTE * 50, 'C')
    // A went before this Mac's record: the other writer's file dropped it.
    const joined = joinTrash(theirs, own(db), MINUTE * 100)
    expect(joined.indexOf(`:ID: ${B}`)).toBeLessThan(joined.indexOf(`:ID: ${C}`))
    expect(joined).not.toContain(`:ID: ${A}`)
    // An entry both hold is the file's.
    expect(joinTrash(entry(B, MINUTE * 3, 'B, theirs'), own(db), 0).match(new RegExp(`:ID: ${B}`, 'g'))).toHaveLength(1)
  })
})

describe('the write', () => {
  it('makes no file for an empty trash, writes one that holds something, and records it', () => {
    const db = index()
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    expect(existsSync(file())).toBe(false)
    trashed(db)(MINUTE * 7, A)
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    expect(readFileSync(file(), 'utf8')).toContain(`:ID: ${A}`)
    expect(readRecords(db).get(TRASH_FILE)).toBeDefined()
  })

  it('never goes over a file another writer changed since the record, unless an open loaded that one', () => {
    const db = index()
    trashed(db)(MINUTE * 7, A)
    writeTrashFile(db, root, own(db))
    put(entry(C, MINUTE * 5, 'C'))
    trashed(db)(MINUTE * 8, B)
    expect(writeTrashFile(db, root, own(db))).toBe(false)
    expect(readFileSync(file(), 'utf8')).toBe(entry(C, MINUTE * 5, 'C'))
    // An open that read and loaded that file writes over it.
    const read = present(readRecords(db).get(TRASH_FILE)).sha256
    expect(writeTrashFile(db, root, own(db), Date.now(), read)).toBe(false)
    expect(writeTrashFile(db, root, own(db), Date.now(), hashText(entry(C, MINUTE * 5, 'C')))).toBe(true)
    expect(readFileSync(file(), 'utf8')).toContain(`:ID: ${B}`)
  })

  it('replaces an unreadable file', () => {
    const db = index()
    trashed(db)(MINUTE * 7, A)
    put('anything')
    refuseReads(file())
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    expect(readFileSync(file(), 'utf8')).toContain(`:ID: ${A}`)
  })

  it('leaves a trash file iCloud keeps online only as it is, writes none beside it, and writes it once it is back (#1400)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const db = index()
    const trash = trashed(db)
    trash(MINUTE * 7, A)
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    evict(file())
    trash(MINUTE * 8, B)
    expect(writeTrashFile(db, root, own(db))).toBe(false)
    expect(existsSync(file())).toBe(false)
    expect(existsSync(placeholderOf(file()))).toBe(true)
    download(file())
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    expect(readFileSync(file(), 'utf8')).toContain(`:ID: ${B}`)
  })

  it('reads a trash file iCloud keeps online only as away, and the index’s trash stands (#1400)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const db = index()
    trashed(db)(MINUTE * 7, A)
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    const record = readRecords(db).get(TRASH_FILE) ?? null
    evict(file())
    const found = readTrashFile(root)
    expect(found).toEqual({ kind: 'away', code: 'CLOUD_ONLY' })
    expect(trashFileStands(record, found)).toBe(true)
    expect(trashToLoad(found, record, () => own(db))).toBe(own(db).text)
    download(file())
  })

  it('leaves a trash file whose bytes are online only unread here, and writes nothing over it (#1399)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const db = index()
    const trash = trashed(db)
    trash(MINUTE * 7, A)
    expect(writeTrashFile(db, root, own(db))).toBe(true)
    makeDataless(file())
    trash(MINUTE * 8, B)
    expect(writeTrashFile(db, root, own(db))).toBe(false)
    expect(downloadReads(file())).toBe(0)
    materialize(file())
    expect(writeTrashFile(db, root, own(db))).toBe(true)
  })
})

describe('the session’s trash file', () => {
  it('renders again only when a write touched what it reads', () => {
    const db = index()
    const trashFile = new TrashFile(db, root)
    const written = renderWorkspace(db).written
    const none = { blocks: [], parents: [], globals: false }
    const first = trashFile.render(written, none)
    expect(trashFile.render(written, { ...none, blocks: [B] })).toBe(first)
    // A block into the trash.
    trashed(db)(MINUTE * 7, A)
    const second = trashFile.render(written, { ...none, blocks: [A] })
    expect(second).not.toBe(first)
    expect(second.text).toContain(`:ID: ${A}`)
    // A neighbour of its place, and its own text: read.
    expect(trashFile.render(written, { ...none, parents: [HOME] })).not.toBe(second)
    expect(trashFile.render(written, { ...none, globals: true }).text).toBe(second.text)
  })
})

describe('in a session', () => {
  const ws = () => join(root, 'workspace')
  const org = () => join(ws(), 'home.org')
  const trashIn = () => join(ws(), '.aleph', TRASH_FILE)
  function start(): WorkspaceSession {
    mkdirSync(ws(), { recursive: true })
    if (!existsSync(org())) writeFolderText(ws(), ORG)
    const s = createWorkspaceSession(join(root, 'app'), 'build-1')
    s.open({ path: org(), dir: ws(), status: 'ready' })
    session = s
    return s
  }

  it('writes the trash file with the save that trashed, before the org file', async () => {
    const s = start()
    trashBlock(present(s.getCtx()), A)
    await until(() => existsSync(trashIn()) && !readFolderText(ws()).includes(A))
    expect(readFileSync(trashIn(), 'utf8')).toContain(`:ID: ${A}`)
  })

  it('reloads the trash file the backlog’s script wrote, with the org file it changed', async () => {
    const s = start()
    await watchArmed(ws())
    // As `pnpm backlog` trashes B: the trash file first, then the org file without it.
    const before = readFolderText(ws())
    const without = before.replace(/^\*\*\* B\n:PROPERTIES:\n[\s\S]*?:END:\n/m, '')
    expect(without).not.toBe(before)
    mkdirSync(join(ws(), '.aleph'), { recursive: true })
    writeFileSync(trashIn(), entry(B, MINUTE * 9, 'B'))
    const tmp = `${org()}.tmp-script`
    writeFileSync(tmp, without)
    renameSync(tmp, org())
    await until(() => present(s.getCtx()).db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(B) !== undefined)
    expect(present(readTrashWindows(present(s.getCtx()), [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([B])
    expect(readFileSync(trashIn(), 'utf8')).toContain(`:ID: ${B}`)
  })

  it('a reload with a trash still unsaved keeps it, beside an edit made outside', async () => {
    const s = start()
    await watchArmed(ws())
    const ctx = present(s.getCtx())
    trashBlock(ctx, A)
    // Before the save a second later, an edit outside Aleph to B.
    writeFileSync(org(), readFileSync(org(), 'utf8').replace('* B\n', '* B, edited in Emacs\n'))
    await until(() => present(s.getCtx()).db.prepare("SELECT 1 FROM blocks WHERE content = 'B, edited in Emacs'").get() !== undefined)
    await until(() => existsSync(trashIn()) && readFileSync(trashIn(), 'utf8').includes(`:ID: ${A}`))
    expect(present(readTrashWindows(present(s.getCtx()), [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids[0])).toEqual([A])
    expect(readFolderText(ws())).not.toContain(`:ID: ${A}`)
  })

  it('an idle check writes a trash file that lags the index', () => {
    const s = start()
    const ctx = present(s.getCtx())
    trashBlock(ctx, A)
    s.flush()
    // A write no trigger heard, made through another connection: the check
    // that follows each flush writes it.
    const other = new Sqlite(join(present(ctx.indexDir), DB_FILENAME))
    // Every connection that writes the index registers what its triggers call.
    registerIndexFunctions(other)
    registerQueryFunctions(other)
    other.prepare("UPDATE blocks SET content = 'A, renamed unheard' WHERE id = ?").run(A)
    other.close()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    s.flush()
    expect(readFileSync(trashIn(), 'utf8')).toContain('A, renamed unheard')
  })

  describe('across a launch (#1988)', () => {
    /** A row of the trash's render, one per heading it walks. */
    const WALK = 'SELECT block_id, is_reference FROM placements WHERE parent_id = ? ORDER BY position ASC'
    const ROWS = 300
    const row = (n: number) => `dd000000-0000-4000-a000-${String(n).padStart(12, '0')}`
    /** A workspace whose trash holds `ROWS` rows, each with a row under it, after a close. */
    function trashedAndClosed(): string {
      mkdirSync(ws(), { recursive: true })
      let text = ORG
      for (let n = 1; n <= ROWS; n++) text += h(3, `Errand ${n}`, row(n)) + h(4, `Note on errand ${n}`, row(100_000 + n))
      writeFolderText(ws(), text)
      const s = start()
      const ctx = present(s.getCtx())
      trashBlocks(ctx, Array.from({ length: ROWS }, (_, i) => row(i + 1)))
      s.flush()
      const dir = present(ctx.indexDir)
      s.close()
      session = null
      return dir
    }
    const walks = (sources: string[]) => sources.filter(sql => sql.startsWith(WALK)).length
    const whole = (db: Database) => renderTrash(db, renderWorkspace(db).written).text

    it('the first save after a relaunch renders no trash heading it doesn’t touch, and the file stays a whole render', async () => {
      const dir = trashedAndClosed()
      expect(existsSync(keptTrashPath(dir))).toBe(true)
      const again = start()
      const ctx = present(again.getCtx())
      // Taken as the open reads it: a session that stops now leaves none behind.
      expect(existsSync(keptTrashPath(dir))).toBe(false)
      const before = readFileSync(trashIn(), 'utf8')
      const { sources } = await countedAsync(ctx.db, async () => {
        updateBlock(ctx, A, 'A, written again', null)
        await until(() => readFolderText(ws()).includes('A, written again'))
      })
      expect(walks(sources)).toBe(0)
      expect(readFileSync(trashIn(), 'utf8')).toBe(before)
      expect(readFileSync(trashIn(), 'utf8')).toBe(whole(ctx.db))
    })

    it('a write to what the kept render reads renders the trash again, as a whole render', async () => {
      trashedAndClosed()
      const again = start()
      const ctx = present(again.getCtx())
      // Home is every entry's place: its label is in each `:TRASHED_FROM:`.
      updateBlock(ctx, HOME, 'Home, renamed', null)
      await until(() => readFileSync(trashIn(), 'utf8').includes('[Home, renamed]]'))
      expect(readFileSync(trashIn(), 'utf8')).toBe(whole(ctx.db))
      // And kept again at the close, for the launch after.
      again.close()
      session = null
      const third = start()
      const db = present(third.getCtx()).db
      const { sources } = await countedAsync(db, async () => {
        updateBlock(present(third.getCtx()), A, 'A, written again', null)
        await until(() => readFolderText(ws()).includes('A, written again'))
      })
      expect(walks(sources)).toBe(0)
      expect(readFileSync(trashIn(), 'utf8')).toBe(whole(db))
    })

    it('a write to the row before an entry’s place, after a relaunch, renders the trash again', async () => {
      trashedAndClosed()
      const again = start()
      const ctx = present(again.getCtx())
      // B is the row before the first errand under Home: its `:TRASHED_FROM:` names it.
      const { sources } = await countedAsync(ctx.db, async () => {
        updateBlock(ctx, B, 'B, written again', null)
        await until(() => readFolderText(ws()).includes('B, written again'))
      })
      expect(walks(sources)).toBeGreaterThanOrEqual(ROWS)
      expect(readFileSync(trashIn(), 'utf8')).toBe(whole(ctx.db))
    })

    it('drops a kept render whose index moved since the close, as a crash leaves it', async () => {
      const dir = trashedAndClosed()
      // An edit to a trashed row the files lack, as a session that stopped
      // within a second of it leaves the index.
      const other = new Sqlite(join(dir, DB_FILENAME))
      registerIndexFunctions(other)
      registerQueryFunctions(other)
      other.prepare("UPDATE blocks SET content = 'Errand 1, renamed unsaved' WHERE id = ?").run(row(1))
      markIndexDirty(other)
      other.close()
      const again = start()
      const ctx = present(again.getCtx())
      expect(existsSync(keptTrashPath(dir))).toBe(false)
      const { sources } = await countedAsync(ctx.db, async () => {
        updateBlock(ctx, A, 'A, written again', null)
        await until(() => readFolderText(ws()).includes('A, written again'))
      })
      // The render the close kept is not this index's: the save renders the trash whole.
      expect(walks(sources)).toBeGreaterThanOrEqual(ROWS)
      expect(readFileSync(trashIn(), 'utf8')).toContain('Errand 1, renamed unsaved')
      expect(readFileSync(trashIn(), 'utf8')).toBe(whole(ctx.db))
    })
  })

  it('a relaunch with the trash file under iCloud’s placeholder keeps its record and writes nothing beside it (#1400)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ctxOf = (open: WorkspaceSession) => {
      const ctx = open.getCtx()
      if (ctx === null) throw new Error('no workspace is open')
      return ctx
    }
    const s = start()
    trashBlock(ctxOf(s), A)
    s.flush()
    const record = readRecords(ctxOf(s).db).get(TRASH_FILE)
    expect(record).toBeDefined()
    s.close()
    session = null
    evict(trashIn())
    const again = start()
    expect(existsSync(trashIn())).toBe(false)
    expect(readRecords(ctxOf(again).db).get(TRASH_FILE)).toEqual(record)
    download(trashIn())
    trashBlock(ctxOf(again), B)
    await until(() => {
      const text = readFileSync(trashIn(), 'utf8')
      return text.includes(`:ID: ${A}`) && text.includes(`:ID: ${B}`)
    }, 8000)
  })
})
