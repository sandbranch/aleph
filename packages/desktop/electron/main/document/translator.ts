// The writes into the buckets (EA13, docs/plans/ea13-devices-in-sync.md, §3).
// Once a call has answered the window, the translator reads again from the
// index each record, list and settings row the document's triggers named,
// and sets it in its bucket where it differs: a record's keys, a child list
// brought to the index's order by the fewest moves, inserts and deletes, a
// move between parents a delete and an insert naming where it came from.
// Each bucket it touched commits once, and its update waits in the store's
// outbox for the device's log.
//
// The seed writes through the same functions into empty buckets, so a
// document the session wrote and one seeded from the files hold the same.

import { createHash } from 'node:crypto'
import type { Database, Statement } from 'better-sqlite3'
import {
  DAYS_BLOCK_ID,
  DOCUMENT_ROOTS,
  LIBRARY_BLOCK_ID,
  bucketOf,
  entryOrigin,
  formatOrgLink,
  type DocumentEntry,
  type DocumentField,
  present,
  now as clockNow,
} from '@aleph/shared'
import { loro, release, type Loro } from './loro.js'
import { listIn, recordIn, rowsIn, same } from './doc-read.js'
import { SETTINGS, type BlockRecord, type DocumentReader, type SettingsRow, type SettingsTable } from './reader.js'
import type { BucketStore, Projection } from './store.js'
import { mergeList, mergeRecord, mergeRows } from './three-way.js'
import type { DocumentChanges } from './triggers.js'
import { statement } from '../db/statements.js'
import { readWaiting } from './waiting.js'
import { KeptLists, type KeptList } from './kept-lists.js'
import { IndexLists, type IndexListCounts } from './index-lists.js'

/**
 * A record's hash, as its projection keeps it: the same read from the index
 * or from the document, which hold its keys in orders of their own.
 */
export function recordHash(rec: BlockRecord): string {
  return createHash('sha1')
    .update(JSON.stringify(inOrder([rec.own, [...rec.tags].sort(), Object.fromEntries(rec.fields)])))
    .digest('base64')
}

/** A value with every object's keys in order. */
function inOrder(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(inOrder)
  if (v === null || typeof v !== 'object') return v
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, inOrder((v as Record<string, unknown>)[k])]),
  )
}

/** What is in one list and not the other. */
function apart(a: readonly string[], b: readonly string[]): string[] {
  return [...a.filter((x) => !b.includes(x)), ...b.filter((x) => !a.includes(x))]
}

/** Whether `map` holds `key`, its handle let go. */
function holds(map: Loro.LoroMap, key: string): boolean {
  const v = map.get(key)
  release(v)
  return v !== undefined
}

// --- records ------------------------------------------------------------------------

/** A block's record set to what the index holds; null takes it away. */
/** A block's record set to `rec`, key by key where it differs; true when its text was set. */
export function writeRecord(doc: Loro.LoroDoc, id: string, rec: BlockRecord | null): boolean {
  const blocks = doc.getMap('blocks')
  try {
    if (rec === null) {
      if (holds(blocks, id)) blocks.delete(id)
      return false
    }
    // Mergeable: a day two devices make apart is one record (§2).
    const m = blocks.ensureMergeableMap(id)
    let text = false
    try {
      for (const k of m.keys()) {
        if (k === 'tags' || k === 'fields') continue
        if (!(k in rec.own)) {
          m.delete(k)
          if (k === 'text') text = true
        }
      }
      for (const [k, v] of Object.entries(rec.own)) {
        const had = m.get(k)
        if (!same(had, v)) {
          m.set(k, v as Loro.Value)
          if (k === 'text') text = true
        }
      }
      writeTags(m, rec.tags)
      writeFields(m, rec.fields)
    } finally {
      m.free()
    }
    return text
  } finally {
    blocks.free()
  }
}

/** The edited time `id`'s record holds; undefined for no record, or one that keeps no time. */
function updatedIn(doc: Loro.LoroDoc, id: string): number | undefined {
  const blocks = doc.getMap('blocks')
  try {
    const m = blocks.get(id) as Loro.LoroMap | undefined
    if (m === undefined) return undefined
    try {
      const at = m.get('updated')
      return typeof at === 'number' ? at : undefined
    } finally {
      release(m)
    }
  } finally {
    blocks.free()
  }
}

/** `id`'s record's edited time set to `at`, and nothing else. The record is there: `updatedIn` read its time. */
function setUpdated(doc: Loro.LoroDoc, id: string, at: number): void {
  const blocks = doc.getMap('blocks')
  try {
    const m = blocks.ensureMergeableMap(id)
    try {
      m.set('updated', at)
    } finally {
      m.free()
    }
  } finally {
    blocks.free()
  }
}

function writeTags(m: Loro.LoroMap, tags: readonly string[]): void {
  const had = m.get('tags') as Loro.LoroMap | undefined
  if (had === undefined && tags.length === 0) return
  release(had)
  const t = m.ensureMergeableMap('tags')
  try {
    const want = new Set(tags)
    for (const k of t.keys()) if (!want.has(k)) t.delete(k)
    for (const k of tags) if (t.get(k) === undefined) t.set(k, 1)
  } finally {
    t.free()
  }
}

