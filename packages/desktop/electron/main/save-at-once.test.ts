// A save that lands at once (under the pool's bytes, or one its caller must
// have landed: a quit, History opening) reads the folder, renders, stages and
// writes in one stretch. A long render leaves another app time to save a file
// the save writes, between its caller's read and its write (LR1, backlog #90,
// docs/plans/save-asks-again.md). The save asks again before it writes, once
// it has held the process `ALEPH_SAVE_ASK_AGAIN_MS` (0 here: every save
// asks): with a file changed, nothing of it is written, and the edit merges
// with what Aleph holds, through the reload, or the close's merge at a quit.
// The other app's save is staged while the save stages its own files, the
// last thing it does before it writes them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { splitWrittenMark } from '@aleph/org'
import { writeFolderText } from './org-sync/test-support.js'
import { blobId, readOrgFileRecords, readOrgFileState } from './org-file-state.js'
import { updateBlock } from './services/block-edits.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { workspaceKey } from './workspace-index.js'
import { createGit } from './history/git.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { GIT } from '../../test-support/session-waits.js'
import { present } from '@aleph/shared'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

/** What runs once, the next time a save stages its files: another app saving a file meanwhile. */
const hook = vi.hoisted(() => ({ during: null as (() => void) | null }))
vi.mock('./workspace-folder.js', async (original) => {
  const real = await original<typeof import('./workspace-folder.js')>()
  return {
    ...real,
    stageTextsSync: (...args: Parameters<typeof real.stageTextsSync>) => {
      const during = hook.during
      hook.during = null
      during?.()
      return real.stageTextsSync(...args)
    },
  }
})

const NOTE = 'fb000000-0000-4000-a000-000000000001'
const OTHER = 'fb000000-0000-4000-a000-000000000002'
const stamp = '[2026-10-08 Thu 09:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${stamp}\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}*** A second note
${drawer(OTHER)}`

let root: string
let session: WorkspaceSession | null = null
let ask: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-save-at-once-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), ORG)
  ask = process.env['ALEPH_SAVE_ASK_AGAIN_MS']
  process.env['ALEPH_SAVE_ASK_AGAIN_MS'] = '0'
  hook.during = null
})

afterEach(() => {
  session?.close()
  session = null
  hook.during = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (ask === undefined) delete process.env['ALEPH_SAVE_ASK_AGAIN_MS']
  else process.env['ALEPH_SAVE_ASK_AGAIN_MS'] = ask
  rmSync(root, { recursive: true, force: true })
})

const folder = () => join(root, 'workspace')
const home = () => splitWrittenMark(readFileSync(join(folder(), 'home.org'), 'utf8')).body

function start(): WorkspaceSession {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, undefined, undefined, GIT)
  s.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
  session = s
  return s
}

const ctx = (s: WorkspaceSession) => present(s.getCtx())
const marked = (s: WorkspaceSession) => present(readOrgFileState(ctx(s).db)).dirty
const content = (s: WorkspaceSession, id: string) => ctx(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
const logged = (spy: { mock: { calls: unknown[][] } }, line: RegExp) => spy.mock.calls.filter((call) => line.test(String(call[0]))).length
const MET = /^\[org\] a save found 1 file changed outside Aleph as it landed/u
const MERGED = /^\[org\] reloaded 1 file by heading .*merged with an unsaved edit, 0 conflicts/u
const headText = () => createGit(GIT, join(root, 'app', 'workspaces', workspaceKey(folder()), HISTORY_REPO)).runSync(['cat-file', 'blob', 'main:home.org'])

/** Home's file saved in another app, its second note edited, while Aleph's next save stages its files. */
function editOutsideDuringTheSave(): void {
  hook.during = () => {
    writeFileSync(join(folder(), 'home.org'), home().replace('* A second note\n', '* A second note, edited outside\n'))
  }
}

describe('a file edited outside Aleph while a save that lands at once renders (#90)', () => {
  it('keeps its edit when the debounced save meets it: nothing of the save is written, the reload takes it in, and its save writes both', () => {
    vi.useFakeTimers()
    const s = start()
    const log = vi.spyOn(console, 'log')
    updateBlock(ctx(s), NOTE, 'Typed in Aleph', null)
    editOutsideDuringTheSave()
    vi.advanceTimersByTime(1_000)
    // The save asked before it wrote: the file is as the other app left it.
    expect(logged(log, MET)).toBe(1)
    expect(home()).toContain('* A second note, edited outside\n')
    expect(home()).not.toContain('Typed in Aleph')
    expect(marked(s)).toBe(true)

    // The save it armed again reads the file in by heading first, then writes both.
    vi.advanceTimersByTime(1_000)
    expect(logged(log, MERGED)).toBe(1)
    expect(home()).toContain('* A second note, edited outside\n')
    expect(home()).toContain('* Typed in Aleph\n')
    expect(content(s, OTHER)).toBe('A second note, edited outside')
    expect(content(s, NOTE)).toBe('Typed in Aleph')
    expect(marked(s)).toBe(false)
    expect(readOrgFileRecords(ctx(s).db).get('home.org')?.blob).toBe(blobId(home()))
  })

  it('keeps its edit when a quit’s save meets it: the two merge as at any quit, and the next launch loads both', () => {
    vi.useFakeTimers()
    const s = start()
    updateBlock(ctx(s), NOTE, 'Typed just before the quit', null)
    editOutsideDuringTheSave()
    s.close()
    session = null
    expect(home()).toContain('* A second note, edited outside\n')
    expect(home()).toContain('* Typed just before the quit\n')

    const again = start()
    expect(content(again, OTHER)).toBe('A second note, edited outside')
    expect(content(again, NOTE)).toBe('Typed just before the quit')
    expect(marked(again)).toBe(false)
  })

  it('keeps its edit when History opening lands the save: the reload goes first, and the version listed holds both', async () => {
    vi.useFakeTimers()
    const s = start()
    await present(ctx(s).history).settled()
    const log = vi.spyOn(console, 'log')
    updateBlock(ctx(s), NOTE, 'Typed in Aleph', null)
    editOutsideDuringTheSave()

    await present(ctx(s).settleVersion)()
    expect(logged(log, MET)).toBe(1)
    expect(logged(log, MERGED)).toBe(1)
    expect(home()).toContain('* A second note, edited outside\n')
    expect(home()).toContain('* Typed in Aleph\n')
    expect(content(s, OTHER)).toBe('A second note, edited outside')
    expect(marked(s)).toBe(false)
    expect(headText()).toContain('* A second note, edited outside\n')
    expect(headText()).toContain('* Typed in Aleph\n')
  })

  it('asks nothing when the save held the process less than the bound: a quick save writes as before', () => {
    process.env['ALEPH_SAVE_ASK_AGAIN_MS'] = String(60 * 60 * 1000)
    vi.useFakeTimers()
    const s = start()
    const log = vi.spyOn(console, 'log')
    updateBlock(ctx(s), NOTE, 'Typed in Aleph', null)
    vi.advanceTimersByTime(1_000)
    expect(logged(log, MET)).toBe(0)
    expect(home()).toContain('* Typed in Aleph\n')
    expect(marked(s)).toBe(false)
  })
})
