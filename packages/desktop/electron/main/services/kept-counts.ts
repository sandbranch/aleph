// The counts search and the Tags page read, kept as they change (EA8,
// docs/plans/ea8-search-kept-current.md, §7).
//
// `tag_carriers` holds each tag's live, placed blocks: a block carrying a tag
// that extends it counts as its (T7), once however many tags of one lineage
// it carries, and a tag no tag block names is its own lineage.
// `block_places` holds the places of each block placed or named by a value,
// as the clone rule counts them, and whether the Library files it: the clone
// rule reads them here (`batchPlaceCounts`, through `keptPlaces`).
//
// `value_fields` holds, for each node a value names, how many values name
// it in each field's definition (`''` for a key typed by hand): which
// fields name a node, read with no read of its values (migration v47,
// EA15b part 9).
//
// Migration v17's triggers log every write that can move the first two into
// `count_changes`, on every connection that writes, so the log outlives a
// close and holds what an open's own passes wrote. `settleCounts` applies
// it: whatever reads a count settles first, and so does each change set
// before it goes out (`../change-sets.ts`), so a reader on another
// connection finds them settled. v47's triggers keep the third as each
// write runs. A load rests every one of them and fills the three after its
// rows (`fillCounts`). `kept-counts.test.ts` holds the three to the reads
// they keep.

import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { restTriggers } from '../db/triggers.js'
import { linkOnlyRow } from './clone-rule.js'

/** A row of the log: what a write did, by the triggers' kinds. */
interface Change {
  kind: 'tag' | 'trash' | 'place' | 'link' | 'kind' | 'lineage' | 'value'
  id: string
  other: string | null
  delta: number
}

const IN = 'IN (SELECT value FROM json_each(?))'
const list = (ids: Iterable<string>): string => JSON.stringify([...ids])

/** Every tag's carriers, from the index as it stands. */
const FILL_CARRIERS = `
  INSERT INTO tag_carriers (tag, count)
    SELECT c.tag, COUNT(DISTINCT c.block_id) FROM (
      SELECT l.ancestor AS tag, bt.block_id AS block_id FROM block_tags bt JOIN tag_lineage l ON l.tag = bt.tag
      UNION ALL
      SELECT bt.tag, bt.block_id FROM block_tags bt WHERE bt.tag NOT IN (SELECT tag FROM tag_lineage)
    ) c
    WHERE c.block_id NOT IN (SELECT block_id FROM trash) AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = c.block_id)
    GROUP BY c.tag`

/** A placement that is a place: under a live parent other than the Library and Favorites. */
const place = (p: string): string =>
  `${p}.parent_id IS NOT '${LIBRARY_BLOCK_ID}' AND ${p}.parent_id IS NOT '${FAVORITES_BLOCK_ID}' ` +
  `AND ${p}.parent_id NOT IN (SELECT block_id FROM trash)`

/**
 * The places of each block placed or named by a value, and whether it is
 * filed, for every such block, or for the ids bound three times when
 * `among`: its placements under a live parent, its stand-ins' (`linkOnlyRow`),
 * and the values naming it on a holder out of the Trash
 * (docs/plans/exact-clones.md, revised 2026-11-19).
 *
 * `valuesBy: 'count'` (with `among` alone) counts each id's values by their
 * index, less the values its trashed holders hold, walked from the Trash:
 * for a node many values name, where the join reads every holder
 * (`HEAVY_VALUES`). Its ids are bound in the join's place. With `into`
 * false it reads the rows it would write.
 */
