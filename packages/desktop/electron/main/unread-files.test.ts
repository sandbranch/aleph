// A file or a folder the reload can't read keeps its rows (macedotavares/aleph-backlog#1345,
// docs/plans/unread-files.md). Only a missing file is gone: one whose read fails with any other error, or a place
// (`calendar/`, `library/`) that won't list, is unread. Its rows, its record and Aleph's copy stay; the failure is
// logged once, and its end once; the session reads it again on later passes with a growing wait; and no save
// writes over it, holding it back in `org_files_ahead` until it reads, when the reload merges what changed outside
// with what Aleph held, by heading.
//
// On `live-reload.test.ts`'s harness (the session in this process, its real watch and poll), with `found-reload.test.ts`'s
// workspace: two notes on Home and a Library page in October. The failures are the mock's (`unreadable-files.ts`),
// which fails for root too.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, ROOT_BLOCK_ID } from '@aleph/org'
import type { UnreadFile, WorkspaceReload } from '@aleph/shared'
import { readOrgFileRecords } from './org-file-state.js'
import { serializeWorkspace } from './org-sync/sync.js'
import { readFolderText, writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { positionAfterLast } from './services/positions.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil, watchArmed } from '../../test-support/session-waits.js'
import { readAttempts, readEverything, refuseList, refuseReads } from '../../test-support/unreadable-files.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'
import { downloadReads, forgetDataless, isMadeDataless, makeDataless, materialize } from '../../test-support/dataless-files.js'
import { askCloudForFile, downloadByReading, isOnlineOnly } from './platform.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node:fs', async (original) =>
  (await import('../../test-support/dataless-files.js')).withDataless(
    (await import('../../test-support/unreadable-files.js')).withUnreadable(await original<typeof import('node:fs')>()),
  ),
)
// No test can reach iCloud (#1363) or another sync service (#1399): a case brings an evicted or dataless file back itself.
vi.mock('./platform.js', async (original) => ({
  ...(await original<typeof import('./platform.js')>()),
  askCloudForFile: vi.fn(),
  isOnlineOnly: vi.fn(),
  downloadByReading: vi.fn(),
}))

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const OTHER = 'aa000000-0000-4000-a000-000000000002'
const PAGE = 'aa000000-0000-4000-a000-000000000003'
const SECOND = 'aa000000-0000-4000-a000-000000000004'
const MONTH = 'library/2026-10.org'
const drawer = (id: string, created = '[2026-10-05 Mon 09:00]') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n:END:\n`
/** Two notes on Home, and a Library page made in October: two files a change can land in. */
const ORG =
  `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** A note worth keeping\n${drawer(NOTE)}*** Another note\n${drawer(OTHER)}` +
  `** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${drawer(PAGE)}`

let root: string
let folder: string
let org: string
let month: string
let session: WorkspaceSession | null = null
let heard: WorkspaceReload[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-unread-files-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
  org = join(folder, 'home.org')
  month = join(folder, MONTH)
  heard = []
  vi.mocked(isOnlineOnly).mockImplementation(isMadeDataless)
})

afterEach(() => {
  readEverything()
  forgetDataless()
  vi.mocked(askCloudForFile).mockReset()
  vi.mocked(isOnlineOnly).mockReset()
  vi.mocked(downloadByReading).mockReset()
  session?.close()
  session = null
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** A session over the folder, opened, its watch started: macOS can drop an event that close to it. */
async function started(): Promise<WorkspaceSession> {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, (r) => void heard.push(r))
  s.open({ path: org, dir: folder, status: 'ready' })
  session = s
  await waitUntil(() => s.getCtx() !== null)
  await watchArmed(folder)
  return s
}

/** As `started`, with the listener that hears the unread files (#1362) as the session's last parameter. */
async function startedHearing(hear: (files: UnreadFile[]) => boolean, dir = root): Promise<WorkspaceSession> {
  const s = createWorkspaceSession(
    join(dir, 'app'),
    'build-1',
    undefined,
    (r) => void heard.push(r),
    undefined,
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    hear,
  )
  s.open({ path: org, dir: folder, status: 'ready' })
  session = s
  await waitUntil(() => s.getCtx() !== null)
  await watchArmed(folder)
  return s
}

const ctxOf = (s: WorkspaceSession) => {
  const ctx = s.getCtx()
  if (ctx === null) throw new Error('the session has no index open')
  return ctx
}
const contentOf = (s: WorkspaceSession, id: string) => ctxOf(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
const ahead = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT path FROM org_files_ahead ORDER BY path').pluck().all() as string[]
const lines = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.map((call) => String(call[0]))
/** The lines that say `what` could not be read. */
const unreadLines = (log: { mock: { calls: unknown[][] } }, what: string) =>
  lines(log).filter((line) => line.includes(what) && line.includes('could not be read'))
/** The lines that say `what` reads again. */
const readsAgain = (log: { mock: { calls: unknown[][] } }, what: string) => lines(log).filter((line) => line.includes(what) && line.includes('reads again'))

describe('a file or a folder the reload cannot read (#1345)', () => {
  it('a month that won’t read keeps its page, is read again with a growing wait, and loads once it reads', { timeout: 40_000 }, async () => {
    const s = await started()
    const error = vi.spyOn(console, 'error')
    const warn = vi.spyOn(console, 'warn')
    const recorded = readOrgFileRecords(ctxOf(s).db).get(MONTH)
    expect(recorded).toBeDefined()
    const edited = readFileSync(month, 'utf8').replace('A page of October', 'A page, edited in Emacs')
    refuseReads(month)
    writeFileSync(month, edited)
    await waitUntil(() => unreadLines(error, MONTH).length > 0, 8000)
    await sleep(12_000)
    // The page stands as the index held it, the month's record as it was.
    expect(contentOf(s, PAGE)).toBe('A page of October')
    expect(readOrgFileRecords(ctxOf(s).db).get(MONTH)?.blob).toBe(recorded?.blob)
    expect(heard).toHaveLength(0)
    // Logged once; read again after 5 s, then after 10.
    expect(unreadLines(error, MONTH)).toHaveLength(1)
    expect(readAttempts(month)).toBeGreaterThanOrEqual(2)
    expect(readAttempts(month)).toBeLessThanOrEqual(3)
    readEverything()
    await waitUntil(() => contentOf(s, PAGE) === 'A page, edited in Emacs', 15_000)
    expect(readsAgain(warn, MONTH)).toHaveLength(1)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a Library folder that won’t list keeps its pages while Home reloads, and reloads nothing once it lists', { timeout: 20_000 }, async () => {
    const s = await started()
    const error = vi.spyOn(console, 'error')
    const recorded = readOrgFileRecords(ctxOf(s).db).get(MONTH)
    expect(recorded).toBeDefined()
    refuseList(join(folder, 'library'))
    writeFileSync(org, readFileSync(org, 'utf8').replace('Another note', 'Another note, from Emacs'))
    await waitUntil(() => heard.length > 0, 8000)
    expect(contentOf(s, OTHER)).toBe('Another note, from Emacs')
    expect(contentOf(s, PAGE)).toBe('A page of October')
    expect(readOrgFileRecords(ctxOf(s).db).get(MONTH)).toEqual(recorded)
    expect(unreadLines(error, 'library/')).toHaveLength(1)
    readEverything()
    await sleep(6000)
    expect(heard).toHaveLength(1)
    expect(contentOf(s, PAGE)).toBe('A page of October')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a save holds back a month that won’t read, and writes it once it reads, merged with what changed outside', { timeout: 40_000 }, async () => {
    const s = await started()
    const error = vi.spyOn(console, 'error')
    const outside = `${readFileSync(month, 'utf8')}* A second page, added in Emacs\n${drawer(SECOND, '[2026-10-06 Tue 09:00]')}`
    refuseReads(month)
    writeFileSync(month, outside)
    await waitUntil(() => unreadLines(error, MONTH).length > 0, 8000)
    updateBlock(ctxOf(s), PAGE, 'A page typed in Aleph', null)
    updateBlock(ctxOf(s), NOTE, 'A note typed in Aleph', null)
    await waitUntil(() => readFileSync(org, 'utf8').includes('A note typed in Aleph'), 8000)
    // Home is written; the month waits, held back.
    expect(ahead(s)).toEqual([MONTH])
    readEverything()
    expect(readFileSync(month, 'utf8')).toBe(outside)
    await waitUntil(() => {
      const text = readFileSync(month, 'utf8')
      return text.includes('* A page typed in Aleph\n') && text.includes('* A second page, added in Emacs\n')
    }, 15_000)
    await waitUntil(() => ahead(s).length === 0, 4000)
    expect(contentOf(s, SECOND)).toBe('A second page, added in Emacs')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('the idle check’s full render leaves a held month out: no divergence is reported for it (#1361)', { timeout: 60_000 }, async () => {
    const s = await started()
    const error = vi.spyOn(console, 'error')
    const outside = readFileSync(month, 'utf8').replace('A page of October', 'A page, edited in Emacs')
    refuseReads(month)
    writeFileSync(month, outside)
    await waitUntil(() => unreadLines(error, MONTH).length > 0, 8000)
    updateBlock(ctxOf(s), PAGE, 'A page typed in Aleph', null)
    updateBlock(ctxOf(s), NOTE, 'A note typed in Aleph', null)
    await waitUntil(() => readFileSync(org, 'utf8').includes('A note typed in Aleph'), 8000)
    expect(ahead(s)).toEqual([MONTH])
    // Home's record made to name another text, as a save gone astray leaves it: the idle check finds it apart
    // and takes the full render, which renders the held month too.
    ctxOf(s).db.prepare('UPDATE org_files SET blob = ? WHERE path = ?').run('0'.repeat(40), 'home.org')
    const divergences = (path: string) => lines(error).filter((line) => line.includes(`the save of ${path} differs`))
    await waitUntil(() => divergences('home.org').length > 0, 40_000)
    expect(divergences(MONTH)).toEqual([])
    // The month stays held back, its file as Emacs left it.
    expect(ahead(s)).toEqual([MONTH])
    readEverything()
    expect(readFileSync(month, 'utf8')).toBe(outside)
  })
})

describe('the window hears of a file it can’t read (#1362)', () => {
  it('hears once for a month that keeps failing, and says nothing when it fails again after a read', { timeout: 60_000 }, async () => {
    const hear = vi.fn<(files: UnreadFile[]) => boolean>(() => true)
    const s = await startedHearing(hear)
    const warn = vi.spyOn(console, 'warn')
    const original = readFileSync(month, 'utf8')
    const edit = (text: string) => original.replace('A page of October', text)
    refuseReads(month)
    writeFileSync(month, edit('A page edited once'))
    await waitUntil(() => hear.mock.calls.length > 0, 10_000)
    expect(hear.mock.calls).toEqual([[[{ path: MONTH, code: 'EACCES' }]]])
    await sleep(12_000)
    expect(readAttempts(month)).toBeGreaterThanOrEqual(2)
    expect(hear).toHaveBeenCalledTimes(1)
    readEverything()
    await waitUntil(() => readsAgain(warn, MONTH).length > 0, 15_000)
    refuseReads(month)
    writeFileSync(month, edit('A page edited twice'))
    await sleep(14_000)
    expect(hear).toHaveBeenCalledTimes(1)
    expect(s.getCtx()).not.toBeNull()
  })

  it('keeps what an open could not read for the first window to ask', { timeout: 40_000 }, async () => {
    const first = await startedHearing(() => true)
    first.close()
    session = null
    writeFileSync(month, readFileSync(month, 'utf8').replace('A page of October', 'A page edited'))
    refuseReads(month)
    const hear = vi.fn<(files: UnreadFile[]) => boolean>(() => false)
    const s = await startedHearing(hear)
    expect(hear.mock.calls).toEqual([[[{ path: MONTH, code: 'EACCES' }]]])
    expect(s.takeUnread()).toEqual([{ path: MONTH, code: 'EACCES' }])
    expect(s.takeUnread()).toEqual([])
  })
})

// #1363 for iCloud, which Aleph asks for the file; #1942 for Nextcloud, which it can't ask (docs/plans/sync-placeholders.md).
for (const [service, code] of [
  ['iCloud', 'CLOUD_ONLY'],
  ['Nextcloud', 'NEXTCLOUD_ONLY'],
] as const) {
  const asks = service === 'iCloud'
  /** Whether the service was asked for the month: iCloud is, Nextcloud never. */
  const askedRight = () => {
    if (asks) expect(askCloudForFile).toHaveBeenCalledWith(month)
    else expect(askCloudForFile).not.toHaveBeenCalled()
  }
  describe(`a file ${service} keeps online only (${asks ? '#1363' : '#1942'})`, () => {
    it(
      `keeps its page while ${service} keeps the month, ${asks ? 'asks for it' : 'asks no one for it'}, and reads it once it is back`,
      { timeout: 40_000 },
      async () => {
        const s = await started()
        const error = vi.spyOn(console, 'error')
        const warn = vi.spyOn(console, 'warn')
        const recorded = readOrgFileRecords(ctxOf(s).db).get(MONTH)
        expect(recorded).toBeDefined()
        const edited = readFileSync(month, 'utf8').replace('A page of October', 'A page, edited on another Mac')
        evict(month, service)
        await waitUntil(() => unreadLines(error, MONTH).some((line) => line.includes(code)), 8000)
        askedRight()
        await sleep(6000)
        // The page stands as the index held it, the month's record as it was.
        expect(contentOf(s, PAGE)).toBe('A page of October')
        expect(readOrgFileRecords(ctxOf(s).db).get(MONTH)).toEqual(recorded)
        expect(heard).toHaveLength(0)
        download(month, edited)
        await waitUntil(() => contentOf(s, PAGE) === 'A page, edited on another Mac', 15_000)
        expect(readsAgain(warn, MONTH)).toHaveLength(1)
        expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
      },
    )

    it(`a save holds back the month while ${service} keeps it, and writes it once it is back`, { timeout: 40_000 }, async () => {
      const s = await started()
      const error = vi.spyOn(console, 'error')
      evict(month, service)
      await waitUntil(() => unreadLines(error, MONTH).some((line) => line.includes(code)), 8000)
      updateBlock(ctxOf(s), PAGE, 'A page typed in Aleph', null)
      updateBlock(ctxOf(s), NOTE, 'A note typed in Aleph', null)
      await waitUntil(() => readFileSync(org, 'utf8').includes('A note typed in Aleph'), 8000)
      // Home is written; the month waits, held back, and nothing is written beside its placeholder.
      expect(ahead(s)).toEqual([MONTH])
      expect(existsSync(month)).toBe(false)
      expect(existsSync(placeholderOf(month, service))).toBe(true)
      download(month)
      await waitUntil(() => existsSync(month) && readFileSync(month, 'utf8').includes('* A page typed in Aleph\n'), 15_000)
      await waitUntil(() => ahead(s).length === 0, 4000)
      expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    })

    it(`tells the window only once the month has stayed with ${service} a minute, and once`, { timeout: 150_000 }, async () => {
      const hear = vi.fn<(files: UnreadFile[]) => boolean>(() => true)
      await startedHearing(hear)
      const warn = vi.spyOn(console, 'warn')
      const evicted = Date.now()
      evict(month, service)
      await sleep(15_000)
      expect(hear).not.toHaveBeenCalled()
      await waitUntil(() => hear.mock.calls.length > 0, 90_000)
      expect(hear.mock.calls).toEqual([[[{ path: MONTH, code }]]])
      expect(Date.now() - evicted).toBeGreaterThanOrEqual(60_000)
      download(month)
      await waitUntil(() => readsAgain(warn, MONTH).length > 0, 15_000)
      expect(hear).toHaveBeenCalledTimes(1)
    })

    it(
      `an open that finds the month with ${service} keeps its page, ${asks ? 'asks for it' : 'asks no one for it'}, and tells no window yet`,
      { timeout: 40_000 },
      async () => {
        const first = await startedHearing(() => true)
        first.close()
        session = null
        evict(month, service)
        const hear = vi.fn<(files: UnreadFile[]) => boolean>(() => true)
        const s = await startedHearing(hear)
        const warn = vi.spyOn(console, 'warn')
        expect(contentOf(s, PAGE)).toBe('A page of October')
        askedRight()
        expect(hear).not.toHaveBeenCalled()
        expect(s.takeUnread()).toEqual([])
        download(month)
        await waitUntil(() => readsAgain(warn, MONTH).length > 0, 15_000)
      },
    )

    it(
      `a row typed in a page of the month while ${service} keeps it lands in the file once it is back, and nothing is written beside the placeholder`,
      { timeout: 40_000 },
      async () => {
        const s = await started()
        const error = vi.spyOn(console, 'error')
        evict(month, service)
        await waitUntil(() => unreadLines(error, MONTH).some((line) => line.includes(code)), 8000)
        const row = createBlock(ctxOf(s), 'Buy oat milk', null, PAGE, positionAfterLast(ctxOf(s).db, PAGE))
        await sleep(3000)
        expect(existsSync(month)).toBe(false)
        expect(readdirSync(join(folder, 'library')).filter((name) => name.includes('2026-10'))).toEqual([basename(placeholderOf(month, service))])
        download(month)
        const once = (text: string, what: string) => text.split(what).length - 1 === 1
        await waitUntil(() => {
          const text = existsSync(month) ? readFileSync(month, 'utf8') : ''
          return once(text, `:ID: ${PAGE}\n`) && once(text, `:ID: ${row.block.id}\n`) && once(text, ' Buy oat milk\n')
        }, 10_000)
        expect(contentOf(s, row.block.id)).toBe('Buy oat milk')
        expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
      },
    )
  })
}

describe('a file whose bytes a sync service keeps online only (#1399)', () => {
  const editedMonth = () => readFileSync(month, 'utf8').replace('A page of October', 'A page, edited on another Mac')

  it('keeps its page while its bytes are online only, has it downloaded, and reads it once it is down', { timeout: 40_000 }, async () => {
    const s = await started()
    const error = vi.spyOn(console, 'error')
    const warn = vi.spyOn(console, 'warn')
    const recorded = readOrgFileRecords(ctxOf(s).db).get(MONTH)
    expect(recorded).toBeDefined()
    const edited = editedMonth()
    makeDataless(month, edited)
    await waitUntil(() => unreadLines(error, MONTH).some((line) => line.includes('ONLINE_ONLY')), 8000)
    expect(downloadByReading).toHaveBeenCalledWith(month)
    await sleep(6000)
    // The page stands as the index held it, the month's record as it was, and nothing here read it.
    expect(contentOf(s, PAGE)).toBe('A page of October')
    expect(readOrgFileRecords(ctxOf(s).db).get(MONTH)).toEqual(recorded)
    expect(heard).toHaveLength(0)
    expect(downloadReads(month)).toBe(0)
    materialize(month)
    await waitUntil(() => contentOf(s, PAGE) === 'A page, edited on another Mac', 15_000)
    expect(readsAgain(warn, MONTH)).toHaveLength(1)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a save holds back the month while its bytes are online only, and writes it once it is down', { timeout: 40_000 }, async () => {
    const s = await started()
    const error = vi.spyOn(console, 'error')
    makeDataless(month)
    await waitUntil(() => unreadLines(error, MONTH).some((line) => line.includes('ONLINE_ONLY')), 8000)
    updateBlock(ctxOf(s), PAGE, 'A page typed in Aleph', null)
    updateBlock(ctxOf(s), NOTE, 'A note typed in Aleph', null)
    await waitUntil(() => readFileSync(org, 'utf8').includes('A note typed in Aleph'), 8000)
    // Home is written; the month waits, held back, its bytes still online only and unread here.
    expect(ahead(s)).toEqual([MONTH])
    expect(isMadeDataless(month)).toBe(true)
    expect(downloadReads(month)).toBe(0)
    materialize(month)
    await waitUntil(() => readFileSync(month, 'utf8').includes('* A page typed in Aleph\n'), 15_000)
    await waitUntil(() => ahead(s).length === 0, 4000)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it(
    'an open that finds the month changed while its bytes are online only keeps its page, has it downloaded, and tells no window yet',
    { timeout: 40_000 },
    async () => {
      const first = await startedHearing(() => true)
      first.close()
      session = null
      makeDataless(month, editedMonth())
      const hear = vi.fn<(files: UnreadFile[]) => boolean>(() => true)
      const s = await startedHearing(hear)
      expect(contentOf(s, PAGE)).toBe('A page of October')
      expect(downloadByReading).toHaveBeenCalledWith(month)
      expect(hear).not.toHaveBeenCalled()
      expect(downloadReads(month)).toBe(0)
      materialize(month)
      await waitUntil(() => contentOf(s, PAGE) === 'A page, edited on another Mac', 15_000)
    },
  )

  it('tells the window only once the month has stayed online only a minute, and once', { timeout: 150_000 }, async () => {
    const hear = vi.fn<(files: UnreadFile[]) => boolean>(() => true)
    await startedHearing(hear)
    const warn = vi.spyOn(console, 'warn')
    const changed = Date.now()
    makeDataless(month, editedMonth())
    await sleep(15_000)
    expect(hear).not.toHaveBeenCalled()
    await waitUntil(() => hear.mock.calls.length > 0, 90_000)
    expect(hear.mock.calls).toEqual([[[{ path: MONTH, code: 'ONLINE_ONLY' }]]])
    expect(Date.now() - changed).toBeGreaterThanOrEqual(60_000)
    materialize(month)
    await waitUntil(() => readsAgain(warn, MONTH).length > 0, 15_000)
    expect(hear).toHaveBeenCalledTimes(1)
  })
})
