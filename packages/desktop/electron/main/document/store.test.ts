// The bucket store (EA13, docs/plans/ea13-devices-in-sync.md, §2): another
// device's operations still waiting for one they build on outlive a fold and
// reach the base. A computer joining a workspace reads one device's log
// before another's, so the first device's operations that build on the
// second's wait meanwhile, and a snapshot leaves them out.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loro } from './loro.js'
import { BucketStore } from './store.js'
import { present } from '@aleph/shared'

/** One device's update to a row, and another's eight that build on it, one at a time. */
function twoDevices(): { first: Uint8Array; after: Uint8Array[] } {
  const one = new loro.LoroDoc()
  one.setPeerId(1n)
  one.getMap('blocks').set('x', 'one')
  one.commit()
  const first = one.export({ mode: 'update' })
  const other = new loro.LoroDoc()
  other.setPeerId(2n)
  other.import(first)
  const after: Uint8Array[] = []
  for (let i = 0; i < 8; i++) {
    const from = other.oplogVersion()
    other.getMap('blocks').set('x', `other ${i}`)
    other.commit()
    after.push(other.export({ mode: 'update', from }))
  }
  one.free()
  other.free()
  return { first, after }
}

describe('the bucket store (EA13)', () => {
  let root: string
  let store: BucketStore
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-store-'))
    store = new BucketStore(join(root, 'document.db'), 3n)
  })
  afterEach(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps operations waiting for one they build on through a fold, and in the base', () => {
    const { first, after } = twoDevices()
    // The other device's log read first: its operations wait.
    const status = store.doc(0).importBatch(after)
    expect(status.pending?.size).toBe(1)
    store.keepTaken(0, after)
    // The bucket leaves the cache, its eight updates folded.
    for (let b = 1; b <= 64; b++) store.doc(b)
    store.trim()

    // The base holds them beside the snapshot.
    const whole = present(store.snapshot(0))
    expect(whole.pending).toBeDefined()
    const based = loro.LoroDoc.fromSnapshot(whole.snapshot)
    based.import(present(whole.pending))
    based.import(first)
    expect(based.getMap('blocks').get('x')).toBe('other 7')
    based.free()

    // The first device's log read next: every operation lands.
    store.doc(0).import(first)
    store.keepTaken(0, [first])
    expect(store.doc(0).getMap('blocks').get('x')).toBe('other 7')
    expect(present(store.snapshot(0)).pending).toBeUndefined()
  })

  it('forgets the updates waiting for the log only once the log took them, and those alone (#1921)', () => {
    const update = (n: number) => new Uint8Array([n])
    const took: number[][] = []
    const take = (meanwhile: () => void = () => {}) => {
      store.handOutbox((records) => {
        meanwhile()
        took.push(records.map(([, bytes]) => present(bytes[0])))
      })
    }
    store.keep(0, update(1))
    store.keep(1, update(2))
    expect(() => {
      take(() => {
        throw new Error('no space left')
      })
    }).toThrow('no space left')
    expect(store.owesLog(), 'a log that failed leaves them').toBe(true)

    // One made while the log is written waits for the next.
    take(() => {
      store.keep(0, update(3))
    })
    expect(took).toEqual([[1, 2]])
    expect(store.owesLog()).toBe(true)

    // And what a rejoin put in the outbox while the log was written (#1378).
    take(() => {
      store.replaceOutbox([[5, update(4)]])
    })
    take()
    take()
    expect(took).toEqual([[1, 2], [3], [4]])
    expect(store.owesLog()).toBe(false)
  })

  it('knows a meta value from its first read or write, and what a transaction that throws takes back (#1984)', () => {
    const other = new BucketStore(join(root, 'document.db'), 4n)
    try {
      expect(store.meta('files')).toBeNull()
      store.setMeta('seeded', '1')
      // Written past the store, with no `lend`: what it knows is what it answers, so it read no table.
      other.setMeta('files', 'theirs')
      other.setMeta('seeded', null)
      expect([store.meta('files'), store.meta('seeded')]).toEqual([null, '1'])

      store.setMeta('files', 'mine')
      expect(() =>
        store.transaction(() => {
          store.setMeta('files', 'taken back')
          throw new Error('no')
        }),
      ).toThrow('no')
      expect(store.meta('files')).toBe('mine')
    } finally {
      other.close()
    }
  })

  it("reads a job's meta writes while it is lent, and once it is back (#1984)", () => {
    const job = new BucketStore(join(root, 'document.db'), 4n)
    try {
      expect(store.meta('taking')).toBeNull()
      store.lend()
      job.setMeta('taking', 'a record')
      expect(store.meta('taking')).toBe('a record')
      job.setMeta('taking', null)
      expect(store.meta('taking')).toBeNull()
      store.setMeta('files', 'mine, meanwhile')
      job.setMeta('taking', 'another')
      store.takeBack()
      expect([store.meta('taking'), store.meta('files')]).toEqual(['another', 'mine, meanwhile'])
    } finally {
      job.close()
    }
  })
})
