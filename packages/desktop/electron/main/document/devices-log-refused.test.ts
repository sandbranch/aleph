// A log that couldn't be written (backlog #1921): a full disk, no permission. On a computer that doesn't write the
// org files the log is the one way an edit reaches the others, so it stays in the outbox until its bytes are in the
// log, and the next save or poll tries again. What reaches the log twice (a stop between the append and the outbox's
// delete) reads as nothing new, and a record cut short is taken away before anything goes after it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { present } from '@aleph/shared'
import { updateBlock } from '../services/block-edits.js'
import { DOCUMENT_DB } from './store.js'
import { differences, documentState, indexState } from './test-support.js'
import { exchange, reopened, same, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { PERSON, PROJECT, STEP } from '../../../test-support/writer-workspace.js'

/** The disk: how many of an append's bytes land before it fails (null: all, and it works), and whether a file can be cut back. */
const disk = vi.hoisted(() => ({ room: null as number | null, cuts: true }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const appendFileSync = (path: string, data: Buffer): void => {
    fs.appendFileSync(path, disk.room === null ? data : data.subarray(0, disk.room))
    if (disk.room !== null) throw new Error('ENOSPC: no space left on device')
  }
  const truncateSync = (path: string, length: number): void => {
    if (!disk.cuts) throw new Error('EIO: i/o error')
    fs.truncateSync(path, length)
  }
  return { ...fs, default: { ...fs, appendFileSync, truncateSync }, appendFileSync, truncateSync }
})

const DAY_MS = 24 * 3600 * 1000
const EDIT = 'Written while the log could not be'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  disk.room = null
  disk.cuts = true
  vi.restoreAllMocks()
})

const content = (d: Device, id: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id)
const records = (d: Device) => d.doc.folder.logs().flatMap((log) => d.doc.folder.readLog(log.path).records)

/** `id`'s text edited on `d` and saved, `room` bytes of its log's append landing before the disk refuses the rest. */
function refused(d: Device, id: string, text: string, room = 0): void {
  updateBlock(d.ctx, id, text, null)
  disk.room = room
  settled(d)
  disk.room = null
}

/** Each computer's document reads as its own index, and both alike, with nothing left to write. */
function inStep(a: Device, b: Device): void {
  exchange([a, b])
  same(a, b, 'after')
  for (const d of [a, b]) {
    expect(differences(documentState(d.doc.store), indexState(d.ctx.db))).toEqual([])
    expect(d.doc.store.owesLog()).toBe(false)
  }
}

