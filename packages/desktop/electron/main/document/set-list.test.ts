// A child list set in the document by the fewest deletes, inserts and moves (`setList`, backlog #1955):
// the same operations as a search of the list from its start for every entry made, in the same order, so
// a merge reads them as it did, and a long list set in time that grows with its length. A write under a
// long page the translator wrote before reads from the index only the rows it changed (backlog #1978).

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bucketOf, generateNKeysBetween, present, type DocumentEntry } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { createBlock } from '../services/block-edits.js'
import { listIn } from './doc-read.js'
import { loro, type Loro } from './loro.js'
import { DocumentReader } from './reader.js'
import { BucketStore } from './store.js'
import { seedBuckets, setList, stretchOf, Translator } from './translator.js'
import { DocumentTriggers } from './triggers.js'

/** The walk as it stood before #1955: each entry searched for from the list's start. */
function setListBySearch(list: Loro.LoroMovableList, target: readonly DocumentEntry[], moved: (b: string) => Partial<DocumentEntry> | null): void {
  const want = new Set(target.map((e) => e.b))
  const cur = entries(list)
  for (let i = cur.length - 1; i >= 0; i--) {
    if (!want.has(present(cur[i]).b)) {
      list.delete(i, 1)
      cur.splice(i, 1)
    }
  }
  const mark = (at: number, r: 1 | undefined) => {
    if ((present(cur[at]).r ?? 0) === (r ?? 0)) return
    const entry: DocumentEntry = { ...present(cur[at]) }
    if (r === 1) entry.r = 1
    else delete entry.r
    list.set(at, value(entry))
    cur[at] = entry
  }
  let prev = -1
  for (const e of target) {
    const j = cur.findIndex((c) => c.b === e.b)
    if (j === -1) {
      const entry: DocumentEntry = { ...e, ...moved(e.b) }
      list.insert(prev + 1, value(entry))
      cur.splice(prev + 1, 0, entry)
      prev++
      continue
    }
    if (j > prev) {
      mark(j, e.r)
      prev = j
      continue
    }
    list.move(j, prev)
    const [moving] = cur.splice(j, 1)
    cur.splice(prev, 0, present(moving))
    mark(prev, e.r)
  }
}

type SetList = (list: Loro.LoroMovableList, target: readonly DocumentEntry[], moved: (b: string) => Partial<DocumentEntry> | null) => unknown

/** An entry as the list holds it, and back. */
const value = (e: DocumentEntry): Loro.Value => ({ ...e })
const entries = (list: Loro.LoroMovableList): DocumentEntry[] => list.toArray().map((v) => v as DocumentEntry)

/** A document whose list holds `start`, written by one peer, and the bytes of what `set` then wrote. */
function written(start: readonly DocumentEntry[], target: readonly DocumentEntry[], set: SetList): { update: Uint8Array; after: DocumentEntry[] } {
  const doc = new loro.LoroDoc()
  doc.setPeerId(7n)
  const list = doc.getMap('lists').ensureMergeableMovableList('parent')
  start.forEach((e, i) => {
    list.insert(i, value(e))
  })
  doc.commit()
  const from = doc.oplogVersion()
  set(list, target, (b) => (b.startsWith('n') ? { from: 'elsewhere' } : null))
  doc.commit()
  const update = doc.export({ mode: 'update', from })
  const after = entries(list)
  list.free()
  from.free()
  doc.free()
  return { update, after }
}

/** A small seeded random source, so a failing case repeats. */
function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const entry = (b: string, r: boolean): DocumentEntry => (r ? { b, r: 1 } : { b })

/**
 * A list of up to 40 entries, each block once, and a few edits of it anywhere: a row moved, taken out, made, or
 * marked otherwise. Rows far apart widen the stretch. An entry the edits leave as it was is the same object in
 * both, as the index's copy of a list keeps it (`index-lists.ts`).
 */
