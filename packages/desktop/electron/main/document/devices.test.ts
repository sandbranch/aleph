// Two devices over one folder (EA13b, docs/plans/ea13-devices-in-sync.md,
// Tests): each with its own index, document and app data, seeded from the
// same files. One writes and the other takes its log: the second's index
// reads as the first's, and its document writes nothing back. Both write
// apart and take each other's: their documents and indexes read the same.
// The crossings, made on purpose and inside the walk, end as the repairs a
// merge leaves say (`repairs.ts`): one place for a row moved two ways, and
// no row under itself. Each device's document reads as its own index after
// its writes, whatever its takes changed under its translator.
//
// The two devices run one reader (`DocumentReader`), and each side of a
// comparison is read through it, so a change to what the reader keeps, made
// alike on both, passes the walks (test audit MC5). What it keeps is held by
// reader-columns.test.ts, against the index's own columns and tables, and by
// the cases here that read what a take carried, with their answers written
// out: "a row's text edited on both" reads the later text, the copy beside it
// and the copy's note on each device, the moves read where each row ends,
// and the three cases of "a take through the record while this device
// writes" that keep another device's change read the note it wrote. With
// `note` taken out of the reader's `OWN` (Table 2.1, row 32 of
// docs/test-audit.md), every walk here passed, and those three failed (ME5).

import { listRowsApart } from '../../../test-support/list-rows.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DAYS_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, dayBlockId, hostTimeZone, monthBlockId, yearBlockId, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { blobId, recordOrgFiles } from '../org-file-state.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { TEMPLATE_KIND } from '@aleph/org'
import { keepTrail } from '../services/trail-keep.js'
import { addTag, deleteTag, renameTag } from '../services/tag-edits.js'
import { createBlock, setBlockNote, setTaskState, updateBlock } from '../services/block-edits.js'
import { addTagProperty } from '../services/tag-schema.js'
import { ensureTagContainer } from '../services/tag-blocks.js'
import { addPropertyValue, getBlockProperties } from '../services/block-properties.js'
import { hideBlockField } from '../services/value-removal.js'
import { createPropertyDefinition, updatePropertyDefinition } from '../services/property-definitions.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import type { Ctx } from '../services/context.js'
import { createPlacement, movePlacement } from '../services/placement-edits.js'
import { deleteRendering } from '../services/delete-rendering.js'
import { trashBlock } from '../services/trash.js'
import { deleteForGood } from '../services/trash-view.js'
import { setTagChildTag } from '../services/tag-children.js'
import { setTagColor } from '../services/tag-colors.js'
import { setTagTask } from '../services/tag-tasks.js'
import { keepOtherDeviceText } from '../services/text-copy.js'
import { positionAfterLast } from '../services/positions.js'
import {
  DAY_ROW,
  DIRECTOR,
  DONE,
  FILM,
  MENTION,
  NOTE_TAG,
  PERSON,
  PROJECT,
  SHARED,
  STATUS,
  STEP,
  TAGS,
  TASK,
  TODO,
  WRITE,
  placementOf,
  seeded,
  walkOps,
} from '../../../test-support/writer-workspace.js'
import { WorkspaceDocument } from './document.js'
import { runTakeImport } from './take-import.js'
import { differences, documentState, indexState, layoutOps, type State } from './test-support.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

/** `id` moved from under `from` to the end of `to` on `d`, a minute after its last write. */
function move(d: Device, id: string, from: string, to: string): void {
  d.clock.now += 60_000
  movePlacement(d.ctx, placementOf(d.ctx.db, id, from), to, positionAfterLast(d.ctx.db, to))
  settled(d)
}

/** The parents `id` stands under outside the Library, in id order. */
const parentsOf = (d: Device, id: string): string[] =>
  d.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id != ? ORDER BY parent_id').pluck().all(id, LIBRARY_BLOCK_ID) as string[]

/** The same parents in the order they were placed: what a seeded pick chooses from, since ids order by random bits. */
const parentsMade = (d: Device, id: string): string[] =>
  d.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id != ? ORDER BY rowid').pluck().all(id, LIBRARY_BLOCK_ID) as string[]

/** The blocks that stand under themselves: none reaches a root, and the files would never end. */
function cycles(db: Ctx['db']): string[] {
  return db
    .prepare(
      `WITH RECURSIVE up(start, id) AS (
         SELECT block_id, parent_id FROM placements WHERE parent_id IS NOT NULL
         UNION SELECT up.start, p.parent_id FROM up JOIN placements p ON p.block_id = up.id WHERE p.parent_id IS NOT NULL)
       SELECT DISTINCT start FROM up WHERE start = id ORDER BY start`,
    )
    .pluck()
    .all() as string[]
}

/** Each takes the other's, and what that writes back, until neither writes (four passes at most). */
function takeEachOther(both: readonly Device[]): void {
  for (let pass = 0; pass < 4; pass++) {
    let wrote = false
    for (const d of both) {
      d.doc.take()
      d.doc.settle()
      d.doc.saved()
    }
    for (const d of both) if (d.doc.take() !== null) wrote = true
    for (const d of both) d.doc.settle()
    if (!wrote) break
  }
}

/** After a round: each document reads as its own index, the two documents and the two indexes read alike, and no row stands under itself. */
function roundHolds(a: Device, b: Device, label: string): void {
  for (const d of [a, b]) expect(differences(documentState(d.doc.store), indexState(d.ctx.db)), `${label}, ${d === a ? 'a' : 'b'}'s own`).toEqual([])
  expect(differences(documentState(b.doc.store), documentState(a.doc.store)), label).toEqual([])
  expect(differences(indexState(b.ctx.db), indexState(a.ctx.db)), label).toEqual([])
  expect(cycles(a.ctx.db), label).toEqual([])
}

/**
 * A crossing made on purpose from a state both devices share: one row moved
 * two ways, the same row moved under one parent on both, one row's text
 * edited on both, or two rows each put under the other. A move the app would
 * refuse (a row under its own) is refused here too.
 */
function crossing(a: Device, b: Device, live: () => string[], random: () => number): void {
  const pick = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(random() * xs.length)]
  const tryMove = (d: Device, id: string, from: string, to: string) => {
    d.clock.now += Math.floor(random() * 3) * 60_000
    try {
      movePlacement(d.ctx, placementOf(d.ctx.db, id, from), to, positionAfterLast(d.ctx.db, to))
    } catch {
      // Refused.
    }
    settled(d)
  }
  const rows = live()
  const x = pick(rows)
  const from = x === undefined ? undefined : pick(parentsMade(a, x))
  if (x === undefined || from === undefined) return
  const kind = random()
  if (kind < 0.3) {
    tryMove(a, x, from, present(pick([HOME_BLOCK_ID, ...rows])))
    tryMove(b, x, from, present(pick([HOME_BLOCK_ID, ...rows])))
  } else if (kind < 0.45) {
    const to = present(pick([HOME_BLOCK_ID, ...rows]))
    tryMove(a, x, from, to)
    tryMove(b, x, from, to)
  } else if (kind < 0.7) {
    for (const d of [a, b]) {
      updateBlock(d.ctx, x, `Crossed on ${d === a ? 'a' : 'b'} ${Math.floor(random() * 1000)}`, null)
      settled(d)
    }
  } else {
    const y = present(pick(rows))
    const yFrom = pick(parentsMade(a, y))
    if (y === x || yFrom === undefined) return
    tryMove(a, x, from, y)
    tryMove(b, y, yFrom, x)
  }
}


