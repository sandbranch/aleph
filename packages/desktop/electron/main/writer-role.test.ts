// Which computer writes the files (EA13b, docs/plans/ea13-devices-in-sync.md,
// §6), with two sessions over one folder, each with its own app data, as two
// computers sharing a synced folder are. The one you use writes the files,
// and the other's edits reach them through its log; the role follows your
// gesture; an edit made outside Aleph is read once, by the writer, and
// reaches the other as operations; a computer that closes leaves the role to
// the one still open. Two computers cut off from each other each write the
// files, and once the network is back both one's edits and the other's stand.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { dirname, join } from 'node:path'
import { createGit } from './history/git.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { workspaceKey } from './workspace-index.js'
import { ROLE_STALE_MS } from './document/role.js'
import { asWindow } from './ipc/graph-changed.js'
import { writeFolderText } from './org-sync/test-support.js'
import { getOrCreateToday } from './services/calendar-dates.js'
import { updateBlock } from './services/block-edits.js'
import { setAssetWidth } from './services/asset-widths.js'
import { setCoverPosition } from './services/node-looks.js'
import { writeGraphPositions } from './services/graph.js'
import { placesFile } from './graph-places.js'
import { blobId, hashText, readOrgFileRecords } from './org-file-state.js'
import { LastWritten } from './workspace-folder.js'
import { getBlockView } from './services/views.js'
import { settingsFromIndex, writeSettingsToIndex } from './workspace-settings.js'
import { LIBRARY_BLOCK_ID, placeGroup, present, type WorkspaceSettings } from '@aleph/shared'
import { HOME_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, splitWrittenMark } from '@aleph/org'
import { WriteLine } from './services/write-line.js'
import { holderLabels } from '../../test-support/org-text.js'
import { LABELS_NOTE_FILE } from './labels-note.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil, GIT, watchArmed } from '../../test-support/session-waits.js'
import { FolderSync } from '../../test-support/folder-sync.js'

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
let folder: string
let org: string
const open: WorkspaceSession[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-writer-role-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
  org = join(folder, 'home.org')
})

afterEach(() => {
  for (const s of open.splice(0)) s.close()
  rmSync(root, { recursive: true, force: true })
})

/** A computer: a session with app data of its own, over the shared folder. */
async function computer(name: string): Promise<WorkspaceSession> {
  const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
  s.open({ path: org, dir: folder, status: 'ready' })
  open.push(s)
  // The watch starts: macOS can drop an event that close to it.
  await watchArmed(folder)
  return s
}

