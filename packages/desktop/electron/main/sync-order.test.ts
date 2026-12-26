// The order a sync service brings files in (backlog #1845, docs/plans/sync-order.md): two computers cut off
// from each other each add rows, and when the network is back a month's file can arrive before or after the
// `device.json` that names its version. Both computers end with every row, in their index and in the files,
// whatever the order, and a later write on either changes none of it. A row trashed on one computer while they were
// cut off comes back, since a version Aleph wrote that holds it reaches the computer that trashed it (#2019).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROLE_STALE_MS } from './document/role.js'
import { asWindow } from './ipc/graph-changed.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { trashBlock } from './services/trash.js'
import { present } from '@aleph/shared'
import { splitWrittenMark } from '@aleph/org'
import { blobId } from './org-file-state.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { FolderSync } from '../../test-support/folder-sync.js'
import { sleep, waitUntil, watchArmed } from '../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const OTHER = 'aa000000-0000-4000-a000-000000000002'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}*** Another note
${drawer(OTHER)}`

let root: string
const open: WorkspaceSession[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-sync-order-'))
})

afterEach(() => {
  for (const s of open.splice(0)) s.close()
  rmSync(root, { recursive: true, force: true })
})

const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
/** How many rows of `content` the index holds out of the Trash. */
const count = (s: WorkspaceSession, content: string) =>
  ctxOf(s).db.prepare('SELECT count(*) FROM blocks WHERE content = ? AND id NOT IN (SELECT block_id FROM trash)').pluck().get(content) as number
/** Whether the index holds a row of `content` out of the Trash. */
const has = (s: WorkspaceSession, content: string) => count(s, content) > 0
/** How many times `text` holds `row`: a row brought back on one computer and made by the other's log stands once (#2019). */
const timesIn = (text: string, row: string) => text.split(row).length - 1
/** A write from a window: your gesture on that computer. */
const typeOn = (s: WorkspaceSession, id: string, text: string) => asWindow(1, () => updateBlock(ctxOf(s), id, text, null))
const addOn = (s: WorkspaceSession, text: string, position: string) => asWindow(1, () => createBlock(ctxOf(s), text, null, NOTE, position))
const until = (check: () => boolean, ms = 15000) => waitUntil(check, ms, 50)

const ROWS = ['A first row, made cut off', 'A second row, made cut off', 'B first row, made cut off', 'B second row, made cut off'] as const

/** What the service holds back as the network returns, each crossing once `held` is cleared. */
const ORDERS = [
  ['everything together', () => false],
  ['the device files first', (path: string) => !path.endsWith('/device.json')],
  ['the org files and the logs first', (path: string) => path.endsWith('/device.json')],
  ['the org files first', (path: string) => path.startsWith('.aleph/')],
] as const

describe('the order a sync service brings files in after an offline spell', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  for (const [order, held] of ORDERS) {
    for (const wins of [0, 1] as const) {
      it(`keeps every row made on either computer: ${order}, the sync keeping the ${wins === 0 ? 'first' : 'second'}’s file`, async () => {
        const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
        for (const d of dirs) mkdirSync(d, { recursive: true })
        writeFolderText(dirs[0], ORG)
        sync = new FolderSync(dirs, wins, root)
        sync.step()
        const at = async (name: string, dir: string) => {
          const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
          s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
          open.push(s)
          await watchArmed(dir)
          return s
        }
        const homeIn = (i: 0 | 1) => readFileSync(join(dirs[i], 'home.org'), 'utf8')
        const a = await at('a', dirs[0])
        const [first] = readdirSync(join(dirs[0], '.aleph', 'devices'))
        // The second starts from the folder as the first left it.
        sync.step()
        sync.start()
        const b = await at('b', dirs[1])
        typeOn(a, NOTE, 'Typed on the first')
        await until(() => a.writesFiles() && !b.writesFiles())
        await until(() => homeIn(1).includes('Typed on the first') && has(b, 'Typed on the first'))

        // The network goes. Two minutes on, the second hears nothing from the
        // first, as from a computer asleep, and takes the role; the first,
        // hearing nothing either, keeps it. Each adds two rows.
        sync.up = false
        const device = join('.aleph', 'devices', present(first), 'device.json')
        const quiet = JSON.parse(readFileSync(join(dirs[1], device), 'utf8')) as { seen: number }
        sync.arrive(1, device, Buffer.from(JSON.stringify({ ...quiet, seen: Date.now() - ROLE_STALE_MS - 5000 })))
        await until(() => b.writesFiles())
        expect(a.writesFiles()).toBe(true)
        addOn(a, ROWS[0], 'a1')
        addOn(a, ROWS[1], 'a2')
        addOn(b, ROWS[2], 'b1')
        addOn(b, ROWS[3], 'b2')
        await until(() => homeIn(0).includes(ROWS[0]) && homeIn(0).includes(ROWS[1]) && homeIn(1).includes(ROWS[2]) && homeIn(1).includes(ROWS[3]))

        // Back, in the order asked: what is held crosses 6 s later.
        sync.held = held
        sync.up = true
        await sleep(6000)
        sync.held = () => false
        const all = () => {
          for (const s of [a, b]) for (const row of ROWS) expect(has(s, row), `${row} in an index`).toBe(true)
          for (const i of [0, 1] as const) for (const row of ROWS) expect(homeIn(i), `copy ${String(i)}'s home.org`).toContain(row)
          for (const s of [a, b]) for (const row of ROWS) expect(count(s, row), `${row} once in an index`).toBe(1)
          for (const i of [0, 1] as const) for (const row of ROWS) expect(timesIn(homeIn(i), row), `${row} once in copy ${String(i)}'s home.org`).toBe(1)
        }
        const agreed = () => ROWS.every((row) => has(a, row) && has(b, row) && homeIn(0).includes(row) && homeIn(1).includes(row))
        await until(agreed, 30_000).catch(() => undefined)
        all()

        // A write on each computer after it, which takes the role there: nothing that comes with it takes a row.
        for (const [s, other, text] of [
          [a, b, 'Typed on the first after it all'],
          [b, a, 'Typed on the second after it all'],
        ] as const) {
          typeOn(s, OTHER, text)
          await until(() => has(other, text))
          await until(() => homeIn(0).includes(text) && homeIn(1).includes(text))
          await sleep(2000)
          all()
        }
      }, 120_000)
    }
  }
})