describe('the crossings (EA13b, §5)', () => {
  it('a row moved two ways keeps the later move', async () => {
    await withDevices((a, b) => {
      move(a, MENTION, HOME_BLOCK_ID, PERSON)
      b.clock.now = a.clock.now
      move(b, MENTION, HOME_BLOCK_ID, FILM)
      exchange([a, b])
      for (const d of [a, b]) expect(parentsOf(d, MENTION)).toEqual([FILM])
      same(a, b, 'after')
    })
  })

  it('a row moved twice on one device and once on the other keeps the later move', async () => {
    await withDevices((a, b) => {
      move(a, MENTION, HOME_BLOCK_ID, PERSON)
      move(a, MENTION, PERSON, WRITE)
      b.clock.now = a.clock.now - 120_000
      move(b, MENTION, HOME_BLOCK_ID, FILM)
      exchange([a, b])
      for (const d of [a, b]) expect(parentsOf(d, MENTION)).toEqual([WRITE])
      same(a, b, 'after')
    })
  })

  it('a row moved under the same parent on both stands there once', async () => {
    await withDevices((a, b) => {
      move(a, STEP, PROJECT, HOME_BLOCK_ID)
      move(b, STEP, PROJECT, HOME_BLOCK_ID)
      exchange([a, b])
      for (const d of [a, b]) expect(parentsOf(d, STEP)).toEqual([HOME_BLOCK_ID])
      const entries = present(documentState(a.doc.store).lists[HOME_BLOCK_ID]).filter(e => e.b === STEP)
      expect(entries).toHaveLength(1)
      same(a, b, 'after')
    })
  })

  it('two rows each put under the other: the later move goes back where it came from', async () => {
    await withDevices((a, b) => {
      move(a, PERSON, HOME_BLOCK_ID, FILM)
      b.clock.now = a.clock.now
      move(b, FILM, HOME_BLOCK_ID, PERSON)
      exchange([a, b])
      for (const d of [a, b]) {
        expect(cycles(d.ctx.db)).toEqual([])
        expect(parentsOf(d, PERSON)).toEqual([FILM])
        expect(parentsOf(d, FILM)).toEqual([HOME_BLOCK_ID])
      }
      same(a, b, 'after')
    })
  })

  describe("a row's text edited on both", () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    /** `id`'s text set on `d` at `minute` past noon. */
    const edit = (d: Device, id: string, text: string, minute: number) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.UTC(2026, 10, 5, 12, minute))
      d.clock.now = Date.now()
      updateBlock(d.ctx, id, text, null)
      settled(d)
      vi.useRealTimers()
    }
    const contentOf = (d: Device, id: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
    /** The row placed right after `id` under `parent`, and its first child's text. */
    const after = (d: Device, id: string, parent: string) => {
      const rows = d.ctx.db.prepare('SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position').pluck().all(parent) as string[]
      const next = present(rows[rows.indexOf(id) + 1])
      const note = d.ctx.db.prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').pluck().get(next)
      return { text: contentOf(d, next), note }
    }

    for (const [later, earlier] of [['b', 'a'], ['a', 'b']] as const) {
      it(`keeps the later, on ${later}, and the other beside it as a copy`, async () => {
        await withDevices((a, b) => {
          const by = { a, b }
          edit(by[earlier], PERSON, `Ana, edited on ${earlier}`, 5)
          edit(by[later], PERSON, `Ana, edited on ${later}`, 9)
          exchange([a, b])
          for (const d of [a, b]) {
            expect(contentOf(d, PERSON)).toBe(`Ana, edited on ${later}`)
            const copy = after(d, PERSON, HOME_BLOCK_ID)
            expect(copy.text).toBe(`Ana, edited on ${earlier}`)
            expect(copy.note).toMatch(/^Changed on .+ at \d\d:\d\d\. The node above keeps the edit from .+\.$/u)
          }
          same(a, b, 'after')
        })
      })
    }

    it('typing not yet saved stands, and the other device’s text goes beside it, named', async () => {
      await withDevices((a, b) => {
        // Both devices share a name here: a's is told apart for the note.
        a.doc.folder.writeDevice({ name: 'The other laptop', kind: 'desktop' })
        edit(a, PERSON, 'Ana, from the other laptop', 7)
        b.doc.take()
        expect(b.doc.textFrom(PERSON)).toEqual({ by: 'The other laptop', at: Date.UTC(2026, 10, 5, 12, 7) })
        // b's window held typing in the row: it asks for the copy, then its save lands.
        const ctx: Ctx = { ...b.ctx, devices: { name: 'This laptop', textFrom: id => b.doc.textFrom(id), list: () => ({ thisComputer: 'This Mac', devices: [] }) } }
        keepOtherDeviceText(ctx, PERSON, contentOf(b, PERSON))
        updateBlock(b.ctx, PERSON, 'Ana, typed here', null)
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) {
          expect(contentOf(d, PERSON)).toBe('Ana, typed here')
          const copy = after(d, PERSON, HOME_BLOCK_ID)
          expect(copy.text).toBe('Ana, from the other laptop')
          expect(copy.note).toMatch(/^Changed on The other laptop at \d\d:\d\d\. The node above keeps the edit from This laptop\.$/u)
        }
        same(a, b, 'after')
      })
    })

        it('an edit made after taking the other device’s keeps no copy', async () => {
      await withDevices((a, b) => {
        edit(a, PERSON, 'Ana, first', 5)
        exchange([a, b])
        edit(b, PERSON, 'Ana, then', 6)
        exchange([a, b])
        for (const d of [a, b]) {
          expect(contentOf(d, PERSON)).toBe('Ana, then')
          expect(after(d, PERSON, HOME_BLOCK_ID).text).not.toMatch(/^Ana/u)
        }
        same(a, b, 'after')
      })
    })
  })

  it('a day another device places beside an empty day takes a key of its own, in date order', async () => {
    await withDevices((a, b) => {
      const dated = (d: Device, day: number, row: boolean) => {
        const { dayId } = getOrCreateDate(d.ctx, 2026, 10, day)
        if (row) createBlock(d.ctx, `On the ${day}th`, null, dayId, positionAfterLast(d.ctx.db, dayId))
        settled(d)
        return dayId
      }
      dated(a, 1, true)
      exchange([a, b])
      // An empty day, which the files and the document leave out, on b alone.
      const empty = dated(b, 3, false)
      dated(a, 5, true)
      exchange([a, b])
      const month = b.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(empty) as string
      const days = () =>
        b.ctx.db.prepare('SELECT b.content, p.position FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').all(month) as Array<{
          content: string
          position: string
        }>
      expect(new Set(days().map(d => d.position)).size).toBe(days().length)
      expect(days().map(d => d.content.slice(0, 10))).toEqual(['2026-10-01', '2026-10-03', '2026-10-05'])
      // A day made between them finds its place.
      dated(b, 4, true)
      expect(days().map(d => d.content.slice(0, 10))).toEqual(['2026-10-01', '2026-10-03', '2026-10-04', '2026-10-05'])
      exchange([a, b])
      same(a, b, 'after')
    })
  })

  it('a clone placed where its row came from, then moved, keeps both places', async () => {
    await withDevices((a, b) => {
      move(a, MENTION, HOME_BLOCK_ID, PERSON)
      createPlacement(a.ctx, MENTION, HOME_BLOCK_ID, positionAfterLast(a.ctx.db, HOME_BLOCK_ID))
      settled(a)
      move(a, MENTION, HOME_BLOCK_ID, FILM)
      exchange([a, b])
      for (const d of [a, b]) expect(parentsOf(d, MENTION)).toEqual([FILM, PERSON].sort())
      same(a, b, 'after')
    })
  })

  // EA13d's probe, 2026-11-18: the document left the emptied year out of
  // the Calendar's list, and the take took the year's place away, so the
  // year went and the new month stood under nothing.
  for (const writer of ['a', 'b'] as const) {
    it(`a year emptied on one as the other gave it a day with a row keeps its place, ${writer} writing the files`, async () => {
      await withDevices(
        (a, b) => {
          const { dayId } = getOrCreateDate(a.ctx, 2026, 10, 1)
          const row = createBlock(a.ctx, 'A row on the first of October', null, dayId, 'd00001').block.id
          settled(a)
          move(b, DAY_ROW, dayBlockId(2026, 9, 30), HOME_BLOCK_ID)
          exchange([a, b])
          for (const d of [a, b]) {
            expect(parentsOf(d, yearBlockId(2026)), d === a ? 'a' : 'b').toEqual([DAYS_BLOCK_ID])
            expect(parentsOf(d, monthBlockId(2026, 10))).toEqual([yearBlockId(2026)])
            expect(parentsOf(d, row)).toEqual([dayId])
          }
          same(a, b, 'after')
          expect(loadsAsSaved(writer === 'a' ? a.ctx.db : b.ctx.db)).toEqual([])
        },
        writer === 'a' ? [true, false] : [false, true],
      )
    })
  }

  // The take dropped the definition while the other computer's row held its
  // value, and stopped at the foreign key (2026-11-30). A load of the files
  // reads such a value as a field of its own, by the name it had.
  it.each([
    [true, true],
    [true, false],
    [false, true],
  ] as const)('a value given on one computer as the other deletes its field for good: both keep it, as a field of its own (writer roles %s, %s)', async (wa, wb) => {
    await withDevices(
      (a, b) => {
        const rating = createPropertyDefinition(b.ctx, 'rating', 'free', false).id
        settled(b)
        exchange([a, b])
        a.clock.now += 60_000
        addPropertyValue(a.ctx, { id: 'held', blockId: PERSON, propertyId: rating }, 'A shared node', SHARED)
        settled(a)
        trashBlock(b.ctx, rating)
        settled(b)
        deleteForGood(b.ctx, [rating])
        settled(b)
        exchange([a, b])
        same(a, b, 'after')
        for (const d of [a, b]) {
          const label = d === a ? 'a' : 'b'
          const rows = d.ctx.db.prepare("SELECT id, property_id FROM block_properties WHERE block_id = ? AND key = 'rating'").all(PERSON) as Array<{ id: string; property_id: string | null }>
          expect(rows.map(r => r.property_id), label).toEqual([null])
          expect(d.ctx.db.prepare('SELECT ref_block_id FROM block_property_values WHERE property_id = ?').pluck().all(present(rows[0]).id), label).toEqual([SHARED])
          expect(d.ctx.db.pragma('foreign_key_check'), label).toEqual([])
          expect(documentState(d.doc.store).settings['property_definitions']?.[rating], label).toBeUndefined()
        }
      },
      [wa, wb],
    )
  }, 300_000)
})

/** Whether `name` is a live tag block under Tags: each one. */
const tagBlocksOf = (d: Device, name: string): string[] =>
  d.ctx.db
    .prepare('SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.content = ? AND b.id NOT IN (SELECT block_id FROM trash)')
    .pluck()
    .all(TAGS, name) as string[]

