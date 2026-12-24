// A workspace renamed renames its folder (#1694, docs/plans/rename-the-folder.md,
// part 2), on real folders: the name typed in Settings moves the open
// workspace's folder to the name's form, and the index follows whole (its
// device id, activity log and vectors, with nothing built again). The folder
// stays, with the name set, when another folder holds the name or the parent
// can't be written. A stop after each step is finished at the next launch.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present } from '@aleph/shared'
import { updateBlock } from './services/block-edits.js'
import { writeFolderText } from './org-sync/test-support.js'
import { loadConfig, saveConfig } from './config.js'
import { deviceIdIn } from './document/device.js'
import { workspaceIndexPath } from './workspace-index.js'
import { resolveWorkspace } from './workspace.js'
import { renameOpenWorkspace, type RenameStep } from './workspace-rename.js'
import { readWorkspaceSettings } from './workspace-settings.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { GIT } from '../../test-support/session-waits.js'

// A refused rename of the folder, for the case the system says no: `refuse` names the path whose rename fails.
const fsHold = vi.hoisted(() => ({ refuse: null as string | null, refuseInto: null as string | null }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (fsHold.refuse !== null && from === fsHold.refuse) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      // The last save's landing in the folder, refused: the disk full, or the file locked.
      if (fsHold.refuseInto !== null && to.startsWith(fsHold.refuseInto)) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      actual.renameSync(from, to)
    },
  }
})
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'f1000000-0000-4000-a000-000000000001'
const stamp = '[2026-10-08 Thu 09:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${stamp}\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A list of seeds to order
${drawer(NOTE)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

let root: string
let session: WorkspaceSession | null = null
let restarts = 0

beforeEach(() => {
  // Its real path: a folder's index key is made from it.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'aleph-rename-')))
  mkdirSync(notes())
  writeFolderText(notes(), ORG)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0, 5))
  restarts = 0
  fsHold.refuse = null
  fsHold.refuseInto = null
})

afterEach(() => {
  session?.close()
  session = null
  vi.useRealTimers()
  chmodSync(root, 0o755)
  rmSync(root, { recursive: true, force: true })
})

const app = () => join(root, 'app')
const notes = () => join(root, 'Notes')
const studio = () => join(root, 'Studio')

/** A session open on the workspace in `Notes`, its first open's saves settled. */
async function start(): Promise<WorkspaceSession> {
  const none = undefined
  const s = createWorkspaceSession(app(), 'build-1', none, none, none, GIT)
  s.open({ path: join(notes(), 'home.org'), dir: notes(), status: 'ready' })
  session = s
  await vi.advanceTimersByTimeAsync(70_000)
  await present(present(s.getCtx()).history).settled()
  return s
}

const rename = (s: WorkspaceSession, name: string | null, stopAfter?: RenameStep) =>
  renameOpenWorkspace(
    s,
    app(),
    () => {
      restarts += 1
    },
    name,
    stopAfter === undefined
      ? undefined
      : (step) => {
          if (step === stopAfter) throw new Error(`stopped after ${step}`)
        },
  )

const folders = () => readdirSync(root).filter((name) => name !== 'app')

