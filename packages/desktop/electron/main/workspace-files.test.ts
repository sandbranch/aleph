// The workspace's copies in `.aleph/` (V2, docs/plans/v2-self-contained-workspace.md):
// each file's shape read back, what a read leaves out, the text, the write;
// and the session's writes. The trash file's are in `workspace-trash.test.ts`,
// the Graph's places' in `graph-places.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFolderText } from './org-sync/test-support.js'
import type { Database } from 'better-sqlite3'
import { openDatabase } from './db/index.js'
import { hashText } from './org-file-state.js'
import { loadWorkspace } from './org-sync/load.js'
import { setAssetWidth } from './services/asset-widths.js'
import { getCoverPosition, setCoverPosition } from './services/node-looks.js'
import { getBlockView } from './services/views.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { COVER_POSITIONS, readCopies, readCopy, readRecords, WIDTHS, WorkspaceCopies, writeCopyText, type Copy } from './workspace-files.js'
import { readWorkspaceSettings, settingsFileText, settingsFromIndex, writeSettingsToIndex, writeWorkspaceSettings } from './workspace-settings.js'
import { DEFAULT_WORKSPACE_SETTINGS, LIBRARY_BLOCK_ID, present } from '@aleph/shared'
import { waitUntil as until } from '../../test-support/session-waits.js'
import { askCloudForFile, downloadByReading, isOnlineOnly } from './platform.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'
import { downloadReads, forgetDataless, isMadeDataless, makeDataless, materialize } from '../../test-support/dataless-files.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
// A file whose bytes are online only, which a read downloads (#1399).
vi.mock('node:fs', async (original) => (await import('../../test-support/dataless-files.js')).withDataless(await original<typeof import('node:fs')>()))
vi.mock('./platform.js', async (original) => ({
  ...(await original<typeof import('./platform.js')>()),
  askCloudForFile: vi.fn(),
  isOnlineOnly: vi.fn(),
  downloadByReading: vi.fn(),
}))

/** The services whose placeholder a copy's cases run under: iCloud, which Aleph asks, and Nextcloud, which it can't (#1942). */
const PLACEHOLDER_SERVICES = [
  ['iCloud', 'CLOUD_ONLY'],
  ['Nextcloud', 'NEXTCLOUD_ONLY'],
] as const