const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
const contentOf = (s: WorkspaceSession, id: string) =>
  ctxOf(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
const idsOf = (s: WorkspaceSession, content: string) =>
  ctxOf(s).db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().all(content) as string[]
const file = () => splitWrittenMark(readFileSync(org, 'utf8')).body
/** A write from a window: your gesture on that computer. */
const typeOn = (s: WorkspaceSession, id: string, text: string) => asWindow(1, () => updateBlock(ctxOf(s), id, text, null))
const until = (check: () => boolean, ms = 15000) => waitUntil(check, ms, 50)

/** Two computers, the first of them writing the files, used last. */
async function two(): Promise<[writer: WorkspaceSession, other: WorkspaceSession]> {
  const a = await computer('a')
  const b = await computer('b')
  typeOn(a, NOTE, 'Typed on the first')
  await until(() => a.writesFiles() && !b.writesFiles())
  await until(() => file().includes('Typed on the first'))
  return [a, b]
}

describe('which computer writes the files', () => {
  it('is the one you use; the other’s edits reach the files through its log', async () => {
    const [a, b] = await two()
    // An edit on the other computer, with no gesture: held back there, written here.
    updateBlock(ctxOf(b), OTHER, 'Written by the other, saved through the first', null)
    await until(() => file().includes('Written by the other, saved through the first'))
    expect(a.writesFiles()).toBe(true)
    expect(b.writesFiles()).toBe(false)
    // You turn to the other computer: the role follows.
    typeOn(b, NOTE, 'Now typed on the second')
    await until(() => b.writesFiles() && !a.writesFiles())
    await until(() => file().includes('Now typed on the second'))
    await until(() => contentOf(a, NOTE) === 'Now typed on the second')
    // And back.
    typeOn(a, OTHER, 'Back on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => file().includes('Back on the first'))
    await until(() => contentOf(b, OTHER) === 'Back on the first')
  }, 60_000)

  it('reads an edit made outside Aleph once, on the writer, and the other takes it as operations', async () => {
    const [a, b] = await two()
    // A heading typed in Emacs, with no id: only the writer gives it one.
    appendFileSync(org, '* Added in Emacs\n')
    await until(() => idsOf(b, 'Added in Emacs').length > 0)
    expect(idsOf(a, 'Added in Emacs')).toEqual(idsOf(b, 'Added in Emacs'))
    expect(idsOf(b, 'Added in Emacs')).toHaveLength(1)
    // The writer wrote its id back, and the other took that file as written.
    await until(() => file().includes(`:ID: ${String(idsOf(a, 'Added in Emacs')[0])}`))
    await sleep(1500)
    expect(idsOf(a, 'Added in Emacs')).toHaveLength(1)
    expect(idsOf(b, 'Added in Emacs')).toHaveLength(1)
  }, 60_000)

  it('keeps an edit the files lack through a rebuild on the computer that made it, and writes nothing there', async () => {
    const [a, b] = await two()
    updateBlock(ctxOf(b), OTHER, 'Held back on the second', null)
    // Its log takes it, and it closes before the writer has read that log.
    b.flush()
    open.splice(open.indexOf(b), 1)
    b.close()
    const before = file()
    const again = createWorkspaceSession(join(root, 'app-b'), 'build-1')
    again.open({ path: org, dir: folder, status: 'ready' }, { rebuild: true })
    open.push(again)
    expect(file()).toBe(before)
    expect(contentOf(again, OTHER)).toBe('Held back on the second')
    // It reaches the files through the writer, and nothing takes it back.
    await until(() => file().includes('Held back on the second'))
    await sleep(1500)
    expect(contentOf(a, OTHER)).toBe('Held back on the second')
    expect(contentOf(again, OTHER)).toBe('Held back on the second')
    expect(again.writesFiles()).toBe(false)
  }, 60_000)

  it('passes to the computer left open when the writer closes', async () => {
    const [a, b] = await two()
    open.splice(open.indexOf(a), 1)
    a.close()
    await until(() => b.writesFiles())
    updateBlock(ctxOf(b), OTHER, 'Written once the first closed', null)
    await until(() => file().includes('Written once the first closed'))
    expect(file()).toContain('Written once the first closed')
  }, 60_000)

  it('hands the files over without writing over one edited outside Aleph in that moment, and both edits stand', async () => {
    const [a, b] = await two()
    // Past the second of the other's last word in its file: its next gesture is written at once.
    await sleep(1100)
    // An edit the first holds unsaved, a heading typed in Emacs in the same
    // file, and you turn to the other computer: all before the first's
    // save, its watch or its role's next step runs (LR1, F11).
    updateBlock(ctxOf(a), NOTE, 'Held unsaved on the first', null)
    appendFileSync(org, '* Added in Emacs\n')
    typeOn(b, OTHER, 'Typed on the second at the hand-over')
    await until(() => b.writesFiles() && !a.writesFiles())
    // The heading was read before its file was written: the writer gives it its id, once.
    await until(() => idsOf(b, 'Added in Emacs').length > 0)
    await until(() => idsOf(a, 'Added in Emacs').length > 0)
    // And the edit the first held reaches the files through its log.
    await until(() => file().includes('Held unsaved on the first') && file().includes('Typed on the second at the hand-over'))
    await until(() => file().includes(`:ID: ${String(idsOf(b, 'Added in Emacs')[0])}`))
    await sleep(1500)
    expect(idsOf(a, 'Added in Emacs')).toHaveLength(1)
    expect(idsOf(b, 'Added in Emacs')).toEqual(idsOf(a, 'Added in Emacs'))
    expect(file().match(/^\* Added in Emacs$/gmu)).toHaveLength(1)
    for (const s of [a, b]) {
      expect(contentOf(s, NOTE)).toBe('Held unsaved on the first')
      expect(contentOf(s, OTHER)).toBe('Typed on the second at the hand-over')
    }
  }, 60_000)

  it('waits for a reload in turns to land before it passes, and a heading written outside lands once', async () => {
    // Home holds Zed, which a Library page links: a reload that drops Zed's
    // heading asks for the page's file after its first try, and goes on in
    // turns (EA15b part 4b).
    const ZED = 'aa000000-0000-4000-a000-000000000003'
    const PAGE = 'aa000000-0000-4000-a000-000000000004'
    const SEE = 'aa000000-0000-4000-a000-000000000005'
    writeFolderText(
      folder,
      `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** A note worth keeping\n${drawer(NOTE)}*** Another note\n${drawer(OTHER)}*** Zed\n${drawer(ZED)}` +
        `** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page that names Zed\n${drawer(PAGE)}**** See [[id:${ZED}][Zed]]\n${drawer(SEE)}`,
    )
    // Each turn of a reload ends at a gate the test opens: the turns last as long as the case needs.
    let gate: () => void = () => {}
    const opened = new Promise<void>(r => (gate = r))
    let turns = 0
    const reserve = WriteLine.prototype.reserve
    vi.spyOn(WriteLine.prototype, 'reserve').mockImplementation(function (this: WriteLine, kind) {
      const held = reserve.call(this, kind)
      return {
        id: held.id,
        release: () => { held.release() },
        pause: () => {
          turns++
          return held.pause().then(() => opened)
        },
      }
    })
    try {
      const [a, b] = await two()
      // Zed's heading goes, and a heading with no drawer comes, typed in Emacs.
      writeFileSync(org, file().replace(/^\*+ Zed\n:PROPERTIES:\n(?::[^\n]*\n)*?:END:\n/mu, '') + '* Added in Emacs\n')
      await until(() => turns > 0)
      expect(idsOf(a, 'Added in Emacs')).toHaveLength(0)
      // You turn to the other computer while the first is between two turns.
      typeOn(b, OTHER, 'Typed on the second mid-reload')
      // Past the watch's poll and the devices' settle: the first keeps the role while its reload runs.
      const end = Date.now() + 6_000
      while (Date.now() < end) {
        expect(a.writesFiles()).toBe(true)
        await sleep(100)
      }
      expect(idsOf(a, 'Added in Emacs')).toHaveLength(0)
      // The reload lands on the writer, which gives the heading its id, and the role passes after.
      gate()
      await until(() => idsOf(a, 'Added in Emacs').length > 0)
      await until(() => b.writesFiles() && !a.writesFiles())
      await until(() => file().includes('Typed on the second mid-reload'))
      await until(() => idsOf(b, 'Added in Emacs').length > 0)
      await sleep(1500)
      expect(idsOf(a, 'Added in Emacs')).toHaveLength(1)
      expect(idsOf(b, 'Added in Emacs')).toEqual(idsOf(a, 'Added in Emacs'))
      expect(file().match(/^\* Added in Emacs$/gmu)).toHaveLength(1)
      expect(file()).toContain(`:ID: ${String(idsOf(a, 'Added in Emacs')[0])}`)
    } finally {
      gate()
      vi.restoreAllMocks()
    }
  }, 60_000)
})

describe('an edit made outside Aleph, read by the writer (#1845)', () => {
  it('an edit made outside Aleph in the writer’s file reaches the other computer, though the reload’s save writes nothing', async () => {
    const [a, b] = await two()
    // Emacs replaces a heading's text in place: the writer reads it, and its index renders the file as it stands.
    writeFileSync(org, file().replace('* Another note\n', '* Another note, renamed in Emacs\n'))
    await until(() => contentOf(a, OTHER) === 'Another note, renamed in Emacs')
    await until(() => contentOf(b, OTHER) === 'Another note, renamed in Emacs', 15_000)
    expect(a.writesFiles()).toBe(true)
  }, 60_000)
})

describe('a sync copy, taken away once its rows are held (#1845)', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())
  const COPY = 'home 2.org'

  /** Two copies of the folder, the first computer writing the files, each telling what it finds left out. */
  async function twoCopies(wins: 0 | 1, removeCopy?: (file: string) => Promise<void>) {
    const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
    for (const d of dirs) mkdirSync(d, { recursive: true })
    writeFolderText(dirs[0], ORG)
    const s = new FolderSync(dirs, wins, root)
    sync = s
    s.step()
    const told: [string[], string[]] = [[], []]
    const at = async (i: 0 | 1) => {
      const session = createWorkspaceSession(
        join(root, `app-${String(i)}`),
        'build-1',
        undefined,
        undefined,
        undefined,
        null,
        undefined,
        undefined,
        paths => {
          told[i].push(...paths)
          return true
        },
        undefined,
        removeCopy,
      )
      session.open({ path: join(dirs[i], 'home.org'), dir: dirs[i], status: 'ready' })
      open.push(session)
      await watchArmed(dirs[i])
      return session
    }
    const raw = (i: 0 | 1, path = 'home.org') => readFileSync(join(dirs[i], path))
    const homeIn = (i: 0 | 1) => splitWrittenMark(raw(i).toString('utf8')).body
    const a = await at(0)
    const [first] = readdirSync(join(dirs[0], '.aleph', 'devices'))
    s.step()
    s.start()
    const b = await at(1)
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => homeIn(1).includes('Typed on the first') && contentOf(b, NOTE) === 'Typed on the first')
    return { dirs, s, a, b, told, raw, homeIn, first: present(first) }
  }

  it('a computer that doesn’t write the files takes away a copy of its own version', async () => {
    const { dirs, s, a, b, told, raw, homeIn } = await twoCopies(0)
    typeOn(b, OTHER, 'Typed on the second')
    await until(() => b.writesFiles() && homeIn(0).includes('Typed on the second') && homeIn(1).includes('Typed on the second'))
    const own = raw(1)
    typeOn(a, NOTE, 'Typed on the first again')
    await until(() => a.writesFiles() && !b.writesFiles() && homeIn(1).includes('Typed on the first again'))
    // A copy of the second's version, which only the second's folder holds: it takes it away itself.
    s.held = path => path === COPY
    writeFileSync(join(dirs[1], COPY), own)
    await until(() => !existsSync(join(dirs[1], COPY)))
    expect(told[1]).toEqual([])
  }, 60_000)

  it('a copy the Trash refuses stays, and the log says so once, never that it went', async () => {
    const asked: string[] = []
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) })
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) })
    try {
      // A Trash that refuses, as one on a folder with no Trash does (a tmpfs).
      const { dirs, s, b, told, raw, homeIn } = await twoCopies(0, file => {
        asked.push(file)
        return Promise.reject(new Error('no Trash on this volume'))
      })
      typeOn(b, OTHER, 'Typed on the second')
      await until(() => b.writesFiles() && homeIn(1).includes('Typed on the second'))
      s.held = path => path === COPY
      writeFileSync(join(dirs[1], COPY), raw(1))
      await until(() => asked.length > 0)
      // Past a poll of the folder and a write that lists it again, the Trash is asked once, and the copy stays.
      typeOn(b, OTHER, 'Typed on the second again')
      await sleep(6000)
      expect(asked).toEqual([join(dirs[1], COPY)])
      expect(existsSync(join(dirs[1], COPY))).toBe(true)
      expect(logged.filter(l => l.includes(`${COPY},`) && l.includes('taken away'))).toEqual([])
      expect(logged.filter(l => l.includes(`${COPY},`) && l.includes('the Trash refused it'))).toHaveLength(1)
      expect(told[1]).toEqual([])
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  }, 60_000)

  it('the writer keeps a copy of another computer’s version while that computer’s log is held back, and takes it away once the log arrives', async () => {
    const { dirs, s, a, b, told, homeIn, first } = await twoCopies(1)
    // Cut off, the second takes the role, and each types: each writes its own version.
    s.up = false
    const device = join('.aleph', 'devices', first, 'device.json')
    const quiet = JSON.parse(readFileSync(join(dirs[1], device), 'utf8')) as { seen: number }
    s.arrive(1, device, Buffer.from(JSON.stringify({ ...quiet, seen: Date.now() - ROLE_STALE_MS - 5000 })))
    await until(() => b.writesFiles())
    typeOn(a, NOTE, 'Typed on the first, cut off')
    typeOn(b, OTHER, 'Typed on the second, cut off')
    await until(() => homeIn(0).includes('Typed on the first, cut off') && homeIn(1).includes('Typed on the second, cut off'))
    const firstVersion = blobId(homeIn(0))
    // Back, the sync keeping the second's file and the first's beside it; the first's log held back.
    const firstsLog = (path: string) => path.startsWith(`.aleph/devices/${first}/`) && !path.endsWith('/device.json')
    s.held = path => path === COPY || firstsLog(path)
    s.up = true
    await until(() => existsSync(join(dirs[1], COPY)) && b.writesFiles() && !a.writesFiles(), 20_000)
    expect(blobId(splitWrittenMark(readFileSync(join(dirs[1], COPY), 'utf8')).body)).toBe(firstVersion)
    // Past a poll of the folder, the copy stays, and nobody is told of it.
    const end = Date.now() + 6000
    while (Date.now() < end) {
      expect(existsSync(join(dirs[1], COPY))).toBe(true)
      await sleep(200)
    }
    expect(told[1]).not.toContain(COPY)
    // The log arrives: the copy goes.
    s.held = path => path === COPY
    await until(() => !existsSync(join(dirs[1], COPY)), 20_000)
    expect(told[1]).not.toContain(COPY)
  }, 90_000)

  it('a copy of a version written two saves ago is taken away', async () => {
    const a = await computer('a')
    const raw = () => readFileSync(org)
    typeOn(a, NOTE, 'Typed once')
    await until(() => file().includes('Typed once'))
    const old = raw()
    for (const text of ['Typed twice', 'Typed three times']) {
      typeOn(a, NOTE, text)
      await until(() => file().includes(text))
    }
    writeFileSync(join(folder, 'home 2.org'), old)
    await until(() => !existsSync(join(folder, 'home 2.org')))
    expect(file()).toContain('Typed three times')
  }, 30_000)
})

