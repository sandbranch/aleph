// The one supervisor of a request thread (`threads.ts`). The search, places
// and snapshot threads' tests hold the restarting family's restarts and its
// work done here; save-bytes.test.ts holds the rejecting family through the
// save. These cases hold what the merge gave the others: a rejecting thread
// that exits rejects what waits, as the map's cuts did not, and a stop
// answers the restarting family's waiting asks at once.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOCK_OFFSET_KEY, setClockOffset } from '@aleph/shared'
import { rejectingThread, restartingThread } from './threads.js'

interface Ask {
  id: number
  exit?: boolean
  hold?: boolean
  offset?: boolean
}
interface Reply {
  id: number
  done: true
  offset?: unknown
}

let scratch: string
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'aleph-threads-'))
})
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** A thread that answers each ask, exits on one that says so, and never answers one it holds. */
function workerPath(): string {
  const path = join(scratch, 'worker.mjs')
  writeFileSync(
    path,
    [
      "import { parentPort, workerData } from 'node:worker_threads'",
      "parentPort.on('message', (ask) => {",
      '  if (ask.exit) process.exit(3)',
      `  if (ask.offset) parentPort.postMessage({ id: ask.id, done: true, offset: workerData?.${CLOCK_OFFSET_KEY} })`,
      '  else if (!ask.hold) parentPort.postMessage({ id: ask.id, done: true })',
      '})',
    ].join('\n'),
  )
  return path
}

describe('a rejecting thread', () => {
  it('rejects the asks waiting when its thread exits, and starts a new thread at the next ask', async () => {
    const thread = rejectingThread<Ask, Reply>({ name: 'test', workerPath: workerPath(), closed: 'closed' })
    try {
      const held = thread.ask((id) => ({ id, hold: true }))
      const exiting = thread.ask((id) => ({ id, exit: true }))
      await expect(held).rejects.toThrow('the test thread exited (3)')
      await expect(exiting).rejects.toThrow('the test thread exited (3)')
      expect(await thread.ask((id) => ({ id }))).toEqual({ id: 3, done: true })
    } finally {
      thread.stop()
    }
  })

  it('rejects the asks waiting at a stop with its reason', async () => {
    const thread = rejectingThread<Ask, Reply>({ name: 'test', workerPath: workerPath(), closed: 'the map closed' })
    const held = thread.ask((id) => ({ id, hold: true }))
    thread.stop()
    await expect(held).rejects.toThrow('the map closed')
  })
})

describe('a restarting thread', () => {
  it('answers the asks waiting at a stop null at once, and starts no thread after', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const thread = restartingThread<Ask, Reply>({ name: 'test', workerPath: workerPath(), workerData: {} })
    expect(await thread.ask((id) => ({ id }))).toEqual({ id: 1, done: true })
    const held = thread.ask((id) => ({ id, hold: true }))
    thread.stop()
    expect(await held).toBeNull()
    expect(thread.start()).toBe(false)
    expect(await thread.ask((id) => ({ id }))).toBeNull()
    // A stop is no failure to log.
    expect(logged).not.toHaveBeenCalled()
  })
})

describe('the clock of a thread', () => {
  it("is handed the main process's offset in its data, by either family", async () => {
    setClockOffset(-86_400_000)
    const rejecting = rejectingThread<Ask, Reply>({ name: 'test', workerPath: workerPath(), closed: 'closed' })
    const restarting = restartingThread<Ask, Reply>({ name: 'test', workerPath: workerPath(), workerData: { indexPath: 'unused' } })
    try {
      expect((await rejecting.ask((id) => ({ id, offset: true }))).offset).toBe(-86_400_000)
      expect((await restarting.ask((id) => ({ id, offset: true })))?.offset).toBe(-86_400_000)
    } finally {
      setClockOffset(0)
      rejecting.stop()
      restarting.stop()
    }
  })
})