describe('the folder follows the name (#1694)', () => {
  it('renames the folder and moves the index whole: its device id, activity and vectors, with no org file read again', async () => {
    const s = await start()
    const oldIndex = workspaceIndexPath(app(), notes())
    const device = present(deviceIdIn(oldIndex))
    writeFileSync(join(oldIndex, 'activity.db'), 'the activity log')
    writeFileSync(join(oldIndex, 'vectors.db'), 'the vectors')
    saveConfig(app(), { workspaceDir: notes(), recentWorkspaces: [notes(), join(root, 'Elsewhere')] })

    expect(rename(s, 'Studio')).toEqual({ folder: 'renamed' })

    expect(folders()).toEqual(['Studio'])
    expect(s.getStatus()).toEqual({ path: join(studio(), 'home.org'), dir: studio(), status: 'ready', movedFrom: notes() })
    expect(restarts).toBe(1)
    const index = workspaceIndexPath(app(), studio())
    expect(existsSync(oldIndex)).toBe(false)
    expect(deviceIdIn(index)).toBe(device)
    expect(readFileSync(join(index, 'activity.db'), 'utf8')).toBe('the activity log')
    expect(readFileSync(join(index, 'vectors.db'), 'utf8')).toBe('the vectors')
    expect(JSON.parse(readFileSync(join(index, 'workspace.json'), 'utf8'))).toEqual({ dir: studio() })
    // The index as it was: the open at the new path read no org file again, and found History's versions.
    expect((JSON.parse(readFileSync(join(index, 'last-open.json'), 'utf8')) as { path: string }).path).toBe('kept')
    expect(existsSync(join(index, HISTORY_REPO))).toBe(true)
    // The name is set, the config holds the new path once, and the recents hold it once, in the same place.
    expect(readWorkspaceSettings(studio()).name).toBe('Studio')
    expect(loadConfig(app())).toEqual({ workspaceDir: studio(), recentWorkspaces: [studio(), join(root, 'Elsewhere')] })
    expect(readdirSync(join(app(), 'workspaces'))).toHaveLength(1)
  })

  it('gives a name a folder can’t hold a dash for each character, and keeps the name as typed', async () => {
    const s = await start()
    expect(rename(s, 'Work: 2026/27')).toEqual({ folder: 'renamed' })
    expect(folders()).toEqual(['Work- 2026-27'])
    expect(readWorkspaceSettings(join(root, 'Work- 2026-27')).name).toBe('Work: 2026/27')
  })

  it('renames a change of case alone', async () => {
    const s = await start()
    expect(rename(s, 'notes')).toEqual({ folder: 'renamed' })
    expect(folders()).toEqual(['notes'])
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: join(root, 'notes'), movedFrom: notes() })
    expect(loadConfig(app())?.workspaceDir).toBe(join(root, 'notes'))
  })

  it('moves a second rename on, the first one’s tracks gone', async () => {
    const s = await start()
    rename(s, 'Studio')
    await vi.advanceTimersByTimeAsync(70_000)
    expect(rename(s, 'Atelier')).toEqual({ folder: 'renamed' })
    expect(folders()).toEqual(['Atelier'])
    expect(readdirSync(join(app(), 'workspaces'))).toHaveLength(1)
    expect(loadConfig(app())).toEqual({ workspaceDir: join(root, 'Atelier'), recentWorkspaces: [join(root, 'Atelier')] })
  })

  it('sets an old workspace’s History aside from the new key, and keeps it', async () => {
    const s = await start()
    // A workspace that once stood at `Studio`: its History kept in app data.
    const taken = workspaceIndexPath(app(), studio())
    mkdirSync(join(taken, HISTORY_REPO), { recursive: true })
    writeFileSync(join(taken, HISTORY_REPO, 'HEAD'), 'ref: refs/heads/main\n')

    expect(rename(s, 'Studio')).toEqual({ folder: 'renamed' })
    const setAside = readdirSync(join(app(), 'workspaces')).filter((name) => name.startsWith(`${taken.slice(-16)}-`))
    expect(setAside).toHaveLength(1)
    expect(readFileSync(join(app(), 'workspaces', present(setAside[0]), HISTORY_REPO, 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
    expect(existsSync(join(taken, HISTORY_REPO))).toBe(true)
  })
})

describe('the folder stays, the name is set (#1694)', () => {
  it('leaves the folder when another holds the name, and says so', async () => {
    const s = await start()
    mkdirSync(studio())
    writeFileSync(join(studio(), 'unrelated.txt'), 'not a workspace')
    expect(rename(s, 'Studio')).toEqual({ folder: 'kept', why: 'taken' })
    expect(folders().sort()).toEqual(['Notes', 'Studio'])
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: notes() })
    expect(s.getStatus().movedFrom).toBeUndefined()
    expect(restarts).toBe(0)
    expect(readWorkspaceSettings(notes()).name).toBe('Studio')
    expect(readFileSync(join(studio(), 'unrelated.txt'), 'utf8')).toBe('not a workspace')
  })

  it('leaves the folder when its parent can’t be written', async () => {
    const s = await start()
    chmodSync(root, 0o555)
    // A root user writes anywhere: the check holds where the system refuses.
    const result = rename(s, 'Studio')
    chmodSync(root, 0o755)
    if (result.folder === 'renamed') return
    expect(result).toEqual({ folder: 'kept', why: 'unwritable' })
    expect(folders()).toEqual(['Notes'])
    expect(readWorkspaceSettings(notes()).name).toBe('Studio')
  })

  it('leaves a folder reached through a link, and a name with nothing for a folder', async () => {
    const link = join(root, 'Link')
    symlinkSync(notes(), link)
    const none = undefined
    const s = createWorkspaceSession(app(), 'build-1', none, none, none, GIT)
    s.open({ path: join(link, 'home.org'), dir: link, status: 'ready' })
    session = s
    expect(rename(s, 'Studio')).toEqual({ folder: 'kept', why: 'unmovable' })
    expect(folders().sort()).toEqual(['Link', 'Notes'])
    expect(rename(s, '...')).toEqual({ folder: 'kept', why: 'unnamable' })
    expect(readWorkspaceSettings(link).name).toBe('...')
  })

  it('leaves the folder when it has the name’s form already', async () => {
    const s = await start()
    expect(rename(s, 'Notes')).toEqual({ folder: 'kept' })
    expect(rename(s, ' Notes. ')).toEqual({ folder: 'kept' })
    expect(restarts).toBe(0)
    expect(folders()).toEqual(['Notes'])
  })

  it('clearing the name sets none and leaves the folder', async () => {
    const s = await start()
    rename(s, 'Studio')
    await vi.advanceTimersByTimeAsync(70_000)
    expect(rename(s, null)).toEqual({ folder: 'kept' })
    expect(readWorkspaceSettings(studio()).name).toBeNull()
    expect(folders()).toEqual(['Studio'])
  })

  it('opens the old path again when the system refuses the folder’s rename, with its reason', async () => {
    const s = await start()
    saveConfig(app(), { workspaceDir: notes(), recentWorkspaces: [notes()] })
    const device = present(deviceIdIn(workspaceIndexPath(app(), notes())))
    fsHold.refuse = notes()
    expect(rename(s, 'Studio')).toEqual({ folder: 'kept', why: 'failed', detail: 'EPERM' })
    expect(folders()).toEqual(['Notes'])
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: notes() })
    expect(s.getCtx()).not.toBeNull()
    expect(loadConfig(app())).toEqual({ workspaceDir: notes(), recentWorkspaces: [notes()] })
    expect(deviceIdIn(workspaceIndexPath(app(), notes()))).toBe(device)
    expect(readWorkspaceSettings(notes()).name).toBe('Studio')
  })
})