function writeFields(m: Loro.LoroMap, fields: ReadonlyMap<string, DocumentField>): void {
  const had = m.get('fields') as Loro.LoroMap | undefined
  if (had === undefined && fields.size === 0) return
  release(had)
  const f = m.ensureMergeableMap('fields')
  try {
    for (const k of f.keys()) if (!fields.has(k)) f.delete(k)
    for (const [k, v] of fields) if (!same(f.get(k), v)) f.set(k, v as unknown as Loro.Value)
  } finally {
    f.free()
  }
}

// --- lists --------------------------------------------------------------------------

/**
 * The index's entries for a list, `target`, with the entries of the
 * document's list `cur` whose block `waits` for an import to bring it
 * (#111, `Applied.awaited`): each after the entry it follows in `cur`, or
 * first. The index writes such a list without them, so an edit to it would
 * otherwise take them out of the document on every computer.
 */
export function withWaiting(cur: readonly DocumentEntry[], target: readonly DocumentEntry[], waits: (b: string) => boolean): DocumentEntry[] {
  const out = [...target]
  const has = new Set(out.map((e) => e.b))
  cur.forEach((e, i) => {
    if (has.has(e.b) || !waits(e.b)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((o) => o.b === present(cur[j]).b)
      if (k !== -1) {
        at = k + 1
        break
      }
    }
    out.splice(at, 0, e)
    has.add(e.b)
  })
  return out
}

/**
 * How many entries stand at a list's slots, summed over the slots before
 * one in a logarithmic number of steps (a Fenwick tree). `setList` asks it
 * where an entry stands now: before, it searched the list from its start
 * for every entry, which cost a page of 100,000 rows some 30 s of the main
 * process at each Enter (backlog #1955, E46).
 */
class SlotCounts {
  private readonly tree: Int32Array
  constructor(size: number) {
    this.tree = new Int32Array(size + 1)
  }
  add(slot: number, by: number): void {
    for (let i = slot + 1; i < this.tree.length; i += i & -i) this.tree[i] = (this.tree[i] ?? 0) + by
  }
  /** The entries standing at the slots before `slot`. */
  before(slot: number): number {
    let sum = 0
    for (let i = slot; i > 0; i -= i & -i) sum += this.tree[i] ?? 0
    return sum
  }
}

/**
 * A movable list set to `target`, in order, by the fewest deletes, inserts
 * and moves. A new entry takes what `moved` gives it: where it came from.
 * With `start`, `had` and `target` are a stretch of the list from there
 * (`stretchOf`), and the list's entries around it stay where they are.
 *
 * The walk keeps the entries placed so far at the list's front, each new
 * one just after the one before it (`prev`), and leaves every entry not yet
 * placed where it stood, in its order. So an entry's index now is the count
 * of entries at the slots before its own, where slot 0 holds the entries
 * placed before the walk kept any where it stood, and slot `o + 1` the entry
 * that stood at `o`, with the entries placed after it once it was kept.
 *
 * `had` is the list as it stands, when the caller read it already or kept
 * it (`KeptLists`). The answer is `target` as written, each entry as the
 * list now holds it: with what `moved` gave it, or the stamps it kept.
 */
export function setList(
  list: Loro.LoroMovableList,
  target: readonly DocumentEntry[],
  moved: (b: string) => Partial<DocumentEntry> | null,
  had: readonly DocumentEntry[] = list.toArray() as unknown as DocumentEntry[],
  start = 0,
): DocumentEntry[] {
  const want = new Set(target.map((e) => e.b))
  const all = had
  for (let i = all.length - 1; i >= 0; i--) if (!want.has(present(all[i]).b)) list.delete(start + i, 1)
  const cur = all.filter((e) => want.has(e.b))
  // Where each block first stood; a block twice in the list is found at its first, as a search from the start finds it.
  const stood = new Map<string, number>()
  cur.forEach((e, o) => {
    if (!stood.has(e.b)) stood.set(e.b, o)
  })
  const counts = new SlotCounts(cur.length + 1)
  for (let o = 0; o < cur.length; o++) counts.add(o + 1, 1)
  // A reference's mark set where it changed.
  const mark = (o: number, at: number, r: 1 | undefined) => {
    if ((present(cur[o]).r ?? 0) === (r ?? 0)) return
    const entry: DocumentEntry = { ...present(cur[o]) }
    if (r === 1) entry.r = 1
    else delete entry.r
    list.set(start + at, entry as unknown as Loro.Value)
    cur[o] = entry
  }
  let prev = -1
  let slot = 0
  const out: DocumentEntry[] = []
  for (const e of target) {
    const o = stood.get(e.b)
    if (o === undefined) {
      const entry: DocumentEntry = { ...e, ...moved(e.b) }
      list.insert(start + prev + 1, entry as unknown as Loro.Value)
      counts.add(slot, 1)
      prev++
      out.push(entry)
      continue
    }
    stood.delete(e.b)
    const j = counts.before(o + 1)
    if (j > prev) {
      mark(o, j, e.r)
      prev = j
      slot = o + 1
    } else {
      // Before the previous entry: moved down to just after it.
      list.move(start + j, start + prev)
      counts.add(o + 1, -1)
      counts.add(slot, 1)
      mark(o, prev, e.r)
    }
    out.push(present(cur[o]))
  }
  return out
}

