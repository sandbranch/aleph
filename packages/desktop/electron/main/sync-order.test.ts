// The order a sync service brings files in (backlog #1845, docs/plans/sync-order.md): two computers cut off
// from each other each add rows, and when the network is back a month's file can arrive before or after the
// `device.json` that names its version. Both computers end with every row, in their index and in the files,
// whatever the order, and a later write on either changes none of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROLE_STALE_MS } from './document/role.js'
import { asWindow } from './ipc/graph-changed.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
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
/** Whether the index holds a row of `content` out of the Trash. */
const has = (s: WorkspaceSession, content: string) =>
  (ctxOf(s).db.prepare('SELECT count(*) FROM blocks WHERE content = ? AND id NOT IN (SELECT block_id FROM trash)').pluck().get(content) as number) > 0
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
      sync.held = () => false

      const all = () => {
        for (const s of [a, b]) for (const row of ROWS) expect(has(s, row), `${row} in an index`).toBe(true)
        for (const i of [0, 1] as const) for (const row of ROWS) expect(homeIn(i), `copy ${String(i)}'s home.org`).toContain(row)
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
