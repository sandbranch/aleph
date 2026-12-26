// A rebuild's drops reach the shared record, across two computers (backlog
// #2031). A rebuild builds a fresh index, which no trigger watched, so the
// session names for the record every block the index before it held that the
// new one lacks (`droppedBy`, `nameDropped`). Before, it named only what the
// old index listed in `org_unwritten`, so a heading deleted in another editor
// while Aleph was closed stayed in the record, in no file, no trash and no
// index, and a computer joining later took it in.
//
// In each case `a` writes the files and builds its index again from them,
// and `b` takes what that changed of the record.

import { describe, expect, it } from 'vitest'
import { createBlock } from '../services/block-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { idsIn } from '../local-state.js'
import { documentState } from './test-support.js'
import { exchange, indexHolds, rebuiltFrom, recordsOnly, same, savedTexts, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { removed } from '../../../test-support/reload-harness.js'
import { HOME } from '../../../test-support/writer-workspace.js'

/** `d`'s record holds no block `id` and lists it under no parent. */
function recordLacks(d: Device, id: string, label: string): void {
  const state = documentState(d.doc.store)
  expect(state.blocks[id], label).toBeUndefined()
  for (const list of Object.values(state.lists))
    expect(
      list.map((e) => e.b),
      label,
    ).not.toContain(id)
}

describe("a rebuild's drops reach the record, across two computers (#2031)", () => {
  it('a heading deleted from the files while Aleph was closed goes from both records and both indexes', async () => {
    await withDevices((a, b) => {
      const heading = createBlock(a.ctx, 'Call the plumber', null, HOME, positionAfterLast(a.ctx.db, HOME)).block.id
      settled(a)
      exchange([a, b])
      same(a, b, 'after the heading')
      rebuiltFrom(a, removed(heading)(savedTexts(a)))
      exchange([a, b])
      for (const d of [a, b]) {
        const label = d === a ? 'a' : 'b'
        expect(recordsOnly(d), label).toEqual([])
        expect(indexHolds(d, heading), `${label}: the heading`).toBe(false)
        recordLacks(d, heading, label)
      }
    })
  }, 120_000)

  it('a rebuild of the files as saved takes nothing out of the record', async () => {
    await withDevices((a, b) => {
      const before = Object.keys(documentState(a.doc.store).blocks).sort()
      rebuiltFrom(a, savedTexts(a))
      expect(Object.keys(documentState(a.doc.store).blocks).sort(), 'a').toEqual(before)
      exchange([a, b])
      expect(Object.keys(documentState(b.doc.store).blocks).sort(), 'b').toEqual(before)
      expect(recordsOnly(a), 'a').toEqual([])
      expect(recordsOnly(b), 'b').toEqual([])
    })
  }, 120_000)

  it('a row the other computer added, whose log this one has not taken, stays', async () => {
    await withDevices((a, b) => {
      const heading = createBlock(a.ctx, 'Call the plumber', null, HOME, positionAfterLast(a.ctx.db, HOME)).block.id
      settled(a)
      exchange([a, b])
      const row = createBlock(b.ctx, 'Buy oat milk', null, HOME, positionAfterLast(b.ctx.db, HOME)).block.id
      settled(b)
      rebuiltFrom(a, removed(heading)(savedTexts(a)))
      exchange([a, b])
      for (const d of [a, b]) {
        const label = d === a ? 'a' : 'b'
        expect(indexHolds(d, row), `${label}: the row`).toBe(true)
        expect(documentState(d.doc.store).blocks[row], `${label}: the row's record`).toBeDefined()
        expect(indexHolds(d, heading), `${label}: the heading`).toBe(false)
        recordLacks(d, heading, label)
      }
    })
  }, 120_000)

  it('a row taken from the other computer just before a crash stays (decision 4)', async () => {
    await withDevices((a, b) => {
      const heading = createBlock(a.ctx, 'Call the plumber', null, HOME, positionAfterLast(a.ctx.db, HOME)).block.id
      settled(a)
      exchange([a, b])
      // The files as `a` last wrote them: the row below never reaches them.
      const lastWrite = savedTexts(a)
      const row = createBlock(b.ctx, 'Buy oat milk', null, HOME, positionAfterLast(b.ctx.db, HOME)).block.id
      settled(b)
      a.doc.take()
      settled(a)
      expect(indexHolds(a, row), 'a takes the row').toBe(true)
      rebuiltFrom(a, removed(heading)(lastWrite), { written: idsIn(lastWrite.text) })
      exchange([a, b])
      expect(indexHolds(b, row), 'b: the row').toBe(true)
      for (const d of [a, b]) {
        const label = d === a ? 'a' : 'b'
        expect(documentState(d.doc.store).blocks[row], `${label}: the row's record`).toBeDefined()
        expect(indexHolds(d, heading), `${label}: the heading`).toBe(false)
        recordLacks(d, heading, label)
      }
    })
  }, 120_000)

  it('a computer that does not write the files keeps its own edit through a rebuild read into the index', async () => {
    await withDevices(
      (a, b) => {
        const row = createBlock(b.ctx, 'Buy oat milk', null, HOME, positionAfterLast(b.ctx.db, HOME)).block.id
        settled(b)
        // The drops named even so: the worst case, had the session's rule (`nameRebuilt`) been missing.
        rebuiltFrom(b, savedTexts(a), { intoIndex: true })
        exchange([a, b])
        for (const d of [a, b]) {
          const label = d === a ? 'a' : 'b'
          expect(indexHolds(d, row), `${label}: the row`).toBe(true)
          expect(documentState(d.doc.store).blocks[row], `${label}: the row's record`).toBeDefined()
        }
      },
      [true, false],
    )
  }, 120_000)
})