/** The live copies of `source` standing under `carrier`. */
const copiesOf = (d: Device, carrier: string, source: string): string[] =>
  d.ctx.db
    .prepare(
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.template_source_id = ? AND b.id NOT IN (SELECT block_id FROM trash)',
    )
    .pluck()
    .all(carrier, source) as string[]

/** A row "Summary" in #task's Template, made on `d`; its id. */
function templateRow(d: Device): string {
  const template = ensureTagContainer(d.ctx, TASK, TEMPLATE_KIND, d.clock.now)
  const id = createBlock(d.ctx, 'Summary', null, template, positionAfterLast(d.ctx.db, template)).block.id
  settled(d)
  return id
}

function tag(d: Device, id: string, name: string): void {
  addTag(d.ctx, id, name)
  settled(d)
}

describe('the upkeep a merge needs, on the computer that writes the files (EA13b, §5)', () => {
  for (const [rowOn, tagOn] of [
    ['a', 'b'],
    ['b', 'a'],
  ] as const) {
    it(`a Template row made on ${rowOn} reaches a block tagged on ${tagOn}`, async () => {
      await withDevices(
        (a, b) => {
          const by = { a, b }
          const row = templateRow(by[rowOn])
          tag(by[tagOn], PERSON, 'task')
          exchange([a, b])
          for (const d of [a, b]) {
            expect(copiesOf(d, PERSON, row)).toHaveLength(1)
            expect(copiesOf(d, WRITE, row)).toHaveLength(1)
          }
          same(a, b, 'after')
        },
        [true, false],
      )
    })
  }

  for (const writer of ['a', 'b'] as const) {
    it(`a Template row trashed on a leaves no copy on a block tagged on b, ${writer} writing the files`, async () => {
      await withDevices(
        (a, b) => {
          const row = templateRow(a)
          exchange([a, b])
          const template = a.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(row) as string
          deleteRendering(a.ctx, placementOf(a.ctx.db, row, template))
          settled(a)
          tag(b, PERSON, 'task')
          exchange([a, b])
          for (const d of [a, b]) {
            expect(copiesOf(d, PERSON, row)).toEqual([])
            expect(copiesOf(d, WRITE, row)).toEqual([])
          }
          same(a, b, 'after')
        },
        writer === 'a' ? [true, false] : [false, true],
      )
    })
  }

  it('a copy removed on one computer stays removed once the other takes it', async () => {
    await withDevices(
      (a, b) => {
        const row = templateRow(a)
        exchange([a, b])
        const [copy] = copiesOf(b, WRITE, row)
        deleteRendering(b.ctx, placementOf(b.ctx.db, present(copy), WRITE))
        updateBlock(b.ctx, WRITE, 'TODO Write the thing, again', null)
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) expect(copiesOf(d, WRITE, row)).toEqual([])
        same(a, b, 'after')
      },
      [true, false],
    )
  })

  it('a tag made on both is one, with what each gave it', async () => {
    await withDevices(
      (a, b) => {
        tag(a, PERSON, 'idea')
        addTagProperty(a.ctx, 'idea', DIRECTOR)
        settled(a)
        tag(b, FILM, 'idea')
        addTagProperty(b.ctx, 'idea', STATUS)
        const theirs = present(tagBlocksOf(b, 'idea')[0])
        updateBlock(b.ctx, MENTION, `Lunch about [[id:${theirs}][idea]]`, null)
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) {
          const tags = tagBlocksOf(d, 'idea')
          expect(tags).toHaveLength(1)
          const kept = present(tags[0])
          for (const id of [PERSON, FILM]) expect(d.ctx.db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(id)).toContain('idea')
          const fields = d.ctx.db.prepare('SELECT property_id FROM tag_properties WHERE tag = ? ORDER BY property_id').pluck().all('idea')
          expect(fields).toEqual([STATUS, DIRECTOR].sort())
          const bound = d.ctx.db
            .prepare(
              `SELECT p.block_id FROM placements p JOIN blocks f ON f.id = p.parent_id JOIN placements fp ON fp.block_id = f.id
                WHERE fp.parent_id = ? AND f.kind = 'fields' ORDER BY p.block_id`,
            )
            .pluck()
            .all(kept)
          expect(bound).toEqual([STATUS, DIRECTOR].sort())
          const text = d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(MENTION) as string
          expect(kept === theirs || text.includes(`[[id:${kept}]`), 'the mention names the kept tag').toBe(true)
        }
        same(a, b, 'after')
      },
      [true, false],
    )
  })

  for (const writer of ['a', 'b'] as const) {
    it(`a tag renamed on one to a name the other gave a new tag is one, ${writer} writing the files`, async () => {
      await withDevices(
        (a, b) => {
          tag(b, FILM, 'notion')
          addTagProperty(b.ctx, 'notion', STATUS)
          settled(b)
          exchange([a, b])
          tag(a, PERSON, 'idea')
          addTagProperty(a.ctx, 'idea', DIRECTOR)
          settled(a)
          renameTag(b.ctx, 'notion', 'idea')
          settled(b)
          exchange([a, b])
          for (const d of [a, b]) {
            expect(tagBlocksOf(d, 'idea')).toHaveLength(1)
            for (const id of [PERSON, FILM]) expect(d.ctx.db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(id)).toContain('idea')
            expect(d.ctx.db.prepare('SELECT property_id FROM tag_properties WHERE tag = ? ORDER BY property_id').pluck().all('idea')).toEqual([STATUS, DIRECTOR].sort())
          }
          same(a, b, 'after')
        },
        writer === 'a' ? [true, false] : [false, true],
      )
    })
  }

  for (const [binds, writer] of [['a', 'a'], ['a', 'b'], ['b', 'a'], ['b', 'b']] as const) {
    it(`a field bound on ${binds} to a tag the other put in the trash binds nothing, ${writer} writing the files`, async () => {
      await withDevices(
        (a, b) => {
          const by = { a, b }
          const other = binds === 'a' ? b : a
          tag(a, PERSON, 'idea')
          settled(a)
          exchange([a, b])
          addTagProperty(by[binds].ctx, 'idea', DIRECTOR)
          settled(by[binds])
          deleteTag(other.ctx, 'idea')
          settled(other)
          exchange([a, b])
          for (const d of [a, b]) {
            expect(d.ctx.db.prepare('SELECT property_id FROM tag_properties WHERE tag = ?').pluck().all('idea')).toEqual([])
          }
          same(a, b, 'after')
          // The files the writer saves load back as its index.
          expect(loadsAsSaved(by[writer].ctx.db)).toEqual([])
        },
        writer === 'a' ? [true, false] : [false, true],
      )
    })
  }

  it('a task ticked on one while the other set its field: the box and the field agree', async () => {
    await withDevices(
      (a, b) => {
        // On a, #task's box sets its status, and the task is ticked.
        setTagTask(a.ctx, TASK, { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO })
        setTaskState(a.ctx, WRITE, 'done')
        settled(a)
        // On b, which has no such setting yet, the status is set by hand,
        // after edits enough to the row that its write wins the merge.
        for (const note of ['One', 'Two', 'Three']) {
          setBlockNote(b.ctx, WRITE, note)
          settled(b)
        }
        const status = present(getBlockProperties(b.ctx, WRITE).find(p => p.propertyId === STATUS))
        addPropertyValue(b.ctx, status, 'Todo', TODO)
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) {
          expect(d.ctx.db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(WRITE)).toBe('done')
          const word = d.ctx.db
            .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?')
            .pluck()
            .all(WRITE, STATUS)
          expect(word).toEqual([DONE])
        }
        same(a, b, 'after')
      },
      [true, false],
    )
  })

  it('a clone that lost a place on one and gained one on the other is filed in the Library, as in two places', async () => {
    await withDevices(
      (a, b) => {
        const filed = (d: Device) => d.ctx.db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(MENTION, LIBRARY_BLOCK_ID) === 1
        createPlacement(a.ctx, MENTION, PERSON, positionAfterLast(a.ctx.db, PERSON))
        settled(a)
        exchange([a, b])
        expect(filed(a)).toBe(true)
        // On a, back to one place, and out of the Library; on b, a third.
        deleteRendering(a.ctx, placementOf(a.ctx.db, MENTION, PERSON))
        settled(a)
        expect(filed(a)).toBe(false)
        createPlacement(b.ctx, MENTION, FILM, positionAfterLast(b.ctx.db, FILM))
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) {
          expect(parentsOf(d, MENTION)).toEqual([HOME_BLOCK_ID, FILM].sort())
          expect(filed(d)).toBe(true)
        }
        same(a, b, 'after')
      },
      [true, false],
    )
  })

  it('a field hidden on one as the other gave it a value shows the value', async () => {
    await withDevices(
      (a, b) => {
        hideBlockField(a.ctx, WRITE, STATUS)
        settled(a)
        // On b, edits enough to the row that its fields win the merge.
        for (const note of ['One', 'Two', 'Three']) {
          setBlockNote(b.ctx, WRITE, note)
          settled(b)
        }
        const status = present(getBlockProperties(b.ctx, WRITE).find(p => p.propertyId === STATUS))
        addPropertyValue(b.ctx, status, 'Done', DONE)
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) {
          const values = d.ctx.db
            .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?')
            .pluck()
            .all(WRITE, STATUS)
          expect(values).toContain(DONE)
          expect(d.ctx.db.prepare('SELECT 1 FROM block_hidden_fields WHERE block_id = ? AND property_id = ?').get(WRITE, STATUS)).toBeUndefined()
        }
        same(a, b, 'after')
      },
      [true, false],
    )
  })

  it('a computer that takes the role settles the merges it took before', async () => {
    await withDevices(
      (a, b) => {
        const row = templateRow(a)
        tag(b, PERSON, 'task')
        exchange([a, b])
        for (const d of [a, b]) expect(copiesOf(d, PERSON, row)).toEqual([])
        b.role.writes = true
        expect(b.doc.settleOwed()).toBe(true)
        settled(b)
        exchange([a, b])
        for (const d of [a, b]) expect(copiesOf(d, PERSON, row)).toHaveLength(1)
        expect(b.doc.settleOwed()).toBe(false)
        same(a, b, 'after')
      },
      [false, false],
    )
  })
})

