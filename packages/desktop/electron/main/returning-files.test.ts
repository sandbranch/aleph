// A version of a file Aleph wrote that comes back (backlog #2019, docs/plans/returning-files.md, part two): a sync
// service's late copy, or a copy restored from a backup. Its written mark says an Aleph wrote it, so it is never read
// as an edit made outside; but the rows it holds that Aleph no longer holds live come back. A row in the Trash comes
// back through Restore, and a row deleted for good comes back from the file's text, at its place there. Everything
// else stays as Aleph has it: the text typed since, the rows added since, a row moved since. The two-computer cases
// are in gone-sync.test.ts and sync-order.test.ts, and the rebuild's in reload-rebuild.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LIBRARY_BLOCK_ID, present, type WorkspaceReload } from '@aleph/shared'
import { splitWrittenMark } from '@aleph/org'
import { blobId } from './org-file-state.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { trashBlock } from './services/trash.js'
import { deleteForGood } from './services/trash-view.js'
import { movePlacement } from './services/placement-edits.js'
import { asWindow } from './ipc/graph-changed.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil, watchArmed } from '../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

/** Each Restore the session asks for, counted. */
const restores = vi.hoisted(() => ({ calls: 0 }))
vi.mock('./services/trash.js', async (original) => {
  const real = await original<typeof import('./services/trash.js')>()
  return {
    ...real,
    restoreBlocks: (...args: Parameters<typeof real.restoreBlocks>) => {
      restores.calls++
      real.restoreBlocks(...args)
    },
  }
})

