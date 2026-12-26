// Another device's log that a sync service keeps online only (backlog #1392, docs/plans/seeding-rejoin-follow-ups.md,
// step 4): iCloud's placeholder on macOS 13, or a dataless file on macOS 14 and later. A take asks for it and takes it
// once it is back; nothing reads it here, since a read would download it inside the reader. A log heard before it was
// evicted is left alone, and a past day's own log kept online only is not folded.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { askCloudForFile, downloadByReading, isOnlineOnly } from '../platform.js'
import { updateBlock } from '../services/block-edits.js'
import { exchange, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { download, evict, placeholderOf } from '../../../test-support/icloud-placeholders.js'
import { downloadReads, forgetDataless, isMadeDataless, makeDataless, materialize } from '../../../test-support/dataless-files.js'
import { PERSON } from '../../../test-support/writer-workspace.js'

vi.mock('node:fs', async (original) => (await import('../../../test-support/dataless-files.js')).withDataless(await original<typeof import('node:fs')>()))
vi.mock('../platform.js', async (original) => ({
  ...(await original<typeof import('../platform.js')>()),
  askCloudForFile: vi.fn(),
  isOnlineOnly: vi.fn(),
  downloadByReading: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(isOnlineOnly).mockImplementation(isMadeDataless)
})

afterEach(() => {
  forgetDataless()
  vi.mocked(askCloudForFile).mockReset()
  vi.mocked(isOnlineOnly).mockReset()
  vi.mocked(downloadByReading).mockReset()
})

const WRITTEN = 'Written on the first, then kept online only'
const content = (d: Device, id: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id)
/** A turn: `askAway` sends the files met in one turn together. */
const aTurn = () => Promise.resolve()

/** The first device writes once and settles; its newest log. */
function written(a: Device): string {
  updateBlock(a.ctx, PERSON, WRITTEN, null)
  settled(a)
  const log = a.doc.folder.logs().at(-1)
  if (log === undefined) throw new Error('the first device wrote no log')
  return log.path
}

describe("another device's log a sync service keeps online only (#1392)", () => {
  // iCloud is asked for the log; Nextcloud can't be asked, and its log is taken once the client brings it back (#1942).
  for (const service of ['iCloud', 'Nextcloud'] as const) {
    it(`another device's log ${service} keeps online only is ${service === 'iCloud' ? 'asked for' : 'asked of no one'}, and taken once back`, async () => {
      await withDevices(async (a, b) => {
        const log = written(a)
        evict(log, service)
        exchange([a, b])
        await aTurn()
        expect(content(b, PERSON), 'the write, before its log is back').not.toBe(WRITTEN)
        expect(vi.mocked(askCloudForFile).mock.calls.flat().includes(log)).toBe(service === 'iCloud')
        expect(b.doc.inStep(), 'a log kept online only still waits').toBe(false)
        download(log)
        exchange([a, b])
        expect(content(b, PERSON)).toBe(WRITTEN)
      })
    })
  }

  it('a log heard and then evicted is left alone', async () => {
    await withDevices(async (a, b) => {
      const log = written(a)
      exchange([a, b])
      expect(content(b, PERSON)).toBe(WRITTEN)
      evict(log)
      exchange([a, b])
      await aTurn()
      expect(askCloudForFile).not.toHaveBeenCalled()
      expect(b.doc.inStep()).toBe(true)
    })
  })

  it("a past day's own log kept online only is not folded, and the upkeep goes on", async () => {
    await withDevices(async (a) => {
      const log = written(a)
      makeDataless(log)
      const errors = vi.spyOn(console, 'error')
      try {
        // The next day: yesterday's log would be folded, one update a bucket.
        a.clock.now += 24 * 3600 * 1000
        updateBlock(a.ctx, PERSON, 'Written the next day', null)
        settled(a)
        await aTurn()
        expect(downloadReads(log), 'a read here downloads the log inside the process').toBe(0)
        expect(isMadeDataless(log), 'the log, still kept online only').toBe(true)
        expect(errors).not.toHaveBeenCalled()
      } finally {
        errors.mockRestore()
      }
    })
  })

  it("another device's dataless log is asked for by a read of its own, nothing here reads it, and it is taken once down", async () => {
    await withDevices(async (a, b) => {
      const log = written(a)
      makeDataless(log)
      exchange([a, b])
      await aTurn()
      expect(content(b, PERSON)).not.toBe(WRITTEN)
      expect(downloadByReading).toHaveBeenCalledWith(log)
      expect(downloadReads(log)).toBe(0)
      materialize(log)
      exchange([a, b])
      expect(content(b, PERSON)).toBe(WRITTEN)
      expect(existsSync(placeholderOf(log))).toBe(false)
    })
  })
})
