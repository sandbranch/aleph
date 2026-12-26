// The nodes that lost their last place with a node another computer deleted for good (backlog #1956): this computer
// wrote them there, or moved them there, before it heard of the delete. A node with no place stands in no file, so it
// goes to the Trash, filed in the Library, which gives it a heading there. The fourth repair a merge leaves, beside
// the three of `repairs.ts`, and the one that writes the index: every computer makes it alike, and the records follow.
//
// Two ways a node is found. On a computer that held it, the ids of a deleted node's children are written down before
// the index drops the node (`noteStranded`): the drop commits on its own, and a stop right after leaves nothing else
// to say the children were there. On one that never did, the document's child list of a node gone for good names them.

import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, bucketOf, dateOfId, isSchemaContainerKind, yearOfId } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { fileUnderNothing } from '../services/library-filing.js'
import { FIELD_HOLDERS_SQL } from '../services/node-places.js'
import { trashBlock } from '../services/trash.js'
import { listIn, recordIn } from './doc-read.js'
import type { BucketStore } from './store.js'

/** The store's meta key that keeps the ids. */
const STRANDED_META = 'stranded'

/** The nodes a part of a landing take puts in the Trash, in one transaction. */
const STRANDED_PART = 20

/** The ids written down and yet to be looked at. */
export function strandedIds(store: BucketStore): string[] {
  const raw = store.meta(STRANDED_META)
  return raw === null ? [] : (JSON.parse(raw) as string[])
}

/** The children of the nodes `gone`, which the index is about to drop, written down: those the document still keeps. */
export function noteStranded(db: Database, store: BucketStore, gone: readonly string[]): void {
  if (gone.length === 0) return
  const going = new Set(gone)
  const children = statement(db, 'SELECT DISTINCT block_id FROM placements WHERE parent_id IN (SELECT value FROM json_each(?))', { pluck: true }).all(
    JSON.stringify(gone),
  ) as string[]
  const left = children.filter((id) => !going.has(id) && recordIn(store.doc(bucketOf(id, store.n)), id) !== null)
  if (left.length > 0) store.setMeta(STRANDED_META, JSON.stringify([...new Set([...strandedIds(store), ...left])]))
}

/** Whether `id`'s record was deleted, as against never seen: a delete leaves its writer's mark in the bucket. */
function deletedForGood(store: BucketStore, id: string): boolean {
  // An empty year, month or day keeps no record, and comes back with its first row.
  if (dateOfId(id) !== null || yearOfId(id) !== null) return false
  const blocks = store.doc(bucketOf(id, store.n)).getMap('blocks')
  try {
    return blocks.get(id) === undefined && blocks.getLastEditor(id) !== undefined
  } finally {
    blocks.free()
  }
}

/** The blocks the document lists under a node gone for good, of the lists a take left waiting. */
function listedUnderGone(db: Database, store: BucketStore, waiting: readonly string[]): string[] {
  const held = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
  return waiting
    .filter((parent) => held.get(parent) === undefined && deletedForGood(store, parent))
    .flatMap((parent) => listIn(store.doc(bucketOf(parent, store.n)), parent).map((e) => e.b))
}

/**
 * `id` in the Trash and filed in the Library, unless it is gone, stands
 * somewhere else, is a value or schema, which have no such place, or is a
 * Calendar node. A pin is a link line, no home. One in the Trash already
 * keeps its time there. A tag's Template or a property's Options made while
 * the other computer deleted the tag or the property is only their list: it
 * goes for good, and its rows are what is kept. Gives the blocks written.
 */
function toTheTrash(db: Database, id: string): string[] {
  const block = statement(db, 'SELECT kind FROM blocks WHERE id = ?').get(id) as { kind: string | null } | undefined
  if (block === undefined) return []
  const placed = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id IS NOT ?', { pluck: true }).get(id, FAVORITES_BLOCK_ID)
  if (placed !== undefined || statement(db, FIELD_HOLDERS_SQL, { pluck: true }).get(id) !== undefined) return []
  if (isSchemaContainerKind(block.kind)) {
    const rows = statement(db, 'SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position', { pluck: true }).all(id) as string[]
    statement(db, 'DELETE FROM blocks WHERE id = ?').run(id)
    return [id, ...rows.flatMap((row) => toTheTrash(db, row))]
  }
  if (!fileUnderNothing(db, id)) return []
  // A row there that says it lies under another node says nothing of this one: that node is gone.
  if (statement(db, 'SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NULL', { pluck: true }).get(id) === undefined)
    trashBlock({ db, requestOrgSync: () => {} }, id)
  return [id]
}

/** Whether a take has nodes to look at: `waiting` are the lists it left waiting (`Applied.waiting`). */
export function strandedAfter(db: Database, store: BucketStore, waiting: readonly string[]): string[] {
  return [...new Set([...strandedIds(store), ...listedUnderGone(db, store, waiting)])]
}

/** The repair, a few of `ids` a unit: the nodes with no place left, into the Trash; gives the blocks it wrote. */
export function* trashStranded(db: Database, store: BucketStore, ids: readonly string[]): Generator<void, string[], void> {
  const wrote: string[] = []
  for (let i = 0; i < ids.length; i += STRANDED_PART) {
    db.transaction(() => {
      for (const id of ids.slice(i, i + STRANDED_PART)) wrote.push(...toTheTrash(db, id))
    })()
    yield
  }
  store.setMeta(STRANDED_META, null)
  // An empty one went for good, as any empty row does.
  const inTrash = statement(db, 'SELECT COUNT(*) FROM trash WHERE block_id IN (SELECT value FROM json_each(?))', { pluck: true }).get(
    JSON.stringify(wrote),
  ) as number
  if (inTrash > 0) console.log(`[document] ${inTrash} ${inTrash === 1 ? 'node' : 'nodes'} written under one another device deleted for good, now in the Trash`)
  return wrote
}
