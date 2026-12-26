// A file that goes away and comes back, with two computers and a stand-in sync between them (backlog #2019,
// docs/plans/returning-files.md): the sync carries a delete across, and puts the file back on both copies. Neither
// computer reads the absence as a delete, so every row stays in both indexes and both files, whichever computer the
// file went away on. The one-computer cases are in gone-files.test.ts. An older version of the month put back on the
// computer that doesn't write the files brings back a row trashed since, on both (part two), whether the writer reads
// it or that computer takes the role first; the one-computer cases of part two are in returning-files.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asWindow } from './ipc/graph-changed.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { trashBlock } from './services/trash.js'
import { LIBRARY_BLOCK_ID, present } from '@aleph/shared'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { FolderSync } from '../../test-support/folder-sync.js'
import { sleep, waitUntil, watchArmed } from '../../test-support/session-waits.js'
import { download, evict, placeholderOf } from '../../test-support/icloud-placeholders.js'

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
const MONTH = join('library', '2026-10.org')

let root: string
const open: WorkspaceSession[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-gone-sync-'))
})

afterEach(() => {
  for (const s of open.splice(0)) s.close()
  rmSync(root, { recursive: true, force: true })
})

const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
/** Whether the index holds the block `id` out of the Trash. */
const live = (s: WorkspaceSession, id: string) =>
  ctxOf(s).db.prepare('SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)').get(id) !== undefined
const pageLive = (s: WorkspaceSession) => live(s, PAGE) && Object.keys(ROWS).every((id) => live(s, id))
/** A write from a window: your gesture on that computer. */
const typeOn = (s: WorkspaceSession, id: string, text: string) => asWindow(1, () => updateBlock(ctxOf(s), id, text, null))
const until = (check: () => boolean, ms = 15000) => waitUntil(check, ms, 50)

describe('a month’s file that goes away and comes back, on two computers', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  for (const [side, name] of [
    [0, 'the computer that writes the files'],
    [1, 'the computer that doesn’t write the files'],
  ] as const) {
    it(`a month’s file removed on ${name} and put back 5 s later keeps every row on both computers`, async () => {
      const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
      for (const d of dirs) mkdirSync(d, { recursive: true })
      writeFolderText(dirs[0], ORG)
      sync = new FolderSync(dirs, 0, root)
      sync.step()
      const at = async (app: string, dir: string) => {
        const s = createWorkspaceSession(join(root, `app-${app}`), 'build-1')
        s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
        open.push(s)
        await watchArmed(dir)
        return s
      }
      const monthIn = (i: 0 | 1) => (existsSync(join(dirs[i], MONTH)) ? readFileSync(join(dirs[i], MONTH), 'utf8') : '')
      const a = await at('a', dirs[0])
      sync.start()
      const b = await at('b', dirs[1])
      // The page edited on the first, which writes the files: the month carries Aleph's mark on both copies.
      typeOn(a, PAGE, 'A page of October, kept')
      await until(() => a.writesFiles() && !b.writesFiles())
      await until(() => monthIn(0).includes('A page of October, kept') && monthIn(1).includes('A page of October, kept'))
      await until(() => ctxOf(b).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(PAGE) === 'A page of October, kept')
      const before = monthIn(0)

      // Taken out of one copy, and the sync carries the delete to the other.
      const aside = join(root, '2026-10.org')
      renameSync(join(dirs[side], MONTH), aside)
      await sleep(5000)
      expect(existsSync(join(dirs[side === 0 ? 1 : 0], MONTH))).toBe(false)
      expect(pageLive(a) && pageLive(b)).toBe(true)

      // Put back, and the sync brings it to the other.
      renameSync(aside, join(dirs[side], MONTH))
      await until(() => monthIn(0) !== '' && monthIn(1) !== '')
      await sleep(3000)
      expect(pageLive(a)).toBe(true)
      expect(pageLive(b)).toBe(true)
      for (const i of [0, 1] as const) for (const row of Object.values(ROWS)) expect(monthIn(i), `copy ${String(i)}'s month`).toContain(row)
      expect(monthIn(0)).toBe(before)
    }, 90_000)
  }
})