const A = 'aa000000-0000-4000-a000-000000000001'
const B = 'bb000000-0000-4000-a000-000000000002'
const C = 'cc000000-0000-4000-a000-000000000003'
const E = 'ee000000-0000-4000-a000-000000000005'
const HOME = '00000000-0000-0000-0000-000000000008'
const h = (lvl: number, title: string, id: string) =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-20 Tue 09:00]\n:END:\n`
const ORG = h(1, 'Root', '00000000-0000-0000-0000-000000000001') + h(2, 'Home', HOME) + h(3, 'A', A) + h(3, 'B', B) + h(3, 'E', E)

let root: string
const dbs: Database[] = []
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-workspace-files-'))
  // The workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(root, 'home.org'), '')
  vi.mocked(isOnlineOnly).mockImplementation(isMadeDataless)
})

afterEach(() => {
  session?.close()
  session = null
  for (const db of dbs.splice(0)) if (db.open) db.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  forgetDataless()
  vi.mocked(askCloudForFile).mockReset()
  vi.mocked(isOnlineOnly).mockReset()
  vi.mocked(downloadByReading).mockReset()
})

const fileOf = (name: string) => join(root, '.aleph', name)
const put = (name: string, text: string) => {
  mkdirSync(join(root, '.aleph'), { recursive: true })
  writeFileSync(fileOf(name), text)
}
const read = <R>(copy: Copy<R>) => readCopy(root, copy, 5)
const json = (name: string) => JSON.parse(readFileSync(fileOf(name), 'utf8')) as Record<string, unknown>

/** An index of ORG, the workspace folder being `root`. */
function index(): Database {
  const db = openDatabase(join(root, 'index'))
  loadWorkspace(db, ORG)
  dbs.push(db)
  return db
}

describe('the copies’ files', () => {
  it('reads each shape back from the text it writes', () => {
    // A read's rows take the time of the read.
    writeCopyText(
      root,
      WIDTHS.name,
      WIDTHS.render([
        { block_id: A, path: 'assets/shot.png', width: 320, updated_at: 1 },
        { block_id: A, path: 'assets/other.png', width: 200, updated_at: 1 },
        { block_id: B, path: 'assets/b.png', width: 90, updated_at: 1 },
      ]),
    )
    expect(read(WIDTHS)).toMatchObject({
      kind: 'read',
      rows: [
        { block_id: A, path: 'assets/other.png', width: 200, updated_at: 5 },
        { block_id: A, path: 'assets/shot.png', width: 320, updated_at: 5 },
        { block_id: B, path: 'assets/b.png', width: 90, updated_at: 5 },
      ],
    })
  })

  it('writes stable text: sorted by key, one key a line, widths in whole pixels', () => {
    expect(
      WIDTHS.render([
        { block_id: A, path: 'assets/b.png', width: 200, updated_at: 0 },
        { block_id: A, path: 'assets/a.png', width: 320.4, updated_at: 0 },
      ]),
    ).toBe(`{\n  "${A}": {"assets/a.png": 320, "assets/b.png": 200}\n}\n`)
    expect(WIDTHS.render([])).toBe('{}\n')
  })

  it('writes and reads covers’ places to a tenth, within 0 to 100 (docs/plans/page-icons-and-covers.md, 3b)', () => {
    const text = COVER_POSITIONS.render([
      { block_id: B, path: 'assets/b.png', y: 37.46, updated_at: 0 },
      { block_id: A, path: 'assets/a b.png', y: 0, updated_at: 0 },
      { block_id: A, path: 'assets/c.png', y: 140, updated_at: 0 },
    ])
    expect(text).toBe(`{\n  "${A}": {"assets/a b.png": 0, "assets/c.png": 100},\n  "${B}": {"assets/b.png": 37.5}\n}\n`)
    put(COVER_POSITIONS.name, text)
    expect(read(COVER_POSITIONS)).toMatchObject({
      kind: 'read',
      rows: [
        { block_id: A, path: 'assets/a b.png', y: 0 },
        { block_id: A, path: 'assets/c.png', y: 100 },
        { block_id: B, path: 'assets/b.png', y: 37.5 },
      ],
    })
    // A width's file is no covers' file: its numbers read, but the open keeps each file to its own name.
    put(COVER_POSITIONS.name, '{"name": "Notes"}')
    expect(read(COVER_POSITIONS).kind).toBe('unreadable')
  })

  it('leaves out what a file can’t hold: ids that aren’t UUIDs, numbers that aren’t finite', () => {
    put(WIDTHS.name, `{"${A}": {"assets/a.png": 300, "": 1, "assets/b.png": null}, "nope": {"assets/c.png": 3}, "${B}": 5}`)
    expect(read(WIDTHS)).toMatchObject({ kind: 'read', rows: [{ block_id: A, path: 'assets/a.png', width: 300 }] })
    // What a file can't hold is never written either.
    expect(WIDTHS.render([{ block_id: 'not-a-uuid', path: 'assets/a.png', width: 1, updated_at: 0 }])).toBe('{}\n')
  })

  it('reads a missing file as missing, and a half-written or foreign one as unreadable', () => {
    expect(read(WIDTHS)).toEqual({ kind: 'missing' })
    put(WIDTHS.name, `{"${A}": {"assets/a.png":`)
    expect(read(WIDTHS).kind).toBe('unreadable')
    put(WIDTHS.name, '[1, 2]')
    expect(read(WIDTHS).kind).toBe('unreadable')
    // The settings' keys, none of which reads as a width: another file's.
    put(WIDTHS.name, '{"name": "Notes", "emoji": "📓"}')
    expect(read(WIDTHS).kind).toBe('unreadable')
    put(WIDTHS.name, '{}\n')
    expect(read(WIDTHS)).toMatchObject({ kind: 'read', rows: [] })
  })

  it('reads a settings file whose keys name no setting as another file’s (backlog #1367)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const settingsOf = (text: string) => {
      put('settings.json', text)
      return readCopies(root, 5).settings
    }
    expect(settingsOf('{"colour": "teal", "zoom": 2}\n').kind).toBe('unreadable')
    // The widths file's text, where the settings go.
    expect(settingsOf(`{"${A}": {"assets/a.png": 300}}\n`).kind).toBe('unreadable')
    expect(settingsOf('{}\n')).toMatchObject({ kind: 'read', rows: [] })
    // A setting's key whose value doesn't read is an edit by hand: that setting at its default.
    expect(settingsOf('{"name": 3}\n')).toMatchObject({ kind: 'read', rows: [] })
    // A key Aleph doesn't know beside a setting's is left out, and the setting read.
    expect(settingsOf('{"colour": "teal", "spellcheck": true}\n')).toMatchObject({ kind: 'read', rows: [{ key: '["spellcheck"]', value: 'true' }] })
    expect(errors.mock.calls.filter(([line]) => String(line).includes('.aleph/settings.json could not be read'))).toHaveLength(2)
  })

  it('writes through a temporary file renamed over the old one, and leaves nothing beside it', () => {
    writeCopyText(root, WIDTHS.name, '{}\n')
    writeCopyText(root, WIDTHS.name, WIDTHS.render([{ block_id: A, path: 'assets/a.png', width: 2, updated_at: 0 }]))
    expect(readdirSync(join(root, '.aleph'))).toEqual([WIDTHS.name])
    expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 2 } })
    // A rename that fails takes its temporary file with it.
    mkdirSync(fileOf('settings.json'))
    writeFileSync(join(fileOf('settings.json'), 'in the way'), '')
    expect(() => { writeCopyText(root, 'settings.json', '{}\n') }).toThrow()
    expect(readdirSync(join(root, '.aleph')).sort()).toEqual(['settings.json', WIDTHS.name].sort())
    // A copy in a folder of `.aleph/` has its folder made (EA14d, part 5).
    writeCopyText(root, 'graph-places/00.json', '{}\n')
    expect(readdirSync(join(root, '.aleph', 'graph-places'))).toEqual(['00.json'])
  })

  // #1400 for iCloud, which is asked for the file; #1942 for Nextcloud, which Aleph can't ask (docs/plans/sync-placeholders.md).
  for (const [service, code] of PLACEHOLDER_SERVICES) {
    it(`reads a copy ${service} keeps online only as away, and ${service === 'iCloud' ? 'asks iCloud for it once a minute (#1400)' : 'asks no one for it (#1942)'}`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const file = fileOf(WIDTHS.name)
      writeCopyText(root, WIDTHS.name, '{}\n')
      evict(file, service)
      expect(read(WIDTHS)).toEqual({ kind: 'away', code })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(service === 'iCloud' ? 'Aleph asked for it' : `Aleph can’t ask ${service} for it`))
      await Promise.resolve()
      read(WIDTHS)
      await Promise.resolve()
      expect(vi.mocked(askCloudForFile).mock.calls).toEqual(service === 'iCloud' ? [[file]] : [])
      download(file)
    })
  }

  it('reads a copy whose bytes a sync service keeps online only as away, reads none of it here, and has it downloaded (#1399)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const file = fileOf(WIDTHS.name)
    writeCopyText(root, WIDTHS.name, WIDTHS.render([{ block_id: A, path: 'assets/a.png', width: 2, updated_at: 0 }]))
    makeDataless(file)
    expect(read(WIDTHS)).toEqual({ kind: 'away', code: 'ONLINE_ONLY' })
    expect(downloadReads(file)).toBe(0)
    await vi.waitFor(() => {
      expect(downloadByReading).toHaveBeenCalledWith(file)
    })
  })
})

describe('the session’s copies', () => {
  it('writes widths a second after their last change, and at a flush', async () => {
    vi.useFakeTimers()
    try {
      const db = index()
      const copies = new WorkspaceCopies(db, root)
      copies.install()
      const width = db.prepare("INSERT OR REPLACE INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', ?, 0)")
      width.run(A, 100)
      await Promise.resolve()
      vi.advanceTimersByTime(600)
      // A second change restarts the wait.
      db.transaction(() => {
        width.run(A, 120)
        width.run(E, 90)
      })()
      await Promise.resolve()
      vi.advanceTimersByTime(999)
      expect(existsSync(fileOf(WIDTHS.name))).toBe(false)
      vi.advanceTimersByTime(1)
      expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 120 }, [E]: { 'assets/a.png': 90 } })

      db.prepare("INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', 300, 0)").run(B)
      await Promise.resolve()
      // A flush writes it now, and the wait ends.
      copies.flushLayout()
      expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 120 }, [B]: { 'assets/a.png': 300 }, [E]: { 'assets/a.png': 90 } })
      expect(vi.getTimerCount()).toBe(0)
      copies.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reconciles a file changed outside before writing: the file wins', () => {
    const db = index()
    const copies = new WorkspaceCopies(db, root)
    copies.install()
    db.prepare("INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', 1, 0)").run(A)
    copies.flushLayout(100)
    // Another writer resizes A's and sizes C's.
    put(WIDTHS.name, WIDTHS.render([{ block_id: A, path: 'assets/a.png', width: 5, updated_at: 0 }, { block_id: C, path: 'assets/c.png', width: 7, updated_at: 0 }]))
    db.prepare("INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/b.png', 3, 0)").run(B)
    copies.flushLayout(300)
    expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 5 }, [C]: { 'assets/c.png': 7 } })
  })

  it('replaces an unreadable file at its next write', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = index()
    const copies = new WorkspaceCopies(db, root)
    copies.install()
    put(WIDTHS.name, `{"${A}": {`)
    db.prepare("INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', 2, 0)").run(A)
    copies.flushLayout()
    expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 2 } })
  })

  for (const [service] of PLACEHOLDER_SERVICES) {
    it(`leaves a copy ${service} keeps online only as it is, and writes it at the first flush once it is back (${service === 'iCloud' ? '#1400' : '#1942'})`, () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const file = fileOf(WIDTHS.name)
      const db = index()
      const copies = new WorkspaceCopies(db, root)
      copies.install()
      const width = db.prepare("INSERT OR REPLACE INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', ?, 0)")
      width.run(A, 2)
      copies.flushLayout()
      expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 2 } })
      evict(file, service)
      width.run(A, 3)
      copies.flushLayout()
      expect(existsSync(file)).toBe(false)
      expect(existsSync(placeholderOf(file, service))).toBe(true)
      download(file)
      copies.flushLayout()
      expect(json(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 3 } })
      copies.close()
    })
  }

  it('a settings change after the file was filled with keys that name no setting keeps every setting, and writes them back (backlog #1367)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = index()
    const copies = new WorkspaceCopies(db, root)
    copies.install()
    writeSettingsToIndex(db, { ...DEFAULT_WORKSPACE_SETTINGS, name: 'A made-up garden', emoji: '🌵' }, 0)
    copies.flushLayout(100)
    put('settings.json', '{"colour": "teal"}\n')
    writeSettingsToIndex(db, { ...settingsFromIndex(db), spellcheck: true }, 200)
    copies.flushLayout(300)
    expect(settingsFromIndex(db)).toMatchObject({ name: 'A made-up garden', emoji: '🌵', spellcheck: true })
    expect(json('settings.json')).toEqual({ name: 'A made-up garden', emoji: '🌵', spellcheck: true })
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('settings.json could not be read; the index’s copy replaces it'), expect.any(Error))
    copies.close()
  })

  /** Copies whose settings file holds 'A made-up garden', written and recorded. */
  function written(role?: ConstructorParameters<typeof WorkspaceCopies>[2]): { db: Database; copies: WorkspaceCopies } {
    const db = index()
    const copies = new WorkspaceCopies(db, root, role)
    copies.install()
    writeSettingsToIndex(db, { ...DEFAULT_WORKSPACE_SETTINGS, name: 'A made-up garden' }, 0)
    copies.flushLayout(100)
    return { db, copies }
  }
  const byHand = (name: string): void => {
    put('settings.json', settingsFileText({ ...DEFAULT_WORKSPACE_SETTINGS, name }))
  }

  it('a check takes a name typed into the settings file by hand while the index is as the file was written (backlog #1403)', () => {
    const { db, copies } = written()
    byHand('A garden renamed by hand')
    const was = copies.checkSettings(200)
    expect(settingsFromIndex(db).name).toBe('A garden renamed by hand')
    expect(was).toMatchObject({ name: 'A made-up garden' })
    expect(readRecords(db).get('settings.json')?.sha256).toBe(hashText(readFileSync(fileOf('settings.json'), 'utf8')))
    expect(copies.checkSettings(300)).toBeNull()
    copies.close()
  })

  it('a check whose file kept its size and time reads nothing', () => {
    const { db, copies } = written()
    const T = new Date('2026-01-01T00:00:00Z')
    utimesSync(fileOf('settings.json'), T, T)
    expect(copies.checkSettings(150)).toBeNull()
    byHand('A made-up gardem')
    utimesSync(fileOf('settings.json'), T, T)
    expect(copies.checkSettings(200)).toBeNull()
    expect(settingsFromIndex(db).name).toBe('A made-up garden')
    copies.close()
  })

  it('a check takes a file with keys Aleph doesn’t know beside a setting, and the write a second later leaves the setting alone', () => {
    const { db, copies } = written()
    put('settings.json', '{"colour": "teal", "name": "A garden renamed by hand"}\n')
    copies.checkSettings(200)
    expect(settingsFromIndex(db).name).toBe('A garden renamed by hand')
    copies.flushLayout(300)
    expect(json('settings.json')).toEqual({ name: 'A garden renamed by hand' })
    copies.close()
  })

  it('a check leaves the index’s settings when the file is gone or unreadable, and the write a second later puts them back', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const how of ['gone', 'unreadable'] as const) {
      const { db, copies } = written()
      if (how === 'gone') rmSync(fileOf('settings.json'))
      else put('settings.json', '{"name": "A gar')
      expect(copies.checkSettings(200)).toBeNull()
      expect(settingsFromIndex(db).name).toBe('A made-up garden')
      copies.flushLayout(300)
      expect(json('settings.json')).toEqual({ name: 'A made-up garden' })
      copies.close()
    }
  })

  it('a check on a computer that names the file takes nothing, and records it as read (EA13c)', () => {
    const named = written({ writes: () => true, named: () => true, wrote: vi.fn() })
    byHand('A garden renamed by hand')
    expect(named.copies.checkSettings(200)).toBeNull()
    expect(settingsFromIndex(named.db).name).toBe('A made-up garden')
    expect(readRecords(named.db).get('settings.json')?.sha256).toBe(hashText(readFileSync(fileOf('settings.json'), 'utf8')))
    named.copies.close()

    const other = written({ writes: () => false, named: () => true, wrote: vi.fn() })
    const before = readRecords(other.db).get('settings.json')?.sha256
    byHand('A garden renamed by hand again')
    expect(other.copies.checkSettings(200)).toBeNull()
    expect(readRecords(other.db).get('settings.json')?.sha256).toBe(before)
    other.copies.close()
  })

  it('a check reads a settings file again once its bytes are back, whatever its size and time (#1399)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { db, copies } = written()
    copies.checkSettings(150)
    makeDataless(fileOf('settings.json'), settingsFileText({ ...DEFAULT_WORKSPACE_SETTINGS, name: 'A garden renamed by hand' }))
    expect(copies.checkSettings(200)).toBeNull()
    expect(settingsFromIndex(db).name).toBe('A made-up garden')
    expect(downloadReads(fileOf('settings.json'))).toBe(0)
    materialize(fileOf('settings.json'))
    expect(copies.checkSettings(300)).toMatchObject({ name: 'A made-up garden' })
    expect(settingsFromIndex(db).name).toBe('A garden renamed by hand')
    copies.close()
  })

  it('stops hearing once closed', async () => {
    const db = index()
    const copies = new WorkspaceCopies(db, root)
    copies.install()
    copies.close()
    db.prepare("INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, 'assets/a.png', 2, 0)").run(A)
    await Promise.resolve()
    copies.flushLayout()
    expect(existsSync(fileOf(WIDTHS.name))).toBe(false)
    expect(db.prepare("SELECT COUNT(*) FROM sqlite_temp_master WHERE type = 'trigger'").pluck().get()).toBe(0)
  })
})

describe('in a session', () => {
  const ws = () => join(root, 'workspace')
  const org = () => join(ws(), 'home.org')
  const copyIn = (name: string) => JSON.parse(readFileSync(join(ws(), '.aleph', name), 'utf8')) as unknown
  function start(): WorkspaceSession {
    mkdirSync(ws(), { recursive: true })
    if (!existsSync(org())) writeFolderText(ws(), ORG)
    const s = createWorkspaceSession(join(root, 'app'), 'build-1')
    s.open({ path: org(), dir: ws(), status: 'ready' })
    session = s
    return s
  }
  function dbOf(s: WorkspaceSession): Database {
    const ctx = s.getCtx()
    if (ctx === null) throw new Error('no workspace is open')
    return ctx.db
  }

  it('writes widths a second after their change', async () => {
    const s = start()
    setAssetWidth(present(s.getCtx()), B, 'assets/b.png', 120)
    await until(() => existsSync(join(ws(), '.aleph', WIDTHS.name)))
    expect(copyIn(WIDTHS.name)).toEqual({ [B]: { 'assets/b.png': 120 } })
  })

  it('writes a cover’s place a second after its change, keeps it at quit, and takes the file edited by hand at the next open (3b)', async () => {
    const s = start()
    setCoverPosition(present(s.getCtx()), B, 'assets/b.png', 25)
    await until(() => existsSync(join(ws(), '.aleph', COVER_POSITIONS.name)))
    expect(copyIn(COVER_POSITIONS.name)).toEqual({ [B]: { 'assets/b.png': 25 } })
    setCoverPosition(present(s.getCtx()), A, 'assets/a.png', 70)
    s.close()
    session = null
    expect(copyIn(COVER_POSITIONS.name)).toEqual({ [A]: { 'assets/a.png': 70 }, [B]: { 'assets/b.png': 25 } })
    // Another computer moved B's, with no Aleph running here: the file wins at the next open.
    writeFileSync(join(ws(), '.aleph', COVER_POSITIONS.name), `{\n  "${B}": {"assets/b.png": 60}\n}\n`)
    const again = start()
    expect(getCoverPosition(present(again.getCtx()), B, 'assets/b.png')).toBe(60)
    expect(getCoverPosition(present(again.getCtx()), A, 'assets/a.png')).toBeNull()
  })

  it('writes widths still waiting at quit', () => {
    const s = start()
    setAssetWidth(present(s.getCtx()), A, 'assets/a.png', 140)
    s.close()
    session = null
    expect(copyIn(WIDTHS.name)).toEqual({ [A]: { 'assets/a.png': 140 } })
  })

  // The open read its zone through a settings write made before the session kept its settings in the index: a file
  // that didn't read was written over with the defaults, and the open's reconcile then took them (backlog #1346).
  // A file whose keys name no setting read as every setting at its default, which the reconcile took too (backlog #1367).
  for (const how of ['broken', 'deleted', 'holding only keys Aleph doesn’t know'] as const) {
    it(`a relaunch with the settings file ${how} keeps the settings and writes them back`, () => {
      const s = start()
      writeWorkspaceSettings(ws(), { name: 'A made-up garden', emoji: '🌵' })
      s.close()
      session = null
      const file = join(ws(), '.aleph', 'settings.json')
      expect(copyIn('settings.json')).toMatchObject({ name: 'A made-up garden', emoji: '🌵' })
      if (how === 'broken') writeFileSync(file, '{"name": "A made-up gar')
      else if (how === 'deleted') rmSync(file)
      // Backlog #1367: another app's file, or a sync's, in its place.
      else writeFileSync(file, '{"colour": "teal"}\n')
      const said = vi.spyOn(console, 'log')
      const again = start()
      // The kept index serves: the open's zone is the one the index was read in.
      expect(said.mock.calls.some(([line]) => String(line).includes(': index kept in'))).toBe(true)
      expect(readWorkspaceSettings(ws())).toMatchObject({ name: 'A made-up garden', emoji: '🌵' })
      again.close()
      session = null
      expect(copyIn('settings.json')).toMatchObject({ name: 'A made-up garden', emoji: '🌵' })
    })
  }

  for (const [service] of PLACEHOLDER_SERVICES) {
    it(`a relaunch with the settings file under ${service}’s placeholder keeps the settings and its record, and writes nothing beside it (${service === 'iCloud' ? '#1400' : '#1942'})`, () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const s = start()
      writeWorkspaceSettings(ws(), { name: 'A made-up garden', emoji: '🌵' })
      s.close()
      session = null
      const file = join(ws(), '.aleph', 'settings.json')
      // The close wrote the file and recorded it: the record names this text.
      const sha256 = hashText(readFileSync(file, 'utf8'))
      evict(file, service)
      const again = start()
      expect(settingsFromIndex(dbOf(again))).toMatchObject({ name: 'A made-up garden', emoji: '🌵' })
      expect(existsSync(file)).toBe(false)
      expect(readRecords(dbOf(again)).get('settings.json')?.sha256).toBe(sha256)
      again.close()
      session = null
      download(file)
    })
  }

  it('a window’s check takes a name and a Library view typed into the settings file by hand (backlog #1403)', async () => {
    mkdirSync(ws(), { recursive: true })
    writeFolderText(ws(), ORG + h(2, 'Library', LIBRARY_BLOCK_ID))
    const s = start()
    const file = join(ws(), '.aleph', 'settings.json')
    writeWorkspaceSettings(ws(), { name: 'A made-up garden' })
    await until(() => existsSync(file) && readFileSync(file, 'utf8').includes('A made-up garden'))
    expect(getBlockView(dbOf(s), LIBRARY_BLOCK_ID)?.sort).toMatchObject({ by: 'created', desc: true })
    const held = JSON.parse(readFileSync(file, 'utf8')) as object
    writeFileSync(file, `${JSON.stringify({ ...held, name: 'A garden renamed by hand', library: { view: { sort: 'text asc' } } }, null, 2)}\n`)
    expect(readWorkspaceSettings(ws()).name).toBe('A garden renamed by hand')
    expect(getBlockView(dbOf(s), LIBRARY_BLOCK_ID)?.sort).toMatchObject({ by: 'text', desc: false })
  })
})