/** Where a list and its target differ: from `start`, the list's `had` set to `target`, with `after` entries past it alike in both. */
export interface Stretch {
  start: number
  had: readonly DocumentEntry[]
  target: readonly DocumentEntry[]
  after: number
}

/** Two entries alike: the same block, marked a reference or not alike. */
const alike = (x: DocumentEntry, y: DocumentEntry): boolean => x.b === y.b && (x.r ?? 0) === (y.r ?? 0)

/**
 * The stretch where a list and its target differ, both holding each block
 * once (backlog #1978): the entries before it and after it are alike in
 * both. The whole walk leaves those where they stand and writes nothing for
 * them, and no block of the stretch stands outside it in either, so
 * `setList` given the stretch alone writes the whole walk's operations, in
 * its order (`set-list.test.ts`). A list that holds a block twice has no
 * such stretch: a block there can stand both inside and outside it.
 *
 * `basis`, when given, is the copy of the index's list `had` was written
 * from, which holds `had`'s blocks entry by entry. The copy keeps each entry
 * it didn't change as the same object, so an entry of the target that is the
 * copy's own there is alike with no compare of its block: a page of 100,000
 * rows compared by their blocks cost about 5 ms a write.
 */
export function stretchOf(had: readonly DocumentEntry[], target: readonly DocumentEntry[], basis: readonly DocumentEntry[] | null = null): Stretch {
  const same = (i: number, j: number) => (basis !== null && basis[i] === target[j]) || alike(present(had[i]), present(target[j]))
  const most = Math.min(had.length, target.length)
  let start = 0
  while (start < most && same(start, start)) start++
  let after = 0
  while (after < most - start && same(had.length - 1 - after, target.length - 1 - after)) after++
  return { start, had: had.slice(start, had.length - after), target: target.slice(start, target.length - after), after }
}

/** The movable list of `parent` in its bucket; made only when it will hold entries. */
export function listOf(doc: Loro.LoroDoc, parent: string, make: boolean): Loro.LoroMovableList | undefined {
  const lists = doc.getMap('lists')
  try {
    const had = lists.get(parent) as Loro.LoroMovableList | undefined
    if (had !== undefined || !make) return had
    return lists.ensureMergeableMovableList(parent)
  } finally {
    lists.free()
  }
}

// --- settings -----------------------------------------------------------------------

/** The rows of `table` belonging to `owner` set to `rows`. */
export function writeSettings(doc: Loro.LoroDoc, table: SettingsTable, owner: string, rows: readonly SettingsRow[]): void {
  const map = doc.getMap(table.table)
  try {
    const want = new Map(rows.map((r) => [r.key, r.value]))
    if (table.key.length === 1 || table.owner === null) {
      // The owner's row is its one key: the bucket's other keys aren't read,
      // which at a million graph nodes are some 240 a bucket (EA14d, part 5).
      if (!want.has(owner) && map.get(owner) !== undefined) map.delete(owner)
    } else {
      for (const k of map.keys()) if (k.startsWith(`${owner}/`) && !want.has(k)) map.delete(k)
    }
    for (const [k, v] of want) if (!same(map.get(k), v)) map.set(k, v as Loro.Value)
  } finally {
    map.free()
  }
}

// --- the translator -----------------------------------------------------------------

export interface Translated {
  /** The buckets whose state changed. */
  buckets: number[]
  /** The buckets loaded for it. */
  loaded: number
}

/**
 * A take landing in slices (EA15b part 7, docs/plans/ea15-the-budgets.md):
 * the import is in the buckets, and the index has yet to take part of it.
 * A record, list or settings row the index has yet to take reads there as
 * it stood before the import, so what this device wrote to it meanwhile is
 * read against the bucket as it stood before the import too, and written
 * there as an edit made beside the import, which the bucket then merges as
 * it merges another device's. Read against the bucket as it stands, the
 * same write would say this device took back everything the import brought
 * to that record or list.
 */
export interface Beside {
  /** Whether the take has still to write this record, list or settings row (`table`'s, by its owner) into the index. */
  pending(what: 'record' | 'list' | 'settings', id: string, table?: string): boolean
  /** `b` as it stood before the import; null for a bucket the import left as it was. */
  before(b: number): Loro.LoroDoc | null
  /** `b`'s copy from before the import took edits. */
  wrote(b: number): void
  /** A rejoin landing (#1378): the index's value, when the rejoin began, of a name the take has still to write. */
  was?: {
    record(id: string): BlockRecord | null | undefined
    list(parent: string): DocumentEntry[] | undefined
    rows(table: string, owner: string): SettingsRow[] | undefined
  }
  /** A text both sides changed, for the landing's `keepLost`: this device's, and when the other's was made. */
  lost?(id: string, mine: string, theirsAt: number): void
}

