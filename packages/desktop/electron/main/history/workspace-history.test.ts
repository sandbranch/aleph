// A workspace's history (H1, docs/plans/history.md): version creation and
// pruning are on CLAUDE.md's list of critical paths. These run the git the
// app ships, from dugite's download.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createGit } from './git.js'
import { HISTORY_REPO, historyBundleDir, WorkspaceHistory, type HistoryOptions } from './workspace-history.js'
import { blobId } from '../org-file-state.js'
import { pruneWorkspaceIndexes, workspaceKey } from '../workspace-index.js'
import { HOME_BLOCK_ID as HOME, ROOT_BLOCK_ID as ROOT, splitText } from '@aleph/org'
import { hostTimeZone, present, setClockOffset } from '@aleph/shared'
import { GIT } from '../../../test-support/session-waits.js'


const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:END:\n`
const V1 = `* Root\n${drawer(ROOT)}** Home\n${drawer(HOME)}*** Ana\n${drawer('ana')}*** Rui\n${drawer('rui')}`
const V2 = V1.replace('*** Ana\n', '*** Ana Silva\n')

let root: string
let clock: number
const opts = (dir: string): HistoryOptions => ({ gitPath: GIT, dir, build: 'b1', now: () => clock })
/** A text cut into the folder's files (EA12a): what a save hands History. */
const files = (text: string) => splitText(text, hostTimeZone())
/** Home's file, where these texts' rows live. */
const homeOf = (text: string) => splitText(text, hostTimeZone()).get('home.org')
const log = (dir: string) => createGit(GIT, join(dir, HISTORY_REPO)).runSync(['log', '--format=%s|%b%x1e', 'main'])
const commits = (dir: string) => log(dir).split('\x1e').map(s => s.trim()).filter(s => s !== '')

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-history-'))
  clock = Date.UTC(2026, 9, 8, 9, 0, 0)
})
afterEach(() => {
  setClockOffset(0)
  rmSync(root, { recursive: true, force: true })
})

describe('a workspace’s history', () => {
  it('starts with the file as it is, then names what each version changed', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    clock += 60_000
    h.saved(files(V2))
    h.commitPending()
    await h.settled()
    const [second, first] = commits(root)
    expect(first).toMatch(/^History starts\|Writer: aleph\nBuild: b1$/)
    expect(second).toContain('1 node changed|Writer: aleph')
    expect(second).toContain('Blocks: ana')
    expect(second).toMatch(new RegExp(`Pages: (${HOME} ${ROOT}|${ROOT} ${HOME})`))
  })

  // ALEPH_NOW pins the app's clock (docs/plans/app-clock.md): a version made
  // with no clock handed in carries that day, in git's own dates too, not the
  // real day git would stamp.
  it('stamps a version with the app’s clock, in the commit’s dates as well', async () => {
    const pinned = Date.UTC(2026, 2, 2, 10, 0, 0)
    setClockOffset(pinned - Date.now())
    const h = present(WorkspaceHistory.open({ gitPath: GIT, dir: root, build: 'b1' }))
    h.record(files(V1), 'aleph')
    await h.settled()
    const dates = createGit(GIT, join(root, HISTORY_REPO)).runSync(['log', '--format=%at %ct', 'main']).trim().split('\n')
    expect(dates).toHaveLength(1)
    for (const date of present(dates[0]).split(' ')) expect(Math.abs(Number(date) * 1000 - pinned)).toBeLessThan(60_000)
    expect(present((await h.versionsOf('ana'))[0]).at - pinned).toBeLessThan(60_000)
    h.close()
  })

  // A close while a background commit waits on git: the commit stops before
  // its next step, and leaves no folder of texts behind (2026-11-22: each run
  // of save-pool and session-history left `history-background` in $TMPDIR,
  // made after the test had removed its folder).
  it('a close mid-commit stops the commit and leaves no folder of texts', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    // The background commit starts and waits on its first git call.
    await new Promise(resolve => setImmediate(resolve))
    h.close()
    // `settled` ends with the background commit's own end, so no folder can be made after the check (MC12).
    await h.settled()
    expect(existsSync(join(root, 'history-background'))).toBe(false)
    // The close committed what was asked, while the process waited.
    expect(commits(root)).toHaveLength(1)
  })

  // A close that commits what waits holds the process, and a background
  // commit may move the branch under it (MC9): the version is planned again
  // from the branch's new head and lands on top of that commit.
  it('a commit held at a close plans again from a branch a background commit moved, and keeps both versions', async () => {
    const moved = join(root, 'moved')
    const wrapper = join(root, 'git')
    const real = dirname(GIT)
    // On the first update of the branch, another commit lands on it first, as a background commit would.
    writeFileSync(
      wrapper,
      `#!/bin/sh