// More walks, longer: `DEVICES_SEEDS=5 DEVICES_STEPS=2000`; `DEVICES_LOAD=1` loads
// the writer's files at each round of the walk apart and of the join's walk.
const SEEDS = Number(process.env['DEVICES_SEEDS'] ?? 1)
const STEPS = Number(process.env['DEVICES_STEPS'] ?? 300)
/** Whether the walk loads the writer's saved files at each round and holds the load to its index. */
const LOAD_EACH_ROUND = process.env['DEVICES_LOAD'] === '1'
/** Steps between the second device's takes. */
const EVERY = 3
/** Steps each device writes apart before they take each other's. */
const APART = 5

describe('another device (EA13b)', () => {
  it.each(Array.from({ length: SEEDS }, (_, i) => i))("takes another device's writes from its log (seed %i)", async seed => {
    await withDevices(async (a, b) => {
      const walk = walkOps(a.ctx, seeded(0xde5 + seed), { calendar: false })
      const { at, pick } = walk
      const ops = [...walk.ops, ...layoutOps(a.ctx, walk)]
      for (at.n = 0; at.n < STEPS; at.n++) {
        if (at.n % 50 === 0) await new Promise(resolve => setImmediate(resolve))
        try {
          pick(ops)()
        } catch {
          // A refused operation changes nothing.
        }
        a.doc.changed()
        a.doc.settle()
        a.doc.saved()
        if (at.n % EVERY !== EVERY - 1) continue
        b.doc.take()
        b.doc.settle()
        expect(differences(indexState(b.ctx.db), indexState(a.ctx.db)), `step ${at.n}`).toEqual([])
        expect(differences(documentState(b.doc.store), documentState(a.doc.store)), `step ${at.n}`).toEqual([])
        expect(b.doc.store.takeOutbox().map(([bucket]) => bucket), `step ${at.n}: written back`).toEqual([])
      }
    })
  }, 300_000)

  it.each(Array.from({ length: SEEDS }, (_, i) => i))("write apart and take each other's, and read the same (seed %i)", async seed => {
    await withDevices(async (a, b) => {
      const walks = [walkOps(a.ctx, seeded(0xa5a + seed), { calendar: false }), walkOps(b.ctx, seeded(0xb5b + seed), { calendar: false })]
      for (const [i, d] of [a, b].entries()) present(walks[i]).ops.push(...layoutOps(d.ctx, present(walks[i])))
      const crossings = seeded(0xc55 + seed)
      const both = [a, b]
      for (let round = 0; round * APART < STEPS; round++) {
        await new Promise(resolve => setImmediate(resolve))
        // Every other round, a crossing from the state they share.
        if (round % 2 === 0) crossing(a, b, present(walks[0]).live, crossings)
        // Each writes apart.
        for (const [i, d] of both.entries()) {
          const { ops, at, pick } = present(walks[i])
          for (let k = 0; k < APART; k++, at.n++) {
            try {
              pick(ops)()
            } catch {
              // Refused.
            }
            d.doc.changed()
            d.doc.settle()
          }
          // Each holds its own document: what a take wrote under the translator reads as the index does.
          expect(differences(documentState(d.doc.store), indexState(d.ctx.db)), `round ${round}, ${d === a ? 'a' : 'b'}'s own`).toEqual([])
          d.doc.saved()
        }
        // Then each takes the other's, and what that writes back, until neither writes.
        takeEachOther(both)
        const label = `round ${round}`
        roundHolds(a, b, label)
        // The files the writer saves load back as its index (EA13d's probe),
        // by hand with `DEVICES_LOAD=1` until the kinds it finds are closed.
        expect(LOAD_EACH_ROUND ? loadsAsSaved(a.ctx.db) : [], `${label}, a load of a's files`).toEqual([])
      }
    }, [true, false])
  }, 300_000)

  // A field's value is its node's heading in its holder's Properties outline,
  // with its times (docs/plans/fields-as-rows.md): the device that takes it
  // takes them from the document, whatever its id holds, and an edit's too.
  it("takes a field's value with its times, as its heading in the files holds them", async () => {
    await withDevices(async (a, b) => {
      const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000
      const made = Date.UTC(2026, 10, 3, 9, 17, 25)
      const typed = createBlock(a.ctx, 'Shot on film', null, null, 'a0', { at: made }).block.id
      const old = createBlock(a.ctx, 'Shot in one take', null, null, 'a0', { id: 'ab100000-0000-4000-a000-000000000001', at: made }).block.id
      const field = () => getBlockProperties(a.ctx, WRITE).find(p => p.propertyId === DIRECTOR) ?? { id: 'w', blockId: WRITE, propertyId: DIRECTOR }
      addPropertyValue(a.ctx, field(), 'Shot on film', typed)
      addPropertyValue(a.ctx, field(), 'Shot in one take', old)
      settled(a)
      b.doc.take()
      b.doc.settle()
      const times = (id: string) => b.ctx.db.prepare('SELECT created_at, updated_at FROM blocks WHERE id = ?').get(id)
      expect(times(typed)).toEqual({ created_at: minute(made), updated_at: minute(made) })
      expect(times(old)).toEqual({ created_at: minute(made), updated_at: minute(made) })
      // Edited on a: b takes the text and the edit's time, to the minute.
      updateBlock(a.ctx, typed, 'Shot on film, in March', null)
      settled(a)
      const edited = a.ctx.db.prepare('SELECT updated_at FROM blocks WHERE id = ?').pluck().get(typed) as number
      expect(minute(edited)).not.toBe(minute(made))
      b.doc.take()
      b.doc.settle()
      expect(b.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(typed)).toBe('Shot on film, in March')
      expect(times(typed)).toEqual({ created_at: minute(made), updated_at: minute(edited) })
    })
  })

  // A kept trail's ends keep their labels in the document only where they differ
  // from their node's (TQ3): the device that takes the trail gives each end its node's label (MC9).
  it('takes a kept trail with its ends labelled by their nodes', async () => {
    await withDevices((a, b) => {
      keepTrail(a.ctx, { from: MENTION, to: PERSON, path: { stops: [MENTION, PERSON], hops: [{ kind: 'link', reason: 'mentions' }] } })
      settled(a)
      b.doc.take()
      b.doc.settle()
      const ends = (d: Device) => d.ctx.db.prepare('SELECT from_id, from_label, to_id, to_label FROM block_trails').all() as Array<Record<string, string>>
      const [trail] = ends(b)
      expect(ends(a)).toHaveLength(1)
      expect(ends(b)).toEqual(ends(a))
      expect([trail?.['from_id'], trail?.['to_id']]).toEqual([MENTION, PERSON])
      expect(trail?.['from_label']).not.toBe('')
      expect(trail?.['to_label']).not.toBe('')
    })
  })

  // A field's definition was written as a delete and an insert of its row:
  // the delete cascaded to the tags binding it, and was refused while a row
  // held its value. A field made with a value had its holder's field written
  // before its definition (2026-11-30).
  const bindings = (d: Device, id: string) => d.ctx.db.prepare('SELECT tag FROM tag_properties WHERE property_id = ?').pluck().all(id)
  it("a field's settings changed on one computer keep the tags that bind it, on both", async () => {
    await withDevices(async (a, b) => {
      const id = createPropertyDefinition(b.ctx, 'rating', 'free', false).id
      addTagProperty(b.ctx, 'note', id)
      settled(b)
      exchange([a, b])
      for (const d of [a, b]) expect(bindings(d, id)).toEqual(['note'])
      b.clock.now += 60_000
      updatePropertyDefinition(b.ctx, id, { multi: true })
      settled(b)
      exchange([a, b])
      for (const d of [a, b]) expect(bindings(d, id)).toEqual(['note'])
      expect(a.ctx.db.prepare('SELECT multi FROM property_definitions WHERE id = ?').pluck().get(id)).toBe(1)
      same(a, b, 'after the change')
    })
  })

  it("a field's settings changed on one computer reach the other while a row holds its value", async () => {
    await withDevices(async (a, b) => {
      const statusOf = (d: Device) =>
        d.ctx.db
          .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?')
          .pluck()
          .all(WRITE, STATUS)
      for (const d of [a, b]) expect(statusOf(d)).toEqual([TODO])
      b.clock.now += 60_000
      updatePropertyDefinition(b.ctx, STATUS, { multi: true })
      settled(b)
      exchange([a, b])
      expect(a.ctx.db.prepare('SELECT multi FROM property_definitions WHERE id = ?').pluck().get(STATUS)).toBe(1)
      for (const d of [a, b]) expect(statusOf(d)).toEqual([TODO])
      same(a, b, 'after the change')
    })
  })

  it("a field made on one computer with a row's value in it reaches the other in one take", async () => {
    await withDevices(async (a, b) => {
      const id = createPropertyDefinition(b.ctx, 'rating', 'free', false).id
      addPropertyValue(b.ctx, { id: 'held', blockId: PERSON, propertyId: id }, 'A shared node', SHARED)
      settled(b)
      exchange([a, b])
      expect(
        a.ctx.db.prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.key = ?').pluck().all(PERSON, 'rating'),
      ).toEqual([SHARED])
      same(a, b, 'after the take')
    })
  })

  // Delete for good left a field's or a tag's own rows after its block, in
  // the index and so in the shared record (2026-11-30).
  it('a field and a tag deleted for good on one computer leave no row of either on either', async () => {
    await withDevices(async (a, b) => {
      const rating = createPropertyDefinition(b.ctx, 'rating', 'free', false).id
      addTagProperty(b.ctx, 'task', rating)
      addPropertyValue(b.ctx, { id: 'held', blockId: WRITE, propertyId: rating }, 'A shared node', SHARED)
      setTagColor(b.ctx, NOTE_TAG, 'red')
      settled(b)
      exchange([a, b])
      b.clock.now += 60_000
      trashBlock(b.ctx, rating)
      trashBlock(b.ctx, NOTE_TAG)
      settled(b)
      deleteForGood(b.ctx, [rating, NOTE_TAG])
      settled(b)
      // b itself, before the other takes anything: a take on a cascades the
      // rows away and writes that back, which would hide a leftover here.
      expect(b.ctx.db.pragma('foreign_key_check'), 'b, before the exchange').toEqual([])
      const own = documentState(b.doc.store)
      expect(own.settings['property_definitions']?.[rating], 'b, before the exchange').toBeUndefined()
      expect(own.settings['tag_colors']?.[NOTE_TAG], 'b, before the exchange').toBeUndefined()
      exchange([a, b])
      same(a, b, 'after')
      for (const d of [a, b]) {
        const label = d === a ? 'a' : 'b'
        expect(d.ctx.db.pragma('foreign_key_check'), label).toEqual([])
        const kept = documentState(d.doc.store)
        expect(kept.settings['property_definitions']?.[rating], label).toBeUndefined()
        expect(kept.settings['tag_colors']?.[NOTE_TAG], label).toBeUndefined()
        const rows = d.ctx.db.prepare("SELECT id, property_id, source FROM block_properties WHERE block_id = ? AND key = 'rating'").all(WRITE) as Array<{ id: string; property_id: string | null; source: string }>
        expect(rows.map(r => [r.property_id, r.source]), label).toEqual([[null, 'adhoc']])
        expect(d.ctx.db.prepare('SELECT ref_block_id FROM block_property_values WHERE property_id = ?').pluck().all(present(rows[0]).id), label).toEqual([SHARED])
      }
    })
  })
})