describe('an older month put back on the computer that doesn’t write the files', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())
  const PLUMBER = 'aa000000-0000-4000-a000-000000000008'

  for (const takes of [false, true] as const) {
    it(`brings back a row trashed since, on both computers${takes ? ', when that computer takes the role before the other reads it' : ''}`, async () => {
      const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
      for (const d of dirs) mkdirSync(d, { recursive: true })
      writeFolderText(dirs[0], ORG)
      sync = new FolderSync(dirs, 0, root)
      sync.step()
      const at = async (app: string, dir: string) => {
        const s = createWorkspaceSession(join(root, `app-${app}`), 'build-1')
        s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
        open.push(s)
        await watchArmed(dir)
        return s
      }
      const monthIn = (i: 0 | 1) => (existsSync(join(dirs[i], MONTH)) ? readFileSync(join(dirs[i], MONTH), 'utf8') : '')
      const trashed = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT count(*) FROM trash WHERE block_id = ?').pluck().get(PLUMBER) === 1
      const a = await at('a', dirs[0])
      sync.start()
      const b = await at('b', dirs[1])
      typeOn(a, PAGE, 'A page of October, kept')
      await until(() => a.writesFiles() && !b.writesFiles())
      await until(() => monthIn(0).includes('A page of October, kept') && monthIn(1).includes('A page of October, kept'))
      await until(() => ctxOf(b).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(PAGE) === 'A page of October, kept')
      await sleep(1500)
      const older = monthIn(1)

      // The row trashed on the computer that writes the files: gone from both months, and in both Trashes.
      asWindow(1, () => {
        trashBlock(ctxOf(a), PLUMBER)
      })
      await until(() => !monthIn(0).includes('Call the plumber') && !monthIn(1).includes('Call the plumber') && trashed(a) && trashed(b))
      await sleep(1500)

      if (takes) {
        // Put back while the sync holds the month, and the computer it was put back on takes the role.
        sync.held = (path) => path === 'library/2026-10.org'
        writeFileSync(join(dirs[1], MONTH), older)
        typeOn(b, NOTE, 'Typed on the second')
        await until(() => b.writesFiles() && !a.writesFiles())
        await until(() => live(b, PLUMBER), 10_000).catch(() => undefined)
        sync.held = () => false
      } else {
        writeFileSync(join(dirs[1], MONTH), older)
      }
      await until(() => live(a, PLUMBER) && live(b, PLUMBER), 20_000).catch(() => undefined)
      await until(() => monthIn(0).includes('Call the plumber') && monthIn(0) === monthIn(1), 15_000).catch(() => undefined)
      expect(live(a, PLUMBER), 'the row on the first').toBe(true)
      expect(live(b, PLUMBER), 'the row on the second').toBe(true)
      expect(pageLive(a) && pageLive(b)).toBe(true)
      for (const i of [0, 1] as const) {
        expect(monthIn(i).split(`:ID: ${PLUMBER}\n`).length - 1, `the row once in copy ${String(i)}'s month`).toBe(1)
      }
    }, 120_000)
  }
})

// #1942 (docs/plans/sync-placeholders.md): Nextcloud's `<name>.nextcloud` stands in the month's place, and the stand-in
// sync carries it, and the month's delete, to the other copy. Neither computer reads the month as gone, and neither
// writes beside the placeholder; a row typed meanwhile waits in Aleph and reaches the file once it is back.
describe('a month Nextcloud keeps online only, on two computers', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  it('a month under a Nextcloud placeholder on the computer that writes the files keeps its rows on both computers, and a row typed on the other computer reaches the file once it is back', async () => {
    const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
    for (const d of dirs) mkdirSync(d, { recursive: true })
    writeFolderText(dirs[0], ORG)
    sync = new FolderSync(dirs, 0, root)
    sync.step()
    const at = async (app: string, dir: string) => {
      const s = createWorkspaceSession(join(root, `app-${app}`), 'build-1')
      s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
      open.push(s)
      await watchArmed(dir)
      return s
    }
    const monthIn = (i: 0 | 1) => (existsSync(join(dirs[i], MONTH)) ? readFileSync(join(dirs[i], MONTH), 'utf8') : '')
    const a = await at('a', dirs[0])
    sync.start()
    const b = await at('b', dirs[1])
    typeOn(a, PAGE, 'A page of October, kept')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => monthIn(0).includes('A page of October, kept') && monthIn(1).includes('A page of October, kept'))
    await until(() => ctxOf(b).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(PAGE) === 'A page of October, kept')
    await sleep(1500)

    // Nextcloud frees the month on the writer's copy, and the sync carries the placeholder and the delete across.
    evict(join(dirs[0], MONTH), 'Nextcloud')
    await until(() => !existsSync(join(dirs[1], MONTH)) && existsSync(placeholderOf(join(dirs[1], MONTH), 'Nextcloud')))
    const last = ctxOf(b).db.prepare('SELECT position FROM placements WHERE parent_id = ? ORDER BY position DESC LIMIT 1').pluck().get(PAGE) as string
    const typed = asWindow(1, () => createBlock(ctxOf(b), 'Water the plants', null, PAGE, '', { after: last })).block.id
    await sleep(5000)
    for (const s of [a, b]) expect(pageLive(s) && live(s, typed)).toBe(true)
    expect(monthIn(0)).toBe('')
    expect(monthIn(1)).toBe('')

    // The file back on the writer's copy, and the sync brings it to the other.
    download(join(dirs[0], MONTH))
    const once = (text: string, what: string) => text.split(what).length - 1 === 1
    const whole = (i: 0 | 1) => [PAGE, ...Object.keys(ROWS), typed].every((id) => once(monthIn(i), `:ID: ${id}\n`))
    await until(() => whole(0) && whole(1))
    for (const i of [0, 1] as const) expect(monthIn(i), `copy ${String(i)}'s month`).toContain('Water the plants')
    expect(pageLive(a) && pageLive(b) && live(a, typed) && live(b, typed)).toBe(true)
  }, 90_000)
})
