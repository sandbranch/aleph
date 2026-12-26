// A large save in a session (EA15b part 3, docs/plans/ea15-the-budgets.md,
// decisions 21 to 28): a save that names many blocks renders in the jobs
// process (`save-job.ts`) and lands here in one tick. While the job runs it
// is the save in flight: a write made meanwhile is the next save's, with the
// index's mark kept; a quit stops it and renders here; a job that fails
// leaves the save to this process. History takes its version from Aleph's
// copies, a computer that doesn't write the files holds them back, and a
// rename's catch-up it met under way starts again and ends. A file changed
// outside Aleph while the job runs is never written over (LR1): the landing
// finds it first, lands nothing, and the reload takes the edit in.
//
// The jobs host here runs each job in this process, a turn later, as the
// real one runs it apart, its answer copied as a message between processes
// is. A save's answer can be held (`hold`), to stand in the time it takes.
// `ALEPH_SAVE_JOB_BLOCKS=20`: a save naming more than 20 blocks and lists.
//
// A case fails on the app's own check of the saves (`divergence()`, `org-write-divergence.log`): the files the saves
// wrote against a full render of the folder, one serializer on both sides, so a change to what it writes, made alike
// on both, passes the check (test audit MD11). What the serializer writes is held by the cases that write an expected
// text: org's round trips (leaner-files, properties-outline, drawer-times) and org-sync's serialize-canonical,
// bare-link-lines, row-ids-and-times and emacs-roundtrip.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, splitWrittenMark } from '@aleph/org'
import { generateNKeysBetween, newBlockId, present, type OutlineOp } from '@aleph/shared'
import { runCheckJob } from './check-job.js'
import { createGit } from './history/git.js'
import { runVersionScan } from './history/version-scan.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { asWindow } from './ipc/graph-changed.js'
import { runOpenJob } from './open-job.js'
import { DocumentFolder } from './document/folder.js'
import { runTakeImport } from './document/take-import.js'
import { blobId, readOrgFileState } from './org-file-state.js'
import { renderFolder } from './org-sync/sync.js'
import { writeFolderText } from './org-sync/test-support.js'
import { runSaveJob, type SaveJob } from './save-job.js'
import { deleteTag } from './services/tag-edits.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { positionAfterLast } from './services/positions.js'
import { applyOutlineEdit } from './services/outline-edit.js'
import { orgWriteStaging } from './workspace-folder.js'
import { workspaceIndexDir, workspaceKey } from './workspace-index.js'
import { TRASH_FILE } from './workspace-trash.js'
import type { JobResult, WorkspaceJob, WorkspaceJobs } from './workspace-jobs.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { holderLabels } from '../../test-support/org-text.js'
import { GIT, watchArmed } from '../../test-support/session-waits.js'

