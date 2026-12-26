// Large files changed outside Aleph, read in the jobs process (EA15b part 4,
// docs/plans/ea15-the-budgets.md, decisions 14 to 18): the watch hands the
// files whose size or time moved to a job (`found-job.ts`), which hashes
// them, cuts each changed one against Aleph's copy, stages the file as found
// and stores it in History's repository; the session reloads from the parts
// in its turn. While the job reads, the session is `reading`: a save that
// comes due waits, a rename's catch-up waits, a second change is read by a
// second round, and whoever holds the process (a quit, History opening)
// stops the job and reads here. An answer from before another save is
// dropped, and a job that fails leaves the read to this process. A save that
// comes due before the watch has found the change hands the files over the
// same way (EA15b part 4b, E59).
//
// On `live-reload.test.ts`'s harness, on the real clock and a real watch,
// which one case turns off (`watching`) so its save reaches the folder first.
// The jobs host runs each job in this process, a turn later, its answer
// copied as a message between processes is; a found job's answer can be
// held (`hold`), to stand in the time it takes. `ALEPH_FOUND_JOB_BYTES=0`:
// every file the watch finds changed goes through the job.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, splitWrittenMark } from '@aleph/org'
import { present, type WorkspaceReload } from '@aleph/shared'
import { runCheckJob } from './check-job.js'
import { runFoundJob, type FoundFile, type FoundJob } from './found-job.js'
import { createGit } from './history/git.js'
import { runVersionScan } from './history/version-scan.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { asWindow } from './ipc/graph-changed.js'
import { runOpenJob } from './open-job.js'
import { blobId, readOrgFileRecords, readOrgFileState } from './org-file-state.js'
import { serializeWorkspace } from './org-sync/sync.js'
import { readFolderText, writeFolderText } from './org-sync/test-support.js'
import { runSaveJob } from './save-job.js'
import { updateBlock } from './services/block-edits.js'
import { trashBlock } from './services/trash.js'
import { lastWrittenDir, orgWriteStaging } from './workspace-folder.js'
import { workspaceIndexDir, workspaceKey } from './workspace-index.js'
import type { JobResult, WorkspaceJob, WorkspaceJobs } from './workspace-jobs.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { TRASH_FILE } from './workspace-trash.js'
import { holderLabels } from '../../test-support/org-text.js'
import { sleep, waitUntil, GIT, watchArmed } from '../../test-support/session-waits.js'
import { readEverything, refuseReads } from '../../test-support/unreadable-files.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

