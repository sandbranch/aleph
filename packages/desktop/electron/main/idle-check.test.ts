// The idle check by file (EA12a, docs/plans/ea12-the-folder-of-org-files.md,
// §2): at a quiet stretch it renders the files the saves wrote since it last
// ran, each alone from the index, and writes the full render when one is
// apart from what it was given. A file no save touched is not read. At quit
// a write that forgot to ask for its save still reaches the files.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { splitWrittenMark } from '@aleph/org'
import { writeFolderText } from './org-sync/test-support.js'
import { blobId, readOrgFileRecords } from './org-file-state.js'
import { updateBlock } from './services/block-edits.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { runCheckJob } from './check-job.js'
import { renderFiles } from './org-sync/file-scope.js'
import { runOpenJob } from './open-job.js'
import type { JobResult, WorkspaceJob, WorkspaceJobs } from './workspace-jobs.js'
import { present } from '@aleph/shared'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'ef000000-0000-4000-a000-000000000001'
const DAY_ROW = 'ef000000-0000-4000-a000-000000000005'
const stamp = '[2026-10-08 Thu 09:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${stamp}\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** 2026
${drawer('ef000000-0000-4000-a000-000000000002')}**** 2026-10 October
${drawer('ef000000-0000-4000-a000-000000000003')}***** 2026-10-08 Thursday
${drawer('ef000000-0000-4000-a000-000000000004')}****** Written on the day
${drawer(DAY_ROW)}`

let root: string
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-idle-check-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), ORG)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0, 5))
})

afterEach(() => {
  session?.close()
  session = null
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const folder = () => join(root, 'workspace')

function start(): WorkspaceSession {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1')
  s.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
  session = s
  return s
}

/** The record of `path` made to name another text, as a save that went astray would leave it. */
function astray(s: WorkspaceSession, path: string): void {
  present(s.getCtx()).db.prepare('UPDATE org_files SET blob = ? WHERE path = ?').run('0'.repeat(40), path)
}

const recorded = (s: WorkspaceSession, path: string) => readOrgFileRecords(present(s.getCtx()).db).get(path)?.blob
const onDisk = (path: string) => blobId(splitWrittenMark(readFileSync(join(folder(), path), 'utf8')).body)

describe('the idle check by file', () => {
  it('renders the files the saves wrote, and no other; one apart takes the full render, which puts every file right', async () => {
    const s = start()
    await vi.advanceTimersByTimeAsync(70_000)
    const ctx = present(s.getCtx())

    // The save writes home.org, and leaves the month's file alone: the check doesn't read it.
    updateBlock(ctx, NOTE, 'Typed in Aleph', null)
    await vi.advanceTimersByTimeAsync(2_000)
    astray(s, 'calendar/2026-10.org')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(recorded(s, 'home.org')).toBe(onDisk('home.org'))
    expect(recorded(s, 'calendar/2026-10.org')).toBe('0'.repeat(40))

    // A save of home.org that went astray: the check finds it apart, and the full render writes what it finds.
    updateBlock(ctx, NOTE, 'Typed again', null)
    await vi.advanceTimersByTimeAsync(2_000)
    astray(s, 'home.org')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(recorded(s, 'home.org')).toBe(onDisk('home.org'))
    expect(readFileSync(join(folder(), 'home.org'), 'utf8')).toContain('Typed again')
    expect(recorded(s, 'calendar/2026-10.org')).toBe(onDisk('calendar/2026-10.org'))
  })

  it('takes a write that forgot to ask for its save at quit', async () => {
    const s = start()
    await vi.advanceTimersByTimeAsync(70_000)
    present(s.getCtx()).db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('Changed with no save asked', DAY_ROW)
    s.close()
    session = null
    expect(readFileSync(join(folder(), 'calendar', '2026-10.org'), 'utf8')).toContain('Changed with no save asked')
  })
})

describe('the idle check through the jobs process (EA15b part 8d)', () => {
  /**
   * A host that runs the check job in this process, a turn later, as the
   * real one runs it apart. A check's answer waits while `hold()` is on,
   * until `release()`, to stand in the time its render takes.
   */
  function hostHere() {
    const ran: WorkspaceJob[] = []
    const gate = { held: false, waiting: [] as Array<() => void> }
    const host: WorkspaceJobs = {
      run(job) {
        ran.push(job)
        const done = new Promise<JobResult>(resolve => {
          setImmediate(() => {
            try {
              if (job.kind === 'check') {
                const check = runCheckJob(job)
                if (gate.held) gate.waiting.push(() => { resolve({ ok: true, check }) })
                else resolve({ ok: true, check })
              } else if (job.kind === 'open') resolve({ ok: true, opened: runOpenJob(job, () => {}) })
              else throw new Error(`no ${job.kind} jobs in this test`)
            } catch (err) {
              resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
            }
          })
        })
        return { done, stop: () => {} }
      },
      stop() { /* a stand-in job: nothing to stop */ },
    }
    return {
      host,
      ran,
      hold: () => {
        gate.held = true
      },
      release: () => {
        gate.held = false
        for (const go of gate.waiting.splice(0)) go()
      },
    }
  }

  /** The job's setImmediate (faked with the timers here), its answer's microtasks, and the continuation's, flushed. */
  const landed = async () => {
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1)
  }

  function startOn(host: WorkspaceJobs): WorkspaceSession {
    const s = createWorkspaceSession(
      join(root, 'app'),
      'build-1',
      undefined,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      host,
    )
    s.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
    session = s
    return s
  }

  it('a clean check runs in the job and writes nothing', async () => {
    const { host, ran } = hostHere()
    const s = startOn(host)
    await landed()
    await vi.advanceTimersByTimeAsync(70_000)
    const ctx = present(s.getCtx())
    updateBlock(ctx, NOTE, 'Typed in Aleph', null)
    await vi.advanceTimersByTimeAsync(2_000)
    const written = readFileSync(join(folder(), 'home.org'), 'utf8')
    await vi.advanceTimersByTimeAsync(31_000)
    await landed()
    expect(ran.map(j => j.kind)).toEqual(['open', 'check'])
    expect((ran[1] as { paths: string[] }).paths).toContain('home.org')
    // Clean: the file stands as the save left it, and nothing was rendered here.
    expect(readFileSync(join(folder(), 'home.org'), 'utf8')).toBe(written)
    expect(written).toContain('Typed in Aleph')
  })

  it('a record astray is found by the job and healed by the full render here', async () => {
    const { host, ran } = hostHere()
    const s = startOn(host)
    await landed()
    await vi.advanceTimersByTimeAsync(70_000)
    const ctx = present(s.getCtx())
    updateBlock(ctx, NOTE, 'Typed again', null)
    await vi.advanceTimersByTimeAsync(2_000)
    astray(s, 'home.org')
    await vi.advanceTimersByTimeAsync(31_000)
    await landed()
    expect(ran.length).toBeGreaterThan(0)
    expect(recorded(s, 'home.org')).toBe(onDisk('home.org'))
    expect(readFileSync(join(folder(), 'home.org'), 'utf8')).toContain('Typed again')
  })

  // LR1: the folder was read before the job started, and its answer comes
  // some turns later. The full render that heals a record astray writes
  // every file the record calls apart, so a file edited in another app
  // meanwhile goes first, through the reload, and the next check heals.
  it('a record astray, with its file edited outside Aleph while the job reads, keeps the edit: the reload takes it in before anything is rendered', async () => {
    const jobs = hostHere()
    const s = startOn(jobs.host)
    await landed()
    await vi.advanceTimersByTimeAsync(70_000)
    const ctx = present(s.getCtx())
    updateBlock(ctx, NOTE, 'Typed again', null)
    await vi.advanceTimersByTimeAsync(2_000)
    astray(s, 'home.org')
    jobs.hold()
    await vi.advanceTimersByTimeAsync(31_000)
    await landed()
    expect(jobs.ran.filter(j => j.kind === 'check')).toHaveLength(1)
    // Home's file gains a heading in another app while the job's answer is on its way.
    const home = () => splitWrittenMark(readFileSync(join(folder(), 'home.org'), 'utf8')).body
    appendFileSync(join(folder(), 'home.org'), '* Added outside\n')
    jobs.release()
    await landed()
    // Nothing was rendered over it.
    expect(home()).toContain('* Added outside\n')
    // The watch's reload takes the heading in, and its save gives it its id.
    await vi.advanceTimersByTimeAsync(6_000)
    await landed()
    const added = () => ctx.db.prepare("SELECT id FROM blocks WHERE content = 'Added outside'").pluck().all() as string[]
    expect(added()).toHaveLength(1)
    expect(home()).toContain('* Added outside\n')
    expect(home()).toContain(`:ID: ${String(added()[0])}`)
    expect(home()).toContain('Typed again')
    // And the next quiet stretch finds the record and the file in step.
    await vi.advanceTimersByTimeAsync(40_000)
    await landed()
    expect(recorded(s, 'home.org')).toBe(onDisk('home.org'))
    expect(added()).toHaveLength(1)
    expect(home().match(/^\* Added outside$/gmu)).toHaveLength(1)
  })
})

describe('the check job reads the index at one moment (E102)', () => {
  // At a million the job's render takes tens of seconds. A reload or a save
  // landing in that time moved the index and the file's record after the
  // render had read the index and before the job read the records: the
  // render from before, the record from after, a file apart that wasn't,
  // and the whole folder rendered on the main process (13.4 s).
  it('a write landing between its render and its records leaves it clean', async () => {
    const s = start()
    await vi.advanceTimersByTimeAsync(70_000)
    const ctx = present(s.getCtx())
    updateBlock(ctx, NOTE, 'Typed in Aleph', null)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(recorded(s, 'home.org')).toBe(onDisk('home.org'))
    const job = { kind: 'check' as const, dir: dirname(ctx.db.name), paths: ['home.org'] }
    expect(runCheckJob(job)).toEqual({ clean: true })
    // A reload lands while the render runs: the index and the file's record move together.
    const landing = () => {
      updateBlock(ctx, NOTE, 'Edited in another app', null)
      const text = present(present(renderFiles(ctx.db, ['home.org'])).get('home.org'))
      ctx.db.prepare('UPDATE org_files SET blob = ? WHERE path = ?').run(blobId(text), 'home.org')
    }
    expect(runCheckJob(job, landing)).toEqual({ clean: true })
    // The next check reads the moment after it, whole.
    expect(runCheckJob(job)).toEqual({ clean: true })
  })
})
