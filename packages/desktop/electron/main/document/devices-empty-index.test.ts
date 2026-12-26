// The document read into an index that no files loaded (backlog #2073). A computer loads its files before its
// document opens, so its read finds every year, month and day the files and the trash file hold. A phone loads no
// files (M6, docs/plans/m6-phone-peer.md): its index is new, and the document's read is all it gets. After each
// step of the writer's cases, a device with a new index joins the writer's document, and its index reads as the
// writer's, table by table in the document's form, the trash among them. At each case's end it also reads as a
// load of the files the writer saves. The rows the trash holds and the Calendar's own blocks, which the document's
// form leaves out, are held apart.

import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, dayBlockId, hostTimeZone, monthBlockId, yearBlockId } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock } from '../services/block-edits.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import { trashBlock } from '../services/trash.js'
import { WorkspaceDocument } from './document.js'
import { importAsJob } from '../../../test-support/take-job.js'
import { differences, indexState } from './test-support.js'
import { exchange, loadsAsSaved, same, savedTexts, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { listRowsApart } from '../../../test-support/list-rows.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'

/**
 * The writer's cases that reach a state a load of the files builds otherwise, and the step from which they do
 * (`document.test.ts`'s `SEED_STOPS`): the index and the document hold what the files can't. Such a case is held
 * to a load of the files at each step before that one, and any other at its end.
 */
const LOAD_STOPS: ReadonlyArray<[caseStart: string, step: string]> = [
  ['after rows Aleph takes away for good', 'a row of one link'],
  ['after a trail kept', 'the Keep undone'],
  ['after a field bound by a typed row', 'the typed row bound to a new field'],
  ['after a Library row named by a value', 'brought back'],
]

/** The folder's `.aleph/` copies load apart from the files. */
const COPIES = /^settings (graph_node_positions|asset_widths|cover_positions|workspace_settings):/

/** Every row the trash holds, an entry's and a row held under one, with the entry that holds it. */
const trashRows = (db: Database): string[] =>
  (db.prepare('SELECT block_id, root_id FROM trash ORDER BY block_id').all() as Array<{ block_id: string; root_id: string | null }>).map(
    (r) => `${r.block_id} in ${r.root_id ?? 'the Trash'}`,
  )

/** The years, months and days that stand twice among their siblings: a date has one block. */
const datesTwice = (db: Database): string[] =>
  db
    .prepare(
      `WITH RECURSIVE cal(id, depth) AS (
         SELECT block_id, 1 FROM placements WHERE parent_id = ?
         UNION SELECT p.block_id, cal.depth + 1 FROM placements p JOIN cal ON p.parent_id = cal.id WHERE cal.depth < 3
       )
       SELECT p.parent_id || ' holds "' || b.content || '" ' || count(*) || ' times' FROM cal
         JOIN placements p ON p.block_id = cal.id JOIN blocks b ON b.id = cal.id
        GROUP BY p.parent_id, b.content HAVING count(*) > 1`,
    )
    .pluck()
    .all(DAYS_BLOCK_ID) as string[]

/** A device new to `mac`'s workspace whose index no files loaded: it joins the document and reads it whole. `fn` gets its index. */
function withNewIndex(mac: Device, name: string, fn: (db: Database) => void): void {
  const folder = mac.doc.folder.folder
  const dir = join(folder, '..', name)
  const db = openDatabase(dir)
  const doc = new WorkspaceDocument(db, { dir, folder, zone: hostTimeZone(), later: () => {}, now: () => mac.clock.now, writes: () => false })
  try {
    doc.open()
    doc.settle()
    expect(doc.joined, 'it joined the base and read every block').toBe('whole')
    fn(db)
  } finally {
    doc.close()
    db.close()
  }
}

/** An index a load of the files `mac` would save builds. `fn` gets it. */
function withLoadOfSaved(mac: Device, name: string, fn: (db: Database) => void): void {
  const texts = savedTexts(mac)
  const db = openDatabase(join(mac.doc.folder.folder, '..', name))
  try {
    loadWorkspace(db, texts.text, { zone: hostTimeZone(), trash: texts.trash })
    fn(db)
  } finally {
    db.close()
  }
}

/** `db` reads as a load of the files `mac` would save, the folder's `.aleph/` copies apart. */
function readsAsTheFiles(db: Database, mac: Device, name: string, label: string): void {
  withLoadOfSaved(mac, name, (loaded) => {
    expect(
      differences(indexState(db), indexState(loaded)).filter((l) => !COPIES.test(l)),
      `a load of the files, after ${label}`,
    ).toEqual([])
    expect(trashRows(db), `the rows the files’ trash holds, after ${label}`).toEqual(trashRows(loaded))
  })
}

describe('the document read into an index no files loaded (#2073)', () => {
  it.each(SCENARIOS)(
    'after the writer’s case %s, reads as the writer’s index and as a load of its files',
    async (name, run) => {
      const loadsOtherwise = LOAD_STOPS.find(([prefix]) => name.startsWith(prefix))?.[1]
      let asTheFiles = true
      let steps = 0
      await withDevices(
        (mac) => {
          /** A new index, `name`, joins `mac`'s document: `then` gets it once it is held to `mac`'s own. */
          const joined = (name: string, label: string, then: (db: Database) => void = () => {}): void => {
            withNewIndex(mac, name, (db) => {
              expect(differences(indexState(db), indexState(mac.ctx.db)), `the writer’s index, after ${label}`).toEqual([])
              expect(trashRows(db), `the rows the trash holds, after ${label}`).toEqual(trashRows(mac.ctx.db))
              expect(datesTwice(db), `a date made twice, after ${label}`).toEqual([])
              expect(listRowsApart(db, label)).toBe('')
              then(db)
            })
          }
          run(mac.ctx, (label) => {
            steps++
            mac.clock.now += 60_000
            settled(mac)
            if (label === loadsOtherwise) asTheFiles = false
            joined(`new-${String(steps)}`, label, (db) => {
              if (loadsOtherwise !== undefined && asTheFiles) readsAsTheFiles(db, mac, `load-${String(steps)}`, label)
            })
          })
          expect(steps).toBeGreaterThan(0)
          if (loadsOtherwise === undefined) {
            joined('new-end', 'the case', (db) => {
              readsAsTheFiles(db, mac, 'load-end', 'the case')
            })
          }
        },
        [true, false],
      )
    },
    60_000,
  )
})

// A computer's index holds the dates its files hold, and another computer can make a month and trash what it
// holds before this one takes either. The take then names a day the index holds no row of, by a trash row or by
// the list of a row in the Trash, while the month's own row waits for the year's list. A take in one go writes the
// trash before the lists; one that lands in steps writes the lists first, here an id a step, so each list and each
// trash row is a write of its own.
describe('a month another computer made, with a day in the Trash (#2073)', () => {
  /** `b` takes what waits through the record: the import apart, then an id a step. */
  function landedInSteps(b: Device): void {
    expect(importAsJob(b)).toBe(true)
    expect(b.doc.beginTakeApply()).toBe(true)
    let steps = 1
    while (!b.doc.takeStep(1, 0).done) steps++
    // The year, the month, a day and three rows, their lists and the two trash rows, each a step of its own.
    expect(steps).toBeGreaterThan(10)
    expect(b.doc.pendingTake()).toBe(false)
    settled(b)
  }

  it.each<[how: string, take: (b: Device) => void]>([
    ['taken in one go', () => {}],
    ['landed an id a step', landedInSteps],
  ])('%s: the day is in the Trash on the computer that takes it, its row held, and the month stands once', async (_how, take) => {
    await withDevices((a, b) => {
      const day = (d: number) => getOrCreateDate(a.ctx, 2027, 3, d).dayId
      createBlock(a.ctx, 'Order the flour', null, day(14), 'a0')
      const errand = createBlock(a.ctx, 'Return the tins', null, day(15), 'a0').block.id
      const held = createBlock(a.ctx, 'Sharpen the knives', null, day(16), 'a0').block.id
      trashBlock(a.ctx, errand)
      trashBlock(a.ctx, day(16))
      a.clock.now += 60_000
      settled(a)
      take(b)
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) {
        expect(trashRows(d.ctx.db)).toEqual(
          [`${dayBlockId(2027, 3, 16)} in the Trash`, `${errand} in the Trash`, `${held} in ${dayBlockId(2027, 3, 16)}`].sort(),
        )
        expect(datesTwice(d.ctx.db)).toEqual([])
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
      const parents = (id: string) => b.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(id)
      expect(parents(yearBlockId(2027))).toEqual([DAYS_BLOCK_ID])
      expect(parents(monthBlockId(2027, 3))).toEqual([yearBlockId(2027)])
      for (const d of [14, 15, 16]) expect(parents(dayBlockId(2027, 3, d)), `day ${String(d)}`).toEqual([monthBlockId(2027, 3)])
    })
  })
})
