// An open refused for a file the folder keeps from Aleph (#2047): the status holds the file and its code, which the
// failure card says in the toast's words. Any other failure's status names no file.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOUD_ONLY_CODE, LIBRARY_BLOCK_ID, NEXTCLOUD_ONLY_CODE, ONLINE_ONLY_CODE, OWNCLOUD_ONLY_CODE, type WorkspaceStatus } from '@aleph/shared'
import { runOpenJob } from './open-job.js'
import { refusedBy } from './unread-notice.js'
import { unreadError } from './workspace-folder.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import type { WorkspaceJobs } from './workspace-jobs.js'
import { writeFolderText } from './org-sync/test-support.js'
import { evict } from '../../test-support/icloud-placeholders.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
// No test can reach a sync service.
vi.mock('./platform.js', async (original) => ({ ...(await original<typeof import('./platform.js')>()), askCloudForFile: vi.fn() }))

const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}** Library\n${drawer(LIBRARY_BLOCK_ID)}*** A page of October\n${drawer('b6000000-0000-4000-a000-000000000006')}`
const MONTH = 'library/2026-10.org'

let root: string
let folder: string
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-open-refused-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
})

afterEach(() => {
  session?.close()
  session = null
  rmSync(root, { recursive: true, force: true })
})

/** The status once a session, never yet open on this folder, has tried to open it. */
async function opened(jobs?: WorkspaceJobs): Promise<WorkspaceStatus> {
  const s = createWorkspaceSession(
    join(root, 'app'),
    'build-1',
    () => null,
    undefined,
    undefined,
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    jobs,
  )
  session = s
  s.open({ path: join(folder, 'home.org'), dir: folder, status: 'ready' })
  await vi.waitFor(
    () => {
      expect(s.getStatus().status).not.toBe('opening')
    },
    { timeout: 5000 },
  )
  return s.getStatus()
}

/** The jobs process, run here: its answer to a failure is the one `jobs-worker.ts` gives. */
const jobsHere: WorkspaceJobs = {
  run(job) {
    if (job.kind !== 'open') throw new Error(`no ${job.kind} jobs in this test`)
    const done = Promise.resolve().then(() => {
      try {
        return { ok: true as const, opened: runOpenJob(job, () => {}) }
      } catch (err) {
        return { ok: false as const, error: String(err), ...refusedBy(err) }
      }
    })
    return { done, stop: () => {} }
  },
  stop() {
    /* a stand-in job: nothing to stop */
  },
}

describe('an open refused for a file a sync service keeps online only (#2047)', () => {
  for (const [service, code] of [
    ['iCloud', CLOUD_ONLY_CODE],
    ['Nextcloud', NEXTCLOUD_ONLY_CODE],
    ['ownCloud', OWNCLOUD_ONLY_CODE],
  ] as const) {
    it(`holds the file and ${service}’s code in the status`, async () => {
      evict(join(folder, MONTH), service)
      expect(await opened()).toMatchObject({ status: 'unreadable', unreadFile: { path: MONTH, code } })
    })
  }

  it('holds them when the jobs process refused the open', async () => {
    evict(join(folder, MONTH), 'Nextcloud')
    expect(await opened(jobsHere)).toMatchObject({ status: 'unreadable', unreadFile: { path: MONTH, code: NEXTCLOUD_ONLY_CODE } })
  })

  // A file whose bytes are online only refuses no open a test can make: the reader's error is read here.
  it('reads the file off a refusal for one whose bytes are online only', () => {
    expect(refusedBy(unreadError(folder, MONTH, ONLINE_ONLY_CODE))).toEqual({ unreadFile: { path: MONTH, code: ONLINE_ONLY_CODE } })
  })

  // Root reads a folder with no permission, and Windows has no such mode.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('holds a folder there is no permission to list', async () => {
    const library = join(folder, 'library')
    chmodSync(library, 0o000)
    try {
      expect(await opened()).toMatchObject({ status: 'unreadable', unreadFile: { path: 'library', code: 'EACCES' } })
    } finally {
      chmodSync(library, 0o755)
    }
  })

  it('names no file for any other failure', async () => {
    rmSync(join(folder, 'home.org'))
    writeFileSync(join(folder, 'other.org'), '')
    const status = await opened()
    expect(status.status).toBe('unreadable')
    expect(status.unreadFile).toBeUndefined()
    expect(refusedBy(unreadError(folder, MONTH, 'EIO'))).toEqual({})
  })
})
