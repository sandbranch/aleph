// A large version's scan in the jobs process (EA15b part 2e,
// docs/plans/ea15-the-budgets.md): the commit's message reads the same
// whether the job scanned its files or the commit did, a small version asks
// no job, a commit that holds the process scans its files itself, and a
// scan that fails runs again in the job, and failed twice names none of the
// version's changes (EA15b part 12, E87). The job reads its texts in calls
// of git of a bounded size, a larger text alone, and reads the same at any
// bound. So does a commit that holds the process, a removed file's old text
// among them, and no scan that fails drops its version
// (macedotavares/aleph-backlog#1322). On demand (ALEPH_PERF=1), a version of
// a 120 MB file.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGit } from './git.js'
import { HISTORY_REPO, WorkspaceHistory, type HistoryOptions } from './workspace-history.js'
import { runVersionScan, type ScanFile, type Scanned } from './version-scan.js'
import { HOME_BLOCK_ID as HOME, LIBRARY_BLOCK_ID as LIBRARY, ROOT_BLOCK_ID as ROOT, splitText } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { GIT } from '../../../test-support/session-waits.js'

const drawer = (id: string, created = '[2026-01-05 Mon 09:00]') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n:END:\n`
/** Home with a row, and a Library of two months, 4,000 pages each, about 1.2 M characters. */
function text(label: string, gone = false): string {
  let t = `* Root\n${drawer(ROOT)}** Home\n${drawer(HOME)}*** Ana\n${drawer('ana')}** Library\n${drawer(LIBRARY)}`
  for (let m = 1; m <= 2; m++) {
    for (let n = 0; n < 4000; n++) {
      if (gone && m === 2 && n === 7) continue
      const id = `ab000000-0000-4000-a00${m}-${String(n).padStart(12, '0')}`
      t += `*** Page ${m}.${n}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-0${m}-0${(n % 9) + 1} Thu 10:00]\n:fase: [[id:ana][${n % 2 === 0 ? label : 'Other'}]]\n:END:\n`
    }
  }
  return t
}
const files = (t: string) => splitText(t, hostTimeZone())
let root: string
let clock: number
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-history-scan-'))
  clock = Date.UTC(2026, 9, 8, 9, 0, 0)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
const body = (dir: string) => createGit(GIT, join(dir, HISTORY_REPO)).runSync(['log', '-1', '--format=%s|%b', 'main'])

describe('a large version', () => {
  it('scanned by the job reads as one the commit scans itself', async () => {
    const run = async (dir: string, scan: boolean) => {
      mkdirSync(dir, { recursive: true })
      const asked: ScanFile[][] = []
      const opts: HistoryOptions = {
        gitPath: GIT,
        dir,
        build: 'b1',
        now: () => clock,
        ...(scan
          ? {
              scan: async list => {
                asked.push(list)
                return runVersionScan({ kind: 'scan', gitPath: GIT, repo: join(dir, HISTORY_REPO), files: list })
              },
            }
          : {}),
      }
      const h = present(WorkspaceHistory.open(opts))
      h.record(files(text('Phase 1')), 'aleph')
      clock += 60_000
      h.saved(files(text('Phase 1 — Local', true)))
      h.commitPending()
      await h.settled()
      h.close()
      return { message: body(dir), asked }
    }
    const here = await run(join(root, 'here'), false)
    const job = await run(join(root, 'job'), true)
    expect(job.asked).toHaveLength(1)
    expect(present(job.asked[0]).map(f => f.path).sort()).toEqual(['library/2026-01.org', 'library/2026-02.org'])
    const parts = (m: string) => {
      const blocks = /^Blocks: (.*)$/m.exec(m)?.[1]?.split(' ').sort()
      const pages = /^Pages: (.*)$/m.exec(m)?.[1]?.split(' ').sort()
      return { subject: m.split('|')[0], blocks, pages }
    }
    expect(present(parts(job.message).blocks).length).toBe(4002)
    expect(parts(job.message)).toEqual(parts(here.message))
  }, 60_000)

  it('a small version asks no job', async () => {
    const dir = join(root, 'small')
    mkdirSync(dir, { recursive: true })
    let asked = 0
    const h = present(WorkspaceHistory.open({ gitPath: GIT, dir, build: 'b1', now: () => clock, scan: async () => (asked++, []) }))
    const V1 = `* Root\n${drawer(ROOT)}** Home\n${drawer(HOME)}*** Ana\n${drawer('ana')}`
    h.record(files(V1), 'aleph')
    clock += 60_000
    h.saved(files(V1.replace('*** Ana\n', '*** Ana Silva\n')))
    h.commitPending()
    await h.settled()
    h.close()
    expect(asked).toBe(0)
    expect(body(dir)).toContain('Blocks: ana')
  })

  it('a scan that fails runs again in the job, failed twice names none of the changes, and a commit that holds the process asks no job', async () => {
    const run = async (dir: string, how: 'fails' | 'sync') => {
      mkdirSync(dir, { recursive: true })
      let asked = 0
      const h = present(WorkspaceHistory.open({
        gitPath: GIT,
        dir,
        build: 'b1',
        now: () => clock,
        scan: async () => {
          asked++
          throw new Error('no process')
        },
      }))
      h.recordSync(files(text('Phase 1')), 'aleph')
      clock += 60_000
      if (how === 'sync') h.recordSync(files(text('Phase 1 — Local', true)), 'aleph')
      else {
        h.saved(files(text('Phase 1 — Local', true)))
        h.commitPending()
        await h.settled()
      }
      h.close()
      return { asked, blocks: /^Blocks: (.*)$/m.exec(body(dir))?.[1]?.split(' ').length }
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await run(join(root, 'fails'), 'fails')).toEqual({ asked: 2, blocks: undefined })
      expect(errors.mock.calls.filter(call => String(call[0]).includes('the scan of a large version failed'))).toHaveLength(2)
      expect(await run(join(root, 'sync'), 'sync')).toEqual({ asked: 0, blocks: 4002 })
    } finally {
      errors.mockRestore()
    }
  }, 60_000)
})

describe('a version whose texts git cannot answer in one call (#1322)', () => {
  /** The first version of `before`, then `changes` as another, git's answer capped at `cap` bytes for the second. */
  const second = async (dir: string, before: string, changes: Map<string, string | null>, cap: number | null, scan?: HistoryOptions['scan']) => {
    mkdirSync(dir, { recursive: true })
    const h = present(WorkspaceHistory.open({ gitPath: GIT, dir, build: 'b1', now: () => clock, ...(scan === undefined ? {} : { scan }) }))
    h.recordSync(files(before), 'aleph')
    clock += 60_000
    if (cap !== null) process.env['ALEPH_GIT_MAX_OUTPUT'] = String(cap)
    try {
      if (scan === undefined) h.recordSync(changes, 'aleph')
      else {
        h.record(changes, 'aleph')
        await h.settled()
      }
    } finally {
      delete process.env['ALEPH_GIT_MAX_OUTPUT']
    }
    h.close()
    const git = createGit(GIT, join(dir, HISTORY_REPO))
    return {
      versions: Number(git.runSync(['rev-list', '--count', 'main'])),
      paths: git.runSync(['ls-tree', '-r', '--name-only', 'main']).trim().split('\n'),
      names: /^Blocks: (.*)$/m.exec(body(dir))?.[1]?.split(' ').sort(),
    }
  }
  const MONTHS = ['library/2026-01.org', 'library/2026-02.org']
  const removed = () => new Map<string, string | null>(MONTHS.map(path => [path, null]))

  it('large files removed have their old texts read in bounded calls, by the commit and by the job', async () => {
    const whole = await second(join(root, 'whole'), text('Phase 1'), removed(), null)
    expect(present(whole.names).length).toBeGreaterThanOrEqual(8000)
    // Above each month's text, below the two together.
    expect(await second(join(root, 'here'), text('Phase 1'), removed(), 1024 * 1024)).toEqual(whole)
    let asked = 0
    const dir = join(root, 'job')
    const scan = async (list: ScanFile[]) => {
      asked++
      return runVersionScan({ kind: 'scan', gitPath: GIT, repo: join(dir, HISTORY_REPO), files: list })
    }
    expect(await second(dir, text('Phase 1'), removed(), 1024 * 1024, scan)).toEqual(whole)
    expect(asked).toBe(1)
    expect(whole.paths).not.toContain(MONTHS[0])
  }, 60_000)

  it('a scan that fails leaves the version, naming none of its changes', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const said = () => errors.mock.calls.map(call => String(call[0]))
    try {
      // The commit's own scan of a large version: the cap sits under one month's text.
      const large = await second(join(root, 'large'), text('Phase 1'), files(text('Phase 1 — Local')), 64 * 1024)
      expect(large.versions).toBe(2)
      expect(large.names).toBeUndefined()
      expect(said()).toEqual(['[history] the scan of a large version failed; the version names none of its changes:'])
      errors.mockClear()
      // And a small version's, whose month was large before it.
      const small = await second(join(root, 'small'), text('Phase 1'), new Map([['library/2026-01.org', '#+title: nothing left\n']]), 64 * 1024)
      expect(small.versions).toBe(2)
      expect(small.names).toBeUndefined()
      expect(said()).toEqual(['[history] the scan of a large version failed; the version names none of its changes:'])
    } finally {
      errors.mockRestore()
    }
  }, 60_000)
})

/** A repo holding `before` and `after` as one version each, and the scan job of the files they changed. */
function versions(dir: string, before: string, after: string): { job: Parameters<typeof runVersionScan>[0] } {
  mkdirSync(dir, { recursive: true })
  const h = present(WorkspaceHistory.open({ gitPath: GIT, dir, build: 'b1', now: () => clock }))
  h.recordSync(files(before), 'aleph')
  clock += 60_000
  h.recordSync(files(after), 'aleph')
  h.close()
  const git = createGit(GIT, join(dir, HISTORY_REPO))
  const tree = (rev: string) =>
    new Map(git.runSync(['ls-tree', '-r', rev]).trim().split('\n').map(line => {
      const [meta, path] = line.split('\t')
      return [present(path), present(present(meta).split(' ')[2])] as const
    }))
  const was = tree('main~1')
  const is = tree('main')
  const paths = [...new Set([...was.keys(), ...is.keys()])].filter(p => was.get(p) !== is.get(p)).sort()
  return { job: { kind: 'scan', gitPath: GIT, repo: join(dir, HISTORY_REPO), files: paths.map(path => ({ path, before: was.get(path) ?? null, after: is.get(path) ?? null })) } }
}

const sorted = (scanned: Scanned[]) => scanned.map(s => ({ ...s, blocks: [...s.blocks].sort(), pages: [...s.pages].sort() }))

describe('the job reads its texts in calls of a bounded size (E87)', () => {
  it('reads the same with each text alone in its call as with every text in one', () => {
    const { job } = versions(join(root, 'bound'), text('Phase 1'), text('Phase 1 — Local', true))
    expect(job.files.length).toBeGreaterThanOrEqual(2)
    const whole = runVersionScan(job)
    const alone = runVersionScan(job, 1)
    expect(sorted(alone)).toEqual(sorted(whole))
    expect(whole.flatMap(s => s.blocks)).toHaveLength(4002)
  }, 60_000)

  it("reads within git's answer where one call for every text overflows it", () => {
    const { job } = versions(join(root, 'cap'), text('Phase 1'), text('Phase 1 — Local', true))
    const whole = runVersionScan(job)
    const ids = [...new Set(job.files.flatMap(f => [f.before, f.after]).filter((id): id is string => id !== null))]
    process.env['ALEPH_GIT_MAX_OUTPUT'] = String(1024 * 1024)
    try {
      // Every text in one call, as the scan read 16 files a call: past the cap (ENOBUFS).
      expect(() => createGit(GIT, job.repo).runSyncBytes(['cat-file', '--batch'], `${ids.join('\n')}\n`)).toThrow()
      expect(sorted(runVersionScan(job, 256 * 1024))).toEqual(sorted(whole))
    } finally {
      delete process.env['ALEPH_GIT_MAX_OUTPUT']
    }
  }, 60_000)
})

describe.skipIf(!process.env['ALEPH_PERF'])('a version of a 120 MB file (E87, pnpm test:perf)', () => {
  it('is scanned in the job, its texts read alone', () => {
    // One Library month of about 120 MB, as a million blocks hold, and the same month with every 1,000th page's field changed.
    const month = (label: string) => {
      const parts: string[] = [`* Root\n${drawer(ROOT)}** Home\n${drawer(HOME)}*** Ana\n${drawer('ana')}** Library\n${drawer(LIBRARY)}`]
      for (let n = 0; n < 420_000; n++) {
        const id = `ac000000-0000-4000-a000-${String(n).padStart(12, '0')}`
        parts.push(`*** Page ${n} of a month grown large, ${'with a title long enough to fill a line '.repeat(4)}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-01-0${(n % 9) + 1} Thu 10:00]\n:fase: [[id:ana][${n % 1000 === 0 ? label : 'Other'}]]\n:END:\n`)
      }
      return parts.join('')
    }
    const before = month('Phase 1')
    expect(before.length).toBeGreaterThan(120_000_000)
    const { job } = versions(join(root, 'large'), before, month('Phase 2'))
    const scanned = runVersionScan(job)
    expect(scanned.flatMap(s => s.blocks)).toHaveLength(420)
  }, 600_000)
})
