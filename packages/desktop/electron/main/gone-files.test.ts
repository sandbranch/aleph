// A file that goes away from the folder keeps every row (backlog #2019, docs/plans/returning-files.md, part one):
// absence carries no content, so a recorded org file the folder lacks never takes its rows out of the index. It is
// gone for a minute (`ALEPH_GONE_MS` here), and then the computer that writes the files writes it again from the
// index, unless `home.org` is missing too or a sync service's placeholder stands beside it. An edit to its rows
// writes it at once. The two-computer cases are in gone-sync.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LIBRARY_BLOCK_ID, present, type WorkspaceReload } from '@aleph/shared'
import { splitWrittenMark } from '@aleph/org'
import { blobId } from './org-file-state.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { trashBlock } from './services/trash.js'
import { asWindow } from './ipc/graph-changed.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil, watchArmed } from '../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const OTHER = 'aa000000-0000-4000-a000-000000000002'
const PAGE = 'aa000000-0000-4000-a000-000000000006'
const ROWS = {
  'aa000000-0000-4000-a000-000000000007': 'Buy oat milk',
  'aa000000-0000-4000-a000-000000000008': 'Call the plumber',
  'aa000000-0000-4000-a000-000000000009': 'Return the library books',
} as const
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}*** Another note
${drawer(OTHER)}** Library
${drawer(LIBRARY_BLOCK_ID)}*** A page of October
${drawer(PAGE)}${Object.entries(ROWS)
  .map(([id, text]) => `**** ${text}\n${drawer(id)}`)
  .join('')}`

let root: string
let folder: string
let org: string
let month: string
let session: WorkspaceSession | null = null
let heard: WorkspaceReload[] = []
let logged: string[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-gone-files-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
  org = join(folder, 'home.org')
  month = join(folder, 'library', '2026-10.org')
  heard = []
  logged = []
  const log = console.log.bind(console)
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
    log(...args)
  })
})

afterEach(() => {
  session?.close()
  session = null
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

/** Open, and let the watch start: macOS can drop an event that close to it. */
async function started(): Promise<WorkspaceSession> {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, (r) => {
    heard.push(r)
  })
  s.open({ path: org, dir: folder, status: 'ready' })
  session = s
  await watchArmed(folder)
  return s
}

const until = (check: () => boolean, ms = 15_000) => waitUntil(check, ms, 50)
const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
/** Whether the index holds the block `id` out of the Trash. */
const live = (s: WorkspaceSession, id: string) =>
  ctxOf(s).db.prepare('SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)').get(id) !== undefined
const pageLive = (s: WorkspaceSession) => live(s, PAGE) && Object.keys(ROWS).every((id) => live(s, id))
const holdsRows = (text: string) => Object.values(ROWS).every((row) => text.includes(row))
/** Whether the file's written mark names its text: Aleph wrote it as it stands. */
const markHolds = (text: string) => {
  const { body, mark } = splitWrittenMark(text)
  return mark !== null && mark === blobId(body)
}

/** The month as Aleph writes it: the page edited, so the month's file carries Aleph's mark, as every file it wrote does. */
async function written(s: WorkspaceSession): Promise<string> {
  asWindow(1, () => updateBlock(ctxOf(s), PAGE, 'A page of October, kept', null))
  await until(() => existsSync(month) && readFileSync(month, 'utf8').includes('A page of October, kept') && markHolds(readFileSync(month, 'utf8')))
  await sleep(1500)
  heard = []
  return readFileSync(month, 'utf8')
}

describe('a file gone from the folder', () => {
  it('a month’s file that goes away and comes back unchanged keeps every row, in the index and in the file', async () => {
    const s = await started()
    const before = await written(s)
    const aside = join(root, '2026-10.org')
    renameSync(month, aside)
    await sleep(3000)
    expect(pageLive(s)).toBe(true)
    expect(heard).toEqual([])
    renameSync(aside, month)
    await sleep(3000)
    expect(pageLive(s)).toBe(true)
    expect(readFileSync(month, 'utf8')).toBe(before)
  }, 30_000)

  it('a month’s file gone for good is written again from the index once the wait is out', async () => {
    vi.stubEnv('ALEPH_GONE_MS', '1500')
    const s = await started()
    await written(s)
    rmSync(month)
    const end = Date.now() + 12_000
    while (!existsSync(month)) {
      expect(pageLive(s)).toBe(true)
      if (Date.now() > end) throw new Error('the month was not written again')
      await sleep(100)
    }
    await until(() => holdsRows(readFileSync(month, 'utf8')) && markHolds(readFileSync(month, 'utf8')), 5000)
    expect(pageLive(s)).toBe(true)
  }, 40_000)

  it('a row typed in the page of a gone month writes the file again at once', async () => {
    // Every save asks the folder again as it lands, so a missing file that counted as changed outside would refuse it.
    vi.stubEnv('ALEPH_SAVE_ASK_AGAIN_MS', '0')
    const s = await started()
    await written(s)
    rmSync(month)
    await sleep(1000)
    const last = ctxOf(s).db.prepare('SELECT position FROM placements WHERE parent_id = ? ORDER BY position DESC LIMIT 1').pluck().get(PAGE) as string
    asWindow(1, () => createBlock(ctxOf(s), 'Water the plants', null, PAGE, '', { after: last }))
    await until(() => existsSync(month) && holdsRows(readFileSync(month, 'utf8')) && readFileSync(month, 'utf8').includes('Water the plants'), 5000)
    expect(pageLive(s)).toBe(true)
    expect(logged.filter((line) => /a save found .* changed outside Aleph/u.test(line))).toEqual([])
  }, 30_000)

  it('a month kept online only by a Nextcloud placeholder is never written over', async () => {
    vi.stubEnv('ALEPH_GONE_MS', '1500')
    const s = await started()
    const before = await written(s)
    const aside = join(root, '2026-10.org')
    renameSync(month, aside)
    writeFileSync(`${month}.nextcloud`, '')
    await sleep(5000)
    expect(existsSync(month)).toBe(false)
    expect(pageLive(s)).toBe(true)
    rmSync(`${month}.nextcloud`)
    renameSync(aside, month)
    await sleep(3000)
    expect(pageLive(s)).toBe(true)
    expect(readFileSync(month, 'utf8')).toBe(before)
  }, 30_000)

  it('a gone home.org is waited for, and nothing is written back', async () => {
    vi.stubEnv('ALEPH_GONE_MS', '1000')
    const s = await started()
    await written(s)
    const home = readFileSync(org)
    rmSync(org)
    await sleep(4000)
    expect(existsSync(org)).toBe(false)
    expect(live(s, NOTE) && live(s, OTHER)).toBe(true)
    writeFileSync(org, home)
    await sleep(3000)
    expect(heard).toEqual([])
    expect(live(s, NOTE) && live(s, OTHER)).toBe(true)
  }, 30_000)

  it('a month Aleph emptied stays removed after the wait', async () => {
    vi.stubEnv('ALEPH_GONE_MS', '1000')
    const s = await started()
    await written(s)
    asWindow(1, () => {
      trashBlock(ctxOf(s), PAGE)
    })
    await until(() => !existsSync(month))
    await sleep(4000)
    expect(existsSync(month)).toBe(false)
  }, 30_000)

  it('a month’s file gone while Aleph was closed keeps its rows at the next open, and is back once the wait is out', async () => {
    const first = await started()
    await written(first)
    first.close()
    session = null
    rmSync(month)
    vi.stubEnv('ALEPH_GONE_MS', '1500')
    const s = await started()
    expect(pageLive(s)).toBe(true)
    await until(() => existsSync(month), 12_000)
    await until(() => holdsRows(readFileSync(month, 'utf8')) && markHolds(readFileSync(month, 'utf8')), 5000)
    expect(pageLive(s)).toBe(true)
  }, 40_000)
})