function editedList(seed: number): { start: DocumentEntry[]; target: DocumentEntry[] } {
  const rnd = random(seed)
  const size = Math.floor(rnd() * 40)
  const start = Array.from({ length: size }, (_, i) => entry(`b${i}`, rnd() < 0.2))
  const target = [...start]
  const edits = Math.floor(rnd() * 5)
  for (let k = 0; k < edits; k++) {
    const kind = rnd()
    const i = Math.floor(rnd() * target.length)
    if (kind < 0.3 && target.length > 0) target.splice(Math.floor(rnd() * target.length), 0, ...target.splice(i, 1))
    else if (kind < 0.5 && target.length > 0) target.splice(i, 1)
    else if (kind < 0.8) target.splice(Math.floor(rnd() * (target.length + 1)), 0, entry(`n${seed}-${k}`, rnd() < 0.2))
    else if (target.length > 0) target[i] = entry(present(target[i]).b, present(target[i]).r !== 1)
  }
  return { start, target }
}

describe('setList', () => {
  it('writes the operations the search from the start wrote, in their order, for lists shuffled, cut, grown and marked', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rnd = random(seed)
      const size = Math.floor(rnd() * 24)
      const start = Array.from({ length: size }, (_, i) => entry(`b${i}`, rnd() < 0.2))
      // A block twice in the document's list, as a merge of two computers can leave it.
      if (size > 3 && rnd() < 0.2) start.splice(Math.floor(rnd() * size), 0, { ...present(start[1]) })
      const kept = start.filter(() => rnd() < 0.8).map((e) => entry(e.b, rnd() < 0.2))
      const unique = [...new Map(kept.map((e) => [e.b, e])).values()]
      for (let i = unique.length - 1; i > 0; i--) {
        if (rnd() < 0.3) {
          const j = Math.floor(rnd() * (i + 1))
          ;[unique[i], unique[j]] = [present(unique[j]), present(unique[i])]
        }
      }
      const added = Math.floor(rnd() * 4)
      for (let k = 0; k < added; k++) unique.splice(Math.floor(rnd() * (unique.length + 1)), 0, entry(`n${seed}-${k}`, rnd() < 0.2))
      const before = written(start, unique, setListBySearch)
      const now = written(start, unique, setList)
      expect(now.after, `seed ${seed}`).toEqual(before.after)
      expect(Buffer.from(now.update).equals(Buffer.from(before.update)), `seed ${seed}`).toBe(true)
    }
  })

  it('writes the same operations walking only the stretch where a list and its target differ, each holding a block once (backlog #1978)', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { start, target } = editedList(seed)
      // The stretch found by comparing the blocks, and found by the entries the index's copy kept as they were.
      const byBlocks: SetList = (list, t, moved) => {
        const s = stretchOf(entries(list), t)
        return setList(list, s.target, moved, s.had, s.start)
      }
      // The copy makes each row it puts back a new entry, alike or not: those are compared by their blocks.
      const byBasis: SetList = (list, t, moved) => {
        const s = stretchOf(
          entries(list),
          t.map((e, i) => (i % 7 === seed % 7 ? { ...e } : e)),
          start,
        )
        return setList(list, s.target, moved, s.had, s.start)
      }
      const before = written(start, target, setListBySearch)
      for (const [how, set] of [
        ['by blocks', byBlocks],
        ['by basis', byBasis],
      ] as const) {
        const now = written(start, target, set)
        expect(now.after, `seed ${seed}, ${how}`).toEqual(before.after)
        expect(Buffer.from(now.update).equals(Buffer.from(before.update)), `seed ${seed}, ${how}`).toBe(true)
      }
    }
  })

  it('finds the stretch where a list and its target differ, and none where they are alike', () => {
    const list = [entry('b0', false), entry('b1', false), entry('b2', true), entry('b3', false)]
    expect(stretchOf(list, list)).toEqual({ start: 4, had: [], target: [], after: 0 })
    const marked = [entry('b0', false), entry('b1', true), entry('b2', true), entry('b3', false)]
    expect(stretchOf(list, marked)).toEqual({ start: 1, had: [entry('b1', false)], target: [entry('b1', true)], after: 2 })
    const made = [entry('b0', false), entry('n', false), entry('b1', false), entry('b2', true), entry('b3', false)]
    expect(stretchOf(list, made)).toEqual({ start: 1, had: [], target: [entry('n', false)], after: 3 })
    // By the copy it was written from: the same, found by the entries the copy kept or by their blocks.
    const copy = [present(list[0]), entry('n', false), entry('b1', false), ...list.slice(2)]
    expect(
      stretchOf(
        list.map((e) => ({ ...e })),
        copy,
        list,
      ),
    ).toEqual({ start: 1, had: [], target: [entry('n', false)], after: 3 })
  })

  it('sets the list to its target, with what a new entry was moved from', () => {
    const { after } = written([entry('b0', false), entry('b1', false), entry('b2', true)], [entry('b2', false), entry('n1', false), entry('b0', true)], setList)
    expect(after).toEqual([{ b: 'b2' }, { b: 'n1', from: 'elsewhere' }, { b: 'b0', r: 1 }])
  })

  it('sets a page of 25,000 rows with a row made under its third in under 400 ms (backlog #1955)', () => {
    const rows = Array.from({ length: 25_000 }, (_, i) => entry(`b${i}`, false))
    const target = [...rows.slice(0, 3), entry('n-made', false), ...rows.slice(3)]
    const doc = new loro.LoroDoc()
    doc.setPeerId(7n)
    const list = doc.getMap('lists').ensureMergeableMovableList('parent')
    rows.forEach((e, i) => {
      list.insert(i, value(e))
    })
    doc.commit()
    const t = performance.now()
    setList(list, target, () => null)
    const ms = performance.now() - t
    // The search from the start took 1.35 s here on 2026-12-24 (97 s at 100,000 rows), the walk by counts
    // 61 ms. The build's 100,000-row page is held to its times in e2e/long-page-100k.spec.ts.
    expect(ms).toBeLessThan(400)
    expect(list.length).toBe(25_001)
    expect(entries(list)[3]?.b).toBe('n-made')
    list.free()
    doc.free()
  })

  it('takes from the index only the row a write made, under a page of 25,000 rows it has written (backlog #1978)', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-set-list-'))
    const db = openDatabase(join(root, 'index'))
    const store = new BucketStore(join(root, 'document.db'), 7n)
    try {
      const rows = 25_000
      const page = 'a1978000-0000-4000-b000-000000000001'
      const rowId = (i: number) => `a1978000-0000-4000-a000-${String(i).padStart(12, '0')}`
      const at = Date.UTC(2026, 11, 24, 12)
      const keys = generateNKeysBetween(null, null, rows)
      db.transaction(() => {
        const block = db.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, ?, ?)')
        const place = db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)')
        block.run(page, 'A long page', at, at)
        place.run('p-page', page, null, 'a0', at)
        keys.forEach((key, i) => {
          block.run(rowId(i), `Row ${i}`, at, at)
          place.run(`p-${i}`, rowId(i), page, key, at)
        })
      })()
      const triggers = new DocumentTriggers(db)
      triggers.install()
      const reader = new DocumentReader(db)
      const b = bucketOf(page, store.n)
      seedBuckets(db, reader, store, 7n, [b], { blocks: new Map(), lists: new Map([[b, [page]]]), settings: new Map(), buckets: [b] })
      const translator = new Translator(db, store, reader, 'a-device', () => at)
      const ctx = { db, requestOrgSync: () => {} }
      for (let k = 0; k < 6; k++) {
        createBlock(ctx, `A new row ${k}`, null, page, 'zz', { after: present(keys[3 + k]) })
        const before = translator.indexListCounts()
        translator.translate(triggers.drain())
        const after = translator.indexListCounts()
        // The first write reads the page whole and keeps it; each after it takes the one row it made.
        expect(after.whole - before.whole, `write ${k}: lists read whole`).toBe(k === 0 ? 1 : 0)
        expect(after.patched - before.patched, `write ${k}: rows patched`).toBe(k === 0 ? 0 : 1)
        const inBucket = listIn(store.doc(b), page).map((e) => e.b)
        expect(inBucket.length, `write ${k}`).toBe(rows + k + 1)
        expect(
          inBucket.join() ===
            reader
              .list(page)
              .map((e) => e.b)
              .join(),
          `write ${k}`,
        ).toBe(true)
      }
      // Before #1978, each write read the index's whole list again and built sets over it and the bucket's:
      // 20 to 24 ms a write here (2026-12-24), 130 to 320 ms at 100,000 rows; about 8 ms there now, half of it
      // the bucket's commit. A bound in ms here would pass or fail with the Mac's load: the build's 100,000-row
      // page holds the main process's time around each write (e2e/long-page-100k.spec.ts).
    } finally {
      store.close()
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
