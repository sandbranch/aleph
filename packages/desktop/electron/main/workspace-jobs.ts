// The workspace's large jobs, in a process of their own (EA15b, part 8,
// docs/plans/ea15-the-budgets.md): the rebuild behind the window first, and
// the first open's build, a join, a large take and the idle check's render
// as the parts after it land. The main process and its worker threads share
// one V8 heap of about 4 GB (E28), and a utility process gets one of its
// own, as the semantic index's already does (`services/semantic-search.ts`).
//
// One job at a time: the host queues what is asked while one runs. A
// version's scan (`history/version-scan.ts`, EA15b part 2e) is the
// exception: it runs at once, beside the queue, since History's next
// version must not wait behind a rebuild. So is a large save's render
// (`save-job.ts`, EA15b part 3): the folder waits for it, it reads the index
// over a connection of its own and writes only the files it stages. And so
// is the read of large files changed outside Aleph (`found-job.ts`, EA15b
// part 4): the saves wait for it, it reads the folder and Aleph's copies,
// and writes only the copies it stages and History's blobs. Each
// job runs in a process forked for it and let go after it, so a job that
// held a workspace's load gives its memory back at once. The job is described in
// one message; it reads what it needs from the disk itself, and nothing
// large crosses between the processes beyond what the job's description
// carries today (the rebuild behind the window still carries its texts, a
// call the plan names).
//
// The host is injected into the session, as the rebuild's worker thread was
// (`StartRebuild`); without it, as in the unit tests, a job runs in the
// session's process (`rebuildHere`).

import { utilityProcess } from 'electron'
import { envWithClockOffset, type OpeningProgress, type UnreadFile } from '@aleph/shared'
import type { CheckJob, Checked } from './check-job.js'
import type { FoundFile, FoundJob } from './found-job.js'
import type { ScanJob, Scanned } from './history/version-scan.js'
import type { TakeImportJob, TakeImported } from './document/take-import.js'
import type { OpenJob, OpenedByJob } from './open-job.js'
import type { RebuildJob } from './rebuild-behind.js'
import type { SaveJob, SavedAway } from './save-job.js'

/** A job, named by its kind. */
export type WorkspaceJob = ({ kind: 'rebuild' } & RebuildJob) | OpenJob | TakeImportJob | CheckJob | ScanJob | SaveJob | FoundJob

/** How far a job has got, for the window's opening state (EA15d's plumbing). */
export type JobProgress = OpeningProgress

export type JobResult =
  | { ok: true; opened?: OpenedByJob; take?: TakeImported; check?: Checked; scanned?: Scanned[]; saved?: SavedAway; found?: FoundFile[] }
  | { ok: false; error: string; unreadFile?: UnreadFile }

/** What the host sends the process: the one job it runs. */
export interface JobRequest {
  job: WorkspaceJob
}

/** What the process sends back while it runs, and when it ends. */
export type JobReply = { type: 'progress'; progress: JobProgress } | { type: 'done'; result: JobResult }

export interface RunningJob {
  done: Promise<JobResult>
  /** At a quit or a switch: the process goes, and what it was building with it. */
  stop(): void
}

export interface WorkspaceJobs {
  run(job: WorkspaceJob, onProgress?: (p: JobProgress) => void): RunningJob
  /** The app closes: whatever runs or waits is stopped. */
  stop(): void
}

/** A forked process, as the host drives it: `utilityProcess`'s surface, fakeable in tests. */
export interface JobChild {
  postMessage(message: unknown): void
  on(event: 'message', listener: (message: JobReply) => void): void
  once(event: 'exit', listener: (code: number) => void): void
  kill(): void
}

/** Forks the process a job runs in; the default is Electron's `utilityProcess`. */
export type JobFork = () => JobChild

function electronFork(workerPath: string): JobChild {
  // The main process's environment, with its clock's offset (./clock-start.ts).
  const child = utilityProcess.fork(workerPath, [], { serviceName: 'Aleph workspace jobs', env: envWithClockOffset(process.env) })
  return {
    postMessage: message => { child.postMessage(message) },
    on: (event, listener) => void child.on(event as 'message', listener),
    once: (event, listener) => void child.once(event, listener),
    kill: () => void child.kill(),
  }
}

