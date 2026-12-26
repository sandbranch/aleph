// When a session commits (H1, docs/plans/history.md, "When it commits"):
// the file as found at every open, what the saves wrote when a row is left,
// after a quiet stretch or ten minutes of unbroken editing, the last of it at
// close, and an outside edit's versions: the file's, then what Aleph wrote
// back (LR1); a filing of the phone's captures, a version of its own (M2).
// And the folder's copy of the history (V2,
// docs/plans/v2-self-contained-workspace.md): written at close and every half
// hour, and read in by an open whose key has no history. And at a quit, what
// changed outside Aleph is its own version whatever git may answer at once
// (macedotavares/aleph-backlog#1322).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { splitText } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { writeFolderText } from '../org-sync/test-support.js'
import { updateBlock } from '../services/block-edits.js'
import { workspaceKey } from '../workspace-index.js'
import { createWorkspaceSession, type WorkspaceSession } from '../workspace-session.js'
import { createGit } from './git.js'
import { HISTORY_REPO, historyBundleDir, historyBundles } from './workspace-history.js'
import { GIT, watchArmed } from '../../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'hh000000-0000-4000-a000-000000000001'
const CAPTURE = 'cafe0000-0000-4000-a000-0000000000c1'
const ORG = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: [2026-10-08 Thu 09:00]
:END:
** Home
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000008
:CREATED: [2026-10-08 Thu 09:00]
:END:
*** A note worth keeping
:PROPERTIES:
:ID: ${NOTE}
:CREATED: [2026-10-08 Thu 09:00]
:END:
`

let root: string
let org: string
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-session-history-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), ORG)
  // Home's file, where the note lives (EA12a).
  org = join(root, 'workspace', 'home.org')
})

afterEach(() => {
  session?.close()
  session = null
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const folder = () => join(root, 'workspace')

function start(dir = folder()): WorkspaceSession {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, undefined, undefined, GIT)
  s.open({ path: join(dir, 'home.org'), dir, status: 'ready' })
  session = s
  return s
}

/** The repo in the index folder of the workspace in `dir`. */
function repo(dir = folder()): string {
  return join(root, 'app', 'workspaces', workspaceKey(dir), HISTORY_REPO)
}
/** Each version's subject, newest first. */
function subjects(): string[] {
  const out = createGit(GIT, repo()).runSync(['log', '--format=%s', 'main'])
  return out.split('\n').filter(s => s !== '')
}
/** Each version, newest first. */
const versions = (dir = folder()) => createGit(GIT, repo(dir)).runSync(['log', '--format=%H %s', 'main'])
/** Home's file at HEAD. */
const headText = () => createGit(GIT, repo()).runSync(['cat-file', 'blob', 'main:home.org'])
const main = () => createGit(GIT, repo()).runSync(['rev-parse', 'main']).trim()
/** The refs in the folder's copy of the history, its one month's bundle, HEAD left out. */
const copied = () => {
  const [month, ...more] = historyBundles(historyBundleDir(folder()))
  expect(more).toEqual([])
  return createGit(GIT, repo())
    .runSync(['bundle', 'list-heads', join(historyBundleDir(folder()), present(month))])
    .trim()
    .split('\n')
    .filter(line => !line.endsWith(' HEAD'))
}
const settled =(s: WorkspaceSession) => present(present(s.getCtx()).history).settled()
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await sleep(25)
  }
}

describe('a session’s history', () => {
  it('starts with the file as found, then what the open wrote, and a reopen adds nothing', async () => {
    const s = start()
    await settled(s)
    // A file Aleph didn't write is rewritten at its first open (times, anchors).
    expect(subjects()).toHaveLength(2)
    expect(subjects()[1]).toBe('History starts')
    expect(createGit(GIT, repo()).runSync(['cat-file', 'blob', 'main~1:home.org'])).toBe(splitText(ORG, hostTimeZone()).get('home.org'))
    expect(headText()).toBe(readFileSync(org, 'utf8'))
    s.close()
    const again = start()
    await settled(again)
    expect(subjects()).toHaveLength(2)
  })

  it('commits what the saves wrote after a quiet stretch', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    const before = subjects().length
    updateBlock(present(s.getCtx()), NOTE, 'Typed in Aleph', null)
    await vi.advanceTimersByTimeAsync(1_500)
    await settled(s)
    expect(subjects()).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(30_000)
    await settled(s)
    expect(subjects()[0]).toBe('1 node changed')
    expect(headText()).toContain('Typed in Aleph')
  })

  it('a row left cuts a version at the save its edit waits for', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    const before = subjects().length
    updateBlock(present(s.getCtx()), NOTE, 'Typed, then the row left', null)
    present(present(s.getCtx()).cutVersion)()
    await vi.advanceTimersByTimeAsync(1_500)
    await settled(s)
    expect(subjects()).toHaveLength(before + 1)
    expect(headText()).toContain('Typed, then the row left')
    // Left again with nothing new: no version.
    present(present(s.getCtx()).cutVersion)()
    await settled(s)
    expect(subjects()).toHaveLength(before + 1)
  })

  it('a row left after its save cuts the version at once', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    const before = subjects().length
    updateBlock(present(s.getCtx()), NOTE, 'Saved before the row was left', null)
    await vi.advanceTimersByTimeAsync(1_500)
    await settled(s)
    expect(subjects()).toHaveLength(before)
    present(present(s.getCtx()).cutVersion)()
    await settled(s)
    expect(subjects()).toHaveLength(before + 1)
    expect(headText()).toContain('Saved before the row was left')
  })

  it('opening History saves what waits and commits it first', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    const before = subjects().length
    updateBlock(present(s.getCtx()), NOTE, 'Typed just before History opened', null)
    // No second passes: the save is still waiting when History asks.
    await present(present(s.getCtx()).settleVersion)()
    expect(subjects()).toHaveLength(before + 1)
    expect(headText()).toContain('Typed just before History opened')
  })

  it('commits every ten minutes of unbroken editing', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    const before = subjects().length
    // A save every 20 s: the idle check never gets its 30 quiet seconds.
    for (let i = 0; i < 32; i++) {
      updateBlock(present(s.getCtx()), NOTE, `Typed ${i}`, null)
      await vi.advanceTimersByTimeAsync(20_000)
    }
    await settled(s)
    expect(subjects().length).toBe(before + 1)
  })

  it('commits the last save at close, while the process waits', () => {
    const s = start()
    updateBlock(present(s.getCtx()), NOTE, 'Typed a second before quitting', null)
    s.close()
    session = null
    expect(headText()).toContain('Typed a second before quitting')
  })

  it('an outside edit at launch, loaded: Aleph’s version, then the file’s', async () => {
    const s = start()
    updateBlock(present(s.getCtx()), NOTE, 'Typed in Aleph', null)
    s.close()
    session = null
    writeFileSync(org, readFileSync(org, 'utf8').replace('Typed in Aleph', 'Edited in Emacs'))
    // Typed, then quit: its version was committed at close.
    expect(subjects()[0]).toBe('1 node changed')
    const again = start()
    await settled(again)
    expect(subjects().slice(0, 2)).toEqual(['1 node changed outside Aleph', '1 node changed'])
    expect(headText()).toContain('Edited in Emacs')
  })

  it('an outside edit merged with an unsaved one: the file’s version, then the merge Aleph wrote back', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    writeFileSync(org, `${readFileSync(org, 'utf8')}* Appended in Emacs\n`)
    updateBlock(present(s.getCtx()), NOTE, 'Typed in Aleph', null)
    await vi.advanceTimersByTimeAsync(1_500)
    await settled(s)
    s.close()
    session = null
    const [merge, outside] = subjects()
    expect(outside).toBe('1 node changed outside Aleph')
    expect(merge).toMatch(/^[\d,]+ nodes? changed$/)
    expect(headText()).toContain('Typed in Aleph')
    expect(headText()).toContain('Appended in Emacs')
  })

  it('files changed outside before a quit are their own version when git cannot answer their old texts at once (#1322)', async () => {
    // Home and the Library's month at some 600 KB each, so the two pass a cap each fits under.
    const rows = (key: string, stars: string) => Array.from({ length: 300 }, (_, n) =>
      `${stars} Row ${key}${n} ${'with a long title '.repeat(110)}\n:PROPERTIES:\n:ID: ${key}0000000-0000-4000-a000-${String(n).padStart(12, '0')}\n:CREATED: [2026-10-08 Thu 09:00]\n:END:\n`).join('')
    const library = '** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:CREATED: [2026-10-08 Thu 09:00]\n:END:\n'
    writeFolderText(folder(), `${ORG}${rows('a', '***')}${library}${rows('b', '***')}`)
    const month = join(folder(), 'library', '2026-10.org')
    const s = start()
    await settled(s)
    updateBlock(present(s.getCtx()), NOTE, 'Typed in Aleph', null)
    for (const file of [org, month]) writeFileSync(file, readFileSync(file, 'utf8').replace(/Row ([ab])7 /u, 'Edited in Emacs $17 '))
    process.env['ALEPH_GIT_MAX_OUTPUT'] = String(1024 * 1024)
    try {
      s.close()
    } finally {
      delete process.env['ALEPH_GIT_MAX_OUTPUT']
    }
    session = null
    const [merge, outside] = subjects()
    expect(merge).toMatch(/^[\d,]+ nodes? changed$/)
    expect(outside).toBe('2 nodes changed outside Aleph')
    expect(headText()).toContain('Edited in Emacs a7')
    expect(headText()).toContain('Typed in Aleph')
  })

  it('a capture filed from the phone is a version of its own, after what Aleph held unsaved (M2)', async () => {
    mkdirSync(join(folder(), 'captures'))
    const s = start()
    await settled(s)
    await watchArmed(folder())
    const before = subjects().length
    updateBlock(present(s.getCtx()), NOTE, 'Typed just before the capture came', null)
    const file = join(folder(), 'captures', `${CAPTURE}.json`)
    const draft = { id: CAPTURE, content: 'Captured on the train', note: '', tags: [], task: null, createdAt: Date.now() }
    writeFileSync(file, JSON.stringify({ version: 1, day: '2026-10-18', draft }))
    await until(() => !existsSync(file))
    await settled(s)
    expect(subjects()).toHaveLength(before + 2)
    const [filed, typed] = subjects()
    expect(filed).toMatch(/^\d+ nodes changed on the phone$/)
    expect(typed).toBe('1 node changed')
    expect(createGit(GIT, repo()).runSync(['log', '-1', '--format=%B', 'main'])).toContain('Writer: phone')
    // Filed under its day, in its month's file.
    expect(createGit(GIT, repo()).runSync(['cat-file', 'blob', 'main:calendar/2026-10.org'])).toContain(`:ID: ${CAPTURE}\n`)
    const earlier = createGit(GIT, repo()).runSync(['cat-file', 'blob', 'main~1:home.org'])
    expect(earlier).toContain('Typed just before the capture came')
    expect(earlier).not.toContain('Captured on the train')
  })

  it('keeps no history without git, and the session runs as before', () => {
    const s = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, undefined, undefined, null)
    s.open({ path: org, dir: join(root, 'workspace'), status: 'ready' })
    session = s
    expect(present(s.getCtx()).history).toBeUndefined()
    updateBlock(present(s.getCtx()), NOTE, 'Typed without history', null)
    s.close()
    session = null
    expect(readFileSync(org, 'utf8')).toContain('Typed without history')
  })
})

describe('the folder’s copy of the history', () => {
  it('is written at close, after the last commit', () => {
    const s = start()
    updateBlock(present(s.getCtx()), NOTE, 'Typed a second before quitting', null)
    s.close()
    session = null
    expect(headText()).toContain('Typed a second before quitting')
    expect(copied()).toEqual([`${main()} refs/heads/main`])
  })

  it('is written by a switch, for the workspace it leaves', () => {
    const s = start()
    updateBlock(present(s.getCtx()), NOTE, 'Typed before the switch', null)
    const other = join(root, 'other')
    mkdirSync(other)
    writeFolderText(other, ORG)
    s.open({ path: join(other, 'home.org'), dir: other, status: 'ready' })
    expect(headText()).toContain('Typed before the switch')
    expect(copied()).toEqual([`${main()} refs/heads/main`])
    // The one opened has none until its own close.
    expect(existsSync(historyBundleDir(other))).toBe(false)
  })

  it('is written every half hour, until the session closes', async () => {
    vi.useFakeTimers()
    const s = start()
    await settled(s)
    updateBlock(present(s.getCtx()), NOTE, 'Typed in the first half hour', null)
    await vi.advanceTimersByTimeAsync(29 * 60_000)
    await settled(s)
    expect(existsSync(historyBundleDir(folder()))).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    await settled(s)
    expect(headText()).toContain('Typed in the first half hour')
    expect(copied()).toEqual([`${main()} refs/heads/main`])
    s.close()
    session = null
    expect(vi.getTimerCount()).toBe(0)
  })

  it('brings every version back to an open with no history in app data', async () => {
    const s = start()
    await settled(s)
    updateBlock(present(s.getCtx()), NOTE, 'Typed in Aleph', null)
    s.close()
    session = null
    const before = versions()
    rmSync(join(root, 'app', 'workspaces'), { recursive: true, force: true })
    const again = start()
    await settled(again)
    expect(versions()).toBe(before)
  })

  it('a file edited outside Aleph since is a version of its own, on the copy’s last', async () => {
    const s = start()
    updateBlock(present(s.getCtx()), NOTE, 'Typed in Aleph', null)
    s.close()
    session = null
    const before = versions()
    rmSync(join(root, 'app', 'workspaces'), { recursive: true, force: true })
    writeFileSync(org, readFileSync(org, 'utf8').replace('Typed in Aleph', 'Edited in Emacs'))
    const again = start()
    await settled(again)
    expect(subjects()[0]).toBe('1 node changed outside Aleph')
    expect(versions().endsWith(before)).toBe(true)
    expect(headText()).toContain('Edited in Emacs')
    // One history: its first version is the one it started with.
    expect(createGit(GIT, repo()).runSync(['rev-list', '--max-parents=0', 'main']).trim().split('\n')).toHaveLength(1)
  })

  it('a moved folder keeps its history under its new key; the old key’s repo stays', async () => {
    const s = start()
    updateBlock(present(s.getCtx()), NOTE, 'Typed before the move', null)
    s.close()
    session = null
    const before = versions()
    const left = repo()
    const moved = join(root, 'moved')
    renameSync(folder(), moved)
    const again = start(moved)
    await settled(again)
    expect(repo(moved)).not.toBe(left)
    expect(versions(moved)).toBe(before)
    expect(existsSync(join(left, 'HEAD'))).toBe(true)
  })
})
