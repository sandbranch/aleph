// A node written under one that another computer deleted for good (backlog
// #1956). The other computer didn't know of it, so its delete took only what
// it held; the node then lost its last place, and stood in no file. It goes to
// the Trash, filed in the Library, whichever computer finds it (`stranded.ts`).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { FAVORITES_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, bucketOf, hostTimeZone, present } from '@aleph/shared'
import { createBlock, updateBlock } from '../services/block-edits.js'
import { createPlacement, movePlacement } from '../services/placement-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { bringBack, takeAwayMade } from '../services/take-away.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import { deleteForGood } from '../services/trash-view.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { listIn } from './doc-read.js'
import { strandedIds } from './stranded.js'
import { importAsJob } from '../../../test-support/take-job.js'
import { exchange, loadsAsSaved, reopened, same, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { DAY, FILM, NOTE_TAG, OPTIONS, PERSON, PROJECT, SHARED, STATUS, placementOf } from '../../../test-support/writer-workspace.js'

/** Which of the two writes the files, a or b. */
const WRITERS = [
  ['the first writes the files', [true, false]],
  ['the second writes the files', [false, true]],
] as const

/** Whose clock runs later. */
const LATER = [
  ['the first edits later', 60_000, 0],
  ['the second edits later', 0, 60_000],
] as const

const ways = WRITERS.flatMap(([w, writes]) => LATER.map(([l, a, b]) => ({ name: `${w}, ${l}`, writes, a, b })))

const row = (d: Device, text: string, parent: string): string => createBlock(d.ctx, text, null, parent, positionAfterLast(d.ctx.db, parent)).block.id
const ids = (d: Device, sql: string, ...args: string[]): string[] =>
  d.ctx.db
    .prepare(sql)
    .pluck()
    .all(...args) as string[]
const parentsOf = (d: Device, id: string): string[] => ids(d, 'SELECT parent_id FROM placements WHERE block_id = ? ORDER BY parent_id', id)
const exists = (d: Device, id: string): boolean => ids(d, 'SELECT id FROM blocks WHERE id = ?', id).length > 0
/** Trashed itself (its own row), under one in the Trash (`held`), or neither. */
const trashOf = (d: Device, id: string): 'itself' | 'held' | null => {
  const at = d.ctx.db.prepare('SELECT root_id FROM trash WHERE block_id = ?').get(id) as { root_id: string | null } | undefined
  if (at === undefined) return null
  return at.root_id === null ? 'itself' : 'held'
}
const trashFile = (d: Device): string => renderTrash(d.ctx.db, renderWorkspace(d.ctx.db).written).text

function goneForGood(d: Device, id: string): void {
  trashBlock(d.ctx, id)
  deleteForGood(d.ctx, [id])
}

/** A parent and a child of its own on `d`, whose records and Home's list travel in buckets of their own. */
function apart(d: Device): { parent: string; child: string } {
  const bucket = (id: string) => bucketOf(id, d.doc.store.n)
  for (let tries = 0; tries < 20; tries++) {
    const parent = row(d, 'Packing list', HOME_BLOCK_ID)
    const child = row(d, 'Walking boots', parent)
    if (new Set([parent, child, HOME_BLOCK_ID].map(bucket)).size === 3) return { parent, child }
  }
  throw new Error('no parent and child landed in buckets of their own')
}

/** A take through the jobs process' record, its landing begun. */
function begun(d: Device): void {
  expect(importAsJob(d)).toBe(true)
  expect(d.doc.beginTakeApply()).toBe(true)
}

/** The landing run to its end, one id a step; `between` runs once before a step. */
function landed(d: Device, between?: (step: number) => void): void {
  for (let n = 0; !d.doc.takeStep(1, 0).done; n++) between?.(n)
  settled(d)
}

/** `run` with every write into the trash refused: a stop between the drop and the repair. */
function stoppedBeforeTheTrash(d: Device, run: () => void): void {
  d.ctx.db.exec("CREATE TEMP TRIGGER stop_here BEFORE INSERT ON main.trash BEGIN SELECT RAISE(ABORT, 'stopped here'); END")
  try {
    expect(run).toThrow('stopped here')
  } finally {
    d.ctx.db.exec('DROP TRIGGER stop_here')
  }
}

/** Both hold `child` in the Trash with `under` beneath it, in the Trash's file, and a load of the files gives each index. */
function expectInTheTrash(both: readonly [Device, Device], child: string, under: string): void {
  same(both[0], both[1], 'after the exchange')
  for (const d of both) {
    expect([trashOf(d, child), trashOf(d, under)]).toEqual(['itself', 'held'])
    expect(parentsOf(d, child)).toEqual([LIBRARY_BLOCK_ID])
    expect(parentsOf(d, under)).toEqual([child])
    expect(trashFile(d)).toContain(child)
    expect(trashFile(d)).toContain(under)
    expect(loadsAsSaved(d.ctx.db)).toEqual([])
    expect(strandedIds(d.doc.store)).toEqual([])
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

// Its own timeout: a case loads each computer's files into a fresh index, some of them twice (as #1935).
describe('a node under one deleted for good on another computer (#1956)', { timeout: 60_000 }, () => {
  it.each(ways)('made there: in the Trash with what is under it, and back on either computer ($name)', async ({ writes, a: laterA, b: laterB }) => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      a.clock.now += laterA
      b.clock.now += laterB
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      goneForGood(b, parent)
      settled(a)
      settled(b)
      exchange([a, b])
      for (const d of [a, b]) expect(exists(d, parent)).toBe(false)
      expectInTheTrash([a, b], child, under)

      // Restored on the computer that deleted the parent: both back, on both.
      b.clock.now += 120_000
      restoreBlock(b.ctx, child)
      settled(b)
      exchange([a, b])
      same(a, b, 'after the restore')
      for (const d of [a, b]) {
        expect([trashOf(d, child), trashOf(d, under)]).toEqual([null, null])
        expect(parentsOf(d, child)).toEqual([LIBRARY_BLOCK_ID])
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
    }, writes)
  })

  it.each(ways)('moved there: in the Trash, whole ($name)', async ({ writes, a: laterA, b: laterB }) => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      const child = row(a, 'Walking boots', HOME_BLOCK_ID)
      const under = row(a, 'Spare laces', child)
      settled(a)
      exchange([a, b])
      a.clock.now += laterA
      b.clock.now += laterB
      movePlacement(a.ctx, placementOf(a.ctx.db, child, HOME_BLOCK_ID), parent, 'a0')
      goneForGood(b, parent)
      settled(a)
      settled(b)
      exchange([a, b])
      for (const d of [a, b]) expect(exists(d, parent)).toBe(false)
      expectInTheTrash([a, b], child, under)
    }, writes)
  })

  it('a move whose text the other computer edited too keeps both texts in the Trash', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      const child = row(a, 'Boots', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      movePlacement(a.ctx, placementOf(a.ctx.db, child, HOME_BLOCK_ID), parent, 'a0')
      updateBlock(a.ctx, child, 'Walking boots', null)
      b.clock.now += 60_000
      updateBlock(b.ctx, child, 'Rubber boots', null)
      goneForGood(b, parent)
      settled(a)
      settled(b)
      exchange([a, b])
      same(a, b, 'after the exchange')
      for (const d of [a, b]) {
        expect(trashOf(d, child)).toBe('itself')
        for (const text of ['Walking boots', 'Rubber boots']) expect(trashFile(d)).toContain(text)
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
    })
  })

  it.each(ways)('a take in steps ends the same ($name)', async ({ writes, a: laterA, b: laterB }) => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      a.clock.now += laterA
      b.clock.now += laterB
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      goneForGood(b, parent)
      settled(a)
      settled(b)
      begun(a)
      const beside: string[] = []
      landed(a, (step) => {
        if (step !== 1) return
        // A row made while the take lands stays out of it.
        beside.push(row(a, 'Written meanwhile', HOME_BLOCK_ID))
        a.doc.changed()
      })
      expect(trashOf(a, child)).toBe('itself')
      exchange([a, b])
      expectInTheTrash([a, b], child, under)
      for (const d of [a, b]) expect(beside.map((id) => parentsOf(d, id))).toEqual([[HOME_BLOCK_ID]])
    }, writes)
  })

  it.each([
    ['in one pass', false],
    ['in steps', true],
  ])('a node the other computer moved out first stays where it went, %s', async (_how, steps) => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      const child = row(a, 'Walking boots', parent)
      settled(a)
      exchange([a, b])
      movePlacement(b.ctx, placementOf(b.ctx.db, child, parent), PROJECT, positionAfterLast(b.ctx.db, PROJECT))
      goneForGood(b, parent)
      settled(b)
      if (steps) {
        begun(a)
        landed(a)
      } else {
        a.doc.take()
        settled(a)
      }
      exchange([a, b])
      same(a, b, 'after the exchange')
      for (const d of [a, b]) {
        expect(parentsOf(d, child)).toEqual([PROJECT])
        expect(trashOf(d, child)).toBeNull()
      }
    })
  })

  it.each([
    ['one pass', false],
    ['steps', true],
  ])('a stop between the drop and the repair, in %s: the next open goes on', async (_how, steps) => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      settled(a)
      goneForGood(b, parent)
      settled(b)
      if (steps) begun(a)
      stoppedBeforeTheTrash(a, () => {
        if (steps) landed(a)
        else a.doc.take()
      })
      // The index took the delete, and nothing holds the node but the note of it.
      expect([exists(a, parent), parentsOf(a, child), trashOf(a, child)]).toEqual([false, [], null])
      expect(strandedIds(a.doc.store)).toEqual([child])

      reopened(a)
      // The poll takes it up: the landing from its start, or what the note names.
      expect(a.doc.pendingTake()).toBe(steps)
      if (a.doc.beginTakeApply()) landed(a)
      else a.doc.take()
      settled(a)
      expect(trashOf(a, child)).toBe('itself')
      exchange([a, b])
      expectInTheTrash([a, b], child, under)
    })
  })

  it('both computers make the repair at once, and end alike', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      goneForGood(b, parent)
      settled(a)
      settled(b)
      // Each takes the other's before either writes what it made of it.
      a.doc.take()
      b.doc.take()
      for (const d of [a, b]) expect(trashOf(d, child)).toBe('itself')
      settled(a)
      settled(b)
      exchange([a, b])
      expectInTheTrash([a, b], child, under)
    })
  })

  it('the computer that deleted it makes the repair when the other never comes back', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      settled(a)
      goneForGood(b, parent)
      settled(b)
      b.doc.take()
      settled(b)
      expect([trashOf(b, child), trashOf(b, under)]).toEqual(['itself', 'held'])
      expect(loadsAsSaved(b.ctx.db)).toEqual([])

      // Restored, it stays back: a later take doesn't send it to the Trash again.
      restoreBlock(b.ctx, child)
      settled(b)
      b.doc.take()
      settled(b)
      expect(trashOf(b, child)).toBeNull()
      expect(parentsOf(b, child)).toEqual([LIBRARY_BLOCK_ID])
    })
  })

  it('an entry whose parent is only not here yet is left to come', async () => {
    await withDevices((a, b) => {
      const n = a.doc.store.n
      const { parent, child } = apart(a)
      settled(a)
      // a's log as it stood before the parent's record came, its list with the child already there.
      const read = a.doc.folder.readLog(present(a.doc.folder.logs().at(-1)).path)
      const back = read.records.filter(([bucket]) => bucket === bucketOf(parent, n))
      a.doc.folder.removeLog(present(a.doc.folder.logs().at(-1)).path)
      a.doc.folder.append(
        read.records.filter(([bucket]) => bucket !== bucketOf(parent, n)),
        a.clock.now,
        hostTimeZone(),
        read.seed,
      )
      b.doc.take()
      settled(b)
      expect([exists(b, child), trashOf(b, child)]).toEqual([true, null])
      a.doc.folder.append(back, a.clock.now, hostTimeZone(), null)
      exchange([a, b])
      same(a, b, 'once it came')
      for (const d of [a, b]) expect([parentsOf(d, child), trashOf(d, child)]).toEqual([[parent], null])
    })
  })

  it('undone on the computer that made it, it stays in the Trash, and a redo brings it back in the Library', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      settled(a)
      goneForGood(b, parent)
      settled(b)
      exchange([a, b])
      expect(trashOf(b, child)).toBe('itself')

      takeAwayMade(a.ctx, child)
      settled(a)
      exchange([a, b])
      // What an undo finds in the Trash it leaves there (`takeAwayMade`).
      expectInTheTrash([a, b], child, under)

      bringBack(a.ctx, child)
      settled(a)
      exchange([a, b])
      same(a, b, 'after the redo')
      for (const d of [a, b]) {
        expect([trashOf(d, child), trashOf(d, under)]).toEqual([null, null])
        expect(parentsOf(d, child)).toEqual([LIBRARY_BLOCK_ID])
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
    })
  })

  it('leaves a node with another place, and one a field holds', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const cloned = row(a, 'Walking boots', parent)
      createPlacement(a.ctx, cloned, PROJECT, positionAfterLast(a.ctx.db, PROJECT), { isReference: true })
      createPlacement(a.ctx, PERSON, parent, 'zz', { isReference: true })
      createPlacement(a.ctx, SHARED, parent, 'zzz', { isReference: true })
      settled(a)
      goneForGood(b, parent)
      settled(b)
      exchange([a, b])
      same(a, b, 'after the exchange')
      for (const d of [a, b]) {
        for (const id of [cloned, PERSON, SHARED, FILM, STATUS, DAY]) expect([id, exists(d, id), trashOf(d, id)]).toEqual([id, true, null])
        expect(parentsOf(d, cloned)).toContain(PROJECT)
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
    })
  })

  it('a pin is no place: the node goes to the Trash as well', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const child = row(a, 'Walking boots', parent)
      createPlacement(a.ctx, child, FAVORITES_BLOCK_ID, 'zz', { isReference: true })
      settled(a)
      goneForGood(b, parent)
      settled(b)
      exchange([a, b])
      same(a, b, 'after the exchange')
      for (const d of [a, b]) {
        expect(trashOf(d, child)).toBe('itself')
        expect(parentsOf(d, child)).toContain(LIBRARY_BLOCK_ID)
        expect(trashFile(d)).toContain(child)
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
      }
    })
  })

  it.each([
    ['a tag, its Template made there', NOTE_TAG, NOTE_TAG, false],
    ['a tag with a Template already', NOTE_TAG, NOTE_TAG, true],
    ['a property, as an option', STATUS, OPTIONS, false],
  ])('a row written under %s: in the Trash with what is under it', async (_what, gone, into, had) => {
    await withDevices((a, b) => {
      if (had) {
        row(a, 'A first line', into)
        settled(a)
        exchange([a, b])
      }
      const child = row(a, 'Check the forecast', into)
      const under = row(a, 'And the tide', child)
      const [list] = parentsOf(a, child)
      settled(a)
      goneForGood(b, gone)
      settled(b)
      exchange([a, b])
      for (const d of [a, b]) for (const id of [gone, present(list)]) expect(exists(d, id)).toBe(false)
      expectInTheTrash([a, b], child, under)
    })
  })

  it('an empty row made there is gone, as any empty row', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const empty = row(a, '', parent)
      settled(a)
      goneForGood(b, parent)
      settled(b)
      exchange([a, b])
      same(a, b, 'after the exchange')
      for (const d of [a, b]) {
        expect(exists(d, empty)).toBe(false)
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
        expect(listIn(d.doc.store.doc(bucketOf(parent, d.doc.store.n)), parent)).toEqual([])
      }
    })
  })

  it('a node already in the Trash there stays in it, with its own time', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      const child = row(a, 'Walking boots', parent)
      const under = row(a, 'Spare laces', child)
      trashBlock(a.ctx, child)
      const at = Date.UTC(2026, 9, 1, 8)
      a.ctx.db.prepare('UPDATE trash SET trashed_at = ?').run(at)
      settled(a)
      goneForGood(b, parent)
      settled(b)
      exchange([a, b])
      expectInTheTrash([a, b], child, under)
      for (const d of [a, b]) expect(ids(d, 'SELECT trashed_at FROM trash WHERE block_id = ?', child)).toEqual([at])
    })
  })

  it('says in the log how many nodes it kept', async () => {
    await withDevices((a, b) => {
      const parent = row(a, 'Packing list', HOME_BLOCK_ID)
      settled(a)
      exchange([a, b])
      row(a, 'Walking boots', parent)
      row(a, 'A rain jacket', parent)
      settled(a)
      goneForGood(b, parent)
      settled(b)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      a.doc.take()
      expect(log.mock.calls.map((c) => String(c[0]))).toContain('[document] 2 nodes written under one another device deleted for good, now in the Trash')
    })
  })
})