const env = vi.hoisted(() => {
  const was = process.env['ALEPH_SAVE_JOB_BLOCKS']
  process.env['ALEPH_SAVE_JOB_BLOCKS'] = '20'
  return { was }
})

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'fd100000-0000-4000-a000-000000000001'
const TAG = 'fd100000-0000-4000-a000-000000000002'
const ROWS = 60
const row = (i: number) => `fd100000-0000-4000-a001-${i.toString(16).padStart(12, '0')}`
const stamp = '[2026-10-08 Thu 09:00]'
const drawer = (id: string, extra = '', created = stamp) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n${extra}:END:\n`

/** A note on Home and 60 rows tagged #proj: the tag's delete names each of them. */
const TAGGED =
  `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** A note worth keeping\n${drawer(NOTE)}` +
  Array.from({ length: ROWS }, (_, i) => `*** Row ${i}  :proj:\n${drawer(row(i))}`).join('') +
  `** Tags\n${drawer('00000000-0000-0000-0000-000000000004')}*** proj\n${drawer(TAG)}`

const PAGE = 'fd100000-0000-4000-a000-000000000003'
const JANUARY = 'library/2026-01.org'
/** `TAGGED` with a Library page made in January: a file the tag's delete leaves as it is. */
const WITH_PAGE = TAGGED.replace(
  '** Tags\n',
  `** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of January\n${drawer(PAGE, '', '[2026-01-05 Mon 09:00]')}** Tags\n`,
)

const NODE = 'fd200000-0000-4000-a000-000000000001'
const FIELD = 'fd200000-0000-4000-a000-000000000002'
const page = (m: number, n: number) => `fd200000-0000-4000-a${String(m).padStart(3, '0')}-${String(n).padStart(12, '0')}`
const MONTHS = [1, 2, 3, 4, 5, 6].map(m => `library/2026-0${m}.org`)
/** Phase 1, named by a task on Home and by `months` months of Library pages, three a month: with six, seven files of holders (`labels-catch-up.test.ts`). */
function named(months = 6): string {
  const at = '[2026-01-05 Mon 09:00]'
  const value = `:fase: [[id:${NODE}][Phase 1]]\n`
  let text = `* Root\n${drawer(ROOT_BLOCK_ID, '', at)}** Home\n${drawer(HOME_BLOCK_ID, '', at)}`
  text += `*** Phase 1\n${drawer(NODE, '', '[2025-12-01 Mon 09:00]')}*** A task on Home\n${drawer(row(0), value, at)}*** A note worth keeping\n${drawer(NOTE, '', at)}`
  text += `** Library\n${drawer(LIBRARY_BLOCK_ID, '', at)}`
  for (let m = 1; m <= months; m++) for (let n = 0; n < 3; n++) text += `*** Page ${m}.${n}\n${drawer(page(m, n), value, `[2026-0${m}-0${n + 1} Thu 10:00]`)}`
  return text + `** Properties\n${drawer(PROPERTIES_BLOCK_ID, '', at)}*** fase\n${drawer(FIELD, ':TYPE: free\n', at)}`
}

let root: string
const open: WorkspaceSession[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-save-away-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), TAGGED)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0, 5))
})

afterEach(() => {
  for (const s of open.splice(0)) s.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

afterAll(() => {
  if (env.was === undefined) delete process.env['ALEPH_SAVE_JOB_BLOCKS']
  else process.env['ALEPH_SAVE_JOB_BLOCKS'] = env.was
})

const folder = () => join(root, 'workspace')
const app = (name = 'app') => join(root, name)
const ctx = (s: WorkspaceSession) => present(s.getCtx())
const marked = (s: WorkspaceSession) => present(readOrgFileState(ctx(s).db)).dirty
const divergence = (name = 'app') => existsSync(join(workspaceIndexDir(app(name), folder()), 'org-write-divergence.log'))
const home = () => splitWrittenMark(readFileSync(join(folder(), 'home.org'), 'utf8')).body
const content = (s: WorkspaceSession, id: string) => ctx(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
/** Every file as a render of the whole index writes it. */
const fullRender = (s: WorkspaceSession) => Object.fromEntries(renderFolder(ctx(s).db).files)
/** The folder's files the layout names: the trash file apart. */
const written = () => Object.fromEntries(Object.entries(files()).filter(([path]) => path !== TRASH_FILE))
/** What a save's job staged and nothing landed or removed. */
const stagedLeft = (name = 'app') => {
  const staging = orgWriteStaging(workspaceIndexDir(app(name), folder()))
  return existsSync(staging) ? readdirSync(staging) : []
}

/** Every org file of the folder with its text. */
function files(dir = folder(), under = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = under === '' ? entry.name : `${under}/${entry.name}`
    if (entry.isDirectory()) Object.assign(out, files(join(dir, entry.name), path))
    else if (entry.name.endsWith('.org')) out[path] = splitWrittenMark(readFileSync(join(dir, entry.name), 'utf8')).body
  }
  return out
}
/** The rows the files write with the tag, and the rows Home's file writes in full. */
const tagLines = (of: Record<string, string> = files()) => [...Object.values(of).join('\n').matchAll(/^\*+ Row \d+ +:proj:$/gmu)].length
const rowsOnHome = () => [...home().matchAll(/^\* Row \d+$/gmu)].length

/**
 * A host that runs each job in this process, a turn later. A save's answer
 * waits while `hold()` is on, until `release()`; with `fail`, a save's job
 * fails. The answer is a copy, as one sent between processes is.
 */
function hostHere(opts: { fail?: boolean } = {}) {
  const ran: WorkspaceJob[] = []
  const gate = { held: false, waiting: [] as Array<() => void> }
  /** A take's answer, held the same way. */
  const takes = { held: false, waiting: [] as Array<() => void> }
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
          if (job.kind === 'save') {
            if (opts.fail === true) throw new Error('the job failed')
            result = { ok: true, saved: structuredClone(runSaveJob(structuredClone(job))) }
          } else if (job.kind === 'check') result = { ok: true, check: runCheckJob(job) }
          else if (job.kind === 'open') result = { ok: true, opened: runOpenJob(job, () => {}) }
          else if (job.kind === 'scan') result = { ok: true, scanned: runVersionScan(job) }
          else if (job.kind === 'take') result = { ok: true, take: runTakeImport(job, () => {}) }
          else throw new Error(`no ${job.kind} jobs in this test`)
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
        if (job.kind === 'save' && gate.held) gate.waiting.push(() => { answer(result) })
        else if (job.kind === 'take' && takes.held) takes.waiting.push(() => { answer(result) })
        else answer(result)
      })
      return { done, stop: () => { answer({ ok: false, error: 'stopped' }) } }
    },
    stop() { /* a stand-in job: nothing to stop */ },
  }
  return {
    host,
    ran,
    saves: () => ran.filter((job): job is SaveJob => job.kind === 'save'),
    hold: () => {
      gate.held = true
    },
    release: () => {
      gate.held = false
      for (const go of gate.waiting.splice(0)) go()
    },
    holdTakes: () => {
      takes.held = true
    },
    releaseTakes: () => {
      takes.held = false
      for (const go of takes.waiting.splice(0)) go()
    },
  }
}

/** A job's turn (faked with the timers here), its answer's microtasks, and what follows them, flushed. */
const landed = async () => {
  for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1)
}

/** The answer's microtasks alone: the save lands, and no timer it armed has fired. */
const answered = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function startOn(host: WorkspaceJobs, git: string | null = null, name = 'app'): WorkspaceSession {
  const s = createWorkspaceSession(app(name), 'build-1', undefined, undefined, undefined, git, undefined, undefined, undefined, undefined, undefined, undefined, host)
  s.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
  open.push(s)
  return s
}

/** The launch's quiet stretch, then a save of Home's file, which the writer then holds. */
async function settle(s: WorkspaceSession): Promise<void> {
  await vi.advanceTimersByTimeAsync(70_000)
  updateBlock(ctx(s), NOTE, 'A note, typed', null)
  await vi.advanceTimersByTimeAsync(1_500)
  await landed()
}

/** `n` rows made under Home in one edit, as a paste makes them: a save that names each. */
function make(s: WorkspaceSession, n: number): void {
  const at = Date.now()
  const ops: OutlineOp[] = generateNKeysBetween('a5', null, n).map((position, i) => ({
    kind: 'create',
    blockId: newBlockId(at + i),
    placementId: randomUUID(),
    parentId: HOME_BLOCK_ID,
    position,
    content: `made row ${i + 1}`,
    at,
    task: null,
  }))
  applyOutlineEdit(ctx(s), { ops })
  ctx(s).requestOrgSync()
}

const AWAY = /^\[org\] saved \d+ files? in \d+ ms, \d+ ms of it on the main process \(in the jobs process: \d+ blocks and lists named, \d+ files? rendered, /u
const HERE = /^\[org\] saved \d+ files? in \d+ ms, \d+ ms of it on the main process \(\d+ blocks and \d+ child lists named, /u
const logged = (spy: { mock: { calls: unknown[][] } }, line: RegExp) => spy.mock.calls.filter(call => line.test(String(call[0]))).length
/** The lines a save that went wrong, or a check that found the files apart, would log. */
const APART = /differs from a full render|lagged the index|found the index and the files apart/u

describe('a large save renders in the jobs process', () => {
  it('a tag off 60 rows lands through the job, in one tick, and the idle check finds every file as the index would write it', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    expect(jobs.saves()).toHaveLength(0)
    expect(tagLines()).toBe(ROWS)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    const before = files()

    deleteTag(ctx(s), 'proj')
    expect(marked(s)).toBe(true)
    // Its save comes due a second later, and goes to the job: nothing is rendered or written here yet.
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    expect(present(jobs.saves()[0]).writes).toBe(true)
    expect(present(jobs.saves()[0]).recorded.changed.length).toBeGreaterThanOrEqual(ROWS)
    expect(files()).toEqual(before)
    expect(marked(s)).toBe(true)
    // The job answers: the save lands, every file at once.
    jobs.release()
    await landed()
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(marked(s)).toBe(false)
    expect(logged(log, AWAY)).toBe(1)
    expect(logged(log, HERE)).toBe(0)
    expect(stagedLeft()).toEqual([])
    // And the idle check, a job too, finds every file as the index would write it.
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(jobs.ran.filter(job => job.kind === 'check').length).toBeGreaterThan(0)
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
    // A save below the bound is rendered here, by heading, as before.
    updateBlock(ctx(s), NOTE, 'A note, typed again', null)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(home()).toContain('A note, typed again')
    expect(jobs.saves()).toHaveLength(1)
    expect(logged(log, HERE)).toBe(1)
  })

  it('a row typed while the job runs is the next save’s, and the index keeps its mark in between', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    deleteTag(ctx(s), 'proj')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    // The job has read the index; its answer is on its way. A row is typed meanwhile.
    updateBlock(ctx(s), NOTE, 'Typed while the job ran', null)
    expect(marked(s)).toBe(true)
    // Its own save comes due behind the one in flight, and waits for it.
    await vi.advanceTimersByTimeAsync(1_100)
    expect(tagLines()).toBe(ROWS)
    expect(home()).not.toContain('Typed while the job ran')
    jobs.release()
    await answered()
    // The large save landed, without the row: the index is still marked.
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(home()).not.toContain('Typed while the job ran')
    expect(marked(s)).toBe(true)
    // The save that waited follows, here, by heading.
    await vi.advanceTimersByTimeAsync(10)
    await landed()
    expect(home()).toContain('Typed while the job ran')
    expect(marked(s)).toBe(false)
    expect(jobs.saves()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
  })

  it('a quit while the job runs stops it and writes everything', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    deleteTag(ctx(s), 'proj')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    // The job staged its files, and its answer is on its way.
    expect(stagedLeft().length).toBeGreaterThan(0)
    updateBlock(ctx(s), NOTE, 'Typed before the quit', null)
    expect(tagLines()).toBe(ROWS)
    const error = vi.spyOn(console, 'error')
    s.close()
    open.splice(0)
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(home()).toContain('Typed before the quit')
    expect(stagedLeft()).toEqual([])
    // The answer, arriving after, lands nothing.
    jobs.release()
    await landed()
    // And the next launch finds the index and the files in step.
    const again = startOn(hostHere().host)
    await landed()
    expect(marked(again)).toBe(false)
    await vi.advanceTimersByTimeAsync(70_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
    expect(tagLines()).toBe(0)
  })

  it('a file changed outside Aleph while the job runs keeps its edit: nothing of the flight lands, the reload takes it in, and its save writes the rest', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    deleteTag(ctx(s), 'proj')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    // The job staged Home's file, and its answer is on its way.
    expect(stagedLeft().length).toBeGreaterThan(0)
    expect(home()).toContain('* A note, typed\n')
    // Home's file is edited in another app meanwhile.
    writeFileSync(join(folder(), 'home.org'), home().replace('* A note, typed\n', '* A note, edited outside\n'))
    jobs.release()
    await answered()
    // Nothing of the flight landed over it: the file loaded first, merged with
    // what Aleph held, and the tag still stands in the files.
    expect(home()).toContain('* A note, edited outside\n')
    expect(content(s, NOTE)).toBe('A note, edited outside')
    expect(tagLines()).toBe(ROWS)
    expect(logged(log, AWAY)).toBe(0)
    // The reload's save writes the rest, in the jobs process as a large save
    // is (EA15b part 4b, step 5: the reload a save makes lands its own save
    // as a save in flight; the session's call of 2026-11-23).
    await landed()
    expect(home()).toContain('* A note, edited outside\n')
    expect(content(s, NOTE)).toBe('A note, edited outside')
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(logged(log, AWAY)).toBe(1)
    expect(logged(log, /^\[org\] a large save found \d+ files? changed outside Aleph as it landed/u)).toBe(1)
    expect(logged(log, /^\[org\] reloaded 1 file by heading .*merged with an unsaved edit, 0 conflicts/u)).toBe(1)
    expect(marked(s)).toBe(false)
    expect(stagedLeft()).toEqual([])
    // Every file is what a render of the whole index writes.
    expect(written()).toEqual(fullRender(s))
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
    expect(home()).toContain('* A note, edited outside\n')
    expect(written()).toEqual(fullRender(s))
  })

  it('a file the job did not stage, changed outside while it runs, lets the save land, and loads after it', { timeout: 30_000 }, async () => {
    rmSync(folder(), { recursive: true, force: true })
    mkdirSync(folder(), { recursive: true })
    writeFolderText(folder(), WITH_PAGE)
    const january = () => splitWrittenMark(readFileSync(join(folder(), JANUARY), 'utf8')).body
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    expect(january()).toContain('* A page of January\n')
    deleteTag(ctx(s), 'proj')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    // January's file, which the tag's delete never reaches, is edited in another app meanwhile.
    writeFileSync(join(folder(), JANUARY), january().replace('* A page of January\n', '* A page, edited outside\n'))
    jobs.release()
    await answered()
    // The save landed as any, and wrote nothing over the edit.
    expect(logged(log, AWAY)).toBe(1)
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(january()).toContain('* A page, edited outside\n')
    expect(stagedLeft()).toEqual([])
    // The watch's reload takes the edit in, with nothing of Aleph's pending.
    await vi.advanceTimersByTimeAsync(6_000)
    await landed()
    expect(content(s, PAGE)).toBe('A page, edited outside')
    expect(logged(log, /^\[org\] reloaded 1 file by heading /u)).toBe(1)
    expect(logged(log, /merged with an unsaved edit/u)).toBe(0)
    expect(january()).toContain('* A page, edited outside\n')
    expect(marked(s)).toBe(false)
    expect(written()).toEqual(fullRender(s))
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a file still being written outside as the job answers is waited for, then loaded, and nothing lands over it', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    deleteTag(ctx(s), 'proj')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    // Another app is half way through writing Home's file: its last line has no end yet.
    const edited = home().replace('* A note, typed\n', '* A note, edited outside\n')
    writeFileSync(join(folder(), 'home.org'), edited.slice(0, -1))
    jobs.release()
    await answered()
    // Nothing landed, here or from the job: the files wait as they are, and the index keeps its mark.
    expect(home()).toBe(edited.slice(0, -1))
    expect(tagLines()).toBe(ROWS)
    expect(marked(s)).toBe(true)
    expect(stagedLeft()).toEqual([])
    expect(logged(log, AWAY)).toBe(0)
    // The write outside ends: the file loads, merged, and the save writes the rest.
    writeFileSync(join(folder(), 'home.org'), edited)
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(home()).toContain('* A note, edited outside\n')
    expect(content(s, NOTE)).toBe('A note, edited outside')
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(marked(s)).toBe(false)
    expect(written()).toEqual(fullRender(s))
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a quit while the job runs, with a file changed outside meanwhile, merges the two as any quit does', { timeout: 30_000 }, async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    deleteTag(ctx(s), 'proj')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    writeFileSync(join(folder(), 'home.org'), home().replace('* A note, typed\n', '* A note, edited outside\n'))
    const error = vi.spyOn(console, 'error')
    s.close()
    open.splice(0)
    // The quit stopped the job and rendered nothing over the edit: the merge holds both.
    expect(home()).toContain('* A note, edited outside\n')
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(stagedLeft()).toEqual([])
    jobs.release()
    await landed()
    // And the next launch loads the merge, and finds the index and the files in step.
    const again = startOn(hostHere().host)
    await landed()
    expect(content(again, NOTE)).toBe('A note, edited outside')
    expect(marked(again)).toBe(false)
    await vi.advanceTimersByTimeAsync(70_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
    expect(home()).toContain('* A note, edited outside\n')
    expect(tagLines()).toBe(0)
  })

  it('a job that fails leaves the save to this process, by heading', { timeout: 30_000 }, async () => {
    const jobs = hostHere({ fail: true })
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    deleteTag(ctx(s), 'proj')
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    expect(error.mock.calls.filter(call => String(call[0]).includes('a large save failed in the jobs process; it renders here'))).toHaveLength(1)
    expect(tagLines()).toBe(0)
    expect(rowsOnHome()).toBe(ROWS)
    expect(marked(s)).toBe(false)
    // Rendered here from what the writer took back, the headings the writes reached: no render of the folder whole.
    expect(logged(log, HERE)).toBe(1)
    expect(logged(log, AWAY)).toBe(0)
    expect(log.mock.calls.filter(call => String(call[0]).includes('everything rendered'))).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('History has one version more, holding the files as they are', { timeout: 60_000 }, async () => {
    const git = () => createGit(GIT, join(app(), 'workspaces', workspaceKey(folder()), HISTORY_REPO))
    const versions = () => git().runSync(['log', '--format=%H', 'main']).split('\n').filter(c => c !== '')
    const jobs = hostHere()
    const s = startOn(jobs.host, GIT)
    await landed()
    // History's chain, the jobs' turns (faked here) turned while it waits: a version taken from Aleph's copies is scanned in the jobs process (E107).
    const settled = async () => {
      const chain = { done: false }
      void present(ctx(s).history).settled().then(() => (chain.done = true))
      while (!chain.done) await vi.advanceTimersByTimeAsync(0)
    }
    await settled()
    await settle(s)
    // The quiet stretch commits what the small save wrote.
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    await settled()
    const before = versions()

    deleteTag(ctx(s), 'proj')
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    expect(tagLines()).toBe(0)
    await landed()
    await settled()
    const after = versions()
    expect(after).toHaveLength(before.length + 1)
    // That version holds every file as the folder holds it: History read them from Aleph's copies.
    const g = git()
    const held = g.runSync(['ls-tree', '-r', '--name-only', present(after[0])]).split('\n').filter(p => p.endsWith('.org')).sort()
    const now = files()
    expect(held).toEqual(Object.keys(now).sort())
    for (const path of held) expect(g.runSync(['cat-file', 'blob', `${String(after[0])}:${path}`]), path).toBe(now[path])
    expect(tagLines(now)).toBe(0)
    // The quiet stretch after it has nothing more to commit.
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    await settled()
    expect(versions()).toHaveLength(before.length + 1)
    expect(divergence()).toBe(false)
  })

  it("a rename's catch-up under way when the job starts ends with every holder written", { timeout: 30_000 }, async () => {
    rmSync(folder(), { recursive: true, force: true })
    mkdirSync(folder(), { recursive: true })
    writeFolderText(folder(), named())
    const read = (path: string) => splitWrittenMark(readFileSync(join(folder(), path), 'utf8')).body
    // A holder's line: a drawer's, or a Properties outline's (docs/plans/fields-as-rows.md).
    const labelsIn = (text: string) => holderLabels(text, 'fase', NODE)
    const holderFiles = [...MONTHS, 'home.org']
    const filesSay = () => Object.fromEntries(holderFiles.map(path => [path, [...new Set(labelsIn(read(path)))]]))
    const everywhere = (name: string) => Object.fromEntries(holderFiles.map(path => [path, [name]]))
    const behind = (s: WorkspaceSession) => ctx(s).db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get() as number
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    const log = vi.spyOn(console, 'log')
    updateBlock(ctx(s), NODE, 'Phase 1 — Local', null)
    // The save: the node's own heading, and no holder's file.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(filesSay()).toEqual(everywhere('Phase 1'))
    expect(behind(s)).toBe(1)
    // The catch-up's first step renders holders, and writes nothing.
    await vi.advanceTimersByTimeAsync(25)
    expect(logged(log, /a step of a rename's catch-up rendered \d+ of its holders/u)).toBeGreaterThan(0)
    expect(filesSay()).toEqual(everywhere('Phase 1'))
    expect(behind(s)).toBe(1)

    // 30 rows made under Home: a save past the bound, with the catch-up under way.
    make(s, 30)
    jobs.hold()
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    expect(behind(s)).toBe(1)
    jobs.release()
    await answered()
    // The large save landed: Home's file whole, its holder with the new name; the months' files as they were.
    expect([...home().matchAll(/^\* made row \d+$/gmu)]).toHaveLength(30)
    expect(filesSay()).toEqual({ ...everywhere('Phase 1'), 'home.org': ['Phase 1 — Local'] })
    expect(behind(s)).toBe(1)
    // The catch-up starts again and ends: every holder's file shows the name.
    await vi.advanceTimersByTimeAsync(2_000)
    await landed()
    expect(filesSay()).toEqual(everywhere('Phase 1 — Local'))
    expect(behind(s)).toBe(0)
    const error = vi.spyOn(console, 'error')
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('a save that reaches more than 8 files goes to the job, whatever it names', { timeout: 30_000 }, async () => {
    rmSync(folder(), { recursive: true, force: true })
    mkdirSync(folder(), { recursive: true })
    // Nine months of Library pages, a file a month.
    writeFolderText(folder(), named(9))
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await settle(s)
    const log = vi.spyOn(console, 'log')
    const error = vi.spyOn(console, 'error')
    const month = (m: number) => splitWrittenMark(readFileSync(join(folder(), `library/2026-0${m}.org`), 'utf8')).body
    // A page in each of five months: five blocks named, five files reached, rendered here.
    for (let m = 1; m <= 5; m++) updateBlock(ctx(s), page(m, 0), `Page ${m}.0, typed`, null)
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(0)
    expect(logged(log, HERE)).toBe(1)
    for (let m = 1; m <= 5; m++) expect(month(m)).toContain(`* Page ${m}.0, typed\n`)
    // A page in each of the nine: nine blocks named, under the bound of 20, and nine files, past the bound of 8.
    for (let m = 1; m <= 9; m++) updateBlock(ctx(s), page(m, 1), `Page ${m}.1, typed`, null)
    await vi.advanceTimersByTimeAsync(1_100)
    await landed()
    expect(jobs.saves()).toHaveLength(1)
    expect(present(jobs.saves()[0]).recorded.changed).toHaveLength(9)
    expect(logged(log, AWAY)).toBe(1)
    expect(logged(log, HERE)).toBe(1)
    for (let m = 1; m <= 9; m++) expect(month(m)).toContain(`* Page ${m}.1, typed\n`)
    expect(marked(s)).toBe(false)
    expect(stagedLeft()).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(divergence()).toBe(false)
    expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])
  })

  it('with every save checked, a landing a full render finds apart is written down, and the folder is rendered whole here', { timeout: 30_000 }, async () => {
    const was = process.env['ALEPH_VERIFY_ORG_WRITES']
    process.env['ALEPH_VERIFY_ORG_WRITES'] = '1'
    try {
      const jobs = hostHere()
      const s = startOn(jobs.host)
      await landed()
      await settle(s)
      const log = vi.spyOn(console, 'log')
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      // A large save's landing, compared with a full render: they agree, and it lands.
      make(s, 30)
      await vi.advanceTimersByTimeAsync(1_100)
      await landed()
      expect(logged(log, AWAY)).toBe(1)
      expect([...home().matchAll(/^\* made row \d+$/gmu)]).toHaveLength(30)
      expect(divergence()).toBe(false)
      expect(error.mock.calls.filter(call => APART.test(String(call[0])))).toEqual([])

      // A write that asks for no save, made while the next one's job runs: its
      // answer is no render of the index as it stands, and nothing says a write passed.
      deleteTag(ctx(s), 'proj')
      jobs.hold()
      await vi.advanceTimersByTimeAsync(1_100)
      await landed()
      expect(jobs.saves()).toHaveLength(2)
      ctx(s).db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('Changed with no save asked', NOTE)
      jobs.release()
      await landed()
      // Found apart, written down, and the full render written.
      expect(divergence()).toBe(true)
      expect(error.mock.calls.filter(call => String(call[0]).includes('differs from a full render')).length).toBeGreaterThan(0)
      expect(logged(log, AWAY)).toBe(1)
      expect(logged(log, /^\[org\] saved \d+ files? .*\(everything rendered: a check found the file and the index apart\)/u)).toBe(1)
      expect(home()).toContain('Changed with no save asked')
      expect(tagLines()).toBe(0)
      expect(marked(s)).toBe(false)
      expect(stagedLeft()).toEqual([])
    } finally {
      if (was === undefined) delete process.env['ALEPH_VERIFY_ORG_WRITES']
      else process.env['ALEPH_VERIFY_ORG_WRITES'] = was
    }
  })

  it('a computer that does not write the files holds them back, and its job stages nothing', { timeout: 60_000 }, async () => {
    // Two computers over one folder, on the real clock, as `writer-role.test.ts` runs them.
    vi.useRealTimers()
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const until = async (check: () => boolean, ms = 20_000) => {
      const end = Date.now() + ms
      while (!check()) {
        if (Date.now() > end) throw new Error('timed out')
        await sleep(50)
      }
    }
    const log = vi.spyOn(console, 'log')
    const a = createWorkspaceSession(app('app-a'), 'build-1')
    a.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
    open.push(a)
    await watchArmed(folder())
    const jobs = hostHere()
    const b = startOn(jobs.host, null, 'app-b')
    await until(() => b.getCtx() !== null)
    await watchArmed(folder())
    // The first is the one in use: it writes the files.
    asWindow(1, () => updateBlock(ctx(a), NOTE, 'Typed on the first', null))
    await until(() => a.writesFiles() && !b.writesFiles())
    await until(() => home().includes('Typed on the first'))
    await until(() => ctx(b).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(NOTE) === 'Typed on the first')
    // And the other has recorded the first's file. On a slow machine its take of the first's log can land before
    // its watch reads that file, and the save the take sets off holds home.org back, as the file it last recorded
    // lacks the edit; the file, once recorded, holds what it rendered, and the mark goes (#1454).
    const recorded = () => ctx(b).db.prepare("SELECT blob FROM org_files WHERE path = 'home.org'").pluck().get()
    await until(() => recorded() === blobId(home()))

    // The tag deleted on the other, with no gesture: its save goes to the job, which stages nothing.
    const ahead = () => ctx(b).db.prepare('SELECT path FROM org_files_ahead ORDER BY path').pluck().all() as string[]
    expect(ahead()).toEqual([])
    deleteTag(ctx(b), 'proj')
    await until(() => ahead().length > 0)
    expect(b.writesFiles()).toBe(false)
    expect(jobs.saves()).toHaveLength(1)
    expect(present(jobs.saves()[0]).writes).toBe(false)
    expect(stagedLeft('app-b')).toEqual([])
    expect(ahead()).toContain('home.org')
    expect(logged(log, /^\[org\] \d+ files? held back for the computer that writes them .*\(in the jobs process: /u)).toBe(1)
    // Its edit reaches the files through its log, written by the first.
    await until(() => tagLines() === 0 && rowsOnHome() === ROWS)
    expect(a.writesFiles()).toBe(true)
    expect(divergence('app-a')).toBe(false)
    expect(divergence('app-b')).toBe(false)
  })
})

describe('a large save that meets an outside edit while a take lands (#88)', () => {
  it('reads the file in once the take has landed, as the watch and the debounced save wait for it', { timeout: 60_000 }, async () => {
    process.env['ALEPH_TAKE_JOB_BYTES'] = '1'
    try {
      const jobs = hostHere()
      const s = startOn(jobs.host)
      await landed()
      await settle(s)
      expect(new DocumentFolder(folder(), 'probe').latestBase()).not.toBeNull()
      const log = vi.spyOn(console, 'log')
      // A large save goes to the job, and its answer waits.
      deleteTag(ctx(s), 'proj')
      jobs.hold()
      jobs.holdTakes()
      await vi.advanceTimersByTimeAsync(1_100)
      await landed()
      expect(jobs.saves()).toHaveLength(1)
      // A second computer joins the document and writes a row: this one takes it through the jobs process, whose answer waits too.
      const other = startOn(hostHere().host, null, 'app-c')
      for (let i = 0; i < 50 && other.getStatus().status !== 'ready'; i++) await landed()
      createBlock(ctx(other), 'Written on the second computer', null, HOME_BLOCK_ID, positionAfterLast(ctx(other).db, HOME_BLOCK_ID))
      other.flush()
      open.splice(open.indexOf(other), 1)
      other.close()
      for (let i = 0; i < 50 && !jobs.ran.some(j => j.kind === 'take'); i++) await vi.advanceTimersByTimeAsync(500)
      expect(jobs.ran.some(j => j.kind === 'take')).toBe(true)
      // Home's file is edited in another app, and the save's answer lands while the take is under way.
      writeFileSync(join(folder(), 'home.org'), home().replace('* A note, typed\n', '* A note, edited outside\n'))
      jobs.release()
      await answered()
      await landed()
      jobs.releaseTakes()
      for (let i = 0; i < 50 && content(s, NOTE) !== 'A note, edited outside'; i++) await landed()
      await vi.advanceTimersByTimeAsync(5_000)
      await landed()
      const lines = log.mock.calls.map(call => String(call[0]))
      const took = lines.findIndex(line => line.startsWith("[document] took another device's large change in ticks"))
      const reloaded = lines.findIndex(line => /^\[org\] reloaded \d+ files? by heading/u.test(line))
      expect(took).toBeGreaterThanOrEqual(0)
      expect(reloaded).toBeGreaterThan(took)
      expect(content(s, NOTE)).toBe('A note, edited outside')
      expect(home()).toContain('* A note, edited outside\n')
      expect(home()).toContain('Written on the second computer')
      expect(tagLines()).toBe(0)
    } finally {
      delete process.env['ALEPH_TAKE_JOB_BYTES']
    }
  })
})