describe("the folder's shared files (EA13c)", () => {
  it('the computer that writes the files writes the base, naming how far it holds each log; each drops its own logs the base holds after 90 days', async () => {
    await withDevices(async (a, b) => {
      const DAY = 24 * 3600 * 1000
      const bases = () => readdirSync(join(a.doc.folder.folder, '.aleph', 'document'))
      // Each seeded; only the writer wrote a base.
      expect(bases()).toHaveLength(1)
      expect(a.doc.folder.latestBase()?.by).toBe(a.doc.identity.id)

      updateBlock(b.ctx, PERSON, 'Ana Sousa', null)
      settled(b)
      a.doc.take()
      settled(a)
      // A month on, the writer's next save writes the base again, holding b's log as far as a took it.
      a.clock.now += 31 * DAY
      updateBlock(a.ctx, PERSON, 'Ana Sousa Lima', null)
      settled(a)
      a.doc.settle()
      const base = present(a.doc.folder.latestBase())
      expect(base.made).toBe(a.clock.now)
      expect(base.logs).toEqual({ [a.doc.identity.id]: '2026-12/06', [b.doc.identity.id]: '2026-11/05' })
      expect(bases()).toEqual([base.version])

      // b, which writes nothing shared, drops its own log once the base has held it 90 days.
      b.clock.now += 91 * DAY
      updateBlock(b.ctx, PERSON, 'Ana', null)
      settled(b)
      expect(b.doc.folder.logs().map(l => l.day)).toEqual(['2027-02/04'])
      expect(bases()).toEqual([base.version])

      // A base begun by a writer that then gives the role up is left to the next writer.
      a.clock.now += 31 * DAY
      updateBlock(a.ctx, PERSON, 'Ana Lima', null)
      a.doc.changed()
      a.doc.flush()
      a.doc.saved()
      expect(bases()).toHaveLength(2)
      a.role.writes = false
      a.doc.settle()
      expect(bases()).toEqual([base.version])
    }, [true, false])
  })
})