const placesSql = (among: boolean, valuesBy: 'join' | 'count' = 'join', into = true): string => `
  WITH stand_ins(target, n) AS (
    SELECT l.target, SUM(CASE WHEN ${place('p')} THEN 1 ELSE 0 END)
      FROM block_links l
      JOIN blocks b ON b.id = l.source_id
      JOIN placements p ON p.block_id = b.id
     WHERE l.kind IN ('id', 'ref') AND l.source_kind = 'block' AND l.sole = 1
       AND b.id != l.target AND ${linkOnlyRow('b')}
       ${among ? `AND l.target ${IN}` : ''}
     GROUP BY l.target
  ),
  vals(target, n) AS (${
    valuesBy === 'count'
      ? `
    SELECT j.value,
           (SELECT COUNT(*) FROM block_property_values WHERE ref_block_id = j.value)
         - (SELECT COUNT(*) FROM trash t
              CROSS JOIN block_properties bp ON bp.block_id = t.block_id
              CROSS JOIN block_property_values v ON v.property_id = bp.id
             WHERE v.ref_block_id = j.value)
      FROM json_each(?) j
     WHERE EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = j.value)`
      : `
    SELECT v.ref_block_id, SUM(CASE WHEN bp.block_id NOT IN (SELECT block_id FROM trash) THEN 1 ELSE 0 END)
      FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
     WHERE v.ref_block_id IS NOT NULL ${among ? `AND v.ref_block_id ${IN}` : ''}
     GROUP BY v.ref_block_id`
  }
  ),
  own(id, n, filed) AS (
    SELECT p.block_id, SUM(CASE WHEN ${place('p')} THEN 1 ELSE 0 END),
           MAX(CASE WHEN p.parent_id = '${LIBRARY_BLOCK_ID}' THEN 1 ELSE 0 END)
      FROM placements p ${among ? `WHERE p.block_id ${IN}` : ''}
     GROUP BY p.block_id
  ),
  named(id) AS (SELECT id FROM own UNION SELECT target FROM vals)
  ${into ? 'INSERT INTO block_places (block_id, places, filed)' : ''}
    SELECT named.id, COALESCE(own.n, 0) + COALESCE(s.n, 0) + COALESCE(vals.n, 0), COALESCE(own.filed, 0)
      FROM named
      LEFT JOIN own ON own.id = named.id
      LEFT JOIN stand_ins s ON s.target = named.id
      LEFT JOIN vals ON vals.target = named.id`

/** The three counts made again from the index, the log emptied: after a load. */
export function fillCounts(db: Database): void {
  statement(db, 'DELETE FROM count_changes').run()
  fillCarriers(db)
  statement(db, 'DELETE FROM block_places').run()
  statement(db, placesSql(false)).run()
  statement(db, 'DELETE FROM value_fields').run()
  statement(db, FILL_VALUE_FIELDS).run()
}

/** Each node a value names, counted by the definition of the field holding the value (`''` for none). */
const FILL_VALUE_FIELDS = `
  INSERT INTO value_fields (node, definition, count)
    SELECT v.ref_block_id, coalesce(bp.property_id, ''), COUNT(*) FROM block_property_values v
      JOIN block_properties bp ON bp.id = v.property_id
     WHERE v.ref_block_id IS NOT NULL GROUP BY 1, 2`

/**
 * The connections whose log's triggers a load has taken off: their kept
 * counts wait for the load's fill, so a count read meanwhile (the load's
 * clone repairs and filing ask the clone rule) is made from the tables.
 */
const resting = new WeakSet<Database>()

/** The log's triggers taken off for a load; the function puts them back. */
export function restCountTriggers(db: Database): () => void {
  const back = restTriggers(db, 'count_changes_*')
  resting.add(db)
  return () => {
    back()
    resting.delete(db)
  }
}

/**
 * The counts brought up to the writes logged since they were last settled.
 * A read-only connection (the search thread's, EA8) reads them as the
 * writing one last settled them, which it does before each change set goes
 * out.
 */
export function settleCounts(db: Database): void {
  if (db.readonly) return
  if (statement(db, 'SELECT EXISTS (SELECT 1 FROM count_changes)', { pluck: true }).get() !== 1) return
  db.transaction(() => {
    const changes = statement(db, 'SELECT kind, id, other, delta FROM count_changes ORDER BY rowid').all() as Change[]
    statement(db, 'DELETE FROM count_changes').run()
    settleCarriers(db, changes)
    settlePlaces(db, changes)
  })()
}

/** Each named tag's count of its live, placed carriers, settled; a tag none carries is absent. */
export function tagCarrierCounts(db: Database, tags: Iterable<string>): Map<string, number> {
  settleCounts(db)
  const names = [...new Set(tags)]
  const out = new Map<string, number>()
  if (names.length === 0) return out
  for (const [tag, count] of statement(db, `SELECT tag, count FROM tag_carriers WHERE tag ${IN}`, { raw: true }).all(list(names)) as Array<
    [string, number]
  >) {
    out.set(tag, count)
  }
  return out
}