describe('the computer taking the role (E103)', () => {
  it('the computer taking the role reads no file it took as written already', async () => {
    const PAGE = 'aa000000-0000-4000-a000-000000000006'
    writeFolderText(folder, `${ORG}** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${drawer(PAGE)}`)
    const month = join(folder, 'library', '2026-10.org')
    expect(existsSync(month)).toBe(true)
    const [a, b] = await two()
    updateBlock(ctxOf(a), PAGE, 'A page of October, edited on the first', null)
    await until(() => readFileSync(month, 'utf8').includes('edited on the first'))
    // The other takes the month as the writer named it.
    await until(() => readOrgFileRecords(ctxOf(b).db).get('library/2026-10.org')?.blob === blobId(splitWrittenMark(readFileSync(month, 'utf8')).body))
    const copied = vi.spyOn(LastWritten.prototype, 'write')
    try {
      typeOn(b, NOTE, 'Typed on the second')
      await until(() => b.writesFiles() && !a.writesFiles())
      await sleep(500)
      expect(copied.mock.calls.flatMap(([texts]) => [...texts.keys()]).filter(path => path.startsWith('library/'))).toEqual([])
    } finally {
      copied.mockRestore()
    }
  }, 60_000)
})

describe('what moves the role (E103)', () => {
  it('a computer whose window opens today’s page leaves the role where it is', async () => {
    const [a, b] = await two()
    // The second computer's window opens on the Calendar, which makes today's page: Aleph's upkeep, no gesture.
    asWindow(1, () => getOrCreateToday(ctxOf(b)), false)
    await sleep(1500)
    expect(a.writesFiles()).toBe(true)
    expect(b.writesFiles()).toBe(false)
  }, 60_000)
})