describe('a row trashed while the computers were cut off', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  // Both computers wrote while cut off, so the row comes back whichever file the sync keeps (decision 4, the cost of
  // option C). Kept the second's, the first reads a version Aleph wrote that holds it. Kept the first's, the second
  // takes that file as written and writes it again from its index before the first's log arrives, so the last
  // version the first reads is again one that holds the row. Either way it stands once on both, and so does the row
  // the second made, which the first grafts before the second's log creates it under the same id.
  for (const wins of [1, 0] as const) {
    it(
      wins === 1
        ? 'comes back, once on both, with the second’s file kept'
        : 'with the first’s file kept, the second’s rewrite brings it back, once on both, when the logs come after the files',
      async () => {
        const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
        for (const d of dirs) mkdirSync(d, { recursive: true })
        writeFolderText(dirs[0], ORG)
        sync = new FolderSync(dirs, wins, root)
        sync.step()
        const at = async (name: string, dir: string) => {
          const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
          s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
          open.push(s)
          await watchArmed(dir)
          return s
        }
        const homeIn = (i: 0 | 1) => readFileSync(join(dirs[i], 'home.org'), 'utf8')
        const trashed = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT count(*) FROM trash WHERE block_id = ?').pluck().get(OTHER) === 1
        const a = await at('a', dirs[0])
        const [first] = readdirSync(join(dirs[0], '.aleph', 'devices'))
        sync.step()
        sync.start()
        const b = await at('b', dirs[1])
        typeOn(a, NOTE, 'Typed on the first')
        await until(() => a.writesFiles() && !b.writesFiles())
        await until(() => homeIn(1).includes('Typed on the first') && has(b, 'Typed on the first') && has(b, 'Another note'))

        // Cut off, the second takes the role, as from a computer asleep. The first trashes the row, and the second
        // adds one, so each writes its own version of home.org.
        sync.up = false
        const device = join('.aleph', 'devices', present(first), 'device.json')
        const quiet = JSON.parse(readFileSync(join(dirs[1], device), 'utf8')) as { seen: number }
        sync.arrive(1, device, Buffer.from(JSON.stringify({ ...quiet, seen: Date.now() - ROLE_STALE_MS - 5000 })))
        await until(() => b.writesFiles())
        asWindow(1, () => {
          trashBlock(ctxOf(a), OTHER)
        })
        addOn(b, ROWS[2], 'b1')
        await until(() => !homeIn(0).includes('Another note') && homeIn(1).includes(ROWS[2]))

        // Back: the org files cross first, the logs 6 s later.
        sync.held = (path) => path.startsWith('.aleph/')
        sync.up = true
        await sleep(6000)
        sync.held = () => false
        const settled = () =>
          !trashed(a) &&
          !trashed(b) &&
          has(a, 'Another note') &&
          has(b, 'Another note') &&
          homeIn(0).includes('Another note') &&
          homeIn(1).includes('Another note')
        await until(settled, 30_000).catch(() => undefined)
        await until(() => homeIn(0) === homeIn(1) && homeIn(0).includes(ROWS[2]), 15_000).catch(() => undefined)
        await sleep(2000)
        for (const s of [a, b]) {
          expect(trashed(s), 'the row in the Trash').toBe(false)
          expect(count(s, 'Another note'), 'the row once in an index').toBe(1)
          expect(count(s, ROWS[2]), `${ROWS[2]} once in an index`).toBe(1)
        }
        for (const i of [0, 1] as const) {
          expect(timesIn(homeIn(i), 'Another note'), `the row once in copy ${String(i)}'s home.org`).toBe(1)
          expect(timesIn(homeIn(i), ROWS[2]), `${ROWS[2]} once in copy ${String(i)}'s home.org`).toBe(1)
        }
      },
      120_000,
    )
  }
})