function fillCarriers(db: Database): void {
  statement(db, 'DELETE FROM tag_carriers').run()
  statement(db, FILL_CARRIERS).run()
}

/**
 * The names of the tags joined to `tagBlocks` by Extends, either way and at
 * any depth, themselves included, trashed or live: `tag_extends` keeps the
 * links of a tag in the Trash. Only their counts can move when their
 * lineage does. The few tags found are looked up in `blocks` by id: a plain
 * JOIN let SQLite scan `blocks` whole and look each row up among them
 * (macedotavares/aleph-backlog#1868), which CROSS JOIN's order forbids.
 */
function lineageNames(db: Database, tagBlocks: ReadonlySet<string>): Set<string> {
  return new Set(
    statement(
      db,
      `WITH RECURSIVE joined(id) AS (
         SELECT value FROM json_each(?)
         UNION
         SELECT e.parent_id FROM tag_extends e JOIN joined j ON e.tag_id = j.id
         UNION
         SELECT e.tag_id FROM tag_extends e JOIN joined j ON e.parent_id = j.id
       )
       SELECT b.content FROM joined j CROSS JOIN blocks b ON b.id = j.id WHERE b.content != ''`,
      { pluck: true },
    ).all(list(tagBlocks)) as string[],
  )
}

/**
 * The counts of the tags `names` made again from the tables (EA15b part
 * 17). The whole fill counted every tag: 380 ms at 500k blocks when a tag
 * deleted from 22,951 rows extended another. A rename's old name leaves by
 * its rows' own changes (`count_changes_tag_update`).
 */
function refillCarriers(db: Database, names: ReadonlySet<string>): void {
  const of = list(names)
  statement(db, `DELETE FROM tag_carriers WHERE tag ${IN}`).run(of)
  statement(
    db,
    `INSERT INTO tag_carriers (tag, count)
       SELECT c.tag, COUNT(DISTINCT c.block_id) FROM (
         SELECT l.ancestor AS tag, bt.block_id AS block_id FROM tag_lineage l JOIN block_tags bt ON bt.tag = l.tag WHERE l.ancestor ${IN}
         UNION ALL
         SELECT bt.tag, bt.block_id FROM block_tags bt WHERE bt.tag ${IN} AND bt.tag NOT IN (SELECT tag FROM tag_lineage)
       ) c
       WHERE c.block_id NOT IN (SELECT block_id FROM trash) AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = c.block_id)
       GROUP BY c.tag`,
  ).run(of, of)
}

/**
 * A tag whose Extends changed, or one with Extends that was renamed, made,
 * trashed or restored, moves counts no row of the log names: every count is
 * made again. Otherwise the lineage stood, and each block's tags and
 * liveness, before and after, say what it changed.
 */