/**
 * A rejoin landing (#1378): each record, list and settings row the take has
 * still to write into the index, merged three ways (`three-way.ts`) against
 * the index's value when the rejoin began, so a write of yours keeps your
 * edit and the other computer's; written into the bucket itself.
 */
function againstWas(
  beside: Beside,
  was: NonNullable<Beside['was']>,
  read: { records: Map<string, BlockRecord | null>; lists: Map<string, readonly DocumentEntry[]>; settings: Array<[SettingsTable, string, SettingsRow[]]> },
  docOf: (id: string) => Loro.LoroDoc,
): void {
  for (const [id, rec] of read.records) {
    const before = beside.pending('record', id) ? was.record(id) : undefined
    if (before !== undefined) read.records.set(id, againstWasRecord(beside, { id, before, rec }, recordIn(docOf(id), id)))
  }
  for (const [parent, target] of read.lists) {
    const before = beside.pending('list', parent) ? was.list(parent) : undefined
    if (before !== undefined) read.lists.set(parent, mergeList(before, target, listIn(docOf(parent), parent)))
  }
  for (const entry of read.settings) {
    const [table, owner, rows] = entry
    const before = beside.pending('settings', owner, table.table) ? was.rows(table.table, owner) : undefined
    if (before !== undefined) entry[2] = mergeRows(before, rows, rowsIn(docOf(owner), table, owner))
  }
}

/** One record of a rejoin landing merged three ways; a text both sides changed goes to `lost`. */
function againstWasRecord(
  beside: Beside,
  r: { id: string; before: BlockRecord | null; rec: BlockRecord | null },
  bucket: BlockRecord | null,
): BlockRecord | null {
  const merged = mergeRecord(r.before, r.rec, bucket)
  if (merged.text !== undefined) beside.lost?.(r.id, merged.text.mine, Number(bucket?.own['updated'] ?? 0))
  return merged.value
}

/** Where a list is written: its bucket, the bucket's version before this pass, and whether it is the copy from before a take's import. */
interface ListSlot {
  doc: Loro.LoroDoc
  frontiers: Loro.OpId[]
  before: boolean
}

/**
 * A list to write: as it stands (`had`), the stretch the write walks, whether
 * its target holds each block once, and the index's copy it is written from.
 */
interface ListPlan {
  parent: string
  list: Loro.LoroMovableList
  slot: ListSlot
  had: readonly DocumentEntry[]
  stretch: Stretch
  once: boolean
  basis: readonly DocumentEntry[] | null
}

export class Translator {
  /** The long lists as this translator wrote them last (#1955). */
  private readonly kept = new KeptLists()
  /** The long lists as the index holds them, kept by change (#1978). */
  private readonly indexLists: IndexLists
  /** The rows whose text holds a mention of a block with a given label. */
  private readonly mentioning: Statement
  /** The trails with an end naming a block with a given label. */
  private readonly trailsNaming: Statement
  /** The holders of the values naming a block with a label of their own: an empty one always follows. */
  private readonly ownLabelled: Statement
  /** A block's parents. */
  private readonly parents: Statement
  /** What a row's text links to. */
  private readonly linked: Statement
  /** A block's children. */
  private readonly children: Statement
  /** The blocks a tag's name is on: its carriers, and its template copies. */
  private readonly carriers: Statement
  /** The blocks under a parent that stand in more than one place. */
  private readonly clonesUnder: Statement
  /** The tags that extend a tag, or take it for their children: what they read leaves it out while it is in the trash. */
  private readonly linkingTag: Statement

  constructor(
    private readonly db: Database,
    private readonly store: BucketStore,
    private readonly reader: DocumentReader,
    /** Who a move's entry names: this device. */
    private readonly device: string,
    /** When a move's entry says it was made. */
    private readonly now: () => number = clockNow,
  ) {
    this.indexLists = new IndexLists(db, reader)
    this.mentioning = db
      .prepare(
        `SELECT l.source_id FROM block_links l JOIN blocks b ON b.id = l.source_id
          WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block' AND instr(b.content, ?) > 0`,
      )
      .pluck()
    this.parents = db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').pluck()
    this.children = db.prepare('SELECT block_id FROM placements WHERE parent_id = ?').pluck()
    this.carriers = db.prepare('SELECT block_id FROM block_tags WHERE tag = ? AND implied = 0 UNION SELECT id FROM blocks WHERE template_tag = ?').pluck()
    this.clonesUnder = db
      .prepare(
        'SELECT p.block_id FROM placements p WHERE p.parent_id = ? AND EXISTS (SELECT 1 FROM placements q WHERE q.block_id = p.block_id AND q.id != p.id)',
      )
      .pluck()
    this.linkingTag = db
      .prepare("SELECT 'tag_extends', tag_id FROM tag_extends WHERE parent_id = ? UNION SELECT 'tag_children', tag_id FROM tag_children WHERE child_id = ?")
      .raw()
    this.linked = db.prepare("SELECT DISTINCT target FROM block_links WHERE source_kind = 'block' AND source_id = ?").pluck()
    this.trailsNaming = db.prepare('SELECT block_id FROM block_trails WHERE (from_id = ? AND from_label = ?) OR (to_id = ? AND to_label = ?)').pluck()
    this.ownLabelled = db
      .prepare(
        "SELECT DISTINCT bp.block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id = ? AND v.value != ''",
      )
      .pluck()
  }

