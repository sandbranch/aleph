// The workspace's large jobs' host (EA15b, part 8, `./workspace-jobs.ts`):
// one job at a time in a process forked for it, a stop kills it, a process
// that dies first answers a failure, and the queue moves on either way.

import { describe, expect, it, vi } from 'vitest'
import type { JobChild, JobReply, JobRequest, WorkspaceJob } from './workspace-jobs.js'
import { startWorkspaceJobs } from './workspace-jobs.js'
import { nowDate, offsetFromEnv, present, setClockOffset } from '@aleph/shared'

// Electron's fork, recorded: what each process would start with. Its process does nothing.
const forked = vi.hoisted(() => [] as Array<{ path: string; env: Record<string, string> | undefined }>)
vi.mock('electron', () => ({
  utilityProcess: {
    fork: (path: string, _args: string[], options: { env?: Record<string, string> }) => {
      forked.push({ path, env: options.env })
      return { postMessage: () => {}, on: () => {}, once: () => {}, kill: () => {} }
    },
  },
}))

const JOB: WorkspaceJob = { kind: 'rebuild', dir: '/tmp/x', name: 'index.db.behind', text: '', trash: '', zone: 'UTC' }

/** A fake process the test drives: what it was sent, and hands to answer with. */
function fakeChild() {
  let onMessage: (reply: JobReply) => void = () => {}
  let onExit: (code: number) => void = () => {}
  const sent: JobRequest[] = []
  let killed = false
  const child: JobChild = {
    postMessage: message => void sent.push(message as JobRequest),
    on: (_event, listener) => {
      onMessage = listener
    },
    once: (_event, listener) => {
      onExit = listener
    },
    kill: () => {
      killed = true
      onExit(1)
    },
  }
  return {
    child,
    sent,
    wasKilled: () => killed,
    answer: (reply: JobReply) => { onMessage(reply) },
    exit: (code: number) => { onExit(code) },
  }
}

