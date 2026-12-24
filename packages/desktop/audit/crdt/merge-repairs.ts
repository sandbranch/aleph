// The merge measure's helpers (EA7, `buckets merge`): the rows the two devices
// cross on, one side's writes of them, and the repairs a merge leaves to the
// device whose write lost. Split from measure.ts, which runs them.

import { randomUUID } from 'node:crypto'
import { LIBRARY_BLOCK_ID, present } from '@aleph/shared'
import { addTag } from '../../electron/main/services/tag-edits.js'
import { updateBlock } from '../../electron/main/services/block-edits.js'
import { movePlacement } from '../../electron/main/services/placement-edits.js'
import { positionAfterLast } from '../../electron/main/services/positions.js'
import type { Database } from 'better-sqlite3'
import type * as Loro from 'loro-crdt'
import { bucketOf, type Entry } from './buckets.js'
import { loro } from './documents.js'
import { BucketStore, type Translator, type WriteCost } from './writes.js'

/** The rows the crossings take, the same on both devices. */
export interface Crossings {
  /** Moved two ways: its place, and the two pages. */
  moved: { place: string; block: string; to: [string, string] }
  /** Edited on both. */
  text: string
  /** Each put under the other: their places and blocks. */
  pair: [{ place: string; block: string }, { place: string; block: string }]
  /** Tagged on both. */
  tagged: string
}

export function crossingsOf(db: Database): Crossings {
  const [page, x, y] = db
    .prepare(
      `SELECT parent_id FROM placements WHERE parent_id NOT LIKE '00000000-0000-0000-0000-0000000000%'
       GROUP BY parent_id HAVING COUNT(*) BETWEEN 6 AND 40 ORDER BY parent_id LIMIT 3`,
    )
    .pluck()
    .all() as [string, string, string]
  const rows = db
    .prepare(
      `SELECT p.id AS place, p.block_id AS block FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.kind IS NULL ORDER BY p.position LIMIT 5`,
    )
    .all(page) as Array<{ place: string; block: string }>
  return {
    moved: { ...present(rows[0]), to: [x, y] },
    pair: [present(rows[1]), present(rows[2])],
    text: present(rows[3]).block,
    tagged: present(rows[4]).block,
  }
}

/** One side of the crossings, each its own write. */
export function cross(db: Database, translator: Translator, c: Crossings, side: 0 | 1): WriteCost[] {
  const ctx = { db, requestOrgSync: () => {} }
  const text = db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(c.text) as string
  const under = c.pair[side === 0 ? 1 : 0]
  return [
    () => movePlacement(ctx, c.moved.place, c.moved.to[side], positionAfterLast(db, c.moved.to[side])),
    () => updateBlock(ctx, c.text, `${text} ${side === 0 ? 'from the Mac' : 'from the phone'}`, null),
    () => movePlacement(ctx, c.pair[side].place, under.block, positionAfterLast(db, under.block)),
    () => addTag(ctx, c.tagged, 'bug'),
  ].map((write) => {
    write()
    return translator.translate()
  })
}

/** A movable list's entries, by the parent it belongs to. */
function listOf(store: BucketStore, parent: string): { list: Loro.LoroMovableList; entries: Entry[]; doc: Loro.LoroDoc } {
  const doc = store.doc(bucketOf(parent, store.n))
  const all = doc.getMap('lists')
  const list = all.ensureMergeableMovableList(parent)
  all.free()
  return { list, entries: list.toArray() as unknown as Entry[], doc }
}

/** Later wins: by time, then by the device's name. */
const later = (a: { t: number; p: string }, b: { t: number; p: string }) => a.t > b.t || (a.t === b.t && a.p > b.p)

/**
 * The repairs a merge leaves to this device: the ones whose losing write was
 * its own. Deleting an entry twice deletes it once, but two devices putting
 * a row back would put it back twice, so only the loser writes.
 */
export function repair(
  self: { db: Database; store: BucketStore; tr: Translator; name: string },
  other: Translator,
): { found: Record<string, number>; written: number; ms: number; log: Array<[number, Uint8Array]> } {
  const found = { movedTwoWays: 0, cycles: 0, texts: 0 }
  let written = 0
  const touched = new Map<number, { doc: Loro.LoroDoc; from: Loro.VersionVector }>()
  const touch = (doc: Loro.LoroDoc, b: number) => {
    if (!touched.has(b)) touched.set(b, { doc, from: doc.oplogVersion() })
  }
  const start = performance.now()
  for (const [b, mine] of self.tr.moves) {
    const theirs = other.moves.get(b)
    if (theirs === undefined) continue
    // The same row moved two ways: two entries, both from where it was.
    if (theirs.from === mine.from) {
      found.movedTwoWays++
      if (later(theirs, mine)) {
        const { list, entries, doc } = listOf(self.store, mine.to)
        const i = entries.findIndex((e) => e.b === b && e.p === self.name)
        if (i >= 0) {
          touch(doc, bucketOf(mine.to, self.store.n))
          list.delete(i, 1)
          written++
        }
        list.free()
      }
    }
  }
  for (const [b, mine] of self.tr.moves) {
    // Each put under the other: neither is in reach of the roots.
    const theirs = other.moves.get(mine.to)
    if (theirs?.to !== b) continue
    found.cycles++
    if (later(mine, theirs)) {
      const into = listOf(self.store, mine.to)
      const i = into.entries.findIndex((e) => e.b === b && e.p === self.name)
      touch(into.doc, bucketOf(mine.to, self.store.n))
      if (i >= 0) into.list.delete(i, 1)
      into.list.free()
      const back = listOf(self.store, mine.from)
      touch(back.doc, bucketOf(mine.from, self.store.n))
      back.list.push({ b })
      back.list.free()
      written++
    }
  }
  for (const b of self.tr.texts) {
    if (!other.texts.has(b)) continue
    // Edited on both: the merge kept one; the device whose text lost keeps
    // it beside the row as a copy, as the live reload does.
    const doc = self.store.doc(bucketOf(b, self.store.n))
    const blocks = doc.getMap('blocks')
    const m = blocks.get(b) as Loro.LoroMap
    const kept = m.get('text')
    m.free()
    blocks.free()
    const mineText = self.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(b) as string
    if (kept === mineText) continue
    found.texts++
    const copy = randomUUID()
    const cb = bucketOf(copy, self.store.n)
    const cdoc = self.store.doc(cb)
    touch(cdoc, cb)
    const cblocks = cdoc.getMap('blocks')
    const detached = new loro.LoroMap()
    const cm = cblocks.setContainer(copy, detached)
    detached.free()
    cm.set('text', mineText)
    cm.set('created', Date.now())
    cm.set('updated', Date.now())
    cm.free()
    cblocks.free()
    const parent = self.db.prepare(`SELECT parent_id FROM placements WHERE block_id = ? AND parent_id != ? LIMIT 1`).pluck().get(b, LIBRARY_BLOCK_ID) as string
    const { list, entries, doc: pdoc } = listOf(self.store, parent)
    touch(pdoc, bucketOf(parent, self.store.n))
    list.insert(entries.findIndex((e) => e.b === b) + 1, { b: copy })
    list.free()
    written++
  }
  const log: Array<[number, Uint8Array]> = []
  for (const [b, t] of touched) {
    t.doc.commit()
    const update = t.doc.export({ mode: 'update', from: t.from })
    t.from.free()
    self.store.keep(b, update)
    log.push([b, update])
  }
  self.store.trim()
  return { found, written, ms: performance.now() - start, log }
}