  /** What the index's copies of long lists spared, counted (`IndexLists.counts`): for tests. */
  indexListCounts(): IndexListCounts {
    return this.indexLists.counts()
  }

  /**
   * The changes, read from the index and written into their buckets, each
   * bucket committed once. With `beside`, a take is landing: what it has
   * still to write into the index is written into the bucket as it stood
   * before the import, and merged from there.
   */
  translate(changes: DocumentChanges, beside?: Beside): Translated {
    const reader = this.reader
    reader.begin()
    const get = (kind: string): ReadonlySet<string> => changes.get(kind) ?? new Set()

    // What the index holds now, by id.
    const blocks = new Set(get('block'))
    const holder = statement(this.db, 'SELECT block_id FROM block_properties WHERE id = ?', { pluck: true })
    for (const row of get('value')) {
      const h = holder.get(row) as string | undefined
      if (h !== undefined) blocks.add(h)
    }
    // A block whose edited time alone moved (#1931): its record's time is
    // set alone, below, with no read of the record. One a landing take has
    // still to write is read whole, the one way that writes beside the import.
    const timeOnly = new Set<string>()
    for (const id of get('edited')) {
      if (beside?.pending('record', id) === true) blocks.add(id)
      else if (!blocks.has(id)) timeOnly.add(id)
    }
    const trails = new Set(get('s:block_trails'))
    // A tag's name that may name another tag block now: its carriers and
    // template copies read it again, and every block it could name has its
    // bindings read again.
    const tagNames = new Set(get('tagName'))
    for (const name of get('tagIdentity')) {
      tagNames.add(name)
      for (const id of this.carriers.all(name, name) as string[]) blocks.add(id)
    }
    const listed = new Set([...get('list')].filter((p) => p !== LIBRARY_BLOCK_ID))
    // A parent whose list changed, or one of whose rows went in or out of
    // the trash: its record may be written or not now (a value's line with a
    // child under it, a day with its first row or its last).
    for (const parent of listed) if (parent !== DOCUMENT_ROOTS) blocks.add(parent)
    for (const id of get('s:trash')) for (const parent of this.parents.all(id) as string[]) blocks.add(parent)
    // A value's block in or out of the trash: in it, it is no line of its
    // holder's (`ownLine`), so it and its holders are read again, below. It
    // goes there with the one row whose field holds it (#1406).
    for (const id of get('s:trash')) if (reader.hasHolders(id)) blocks.add(id)
    // A clone placed under a block in or out of the trash: the place its
    // heading is written under may be another now.
    for (const id of get('s:trash')) for (const clone of this.clonesUnder.all(id) as string[]) blocks.add(clone)
    // A tag in or out of the trash: the tags that extend it or take it for
    // their children read it again (`SETTINGS`' where).
    const owners = new Map<string, Set<string>>()
    for (const id of get('s:trash')) {
      for (const [table, tag] of this.linkingTag.all(id, id) as Array<[string, string]>) {
        let set = owners.get(table)
        if (set === undefined) owners.set(table, (set = new Set(get(`s:${table}`))))
        set.add(tag)
      }
    }
    // A block whose names changed: the rows holding a label one name gives
    // and the other doesn't read it differently now, as following or as
    // their own (a rename's relabel, a node turned into code, an edit in
    // the file).
    for (const id of [...blocks]) {
      const was = this.store.projection(id)?.names
      if (was === undefined) continue
      const now = reader.names(id)
      if (now === was) continue
      const [mentionsWere, valuesWere] = JSON.parse(was) as [string[], string[]]
      const [mentionsNow, valuesNow] = JSON.parse(now) as [string[], string[]]
      for (const label of apart(mentionsWere, mentionsNow)) {
        for (const row of this.mentioning.all(id, formatOrgLink(id, label)) as string[]) blocks.add(row)
        for (const trail of this.trailsNaming.all(id, label, id, label) as string[]) trails.add(trail)
      }
      // A value's label reads against a name flattened as the files write
      // it, so the holders are found by having a label of their own, never
      // by the label's text (EA15b part 2d).
      if (apart(valuesWere, valuesNow).length > 0) for (const h of this.ownLabelled.all(id) as string[]) blocks.add(h)
    }
    // What a row links to, where a link decides whether it is written (a
    // day, a value's block): a row trashed, restored or turned into code
    // links no more, or again. The trash takes a row and gives it back with
    // its links in the index, so such a row is named by the trash alone
    // (backlog #1861).
    for (const id of new Set([...blocks, ...get('s:trash')])) {
      for (const target of this.linked.all(id) as string[]) {
        if (reader.calendarDepth(target) !== null || reader.hasHolders(target)) blocks.add(target)
      }
    }
    // A value's block written as the value's line is its holders' to keep:
    // a change to it, or to what makes it one, is theirs too. A node the
    // document keeps a record of, that is no line now, was none before (a
    // block with a line has no record), so it reaches its holders through
    // its names alone, above (EA15b part 2d).
    for (const id of [...blocks]) {
      if (reader.ownLine(id) === null && this.store.projection(id) !== undefined) continue
      for (const h of reader.holdersOf(id)) blocks.add(h)
    }
    // A block placed in the calendar or taken out of it: the months and days
    // under it are the calendar's to leave out, or no more.
    for (const id of get('calendar')) {
      let level = [id]
      for (let depth = 0; depth < 2 && level.length > 0; depth++) {
        const next: string[] = []
        for (const parent of level) {
          listed.add(parent)
          for (const child of this.children.all(parent) as string[]) {
            blocks.add(child)
            next.push(child)
          }
        }
        level = next
      }
    }
    // A year, month or day is written while something under it is: the ones
    // above a changed calendar block, and their lists, are read again.
    for (const id of [...blocks]) {
      if (reader.calendarDepth(id) === null) continue
      for (const up of reader.calendarAbove(id)) {
        blocks.add(up)
        listed.add(up)
      }
      listed.add(DAYS_BLOCK_ID)
    }
    // A block read whole writes its time with the rest.
    for (const id of blocks) timeOnly.delete(id)

    const loadsBefore = this.store.loads
    // By bucket; a bucket as it stood before a take's import under `-(b + 1)`.
    const touched = new Map<number, { doc: Loro.LoroDoc; from: Loro.VersionVector; frontiers: Loro.OpId[]; b: number; before: boolean }>()
    const slotFor = (id: string, what: 'record' | 'list' | 'settings', table?: string): number => {
      const b = bucketOf(id, this.store.n)
      const before = beside !== undefined && beside.pending(what, id, table) ? beside.before(b) : null
      const slot = before === null ? b : -(b + 1)
      if (!touched.has(slot)) {
        const doc = before ?? this.store.doc(b)
        touched.set(slot, { doc, from: doc.oplogVersion(), frontiers: doc.oplogFrontiers(), b, before: before !== null })
      }
      return slot
    }
    const docFor = (id: string, what: 'record' | 'list' | 'settings', table?: string) => present(touched.get(slotFor(id, what, table))).doc

    // Each record read again, and written where it reads differently from
    // what the document holds.
    const records = new Map<string, BlockRecord | null>()
    const projections = new Map<string, Projection | null>()
    const readWhole = (id: string): void => {
      const rec = reader.block(id)
      const was = this.store.projection(id)
      const hash = rec === null ? null : recordHash(rec)
      if ((was?.hash ?? null) === hash) {
        if (rec !== null && present(was).names !== reader.names(id)) projections.set(id, { hash: present(hash), names: reader.names(id) })
        return
      }
      records.set(id, rec)
      projections.set(id, rec === null ? null : { hash: present(hash), names: reader.names(id) })
    }
    for (const id of blocks) readWhole(id)
    // A time alone: read in one statement, and set where the bucket reads
    // another minute. A block the index or the bucket holds no record of,
    // or whose record keeps no time, is read whole: this path makes no
    // record, and leaves none half written.
    const stamped = new Map<string, number>()
    const times = reader.updatedTimes([...timeOnly])
    for (const id of timeOnly) {
      const at = times.get(id)
      const had = at === undefined ? undefined : updatedIn(docFor(id, 'record'), id)
      if (at === undefined || had === undefined) readWhole(id)
      else if (had !== at) stamped.set(id, at)
    }
    const lists = new Map<string, readonly DocumentEntry[]>()
    for (const parent of listed) if (parent !== LIBRARY_BLOCK_ID) lists.set(parent, this.indexLists.read(parent))
    const settings: Array<[SettingsTable, string, SettingsRow[]]> = []
    for (const table of SETTINGS) {
      const of =
        table.table === 'tag_properties'
          ? [...tagNames].flatMap((name) => reader.tagOwners(name))
          : table.table === 'block_trails'
            ? [...trails]
            : [...(owners.get(table.table) ?? get(`s:${table.table}`))]
      for (const owner of new Set(of)) settings.push([table, owner, reader.settings(table, owner)])
    }

    // The writes.
    if (beside?.was !== undefined) againstWas(beside, beside.was, { records, lists, settings }, (id) => this.store.doc(bucketOf(id, this.store.n)))
    // A text this device sets is its own until another device is known to have seen it (§5).
    const texted = new Map<number, string[]>()
    for (const [id, rec] of records) {
      const slot = slotFor(id, 'record')
      if (!writeRecord(present(touched.get(slot)).doc, id, rec) || rec === null) continue
      const ids = texted.get(slot)
      if (ids === undefined) texted.set(slot, [id])
      else ids.push(id)
    }
    // A time set alone: the projection follows the bucket, so a later read whole that comes back to an earlier state is written.
    for (const [id, at] of stamped) {
      const doc = docFor(id, 'record')
      setUpdated(doc, id, at)
      projections.set(id, { hash: recordHash(present(recordIn(doc, id))), names: this.store.projection(id)?.names ?? reader.names(id) })
    }
    this.writeLists(lists, (parent) => present(touched.get(slotFor(parent, 'list'))))
    for (const [table, owner, rows] of settings) writeSettings(docFor(owner, 'settings', table.table), table, owner, rows)

    // The commits, and what each bucket keeps.
    const changed: number[] = []
    const at = this.now()
    this.store.transaction(() => {
      for (const [id, p] of projections) this.store.project(id, p)
      // A bucket's own edits first: its update then holds none of those merged from its copy.
      for (const [slot, t] of [...touched].sort(([, x], [, y]) => Number(x.before) - Number(y.before))) {
        t.doc.commit()
        if (t.doc.cmpFrontiers(t.frontiers, t.doc.oplogFrontiers()) !== 0) {
          const update = t.doc.export({ mode: 'update', from: t.from })
          if (t.before) {
            // Written beside a take's import: the bucket merges it, as it merges another device's.
            this.store.doc(t.b).import(update)
            present(beside).wrote(t.b)
          }
          this.store.keep(t.b, update)
          if (!changed.includes(t.b)) changed.push(t.b)
          const ids = texted.get(slot)
          if (ids !== undefined) {
            // The copy from before an import writes as a peer of its own.
            const peer = t.doc.peerIdStr
            const version = t.doc.oplogVersion()
            const counter = (version.get(peer) ?? 0) - 1
            version.free()
            for (const id of ids) this.store.setOwnText(id, { peer, counter, at })
          }
        }
        t.from.free()
      }
    })
    this.kept.settle()
    const loaded = this.store.loads - loadsBefore
    this.store.trim()
    return { buckets: changed, loaded }
  }