/** The host: one process per job, one job at a time, at `workerPath` beside the main process's code. */
export function startWorkspaceJobs(workerPath: string, fork: JobFork = () => electronFork(workerPath)): WorkspaceJobs {
  interface Waiting {
    job: WorkspaceJob
    onProgress?: (p: JobProgress) => void
    settle: (result: JobResult) => void
    stopped: boolean
    child: JobChild | null
  }
  const queue: Waiting[] = []
  let running: Waiting | null = null
  let stopped = false
  /**
   * The jobs running beside the queue: a version's scan reads no index, holds
   * a few texts, and nothing waits behind a rebuild for it; a large save's
   * render reads the index and writes only its own staged files; the read
   * of files changed outside Aleph writes only the copies it stages.
   */
  const beside = new Set<Waiting>()

  const start = (item: Waiting): void => {
    let child: JobChild
    try {
      child = fork()
    } catch (err) {
      // why: the failure settles the job: its caller gets the error.
      item.settle({ ok: false, error: err instanceof Error ? (err.stack ?? err.message) : String(err) })
      return
    }
    item.child = child
    beside.add(item)
    let done = false
    const settle = (result: JobResult) => {
      if (done) return
      done = true
      beside.delete(item)
      item.settle(result)
    }
    child.on('message', (reply: JobReply) => {
      if (reply.type === 'progress') return
      settle(reply.result)
      child.kill()
    })
    child.once('exit', status => { settle({ ok: false, error: `the job's process stopped (${status})` }) })
    child.postMessage({ job: item.job } satisfies JobRequest)
  }

  const next = (): void => {
    if (running !== null || stopped) return
    const item = queue.shift()
    if (item === undefined) return
    if (item.stopped) { next(); return }
    running = item
    let child: JobChild
    try {
      child = fork()
    } catch (err) {
      // why: the failure settles the job: its caller gets the error.
      running = null
      item.settle({ ok: false, error: err instanceof Error ? (err.stack ?? err.message) : String(err) })
      next(); return
    }
    item.child = child
    let done = false
    const settle = (result: JobResult) => {
      if (done) return
      done = true
      if (running === item) running = null
      item.settle(result)
      next()
    }
    child.on('message', (reply: JobReply) => {
      if (reply.type === 'progress') {
        item.onProgress?.(reply.progress)
        return
      }
      settle(reply.result)
      // The job's heap goes with its process.
      child.kill()
    })
    // The process ends after it answers; one that ends first failed.
    child.once('exit', code => { settle({ ok: false, error: `the job's process stopped (${code})` }) })
    child.postMessage({ job: item.job } satisfies JobRequest)
  }

  return {
    run(job, onProgress) {
      let resolveDone: (result: JobResult) => void = () => {}
      const done = new Promise<JobResult>(resolve => {
        resolveDone = resolve
      })
      let settled = false
      const settle = (result: JobResult) => {
        if (settled) return
        settled = true
        resolveDone(result)
      }
      const item: Waiting = { job, ...(onProgress === undefined ? {} : { onProgress }), settle, stopped: false, child: null }
      if (stopped) {
        settle({ ok: false, error: 'stopped' })
        return { done, stop: () => {} }
      }
      if (job.kind === 'scan' || job.kind === 'save' || job.kind === 'found') start(item)
      else {
        queue.push(item)
        next()
      }
      return {
        done,
        stop: () => {
          item.stopped = true
          item.settle({ ok: false, error: 'stopped' })
          item.child?.kill()
        },
      }
    },
    stop() {
      stopped = true
      for (const item of [running, ...queue, ...beside]) {
        if (item === null) continue
        item.stopped = true
        item.settle({ ok: false, error: 'stopped' })
        item.child?.kill()
      }
      queue.length = 0
    },
  }
}