function settleCarriers(db: Database, changes: readonly Change[]): void {
  const tagBlocks = new Set<string>()
  for (const c of changes) {
    // An Extends made or taken away: the link a removal took names no parent here, so every count is made again (a rare write).
    if (c.kind === 'lineage' && c.other === 'extends') { fillCarriers(db); return }
    if (c.kind === 'lineage' || c.kind === 'trash' || (c.kind === 'place' && c.other === TAGS_BLOCK_ID)) tagBlocks.add(c.id)
  }
  // A tag in a lineage renamed, made, trashed or restored, its links kept:
  // the tags joined to it counted again, and every other tag settled by the
  // blocks' own changes below (EA15b part 17).
  let refilled: Set<string> | null = null
  if (
    tagBlocks.size > 0 &&
    statement(db, `SELECT EXISTS (SELECT 1 FROM tag_extends WHERE tag_id ${IN} OR parent_id ${IN})`, { pluck: true }).get(
      list(tagBlocks),
      list(tagBlocks),
    ) === 1
  ) {
    refilled = lineageNames(db, tagBlocks)
    // And a tag's old name, which its rows carry until the rename reaches
    // them (`renameTag`): counted with its lineage once, its rows alone once
    // no tag block names it (#1314).
    for (const tag of statement(db, 'SELECT tag FROM tag_carriers WHERE tag NOT IN (SELECT tag FROM tag_lineage)', { pluck: true }).all() as string[]) refilled.add(tag)
    refillCarriers(db, refilled)
  }

  // What each block's writes did, net: the tags it took (+) and lost (-),
  // into or out of the trash, its placements made and removed.
  const nets = new Map<string, { tags: Map<string, number>; trash: number; places: number }>()
  const net = (id: string) => {
    let n = nets.get(id)
    if (n === undefined) {
      n = { tags: new Map(), trash: 0, places: 0 }
      nets.set(id, n)
    }
    return n
  }
  for (const c of changes) {
    if (c.kind === 'tag' && c.other !== null) {
      const n = net(c.id)
      n.tags.set(c.other, (n.tags.get(c.other) ?? 0) + c.delta)
    } else if (c.kind === 'trash') net(c.id).trash += c.delta
    else if (c.kind === 'place') net(c.id).places += c.delta
  }
  if (nets.size === 0) return

  const ids = list(nets.keys())
  const tagsNow = new Map<string, string[]>()
  for (const [id, tag] of statement(db, `SELECT block_id, tag FROM block_tags WHERE block_id ${IN}`, { raw: true }).all(ids) as Array<
    [string, string]
  >) {
    const held = tagsNow.get(id)
    if (held === undefined) tagsNow.set(id, [tag])
    else held.push(tag)
  }
  const trashedNow = new Set(statement(db, `SELECT block_id FROM trash WHERE block_id ${IN}`, { pluck: true }).all(ids) as string[])
  const placementsNow = new Map(
    statement(db, `SELECT block_id, COUNT(*) FROM placements WHERE block_id ${IN} GROUP BY block_id`, { raw: true }).all(ids) as Array<
      [string, number]
    >,
  )

  let lineage: Map<string, string[]> | null = null
  const closure = (tags: Iterable<string>): Set<string> => {
    lineage ??= readLineage(db)
    const out = new Set<string>()
    for (const t of tags) for (const a of lineage.get(t) ?? [t]) out.add(a)
    return out
  }

  const deltas = new Map<string, number>()
  for (const [id, n] of nets) {
    const now = tagsNow.get(id) ?? []
    const before = new Set(now)
    for (const [tag, d] of n.tags) {
      if (d > 0) before.delete(tag)
      else if (d < 0) before.add(tag)
    }
    if (now.length === 0 && before.size === 0) continue
    const trashed = trashedNow.has(id)
    const wasTrashed = n.trash > 0 ? false : n.trash < 0 ? true : trashed
    const placements = placementsNow.get(id) ?? 0
    const is = !trashed && placements > 0 ? closure(now) : new Set<string>()
    const was = !wasTrashed && placements - n.places > 0 ? closure(before) : new Set<string>()
    for (const t of is) if (!was.has(t)) deltas.set(t, (deltas.get(t) ?? 0) + 1)
    for (const t of was) if (!is.has(t)) deltas.set(t, (deltas.get(t) ?? 0) - 1)
  }
  const add = statement(db, 'INSERT INTO tag_carriers (tag, count) VALUES (?, ?) ON CONFLICT (tag) DO UPDATE SET count = count + excluded.count')
  const drop = statement(db, 'DELETE FROM tag_carriers WHERE tag = ? AND count <= 0')
  for (const [tag, d] of deltas) {
    if (d === 0 || refilled?.has(tag) === true) continue
    add.run(tag, d)
    if (d < 0) drop.run(tag)
  }
}

/** Each live tag's lineage by name, itself included (T7's view). */
function readLineage(db: Database): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [tag, ancestor] of statement(db, 'SELECT tag, ancestor FROM tag_lineage', { raw: true }).all() as Array<[string, string]>) {
    const held = out.get(tag)
    if (held === undefined) out.set(tag, [ancestor])
    else held.push(ancestor)
  }
  return out
}

/**
 * The places of every block a logged write could have moved, counted again:
 * a block placed, unplaced or moved, in or out of the trash, and the rows of
 * one that went in or came out; the nodes a value names, made, taken away
 * or turned to another, and the values of a holder in or out of the trash;
 * and the target of every stand-in among them, of a parent whose rows came
 * or went (a link alone on a row counts while nothing is under it), of one
 * whose kind or tags changed (a code block's link or a tagged row's makes
 * none), and of a text that became one link, whole, or stopped being one.
 */