/** On, a session started gets a watch that hears nothing: only its poll, every 5 s, finds a change. */
const watching = vi.hoisted(() => ({ off: false }))
/** And a file whose reads fail for any user (`unreadable-files.ts`), for the unread case (#1345). */
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return (await import('../../test-support/unreadable-files.js')).withUnreadable({
    ...fs,
    watch: (...args: Parameters<typeof fs.watch>) =>
      watching.off
        ? ({
            on() {
              return this
            },
            close() { /* a stand-in watcher: nothing to close */ },
          } as unknown as ReturnType<typeof fs.watch>)
        : fs.watch(...args),
  })
})

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const OTHER = 'aa000000-0000-4000-a000-000000000002'
const PAGE = 'aa000000-0000-4000-a000-000000000003'
const MONTH = 'library/2026-10.org'
const drawer = (id: string, extra = '', created = '[2026-10-05 Mon 09:00]') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n${extra}:END:\n`
/** Two notes on Home, and a Library page made in October: two files a change can land in. */
const ORG =
  `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** A note worth keeping\n${drawer(NOTE)}*** Another note\n${drawer(OTHER)}` +
  `** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${drawer(PAGE)}`

const NODE = 'fd200000-0000-4000-a000-000000000001'
const FIELD = 'fd200000-0000-4000-a000-000000000002'
const TASKS = 8000
const task = (n: number) => `fd200000-0000-4000-a001-${String(n).padStart(12, '0')}`
/** Where Phase 1 is filed: a node a value names is the Library's, in the month it was made. */
const NODE_FILE = 'library/2025-12.org'
/**
 * Phase 1, named by 8,000 tasks on Home, and a Library page of October that
 * names nothing: a rename's catch-up renders Home's file over some thirty
 * steps, about a second, before its first landing (`STEP_COSTS`,
 * `CATCH_UP_LAND_MS`).
 */
function named(): string {
  const value = `:fase: [[id:${NODE}][Phase 1]]\n`
  let text = `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** Phase 1\n${drawer(NODE, '', '[2025-12-01 Mon 09:00]')}`
  for (let n = 0; n < TASKS; n++) text += `*** Task ${n}\n${drawer(task(n), value)}`
  text += `** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${drawer(PAGE)}`
  return text + `** Properties\n${drawer(PROPERTIES_BLOCK_ID)}*** fase\n${drawer(FIELD, ':TYPE: free\n')}`
}

let root: string
let folder: string
let org: string
let month: string
const open: WorkspaceSession[] = []
let heard: WorkspaceReload[] = []
let was: string | undefined

beforeAll(() => {
  was = process.env['ALEPH_FOUND_JOB_BYTES']
  process.env['ALEPH_FOUND_JOB_BYTES'] = '0'
})

afterAll(() => {
  if (was === undefined) delete process.env['ALEPH_FOUND_JOB_BYTES']
  else process.env['ALEPH_FOUND_JOB_BYTES'] = was
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-found-reload-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
  org = join(folder, 'home.org')
  month = join(folder, MONTH)
  heard = []
})

afterEach(() => {
  readEverything()
  for (const s of open.splice(0)) s.close()
  watching.off = false
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const until = (check: () => boolean, ms = 8000) => waitUntil(check, ms, 25)

/**
 * A host that runs each job in this process, a turn later. A found job's
 * answer waits while `hold()` is on, until `release()`; with `fail`, a
 * found job fails. The answer is a copy, as one sent between processes is.
 */
function hostHere(opts: { fail?: boolean } = {}) {
  const ran: WorkspaceJob[] = []
  const answers: FoundFile[][] = []
  const gate = { held: false, waiting: [] as Array<() => void> }
  const host: WorkspaceJobs = {
    run(job) {
      ran.push(job)
      let settle: (result: JobResult) => void = () => {}
      const done = new Promise<JobResult>(resolve => {
        settle = resolve
      })
      let over = false
      const answer = (result: JobResult) => {
        if (over) return
        over = true
        settle(result)
      }
      setImmediate(() => {
        if (over) return
        let result: JobResult
        try {
          if (job.kind === 'found') {
            if (opts.fail === true) throw new Error('the job failed')
            const found = structuredClone(runFoundJob(structuredClone(job)))
            answers.push(found)
            result = { ok: true, found }
          } else if (job.kind === 'save') result = { ok: true, saved: structuredClone(runSaveJob(structuredClone(job))) }
          else if (job.kind === 'check') result = { ok: true, check: runCheckJob(job) }
          else if (job.kind === 'open') result = { ok: true, opened: runOpenJob(job, () => {}) }
          else if (job.kind === 'scan') result = { ok: true, scanned: runVersionScan(job) }
          else throw new Error(`no ${job.kind} jobs in this test`)
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
        if (job.kind === 'found' && gate.held) gate.waiting.push(() => { answer(result) })
        else answer(result)
      })
      return { done, stop: () => { answer({ ok: false, error: 'stopped' }) } }
    },
    stop() { /* a stand-in job: nothing to stop */ },
  }
  return {
    host,
    ran,
    answers,
    founds: () => ran.filter((job): job is FoundJob => job.kind === 'found'),
    hold: () => {
      gate.held = true
    },
    release: () => {
      gate.held = false
      for (const go of gate.waiting.splice(0)) go()
    },
  }
}

/** A session over the folder with `host` for its jobs, opened, its watch started: macOS can drop an event that close to it. */
async function started(host: WorkspaceJobs, git: string | null = null, name = 'app', hears: WorkspaceReload[] = heard): Promise<WorkspaceSession> {
  const s = createWorkspaceSession(join(root, name), 'build-1', undefined, r => void hears.push(r), undefined, git, undefined, undefined, undefined, undefined, undefined, undefined, host)
  s.open({ path: org, dir: folder, status: 'ready' })
  open.push(s)
  await until(() => s.getCtx() !== null)
  // A case with the watch off has none to wait for.
  if (!watching.off) await watchArmed(folder)
  return s
}

const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
const contentOf = (s: WorkspaceSession, id: string) => ctxOf(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
const contentsOf = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT content FROM blocks').pluck().all() as string[]
const home = () => splitWrittenMark(readFileSync(org, 'utf8')).body
const editHome = (from: string, to: string) => { writeFileSync(org, home().replace(from, to)) }
const editMonth = (from: string, to: string) => { writeFileSync(month, readFileSync(month, 'utf8').replace(from, to)) }
const lines = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.map(call => String(call[0]))
const reloads = (log: { mock: { calls: unknown[][] } }) => lines(log).filter(line => line.startsWith('[org] reloaded '))
/** What a found job staged and no reload took or removed. */
const stagedLeft = (name = 'app') => {
  const staging = orgWriteStaging(workspaceIndexDir(join(root, name), folder))
  return existsSync(staging) ? readdirSync(staging).filter(file => file.endsWith('.copy.org')) : []
}
const close = (s: WorkspaceSession) => {
  s.close()
  open.splice(open.indexOf(s), 1)
}
/** The lines a save that went wrong, a reload unlike a load, or a check that found the files apart would log. */
const APART = /differs from a full render|differs from a load of the files|lagged the index|found the index and the files apart|refused the files/u
const AWAY = /, read in the jobs process in \d+ ms\)$/u

describe('files changed outside Aleph, read in the jobs process', () => {
  it('an outside edit reloads through the job, from its part, and the windows hear it', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const recorded = present(readOrgFileRecords(ctxOf(s).db).get('home.org')).blob
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    editHome('A note worth keeping', 'Edited in Emacs')
    const found = home()
    await until(() => heard.length > 0)
    // One job, asked about the one file whose time moved, to cut against Aleph's copy; this computer keeps no History.
    expect(jobs.founds()).toHaveLength(1)
    expect(jobs.founds()[0]).toMatchObject({ folder, files: [{ path: 'home.org', blob: recorded, inPart: true }], history: null })
    expect(jobs.answers[0]).toMatchObject([{ path: 'home.org', state: 'found', text: null, stored: false, record: { blob: blobId(found) } }])
    expect(contentOf(s, NOTE)).toBe('Edited in Emacs')
    expect(heard).toHaveLength(1)
    expect(heard[0]).toMatchObject({ changed: [NOTE], headings: 1, conflicts: 0 })
    // The reload took the job's part: one heading of the file's, with no merge.
    expect(lines(log).filter(line => /^\[org\] read 1 changed file in part in \d+ ms: \d+ of \d+ headings$/u.test(line))).toHaveLength(1)
    expect(reloads(log)).toHaveLength(1)
    expect(reloads(log)[0]).toMatch(AWAY)
    expect(reloads(log)[0]).toMatch(/ 0 whole, in 1 try, /u)
    expect(reloads(log)[0]).not.toContain('merged with an unsaved edit')
    // The index renders what the files hold, as a load of them would, and Aleph wrote nothing back.
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(home()).toBe(found)
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
    expect(present(readOrgFileRecords(ctxOf(s).db).get('home.org')).blob).toBe(blobId(found))
    // Aleph's copy is the file as found, placed from the copy the job staged.
    expect(readFileSync(join(lastWrittenDir(present(ctxOf(s).indexDir)), 'home.org'), 'utf8')).toBe(found)
    expect(stagedLeft()).toEqual([])
    // A row typed after it saves into the reloaded file.
    updateBlock(ctxOf(s), OTHER, 'Typed after the reload', null)
    await until(() => home().includes('Typed after the reload'))
    expect(home()).toContain('Edited in Emacs')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(jobs.founds()).toHaveLength(1)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a file only touched is recorded again, and one removed is reported gone and keeps its rows, with no text read', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const log = vi.spyOn(console, 'log')
    const before = present(readOrgFileRecords(ctxOf(s).db).get('home.org'))
    // Written again with the text it holds: its time moves, its blob stays.
    writeFileSync(org, home())
    await until(() => jobs.answers.length === 1)
    await until(() => present(readOrgFileRecords(ctxOf(s).db).get('home.org')).mtimeMs !== before.mtimeMs)
    expect(jobs.answers[0]).toMatchObject([{ path: 'home.org', state: 'same' }])
    expect(present(readOrgFileRecords(ctxOf(s).db).get('home.org')).blob).toBe(before.blob)
    expect(heard).toHaveLength(0)
    // The Library's month removed: absence carries no edit, so its page stays, and so does its record (#2019).
    rmSync(month)
    await until(() => log.mock.calls.some(call => String(call[0]).includes(`${MONTH} is gone from the folder`)))
    expect(jobs.answers.at(-1)).toMatchObject([{ path: MONTH, state: 'gone' }])
    expect(contentOf(s, PAGE)).toBeDefined()
    expect(readOrgFileRecords(ctxOf(s).db).has(MONTH)).toBe(true)
    expect(heard).toHaveLength(0)
    expect(stagedLeft()).toEqual([])
  })

  it('a save due meanwhile waits, and lands after it, with both edits in the folder', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const error = vi.spyOn(console, 'error')
    jobs.hold()
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => jobs.answers.length === 1)
    // A row typed while the job reads: its save comes due a second later, and waits.
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    await sleep(1400)
    expect(home()).not.toContain('Typed in Aleph')
    expect(heard).toHaveLength(0)
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(true)
    jobs.release()
    await until(() => heard.length > 0)
    await until(() => home().includes('* Typed in Aleph\n'))
    expect(contentOf(s, PAGE)).toBe('A page, edited in Emacs')
    expect(readFileSync(month, 'utf8')).toContain('* A page, edited in Emacs\n')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    await until(() => readOrgFileState(ctxOf(s).db)?.dirty === false)
    expect(stagedLeft()).toEqual([])
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a save that comes due on a large file changed outside hands it to the jobs process', async () => {
    // No watch: the save's timer, a second after the row, is the first to read the folder.
    watching.off = true
    const jobs = hostHere()
    const s = await started(jobs.host)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    // A row typed in the Library's month, and Home's file changed outside at once.
    updateBlock(ctxOf(s), PAGE, 'A page, typed in Aleph', null)
    editHome('A note worth keeping', 'Edited in Emacs')
    await until(() => heard.length > 0 && readFileSync(month, 'utf8').includes('* A page, typed in Aleph\n'), 3000)
    // The save handed Home's file to the job, and the reload landed from its answer.
    expect(jobs.founds()).toHaveLength(1)
    expect(present(jobs.founds()[0]).files.map(file => file.path)).toEqual(['home.org'])
    expect(reloads(log)).toHaveLength(1)
    expect(reloads(log)[0]).toMatch(AWAY)
    expect(reloads(log)[0]).not.toContain('merged with an unsaved edit')
    // Both edits are in the folder: the reload's landing took the edit the save was for.
    expect(contentOf(s, NOTE)).toBe('Edited in Emacs')
    expect(home()).toContain('* Edited in Emacs\n')
    expect(readFileSync(month, 'utf8')).toContain('* A page, typed in Aleph\n')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    await until(() => readOrgFileState(ctxOf(s).db)?.dirty === false)
    expect(stagedLeft()).toEqual([])
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a row typed in another file meanwhile survives with no merge', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const log = vi.spyOn(console, 'log')
    jobs.hold()
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => jobs.answers.length === 1)
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    jobs.release()
    await until(() => heard.length > 0)
    expect(contentOf(s, NOTE)).toBe('Typed in Aleph')
    expect(contentOf(s, PAGE)).toBe('A page, edited in Emacs')
    expect(heard[0]).toMatchObject({ changed: [PAGE], headings: 1, conflicts: 0 })
    // The month is read from the job's part: no render of it from the index, and no merge.
    expect(lines(log).filter(line => /^\[org\] read 1 changed file in part in \d+ ms: 1 of 1 headings$/u.test(line))).toHaveLength(1)
    expect(reloads(log)).toHaveLength(1)
    expect(reloads(log)[0]).toMatch(AWAY)
    expect(reloads(log)[0]).not.toContain('merged with an unsaved edit')
    await until(() => home().includes('* Typed in Aleph\n'))
    expect(readFileSync(month, 'utf8')).toContain('* A page, edited in Emacs\n')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
  })

  it('a row typed in the same file meanwhile is merged, a heading changed on both sides kept with its copy', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const log = vi.spyOn(console, 'log')
    jobs.hold()
    writeFileSync(org, home().replace('A note worth keeping', 'Edited in Emacs').replace('Another note', 'Another note, from Emacs'))
    await until(() => jobs.answers.length === 1)
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    jobs.release()
    await until(() => heard.length > 0)
    expect(present(heard[0]).conflicts).toBe(1)
    // Aleph's text stays on the heading both changed, the file's beside it as a copy; the other heading is the file's.
    expect(contentOf(s, NOTE)).toBe('Typed in Aleph')
    expect(contentOf(s, OTHER)).toBe('Another note, from Emacs')
    const contents = contentsOf(s)
    expect(contents).toContain('Edited in Emacs')
    expect(contents.some(c => /^Changed outside Aleph at \d\d:\d\d\. The node above keeps the edit made in Aleph\.$/u.test(c))).toBe(true)
    // The file was read whole here for the merge, after the job found it changed.
    expect(reloads(log)).toHaveLength(1)
    expect(reloads(log)[0]).toContain('merged with an unsaved edit, 1 conflicts')
    expect(reloads(log)[0]).toMatch(AWAY)
    await until(() => home().includes('* Typed in Aleph\n'))
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(stagedLeft()).toEqual([])
  })

  it('a second outside change while it reads is reloaded by a second round', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    jobs.hold()
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => jobs.answers.length === 1)
    // Another file changes while the first is read: the watch notes it, and reads nothing yet.
    editHome('A note worth keeping', 'Edited in Emacs')
    await sleep(700)
    expect(jobs.founds()).toHaveLength(1)
    expect(heard).toHaveLength(0)
    jobs.release()
    await until(() => heard.length === 2)
    expect(jobs.founds()).toHaveLength(2)
    expect(present(jobs.founds()[1]).files.map(file => file.path)).toEqual(['home.org'])
    expect(heard[0]).toMatchObject({ changed: [PAGE] })
    expect(heard[1]).toMatchObject({ changed: [NOTE] })
    expect(contentOf(s, PAGE)).toBe('A page, edited in Emacs')
    expect(contentOf(s, NOTE)).toBe('Edited in Emacs')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(stagedLeft()).toEqual([])
  })

  it('a file changed again while it is read is left to the next read, which takes it as it is by then', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const error = vi.spyOn(console, 'error')
    jobs.hold()
    editHome('A note worth keeping', 'Edited in Emacs')
    await until(() => jobs.answers.length === 1)
    // The job read the first edit; the file is written again before its answer lands.
    await sleep(50)
    editHome('Edited in Emacs', 'Edited in Emacs, twice')
    await sleep(700)
    jobs.release()
    await until(() => heard.length > 0)
    expect(jobs.founds()).toHaveLength(2)
    expect(heard).toHaveLength(1)
    expect(contentOf(s, NOTE)).toBe('Edited in Emacs, twice')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    // The first read's copy went with its answer.
    expect(stagedLeft()).toEqual([])
    expect(readFileSync(join(lastWrittenDir(present(ctxOf(s).indexDir)), 'home.org'), 'utf8')).toBe(home())
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a quit while it reads leaves the folder holding the outside edit and Aleph’s; the next open loads both', async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    jobs.hold()
    editHome('Another note', 'Another note, from Emacs')
    await until(() => jobs.answers.length === 1)
    updateBlock(ctxOf(s), NOTE, 'Typed a second before quitting', null)
    close(s)
    // The quit stopped the job and read the file itself: the two merged by heading.
    expect(home()).toContain('Typed a second before quitting')
    expect(home()).toContain('Another note, from Emacs')
    expect(stagedLeft()).toEqual([])
    // The answer that comes after lands nothing.
    jobs.release()
    await sleep(100)
    expect(heard).toHaveLength(0)
    const again = await started(hostHere().host)
    expect(contentOf(again, NOTE)).toBe('Typed a second before quitting')
    expect(contentOf(again, OTHER)).toBe('Another note, from Emacs')
    expect(serializeWorkspace(ctxOf(again).db)).toBe(readFolderText(folder))
  })

  it('a job that fails leaves the reload to this process', async () => {
    const jobs = hostHere({ fail: true })
    const s = await started(jobs.host)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    editHome('A note worth keeping', 'Edited in Emacs')
    await until(() => heard.length > 0)
    expect(contentOf(s, NOTE)).toBe('Edited in Emacs')
    // Asked once: the read after the failure was made here.
    expect(jobs.founds()).toHaveLength(1)
    expect(error.mock.calls.filter(call => String(call[0]).includes('the read of 1 changed file in the jobs process failed; they are read here'))).toHaveLength(1)
    expect(reloads(log)).toHaveLength(1)
    expect(reloads(log)[0]).not.toMatch(AWAY)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    // The next change is the job's to read again.
    editHome('Another note', 'Another note, from Emacs')
    await until(() => heard.length === 2)
    expect(jobs.founds()).toHaveLength(2)
    expect(contentOf(s, OTHER)).toBe('Another note, from Emacs')
  })

  it('History holds the file as found, stored by the job, and Aleph’s write-back', { timeout: 30_000 }, async () => {
    const repo = () => join(root, 'app', 'workspaces', workspaceKey(folder), HISTORY_REPO)
    const git = () => createGit(GIT, repo())
    const versions = () => git().runSync(['log', '--format=%H|%s', 'main']).split('\n').filter(c => c !== '').map(line => line.split('|') as [string, string])
    const jobs = hostHere()
    const s = await started(jobs.host, GIT)
    await present(ctxOf(s).history).settled()
    const before = versions().length
    // A heading typed in Emacs, with no drawer: Aleph gives it its id and writes it back.
    appendFileSync(org, '* Appended by Claude\n')
    const found = home()
    await until(() => heard.length > 0)
    await until(() => /^\* Appended by Claude\n:PROPERTIES:\n:ID: /mu.test(home()))
    expect(present(jobs.founds()[0]).history).toEqual({ gitPath: GIT, repo: repo() })
    expect(jobs.answers[0]).toMatchObject([{ path: 'home.org', state: 'found', stored: true, record: { blob: blobId(found) } }])
    await until(() => versions().length >= before + 2)
    await present(ctxOf(s).history).settled()
    const after = versions()
    expect(after).toHaveLength(before + 2)
    const [back, outside] = after
    expect(present(outside)[1]).toBe('1 node changed outside Aleph')
    expect(git().runSync(['cat-file', 'blob', `${present(outside)[0]}:home.org`])).toBe(found)
    expect(git().runSync(['cat-file', 'blob', `${present(back)[0]}:home.org`])).toBe(home())
    // Every blob each version's tree names is in the repository.
    for (const [commit] of after) {
      for (const line of git().runSync(['ls-tree', '-r', commit]).split('\n').filter(l => l !== '')) {
        expect(() => git().runSync(['cat-file', '-e', present(line.split(/\s+/u)[2])]), line).not.toThrow()
      }
    }
    expect(stagedLeft()).toEqual([])
  })

  it('History opening while it reads stops the job, and the file is read here', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = await started(jobs.host, GIT)
    await present(ctxOf(s).history).settled()
    const log = vi.spyOn(console, 'log')
    jobs.hold()
    editHome('Another note', 'Another note, from Emacs')
    await until(() => jobs.answers.length === 1)
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    // History lists what you just wrote: the save still waiting goes now, through the merge.
    await present(ctxOf(s).settleVersion)()
    expect(heard).toHaveLength(1)
    expect(home()).toContain('* Typed in Aleph\n')
    expect(home()).toContain('Another note, from Emacs')
    expect(reloads(log)).toHaveLength(1)
    expect(reloads(log)[0]).not.toMatch(AWAY)
    expect(stagedLeft()).toEqual([])
    // The answer that comes after lands nothing more.
    jobs.release()
    await sleep(600)
    expect(heard).toHaveLength(1)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('History opening with a save that waited for it stops the job too, and lists that save', { timeout: 30_000 }, async () => {
    const versions = () =>
      createGit(GIT, join(root, 'app', 'workspaces', workspaceKey(folder), HISTORY_REPO)).runSync(['log', '--format=%s', 'main']).split('\n').filter(c => c !== '')
    const jobs = hostHere()
    const s = await started(jobs.host, GIT)
    await present(ctxOf(s).history).settled()
    const before = versions().length
    jobs.hold()
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => jobs.answers.length === 1)
    // The save comes due while the job reads, and waits.
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    await sleep(1400)
    expect(home()).not.toContain('Typed in Aleph')
    await present(ctxOf(s).settleVersion)()
    expect(home()).toContain('* Typed in Aleph\n')
    expect(contentOf(s, PAGE)).toBe('A page, edited in Emacs')
    expect(heard).toHaveLength(1)
    // The file as found, then what Aleph wrote: both are versions by the time History lists them.
    expect(versions().slice(0, versions().length - before)).toEqual(['1 node changed', '1 node changed outside Aleph'])
    expect(stagedLeft()).toEqual([])
    jobs.release()
    await sleep(600)
    expect(heard).toHaveLength(1)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
  })

  it("a rename's catch-up under way waits while it reads, and ends with every holder written", { timeout: 60_000 }, async () => {
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(folder, { recursive: true })
    writeFolderText(folder, named())
    /** How many of Home's tasks the file writes with each name of the node. */
    const filesSay = () => {
      const says: Record<string, number> = {}
      // Each holder's line (docs/plans/fields-as-rows.md); Phase 1's own placement line in Home is none.
      for (const label of holderLabels(home(), 'fase', NODE)) says[label] = (says[label] ?? 0) + 1
      return says
    }
    const behind = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get() as number
    const jobs = hostHere()
    const s = await started(jobs.host)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    const steps = () => lines(log).filter(line => /a step of a rename's catch-up rendered \d+ of its holders/u.test(line)).length
    expect(filesSay()).toEqual({ 'Phase 1': TASKS })
    jobs.hold()
    // The node renamed: its save writes its own heading, in its Library month, and its holders follow, a step at a time.
    updateBlock(ctxOf(s), NODE, 'Phase 1 — Local', null)
    await until(() => readFileSync(join(folder, NODE_FILE), 'utf8').includes('* Phase 1 — Local\n'))
    expect(behind(s)).toBe(1)
    // The Library's page edited in Emacs with the catch-up under way: the job reads its file.
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => jobs.answers.length === 1)
    const stepped = steps()
    expect(stepped).toBeGreaterThan(0)
    expect(behind(s)).toBe(1)
    // While it reads, no step runs and none lands: Home's file keeps the old name.
    await sleep(1500)
    expect(steps()).toBe(stepped)
    expect(filesSay()).toEqual({ 'Phase 1': TASKS })
    expect(behind(s)).toBe(1)
    expect(heard).toHaveLength(0)
    jobs.release()
    await until(() => heard.length > 0)
    expect(contentOf(s, PAGE)).toBe('A page, edited in Emacs')
    // The catch-up goes on from where it stood, and ends: every task shows the name.
    await until(() => behind(s) === 0, 20_000)
    expect(steps()).toBeGreaterThan(stepped)
    expect(filesSay()).toEqual({ 'Phase 1 — Local': TASKS })
    expect(readFileSync(month, 'utf8')).toContain('* A page, edited in Emacs\n')
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(stagedLeft()).toEqual([])
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  // #1345 (docs/plans/unread-files.md): a file the job can't read is unread, with the read's code. Its page stays,
  // nothing reads it again until its wait is out, and it loads once it reads.
  it('a file the job can’t read keeps its rows, is not asked again at once, and loads once it reads', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = await started(jobs.host)
    const edited = readFileSync(month, 'utf8').replace('A page of October', 'A page, edited in Emacs')
    refuseReads(month)
    writeFileSync(month, edited)
    await until(() => jobs.answers.length === 1)
    expect(jobs.answers[0]).toMatchObject([{ path: MONTH, state: 'unread', code: 'EACCES' }])
    await sleep(2_000)
    expect(jobs.answers).toHaveLength(1)
    expect(contentOf(s, PAGE)).toBe('A page of October')
    expect(heard).toHaveLength(0)
    readEverything()
    await until(() => contentOf(s, PAGE) === 'A page, edited in Emacs', 15_000)
    expect(jobs.answers.at(-1)).toMatchObject([{ path: MONTH, state: 'found' }])
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(stagedLeft()).toEqual([])
  })

  // EA15b part 4c, decision 6. The Library's October holds eight pages of
  // two rows, and the Trash a page that stood after its third. A page typed
  // at the month's end outside: the job cuts the month down to that page
  // and the one before it. The trash entry's place names the third page,
  // which that part leaves out, so the reload asks for it by its heading,
  // and the month is cut again in this process with that page kept: the
  // pages from it to the month's end by their own lines, and no file whole.
  it('a part the job cut is cut again here when a try asks a heading of it', async () => {
    const page = (n: number) => `aa000000-0000-4000-a001-${String(n).padStart(12, '0')}`
    const row = (n: number, r: number) => `aa000000-0000-4000-a002-${String(n * 10 + r).padStart(12, '0')}`
    let text = `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** A note worth keeping\n${drawer(NOTE)}** Library\n${drawer(LIBRARY_BLOCK_ID)}`
    for (let n = 1; n <= 8; n++) {
      const made = `[2026-10-05 Mon 09:0${n}]`
      text += `*** Page ${n} of October\n${drawer(page(n), '', made)}`
      for (let r = 1; r <= 2; r++) text += `**** Row ${r} of page ${n}\n${drawer(row(n, r), '', made)}`
    }
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(folder, { recursive: true })
    writeFolderText(folder, text)
    const jobs = hostHere()
    const s = await started(jobs.host)
    const trashPath = join(folder, '.aleph', TRASH_FILE)
    // The fourth page goes to the Trash in Aleph, and its save lands: the entry names the third as the page it stood after.
    trashBlock(ctxOf(s), page(4))
    await until(() => existsSync(trashPath) && readFileSync(trashPath, 'utf8').includes(`:ID: ${page(4)}`) && !readFileSync(month, 'utf8').includes(page(4)))
    expect(readFileSync(trashPath, 'utf8')).toContain(`after [[id:${page(3)}]`)
    await until(() => readOrgFileState(ctxOf(s).db)?.dirty === false)
    await sleep(300)
    expect(heard).toHaveLength(0)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    appendFileSync(month, `* A page typed in Emacs\n${drawer('aa000000-0000-4000-a001-000000000099', '', '[2026-10-06 Tue 09:00]')}`)
    await until(() => heard.length > 0)
    expect(contentsOf(s)).toContain('A page typed in Emacs')
    // The job cut the month, and the second try cut it again with the third page kept: no file read whole.
    expect(jobs.founds()).toHaveLength(1)
    expect(jobs.answers[0]).toMatchObject([{ path: MONTH, state: 'found', part: { topWindowed: true, kept: { after: 2 } } }])
    expect(reloads(log)).toHaveLength(1)
    // A reload that asks for more goes in turns, each try a task of its own.
    expect(reloads(log)[0]).toMatch(/, read in the jobs process in \d+ ms, in slices\)$/u)
    expect(reloads(log)[0]).toMatch(/ 0 whole, in 2 tries, /u)
    // The third page, alone beside the window, with the window's two: the last page and the page typed, of the month's 22 headings.
    expect(lines(log).filter(line => /^\[org\] read 1 changed file in part in \d+ ms: 3 of 22 headings$/u.test(line))).toHaveLength(1)
    await until(() => readOrgFileState(ctxOf(s).db)?.dirty === false)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(stagedLeft()).toEqual([])
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })
})

describe('with two computers on the folder', () => {
  /** A write from a window: your gesture on that computer. */
  const typeOn = (s: WorkspaceSession, id: string, text: string) => asWindow(1, () => updateBlock(ctxOf(s), id, text, null))
  const idsOf = (s: WorkspaceSession, content: string) => ctxOf(s).db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().all(content) as string[]

  it('a session without the role asks no job, records the file the writer named and reloads nothing', { timeout: 60_000 }, async () => {
    const hostA = hostHere()
    const hostB = hostHere()
    const heardB: WorkspaceReload[] = []
    const a = await started(hostA.host, null, 'app-a')
    const b = await started(hostB.host, null, 'app-b', heardB)
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles(), 20_000)
    await until(() => home().includes('Typed on the first'), 20_000)
    // A heading typed in Emacs, with no id: only the writer reads it, through its job, and gives it one.
    appendFileSync(org, '* Added in Emacs\n')
    await until(() => idsOf(b, 'Added in Emacs').length > 0, 20_000)
    expect(idsOf(a, 'Added in Emacs')).toEqual(idsOf(b, 'Added in Emacs'))
    expect(hostA.founds().length).toBeGreaterThan(0)
    expect(hostB.founds()).toHaveLength(0)
    expect(heard).toHaveLength(1)
    expect(heardB).toHaveLength(0)
    // The other took the edit as operations, and the file as the writer named it.
    await until(() => home().includes(`:ID: ${String(idsOf(a, 'Added in Emacs')[0])}`), 20_000)
    await until(() => readOrgFileRecords(ctxOf(b).db).get('home.org')?.blob === blobId(home()), 20_000)
    expect(b.writesFiles()).toBe(false)
    expect(stagedLeft('app-a')).toEqual([])
    expect(stagedLeft('app-b')).toEqual([])
  })

  it('a save that lands while it reads has its answer dropped, and the file is read again', { timeout: 60_000 }, async () => {
    const hostA = hostHere()
    const hostB = hostHere()
    const heardB: WorkspaceReload[] = []
    const a = await started(hostA.host, null, 'app-a')
    const b = await started(hostB.host, null, 'app-b', heardB)
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles(), 20_000)
    await until(() => home().includes('Typed on the first'), 20_000)
    await until(() => contentOf(b, NOTE) === 'Typed on the first', 20_000)
    const log = vi.spyOn(console, 'log')
    // The writer's job reads the month, edited in Emacs, and its answer is held.
    hostA.hold()
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => hostA.answers.length === 1)
    // A row typed on the writer, then you turn to the other computer: the
    // role passes, and the writer saves what it holds on its way out.
    updateBlock(ctxOf(a), OTHER, 'Typed on the first, unsaved', null)
    typeOn(b, NOTE, 'Now typed on the second')
    await until(() => b.writesFiles() && !a.writesFiles(), 20_000)
    await until(() => home().includes('Typed on the first, unsaved'), 20_000)
    // The answer is from before that save: dropped, with the copy it staged.
    hostA.release()
    await until(() => lines(log).some(line => /^\[org\] a save landed while the jobs process read 1 changed file; its answer is dropped, and they are read again$/u.test(line)))
    expect(heard).toHaveLength(0)
    expect(stagedLeft('app-a')).toEqual([])
    // The computer that writes the files now reads the month, and the first takes it as operations.
    await until(() => contentOf(b, PAGE) === 'A page, edited in Emacs', 20_000)
    await until(() => contentOf(a, PAGE) === 'A page, edited in Emacs', 20_000)
    expect(heardB.length).toBeGreaterThan(0)
    expect(readFileSync(month, 'utf8')).toContain('* A page, edited in Emacs\n')
    await until(() => home().includes('Now typed on the second'), 20_000)
    expect(home()).toContain('Typed on the first, unsaved')
  })

  // The role's hand-over in phases (E103, docs/plans/e103-role-handover.md):
  // a read of changed files in the jobs process isn't waited for. Its git
  // takes three seconds a bundle, holding the hand-over with its files sealed
  // long enough to turn back to the first computer.
  it('a hand-over while a read of changed files waits seals the files, and a gesture that keeps the role has them read again', { timeout: 60_000 }, async () => {
    const slow = join(root, 'slow-git')
    writeFileSync(slow, `#!/bin/sh\ncase "$1" in bundle) sleep 3 ;; esac\nGIT_EXEC_PATH="${dirname(GIT)}" exec "${GIT}" "$@"\n`)
    chmodSync(slow, 0o755)
    const hostA = hostHere()
    const hostB = hostHere()
    const a = await started(hostA.host, slow, 'app-a')
    const b = await started(hostB.host, slow, 'app-b', [])
    typeOn(a, NOTE, 'Typed on the first')
    await until(() => a.writesFiles() && !b.writesFiles(), 20_000)
    await until(() => home().includes('Typed on the first'), 20_000)
    await until(() => contentOf(b, NOTE) === 'Typed on the first', 20_000)
    // The writer's job reads the month, edited in Emacs, and its answer is held.
    hostA.hold()
    editMonth('A page of October', 'A page, edited in Emacs')
    await until(() => hostA.answers.length === 1)
    // A row typed on the writer, then you turn to the other computer: the
    // writer saves past the read, and its files are sealed while History's
    // versions go.
    updateBlock(ctxOf(a), OTHER, 'Typed on the first, unsaved', null)
    typeOn(b, NOTE, 'Now typed on the second')
    await until(() => !a.writesFiles(), 20_000)
    await until(() => home().includes('Typed on the first, unsaved'), 20_000)
    expect(b.writesFiles()).toBe(false)
    // You turn back to the first before its versions are named: it keeps the role.
    typeOn(a, NOTE, 'Back on the first')
    await until(() => a.writesFiles(), 20_000)
    expect(b.writesFiles()).toBe(false)
    // The read's answer is older than the save: dropped, and the month read again, by the first.
    hostA.release()
    await until(() => contentOf(a, PAGE) === 'A page, edited in Emacs', 20_000)
    await until(() => contentOf(b, PAGE) === 'A page, edited in Emacs', 20_000)
    await until(() => home().includes('Back on the first'), 20_000)
    expect(a.writesFiles()).toBe(true)
    expect(b.writesFiles()).toBe(false)
    expect(readFileSync(month, 'utf8')).toContain('* A page, edited in Emacs\n')
    expect(stagedLeft('app-a')).toEqual([])
  })
})