if [ "$1" = update-ref ] && [ "$2" = refs/heads/main ] && [ ! -e "${moved}" ] && "${GIT}" rev-parse --verify -q refs/heads/main > /dev/null; then
  : > "${moved}"
  head=$("${GIT}" rev-parse refs/heads/main)
  tree=$("${GIT}" rev-parse refs/heads/main^{tree})
  other=$("${GIT}" commit-tree "$tree" -p "$head" -m "A commit made meanwhile")
  "${GIT}" update-ref refs/heads/main "$other"
fi
GIT_EXEC_PATH="${real}" PATH="${real}:$PATH" exec "${GIT}" "$@"
`,
      { mode: 0o755 },
    )
    const h = WorkspaceHistory.open({ ...opts(root), gitPath: wrapper })
    if (h === null) throw new Error('history is off')
    h.record(files(V1), 'aleph')
    await h.settled()
    clock += 60_000
    h.saved(files(V2))
    h.flushSync()
    h.close()
    expect(existsSync(moved)).toBe(true)
    const subjects = commits(root).map(c => c.split('|')[0])
    expect(subjects).toEqual(['1 node changed', 'A commit made meanwhile', 'History starts'])
    const head = createGit(GIT, join(root, HISTORY_REPO)).runSync(['show', 'main:home.org'])
    expect(head).toBe(homeOf(V2))
  })

  it('makes no version for a text HEAD already holds', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    h.record(files(V1), 'aleph')
    await h.settled()
    h.recordSync(files(V1), 'aleph')
    expect(commits(root)).toHaveLength(1)
  })

  it('checks a text against HEAD without writing it or asking git to hash it', async () => {
    // A git that notes each command it is asked for, then runs the real one.
    const asked = join(root, 'git-commands.log')
    const noting = join(root, 'git')
    const real = dirname(GIT)
    writeFileSync(noting, `#!/bin/sh\necho "$1" >> "${asked}"\nGIT_EXEC_PATH="${real}" PATH="${real}:$PATH" exec "${GIT}" "$@"\n`, { mode: 0o755 })
    const h = present(WorkspaceHistory.open({ ...opts(root), gitPath: noting }))
    h.record(files(V1), 'aleph')
    await h.settled()
    writeFileSync(asked, '')
    // Every open hands History the file as it found it.
    h.record(files(V1), 'aleph')
    await h.settled()
    h.recordSync(files(V1), 'aleph')
    expect(readFileSync(asked, 'utf8').split('\n')).not.toContain('hash-object')
    expect(commits(root)).toHaveLength(1)
    // A text HEAD lacks is hashed and committed, as before.
    h.record(files(V2), 'aleph')
    await h.settled()
    expect(readFileSync(asked, 'utf8').split('\n')).toContain('hash-object')
    expect(commits(root)).toHaveLength(2)
  })

  it('keeps the order commits were asked for, and names an outside edit', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    h.record(files(V2), 'outside')
    h.record(files(V1), 'aleph')
    await h.settled()
    const subjects = commits(root).map(c => c.split('|')[0])
    expect(subjects).toEqual(['1 node changed', '1 node changed outside Aleph', 'History starts'])
  })

  // EA15b part 4: the jobs process that read a large file changed outside
  // Aleph wrote its blob into the repository (`found-job.ts`), and the
  // session hands History the blob's id and no text.
  it('a version recorded with a stored blob has the tree and the message of the same version recorded with its text', async () => {
    const tree = (dir: string) => createGit(GIT, join(dir, HISTORY_REPO)).runSync(['rev-parse', 'main^{tree}']).trim()
    const noted = (dir: string, git: string) => {
      const asked = join(dir, 'git-commands.log')
      const noting = join(dir, 'git')
      const real = dirname(GIT)
      writeFileSync(noting, `#!/bin/sh\necho "$1" >> "${asked}"\nGIT_EXEC_PATH="${real}" PATH="${real}:$PATH" exec "${git}" "$@"\n`, { mode: 0o755 })
      return { noting, asked }
    }
    const run = async (dir: string, stored: boolean) => {
      mkdirSync(dir, { recursive: true })
      const { noting, asked } = noted(dir, GIT)
      const h = present(WorkspaceHistory.open({ ...opts(dir), gitPath: noting }))
      h.record(files(V1), 'aleph')
      await h.settled()
      writeFileSync(asked, '')
      clock += 60_000
      const found = files(V2)
      const home = present(found.get('home.org'))
      const blobs = new Map([['home.org', blobId(home)]])
      if (stored) {
        // As the job stores it: the file as found, hashed into the repository.
        const at = join(dir, 'found.org')
        writeFileSync(at, home)
        expect(createGit(GIT, join(dir, HISTORY_REPO)).runSync(['hash-object', '-w', '--no-filters', '--', at]).trim()).toBe(blobs.get('home.org'))
        h.record(new Map([['home.org', '']]), 'outside', blobs, new Set(['home.org']))
      } else h.record(new Map([['home.org', home]]), 'outside', blobs)
      await h.settled()
      h.close()
      return readFileSync(asked, 'utf8').split('\n')
    }
    const withText = await run(join(root, 'text'), false)
    clock -= 60_000
    const withBlob = await run(join(root, 'blob'), true)
    expect(tree(join(root, 'blob'))).toBe(tree(join(root, 'text')))
    expect(commits(join(root, 'blob'))).toEqual(commits(join(root, 'text')))
    expect(commits(join(root, 'blob'))[0]).toContain('1 node changed outside Aleph|Writer: outside')
    expect(commits(join(root, 'blob'))[0]).toContain('Blocks: ana')
    // The stored one writes no text; the other hashes its own.
    expect(withText).toContain('hash-object')
    expect(withBlob).not.toContain('hash-object')
    // And every blob its tree names is in the repository.
    const git = createGit(GIT, join(root, 'blob', HISTORY_REPO))
    for (const line of git.runSync(['ls-tree', '-r', 'main']).split('\n').filter(l => l !== '')) {
      expect(() => git.runSync(['cat-file', '-e', present(line.split(/\s+/u)[2])])).not.toThrow()
    }
  })

  it('names a filing of the phone’s captures, and reads its writer back (M2)', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    h.record(files(`${V1}*** Captured on the way\n${drawer('capture')}`), 'phone')
    await h.settled()
    expect(commits(root)[0]).toMatch(/^\d+ nodes changed on the phone\|Writer: phone\n[\s\S]*Blocks: .*\bcapture\b/)
    const [filed, first] = await h.versionsOf('capture')
    expect(present(filed).writer).toBe('phone')
    expect(present(first).writer).toBe('aleph')
  })

  it('commits at close while the process waits, after the background ones', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    await h.settled()
    h.saved(files(V2))
    h.close()
    expect(commits(root)[0]).toContain('Blocks: ana')
    // Closed, it takes no more.
    h.record(files(V1), 'aleph')
    await h.settled()
    expect(commits(root)).toHaveLength(2)
  })

  it('keeps a version whose one file is past what git may answer, naming none of its changes (#1322)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const long = (label: string) => V1.replace('*** Rui\n', `*** Rui, ${label} ${'and a title that runs on '.repeat(60_000)}\n`)
    const h = present(WorkspaceHistory.open(opts(root)))
    try {
      h.recordSync(files(long('first')), 'aleph')
      clock += 60_000
      process.env['ALEPH_GIT_MAX_OUTPUT'] = String(256 * 1024)
      h.recordSync(files(long('second')), 'outside')
      expect(errors.mock.calls.map(call => String(call[0]))).toEqual(['[history] the scan of a large version failed; the version names none of its changes:'])
    } finally {
      delete process.env['ALEPH_GIT_MAX_OUTPUT']
      errors.mockRestore()
    }
    h.close()
    expect(commits(root)).toHaveLength(2)
    expect(commits(root)[0]).toContain('The files changed outside Aleph|Writer: outside')
    expect(commits(root)[0]).not.toContain('Blocks:')
    expect(createGit(GIT, join(root, HISTORY_REPO)).runSync(['cat-file', 'blob', 'main:home.org'])).toBe(homeOf(long('second')))
  })

  it('a version that could not be made says the next open takes it in, and it does (#1322)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const noting = join(root, 'git')
    const real = dirname(GIT)
    // git, whose commits fail while the file `full` stands.
    writeFileSync(noting, `#!/bin/sh\n[ "$1" = commit-tree ] && [ -e "${root}/full" ] && exit 1\nGIT_EXEC_PATH="${real}" PATH="${real}:$PATH" exec "${GIT}" "$@"\n`, { mode: 0o755 })
    const h = present(WorkspaceHistory.open({ ...opts(root), gitPath: noting }))
    try {
      h.recordSync(files(V1), 'aleph')
      writeFileSync(join(root, 'full'), '')
      h.recordSync(files(V2), 'aleph')
      h.close()
      expect(errors.mock.calls.map(call => String(call[0]))).toEqual(['[history] a version was not kept; the next open takes it in:'])
    } finally {
      errors.mockRestore()
    }
    expect(commits(root)).toHaveLength(1)
    rmSync(join(root, 'full'))
    const home = present(homeOf(V2))
    const copy = join(root, 'home-copy.org')
    writeFileSync(copy, home)
    const again = present(WorkspaceHistory.open(opts(root)))
    again.catchUp(new Map([...files(V2)].map(([path, text]) => [path, blobId(text)])), path => (path === 'home.org' ? copy : null))
    again.close()
    expect(commits(root)).toHaveLength(2)
    expect(commits(root)[0]).toContain('Blocks: ana')
  })

  it('reads a node’s versions back, newest first, with the first version', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    clock += 60_000
    h.record(files(V2), 'aleph')
    clock += 60_000
    h.record(files(V2.replace('*** Rui\n', '*** Rui Costa\n')), 'aleph')
    await h.settled()
    const ana = await h.versionsOf('ana')
    expect(ana.map(v => v.blocks)).toEqual([['ana'], null])
    expect(present(ana[0]).at).toBe(clock - 60_000)
    // Home's page changed in both, below it.
    const home = await h.versionsOf(HOME)
    expect(home).toHaveLength(3)
    expect(present(home[0]).pages).toContain(HOME)
    // The join makes the Calendar and the Library, which no file holds (EA12c).
    expect(await h.textAt(present(ana[0]).commit)).toBe(
      `${V2}** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:END:\n** Calendar\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000003\n:END:\n`,
    )
    // Many at once, each as its own read gives it, and an unknown id the
    // first version alone.
    const many = await h.versionsOfMany(['ana', HOME, 'nobody'])
    expect(many.get('ana')).toEqual(ana)
    expect(many.get(HOME)).toEqual(home)
    expect(present(many.get('nobody')).map(v => v.blocks)).toEqual([null])
  })

  it('remembers the pending text, and how long it has waited', () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    expect(h.pendingFor()).toBe(0)
    h.saved(files(V1))
    clock += 5_000
    h.saved(files(V2))
    expect(h.pendingFor()).toBe(5_000)
  })

  // 22 commits and a repack: near the default 5 s on a busy Mac.
  it('packs the repo once loose versions pile up', { timeout: 20_000 }, async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    let text = V1
    for (let i = 0; i < 22; i++) {
      text = text.replace('*** Rui', `*** Rui ${i}`)
      h.record(files(text), 'aleph')
    }
    await h.settled()
    const counts = createGit(GIT, join(root, HISTORY_REPO)).runSync(['count-objects', '-v'])
    expect(Number(present(/^count: (\d+)/m.exec(counts))[1])).toBeLessThan(60)
    expect(Number(present(/^in-pack: (\d+)/m.exec(counts))[1])).toBeGreaterThan(0)
  })

  it('commits in git’s own time while the snapshot’s queries hold the event loop (E1)', async () => {
    const h = present(WorkspaceHistory.open(opts(root)))
    h.record(files(V1), 'aleph')
    await h.settled()
    // About the file at 25,000 blocks: 10 MB.
    const big = V1 + 'A line of a long note, as a workspace of many blocks holds.\n'.repeat(170_000)
    let busy = true as boolean
    const queries = (async () => {
      // The loop held 50 ms at a time and free between, as the snapshot's
      // queries keep it.
      const end = Date.now() + 10_000
      while (busy && Date.now() < end) {
        const until = Date.now() + 50
        while (Date.now() < until) {
          // A query.
        }
        await new Promise(r => setImmediate(r))
      }
    })()
    const start = Date.now()
    h.record(files(big), 'aleph')
    await h.settled()
    const took = Date.now() - start
    busy = false
    await queries
    // Through a pipe, a chunk a turn of the loop: seconds.
    expect(took).toBeLessThan(2_000)
    expect(createGit(GIT, join(root, HISTORY_REPO)).runSync(['cat-file', 'blob', 'main:home.org'])).toBe(homeOf(big))
    // The text's file goes once git has it.
    expect(readdirSync(root).filter(f => f.endsWith('.org'))).toEqual([])
  })
})