function settlePlaces(db: Database, changes: readonly Change[]): void {
  const dirty = new Set<string>()
  const standIns = new Set<string>()
  const trashed = new Set<string>()
  for (const c of changes) {
    switch (c.kind) {
      case 'place':
        dirty.add(c.id)
        standIns.add(c.id)
        if (c.other !== null) standIns.add(c.other)
        break
      case 'trash':
        dirty.add(c.id)
        standIns.add(c.id)
        trashed.add(c.id)
        break
      case 'link':
      case 'value':
        dirty.add(c.id)
        break
      case 'kind':
      case 'tag':
        standIns.add(c.id)
        break
    }
  }
  const lookup = (sql: string, ids: Set<string>): string[] =>
    ids.size === 0 ? [] : (statement(db, sql, { pluck: true }).all(list(ids)) as string[])
  for (const id of lookup(`SELECT block_id FROM placements WHERE parent_id ${IN}`, trashed)) {
    dirty.add(id)
    standIns.add(id)
  }
  for (const id of lookup(`SELECT parent_id FROM placements WHERE parent_id IS NOT NULL AND block_id ${IN}`, trashed)) standIns.add(id)
  for (const id of lookup(
    `SELECT v.ref_block_id FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id
      WHERE v.ref_block_id IS NOT NULL AND bp.block_id ${IN}`,
    trashed,
  )) {
    dirty.add(id)
  }
  for (const id of lookup(
    `SELECT target FROM block_links WHERE source_kind = 'block' AND sole = 1 AND kind IN ('id', 'ref') AND source_id ${IN}`,
    standIns,
  )) {
    dirty.add(id)
  }
  if (dirty.size === 0) return
  const ids = list(dirty)
  const heavy = new Set(
    statement(
      db,
      // Past the first HEAVY_VALUES entries of the values' index, at most:
      // aliased, since a bare `value` would name the values' own column.
      `SELECT j.value FROM json_each(?) j
        WHERE EXISTS (SELECT 1 FROM block_property_values v WHERE v.ref_block_id = j.value LIMIT 1 OFFSET ${HEAVY_VALUES})`,
      { pluck: true },
    ).all(ids) as string[],
  )
  statement(db, `DELETE FROM block_places WHERE block_id ${IN}`).run(ids)
  const light = heavy.size === 0 ? ids : list([...dirty].filter(id => !heavy.has(id)))
  if (heavy.size < dirty.size) statement(db, placesSql(true)).run(light, light, light)
  if (heavy.size > 0) {
    const many = list(heavy)
    statement(db, placesSql(true, 'count')).run(many, many, many)
  }
}

/**
 * A node past this many values is counted again from its values' index, less
 * the values its trashed holders hold, walked from the Trash: 0.76 ms against
 * 52.8 for the join at 500k blocks, a node 56,484 values name (EA15b part 9,
 * decision 11). Lighter nodes keep the join, whose cost grows with their
 * values where the Trash's walk grows with the Trash.
 */
const HEAVY_VALUES = 1_000

/**
 * Each id's places and whether the Library files it, as the clone rule counts
 * them, read from `block_places`, settled first. An id with no row (neither
 * placed nor named by a value) is absent.
 */
export function keptPlaces(db: Database, ids: readonly string[]): Map<string, { places: number; filed: boolean }> {
  const out = new Map<string, { places: number; filed: boolean }>()
  if (ids.length === 0) return out
  const among = list(ids)
  // While a load rests the log's triggers, the table waits for its fill:
  // the same count, made from the tables for these ids. A load rests them
  // inside its transaction, so one that failed has them back.
  if (resting.has(db) && !db.inTransaction) resting.delete(db)
  const rows = resting.has(db)
    ? statement(db, placesSql(true, 'join', false), { raw: true }).all(among, among, among)
    : (settleCounts(db), statement(db, `SELECT block_id, places, filed FROM block_places WHERE block_id ${IN}`, { raw: true }).all(among))
  for (const [id, places, filed] of rows as Array<[string, number, number]>) out.set(id, { places, filed: filed === 1 })
  return out
}