describe('a computer that opens before the device file naming what it finds', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  for (const ending of ['closed', 'quit without its close'] as const) {
    it(`keeps every row when a computer ${ending} while the other wrote opens before the other’s device file and log arrive`, async () => {
      const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
      for (const d of dirs) mkdirSync(d, { recursive: true })
      writeFolderText(dirs[0], ORG)
      sync = new FolderSync(dirs, 0, root)
      sync.step()
      const at = async (name: string, dir: string) => {
        const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
        s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
        open.push(s)
        await watchArmed(dir)
        return s
      }
      const homeIn = (i: 0 | 1) => readFileSync(join(dirs[i], 'home.org'), 'utf8')
      const devices = (i: 0 | 1) => join(dirs[i], '.aleph', 'devices')
      const a = await at('a', dirs[0])
      const [first] = readdirSync(devices(0))
      sync.step()
      sync.start()
      let b = await at('b', dirs[1])
      typeOn(a, NOTE, 'Typed on the first')
      await until(() => a.writesFiles() && !b.writesFiles())
      await until(() => homeIn(1).includes('Typed on the first') && has(b, 'Typed on the first'))
      const second = present(readdirSync(devices(1)).find((d) => d !== first))

      // Cut off, the second takes the role, as from a computer asleep, and each adds two rows to its own file.
      sync.up = false
      const device = (id: string) => join('.aleph', 'devices', id, 'device.json')
      const quiet = JSON.parse(readFileSync(join(dirs[1], device(present(first))), 'utf8')) as { seen: number }
      sync.arrive(1, device(present(first)), Buffer.from(JSON.stringify({ ...quiet, seen: Date.now() - ROLE_STALE_MS - 5000 })))
      await until(() => b.writesFiles())
      addOn(a, ROWS[0], 'a1')
      addOn(a, ROWS[1], 'a2')
      addOn(b, ROWS[2], 'b1')
      addOn(b, ROWS[3], 'b2')
      await until(() => homeIn(0).includes(ROWS[0]) && homeIn(0).includes(ROWS[1]) && homeIn(1).includes(ROWS[2]) && homeIn(1).includes(ROWS[3]))

      // The second ends, still cut off: closed, its tenure ended; or quit without its close, its tenure still open.
      open.splice(open.indexOf(b), 1)
      b.close()
      if (ending === 'quit without its close') {
        const path = join(dirs[1], device(second))
        const file = JSON.parse(readFileSync(path, 'utf8')) as { seen: number; writes: { yielded: number | null } }
        writeFileSync(path, JSON.stringify({ ...file, seen: Date.now(), writes: { ...file.writes, yielded: null } }))
      }

      // Back: the org files cross first, the sync keeping the first's, and the second opens before the
      // first's device file and log arrive. The file it finds lacks its rows, and names nothing it knows.
      sync.held = (path) => path.startsWith('.aleph/')
      sync.up = true
      await until(() => homeIn(1) === homeIn(0) && homeIn(1).includes(ROWS[0]) && !homeIn(1).includes(ROWS[2]))
      b = await at('b', dirs[1])
      await sleep(3000)
      // What its tenure names, where it holds the role, is the file in the folder (#1845).
      const tenure = (i: 0 | 1, id: string) =>
        (
          JSON.parse(readFileSync(join(devices(i), id, 'device.json'), 'utf8')) as {
            writes: { yielded: number | null; files: Record<string, string | null> } | null
          }
        ).writes
      const namesTheFolder = (i: 0 | 1, id: string) => {
        const w = tenure(i, id)
        if (w?.yielded !== null || w.files['home.org'] === undefined) return true
        return w.files['home.org'] === blobId(splitWrittenMark(homeIn(i)).body)
      }
      if (b.writesFiles()) await until(() => namesTheFolder(1, second), 5000)
      for (const row of ROWS.slice(2)) expect(has(b, row), `${row} on the second as it opened`).toBe(true)
      for (const row of ROWS.slice(2)) expect(count(b, row), `${row} once on the second as it opened`).toBe(1)
      sync.held = () => false

      const all = () => {
        for (const s of [a, b]) for (const row of ROWS) expect(has(s, row), `${row} in an index`).toBe(true)
        for (const i of [0, 1] as const) for (const row of ROWS) expect(homeIn(i), `copy ${String(i)}'s home.org`).toContain(row)
        for (const s of [a, b]) for (const row of ROWS) expect(count(s, row), `${row} once in an index`).toBe(1)
        for (const i of [0, 1] as const) for (const row of ROWS) expect(timesIn(homeIn(i), row), `${row} once in copy ${String(i)}'s home.org`).toBe(1)
      }
      const agreed = () => ROWS.every((row) => has(a, row) && has(b, row) && homeIn(0).includes(row) && homeIn(1).includes(row))
      await until(agreed, 30_000).catch(() => undefined)
      all()
      for (const [s, other, text] of [
        [a, b, 'Typed on the first after it all'],
        [b, a, 'Typed on the second after it all'],
      ] as const) {
        typeOn(s, OTHER, text)
        await until(() => has(other, text))
        await until(() => homeIn(0).includes(text) && homeIn(1).includes(text))
        await sleep(2000)
        all()
      }
    }, 120_000)
  }
})