describe('a last save that fails stops the rename (#1946)', () => {
  it('leaves the folder where it is, the name set and the session open, when the last save can’t land', async () => {
    const s = await start()
    saveConfig(app(), { workspaceDir: notes(), recentWorkspaces: [notes()] })
    updateBlock(present(s.getCtx()), NOTE, 'Typed just before the rename', null)
    fsHold.refuseInto = notes()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = rename(s, 'Studio')
    error.mockRestore()
    fsHold.refuseInto = null

    expect(result).toEqual({ folder: 'kept', why: 'unsaved' })
    expect(folders()).toEqual(['Notes'])
    expect(readWorkspaceSettings(notes()).name).toBe('Studio')
    expect(s.getStatus()).toMatchObject({ status: 'ready', dir: notes() })
    expect(s.getCtx()).not.toBeNull()
    expect(loadConfig(app())).toEqual({ workspaceDir: notes(), recentWorkspaces: [notes()] })
    expect(restarts).toBe(0)
  })
})

describe('a stop after each step, then a launch (#1694)', () => {
  const steps: Array<[RenameStep, string]> = [
    ['closed', 'Notes'],
    ['moving', 'Notes'],
    ['folder', 'Studio'],
    ['pointers', 'Studio'],
  ]
  it.each(steps)('after %s: one workspace, its index and device id kept, the recents holding it once', async (step, where) => {
    const s = await start()
    const device = present(deviceIdIn(workspaceIndexPath(app(), notes())))
    saveConfig(app(), { workspaceDir: notes(), recentWorkspaces: [notes(), join(root, 'Elsewhere')] })

    expect(() => rename(s, 'Studio', step)).toThrow(`stopped after ${step}`)
    s.close()
    session = null

    const status = resolveWorkspace(app())
    const dir = join(root, where)
    expect(status).toMatchObject({ status: 'ready', dir })
    expect(folders()).toEqual([where])
    expect(loadConfig(app())).toEqual({ workspaceDir: dir, recentWorkspaces: [dir, join(root, 'Elsewhere')] })
    expect(deviceIdIn(workspaceIndexPath(app(), dir))).toBe(device)
    expect(readdirSync(join(app(), 'workspaces'))).toHaveLength(1)
    // What the stop left: the name is set (the session saved it before the folder moved).
    expect(readWorkspaceSettings(dir).name).toBe('Studio')
    // The window moves its tabs when a launch finished the move.
    expect(status.movedFrom).toBe(step === 'folder' ? notes() : undefined)
  })
})
