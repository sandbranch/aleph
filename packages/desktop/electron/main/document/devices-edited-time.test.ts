// A node's edited time alone reaches the document with one read of the time
// (backlog #1931, docs/plans/edited-time-in-the-document.md). The triggers
// name a block whose edited time moved in `edited`, and name it in `block`
// only when another column changed too. The translator then sets the
// record's `updated` alone, where the bucket reads another minute, and
// reads no whole record. These cases hold what that path must still carry:
// the minute, a time set backwards, the projection kept true to the bucket,
// a value typed in, the other computer, and a load of the saved files.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { bucketOf, present } from '@aleph/shared'
import { addPropertyValue } from '../services/block-properties.js'
import { setBlockNote, updateBlock } from '../services/block-edits.js'
import { DIRECTOR, PERSON, STEP } from '../../../test-support/writer-workspace.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { counted } from '../../../test-support/counted.js'
import { recordIn } from './doc-read.js'
import { DocumentReader } from './reader.js'
import { differences, documentState, indexState } from './test-support.js'
import { recordHash } from './translator.js'
import { runTakeImport } from './take-import.js'

const T0 = Date.UTC(2026, 10, 5, 12)
const T1 = T0 + 5 * 60_000
const T2 = T0 + 10 * 60_000
const Tback = T0 - 60 * 60_000

/** A time as the files write it, and the document keeps it: to the minute. */
const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000

/** `id`'s edited time set in the index alone, as a write of the time does. */
const setTime = (d: Device, at: number, id = PERSON) => d.ctx.db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(at, id)

/** What the document's triggers named of `id` since the last drain, by kind. */
const named = (d: Device, id: string) => d.ctx.db.prepare('SELECT kind FROM temp.document_change WHERE id = ? ORDER BY kind').pluck().all(id) as string[]

/** The edited time `d`'s document holds for `id`. */
const documentTime = (d: Device, id = PERSON) => recordIn(d.doc.store.doc(bucketOf(id, d.doc.store.n)), id)?.own['updated']

/** `d`'s document reads as its index. */
function inStep(d: Device): void {
  expect(differences(documentState(d.doc.store), indexState(d.ctx.db))).toEqual([])
}