describe('a log that arrives before the file its writer saved with it (#1454)', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  it('holds the file back on the computer that reads it until the writer’s file arrives, then holds nothing back', async () => {
    const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
    for (const d of dirs) mkdirSync(d, { recursive: true })
    writeFolderText(dirs[0], ORG)
    sync = new FolderSync(dirs, 0, root)
    sync.step()
    const at = async (name: string, dir: string) => {
      const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
      s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
      open.push(s)
      await watchArmed(dir)
      return s
    }
    const homeIn = (i: 0 | 1) => readFileSync(join(dirs[i], 'home.org'), 'utf8')
    const a = await at('a', dirs[0])
    sync.step()
    sync.start()
    const b = await at('b', dirs[1])
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => homeIn(1).includes('Typed on the first') && has(b, 'Typed on the first'))
    const ahead = () => ctxOf(b).db.prepare('SELECT path FROM org_files_ahead ORDER BY path').pluck().all() as string[]
    const recorded = () => ctxOf(b).db.prepare("SELECT blob FROM org_files WHERE path = 'home.org'").pluck().get() as string | undefined
    await until(() => recorded() === blobId(splitWrittenMark(homeIn(1)).body))
    expect(ahead()).toEqual([])

    // The first types again, and the service brings its log and device file before its home.org: the second
    // takes the edit, and its save finds its render apart from the file it last recorded, so it holds the file back.
    sync.held = (path) => path === 'home.org'
    typeOn(a, OTHER, 'Typed again on the first')
    await until(() => homeIn(0).includes('Typed again on the first') && has(b, 'Typed again on the first'))
    await until(() => ahead().includes('home.org'))
    expect(homeIn(1)).not.toContain('Typed again on the first')

    // The writer's file arrives, the text the second renders: once the second records it, nothing is held back.
    sync.held = () => false
    await until(() => homeIn(1) === homeIn(0))
    await until(() => recorded() === blobId(splitWrittenMark(homeIn(1)).body))
    expect(ahead()).toEqual([])
    expect(b.writesFiles()).toBe(false)
    for (const row of ['Typed on the first', 'Typed again on the first']) {
      for (const s of [a, b]) expect(count(s, row), `${row} once in an index`).toBe(1)
      for (const i of [0, 1] as const) expect(timesIn(homeIn(i), row), `${row} once in copy ${String(i)}'s home.org`).toBe(1)
    }
  }, 60_000)
})

