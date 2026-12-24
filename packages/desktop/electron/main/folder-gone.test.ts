// A workspace folder renamed beside itself (#1694, docs/plans/rename-the-folder.md,
// part 1): in the Finder, or by a sync service carrying another computer's
// rename. No write makes the old folder again, and the folder is looked for
// beside itself: at a launch, and at each poll for two minutes once an open
// workspace's folder goes. One folder there holding `home.org` and this
// computer's device folder is the workspace, and it opens there with its
// index; none, or two copies, and the window says Aleph can't find it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present } from '@aleph/shared'
import { writeFolderText } from './org-sync/test-support.js'
import { updateBlock } from './services/block-edits.js'
import { writeGraphPositions } from './services/graph.js'
import { saveAsset } from './services/assets.js'
import { loadConfig, saveConfig } from './config.js'
import { deviceIdIn } from './document/device.js'
import { DocumentFolder } from './document/folder.js'
import { writeCopyText } from './workspace-files.js'
import { workspaceIndexPath } from './workspace-index.js'
import { GONE_LOOK_MS } from './workspace-moved.js'
import { resolveWorkspace } from './workspace.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { GIT } from '../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'f1000000-0000-4000-a000-000000000001'
const stamp = '[2026-10-08 Thu 09:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${stamp}\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A list of seeds to order
${drawer(NOTE)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** 2026
${drawer('f1000000-0000-4000-a000-000000000002')}**** 2026-10 October
${drawer('f1000000-0000-4000-a000-000000000003')}***** 2026-10-08 Thursday
${drawer('f1000000-0000-4000-a000-000000000004')}****** Water the tomatoes
${drawer('f1000000-0000-4000-a000-000000000005')}`

/** How often an open session reads its folder besides the watch (`session/watch.ts`). */
const POLL_MS = 5000

let root: string
let session: WorkspaceSession | null = null
const moved: string[] = []

beforeEach(() => {
  // Its real path: the folder found beside the one gone is named by the parent's real path.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'aleph-folder-gone-')))
  mkdirSync(notes())
  writeFolderText(notes(), ORG)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0, 5))
  moved.length = 0
})

afterEach(() => {
  session?.close()
  session = null
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const app = () => join(root, 'app')
const notes = () => join(root, 'Notes')
const studio = () => join(root, 'Studio')

/** A session open on the workspace in `Notes`, as a launch opens it. */
function start(): WorkspaceSession {
  const none = undefined
  const s = createWorkspaceSession(app(), 'build-1', none, none, none, GIT, none, none, none, none, none, none, none, none, none, none, (status) => {
    moved.push(present(status.dir))
  })
  s.open({ path: join(notes(), 'home.org'), dir: notes(), status: 'ready' })
  session = s
  return s
}

/** A minute and more on the clock: the first open's saves, its snapshot, the idle check and History's commit. */
async function settle(s: WorkspaceSession): Promise<void> {
  await vi.advanceTimersByTimeAsync(70_000)
  await present(present(s.getCtx()).history).settled()
}

/** Every file under `dir`, `.aleph/` included, with its text. */
function filesIn(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out[join(entry.parentPath, entry.name).slice(dir.length + 1)] = readFileSync(join(entry.parentPath, entry.name), 'utf8')
  }
  return out
}

/** Every record of `device`'s logs in `folder`, as one run of bytes: a row's text shows in it. */
function logged(folder: string, device: string): Buffer {
  const logs = new DocumentFolder(folder, device)
  return Buffer.concat(logs.logs().flatMap((log) => logs.readLog(log.path).records.map(([, bytes]) => bytes)))
}

describe('no write makes the workspace folder again (#1694)', () => {
  it('refuses each write under .aleph/, and an attachment, once the folder is gone, and in a folder holding no home.org', () => {
    const device = new DocumentFolder(notes(), 'a1000000-0000-4000-a000-000000000001')
    device.writeDevice({ name: 'A computer', kind: 'desktop' })
    renameSync(notes(), studio())
    expect(() => {
      device.writeDevice({ name: 'A computer', kind: 'desktop', seen: 1 })
    }).toThrow(/can’t find the workspace folder/u)
    expect(() => {
      device.append([[0, new Uint8Array([1, 2, 3])]], Date.UTC(2026, 9, 8), 'UTC', null)
    }).toThrow(/can’t find the workspace folder/u)
    expect(() => {
      device.beginBase('0001')
    }).toThrow(/can’t find the workspace folder/u)
    expect(() => {
      writeCopyText(notes(), 'image-widths.json', '{}\n')
    }).toThrow(/can’t find the workspace folder/u)
    expect(() => saveAsset(notes(), 'a picture.png', new Uint8Array([1]))).toThrow(/can’t find the workspace folder/u)
    expect(existsSync(notes())).toBe(false)

    // A folder at the old path holding no home.org is no workspace: nothing lands in it.
    mkdirSync(join(notes(), '.aleph'), { recursive: true })
    expect(() => {
      writeCopyText(notes(), 'image-widths.json', '{}\n')
    }).toThrow(/can’t find the workspace folder/u)
    expect(filesIn(notes())).toEqual({})
  })
})

describe('a workspace folder gone is looked for beside itself (#1694)', () => {
  it('follows its folder renamed under an open session, the old path never comes back, and the edit made meanwhile lands', async () => {
    const s = start()
    await settle(s)
    const oldIndex = workspaceIndexPath(app(), notes())
    const device = present(deviceIdIn(oldIndex))
    const ctx = present(s.getCtx())

    renameSync(notes(), studio())
    // An edit of the text, and a node placed in the Graph, whose files are in `.aleph/`.
    updateBlock(ctx, NOTE, 'A list of seeds to order before spring', null)
    writeGraphPositions(ctx, [[NOTE, 120, -40]])
    // The save and the copies come due, and find no folder to write.
    await vi.advanceTimersByTimeAsync(3000)
    expect(existsSync(notes())).toBe(false)

    // The poll finds the folder beside it, and the workspace opens there.
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(existsSync(notes())).toBe(false)
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: studio() })
    expect(moved).toEqual([studio()])
    expect(readFileSync(join(studio(), 'home.org'), 'utf8')).toContain('A list of seeds to order before spring')

    // Its index came with it, this computer's id and History's versions in it, and nothing points at the old path.
    const newIndex = workspaceIndexPath(app(), studio())
    expect(existsSync(oldIndex)).toBe(false)
    expect(deviceIdIn(newIndex)).toBe(device)
    expect(existsSync(join(newIndex, HISTORY_REPO))).toBe(true)
    expect(JSON.parse(readFileSync(join(newIndex, 'workspace.json'), 'utf8'))).toEqual({ dir: studio() })
    expect(loadConfig(app())).toEqual({ workspaceDir: studio(), recentWorkspaces: [studio()] })

    // The session goes on there: an edit lands in the files and this computer's log in the folder found.
    updateBlock(present(s.getCtx()), NOTE, 'A list of seeds to order, and the beans', null)
    await settle(s)
    s.close()
    session = null
    expect(existsSync(notes())).toBe(false)
    expect(readFileSync(join(studio(), 'home.org'), 'utf8')).toContain('and the beans')
    expect(logged(studio(), device).includes('and the beans')).toBe(true)
  })

  // Waits for macedotavares/aleph-backlog#1921: `writeLog` forgets the waiting edits before the append, so the one refused
  // while the folder is away is lost from the log (the document keeps it, and a base holds it). Drop `.fails` once #1921 lands.
  it.fails('what this computer wrote while the folder was away reaches its log in the folder found', async () => {
    const s = start()
    await settle(s)
    const device = present(deviceIdIn(workspaceIndexPath(app(), notes())))
    renameSync(notes(), studio())
    updateBlock(present(s.getCtx()), NOTE, 'A list of seeds to order before spring', null)
    await vi.advanceTimersByTimeAsync(3000 + POLL_MS)
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: studio() })
    await settle(s)
    s.close()
    session = null
    expect(logged(studio(), device).includes('before spring')).toBe(true)
  })

  it('finds a folder still arriving at a later poll, within two minutes', async () => {
    const s = start()
    await settle(s)
    const device = present(deviceIdIn(workspaceIndexPath(app(), notes())))
    renameSync(notes(), studio())
    // This computer's device folder has not arrived yet.
    const devices = join(studio(), '.aleph', 'devices', device)
    renameSync(devices, join(root, 'arriving'))
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: notes() })
    expect(existsSync(notes())).toBe(false)

    renameSync(join(root, 'arriving'), devices)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: studio() })
  })

  it('opens neither of two copies side by side, and says it can’t find the workspace after two minutes', async () => {
    const s = start()
    await settle(s)
    renameSync(notes(), studio())
    const copy = join(root, 'Studio copy')
    cpSync(studio(), copy, { recursive: true })
    const before = { studio: filesIn(studio()), copy: filesIn(copy) }

    await vi.advanceTimersByTimeAsync(GONE_LOOK_MS - POLL_MS)
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: notes() })
    await vi.advanceTimersByTimeAsync(2 * POLL_MS)
    expect(s.getStatus()).toEqual({ path: null, dir: notes(), status: 'missing' })
    expect(s.getCtx()).toBeNull()
    expect(moved).toEqual([])
    expect(loadConfig(app())).toBeNull()
    expect(existsSync(notes())).toBe(false)
    expect({ studio: filesIn(studio()), copy: filesIn(copy) }).toEqual(before)
  })

  it('at a launch, opens the configured folder where it stands beside itself, with its index and the recents moved there', async () => {
    const s = start()
    await settle(s)
    s.close()
    session = null
    const device = present(deviceIdIn(workspaceIndexPath(app(), notes())))
    saveConfig(app(), { workspaceDir: notes(), recentWorkspaces: [notes(), join(root, 'Elsewhere')] })
    renameSync(notes(), studio())

    expect(resolveWorkspace(app())).toEqual({ path: join(studio(), 'home.org'), dir: studio(), status: 'ready', movedFrom: notes() })
    expect(loadConfig(app())).toEqual({ workspaceDir: studio(), recentWorkspaces: [studio(), join(root, 'Elsewhere')] })
    expect(deviceIdIn(workspaceIndexPath(app(), studio()))).toBe(device)
  })

  it('at a launch, with two copies beside it, opens neither and leaves the config as it was', async () => {
    const s = start()
    await settle(s)
    s.close()
    session = null
    const config = { workspaceDir: notes(), recentWorkspaces: [notes()] }
    saveConfig(app(), config)
    renameSync(notes(), studio())
    cpSync(studio(), join(root, 'Studio copy'), { recursive: true })

    expect(resolveWorkspace(app())).toEqual({ path: null, dir: notes(), status: 'missing' })
    expect(loadConfig(app())).toEqual(config)
  })

  it('at a launch, sets aside what an old workspace left at the new path’s key, and keeps it', async () => {
    const s = start()
    await settle(s)
    s.close()
    session = null
    saveConfig(app(), { workspaceDir: notes(), recentWorkspaces: [notes()] })
    // A workspace that once stood at `Studio`, its History kept in app data.
    const taken = workspaceIndexPath(app(), studio())
    mkdirSync(join(taken, HISTORY_REPO), { recursive: true })
    writeFileSync(join(taken, HISTORY_REPO, 'HEAD'), 'ref: refs/heads/main\n')
    renameSync(notes(), studio())

    expect(resolveWorkspace(app())).toMatchObject({ status: 'ready', dir: studio() })
    const setAside = readdirSync(join(app(), 'workspaces')).filter((name) => name.startsWith(`${taken.slice(-16)}-`))
    expect(setAside).toHaveLength(1)
    expect(readFileSync(join(app(), 'workspaces', present(setAside[0]), HISTORY_REPO, 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
  })
})
