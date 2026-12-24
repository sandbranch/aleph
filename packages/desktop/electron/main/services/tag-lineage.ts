// Tag inheritance (T7, docs/plans/t7-tag-inheritance.md): the reads.
//
// A tag extends other tags, kept in `tag_extends` by the tag blocks' ids and
// written to the tag's drawer as `:EXTENDS:`. A child tag has its parents'
// fields and template, and its blocks count as the parents' wherever a tag
// stands for a set of blocks (search, "Tagged with this", counts).
//
// This file reads the graph and answers the questions the services ask of
// it, from the database alone, so the loader can use it too. The writes live
// in `tag-extends.ts`. SQL that needs the lineage inside a larger query reads
// the kept tables `tag_lineage` and `effective_tag_properties` instead
// (migration v52): triggers keep them as each write runs, and a load rests
// those and fills both once its tree is in (`restLineageTriggers`).

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { newBlockId, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { restTriggers } from '../db/triggers.js'
import { TAGS_BLOCK_ID } from '@aleph/org'
import type { InheritedTagField } from '@aleph/shared'
import { positionAfterLast } from './positions.js'

/** The live tags and the links between them. */
interface TagGraph {
  nameOf: Map<string, string>
  idOf: Map<string, string>
  /** Tag id -> its live parents' ids, in the order the tag lists them. */
  parents: Map<string, string[]>
  /** Tag id -> the live tags that extend it, in placement order. */
  children: Map<string, string[]>
}

/**
 * The graph and what was worked out from it, kept until the next write.
 *
 * A block's properties read asks for its tags' inherited fields, and a
 * screen of rows asks it once per row: rebuilding the graph each time cost a
 * read ten times its size (docs/plans/t7-tag-inheritance.md, Scale). The key
 * is a pair. `total_changes()` counts the rows this connection has changed
 * since it opened, and every write the main connection makes moves it.
 * `PRAGMA data_version` moves when another connection commits to the file,
 * which the first never sees. Any write, of a tag, a binding or a link, from
 * any connection, misses the cache and nothing has to say what it touched.
 *
 * Two connections read the graph. The main connection reads it for the
 * services and also writes it. The snapshot worker (`org-sync/snapshot-worker.ts`)
 * reads it on its own long-lived read-only connection, through
 * `org-sync/snapshot-fields.ts`, and its `total_changes()` never moves, so
 * only `data_version` shows it the main connection's commits. The search
 * worker's connection reads no lineage graph: its formula lists use the kept
 * `tag_lineage` table in SQL alone.
 */
interface Cached {
  /** `total_changes()` and `data_version` when the graph was read. */
  stamp: string
  graph: TagGraph
  inherited: Map<string, InheritedTagField[]>
  /** Tag -> `effectiveFieldIds`, which every block's fields read asks of each of its tags. */
  effective: Map<string, string[]>
}
const cache = new WeakMap<Database, Cached>()
/** Both halves of the key in one prepared statement, read once a lineage lookup. */
const STAMP = 'SELECT total_changes(), (SELECT data_version FROM pragma_data_version)'

function cached(db: Database): Cached {
  const [changes, version] = statement(db, STAMP, { raw: true }).get() as [number, number]
  const stamp = `${changes}:${version}`
  const hit = cache.get(db)
  if (hit?.stamp === stamp) return hit
  const fresh = { stamp, graph: buildGraph(db), inherited: new Map(), effective: new Map() }
  cache.set(db, fresh)
  return fresh
}

/**
 * A transaction rolled back: `total_changes()` keeps counting the rows it
 * changed, so a graph read inside it would still pass for current, and
 * `data_version` doesn't move for a connection's own writes. The
 * session lets it go when a large write is refused (EA15b part 3,
 * `write-line.ts`), and the next read builds it from the index.
 */
export function forgetTagLineage(db: Database): void {
  cache.delete(db)
}

function readGraph(db: Database): TagGraph {
  return cached(db).graph
}

/**
 * Live: a named block placed directly under Tags and absent from `trash`,
 * the rule `tag_colors` and the kept lineage follow. A trashed tag keeps its
 * links, so an undo brings them back, and counts for nothing meanwhile.
 */
function buildGraph(db: Database): TagGraph {
  const tags = statement(
    db,
    'SELECT b.id AS id, b.content AS name FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      "WHERE p.parent_id = ? AND b.content != '' AND b.id NOT IN (SELECT block_id FROM trash) " +
      'ORDER BY p.position ASC',
  ).all(TAGS_BLOCK_ID) as Array<{ id: string; name: string }>
  const nameOf = new Map(tags.map(t => [t.id, t.name]))
  const idOf = new Map(tags.map(t => [t.name, t.id]))
  const parents = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  const edges = statement(db, 'SELECT tag_id, parent_id FROM tag_extends ORDER BY tag_id, position ASC')
    .all() as Array<{ tag_id: string; parent_id: string }>
  for (const e of edges) {
    if (!nameOf.has(e.tag_id) || !nameOf.has(e.parent_id)) continue
    const up = parents.get(e.tag_id)
    if (up) up.push(e.parent_id)
    else parents.set(e.tag_id, [e.parent_id])
  }
  for (const t of tags) {
    for (const p of parents.get(t.id) ?? []) {
      const down = children.get(p)
      if (down) down.push(t.id)
      else children.set(p, [t.id])
    }
  }
  return { nameOf, idOf, parents, children }
}

/**
 * Breadth-first from `start` along `next`, each tag once at its shortest
 * distance, in the order met. A visited set, so a cycle can't loop.
 */
function walk(start: string, next: (id: string) => string[]): Array<{ id: string; depth: number }> {
  const out: Array<{ id: string; depth: number }> = [{ id: start, depth: 0 }]
  const seen = new Set([start])
  for (const { id, depth } of out) {
    for (const n of next(id)) {
      if (seen.has(n)) continue
      seen.add(n)
      out.push({ id: n, depth: depth + 1 })
    }
  }
  return out
}

/**
 * The tags `tag` inherits from and itself, farthest first: the order its
 * blocks take their fields and templates in. Tags at one distance keep the
 * order they were reached in, which follows each tag's own list. Just
 * `[tag]` for a tag that extends nothing, and for a name with no live tag
 * block.
 */
export function lineageOf(db: Database, tag: string): Array<{ tag: string; depth: number }> {
  const g = readGraph(db)
  const id = g.idOf.get(tag)
  if (id === undefined) return [{ tag, depth: 0 }]
  const met = walk(id, t => g.parents.get(t) ?? [])
  // Stable: equal depths keep the order they were met in.
  return met
    .map((m, i) => ({ ...m, i }))
    .sort((a, b) => b.depth - a.depth || a.i - b.i)
    .map(m => ({ tag: present(g.nameOf.get(m.id)), depth: m.depth }))
}

/** `tag` and every tag below it, by name: the tags whose blocks count as its. */
export function tagsAtOrBelow(db: Database, tag: string): string[] {
  const g = readGraph(db)
  const id = g.idOf.get(tag)
  if (id === undefined) return [tag]
  return walk(id, t => g.children.get(t) ?? []).map(m => present(g.nameOf.get(m.id)))
}

/** The blocks carrying `tag` or any tag below it, each once. */
export function blocksAtOrBelow(db: Database, tag: string): string[] {
  const tags = tagsAtOrBelow(db, tag)
  const holders = tags.map(() => '?').join(', ')
  return statement(db, `SELECT DISTINCT block_id FROM block_tags WHERE tag IN (${holders}) AND implied = 0`, { pluck: true })
    .all(...tags) as string[]
}

/** The live tag block called `tag`, or null. Read from the cached graph. */
export function liveTagIdOf(db: Database, tag: string): string | null {
  return readGraph(db).idOf.get(tag) ?? null
}

/** The names of the tags `tagId` extends, in its order. Live ones only. */
export function parentsOf(db: Database, tagId: string): string[] {
  const g = readGraph(db)
  return (g.parents.get(tagId) ?? []).map(p => present(g.nameOf.get(p)))
}

/** The ids of the live tags that extend `tagId` directly, in placement order. */
export function extendedBy(db: Database, tagId: string): string[] {
  return readGraph(db).children.get(tagId) ?? []
}

/**
 * Whether `parentId` is `tagId` or a tag below it, where extending it would
 * close a cycle. The check moves make with `isInsideItself`.
 */
export function wouldCycle(db: Database, tagId: string, parentId: string): boolean {
  if (tagId === parentId) return true
  const g = readGraph(db)
  return walk(tagId, t => g.children.get(t) ?? []).some(m => m.id === parentId)
}

interface Binding {
  property_id: string
  required: number
}

function bindingsOf(db: Database, tag: string): Binding[] {
  return statement(db, 'SELECT property_id, required FROM tag_properties WHERE tag = ? ORDER BY position ASC').all(
    tag,
  ) as Binding[]
}

/**
 * The fields `tag` has through the tags it extends, in the order its page
 * shows them: farthest ancestor first, each tag's in its `Fields` order. On a
 * field bound more than once up the lineage, the nearest binding decides:
 * its tag is `fromTag`, its flag is the field's, and the field sits where
 * that tag lists it. Two nearest bindings at one depth, through two parents:
 * the first met names it, and it is required if either is. A field the tag
 * binds itself is its own and never listed here.
 */
export function inheritedTagFields(db: Database, tag: string): InheritedTagField[] {
  const memo = cached(db).inherited
  const known = memo.get(tag)
  if (known !== undefined) return known
  const fields = computeInheritedTagFields(db, tag)
  memo.set(tag, fields)
  return fields
}

/** For each field, the depth of its nearest binding up the lineage and whether that binding is Required. */
function nearestBindings(byTag: ReadonlyArray<{ depth: number; bindings: ReadonlyArray<{ property_id: string; required: number }> }>): {
  nearest: Map<string, number>
  required: Map<string, boolean>
} {
  const nearest = new Map<string, number>()
  const required = new Map<string, boolean>()
  for (const l of byTag) {
    for (const b of l.bindings) {
      const d = nearest.get(b.property_id)
      if (d === undefined || l.depth < d) {
        nearest.set(b.property_id, l.depth)
        required.set(b.property_id, b.required !== 0)
      } else if (l.depth === d && b.required !== 0) {
        required.set(b.property_id, true)
      }
    }
  }
  return { nearest, required }
}

function computeInheritedTagFields(db: Database, tag: string): InheritedTagField[] {
  const lineage = lineageOf(db, tag).filter(l => l.depth > 0)
  if (lineage.length === 0) return []
  const own = new Set(bindingsOf(db, tag).map(b => b.property_id))
  const byTag = lineage.map(l => ({ ...l, bindings: bindingsOf(db, l.tag) }))
  const { nearest, required } = nearestBindings(byTag)
  const out: InheritedTagField[] = []
  const listed = new Set<string>()
  for (const l of byTag) {
    for (const b of l.bindings) {
      if (own.has(b.property_id) || listed.has(b.property_id)) continue
      if (nearest.get(b.property_id) !== l.depth) continue
      listed.add(b.property_id)
      out.push({ propertyId: b.property_id, fromTag: l.tag, required: present(required.get(b.property_id)) })
    }
  }
  return out
}

/**
 * The fields some tag of `blockId` marks Required, by the nearest binding up
 * each tag's lineage: a child that binds a field itself decides its flag.
 * Read in code, since a recursive view inside a per-row `EXISTS` cost the
 * block's properties read five times its time; a workspace with no
 * `tag_extends` rows reads the tags' own bindings alone.
 */
export function requiredFieldIds(db: Database, blockId: string): Set<string> {
  const tags = db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(blockId) as string[]
  const out = new Set<string>()
  if (tags.length === 0) return out
  const inherits = db.prepare('SELECT 1 FROM tag_extends LIMIT 1').get() !== undefined
  for (const tag of tags) {
    for (const b of bindingsOf(db, tag)) if (b.required !== 0) out.add(b.property_id)
    if (!inherits) continue
    for (const f of inheritedTagFields(db, tag)) if (f.required) out.add(f.propertyId)
  }
  return out
}

/**
 * Every field a block carrying `tag` has: the inherited ones first, then the
 * tag's own, in `Fields` order. The order the block reads them in
 * (`boundFieldIds`). Kept with the graph until the next write.
 */
export function effectiveFieldIds(db: Database, tag: string): string[] {
  const memo = cached(db).effective
  const known = memo.get(tag)
  if (known !== undefined) return known
  const ids = [
    ...inheritedTagFields(db, tag).map(f => f.propertyId),
    ...bindingsOf(db, tag).map(b => b.property_id),
  ]
  memo.set(tag, ids)
  return ids
}

/**
 * The kept lineage made again from the index as it stands: each live tag
 * with each tag it reaches up its Extends links, then the nearest binding of
 * each property up each tag's lineage, as the two views say them
 * (`db/migrations/v52.ts`).
 */
function fillLineage(db: Database): void {
  statement(db, 'DELETE FROM tag_lineage').run()
  statement(
    db,
    'INSERT INTO tag_lineage (tag_id, ancestor_id, tag, ancestor, depth) SELECT tag_id, ancestor_id, tag, ancestor, depth FROM tag_lineage_walk',
  ).run()
  statement(db, 'DELETE FROM effective_tag_properties').run()
  statement(
    db,
    'INSERT INTO effective_tag_properties (tag, property_id, required, depth) ' +
      'SELECT tag, property_id, required, depth FROM effective_tag_properties_nearest',
  ).run()
}

/**
 * The kept lineage's triggers taken off for a load's wipe and its tree,
 * which would run them for each row. The function fills both tables from
 * the rows then in and puts the triggers back: the load calls it before the
 * passes, which read the lineage and whose writes the triggers then keep.
 */
export function restLineageTriggers(db: Database): () => void {
  const back = restTriggers(db, 'tag_lineage_*')
  return () => {
    fillLineage(db)
    back()
  }
}

/**
 * The tags some block carries, and the tags those extend: the tags whose
 * Template reaches a block (T7), which a load broadcasts.
 */
export function carriedTagsAndAncestors(db: Database): string[] {
  return statement(
    db,
    'SELECT DISTINCT tag FROM block_tags WHERE implied = 0 UNION SELECT DISTINCT ancestor FROM tag_lineage WHERE tag IN (SELECT tag FROM block_tags WHERE implied = 0)',
    { pluck: true },
  ).all() as string[]
}

/** A tag heading's `:EXTENDS:` as read, before any tag name is resolved. */
export interface PendingExtends {
  tagId: string
  names: string[]
}

/**
 * The load's tags by the names a drawer gives them (`:EXTENDS:`, `:CHILDREN:`): a name no tag has yet
 * makes its block under Tags, as a tag in a headline does. Read when it is made, so a pass sees the
 * tags the passes before it made. A tag in the trash is no tag's parent or child: the writer leaves it out (EA4).
 */
export function loadTagByName(db: Database, now: number): (name: string) => string {
  const tags = statement(db, "SELECT b.id AS id, b.content AS name FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.content != '' AND b.id NOT IN (SELECT block_id FROM trash)")
    .all(TAGS_BLOCK_ID) as Array<{ id: string; name: string }>
  const tagIdByName = new Map(tags.map(r => [r.name, r.id]))
  const insertBlock = statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
  const insertPlacement = statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)')
  return (name: string): string => {
    const found = tagIdByName.get(name)
    if (found !== undefined) return found
    const id = newBlockId(now)
    insertBlock.run(id, name, now, now)
    insertPlacement.run(randomUUID(), id, TAGS_BLOCK_ID, positionAfterLast(db, TAGS_BLOCK_ID), now)
    tagIdByName.set(name, id)
    return id
  }
}