describe('a file held back on the computer that reads it, across a relaunch (#2007)', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  it('holds nothing back once the writer’s file arrives holding the render its save made before it quit', async () => {
    const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
    for (const d of dirs) mkdirSync(d, { recursive: true })
    writeFolderText(dirs[0], ORG)
    sync = new FolderSync(dirs, 0, root)
    sync.step()
    const at = async (name: string, dir: string) => {
      const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
      s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
      open.push(s)
      await watchArmed(dir)
      return s
    }
    const homeIn = (i: 0 | 1) => readFileSync(join(dirs[i], 'home.org'), 'utf8')
    const a = await at('a', dirs[0])
    sync.step()
    sync.start()
    let b = await at('b', dirs[1])
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => homeIn(1).includes('Typed on the first') && has(b, 'Typed on the first'))
    const ahead = () => ctxOf(b).db.prepare('SELECT path FROM org_files_ahead ORDER BY path').pluck().all() as string[]
    const recorded = () => ctxOf(b).db.prepare("SELECT blob FROM org_files WHERE path = 'home.org'").pluck().get() as string | undefined
    await until(() => recorded() === blobId(splitWrittenMark(homeIn(1)).body))

    // The first types again, and its log crosses ahead of its home.org: the second holds the file back.
    sync.held = (path) => path === 'home.org'
    typeOn(a, OTHER, 'Typed again on the first')
    await until(() => homeIn(0).includes('Typed again on the first') && has(b, 'Typed again on the first'))
    await until(() => ahead().includes('home.org'))

    // The second quits and opens again, the file still held back, and still away.
    open.splice(open.indexOf(b), 1)
    b.close()
    b = await at('b', dirs[1])
    await until(() => has(b, 'Typed again on the first'))
    expect(ahead()).toEqual(['home.org'])
    expect(homeIn(1)).not.toContain('Typed again on the first')

    // The writer's file arrives, holding what the second's save rendered before it quit: the mark goes.
    sync.held = () => false
    await until(() => homeIn(1) === homeIn(0))
    await until(() => recorded() === blobId(splitWrittenMark(homeIn(1)).body))
    await until(() => ahead().length === 0, 5000).catch(() => undefined)
    expect(ahead()).toEqual([])
    expect(b.writesFiles()).toBe(false)
    for (const row of ['Typed on the first', 'Typed again on the first']) {
      for (const s of [a, b]) expect(count(s, row), `${row} once in an index`).toBe(1)
      for (const i of [0, 1] as const) expect(timesIn(homeIn(i), row), `${row} once in copy ${String(i)}'s home.org`).toBe(1)
    }
  }, 90_000)
})