  /**
   * Each named list set to the index's children. A block taken out of one
   * list and put in another by these writes was moved: its new entry names
   * the parent it left, when, and this device (EA7, Moves), and the place
   * it continues (`o`, EA13b). Another entry of the block that claims that
   * place too is from before: it is a clone's now, and loses its stamp, so
   * no merge reads the two as one row moved two ways.
   */
  private writeLists(lists: ReadonlyMap<string, readonly DocumentEntry[]>, slotOf: (id: string) => ListSlot): void {
    this.kept.begin()
    const left = new Map<string, { parent: string; origin: string }>()
    const plans = this.listPlans(lists, slotOf, left)
    const stamp = { t: this.now(), p: this.device }
    const moved = new Map<string, { to: string; origin: string }>()
    for (const { parent, list, slot, had, stretch, once, basis } of plans) {
      try {
        const set = setList(
          list,
          stretch.target,
          (b) => {
            const from = left.get(b)
            if (from === undefined) return null
            moved.set(b, { to: parent, origin: from.origin })
            return from.origin === from.parent ? { from: from.parent, ...stamp } : { from: from.parent, o: from.origin, ...stamp }
          },
          stretch.had,
          stretch.start,
        )
        const written = stretch.start === 0 && stretch.after === 0 ? set : had.slice(0, stretch.start).concat(set, had.slice(had.length - stretch.after))
        // A block twice in the list or the target leaves no stretch to walk: such a list is read again.
        this.kept.wrote(parent, slot.doc, slot.before || !once || list.length !== written.length ? null : written, basis)
      } finally {
        list.free()
      }
    }
    for (const [b, { to, origin }] of moved) {
      for (const parent of this.parents.all(b) as string[]) {
        if (parent === to || parent === LIBRARY_BLOCK_ID) continue
        const { doc } = slotOf(parent)
        const list = listOf(doc, parent, false)
        if (list === undefined) continue
        try {
          const entries = list.toArray() as unknown as DocumentEntry[]
          const i = entries.findIndex((e) => e.b === b)
          const e = entries[i]
          if (e?.from === undefined || entryOrigin(e, parent) !== origin) continue
          list.set(i, (e.r === 1 ? { b, r: 1 } : { b }) as unknown as Loro.Value)
          this.kept.wrote(parent, doc, null)
        } finally {
          list.free()
        }
      }
    }
  }
  /**
   * Each list to write, with its target and the list as it stands: kept from
   * the translator's last write while its bucket stands where that left it,
   * read from the bucket otherwise. The entries leaving each list join `left`.
   */
  private listPlans(
    lists: ReadonlyMap<string, readonly DocumentEntry[]>,
    slotOf: (id: string) => ListSlot,
    left: Map<string, { parent: string; origin: string }>,
  ): ListPlan[] {
    const plans: ListPlan[] = []
    // The blocks a list waits for, which no import has brought yet: their entries stay (#111).
    const awaited = readWaiting(this.store).blocks
    const held = statement(this.db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
    const waits = (b: string) => awaited.has(b) && held.get(b) === undefined
    for (const [parent, index] of lists) {
      const slot = slotOf(parent)
      const list = listOf(slot.doc, parent, index.length > 0)
      if (list === undefined) continue
      // A parent the index still holds keeps the entries waiting for their block.
      const target =
        awaited.size === 0 || (parent !== DOCUMENT_ROOTS && held.get(parent) === undefined) ? index : withWaiting(listIn(slot.doc, parent), index, waits)
      const kept = this.kept.read(parent, slot.frontiers)
      const had = kept?.entries ?? (list.toArray() as unknown as DocumentEntry[])
      // The index's own list, as its copy holds it: each block once (#1978).
      const basis = target === index && this.indexLists.holds(parent, index) ? index : null
      const stretch = stretchFor(kept, had, target, basis)
      const want = new Set(stretch.target.map((e) => e.b))
      for (const e of stretch.had) if (!want.has(e.b)) left.set(e.b, { parent, origin: entryOrigin(e, parent) })
      plans.push({ parent, list, slot, had, stretch, once: want.size === stretch.target.length, basis })
    }
    return plans
  }
}

/**
 * What of a list a write walks (#1978). A list the translator kept holds each
 * block once, and so does the index's copy of a list (`basis`): between the
 * two, the stretch where they differ, which a write under a long list keeps
 * to the rows it changed. Any other list is walked whole.
 */
function stretchFor(kept: KeptList | null, had: readonly DocumentEntry[], target: readonly DocumentEntry[], basis: readonly DocumentEntry[] | null): Stretch {
  if (kept === null || basis === null) return { start: 0, had, target, after: 0 }
  return stretchOf(had, basis, kept.basis?.length === had.length ? kept.basis : null)
}

/**
 * The buckets seeded from the index, `from` to `to`: every record, list and
 * settings row whose id falls in them, written by `peer` in a fixed order
 * into empty buckets (§7). Two computers that seed the same files make the same
 * operations, and their merge holds one copy of each.
 */
export function seedBuckets(db: Database, reader: DocumentReader, store: BucketStore, peer: bigint, buckets: readonly number[], plan: SeedPlan): void {
  reader.begin()
  for (const b of buckets) {
    const doc = new loro.LoroDoc()
    doc.setPeerId(peer)
    for (const id of plan.blocks.get(b) ?? []) {
      const rec = reader.block(id)
      writeRecord(doc, id, rec)
      store.project(id, rec === null ? null : { hash: recordHash(rec), names: reader.names(id) })
    }
    for (const parent of plan.lists.get(b) ?? []) {
      const target = reader.list(parent)
      const list = listOf(doc, parent, target.length > 0)
      if (list === undefined) continue
      try {
        setList(list, target, () => null)
      } finally {
        list.free()
      }
    }
    for (const [table, owner] of plan.settings.get(b) ?? []) writeSettings(doc, table, owner, reader.settings(table, owner))
    doc.commit()
    if (doc.oplogFrontiers().length === 0) store.clear(b)
    else store.replace(b, doc.export({ mode: 'snapshot' }))
    doc.free()
  }
}

/** What each bucket holds of the index, each id in order: the seed's plan. */
export interface SeedPlan {
  blocks: Map<number, string[]>
  lists: Map<number, string[]>
  settings: Map<number, Array<[SettingsTable, string]>>
  /** The buckets that hold anything, in order. */
  buckets: number[]
}

export function seedPlan(db: Database, reader: DocumentReader, n: number): SeedPlan {
  reader.begin()
  const plan: SeedPlan = { blocks: new Map(), lists: new Map(), settings: new Map(), buckets: [] }
  const add = <T>(into: Map<number, T[]>, id: string, item: T) => {
    const b = bucketOf(id, n)
    let list = into.get(b)
    if (list === undefined) into.set(b, (list = []))
    list.push(item)
  }
  for (const id of db.prepare('SELECT id FROM blocks ORDER BY id').pluck().all() as string[]) add(plan.blocks, id, id)
  const parents = db
    .prepare(`SELECT DISTINCT ifnull(parent_id, '') AS p FROM placements WHERE parent_id IS NULL OR parent_id != ? ORDER BY p`)
    .pluck()
    .all(LIBRARY_BLOCK_ID) as string[]
  for (const p of parents) add(plan.lists, p, p)
  for (const table of SETTINGS) {
    const where = table.where === undefined ? '' : ` WHERE ${table.where}`
    let owners: string[]
    if (table.owner === null) owners = db.prepare(`SELECT 1 FROM ${table.table}${where} LIMIT 1`).get() === undefined ? [] : [DOCUMENT_ROOTS]
    else owners = db.prepare(`SELECT DISTINCT ${table.owner} FROM ${table.table}${where}`).pluck().all() as string[]
    if (table.table === 'tag_properties') owners = owners.map((name) => reader.tagId(name))
    for (const owner of [...new Set(owners)].sort()) add(plan.settings, owner, [table, owner] as [SettingsTable, string])
  }
  plan.buckets = [...new Set([...plan.blocks.keys(), ...plan.lists.keys(), ...plan.settings.keys()])].sort((a, b) => a - b)
  return plan
}