describe('the workspace jobs host', () => {
  it('starts its process on the main process\'s clock, so a job reads the same day', () => {
    // The main process launched with ALEPH_NOW three days back (docs/plans/app-clock.md).
    const DAY = 86_400_000
    setClockOffset(-3 * DAY)
    try {
      forked.length = 0
      const jobs = startWorkspaceJobs('/app/jobs-worker.js')
      jobs.run(JOB)
      const env = present(forked[0]).env
      expect(env?.['ALEPH_CLOCK_OFFSET']).toBe(String(-3 * DAY))
      // The child sets the offset it was handed (./clock-start.ts), and names the main process's day.
      const mainDay = nowDate().toDateString()
      setClockOffset(offsetFromEnv(present(env)))
      expect(nowDate().toDateString()).toBe(mainDay)
      jobs.stop()
    } finally {
      setClockOffset(0)
    }
  })

  it('runs a job in a forked process and answers its result', async () => {
    const fake = fakeChild()
    const jobs = startWorkspaceJobs('unused', () => fake.child)
    const phases: string[] = []
    const run = jobs.run(JOB, p => void phases.push(p.phase))
    expect(fake.sent).toEqual([{ job: JOB }])
    fake.answer({ type: 'progress', progress: { phase: 'load' } })
    fake.answer({ type: 'done', result: { ok: true } })
    await expect(run.done).resolves.toEqual({ ok: true })
    expect(phases).toEqual(['load'])
    // The job's heap goes with its process: killed once the answer lands.
    expect(fake.wasKilled()).toBe(true)
  })

  it('runs one at a time: the second waits for the first to end', async () => {
    const children = [fakeChild(), fakeChild()]
    let forks = 0
    const jobs = startWorkspaceJobs('unused', () => present(children[forks++]).child)
    const first = jobs.run(JOB)
    const second = jobs.run(JOB)
    expect(forks).toBe(1)
    present(children[0]).answer({ type: 'done', result: { ok: true } })
    present(children[0]).exit(0)
    await first.done
    expect(forks).toBe(2)
    present(children[1]).answer({ type: 'done', result: { ok: true } })
    await expect(second.done).resolves.toEqual({ ok: true })
  })

  it('a process that dies first answers a failure, and the queue moves on', async () => {
    const children = [fakeChild(), fakeChild()]
    let forks = 0
    const jobs = startWorkspaceJobs('unused', () => present(children[forks++]).child)
    const first = jobs.run(JOB)
    const second = jobs.run(JOB)
    present(children[0]).exit(137)
    await expect(first.done).resolves.toEqual({ ok: false, error: "the job's process stopped (137)" })
    present(children[1]).answer({ type: 'done', result: { ok: true } })
    await expect(second.done).resolves.toEqual({ ok: true })
  })

  // EA15b part 2e: a version's scan reads no index and holds a few texts,
  // and History's next version must not wait behind a rebuild.
  it("a version's scan runs beside the job that is running, and the queue goes on as it was", async () => {
    const children = [fakeChild(), fakeChild(), fakeChild()]
    let forks = 0
    const jobs = startWorkspaceJobs('unused', () => present(children[forks++]).child)
    const SCAN: WorkspaceJob = { kind: 'scan', gitPath: '/git', repo: '/repo', files: [] }
    const first = jobs.run(JOB)
    const scan = jobs.run(SCAN)
    const second = jobs.run(JOB)
    // The scan forked at once; the second job waits for the first.
    expect(forks).toBe(2)
    expect(present(children[1]).sent).toEqual([{ job: SCAN }])
    present(children[1]).answer({ type: 'done', result: { ok: true, scanned: [] } })
    await expect(scan.done).resolves.toEqual({ ok: true, scanned: [] })
    expect(present(children[1]).wasKilled()).toBe(true)
    expect(forks).toBe(2)
    present(children[0]).answer({ type: 'done', result: { ok: true } })
    await first.done
    expect(forks).toBe(3)
    // The host's stop ends a scan still running, with the rest.
    const late = fakeChild()
    children.push(late)
    const again = jobs.run(SCAN)
    jobs.stop()
    await expect(again.done).resolves.toEqual({ ok: false, error: 'stopped' })
    await expect(second.done).resolves.toEqual({ ok: false, error: 'stopped' })
    expect(late.wasKilled()).toBe(true)
  })

  // EA15b part 3: a large save's render reads the index and stages its own
  // files, and the folder must not wait for it behind a rebuild or a check.
  it('a save runs beside the job that is running, and its stop kills its process alone', async () => {
    const children = [fakeChild(), fakeChild(), fakeChild(), fakeChild()]
    let forks = 0
    const jobs = startWorkspaceJobs('unused', () => present(children[forks++]).child)
    const SAVE: WorkspaceJob = {
      kind: 'save',
      dir: '/tmp/x',
      staging: '/tmp/x/org-write',
      label: 'j1',
      recorded: { changed: [], parents: [], globals: false, moved: [], trashed: [], linked: [], redated: [] },
      keys: null,
      deferred: [],
      forced: [],
      writes: true,
    }
    const saved = { files: [], staged: null, trash: null, unwritten: null, keys: [], rendered: 0, chars: 0, ms: { reach: 0, render: 0, stage: 0, trash: 0 }, heapMB: 0 }
    const first = jobs.run(JOB)
    const save = jobs.run(SAVE)
    const second = jobs.run(JOB)
    // The save forked at once; the second job waits for the first.
    expect(forks).toBe(2)
    expect(present(children[1]).sent).toEqual([{ job: SAVE }])
    present(children[1]).answer({ type: 'done', result: { ok: true, saved } })
    await expect(save.done).resolves.toEqual({ ok: true, saved })
    expect(present(children[1]).wasKilled()).toBe(true)
    expect(forks).toBe(2)
    // One stopped while it runs (`settle`): its process goes, and the job running stays.
    const stopped = jobs.run(SAVE)
    expect(forks).toBe(3)
    stopped.stop()
    await expect(stopped.done).resolves.toEqual({ ok: false, error: 'stopped' })
    expect(present(children[2]).wasKilled()).toBe(true)
    expect(present(children[0]).wasKilled()).toBe(false)
    present(children[0]).answer({ type: 'done', result: { ok: true } })
    await first.done
    expect(forks).toBe(4)
    present(children[3]).answer({ type: 'done', result: { ok: true } })
    await expect(second.done).resolves.toEqual({ ok: true })
  })

  // EA15b part 4: the read of large files changed outside Aleph holds the
  // saves back, and must not wait behind a rebuild or a check.
  it('a found job runs beside the job that is running, and its stop kills its process alone', async () => {
    const children = [fakeChild(), fakeChild(), fakeChild(), fakeChild()]
    let forks = 0
    const jobs = startWorkspaceJobs('unused', () => present(children[forks++]).child)
    const FOUND: WorkspaceJob = {
      kind: 'found',
      folder: '/tmp/ws',
      copies: '/tmp/x/written',
      staging: '/tmp/x/org-write',
      label: 'f1',
      files: [{ path: 'library/2026-10.org', blob: 'b1', inPart: true }],
      history: null,
    }
    const found = [{ path: 'library/2026-10.org', state: 'same' as const, record: { blob: 'b1', size: 1, mtimeMs: 2 } }]
    const first = jobs.run(JOB)
    const read = jobs.run(FOUND)
    const second = jobs.run(JOB)
    // The read forked at once; the second job waits for the first.
    expect(forks).toBe(2)
    expect(present(children[1]).sent).toEqual([{ job: FOUND }])
    present(children[1]).answer({ type: 'done', result: { ok: true, found } })
    await expect(read.done).resolves.toEqual({ ok: true, found })
    expect(present(children[1]).wasKilled()).toBe(true)
    expect(forks).toBe(2)
    // One stopped while it reads (a quit, a save that holds the process): its process goes, and the job running stays.
    const stopped = jobs.run(FOUND)
    expect(forks).toBe(3)
    stopped.stop()
    await expect(stopped.done).resolves.toEqual({ ok: false, error: 'stopped' })
    expect(present(children[2]).wasKilled()).toBe(true)
    expect(present(children[0]).wasKilled()).toBe(false)
    present(children[0]).answer({ type: 'done', result: { ok: true } })
    await first.done
    expect(forks).toBe(4)
    present(children[3]).answer({ type: 'done', result: { ok: true } })
    await expect(second.done).resolves.toEqual({ ok: true })
  })

  it('a stop kills the running process and skips a queued job', async () => {
    const fake = fakeChild()
    const jobs = startWorkspaceJobs('unused', () => fake.child)
    const running = jobs.run(JOB)
    const queued = jobs.run(JOB)
    queued.stop()
    running.stop()
    expect(fake.wasKilled()).toBe(true)
    await expect(running.done).resolves.toEqual({ ok: false, error: 'stopped' })
    await expect(queued.done).resolves.toEqual({ ok: false, error: 'stopped' })
  })

  it("the host's stop ends whatever runs or waits", async () => {
    const fake = fakeChild()
    const jobs = startWorkspaceJobs('unused', () => fake.child)
    const running = jobs.run(JOB)
    const queued = jobs.run(JOB)
    jobs.stop()
    expect(fake.wasKilled()).toBe(true)
    await expect(running.done).resolves.toEqual({ ok: false, error: 'stopped' })
    await expect(queued.done).resolves.toEqual({ ok: false, error: 'stopped' })
    // Asked after the stop: answered, never run.
    await expect(jobs.run(JOB).done).resolves.toEqual({ ok: false, error: 'stopped' })
  })
})