describe('two computers cut off from each other', () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  for (const wins of [0, 1] as const) {
    it(`keeps the edits both made once the network is back, the sync keeping the ${wins === 0 ? 'first' : 'second'}’s file`, async () => {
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
      const homeIn = (i: 0 | 1) => splitWrittenMark(readFileSync(join(dirs[i], 'home.org'), 'utf8')).body
      const a = await at('a', dirs[0])
      const [first] = readdirSync(join(dirs[0], '.aleph', 'devices'))
      // The second starts from the folder as the first left it.
      sync.step()
      sync.start()
      const b = await at('b', dirs[1])
      typeOn(a, NOTE, 'Typed on the first')
      await until(() => a.writesFiles() && !b.writesFiles())
      await until(() => homeIn(1).includes('Typed on the first') && contentOf(b, NOTE) === 'Typed on the first')

      // The network goes. Two minutes on, the second hears nothing from the
      // first, as from a computer asleep, and takes the role; the first,
      // hearing nothing either, keeps it.
      sync.up = false
      const device = join('.aleph', 'devices', present(first), 'device.json')
      const quiet = JSON.parse(readFileSync(join(dirs[1], device), 'utf8')) as { seen: number }
      sync.arrive(1, device, Buffer.from(JSON.stringify({ ...quiet, seen: Date.now() - ROLE_STALE_MS - 5000 })))
      await until(() => b.writesFiles())
      expect(a.writesFiles()).toBe(true)
      typeOn(a, NOTE, 'Typed on the first, cut off')
      typeOn(b, OTHER, 'Typed on the second, cut off')
      await until(() => homeIn(0).includes('Typed on the first, cut off') && homeIn(1).includes('Typed on the second, cut off'))

      // Back: the sync keeps one computer's file, the other's beside it.
      sync.up = true
      const both = (text: string) => text.includes('Typed on the first, cut off') && text.includes('Typed on the second, cut off')
      await until(() => both(homeIn(0)) && both(homeIn(1)), 30_000)
      await until(() => contentOf(a, OTHER) === 'Typed on the second, cut off' && contentOf(b, NOTE) === 'Typed on the first, cut off')
      // The later to take the role keeps it, and takes the sync's copy away.
      await until(() => b.writesFiles() && !a.writesFiles())
      await until(() => !existsSync(join(dirs[0], 'home 2.org')) && !existsSync(join(dirs[1], 'home 2.org')))
      // And nothing undoes either edit after.
      await sleep(2000)
      for (const s of [a, b]) {
        expect(contentOf(s, NOTE)).toBe('Typed on the first, cut off')
        expect(contentOf(s, OTHER)).toBe('Typed on the second, cut off')
      }
      expect(both(homeIn(0)) && both(homeIn(1))).toBe(true)
    }, 90_000)
  }
})

describe("the note of a rename's catch-up (EA15b part 2d)", () => {
  let sync: FolderSync | null = null
  afterEach(() => sync?.stop())

  // Decision 15: the computer that writes the files writes the note, and
  // nobody else. The two copies of the folder are cut off before the rename,
  // so the writer never hears it, and whatever reaches the second copy's
  // `.aleph/` is the second computer's own writing.
  it("a computer that doesn't write the files writes no note", async () => {
    const NODE = 'aa000000-0000-4000-a000-000000000003'
    const FIELD = 'aa000000-0000-4000-a000-000000000004'
    const HOLDER = 'aa000000-0000-4000-a000-000000000005'
    const dirs = [join(root, 'copy-a'), join(root, 'copy-b')] as const
    for (const d of dirs) mkdirSync(d, { recursive: true })
    writeFolderText(
      dirs[0],
      ORG +
        `*** Phase 1\n${drawer(NODE)}*** A task naming it\n${drawer(HOLDER).replace(':END:', `:fase: [[id:${NODE}][Phase 1]]\n:END:`)}` +
        `** Properties\n${drawer(PROPERTIES_BLOCK_ID)}*** fase\n${drawer(FIELD).replace(':END:', ':TYPE: free\n:END:')}`,
    )
    sync = new FolderSync(dirs, 0, root)
    sync.step()
    const at = async (name: string, dir: string) => {
      const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1')
      s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
      open.push(s)
      await watchArmed(dir)
      return s
    }
    const a = await at('a', dirs[0])
    sync.step()
    sync.start()
    const b = await at('b', dirs[1])
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => contentOf(b, NOTE) === 'Typed on the first')
    const note = (i: 0 | 1) => existsSync(join(dirs[i], '.aleph', LABELS_NOTE_FILE))
    const behind = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT id FROM labels_behind').pluck().all() as string[]
    expect(behind(b)).toEqual([])
    expect(note(1)).toBe(false)

    // Cut off, with the first still the writer in the second's eyes. The
    // second renames the node with no gesture, so the role stays put.
    sync.up = false
    updateBlock(ctxOf(b), NODE, 'Phase 1 — Local', null)
    expect(behind(b)).toEqual([NODE])
    // Its save is held back for the writer, and through it and the seconds
    // after, where the writer's catch-up would run, no note is written.
    const end = Date.now() + 4000
    while (Date.now() < end) {
      expect(note(1)).toBe(false)
      await sleep(25)
    }
    expect(b.writesFiles()).toBe(false)
    expect(behind(b)).toEqual([NODE])
    expect(splitWrittenMark(readFileSync(join(dirs[1], 'home.org'), 'utf8')).body).toContain(`[[id:${NODE}][Phase 1]]`)
    // Opened again on its kept index, which still lists the node: the open
    // writes the note only on the computer that writes the files.
    open.splice(open.indexOf(b), 1)
    b.close()
    const again = await at('b', dirs[1])
    expect(behind(again)).toEqual([NODE])
    const reopened = Date.now() + 2000
    while (Date.now() < reopened) {
      expect(note(1)).toBe(false)
      await sleep(25)
    }
    expect(again.writesFiles()).toBe(false)
    // The writer heard nothing, and wrote none either.
    expect(note(0)).toBe(false)
    expect(behind(a)).toEqual([])
  }, 60_000)
})