describe.each([
  ["a computer that doesn't write the files", false],
  ['the computer that writes the files', true],
])('a log that could not be written, on %s (#1921)', (_name, writes) => {
  const both = (fn: (a: Device, b: Device) => void) => withDevices(fn, [!writes, writes])

  it('keeps the edit, and the next save writes it, once', async () => {
    await both((a, b) => {
      refused(b, PERSON, EDIT)
      expect(records(b)).toEqual([])
      expect(b.doc.pending(), 'the edit still waits for the log').toBe(true)
      a.doc.take()
      expect(content(a, PERSON)).not.toBe(EDIT)

      b.doc.saved()
      expect(records(b)).toHaveLength(1)
      a.doc.take()
      expect(content(a, PERSON)).toBe(EDIT)
      b.doc.saved()
      expect(records(b), 'written once').toHaveLength(1)
      inStep(a, b)
    })
  })

  it('writes it at the next poll, with no further edit and no save', async () => {
    await both((a, b) => {
      refused(b, PERSON, EDIT)
      b.doc.take()
      expect(b.doc.pending()).toBe(false)
      a.doc.take()
      expect(content(a, PERSON)).toBe(EDIT)
      inStep(a, b)
    })
  })

  it('goes on trying while the disk refuses, and sends every edit made meanwhile', async () => {
    await both((a, b) => {
      refused(b, PERSON, EDIT)
      refused(b, STEP, 'A second edit')
      disk.room = 0
      b.doc.take()
      disk.room = null
      updateBlock(b.ctx, PROJECT, 'A third edit', null)
      settled(b)
      a.doc.take()
      expect([PERSON, STEP, PROJECT].map((id) => content(a, id))).toEqual([EDIT, 'A second edit', 'A third edit'])
      inStep(a, b)
    })
  })

  it('writes it once the app is closed and opened again', async () => {
    await both((a, b) => {
      refused(b, PERSON, EDIT)
      disk.room = 0
      reopened(b)
      disk.room = null
      // The poll an open makes before its first save.
      b.doc.take()
      a.doc.take()
      expect(content(a, PERSON)).toBe(EDIT)
      inStep(a, b)
    })
  })

  it('writes it into the next day’s log, past one a stop left cut short', async () => {
    await both((a, b) => {
      updateBlock(b.ctx, STEP, 'Before the disk filled', null)
      settled(b)
      disk.cuts = false
      refused(b, PERSON, EDIT, 20)
      a.doc.take()
      expect(content(a, STEP)).toBe('Before the disk filled')

      for (const d of [a, b]) d.clock.now += DAY_MS
      settled(b)
      expect(b.doc.folder.logs()).toHaveLength(2)
      a.doc.take()
      expect(content(a, PERSON)).toBe(EDIT)
      expect(a.doc.holds(b.doc.heardVersion()), 'as far as the log says').toBe(true)
      inStep(a, b)
    })
  })

  it.each([
    ['cut back at once', true],
    ['left cut short', false],
  ])('writes it after a record that landed in part, %s', async (_how, cuts) => {
    await both((a, b) => {
      updateBlock(b.ctx, STEP, 'Before the disk filled', null)
      settled(b)
      a.doc.take()
      disk.cuts = cuts
      refused(b, PERSON, EDIT, 20)
      // The other computer reads the log as it stands: nothing new, and nothing to stop it.
      a.doc.take()
      expect(content(a, PERSON)).not.toBe(EDIT)
      // Cut back, the log ends at a whole record: the other computer holds all of it.
      expect(a.doc.holds(b.doc.heardVersion())).toBe(cuts)
      disk.cuts = true

      settled(b)
      expect(records(b)).toHaveLength(2)
      a.doc.take()
      expect(content(a, PERSON)).toBe(EDIT)
      expect(a.doc.holds(b.doc.heardVersion())).toBe(true)
      inStep(a, b)
    })
  })

  it('reads as nothing new on either computer when a stop after the append has it written twice', async () => {
    await both((a, b) => {
      // The outbox as it stood before the append, put back once closed: a stop before its delete.
      const db = join(present(b.dir), DOCUMENT_DB)
      const files = ['', '-wal'].map((end) => `${db}${end}`)
      updateBlock(b.ctx, PERSON, EDIT, null)
      b.doc.settle()
      for (const file of files) if (existsSync(file)) copyFileSync(file, `${file}.before`)
      b.doc.saved()
      a.doc.take()
      expect(content(a, PERSON)).toBe(EDIT)
      const before = documentState(a.doc.store)
      reopened(b, () => {
        for (const file of [...files, `${db}-shm`]) rmSync(file, { force: true })
        for (const file of files) if (existsSync(`${file}.before`)) copyFileSync(`${file}.before`, file)
      })
      expect(b.doc.store.owesLog(), 'the stop left the outbox as it was').toBe(true)
      b.doc.saved()
      const [first, second, ...more] = records(b)
      expect(more).toEqual([])
      expect(second, 'the same record, twice').toEqual(first)

      const applied = a.doc.take()
      expect([applied?.blocks, applied?.lists, applied?.settings]).toEqual([[], 0, 0])
      expect(differences(documentState(a.doc.store), before)).toEqual([])
      a.doc.saved()
      expect(records(a), 'nothing written back').toEqual([])
      expect(a.doc.holds(b.doc.heardVersion())).toBe(true)
      expect(b.doc.take()).toBeNull()
      inStep(a, b)

      // Folded the next day, one record stands for both, and the other computer takes it as nothing.
      for (const d of [a, b]) d.clock.now += DAY_MS
      b.doc.saved()
      expect(records(b)).toHaveLength(1)
      expect(a.doc.take()?.blocks ?? []).toEqual([])
      inStep(a, b)
    })
  })
})