const PAGE = 'aa000000-0000-4000-a000-000000000006'
const MILK = 'aa000000-0000-4000-a000-000000000007'
const PLUMBER = 'aa000000-0000-4000-a000-000000000008'
const BOILER = 'aa000000-0000-4000-a000-00000000000a'
const TUESDAY = 'aa000000-0000-4000-a000-00000000000b'
const BOOKS = 'aa000000-0000-4000-a000-000000000009'
const NOVEMBER = 'aa000000-0000-4000-a000-00000000000c'
const drawer = (id: string, day = '2026-10-05 Mon') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [${day} 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer('aa000000-0000-4000-a000-000000000001')}** Library
${drawer(LIBRARY_BLOCK_ID)}*** A page of October
${drawer(PAGE)}**** Buy oat milk
${drawer(MILK)}**** Call the plumber
${drawer(PLUMBER)}***** Ask about the boiler
${drawer(BOILER)}***** Book a Tuesday morning
${drawer(TUESDAY)}**** Return the library books
${drawer(BOOKS)}*** A page of November
${drawer(NOVEMBER, '2026-11-05 Thu')}`

let root: string
let folder: string
let org: string
let month: string
let session: WorkspaceSession | null = null
let heard: WorkspaceReload[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-returning-files-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
  org = join(folder, 'home.org')
  month = join(folder, 'library', '2026-10.org')
  heard = []
  restores.calls = 0
})

afterEach(() => {
  session?.close()
  session = null
  vi.restoreAllMocks()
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
const contentOf = (s: WorkspaceSession, id: string) => ctxOf(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
/** The rows under `parent`, in their order. */
const childrenOf = (s: WorkspaceSession, parent: string) =>
  ctxOf(s).db.prepare('SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position, rowid').pluck().all(parent) as string[]
const parentOf = (s: WorkspaceSession, id: string) => ctxOf(s).db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(id) as string[]
const idOf = (s: WorkspaceSession, content: string) => ctxOf(s).db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().get(content) as string | undefined
const lastUnder = (s: WorkspaceSession, parent: string) =>
  ctxOf(s).db.prepare('SELECT position FROM placements WHERE parent_id = ? ORDER BY position DESC LIMIT 1').pluck().get(parent) as string
const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '')
/** How many times `text` holds the `:ID:` line of `id`. */
const idsIn = (text: string, id: string) => text.split(`:ID: ${id}\n`).length - 1
/** Whether the file's written mark names its text: Aleph wrote it as it stands. */
const markHolds = (text: string) => {
  const { body, mark } = splitWrittenMark(text)
  return mark !== null && mark === blobId(body)
}
/** Saved: the month holds what `check` asks of it, and Aleph's mark, and the save's one second has passed. */
async function saved(check: (text: string) => boolean): Promise<string> {
  await until(() => check(read(month)) && markHolds(read(month)))
  await sleep(1500)
  return read(month)
}

/** The month as Aleph writes it: the page edited, so the month's file carries Aleph's mark, as every file it wrote does. */
async function written(s: WorkspaceSession): Promise<string> {
  asWindow(1, () => updateBlock(ctxOf(s), PAGE, 'A page of October, kept', null))
  const text = await saved((t) => t.includes('A page of October, kept'))
  heard = []
  return text
}

describe('a version of a file Aleph wrote that comes back', () => {
  it('an older month put back brings back a row trashed since, keeps the edits made since, and holds each row once', async () => {
    const s = await started()
    const before = await written(s)
    asWindow(1, () => {
      trashBlock(ctxOf(s), PLUMBER)
      updateBlock(ctxOf(s), MILK, 'Buy oat milk and bread', null)
      createBlock(ctxOf(s), 'Water the plants', null, PAGE, '', { after: lastUnder(s, PAGE) })
    })
    await saved((t) => t.includes('Water the plants') && !t.includes('Call the plumber'))
    const water = present(idOf(s, 'Water the plants'))

    writeFileSync(month, before)
    await until(() => live(s, PLUMBER), 8000)
    expect(live(s, BOILER) && live(s, TUESDAY)).toBe(true)
    expect(contentOf(s, MILK)).toBe('Buy oat milk and bread')
    expect(live(s, water) && live(s, BOOKS)).toBe(true)
    expect(ctxOf(s).db.prepare('SELECT count(*) FROM trash WHERE block_id = ?').pluck().get(PLUMBER)).toBe(0)
    const text = await saved((t) => t.includes('Call the plumber') && t.includes('Water the plants'))
    for (const id of [PAGE, MILK, PLUMBER, BOILER, TUESDAY, BOOKS, water]) expect(idsIn(text, id), id).toBe(1)
    expect(text).toContain('Buy oat milk and bread')
  }, 40_000)

  it('a row deleted for good since comes back where the file has it, with its rows, and the windows hear an update from the file', async () => {
    const s = await started()
    const before = await written(s)
    asWindow(1, () => {
      trashBlock(ctxOf(s), PLUMBER)
    })
    asWindow(1, () => {
      deleteForGood(ctxOf(s), [PLUMBER])
    })
    expect(ctxOf(s).db.prepare('SELECT count(*) FROM blocks WHERE id IN (?, ?, ?)').pluck().get(PLUMBER, BOILER, TUESDAY)).toBe(0)
    await saved((t) => !t.includes('Call the plumber'))
    heard = []

    writeFileSync(month, before)
    await until(() => live(s, PLUMBER) && live(s, BOILER) && live(s, TUESDAY), 8000)
    expect(childrenOf(s, PAGE)).toEqual([MILK, PLUMBER, BOOKS])
    expect(childrenOf(s, PLUMBER)).toEqual([BOILER, TUESDAY])
    await until(() => heard.length > 0, 5000)
    expect(heard).toHaveLength(1)
    expect(heard[0]?.headings).toBeGreaterThanOrEqual(1)
    const text = await saved((t) => t.includes('Call the plumber'))
    for (const id of [PAGE, MILK, PLUMBER, BOILER, TUESDAY, BOOKS]) expect(idsIn(text, id), id).toBe(1)
  }, 40_000)

  it('a row moved to another month since stays there only', async () => {
    const s = await started()
    const before = await written(s)
    const november = join(folder, 'library', '2026-11.org')
    const placement = ctxOf(s).db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(BOOKS) as string
    asWindow(1, () => movePlacement(ctxOf(s), placement, NOVEMBER, 'a0'))
    await until(() => read(november).includes('Return the library books'))
    await saved((t) => !t.includes('Return the library books'))

    writeFileSync(month, before)
    await sleep(4000)
    expect(parentOf(s, BOOKS)).toEqual([NOVEMBER])
    expect(live(s, BOOKS)).toBe(true)
    await until(() => markHolds(read(month)), 5000)
    expect(idsIn(read(month), BOOKS)).toBe(0)
    expect(idsIn(read(november), BOOKS)).toBe(1)
  }, 40_000)

  it('an older file put back while an edit waits unsaved keeps the edit and brings the row back', async () => {
    const s = await started()
    const before = await written(s)
    asWindow(1, () => {
      trashBlock(ctxOf(s), PLUMBER)
    })
    asWindow(1, () => {
      deleteForGood(ctxOf(s), [PLUMBER])
    })
    await saved((t) => !t.includes('Call the plumber'))

    // In one tick: the edit is unsaved when the file arrives.
    asWindow(1, () => updateBlock(ctxOf(s), MILK, 'Buy oat milk and bread', null))
    writeFileSync(month, before)
    await until(() => live(s, PLUMBER) && live(s, BOILER) && live(s, TUESDAY), 8000)
    expect(contentOf(s, MILK)).toBe('Buy oat milk and bread')
    const text = await saved((t) => t.includes('Call the plumber') && t.includes('Buy oat milk and bread'))
    for (const id of [PAGE, MILK, PLUMBER, BOILER, TUESDAY, BOOKS]) expect(idsIn(text, id), id).toBe(1)
  }, 40_000)

  it('a file another Aleph wrote that brings nothing back is taken as before, with no toast and no restore', async () => {
    const s = await started()
    const before = await written(s)
    asWindow(1, () => updateBlock(ctxOf(s), MILK, 'Buy oat milk and bread', null))
    await saved((t) => t.includes('Buy oat milk and bread'))
    heard = []

    writeFileSync(month, before)
    await sleep(3000)
    expect(heard).toEqual([])
    expect(restores.calls).toBe(0)
    expect(contentOf(s, MILK)).toBe('Buy oat milk and bread')
    await until(() => read(month).includes('Buy oat milk and bread') && markHolds(read(month)), 5000)
  }, 40_000)

  it('an older month put back while Aleph was closed is left to the session at the open, which brings its rows back', async () => {
    const first = await started()
    const before = await written(first)
    asWindow(1, () => {
      trashBlock(ctxOf(first), PLUMBER)
      updateBlock(ctxOf(first), MILK, 'Buy oat milk and bread', null)
    })
    await saved((t) => t.includes('Buy oat milk and bread') && !t.includes('Call the plumber'))
    first.close()
    session = null

    writeFileSync(month, before)
    const s = await started()
    await until(() => live(s, PLUMBER), 10_000)
    expect(live(s, BOILER) && live(s, TUESDAY)).toBe(true)
    expect(contentOf(s, MILK)).toBe('Buy oat milk and bread')
    const text = await saved((t) => t.includes('Call the plumber') && t.includes('Buy oat milk and bread'))
    for (const id of [PAGE, MILK, PLUMBER, BOILER, TUESDAY, BOOKS]) expect(idsIn(text, id), id).toBe(1)
  }, 40_000)
})