describe('a computer new to the workspace (EA13c, §8)', () => {
  /**
   * How the files the new computer loads stand to what the writer named
   * (EA13d, question 10): as it named them with the base, so the join reads
   * what the logs changed past it; apart from them; or named with a base
   * the writer has since written again. The last two read every block.
   */
  const CASES = [
    ['named with the base', 'past the base'],
    ['apart from what the writer named', 'whole'],
    ['named with an older base', 'whole'],
  ] as const
  const cases = CASES.flatMap(([files, joined]) => Array.from({ length: SEEDS }, (_, seed) => [files, joined, seed] as const))
  afterEach(() => {
    vi.useRealTimers()
  })
  it.each(cases)("joins the document from the base and the logs, and reads as the others once it takes their writes: files %s, read %s (seed %i)", async (files, joined, seed) => {
    // The app's clock pinned and still, so every write shares one millisecond.
    // The walk read the real clock until #1848: this is the minute the run that
    // failed then stamped its rows with. No moment tried changed its outcome.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 11, 21, 9, 49))
    await withDevices(async (a, b) => {
      // A while of writes on both, each taking the other's, as before the new one comes.
      const walks = [walkOps(a.ctx, seeded(0x1a1 + seed), { calendar: false }), walkOps(b.ctx, seeded(0x1b1 + seed), { calendar: false })]
      for (const [i, d] of [a, b].entries()) present(walks[i]).ops.push(...layoutOps(d.ctx, present(walks[i])))
      for (let round = 0; round < 6; round++) {
        for (const [i, d] of [a, b].entries()) {
          const { ops, at, pick } = present(walks[i])
          for (let k = 0; k < 20; k++, at.n++) {
            try {
              pick(ops)()
            } catch {
              // Refused.
            }
            d.doc.changed()
            d.doc.settle()
          }
          d.doc.saved()
        }
        exchange([a, b])
        // The writer's files load back as its index at each round too, where a merge can leave what the join no longer
        // shows (#1940), by hand with `DEVICES_LOAD=1` until the kinds it finds are closed.
        expect(LOAD_EACH_ROUND ? loadsAsSaved(a.ctx.db) : [], `round ${round}, a load of the writer's files`).toEqual([])
      }
      // A month on, the writer writes the base again, then saves the files:
      // it names them with that base.
      const rebase = () => {
        a.clock.now += 31 * 24 * 3600 * 1000
        // A tag's child tag in the trash, which the walks leave, stays in the
        // index for an undo and out of the files (EA4): files saved with it
        // vouch for no join (`document.test.ts`).
        setTagChildTag(a.ctx, TASK, null)
        updateBlock(a.ctx, PROJECT, `Rebased ${a.clock.now}`, null)
        settled(a)
        a.doc.settle()
      }
      // A row the writer holds that the files it saved leave out, made before the base: the logs
      // name nothing of it past the base, so the join finds it in the document alone (MC9).
      const early = createBlock(a.ctx, 'A row the saved files leave out', null, HOME_BLOCK_ID, 'zz').block.id
      settled(a)
      exchange([a, b])
      rebase()
      const base = present(a.doc.folder.latestBase()).version
      expect(a.doc.held(), 'no files saved since the base').toBeNull()
      // The files as the writer saved them, the trash file beside them.
      const saved = renderWorkspace(a.ctx.db)
      const text = saved.text.replace(/^\*+ A row the saved files leave out\n:PROPERTIES:\n(?:.*\n)*?:END:\n/m, '')
      expect(text).not.toContain('A row the saved files leave out')
      const trash = renderTrash(a.ctx.db, saved.written).text
      const recordFiles = (db: Ctx['db'], content: string) =>
        { recordOrgFiles(db, new Map([['home.org', { blob: blobId(content), size: content.length, mtimeMs: 0 }]]), [], { all: [] }, 'test') }
      recordFiles(a.ctx.db, text)
      a.doc.rendered()
      const held = a.doc.held()
      expect(held?.base).toBe(base)
      a.doc.folder.writeDevice({ name: 'a', kind: 'desktop', seen: a.clock.now, used: 0, writes: { since: 0, yielded: null, files: {}, trash: null, heard: {}, held: present(held) } })
      if (files === 'named with an older base') rebase()
      expect(files === 'named with an older base' ? a.doc.held() : null, 'no files saved since the newer base').toBeNull()
      // Writes past those files on both, each taking the other's.
      updateBlock(a.ctx, PERSON, 'Written after the save', null)
      settled(a)
      updateBlock(b.ctx, STEP, 'Written on the other, after the save', null)
      settled(b)
      exchange([a, b])
      // The new computer: an index from the files as the writer saved them, and no document.
      const dir = join(a.doc.folder.folder, '..', 'c')
      const db = openDatabase(dir)
      const zone = hostTimeZone()
      loadWorkspace(db, text, { zone, trash })
      recordFiles(db, files === 'apart from what the writer named' ? `${text}\n` : text)
      const clock = { now: a.clock.now }
      const doc = new WorkspaceDocument(db, { dir, folder: a.doc.folder.folder, zone, later: () => {}, now: () => clock.now, writes: () => false })
      const c: Device = { ctx: { db, requestOrgSync: () => {} }, doc, clock, role: { writes: false } }
      try {
        doc.open()
        doc.settle()
        expect(doc.joined).toBe(joined)
        expect(db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(early, HOME_BLOCK_ID)).toBeDefined()
        // Nothing of a seed of its own: what it holds is the others'.
        expect(doc.store.takeOutbox()).toEqual([])
        expect(differences(documentState(c.doc.store), documentState(a.doc.store))).toEqual([])
        expect(differences(indexState(c.ctx.db), indexState(a.ctx.db))).toEqual([])
        // Its edits reach the others, and theirs reach it.
        updateBlock(c.ctx, PERSON, 'Written on the new computer', null)
        settled(c)
        updateBlock(a.ctx, PROJECT, 'Written on the first', null)
        settled(a)
        exchange([a, b, c])
        for (const d of [b, c]) {
          expect(differences(indexState(d.ctx.db), indexState(a.ctx.db))).toEqual([])
          expect(differences(documentState(d.doc.store), documentState(a.doc.store))).toEqual([])
        }
        // The writer's index reads as a load of its own files: a row the merges left where the files can't write it shows here (#1875).
        expect(loadsAsSaved(a.ctx.db), "a load of the writer's files").toEqual([])
      } finally {
        doc.close()
        db.close()
      }
    }, [true, false])
  }, 300_000)

  /**
   * What a Delete for good left before 2026-11-30, put back on `d` with the
   * foreign keys off: a field's or a tag's own rows after its block, in the
   * index and so in the document. Each test then still holds once Delete for
   * good leaves none.
   */
  function asBeforeTheFix(d: Device, sql: ReadonlyArray<readonly [string, ...unknown[]]>): void {
    d.ctx.db.pragma('foreign_keys = OFF')
    for (const [text, ...args] of sql) d.ctx.db.prepare(text).run(...args)
    d.ctx.db.pragma('foreign_keys = ON')
    settled(d)
  }

  /** A computer new to the workspace, `c`: an index from the files `a` saves, and no document; then `fn`. */
  function joining(a: Device, fn: (c: Device) => void): void {
    const saved = renderWorkspace(a.ctx.db)
    const trash = renderTrash(a.ctx.db, saved.written).text
    const dir = join(a.doc.folder.folder, '..', 'c')
    const db = openDatabase(dir)
    const zone = hostTimeZone()
    loadWorkspace(db, saved.text, { zone, trash })
    const doc = new WorkspaceDocument(db, { dir, folder: a.doc.folder.folder, zone, later: () => {}, now: () => a.clock.now, writes: () => false })
    try {
      doc.open()
      doc.settle()
      fn({ ctx: { db, requestOrgSync: () => {} }, doc, clock: a.clock, role: { writes: false } })
    } finally {
      doc.close()
      db.close()
    }
  }

  // A field and a tag deleted for good left their own rows behind, in the
  // index and so in the document: the delete runs with the foreign keys off.
  // A later rebuild took them out of the writer's index alone. A computer
  // joining wrote each row into an index holding no such block, stopped at
  // the foreign key, and opened no window (2026-11-25).
  it('joins a document that keeps the rows of a field and a tag deleted for good, and leaves them out of its index', async () => {
    await withDevices(async a => {
      const rating = createPropertyDefinition(a.ctx, 'rating', 'free', false).id
      setTagColor(a.ctx, NOTE_TAG, 'red')
      settled(a)
      a.clock.now += 60_000
      trashBlock(a.ctx, rating)
      trashBlock(a.ctx, NOTE_TAG)
      settled(a)
      a.clock.now += 60_000
      deleteForGood(a.ctx, [rating, NOTE_TAG])
      settled(a)
      asBeforeTheFix(a, [
        ["INSERT OR IGNORE INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, 'free', 0, ?, ?)", rating, a.clock.now, a.clock.now],
        ["INSERT OR IGNORE INTO tag_colors (tag_id, color) VALUES (?, 'red')", NOTE_TAG],
        ['INSERT OR IGNORE INTO tag_extends (tag_id, parent_id, position) VALUES (?, ?, 0)', NOTE_TAG, TASK],
      ])
      const gone = [rating, NOTE_TAG]
      const kept = documentState(a.doc.store)
      expect(kept.blocks[rating]).toBeUndefined()
      expect(kept.blocks[NOTE_TAG]).toBeUndefined()
      expect(kept.settings['property_definitions']?.[rating], "the field's row, with no record of its block").toBeDefined()
      expect(kept.settings['tag_colors']?.[NOTE_TAG], "the tag's colour, with no record of its block").toBeDefined()
      const warn = vi.spyOn(console, 'warn')
      try {
        joining(a, c => {
          const db = c.ctx.db
          expect(c.doc.joined).toBe('whole')
          expect(db.pragma('foreign_key_check')).toEqual([])
          const rows = (sql: string, id: string) => db.prepare(sql).pluck().get(id)
          expect(rows('SELECT COUNT(*) FROM property_definitions WHERE id = ?', rating)).toBe(0)
          expect(rows('SELECT COUNT(*) FROM tag_colors WHERE tag_id = ?', NOTE_TAG)).toBe(0)
          expect(rows('SELECT COUNT(*) FROM tag_extends WHERE tag_id = ?', NOTE_TAG)).toBe(0)
          // It reads as the writer, but for the rows the writer's index kept of the blocks gone.
          const aside = (s: State): State => {
            const settings: State['settings'] = {}
            for (const [table, byKey] of Object.entries(s.settings)) {
              const left = Object.entries(byKey).filter(([key]) => !gone.some(id => key.startsWith(id)))
              if (left.length > 0) settings[table] = Object.fromEntries(left)
            }
            return { ...s, settings }
          }
          expect(differences(aside(indexState(db)), aside(indexState(a.ctx.db)))).toEqual([])
          // The record stays as it was: the rows are left out of the index alone.
          expect(differences(documentState(c.doc.store), documentState(a.doc.store))).toEqual([])
        })
        const said = warn.mock.calls.map(args => String(args[0])).filter(s => s.includes('left out'))
        expect(said).toHaveLength(1)
        expect(said[0]).toContain('property_definitions')
        expect(said[0]).toContain('tag_colors')
      } finally {
        warn.mockRestore()
      }
    }, [true, false])
  })

  it('joins a document whose rows still hold a value and a hidden mark of a field deleted for good, as a load of the files reads them', async () => {
    await withDevices(async a => {
      const rating = createPropertyDefinition(a.ctx, 'rating', 'free', false).id
      addTagProperty(a.ctx, 'task', rating)
      addPropertyValue(a.ctx, { id: 'held', blockId: WRITE, propertyId: rating }, 'A shared node', SHARED)
      addPropertyValue(a.ctx, { id: 'own', blockId: PERSON, propertyId: rating }, 'A shared node', SHARED)
      addTag(a.ctx, PROJECT, 'task')
      hideBlockField(a.ctx, PROJECT, rating)
      settled(a)
      a.clock.now += 60_000
      trashBlock(a.ctx, rating)
      settled(a)
      a.clock.now += 60_000
      deleteForGood(a.ctx, [rating])
      settled(a)
      asBeforeTheFix(a, [
        ["INSERT OR IGNORE INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, 'free', 0, ?, ?)", rating, a.clock.now, a.clock.now],
        ["UPDATE block_properties SET property_id = ?, source = 'tag' WHERE block_id = ? AND key = 'rating'", rating, WRITE],
        ["UPDATE block_properties SET property_id = ?, source = 'adhoc' WHERE block_id = ? AND key = 'rating'", rating, PERSON],
        ['INSERT OR IGNORE INTO block_hidden_fields (block_id, property_id, created_at) VALUES (?, ?, ?)', PROJECT, rating, a.clock.now],
      ])
      joining(a, c => {
        const db = c.ctx.db
        expect(c.doc.joined).toBe('whole')
        expect(db.pragma('foreign_key_check')).toEqual([])
        for (const holder of [WRITE, PERSON]) {
          const rows = db.prepare("SELECT id, property_id, source FROM block_properties WHERE block_id = ? AND key = 'rating'").all(holder) as Array<{ id: string; property_id: string | null; source: string }>
          expect(rows.map(r => ({ property_id: r.property_id, source: r.source })), holder).toEqual([{ property_id: null, source: 'adhoc' }])
          expect(db.prepare('SELECT ref_block_id FROM block_property_values WHERE property_id = ?').pluck().all(present(rows[0]).id), holder).toEqual([SHARED])
        }
        expect(db.prepare('SELECT COUNT(*) FROM block_hidden_fields WHERE block_id = ?').pluck().get(PROJECT)).toBe(0)
        expect(db.prepare('SELECT COUNT(*) FROM property_definitions WHERE id = ?').pluck().get(rating)).toBe(0)
      })
    }, [true, false])
  })
})