describe("a rename's catch-up as the role passes (EA15b part 2c)", () => {
  // A computer that takes the files with no writer before it: its own
  // tenure the last, or none at all. The renamed nodes its index lists
  // follow at once, with no write of yours to start them.
  it('a computer that takes the files with no writer before it writes the holders of the nodes it lists at once', async () => {
    const NODE = 'aa000000-0000-4000-a000-000000000003'
    const FIELD = 'aa000000-0000-4000-a000-000000000004'
    const ON_HOME = 'aa000000-0000-4000-a000-000000000005'
    const page = (m: number, n: number) => `aa000000-0000-4000-a${String(m).padStart(3, '0')}-${String(n).padStart(12, '0')}`
    const at = (id: string, created: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n${extra}:END:\n`
    // Phase 1, named by a task on Home and by six months of Library pages:
    // seven files of holders, more than the catch-up's first step renders.
    const value = `:fase: [[id:${NODE}][Phase 1]]\n`
    const AT = '[2026-01-05 Mon 09:00]'
    let text = `* Root\n${at(ROOT_BLOCK_ID, AT)}** Home\n${at(HOME_BLOCK_ID, AT)}`
    text += `*** Phase 1\n${at(NODE, '[2025-12-01 Mon 09:00]')}*** A task on Home\n${at(ON_HOME, AT, value)}`
    text += `** Library\n${at(LIBRARY_BLOCK_ID, AT)}`
    for (let m = 1; m <= 6; m++) for (let n = 0; n < 3; n++) text += `*** Page ${m}.${n}\n${at(page(m, n), `[2026-0${m}-0${n + 1} Thu 10:00]`, value)}`
    writeFolderText(folder, text + `** Properties\n${at(PROPERTIES_BLOCK_ID, AT)}*** fase\n${at(FIELD, AT, ':TYPE: free\n')}`)
    const holderFiles = ['home.org', ...[1, 2, 3, 4, 5, 6].map(m => `library/2026-0${m}.org`)]
    // A drawer line in a file not saved since it was written so, a
    // Properties outline's line once saved (docs/plans/fields-as-rows.md).
    const labelsIn = (path: string) => new Set(holderLabels(splitWrittenMark(readFileSync(join(folder, path), 'utf8')).body, 'fase', NODE))
    const behind = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT id FROM labels_behind').pluck().all() as string[]

    // Alone, the second computer writes the files. It renames the node and
    // quits with no time to spare: the catch-up writes one step, and its
    // index keeps the node listed for the rest.
    const first = await computer('b')
    expect(first.writesFiles()).toBe(true)
    updateBlock(ctxOf(first), NODE, 'Phase 1 — Local', null)
    open.splice(open.indexOf(first), 1)
    await first.quit(0)
    expect(holderFiles.some(path => labelsIn(path).has('Phase 1'))).toBe(true)

    // Another computer, opened and used since, which never took the files:
    // its file says so. The second opens again and leaves the files to it.
    const another = join(folder, '.aleph', 'devices', 'aa000000-0000-4000-a000-0000000000ff', 'device.json')
    mkdirSync(dirname(another), { recursive: true })
    const say = (seen: number) => { writeFileSync(another, JSON.stringify({ name: 'Another computer', kind: 'desktop', seen, used: Date.now(), writes: null })) }
    say(Date.now())
    const b = await computer('b')
    expect(b.writesFiles()).toBe(false)
    expect(behind(b)).toEqual([NODE])

    // The other closes without taking them: the second takes the files,
    // with no writer before it, and its catch-up goes on with no write of yours.
    say(0)
    await until(() => b.writesFiles())
    await until(() => behind(b).length === 0, 5000)
    for (const path of holderFiles) expect(labelsIn(path)).toEqual(new Set(['Phase 1 — Local']))
  }, 60_000)

  // Backlog #2062: the catch-up of a renamed node remembers the holders it
  // rendered. The role leaves the computer part way through, its typing on
  // the node holding the rest back; the other computer names the node again
  // and writes every holder; and the role comes back with the node listed
  // under the name of the first tenure. Every holder is written again.
  it('a computer the role comes back to writes every holder of a node listed again under the name of its last tenure (#2062)', async () => {
    const NODE = 'aa000000-0000-4000-a000-000000000003'
    const FIELD = 'aa000000-0000-4000-a000-000000000004'
    const page = (n: number) => `aa000000-0000-4000-a100-${String(n).padStart(12, '0')}`
    const at = (id: string, created: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n${extra}:END:\n`
    // Phase 1, named by a page in each of 24 Library months: past the
    // eight files the catch-up's steps land at, so it lands part way.
    const value = `:fase: [[id:${NODE}][Phase 1]]\n`
    const AT = '[2026-01-05 Mon 09:00]'
    const months = Array.from({ length: 24 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`)
    let text = `* Root\n${at(ROOT_BLOCK_ID, AT)}** Home\n${at(HOME_BLOCK_ID, AT)}`
    text += `*** A note worth keeping\n${at(NOTE, AT)}*** Phase 1\n${at(NODE, '[2024-12-01 Sun 09:00]')}`
    text += `** Library\n${at(LIBRARY_BLOCK_ID, AT)}`
    months.forEach((month, i) => (text += `*** Page ${month}\n${at(page(i), `[${month}-02 Thu 10:00]`, value)}`))
    writeFolderText(folder, text + `** Properties\n${at(PROPERTIES_BLOCK_ID, AT)}*** fase\n${at(FIELD, AT, ':TYPE: free\n')}`)
    const holderFiles = months.map(month => `library/${month}.org`)
    const labelsIn = (path: string) => new Set(holderLabels(splitWrittenMark(readFileSync(join(folder, path), 'utf8')).body, 'fase', NODE))
    const named = (name: string) => holderFiles.filter(path => labelsIn(path).has(name)).length
    const behind = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT id FROM labels_behind').pluck().all() as string[]
    const [a, b] = await two()
    expect(named('Phase 1')).toBe(holderFiles.length)

    // The first computer renames the node, and its catch-up lands a part of
    // the holders. A typing on the node, its text kept, holds the rest back.
    typeOn(a, NODE, 'Phase 1 — Local')
    await until(() => named('Phase 1 — Local') > 0, 15_000)
    asWindow(1, () => updateBlock(ctxOf(a), NODE, 'Phase 1 — Local', null, { labels: 'later' }))
    expect(named('Phase 1')).toBeGreaterThan(0)
    expect(behind(a)).toEqual([NODE])

    // The second computer takes the role and names the node Phase 1 again:
    // every holder's file says so.
    await until(() => contentOf(b, NODE) === 'Phase 1 — Local')
    typeOn(b, NODE, 'Phase 1')
    await until(() => b.writesFiles() && !a.writesFiles())
    await until(() => behind(b).length === 0 && named('Phase 1') === holderFiles.length, 30_000)
    await until(() => contentOf(a, NODE) === 'Phase 1')

    // Back on the first, the node takes the first tenure's name again.
    typeOn(a, NODE, 'Phase 1 — Local')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => behind(a).length === 0, 30_000)
    await sleep(500)
    for (const path of holderFiles) expect([path, labelsIn(path)]).toEqual([path, new Set(['Phase 1 — Local'])])
  }, 90_000)
})

describe("the folder's copies (EA13c)", () => {
  /** The Graph's places' group file the note is written in (EA14d, part 5). */
  const positions = () => join(folder, '.aleph', placesFile(placeGroup(NOTE)))
  const copyText = () => (existsSync(positions()) ? readFileSync(positions(), 'utf8') : '')
  const placeOf = (s: WorkspaceSession, id: string) =>
    ctxOf(s).db.prepare('SELECT x, y FROM graph_node_positions WHERE node_id = ?').get(id) as { x: number; y: number } | undefined
  /** A node placed on `s` with no gesture, as the window's call would ask for its save. */
  const place = (s: WorkspaceSession, id: string, x: number, y: number) => {
    writeGraphPositions(ctxOf(s), [[id, x, y]])
    ctxOf(s).requestOrgSync()
  }
  /** What the computer that writes the files named of the copy. */
  const namedCopies = () =>
    readdirSync(join(folder, '.aleph', 'devices')).map(d => {
      try {
        return (JSON.parse(readFileSync(join(folder, '.aleph', 'devices', d, 'device.json'), 'utf8')) as { writes?: { copies?: Record<string, string> } }).writes?.copies?.[placesFile(placeGroup(NOTE))]
      } catch {
        return undefined
      }
    })

  it('a node placed on the other computer reaches the writer, which alone writes the copy, and a reopen keeps the other’s own place', async () => {
    const [a, b] = await two()
    place(b, NOTE, 10, 20)
    await until(() => placeOf(a, NOTE)?.x === 10)
    await until(() => copyText().includes(`"${NOTE}": [10, 20]`))
    await until(() => namedCopies().includes(hashText(copyText())))
    expect(placeOf(b, NOTE)).toEqual({ x: 10, y: 20 })

    // Placed again on the other; the writer closes before taking it, and
    // then the other: the copy holds the writer's version, which it named.
    place(b, NOTE, 30, 40)
    for (const s of [a, b]) {
      open.splice(open.indexOf(s), 1)
      s.close()
    }
    expect(copyText()).toContain(`"${NOTE}": [10, 20]`)
    // The other opens alone: the writer's version is no edit of yours, and its own place stands.
    const again = await computer('b')
    expect(placeOf(again, NOTE)).toEqual({ x: 30, y: 40 })
    await until(() => again.writesFiles())
    await until(() => copyText().includes(`"${NOTE}": [30, 40]`))
    expect(placeOf(again, NOTE)).toEqual({ x: 30, y: 40 })
  }, 60_000)

  it('a setting changed on the other computer reaches the writer and the file, and the Library’s view follows its setting', async () => {
    const [a, b] = await two()
    const settingsText = () => readFileSync(join(folder, '.aleph', 'settings.json'), 'utf8')
    // Two sessions in one process share one store a folder: each computer's index is written directly.
    const change = (s: WorkspaceSession, fn: (now: WorkspaceSettings) => WorkspaceSettings) => {
      writeSettingsToIndex(ctxOf(s).db, fn(settingsFromIndex(ctxOf(s).db)), Date.now())
      ctxOf(s).requestOrgSync()
    }
    change(b, now => ({ ...now, text: { ...now.text, size: 'large' }, library: { view: { sort: 'text asc', group: null, filter: null, where: null, show: null } } }))
    await until(() => settingsFromIndex(ctxOf(a).db).text.size === 'large')
    expect(getBlockView(ctxOf(a).db, LIBRARY_BLOCK_ID)?.sort).toEqual({ by: 'text', propertyId: null, desc: false })
    await until(() => settingsText().includes('"size": "large"'))
    // Changed apart on both, each a setting of its own: both stand.
    change(a, now => ({ ...now, spellcheck: false }))
    change(b, now => ({ ...now, text: { ...now.text, width: 'wide' } }))
    await until(() => settingsFromIndex(ctxOf(a).db).text.width === 'wide' && !settingsFromIndex(ctxOf(b).db).spellcheck)
    await until(() => settingsText().includes('"width": "wide"'))
    expect(settingsFromIndex(ctxOf(a).db)).toEqual(settingsFromIndex(ctxOf(b).db))
  }, 60_000)

  // A width set alone, with no other write (backlog #80): the log's timer is armed by the write itself, as the
  // Graph's places arm it, where it waited for the next write or save. A cover's place is kept as a width is
  // (docs/plans/page-icons-and-covers.md, 3b).
  it.each([
    { what: 'an image’s width', file: 'image-widths.json', table: 'asset_widths', column: 'width', set: setAssetWidth, value: 321 },
    { what: 'a cover’s place', file: 'cover-positions.json', table: 'cover_positions', column: 'y', set: setCoverPosition, value: 32.5 },
  ])('$what set alone on the other computer reaches the writer, and the file', async ({ file, table, column, set, value }) => {
    const [a, b] = await two()
    const copy = () => join(folder, '.aleph', file)
    const valueOf = (s: WorkspaceSession) =>
      ctxOf(s).db.prepare(`SELECT ${column} FROM ${table} WHERE block_id = ? AND path = ?`).pluck().get(NOTE, 'assets/shot.png') as number | undefined
    set(ctxOf(b), NOTE, 'assets/shot.png', value)
    await until(() => valueOf(a) === value)
    await until(() => existsSync(copy()) && readFileSync(copy(), 'utf8').includes(String(value)))
    expect(valueOf(b)).toBe(value)
    set(ctxOf(b), NOTE, 'assets/shot.png', null)
    await until(() => valueOf(a) === undefined)
    expect(valueOf(b)).toBeUndefined()
  }, 60_000)
})

describe('one History (EA13c)', () => {
  const repoOf = (name: string) => join(root, `app-${name}`, 'workspaces', workspaceKey(folder), HISTORY_REPO)
  const git = (name: string, args: string[]) => createGit(GIT, repoOf(name)).runSync(args).trim()
  const mainOf = (name: string) => git(name, ['rev-parse', 'main'])
  /** Whether `commit` is on the line of `name`'s History. */
  const onLine = (name: string, commit: string) => {
    try {
      git(name, ['merge-base', '--is-ancestor', commit, 'main'])
      return true
    } catch {
      return false
    }
  }
  async function computerWithHistory(name: string, git = GIT): Promise<WorkspaceSession> {
    const s = createWorkspaceSession(join(root, `app-${name}`), 'build-1', undefined, undefined, undefined, git)
    s.open({ path: org, dir: folder, status: 'ready' })
    open.push(s)
    await watchArmed(folder)
    return s
  }
  const committed = async (s: WorkspaceSession) => {
    present(ctxOf(s).history).commitPending()
    await present(ctxOf(s).history).settled()
  }

  it('the writer’s versions reach the other at the handover, which continues them on one line; the other commits none', async () => {
    const a = await computerWithHistory('a')
    const b = await computerWithHistory('b')
    typeOn(a, NOTE, 'Version one, on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => file().includes('Version one, on the first'))
    await committed(a)

    // You turn to the other: the first hands its versions over, and the other continues them.
    typeOn(b, OTHER, 'Version two, on the second')
    await until(() => b.writesFiles() && !a.writesFiles())
    const handedOver = mainOf('a')
    // The branch follows the writer's version on History's chain (E103).
    await present(ctxOf(b).history).settled()
    expect(onLine('b', handedOver)).toBe(true)
    await until(() => file().includes('Version two, on the second'))
    await committed(b)
    expect(mainOf('b')).not.toBe(handedOver)
    expect(onLine('b', handedOver)).toBe(true)
    // The first, which no longer writes, commits nothing.
    await committed(a)
    expect(mainOf('a')).toBe(handedOver)

    // And back: the first holds the second's versions before it writes.
    typeOn(a, NOTE, 'Version three, on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await present(ctxOf(a).history).settled()
    expect(onLine('a', mainOf('b'))).toBe(true)
    await until(() => file().includes('Version three, on the first'))
    await committed(a)
    expect(onLine('a', mainOf('b'))).toBe(true)
    expect(mainOf('a')).not.toBe(mainOf('b'))
  }, 90_000)

  // E103 (docs/plans/e103-role-handover.md): History's hand-over and the
  // taker's read of the folder's copy run in child processes. Its git takes a
  // second for each bundle and each fetch, as a large month's does.
  it('the role passes both ways while git takes a second a call, and neither computer holds the process 250 ms', async () => {
    const slow = join(root, 'slow-git')
    writeFileSync(slow, `#!/bin/sh\ncase "$1" in bundle|fetch) sleep 1 ;; esac\nGIT_EXEC_PATH="${dirname(GIT)}" exec "${GIT}" "$@"\n`)
    chmodSync(slow, 0o755)
    const a = await computerWithHistory('a', slow)
    const b = await computerWithHistory('b', slow)
    typeOn(a, NOTE, 'Version one, on the first')
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => file().includes('Version one, on the first'))
    await committed(a)
    // The two opens met each holding a first version of its own: the lines that meeting keeps apart, before any hand-over.
    const kept = (name: string) => git(name, ['for-each-ref', '--format=%(refname)', 'refs/kept/']).split('\n').filter(r => r !== '')
    const met = new Set([...kept('a'), ...kept('b')])
    /** The longest the process was held from `act` until `done`, in ms. */
    const heldUntil = async (act: () => void, done: () => boolean): Promise<number> => {
      const delay = monitorEventLoopDelay({ resolution: 10 })
      delay.enable()
      act()
      await until(done, 30_000)
      delay.disable()
      return delay.max / 1e6
    }
    expect(await heldUntil(() => typeOn(b, OTHER, 'Version two, on the second'), () => b.writesFiles() && !a.writesFiles())).toBeLessThan(250)
    await until(() => file().includes('Version two, on the second'))
    await committed(b)
    expect(await heldUntil(() => typeOn(a, NOTE, 'Version three, on the first'), () => a.writesFiles() && !b.writesFiles())).toBeLessThan(250)
    await present(ctxOf(a).history).settled()
    await present(ctxOf(b).history).settled()
    // One line: the first holds every version the second made, and no hand-over kept a line apart.
    expect(onLine('a', mainOf('b'))).toBe(true)
    expect([...kept('a'), ...kept('b')].filter(r => !met.has(r))).toEqual([])
  }, 90_000)
})

describe('a computer that seeded its own document apart (#1378)', () => {
  /** The first computer types, writes the files and a base, and the base is moved aside: a second computer seeds apart, from other files under another peer. */
  async function baseHeldAway(): Promise<{ a: WorkspaceSession; documentDir: string }> {
    const a = await computer('a')
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => file().includes('Typed on the first'))
    const documentDir = join(folder, '.aleph', 'document')
    await until(() => existsSync(documentDir) && readdirSync(documentDir).some(v => existsSync(join(documentDir, v, 'manifest.json'))), 30_000)
    renameSync(documentDir, join(root, 'held-base'))
    return { a, documentDir }
  }

  it('never gives the files to a computer that seeded apart, and gives them once it has joined the first one’s document (#1378)', async () => {
    // The second computer must seed at once, with no wait on a base (the wait reads this from #1365's step on).
    vi.stubEnv('ALEPH_BASE_WAIT_MS', '0')
    try {
      const { a, documentDir } = await baseHeldAway()
      const b = await computer('b')
      updateBlock(ctxOf(a), OTHER, 'Written on the first after the second came', null)
      await until(() => file().includes('Written on the first after the second came'))
      typeOn(b, NOTE, 'Typed on the second')
      // Two watch polls and two role ticks.
      await sleep(12_000)
      expect(b.writesFiles()).toBe(false)
      expect(file()).toContain('Written on the first after the second came')
      // A computer that does not write the files, apart or not, may not tell which attachments are unused (#1353).
      expect(b.assetHold()).toBe('not-writer')
      // The base arrives: the second joins the first's document, its edit made again, and takes the files at its gesture.
      cpSync(join(root, 'held-base'), documentDir, { recursive: true })
      await until(() => contentOf(b, OTHER) === 'Written on the first after the second came', 30_000)
      await until(() => contentOf(a, NOTE) === 'Typed on the second', 30_000)
      await until(() => b.writesFiles(), 30_000)
      await until(() => b.assetHold() === null, 30_000)
      await until(() => file().includes('Typed on the second') && file().includes('Written on the first after the second came'), 30_000)
    } finally {
      vi.unstubAllEnvs()
    }
  }, 150_000)

  it('a computer still seeding takes no role, and writes no base of its own (#1390)', async () => {
    vi.stubEnv('ALEPH_BASE_WAIT_MS', '0')
    try {
      const { a, documentDir } = await baseHeldAway()
      const devicesDir = join(folder, '.aleph', 'devices')
      const before = new Set(readdirSync(devicesDir))
      const b = await computer('b')
      let wrote = false
      const end = Date.now() + 7000
      while (Date.now() < end) {
        if (b.writesFiles()) wrote = true
        await sleep(50)
      }
      expect(wrote, 'the second computer took the files while it seeded').toBe(false)
      expect(a.writesFiles()).toBe(true)
      const bIds = readdirSync(devicesDir).filter(d => !before.has(d))
      expect(bIds).toHaveLength(1)
      const bases = existsSync(documentDir) ? readdirSync(documentDir).filter(v => existsSync(join(documentDir, v, 'manifest.json'))) : []
      const by = bases.map(v => (JSON.parse(readFileSync(join(documentDir, v, 'manifest.json'), 'utf8')) as { by: string }).by)
      expect(by, 'a base the second computer wrote').not.toContain(bIds[0])
    } finally {
      vi.unstubAllEnvs()
    }
  }, 60_000)
  it('a computer that closed before its first base leaves the files to the next, which writes them; back, it joins the base written meanwhile (#1435)', async () => {
    const a = await computer('a')
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => file().includes('Typed on the first'))
    a.close()
    open.splice(open.indexOf(a), 1)
    // The folder as a first open that quit before its base leaves it: no base, and no device file naming one.
    const documentDir = join(folder, '.aleph', 'document')
    const devicesDir = join(folder, '.aleph', 'devices')
    rmSync(documentDir, { recursive: true, force: true })
    const before = new Set(readdirSync(devicesDir))
    for (const d of before) {
      const path = join(devicesDir, d, 'device.json')
      if (!existsSync(path)) continue
      const facts = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      delete facts.base
      writeFileSync(path, `${JSON.stringify(facts, null, 2)}\n`)
    }
    const b = await computer('b')
    await until(() => b.writesFiles(), 10_000)
    typeOn(b, OTHER, 'Typed on the second')
    const bId = () => readdirSync(devicesDir).find(d => !before.has(d))
    const basesBy = () =>
      existsSync(documentDir)
        ? readdirSync(documentDir)
            .filter(v => existsSync(join(documentDir, v, 'manifest.json')))
            .map(v => (JSON.parse(readFileSync(join(documentDir, v, 'manifest.json'), 'utf8')) as { by: string }).by)
        : []
    await until(() => file().includes('Typed on the second') && basesBy().includes(bId() ?? ''), 30_000)
    const back = await computer('a')
    // Back, it joins the second's base, and the computers in use change nothing: an edit there with no gesture reaches
    // the second through its log, and the second keeps the files. Made with a gesture, the edit would move the files at
    // once or a second later, by how soon after the open it came (backlog #1489).
    updateBlock(ctxOf(back), NOTE, 'Typed on the first, back', null)
    await until(() => contentOf(b, NOTE) === 'Typed on the first, back', 60_000)
    expect(back.writesFiles()).toBe(false)
    await until(() => file().includes('Typed on the first, back') && file().includes('Typed on the second'), 30_000)
    // Your gesture there moves the files, as on any computer of the workspace's lineage.
    typeOn(back, OTHER, 'Typed on the first, back, with a gesture')
    await until(() => back.writesFiles() && !b.writesFiles(), 30_000)
    await until(() => file().includes('Typed on the first, back, with a gesture'), 30_000)
  }, 150_000)
})