/** The ids `DocumentReader`'s `block` and `names` were asked of while `fn` ran. */
function asked(fn: () => void): { block: string[]; names: string[] } {
  const block = vi.spyOn(DocumentReader.prototype, 'block')
  const names = vi.spyOn(DocumentReader.prototype, 'names')
  try {
    fn()
    return { block: block.mock.calls.map(([id]) => id), names: names.mock.calls.map(([id]) => id) }
  } finally {
    block.mockRestore()
    names.mockRestore()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a node's edited time alone (#1931)", () => {
  it('names a change of the time alone in `edited`, and a change of anything else in `block`', async () => {
    await withDevices((a) => {
      setTime(a, T1)
      expect(named(a, PERSON)).toEqual(['edited'])
      settled(a)
      a.ctx.db.prepare('UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run('Ana Lima', T0, PERSON)
      expect(named(a, PERSON)).toContain('block')
      settled(a)
      const made = 'e1931000-0000-4000-a000-000000000001'
      a.ctx.db.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, ?, ?)').run(made, 'A row made', T0, T0)
      expect(named(a, made)).toEqual(['block'])
      a.ctx.db.prepare('DELETE FROM blocks WHERE id = ?').run(made)
      settled(a)
      inStep(a)
    })
  }, 120_000)

  it('names an edit of the text and the time once, in `block` alone', async () => {
    await withDevices((a) => {
      a.ctx.db.prepare('UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run('Ana Lima', T1, PERSON)
      expect(a.ctx.db.prepare('SELECT kind, id FROM temp.document_change').all()).toEqual([{ kind: 'block', id: PERSON }])
      settled(a)
      inStep(a)
    })
  }, 120_000)

  it('reads nothing of the record and writes nothing when the minute stays the same', async () => {
    await withDevices((a) => {
      setTime(a, T0)
      settled(a)
      a.doc.store.takeOutbox()
      setTime(a, T0 + 20_000)
      let runs = 0
      let sources: string[] = []
      const ids = asked(() => {
        ;({ runs, sources } = counted(a.ctx.db, () => {
          a.doc.changed()
          a.doc.settle()
        }))
      })
      expect(ids.block).not.toContain(PERSON)
      expect(ids.names).not.toContain(PERSON)
      expect(a.doc.store.takeOutbox()).toEqual([])
      expect(runs, sources.join('\n')).toBeLessThanOrEqual(12)
      inStep(a)
    })
  }, 120_000)

  it("sets a new minute in the record's bucket alone, with no read of the record", async () => {
    await withDevices((a) => {
      setTime(a, T0)
      settled(a)
      a.doc.store.takeOutbox()
      setTime(a, T1)
      const ids = asked(() => {
        a.doc.changed()
        a.doc.settle()
      })
      expect(ids.block).not.toContain(PERSON)
      expect(new Set(a.doc.store.takeOutbox().map(([b]) => b))).toEqual(new Set([bucketOf(PERSON, a.doc.store.n)]))
      expect(documentTime(a)).toBe(minute(T1))
      inStep(a)
      const reader = new DocumentReader(a.ctx.db)
      reader.begin()
      expect(a.doc.store.projection(PERSON)?.hash).toBe(recordHash(present(reader.block(PERSON))))
    })
  }, 120_000)

  it('sets a time moved backwards, as a History Restore undone writes it', async () => {
    await withDevices((a) => {
      setTime(a, T1)
      settled(a)
      setTime(a, Tback)
      settled(a)
      expect(documentTime(a)).toBe(minute(Tback))
      inStep(a)
    })
  }, 120_000)

  it('keeps the projection true to the bucket, so a record written back to an earlier state is written', async () => {
    await withDevices((a) => {
      setTime(a, T0)
      settled(a)
      setTime(a, T1)
      settled(a)
      const note = a.ctx.db.prepare('SELECT note FROM blocks WHERE id = ?').pluck().get(PERSON) as string
      // In one drain: the note and the time moved, then the note put back. The record reads as it did at T0.
      a.ctx.db.prepare('UPDATE blocks SET note = ?, updated_at = ? WHERE id = ?').run('A passing note', T0, PERSON)
      a.ctx.db.prepare('UPDATE blocks SET note = ? WHERE id = ?').run(note, PERSON)
      settled(a)
      expect(documentTime(a)).toBe(minute(T0))
      inStep(a)
    })
  }, 120_000)

  it('reads the value typed in, and its holder by its time alone', async () => {
    await withDevices((a) => {
      const value = addPropertyValue(a.ctx, { id: 'n1', blockId: STEP, propertyId: DIRECTOR }, 'Wong', null)
      settled(a)
      const typed = present(value.refBlockId)
      const ids = asked(() => {
        updateBlock(a.ctx, typed, 'Wonga', null)
        settled(a)
      })
      expect(ids.block).toContain(typed)
      expect(ids.block).not.toContain(STEP)
      inStep(a)
    })
  }, 120_000)
})

describe("a node's edited time on two computers (#1931)", () => {
  /** b's import of what waits, as the jobs process runs it, and its landing begun. */
  const beginTake = (b: Device) => {
    const ask = b.doc.takeImportAsk()
    expect(
      runTakeImport({ kind: 'take', dir: present(b.dir), folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {}).imported,
    ).toBe(true)
    expect(b.doc.beginTakeApply()).toBe(true)
  }
  /** The time `d`'s index holds for `id`, as the files write it. */
  const indexTime = (d: Device, id = PERSON) => minute(d.ctx.db.prepare('SELECT updated_at FROM blocks WHERE id = ?').pluck().get(id) as number)

  it('reaches the other computer', async () => {
    await withDevices((a, b) => {
      setTime(a, T1)
      settled(a)
      exchange([a, b])
      same(a, b, 'after the time')
      expect(documentTime(b)).toBe(minute(T1))
      expect(indexTime(b)).toBe(minute(T1))
    })
  }, 120_000)

  it('set on both at once, reads one of the two minutes on both', async () => {
    await withDevices((a, b) => {
      setTime(a, T1)
      setTime(b, T2)
      settled(a)
      settled(b)
      exchange([a, b])
      same(a, b, 'after both times')
      const kept = documentTime(a)
      expect([minute(T1), minute(T2)]).toContain(kept)
      expect(documentTime(b)).toBe(kept)
      for (const d of [a, b]) expect(indexTime(d)).toBe(kept)
    })
  }, 120_000)

  it("set while a take lands, keeps the other computer's change", async () => {
    await withDevices((a, b) => {
      setBlockNote(a.ctx, PERSON, 'A note written on a')
      settled(a)
      beginTake(b)
      setTime(b, T2)
      b.doc.changed()
      while (!b.doc.takeStep(3, 0).done) {
        // In slices, as the session ticks them.
      }
      settled(b)
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) expect(d.ctx.db.prepare('SELECT note FROM blocks WHERE id = ?').pluck().get(PERSON)).toBe('A note written on a')
    })
  }, 300_000)

  it('leaves files that load as the index', async () => {
    await withDevices((a) => {
      setTime(a, T0)
      settled(a)
      setTime(a, T1)
      settled(a)
      expect(loadsAsSaved(a.ctx.db)).toEqual([])
      setTime(a, Tback)
      settled(a)
      expect(loadsAsSaved(a.ctx.db)).toEqual([])
      inStep(a)
    })
  }, 120_000)
})
