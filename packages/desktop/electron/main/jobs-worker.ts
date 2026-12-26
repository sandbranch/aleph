// The process a workspace's large job runs in (EA15b, part 8,
// `./workspace-jobs.ts`): an Electron utility process with a V8 heap of its
// own, forked for one job, which it runs, answers, and exits. The job reads
// what it needs from the disk itself.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import './clock-start.js'
import { runCheckJob } from './check-job.js'
import { runRejoinImport } from './document/rejoin.js'
import { runTakeImport } from './document/take-import.js'
import { runFoundJob } from './found-job.js'
import { runVersionScan } from './history/version-scan.js'
import { runOpenJob } from './open-job.js'
import { buildBehind } from './rebuild-behind.js'
import { runSaveJob } from './save-job.js'
import { refusedBy } from './unread-notice.js'
import type { JobReply, JobRequest, JobResult, WorkspaceJob } from './workspace-jobs.js'

const port = process.parentPort
const reply = (message: JobReply) => { port.postMessage(message) }

function run(job: WorkspaceJob): JobResult {
  switch (job.kind) {
    case 'rebuild':
      buildBehind(job)
      return { ok: true }
    case 'open':
      return { ok: true, opened: runOpenJob(job, progress => { reply({ type: 'progress', progress }) }) }
    case 'take':
      return { ok: true, take: (job.rejoin === undefined ? runTakeImport : runRejoinImport)(job, progress => { reply({ type: 'progress', progress }) }) }
    case 'check':
      return { ok: true, check: runCheckJob(job) }
    case 'scan':
      return { ok: true, scanned: runVersionScan(job) }
    case 'save':
      return { ok: true, saved: runSaveJob(job) }
    case 'found':
      return { ok: true, found: runFoundJob(job) }
  }
}

port.once('message', (event) => {
  const { job } = event.data as JobRequest
  try {
    reply({ type: 'done', result: run(job) })
  } catch (err) {
    // why: the error is the job's answer, sent to the host, which reports it.
    reply({ type: 'done', result: { ok: false, error: err instanceof Error ? (err.stack ?? err.message) : String(err), ...refusedBy(err) } })
  }
  // The process waits to be killed: the host ends it once the answer lands,
  // and the heap the job held goes with it. An exit here could drop the
  // answer before the port flushes it.
})