describe('surviving the recents', () => {
  it('the prune forgets the index and keeps the history', () => {
    const data = join(root, 'data')
    const dir = join(data, 'workspaces', workspaceKey(join(root, 'Gone')))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.db'), '')
    writeFileSync(join(dir, 'workspace.json'), '{}')
    const h = present(WorkspaceHistory.open(opts(dir)))
    h.recordSync(files(V1), 'aleph')
    const bare = join(data, 'workspaces', workspaceKey(join(root, 'NoHistory')))
    mkdirSync(bare, { recursive: true })
    pruneWorkspaceIndexes(data, [])
    expect(existsSync(join(dir, 'index.db'))).toBe(false)
    expect(existsSync(join(dir, HISTORY_REPO, 'HEAD'))).toBe(true)
    expect(existsSync(join(dir, 'workspace.json'))).toBe(true)
    expect(existsSync(bare)).toBe(false)
  })
})

// The folder's copy of the history (V2, docs/plans/v2-self-contained-workspace.md),
// a bundle a month since EA12d (docs/plans/ea12-the-folder-of-org-files.md):
// each history below is a key's repo in app data, and `folder` the workspace
// folder whose `.aleph/history/` they share. The clock starts in October.
describe('the folder’s copy of the history', () => {
  let folder: string
  beforeEach(() => {
    folder = join(root, 'Notes')
    mkdirSync(folder)
  })

  /** A key's history in app data, carrying the copy in `into`. */
  const carried = (key: string, into = folder): HistoryOptions => {
    mkdirSync(join(root, key), { recursive: true })
    return { ...opts(join(root, key)), bundles: historyBundleDir(into), zone: 'Europe/Lisbon' }
  }
  /** A month's bundle in `into`. */
  const bundleOf = (into = folder, month = '2026-10') => join(historyBundleDir(into), `${month}.bundle`)
  /** The commits a bundle needs the repo to hold: its header's `-` lines. */
  const needs = (path: string) =>
    present(readFileSync(path, 'latin1')
      .split('\n\n')[0])
      .split('\n')
      .filter(line => line.startsWith('-'))
      .map(line => line.slice(1, 41))
  const gitOf = (key: string) => createGit(GIT, join(root, key, HISTORY_REPO))
  const mainOf = (key: string) => gitOf(key).runSync(['rev-parse', 'main']).trim()
  const refsOf = (key: string) =>
    gitOf(key).runSync(['for-each-ref', '--format=%(objectname) %(refname)']).trim().split('\n').sort()
  /** The refs October's bundle in `into` holds, HEAD left out. */
  const copied = (into = folder, month = '2026-10') =>
    gitOf('a')
      .runSync(['bundle', 'list-heads', bundleOf(into, month)])
      .trim()
      .split('\n')
      .filter(line => !line.endsWith(' HEAD'))
      .sort()

  it('is written at close, after the last commit, built in app data and renamed in', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    // No copy yet: the history starts here.
    expect(h.fromBundle).toBe(false)
    h.record(files(V1), 'aleph')
    await h.settled()
    h.saved(files(V2))
    h.close()
    expect(gitOf('a').runSync(['cat-file', 'blob', 'main:home.org'])).toBe(homeOf(V2))
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`])
    // No lock and no temporary file, in the folder or in app data.
    expect(readdirSync(join(folder, '.aleph'))).toEqual(['history'])
    expect(readdirSync(historyBundleDir(folder))).toEqual(['2026-10.bundle'])
    expect(readdirSync(join(root, 'a'))).toEqual([HISTORY_REPO])
  })

  // The role given up at a close (EA13c, MC9): what waits is committed and the month's bundle written
  // while the call holds the process, so the next writer's versions follow this one's.
  it('hands over at a close: what waits is committed and the bundle written before the call returns', async () => {
    const h = WorkspaceHistory.open(carried('a'))
    if (h === null) throw new Error('The history did not open')
    h.record(files(V1), 'aleph')
    await h.settled()
    h.saved(files(V2))
    h.handOverNow()
    expect(gitOf('a').runSync(['cat-file', 'blob', 'main:home.org'])).toBe(homeOf(V2))
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`])
    expect(readdirSync(historyBundleDir(folder))).toEqual(['2026-10.bundle'])
    h.close()
  })

  it('rebuilds a repo with the same versions and texts', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    clock += 60_000
    h.record(files(V2), 'outside')
    await h.settled()
    h.close()
    // A new Mac, or the folder moved: a key with no repo.
    const again = present(WorkspaceHistory.open(carried('b')))
    expect(again.fromBundle).toBe(true)
    const versions = await again.versionsOf('ana')
    expect(versions).toEqual(await h.versionsOf('ana'))
    expect(versions.map(v => v.writer)).toEqual(['outside', 'aleph'])
    for (const v of versions) expect(await again.textAt(v.commit)).toBe(await h.textAt(v.commit))
    // Its repo is made as a new one is: Aleph packs it itself.
    expect(gitOf('b').runSync(['config', 'gc.auto']).trim()).toBe('0')
    again.close()
  })

  it('is not written again while the refs are the ones last bundled', async () => {
    const first = present(WorkspaceHistory.open(carried('a')))
    first.record(files(V1), 'aleph')
    await first.settled()
    first.close()
    const written = statSync(bundleOf())
    const again = present(WorkspaceHistory.open(carried('a')))
    expect(again.fromBundle).toBe(false)
    // HEAD's text: no version, and nothing new to copy.
    again.record(files(V1), 'aleph')
    again.bundle()
    await again.settled()
    again.close()
    const now = statSync(bundleOf())
    expect([now.ino, now.mtimeMs]).toEqual([written.ino, written.mtimeMs])
  })

  it('moves the branch forward to a copy that went on from it', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    await h.settled()
    h.close()
    // This Mac's repo, as it was before the other Mac went on.
    cpSync(join(root, 'a', HISTORY_REPO), join(root, 'b', HISTORY_REPO), { recursive: true })
    const other = present(WorkspaceHistory.open(carried('a')))
    clock += 60_000
    other.record(files(V2), 'aleph')
    await other.settled()
    other.close()
    const behind = present(WorkspaceHistory.open(carried('b')))
    expect(behind.fromBundle).toBe(true)
    expect(mainOf('b')).toBe(mainOf('a'))
    expect((await behind.versionsOf('ana')).map(v => v.blocks)).toEqual([['ana'], null])
    behind.close()
  })

  it('keeps a line that diverged under a ref of its own, and the next copy carries it', async () => {
    // Another Mac's history, in the folder's copy.
    const other = present(WorkspaceHistory.open(carried('a')))
    other.record(files(V1), 'aleph')
    await other.settled()
    other.close()
    // This Mac started a history of its own before the copy had arrived.
    mkdirSync(join(root, 'b'))
    const mine = present(WorkspaceHistory.open(opts(join(root, 'b'))))
    mine.record(files(V2), 'aleph')
    await mine.settled()
    mine.close()
    const [ours, theirs] = [mainOf('b'), mainOf('a')]
    const both = [`${ours} refs/heads/main`, `${theirs} refs/kept/${theirs}`].sort()
    const again = present(WorkspaceHistory.open(carried('b')))
    // The branch stays this Mac's.
    expect(again.fromBundle).toBe(false)
    expect(refsOf('b')).toEqual(both)
    again.close()
    expect(copied()).toEqual(both)
    // A repo rebuilt from that copy has both lines.
    present(WorkspaceHistory.open(carried('c'))).close()
    expect(refsOf('c')).toEqual(both)
  })

  it('keeps a diverged line once, however many copies carry it again', async () => {
    const kept = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      // A third Mac's line, in a copy of its own.
      const elsewhere = join(root, 'Elsewhere')
      mkdirSync(elsewhere)
      const third = present(WorkspaceHistory.open(carried('c', elsewhere)))
      third.record(files(V2), 'aleph')
      await third.settled()
      third.close()
      const apart = mainOf('c')
      // The writer meets it in the folder's copy and keeps it beside its own.
      const writer = present(WorkspaceHistory.open(carried('a')))
      writer.record(files(V1), 'aleph')
      await writer.settled()
      mkdirSync(historyBundleDir(folder), { recursive: true })
      copyFileSync(bundleOf(elsewhere), bundleOf())
      writer.close()
      // This Mac reads the writer's copy in: the kept line is new to it once.
      present(WorkspaceHistory.open(carried('b'))).close()
      // The writer goes on, and its next copy carries the kept line again.
      const goesOn = present(WorkspaceHistory.open(carried('a')))
      clock += 60_000
      goesOn.record(files(V2.replace('*** Rui\n', '*** Rui Costa\n')), 'aleph')
      await goesOn.settled()
      goesOn.close()
      kept.mockClear()
      const again = present(WorkspaceHistory.open(carried('b')))
      expect(again.fromBundle).toBe(true)
      expect(mainOf('b')).toBe(mainOf('a'))
      again.close()
      expect(kept.mock.calls.map(c => String(c[0])).filter(l => l.includes(`refs/kept/${apart}`))).toEqual([])
    } finally {
      kept.mockRestore()
    }
  })

  it('reads in a copy another Mac wrote while it was open, before writing its own', async () => {
    const mine = present(WorkspaceHistory.open(carried('a')))
    mine.record(files(V1), 'aleph')
    await mine.settled()
    // Meanwhile another Mac writes the folder's copy, from a history of its own.
    const elsewhere = join(root, 'Elsewhere')
    mkdirSync(elsewhere)
    const other = present(WorkspaceHistory.open(carried('b', elsewhere)))
    other.record(files(V2), 'aleph')
    await other.settled()
    other.close()
    mkdirSync(historyBundleDir(folder), { recursive: true })
    copyFileSync(bundleOf(elsewhere), bundleOf())
    mine.close()
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`, `${mainOf('b')} refs/kept/${mainOf('b')}`].sort())
  })

  it('never writes over a copy it could not read in', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mkdirSync(historyBundleDir(folder), { recursive: true })
    const path = bundleOf()
    writeFileSync(path, 'not a bundle\n')
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    await h.settled()
    h.bundle()
    await h.settled()
    h.close()
    expect(readFileSync(path, 'utf8')).toBe('not a bundle\n')
    // Nor one cut short, whose versions the repo lacks.
    const elsewhere = join(root, 'Elsewhere')
    mkdirSync(elsewhere)
    const other = present(WorkspaceHistory.open(carried('b', elsewhere)))
    other.record(files(V2), 'aleph')
    await other.settled()
    other.close()
    const whole = readFileSync(bundleOf(elsewhere))
    const cut = whole.subarray(0, whole.length - 30)
    writeFileSync(path, cut)
    const fresh = present(WorkspaceHistory.open(carried('c')))
    expect(fresh.fromBundle).toBe(false)
    fresh.record(files(V1), 'aleph')
    await fresh.settled()
    fresh.close()
    expect(readFileSync(path).equals(cut)).toBe(true)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('could not be read in'), expect.anything())
    errors.mockRestore()
  })

  it('writes in the background after the commits asked for, and close’s copy stands', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    h.bundle()
    await h.settled()
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`])
    // Asked for, then overtaken by close, which commits the last text first.
    h.record(files(V2), 'aleph')
    h.bundle()
    h.close()
    await h.settled()
    expect(gitOf('a').runSync(['cat-file', 'blob', 'main:home.org'])).toBe(homeOf(V2))
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`])
    expect(readdirSync(join(root, 'a'))).toEqual([HISTORY_REPO])
  })

  // The role passing between computers (E103, docs/plans/e103-role-handover.md):
  // neither computer's process waits for git.
  it('hands its versions over in the background: the bundle lands after the call returns, and the version it holds is named', async () => {
    const named: string[] = []
    const h = present(WorkspaceHistory.open({ ...carried('a'), bundled: head => named.push(head) }))
    h.record(files(V1), 'aleph')
    const done = h.handOver(() => true)
    expect(existsSync(bundleOf())).toBe(false)
    await done
    expect(existsSync(bundleOf())).toBe(true)
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`])
    expect(named).toEqual([mainOf('a')])
    expect(readdirSync(join(root, 'a'))).toEqual([HISTORY_REPO])
    h.close()
  })

  it('a hand-over its tenure no longer holds leaves the folder’s copy as it was', async () => {
    const named: string[] = []
    const h = present(WorkspaceHistory.open({ ...carried('a'), bundled: head => named.push(head) }))
    h.record(files(V1), 'aleph')
    h.bundle()
    await h.settled()
    const first = mainOf('a')
    const written = statSync(bundleOf())
    h.record(files(V2), 'aleph')
    await h.settled()
    await h.handOver(() => false)
    const now = statSync(bundleOf())
    expect([now.ino, now.mtimeMs, now.size]).toEqual([written.ino, written.mtimeMs, written.size])
    expect(copied()).toEqual([`${first} refs/heads/main`])
    expect(named).toEqual([first])
    // The build in app data is gone.
    expect(readdirSync(join(root, 'a'))).toEqual([HISTORY_REPO])
    h.close()
  })

  it('answers whether it holds a version at once, reading the folder’s copy in the background', async () => {
    // The computer taking the role, open before the writer's copy arrived.
    const taker = present(WorkspaceHistory.open(carried('b')))
    const writer = present(WorkspaceHistory.open(carried('a')))
    writer.record(files(V1), 'aleph')
    await writer.settled()
    writer.close()
    const version = mainOf('a')
    expect(taker.checkVersion(version)).toBe('reading')
    await taker.settled()
    expect(taker.checkVersion(version)).toBe(true)
    // A version no bundle holds.
    const none = 'f'.repeat(40)
    expect(taker.checkVersion(none)).toBe('reading')
    await taker.settled()
    // Then the last answer, while it reads the copy again.
    expect(taker.checkVersion(none)).toBe(false)
    await taker.settled()
    taker.close()
  })

  it('follows the last writer’s version after the commits asked before it, and a quit runs a follow still waiting', async () => {
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const writer = present(WorkspaceHistory.open(carried('a')))
      writer.record(files(V1), 'aleph')
      await writer.settled()
      writer.close()
      // The other computer reads it in, and makes a line of its own while cut off.
      let writes = false
      const taker = () => present(WorkspaceHistory.open({ ...carried('b'), writes: () => writes }))
      const cut = taker()
      writes = true
      cut.record(files(V2), 'aleph')
      await cut.settled()
      writes = false
      cut.close()
      // The writer goes on, and the other reads its copy in, keeping the writer's line beside its own.
      clock += 60_000
      const goesOn = present(WorkspaceHistory.open(carried('a')))
      goesOn.record(files(V3), 'aleph')
      await goesOn.settled()
      goesOn.close()
      const last = mainOf('a')
      const b = taker()
      expect(refsOf('b')).toContain(`${last} refs/kept/${last}`)
      // It takes the role: a commit asked before the follow goes first, and the branch follows the writer's version.
      writes = true
      clock += 60_000
      b.record(files(V2.replace('*** Rui\n', '*** Rui Lopes\n')), 'aleph')
      b.follow(last)
      await b.settled()
      expect(mainOf('b')).toBe(last)
      const own = refsOf('b').find(r => r.endsWith(` refs/kept/${r.slice(0, 40)}`) && !r.startsWith(last))
      expect(own).toBeDefined()
      // A quit with a follow still waiting runs it in its turn, after the commit asked before it.
      const before = present(own).slice(0, 40)
      clock += 60_000
      b.record(files(V3.replace('*** Ana Silva\n', '*** Ana Costa\n')), 'aleph')
      b.follow(before)
      b.close()
      expect(mainOf('b')).toBe(before)
    } finally {
      quiet.mockRestore()
    }
  })

  const V3 = V2.replace('*** Rui\n', '*** Rui Costa\n')
  const NOVEMBER = Date.UTC(2026, 10, 3, 9, 0, 0)

  it('writes a new month’s version into that month’s bundle alone, and a repo rebuilt from them holds every ref', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    h.bundle()
    await h.settled()
    const october = statSync(bundleOf())
    const first = mainOf('a')
    clock = NOVEMBER
    h.record(files(V2), 'aleph')
    await h.settled()
    h.close()
    expect(readdirSync(historyBundleDir(folder))).toEqual(['2026-10.bundle', '2026-11.bundle'])
    const now = statSync(bundleOf())
    expect([now.ino, now.mtimeMs]).toEqual([october.ino, october.mtimeMs])
    // November's holds November's version, and needs October's.
    expect(copied(folder, '2026-11')).toEqual([`${mainOf('a')} refs/heads/main`])
    expect(needs(bundleOf(folder, '2026-11'))).toEqual([first])
    // A new Mac reads them in order.
    const again = present(WorkspaceHistory.open(carried('b')))
    expect(again.fromBundle).toBe(true)
    expect(refsOf('b')).toEqual(refsOf('a'))
    const versions = await again.versionsOf('ana')
    expect(versions).toEqual(await h.versionsOf('ana'))
    for (const v of versions) expect(await again.textAt(v.commit)).toBe(await h.textAt(v.commit))
    // It has nothing November's bundle lacks.
    const november = statSync(bundleOf(folder, '2026-11'))
    again.close()
    const after = statSync(bundleOf(folder, '2026-11'))
    expect([after.ino, after.mtimeMs]).toEqual([november.ino, november.mtimeMs])
  })

  it('makes no bundle for a month with no version yet', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    await h.settled()
    h.close()
    clock = NOVEMBER
    const again = present(WorkspaceHistory.open(carried('a')))
    // HEAD's text: no version.
    again.record(files(V1), 'aleph')
    again.bundle()
    await again.settled()
    again.close()
    expect(readdirSync(historyBundleDir(folder))).toEqual(['2026-10.bundle'])
  })

  it('writes a bundle the later ones still read after when the clock reads a month back', async () => {
    const h = present(WorkspaceHistory.open(carried('a')))
    h.record(files(V1), 'aleph')
    await h.settled()
    clock = NOVEMBER
    h.record(files(V2), 'aleph')
    await h.settled()
    h.bundle()
    await h.settled()
    clock = Date.UTC(2026, 9, 30, 9, 0, 0)
    h.record(files(V3), 'aleph')
    await h.settled()
    h.close()
    // October's holds every version now; November's still needs October's first.
    expect(copied()).toEqual([`${mainOf('a')} refs/heads/main`])
    expect(needs(bundleOf())).toEqual([])
    present(WorkspaceHistory.open(carried('c'))).close()
    expect(refsOf('c')).toEqual(refsOf('a'))
  })

  it('leaves out the heads of a month before it could not read, and writes its own month whole', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Another Mac's October, cut short on its way into the folder.
    const elsewhere = join(root, 'Elsewhere')
    mkdirSync(elsewhere)
    const other = present(WorkspaceHistory.open(carried('b', elsewhere)))
    other.record(files(V1), 'aleph')
    await other.settled()
    other.close()
    const whole = readFileSync(bundleOf(elsewhere))
    mkdirSync(historyBundleDir(folder), { recursive: true })
    writeFileSync(bundleOf(), whole.subarray(0, whole.length - 30))
    clock = NOVEMBER
    const h = present(WorkspaceHistory.open(carried('a')))
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('2026-10.bundle in the folder’s copy'), expect.anything())
    h.record(files(V2), 'aleph')
    await h.settled()
    h.close()
    // November's needs nothing, so a new Mac has every version from it.
    expect(needs(bundleOf(folder, '2026-11'))).toEqual([])
    present(WorkspaceHistory.open(carried('c'))).close()
    expect(refsOf('c')).toEqual(refsOf('a'))
    errors.mockRestore()
  })
})