describe('a large take, imported in the jobs process and applied in ticks (EA15b part 8c)', () => {
  /** b takes what waits through the record path: the import apart, the apply in slices of `limit`. */
  function takeThroughRecord(b: Device, limit = 7): { steps: number } {
    const ask = b.doc.takeImportAsk()
    const imported = runTakeImport({ kind: 'take', dir: present(b.dir), folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {})
    expect(imported.imported).toBe(true)
    expect(b.doc.pendingTake()).toBe(true)
    expect(b.doc.beginTakeApply()).toBe(true)
    let steps = 1
    while (!b.doc.takeStep(limit, 0).done) steps++
    expect(b.doc.pendingTake()).toBe(false)
    settled(b)
    return { steps }
  }

  const cases = Array.from({ length: SEEDS }, (_, seed) => seed)
  it.each(cases)('lands a walk of writes as a one-pass take lands them (seed %i)', async seed => {
    await withDevices(async (a, b) => {
      const walk = walkOps(a.ctx, seeded(0x8c1 + seed), { calendar: false })
      for (let k = 0; k < 60; k++, walk.at.n++) {
        try {
          walk.pick(walk.ops)()
        } catch {
          // Refused.
        }
        a.doc.changed()
        a.doc.settle()
      }
      a.doc.saved()
      const { steps } = takeThroughRecord(b)
      // It ran in slices, and the import never runs again: the logs were heard.
      expect(steps).toBeGreaterThan(1)
      expect(b.doc.take()).toBeNull()
      // What the apply's upkeep wrote back reaches a, and both read alike.
      exchange([a, b])
      same(a, b, 'after the take through the record')
    })
  }, 300_000)

  it('a text edited on both keeps the later edit and the copy, through the record path', async () => {
    await withDevices(async (a, b) => {
      const edit = (d: Device, text: string, minute: number) => {
        d.clock.now = Date.UTC(2026, 10, 5, 12, minute)
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(d.clock.now)
        updateBlock(d.ctx, PERSON, text, null)
        settled(d)
        vi.useRealTimers()
      }
      edit(b, 'Ana, edited on b', 5)
      edit(a, 'Ana, edited on a', 9)
      takeThroughRecord(b, 3)
      // Once both have taken both edits, the later stands on each, and the
      // earlier goes beside the row as a copy, as a one-pass take leaves them.
      exchange([a, b])
      same(a, b, 'after the crossed texts')
      for (const d of [a, b]) {
        expect(d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(PERSON)).toBe('Ana, edited on a')
        expect(d.ctx.db.prepare('SELECT count(*) FROM blocks WHERE content = ?').pluck().get('Ana, edited on b')).toBe(1)
      }
    })
  }, 300_000)

  it('a stop between the import and the apply is taken up at the next open, with nothing lost', async () => {
    await withDevices(async (a, b) => {
      updateBlock(a.ctx, PROJECT, 'Written before the stop', null)
      settled(a)
      const ask = b.doc.takeImportAsk()
      const imported = runTakeImport({ kind: 'take', dir: present(b.dir), folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {})
      expect(imported.imported).toBe(true)
      // b stops before applying. The next open finds the record and applies
      // it; the import finds the logs heard and never doubles them.
      b.doc.close()
      const zone = hostTimeZone()
      const doc = new WorkspaceDocument(b.ctx.db, { dir: present(b.dir), folder: b.doc.folder.folder, zone, later: () => {}, now: () => b.clock.now, writes: () => b.role.writes })
      doc.open()
      expect(doc.pendingTake()).toBe(true)
      expect(doc.take()).toBeNull()
      expect(doc.beginTakeApply()).toBe(true)
      while (!doc.takeStep(5, 0).done) {
        // In slices, as the session ticks them.
      }
      const c: Device = { ctx: b.ctx, doc, clock: b.clock, role: b.role, dir: present(b.dir) }
      settled(c)
      expect(c.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(PROJECT)).toBe('Written before the stop')
      try {
        exchange([a, c])
        same(a, c, 'after the repaired take')
      } finally {
        doc.close()
        // withDevices closes b.doc again, which bears it.
      }
    })
  }, 300_000)

  it("a field made on one computer with a row's value lands whatever the order of its parts", async () => {
    await withDevices(async (a, b) => {
      const id = createPropertyDefinition(a.ctx, 'rating', 'free', false).id
      addPropertyValue(a.ctx, { id: 'held', blockId: PERSON, propertyId: id }, 'A shared node', SHARED)
      settled(a)
      takeThroughRecord(b, 1)
      expect(
        b.ctx.db.prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.key = ?').pluck().all(PERSON, 'rating'),
      ).toEqual([SHARED])
      exchange([a, b])
      same(a, b, 'after the take')
    })
  }, 300_000)
})

describe('a take through the record while this device writes (EA15b part 7)', () => {
  /** b's import of what waits, apart, as the jobs process runs it. */
  const importFor = (b: Device) => {
    const ask = b.doc.takeImportAsk()
    expect(runTakeImport({ kind: 'take', dir: present(b.dir), folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {}).imported).toBe(true)
  }
  /** The record applied to its end, a few ids a step. */
  const land = (b: Device) => {
    while (!b.doc.takeStep(3, 0).done) {
      // In slices, as the session ticks them.
    }
    settled(b)
  }
  const noteOf = (d: Device, id: string) => d.ctx.db.prepare('SELECT note FROM blocks WHERE id = ?').pluck().get(id)
  const textOf = (d: Device, id: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id)
  const under = (d: Device, parent: string) =>
    d.ctx.db.prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').pluck().all(parent) as string[]

  // Held before part 7 too: the import folds a bucket of eight updates or
  // more itself, so this device never folds its own loaded copy over them.
  it("keeps another device's change to a row this device has typed in many times", async () => {
    await withDevices(async (a, b) => {
      // Nine saves of one row on b: its bucket holds nine updates past its snapshot, and stays loaded.
      for (let i = 1; i <= 9; i++) {
        b.clock.now += 60_000
        updateBlock(b.ctx, PERSON, `Ana, edit ${i}`, null)
        settled(b)
      }
      exchange([a, b])
      setBlockNote(a.ctx, PERSON, 'A note written on a')
      settled(a)
      importFor(b)
      expect(b.doc.beginTakeApply()).toBe(true)
      land(b)
      expect(noteOf(b, PERSON)).toBe('A note written on a')
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) expect(noteOf(d, PERSON)).toBe('A note written on a')
    })
  }, 300_000)

  it("a row typed in while the import runs keeps its typing and the other device's change", async () => {
    await withDevices(async (a, b) => {
      setBlockNote(a.ctx, PERSON, 'A note written on a')
      settled(a)
      // Typed on b, and not yet read into its document, as the job starts.
      updateBlock(b.ctx, PERSON, 'Ana, typed during the import', null)
      b.doc.changed()
      importFor(b)
      expect(b.doc.beginTakeApply()).toBe(true)
      land(b)
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) {
        expect(textOf(d, PERSON)).toBe('Ana, typed during the import')
        expect(noteOf(d, PERSON)).toBe('A note written on a')
      }
    })
  }, 300_000)

  it("a row typed in while the take lands keeps its typing and the other device's change", async () => {
    await withDevices(async (a, b) => {
      setBlockNote(a.ctx, PERSON, 'A note written on a')
      settled(a)
      importFor(b)
      expect(b.doc.beginTakeApply()).toBe(true)
      updateBlock(b.ctx, PERSON, 'Ana, typed during the landing', null)
      b.doc.changed()
      land(b)
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) {
        expect(textOf(d, PERSON)).toBe('Ana, typed during the landing')
        expect(noteOf(d, PERSON)).toBe('A note written on a')
      }
    })
  }, 300_000)

  it('a row made in a list while the import runs stands beside the row the other device made there', async () => {
    await withDevices(async (a, b) => {
      createBlock(a.ctx, 'Made on a', null, PROJECT, positionAfterLast(a.ctx.db, PROJECT))
      settled(a)
      createBlock(b.ctx, 'Made on b during the import', null, PROJECT, positionAfterLast(b.ctx.db, PROJECT))
      b.doc.changed()
      importFor(b)
      expect(b.doc.beginTakeApply()).toBe(true)
      land(b)
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) {
        expect(under(d, PROJECT)).toContain('Made on a')
        expect(under(d, PROJECT)).toContain('Made on b during the import')
      }
    })
  }, 300_000)

  // One device edits a row as the other deletes it for good with the node
  // its field holds. Held before part 7 too; the walk below met the same
  // crossing through a paste undone while a take landed, where the merge
  // kept the row with its value and no node (seed 4), and the applier now
  // leaves such a value out.
  it('a row edited on one device as the other deletes it for good is taken without the value whose node went', async () => {
    await withDevices(async (a, b) => {
      const row = createBlock(a.ctx, 'A row with a value', null, PROJECT, positionAfterLast(a.ctx.db, PROJECT)).block.id
      addPropertyValue(a.ctx, { id: 'held', blockId: row, propertyId: DIRECTOR }, 'A node that lives in the field', null)
      settled(a)
      exchange([a, b])
      same(a, b, 'before')
      updateBlock(a.ctx, row, 'A row with a value, edited on a', null)
      settled(a)
      trashBlock(b.ctx, row)
      deleteForGood(b.ctx, [row])
      settled(b)
      exchange([a, b])
      same(a, b, 'after')
      for (const d of [a, b]) {
        expect(d.ctx.db.prepare('SELECT count(*) FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?').pluck().get(row)).toBe(0)
      }
    })
  }, 300_000)

  it('a value naming a block the same take makes lands with it, whatever the order of its parts', async () => {
    await withDevices(async (a, b) => {
      // Six rows, each given a value naming a node made with it: holders made before their nodes, and after.
      const pairs: Array<[holder: string, node: string]> = []
      for (let i = 0; i < 6; i++) {
        const make = (text: string) => createBlock(a.ctx, text, null, PROJECT, positionAfterLast(a.ctx.db, PROJECT)).block.id
        const first = make(i % 2 === 0 ? `Holder ${i}` : `Node ${i}`)
        const second = make(i % 2 === 0 ? `Node ${i}` : `Holder ${i}`)
        const [holder, node] = i % 2 === 0 ? [first, second] : [second, first]
        addPropertyValue(a.ctx, { id: `pair-${i}`, blockId: holder, propertyId: DIRECTOR }, `Node ${i}`, node)
        pairs.push([holder, node])
      }
      settled(a)
      importFor(b)
      expect(b.doc.beginTakeApply()).toBe(true)
      // One id a part: a holder's part comes before its node's for some of the six.
      while (!b.doc.takeStep(1, 0).done) {
        // In slices, as the session ticks them.
      }
      settled(b)
      for (const [holder, node] of pairs) {
        expect(b.ctx.db.prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?').pluck().all(holder)).toEqual([node])
      }
      exchange([a, b])
      same(a, b, 'after the take')
    })
  }, 300_000)

  // Both write, and one of them between the steps of its landings and as
  // their imports start: once each has taken the other's, they read alike,
  // each document as its own index. The walk leaves the trash out
  // (`walkOps`' `trash`).
  // Seed 4 with every run: it meets a row edited on one device as the other
  // takes it away for good with its value's node.
  const walked = [...new Set([...Array.from({ length: SEEDS }, (_, seed) => seed), 4])].flatMap(seed => [
    { seed, taker: 'reads the files', writes: [true, false] as const },
    { seed, taker: 'writes the files', writes: [false, true] as const },
  ])
  it.each(walked)('a walk on both, one writing while its takes land, ends alike on both (seed $seed, the taker $taker)', async ({ seed, writes }) => {
    await withDevices(async (a, b) => {
      const walks = [walkOps(a.ctx, seeded(0x7a7 + seed), { calendar: false, trash: false }), walkOps(b.ctx, seeded(0x7b7 + seed), { calendar: false, trash: false })]
      const write = (d: Device) => {
        const { ops, at, pick } = present(walks[d === a ? 0 : 1])
        try {
          pick(ops)()
        } catch {
          // Refused.
        }
        at.n++
        d.doc.changed()
      }
      const both = [a, b]
      let landed = 0
      let beside = 0
      for (let round = 0; round * APART < STEPS; round++) {
        await new Promise(resolve => setImmediate(resolve))
        for (let k = 0; k < APART; k++) {
          write(a)
          a.doc.settle()
        }
        a.doc.saved()
        // b writes as the import starts, its document yet to read it, and between the landing's steps.
        write(b)
        const ask = b.doc.takeImportAsk()
        const imported = runTakeImport({ kind: 'take', dir: present(b.dir), folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {}).imported
        expect(imported ? b.doc.beginTakeApply() : true).toBe(true)
        if (imported) {
          for (let n = 0; !b.doc.takeStep(2, 0).done; n++) {
            if (n % 3 !== 1) continue
            write(b)
            beside++
          }
          landed++
        }
        b.doc.settle()
        b.doc.saved()
        // Then each takes the other's, and what that writes back, until neither writes.
        takeEachOther(both)
        const label = `round ${round}`
        roundHolds(a, b, label)
        for (const d of both) expect(listRowsApart(d.ctx.db, label)).toBe('')
      }
      // The walk landed takes, and wrote between their steps.
      expect(landed).toBeGreaterThan(STEPS / APART / 2)
      expect(beside).toBeGreaterThan(landed / 2)
    }, writes)
  }, 600_000)

  it('a row made in a list while the take lands stands beside the row the other device made there', async () => {
    await withDevices(async (a, b) => {
      createBlock(a.ctx, 'Made on a', null, PROJECT, positionAfterLast(a.ctx.db, PROJECT))
      settled(a)
      importFor(b)
      expect(b.doc.beginTakeApply()).toBe(true)
      createBlock(b.ctx, 'Made on b during the landing', null, PROJECT, positionAfterLast(b.ctx.db, PROJECT))
      b.doc.changed()
      land(b)
      exchange([a, b])
      same(a, b, 'after the take')
      for (const d of [a, b]) {
        expect(under(d, PROJECT)).toContain('Made on a')
        expect(under(d, PROJECT)).toContain('Made on b during the landing')
      }
    })
  }, 300_000)
})

describe('a take landing in steps (EA15b part 7, E21)', () => {
  /** Every statement run while `fn` runs, on the index and on the document's store, counted. */
  function counted<T>(db: Ctx['db'], fn: () => T): { result: T; runs: number } {
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as Record<string, (...args: unknown[]) => unknown>
    const originals = new Map<string, (...args: unknown[]) => unknown>()
    let runs = 0
    for (const method of ['run', 'get', 'all', 'iterate']) {
      const original = present(proto[method])
      originals.set(method, original)
      proto[method] = function (this: unknown, ...args: unknown[]) {
        runs++
        return original.apply(this, args)
      }
    }
    try {
      return { result: fn(), runs }
    } finally {
      for (const [method, original] of originals) proto[method] = original
    }
  }

  /** The rows the take changes. */
  const ROWS = 600
  /**
   * The statements a unit of the landing runs at most: a part of ten ids, a
   * few ids read into the document, a step of the repairs or of the upkeep.
   * One pass over the 600 rows runs some 50 times as many.
   */
  const UNIT_STATEMENTS = Number(process.env['TAKE_UNIT_STATEMENTS'] ?? 1000)

  it.each([
    { taker: 'writes the files', writes: [false, true] as const },
    { taker: 'reads the files', writes: [true, false] as const },
  ])('a tag deleted from 600 rows lands a few rows a unit, its tail in units too, as one pass lands it (the taker $taker)', async ({ writes }) => {
    await withDevices(async (a, b) => {
      // 600 rows carrying a tag, on both.
      a.ctx.db.transaction(() => {
        for (let i = 0; i < ROWS; i++) {
          const row = createBlock(a.ctx, `Carrier ${i}`, null, PROJECT, positionAfterLast(a.ctx.db, PROJECT)).block.id
          addTag(a.ctx, row, 'bulk')
        }
      })()
      settled(a)
      exchange([a, b])
      same(a, b, 'before the delete')
      expect(b.ctx.db.prepare('SELECT count(*) FROM block_tags WHERE tag = ?').pluck().get('bulk')).toBe(ROWS)
      // The tag deleted on a: b lands it through the record.
      deleteTag(a.ctx, 'bulk')
      settled(a)
      const ask = b.doc.takeImportAsk()
      expect(runTakeImport({ kind: 'take', dir: present(b.dir), folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {}).imported).toBe(true)
      expect(b.doc.beginTakeApply()).toBe(true)
      const units: number[] = []
      for (;;) {
        // One unit a call: the part's own size, and no time to run a second.
        const { result, runs } = counted(b.ctx.db, () => b.doc.takeStep(undefined, 0))
        units.push(runs)
        if (result.done) break
      }
      settled(b)
      expect(b.ctx.db.prepare('SELECT count(*) FROM block_tags WHERE tag = ?').pluck().get('bulk')).toBe(0)
      // Ten ids a part at most, and no unit past its count: the 600 rows take 60 parts or more.
      expect(units.length).toBeGreaterThanOrEqual(ROWS / 10)
      expect(Math.max(...units), `the units ran ${units.join(' ')}`).toBeLessThanOrEqual(UNIT_STATEMENTS)
      exchange([a, b])
      same(a, b, 'after the landing')
    }, writes)
  }, 600_000)
})