/**
 * The loader's half: resolve each tag's `:EXTENDS:` names to tag blocks and
 * fill `tag_extends`. Runs once every tag block is in the index and before
 * any tag is renamed, so a name means what the file says.
 *
 * - A name that matches no tag creates the tag block, as a tag in a headline
 *   does. Its colour comes with the load's colour pass.
 * - A tag named twice, or naming itself, keeps one link or none.
 * - A cycle only an edit outside Aleph can write. Tags are walked in file
 *   order and a link that would close one is dropped; the next save writes
 *   the file without it.
 */
export function loadTagExtends(db: Database, pending: PendingExtends[], now: number): void {
  if (pending.length === 0) return
  const resolve = loadTagByName(db, now)
  const up = new Map<string, string[]>()
  const reaches = (from: string, to: string): boolean =>
    walk(from, t => up.get(t) ?? []).some(m => m.id === to)
  const insert = statement(db, 'INSERT OR IGNORE INTO tag_extends (tag_id, parent_id, position) VALUES (?, ?, ?)')
  for (const { tagId, names } of pending) {
    const kept: string[] = []
    for (const name of names) {
      const parentId = resolve(name)
      if (parentId === tagId || kept.includes(parentId)) continue
      // Linking tag -> parent closes a cycle when the parent already
      // reaches the tag.
      if (reaches(parentId, tagId)) continue
      kept.push(parentId)
      up.set(tagId, kept)
    }
    kept.forEach((parentId, i) => insert.run(tagId, parentId, i))
  }
}
