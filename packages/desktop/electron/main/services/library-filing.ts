// The Library files itself (O7, docs/plans/o7-home-and-library.md).
//
// The Library is a registry the app keeps. The user writes nothing into it:
// their own outline is Home. It holds four kinds of node:
//
//   tagged          while it carries a user tag;
//   clone           untagged, in two or more places outside the Library, a
//                   field that holds a node with a row among them (your
//                   answer of 2026-11-19, docs/plans/exact-clones.md): a node
//                   only fields hold, and an option, files nothing by them;
//   made with @     untagged, its one place a row made with @ (`[[ref:…]]`):
//                   a mention's row is no home;
//   link target     untagged, no place outside, and something links to it
//                   (a node made from an @-mention, a target the loader
//                   rebuilds): a node has to hang under Root to be written;
//   orphan          untagged, no place outside, nothing references it. Shown
//                   with a chip, filterable, for the user to delete or move.
//
// Down to one place outside, a row you typed, an untagged node's Library
// entry goes and it lives on where it is. Deleting a node's last place outside the Library
// trashes it, unless it is tagged (it stays in the Library), a property
// value uses it (it lives on as that value), text elsewhere mentions it, or,
// for a PDF's row, a clipping elsewhere names its PDF (it stays in the
// Library).
//
// Everything that writes a Library placement lives here and writes SQL
// directly; the user-facing services refuse a write into the Library
// (`assertNotIntoLibrary`).
//
// The Library keeps its pages in the order they were made (EA12, question 1,
// docs/plans/ea12-the-folder-of-org-files.md): its pages are written in a
// file per month of their making, and a load reads them back in that order.
// A page is filed at its creation's place (`libraryPosition`), a load sorts
// the list (`sortLibrary`), and no gesture reorders it.

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, ROOT_BLOCK_ID, parseOrgLink } from '@aleph/org'
import { ANCHOR_BLOCK_IDS, OPTIONS_KIND, QUOTE_KIND, generateKeyBetween, type Placement, present, now } from '@aleph/shared'
import { AppError, type Ctx } from './context.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { isSchemaBlock } from './schema-blocks.js'
import { positionAfterLast } from './positions.js'
import { statement } from '../db/statements.js'
import { belowAlone, everyFieldBelowArm, fieldCount, FIELD_HOLDERS_SQL, hasRowSql, homeless, inFieldSql, ownFieldsBelowArm, rowsBelowArm } from './node-places.js'
import { notCode } from './code-blocks.js'
import { soleFilePath } from './asset-links.js'

const PLUCK = { pluck: true }

/**
 * Every block reachable from Root through blocks that are not in the trash,
 * and through a live block's values (FD5): a value's children hang under it.
 */
export function liveBlocks(db: Database): Set<string> {
  const ids = statement(
    db,
    'WITH RECURSIVE live(id) AS (' +
      'SELECT ? ' +
      'UNION SELECT p.block_id FROM placements p JOIN live ON p.parent_id = live.id ' +
      'WHERE p.block_id NOT IN (SELECT block_id FROM trash) ' +
      // A live block's values, whose children are written under it (FD5):
      // through every field, whether or not the node has a row (`node-places.ts`).
      `UNION ${everyFieldBelowArm('live', 'v.ref_block_id NOT IN (SELECT block_id FROM trash)')}` +
      ') SELECT id FROM live',
    { pluck: true },
  ).all(ROOT_BLOCK_ID) as string[]
  return new Set(ids)
}

/**
 * Those of `ids` that `liveBlocks` holds, read upward from each: a block out
 * of the trash with a place under a live block, or the value of one. A
 * search asks this of its few hits, where the whole workspace's read costs a
 * keystroke 9 ms on evalspace (2026-10-21). Since EA4 the trash holds the rows
 * under a trashed block too (`trash-held.ts`), whose settle asks it of the
 * trash's `entries` alone, the rows it holds not yet settled.
 */
export function liveAmong(db: Database, ids: readonly string[], trash: 'all' | 'entries' = 'all'): Set<string> {
  return liveAmongAsking(db, ids, new Set(), trash === 'all' ? TRASHED : TRASH_ENTRIES)
}

/** Whether a block is live, as `liveBlocks` would say. A `liveBlocks` set is one. */
export interface Liveness {
  has(id: string): boolean
}

/**
 * Liveness asked of the blocks a pass holds, each the first time it is
 * asked (`liveAmong`), where the pass read every live block (EA5): the
 * filing at a tag, a move, a delete or a restore asks of a few. An answer
 * holds for the pass, as the whole read's did.
 */
export function livenessOf(db: Database): Liveness {
  const known = new Map<string, boolean>()
  return {
    has(id) {
      let live = known.get(id)
      if (live === undefined) {
        live = liveAmong(db, [id]).has(id)
        known.set(id, live)
      }
      return live
    },
  }
}

/** The blocks the trash holds, and its entries alone. */
const TRASHED = 'SELECT block_id FROM trash'
const TRASH_ENTRIES = 'SELECT block_id FROM trash WHERE root_id IS NULL'

/**
 * Up by places first, which settles nearly every hit at once; then, for a
 * walk that stopped short of Root, whether a block holding what it stopped
 * at as a value is live. Walked in one query, a value step led from a node
 * many rows hold to every holder's whole path: 680 rows a hit, 50 ms for a
 * picker's query on evalspace. `asking` holds the blocks a caller up the
 * stack is settling, so a cycle of values settles as dead. Its two passes
 * keep their own SQL beside `node-places.ts`, tuned for that picker.
 */
function liveAmongAsking(db: Database, ids: readonly string[], asking: ReadonlySet<string>, trashed: typeof TRASHED | typeof TRASH_ENTRIES): Set<string> {
  const live = new Set<string>()
  if (ids.length === 0) return live
  const up = statement(
    db,
    'WITH RECURSIVE up(start, id) AS (' +
      `SELECT value, value FROM json_each(?) WHERE value NOT IN (${trashed}) ` +
      'UNION SELECT u.start, p.parent_id FROM up u CROSS JOIN placements p ON p.block_id = u.id ' +
      `WHERE p.parent_id IS NOT NULL AND p.parent_id NOT IN (${trashed})` +
      ') SELECT start, id FROM up',
  ).all(JSON.stringify(ids)) as Array<{ start: string; id: string }>
  const reachedBy = new Map<string, string[]>()
  for (const { start, id } of up) {
    if (id === ROOT_BLOCK_ID) live.add(start)
    else reachedBy.set(id, [...(reachedBy.get(id) ?? []), start])
  }
  const open = [...reachedBy].filter(([id, starts]) => !asking.has(id) && starts.some((s) => !live.has(s))).map(([id]) => id)
  if (open.length === 0) return live
  // The blocks holding those as a value (FD5), whose children are written under it.
  const holders = statement(
    db,
    'SELECT v.ref_block_id AS value, bp.block_id AS holder FROM block_property_values v ' +
      'JOIN block_properties bp ON bp.id = v.property_id ' +
      `WHERE v.ref_block_id IN (SELECT value FROM json_each(?)) AND bp.block_id NOT IN (${trashed})`,
  ).all(JSON.stringify(open)) as Array<{ value: string; holder: string }>
  if (holders.length === 0) return live
  const liveHolders = liveAmongAsking(db, [...new Set(holders.map((h) => h.holder))], new Set([...asking, ...open]), trashed)
  for (const { value, holder } of holders) {
    if (liveHolders.has(holder)) for (const start of reachedBy.get(value) ?? []) live.add(start)
  }
  return live
}

/** Anchors, schema and the calendar have homes of their own and are never filed. */
function filedApart(db: Database, blockId: string): boolean {
  return ANCHOR_BLOCK_IDS.has(blockId) || isSchemaBlock(db, blockId) || isCalendarBlock(db, blockId)
}

/** A live block the Library would file once it stands in two places: no anchor, schema or calendar block. */
export function isFileable(db: Database, blockId: string): boolean {
  return !filedApart(db, blockId) && !isTrashed(db, blockId)
}

function isTrashed(db: Database, blockId: string): boolean {
  return (statement(db, 'SELECT COUNT(*) FROM trash WHERE block_id = ?', PLUCK).get(blockId) as number) > 0
}

function isTagged(db: Database, blockId: string): boolean {
  return (statement(db, 'SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND implied = 0', PLUCK).get(blockId) as number) > 0
}

function hasLibraryPlacement(db: Database, blockId: string): boolean {
  return (
    (statement(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?', PLUCK).get(
      blockId,
      LIBRARY_BLOCK_ID,
    ) as number) > 0
  )
}

/**
 * The rows that stand for `blockId`: blocks whose whole content is one link
 * to it (a wrapper, which holds children of its own under a clone, or a
 * second rendering). Each of their places is a place of the block.
 */
export function standIns(db: Database, blockId: string): string[] {
  return statement(
    db,
    "SELECT l.source_id FROM block_links l JOIN blocks b ON b.id = l.source_id WHERE l.target = ? AND l.kind = 'id' " +
      "AND l.source_kind = 'block' AND l.sole = 1 AND l.source_id != ? " +
      `AND l.source_id NOT IN (SELECT block_id FROM trash) AND ${notCode('b')}`,
    PLUCK,
  ).all(blockId, blockId) as string[]
}

/**
 * A node's places outside the Library: its placements under a live parent,
 * and its stand-ins', other than the Library itself and Favorites (a pin is a
 * bookmark). `exceptPlacementId` leaves one out, to ask what remains;
 * `withStandIns: false` counts the node's own placements only.
 */
export function placesOutsideLibrary(
  db: Database,
  blockId: string,
  live: Liveness = livenessOf(db),
  exceptPlacementId: string | null = null,
  withStandIns = true,
): number {
  const parentsOf = statement(db, 'SELECT id, parent_id FROM placements WHERE block_id = ?')
  let count = 0
  for (const id of withStandIns ? [blockId, ...standIns(db, blockId)] : [blockId]) {
    for (const p of parentsOf.all(id) as Array<{ id: string; parent_id: string | null }>) {
      if (p.id === exceptPlacementId || p.parent_id === null) continue
      if (p.parent_id === LIBRARY_BLOCK_ID || p.parent_id === FAVORITES_BLOCK_ID) continue
      if (live.has(p.parent_id)) count += 1
    }
  }
  return count
}

/**
 * One of its placements outside the Library is a row made with @, written
 * `[[ref:…]]`: a mention's place, which is no home (your answer of
 * 2026-11-19: the row's line marks it, docs/plans/exact-clones.md).
 */
function hasReferencePlaceOutside(db: Database, blockId: string, live: Liveness): boolean {
  const parents = statement(
    db,
    'SELECT parent_id FROM placements WHERE block_id = ? AND is_reference = 1 AND parent_id IS NOT NULL',
    PLUCK,
  ).all(blockId) as string[]
  return parents.some(pid => pid !== LIBRARY_BLOCK_ID && pid !== FAVORITES_BLOCK_ID && live.has(pid))
}

/**
 * The fields that hold it, a value each, on a live holder, counted up to
 * `upTo`: the filing asks only whether its places reach two, and a node
 * held by thousands of rows asked each holder's liveness, a read per
 * holder, on every refile of it.
 */
function fieldsHolding(db: Database, blockId: string, live: Liveness, upTo: number): number {
  let count = 0
  if (upTo <= 0) return count
  const holders = statement(db, FIELD_HOLDERS_SQL, PLUCK).iterate(blockId) as Iterable<string>
  for (const id of holders) {
    if (live.has(id) && ++count >= upTo) break
  }
  return count
}

/** One of a field's options: a row of its Options list. */
function isOption(db: Database, blockId: string): boolean {
  return (
    statement(
      db,
      `SELECT EXISTS (SELECT 1 FROM placements p JOIN blocks o ON o.id = p.parent_id WHERE p.block_id = ? AND o.kind = '${OPTIONS_KIND}')`,
      PLUCK,
    ).get(blockId) === 1
  )
}

/**
 * The nodes the values of `holderIds` name: a value made, taken away or
 * pointed elsewhere, or its holder in or out of the trash, refiles them. A
 * field's own values by its holders: a read `node-places.ts` leaves here.
 */
export function valueTargets(db: Database, holderIds: readonly string[]): string[] {
  if (holderIds.length === 0) return []
  return statement(
    db,
    `SELECT DISTINCT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
      WHERE v.ref_block_id IS NOT NULL AND bp.block_id IN (SELECT value FROM json_each(?))`,
    PLUCK,
  ).all(JSON.stringify(holderIds)) as string[]
}

/** The blocks whose text links to it, code left out (`block_links`, EA5), read as the caller reaches them. */
function linkingTo(db: Database, blockId: string): Iterable<string> {
  return statement(
    db,
    "SELECT l.source_id FROM block_links l JOIN blocks b ON b.id = l.source_id WHERE l.target = ? AND l.kind = 'id' " +
      `AND l.source_kind = 'block' AND l.source_id != ? AND ${notCode('b')}`,
    PLUCK,
  ).iterate(blockId, blockId) as Iterable<string>
}

/** Some live block's content links to it. */
function linkedFromContent(db: Database, blockId: string, live: Liveness): boolean {
  for (const id of linkingTo(db, blockId)) {
    if (live.has(id)) return true
  }
  return false
}

/**
 * Some live block's text links to it from outside its own subtree. A link
 * from inside goes wherever the subtree goes, so it keeps nothing alive.
 * The first live one outside answers: a node thousands of rows link to
 * asked each one's liveness, a walk each, on every delete of it.
 */
function mentionedFromOutside(db: Database, blockId: string, live: Liveness): boolean {
  let below: Set<string> | null = null
  for (const id of linkingTo(db, blockId)) {
    below ??= subtreeOf(db, blockId)
    if (!below.has(id) && live.has(id)) return true
  }
  return false
}

/** Every row under it, at any depth, through any placement. */
function subtreeOf(db: Database, blockId: string): Set<string> {
  return new Set(
    db
      .prepare(
        'WITH RECURSIVE below(id) AS (' +
          'SELECT block_id FROM placements WHERE parent_id = ? ' +
          'UNION SELECT p.block_id FROM placements p JOIN below ON p.parent_id = below.id' +
          ') SELECT id FROM below',
      )
      .pluck()
      .all(blockId) as string[],
  )
}

/**
 * The live clippings of the PDF a file node holds (its whole text the PDF's
 * link): a clipping names its PDF by `:NOTER_DOCUMENT:`, and the PDF's row
 * lists them as its Clippings, so they keep the row as a mention does
 * (TASKS.md, 2026-10-18). The row the clippings were made under carries the
 * key too, so only quote blocks count. None for any other node. Each is
 * asked its liveness as the caller reaches it: both callers stop at the
 * first that answers, and a PDF clipped thousands of times asked them all.
 */
function* clippingsOfFile(db: Database, blockId: string, live: Liveness): Generator<string> {
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', PLUCK).get(blockId) as string | undefined
  const path = content === undefined ? null : soleFilePath(content)
  if (path === null) return
  const ids = statement(db, 'SELECT id FROM blocks WHERE clip_document = ? AND kind = ?', PLUCK).iterate(path, QUOTE_KIND) as Iterable<string>
  for (const id of ids) {
    if (live.has(id)) yield id
  }
}

/**
 * A clipping of its PDF outlives the delete: it has a place outside the
 * row's own subtree (the Library, for a tagged one; another day), so the
 * PDF's row is kept for it.
 */
function clippedFromOutside(db: Database, blockId: string, live: Liveness): boolean {
  let inside: Set<string> | null = null
  const parentsOf = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', PLUCK)
  for (const id of clippingsOfFile(db, blockId, live)) {
    if (inside === null) {
      inside = subtreeOf(db, blockId)
      inside.add(blockId)
    }
    const within = inside
    if ((parentsOf.all(id) as string[]).some(pid => !within.has(pid) && live.has(pid))) return true
  }
  return false
}

/**
 * Whether `blockId` is a kept page: it holds its Address, the field Keep page
 * finds by its role. A kept page stands in the Library alone by design: it
 * is its link's, shown through any link to that address
 * (docs/plans/keep-page.md, The kept page is its link's, your answer of
 * 2026-11-17), so the address it keeps names where it stands. Taken as: it
 * is no orphan, and a place of it taken away leaves it filed, a link to its
 * address in the graph or none.
 */
function keptByItsAddress(db: Database, blockId: string): boolean {
  return (
    statement(
      db,
      `SELECT 1 FROM block_properties bp
         JOIN blocks d ON d.id = bp.property_id AND d.role = 'kept-page-address'
         JOIN block_property_values v ON v.property_id = bp.id
        WHERE bp.block_id = ? AND (v.value != '' OR v.ref_block_id IS NOT NULL) LIMIT 1`,
      PLUCK,
    ).get(blockId) !== undefined
  )
}

/** Content links, property values, saved searches, trails and clippings that name it; a kept page's own address. */
function isReferenced(db: Database, blockId: string, live: Liveness): boolean {
  if (linkedFromContent(db, blockId, live)) return true
  for (const _ of clippingsOfFile(db, blockId, live)) return true
  const values = fieldCount(db, blockId)
  if (values > 0) return true
  const searches = statement(
    db,
    "SELECT source_id FROM block_links WHERE target = ? AND kind = 'query' AND source_kind = 'query'",
    PLUCK,
  ).all(blockId) as string[]
  if (searches.some(id => live.has(id))) return true
  // A trail's question names its two ends (TQ3).
  const trails = statement(db, 'SELECT block_id FROM block_trails WHERE ? IN (from_id, to_id)', PLUCK).all(blockId) as string[]
  if (trails.some(id => live.has(id))) return true
  if (madeThere(db, blockId, live)) return true
  return keptByItsAddress(db, blockId)
}

/**
 * Whether a live row was made at `blockId`, a place (docs/plans/where-made.md):
 * a row's Made at names its place as a link does. Read by the made-at
 * index, the first live row ending it.
 */
function madeThere(db: Database, blockId: string, live: Liveness): boolean {
  for (const id of statement(db, 'SELECT id FROM blocks WHERE made_at = ?', PLUCK).iterate(blockId) as Iterable<string>) {
    if (live.has(id)) return true
  }
  return false
}

/**
 * The Library's order is when each page was made, then where it stands: the
 * file writes a page's time to the minute, so pages made in one minute keep
 * the order they were filed in, which the files hold, and a load's sort
 * keeps (`sortLibrary`).
 *
 * The key `blockId` takes in it: after every page made at or before its time,
 * before the first made after. A page made now goes last, which one read of
 * the list's end says; any other reads its neighbours.
 */
export function libraryPosition(db: Database, blockId: string): string {
  const created = createdAt(db, blockId)
  const last = statement(
    db,
    'SELECT p.position AS position, b.created_at AS created FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND p.block_id != ? ORDER BY p.position DESC LIMIT 1',
  ).get(LIBRARY_BLOCK_ID, blockId) as { position: string; created: number } | undefined
  if (last === undefined) return generateKeyBetween(null, null)
  if (last.created <= created) return generateKeyBetween(last.position, null)
  return creationKey(db, created, null, [blockId], null)
}

/**
 * `key` when a page there stands in the Library's order (an undo putting a
 * page back where it was), else the key that does.
 */
export function libraryPositionAt(db: Database, blockId: string, key: string): string {
  return creationKey(db, createdAt(db, blockId), key, [blockId], null)
}

function createdAt(db: Database, blockId: string): number {
  return (statement(db, 'SELECT created_at FROM blocks WHERE id = ?', PLUCK).get(blockId) as number | undefined) ?? 0
}

/**
 * The key of a page made at `created` and standing at `at` (null: after the
 * pages made with it): `at` itself when it falls between its neighbours in
 * the Library's order, else one that does. `moving` is left out of the
 * neighbours: pages still to be placed, whose keys say nothing yet, given as
 * a list. `'table'` reads the neighbours from `temp.refile_staying`, the
 * Library's pages that stay, by their time and key, which a refile of many
 * fills first (E55, EA15b part 4b). `placed` is the key the page before this
 * one took in the same run. Each neighbour is the pages made at its time,
 * then the nearest time before or after: by the time index in the list
 * form, by the table's key in the other.
 */
export function creationKey(
  db: Database,
  created: number,
  at: string | null,
  moving: readonly string[] | 'table',
  placed: string | null,
): string {
  const near = moving === 'table' ? { created, at } : { library: LIBRARY_BLOCK_ID, created, at, moving: JSON.stringify(moving) }
  // A time with no page reads as no time: `MAX` and `MIN` over nothing answer null.
  const keyAt = (sql: string, extra: string, time: number | undefined | null) =>
    time === undefined || time === null
      ? null
      : ((statement(
          db,
          moving === 'table'
            ? `SELECT ${sql}(p.position) FROM temp.refile_staying p WHERE p.created = @time${extra}`
            : // The pages made at that time first, by the time index: the Library's every page otherwise (EA13d).
              `SELECT ${sql}(p.position) FROM blocks b CROSS JOIN placements p ON p.block_id = b.id AND p.parent_id = @library ` +
                `WHERE b.created_at = @time AND b.id NOT IN (SELECT value FROM json_each(@moving))${extra}`,
          PLUCK,
        ).get({ ...near, time }) as string | null) ?? null)
  const nearestTime = (side: '<' | '>') =>
    statement(
      db,
      moving === 'table'
        ? `SELECT ${side === '<' ? 'MAX' : 'MIN'}(created) FROM temp.refile_staying WHERE created ${side} @created`
        : `SELECT b.created_at FROM blocks b WHERE b.created_at ${side} @created AND b.id NOT IN (SELECT value FROM json_each(@moving)) ` +
            `AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = b.id AND p.parent_id = @library) ` +
            `ORDER BY b.created_at ${side === '<' ? 'DESC' : 'ASC'} LIMIT 1`,
      PLUCK,
    ).get(near) as number | undefined | null
  try {
    // Among the pages made at its time, by where they stand; else the nearest time's.
    let low = keyAt('MAX', at === null ? '' : ' AND p.position < @at', created) ?? keyAt('MAX', '', nearestTime('<'))
    const high = (at === null ? null : keyAt('MIN', ' AND p.position > @at', created)) ?? keyAt('MIN', '', nearestTime('>'))
    if (placed !== null && (low === null || placed > low)) low = placed
    if (at !== null && (low === null || low < at) && (high === null || at < high)) return at
    return generateKeyBetween(low, high)
  } catch {
    // why: keys out of order, which only a list `sortLibrary` hasn't settled has.
    return positionAfterLast(db, LIBRARY_BLOCK_ID)
  }
}

/** From this many moving pages on, a refile reads its neighbours from a table of the pages that stay. */
const REFILE_BY_TABLE = 64
/** The pages a refile reads from the Library at a step, and the pages it places at one. */
const REFILE_READ = 2000
const REFILE_PLACE = 50

/**
 * Pages a reload placed in the Library anew, each where the text put it when
 * that stands in the Library's order, else at its creation's place, the rest
 * of the list where it was: as a load's sort would place them.
 *
 * As steps (EA15b part 4b, E55). A few pages take the list form, which of
 * the Library reads their neighbours alone. From `REFILE_BY_TABLE` pages on,
 * the pages that stay are read once into `temp.refile_staying`, by their
 * time and key, 2,000 a step, and each moving page then finds its
 * neighbours there by the table's key, 50 pages a step. Read from the
 * blocks by their time, a neighbour query passed every moving page's rows
 * before it met a page that stays: 4 ms a page for 1,281 pages at 100,000
 * blocks.
 */
export function* refileInLibrarySteps(db: Database, blockIds: readonly string[]): Generator<void, void, void> {
  if (blockIds.length === 0) return
  const pages = statement(
    db,
    'SELECT p.id AS placement, p.position AS position, b.created_at AS created, b.id AS id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND p.block_id IN (SELECT value FROM json_each(?)) ORDER BY b.created_at, p.position, p.rowid',
  ).all(LIBRARY_BLOCK_ID, JSON.stringify(blockIds)) as Array<{ placement: string; position: string; created: number; id: string }>
  const setPosition = statement(db, 'UPDATE placements SET position = ? WHERE id = ?')
  if (pages.length < REFILE_BY_TABLE) {
    const ids = pages.map(p => p.id)
    let placed: string | null = null
    for (const page of pages) {
      placed = creationKey(db, page.created, page.position, ids, placed)
      if (placed !== page.position) setPosition.run(placed, page.placement)
    }
    yield
    return
  }
  db.exec(
    'CREATE TEMP TABLE IF NOT EXISTS refile_moving (id TEXT PRIMARY KEY) WITHOUT ROWID; ' +
      'CREATE TEMP TABLE IF NOT EXISTS refile_staying (created INTEGER NOT NULL, position TEXT NOT NULL, id TEXT NOT NULL, ' +
      'PRIMARY KEY (created, position, id)) WITHOUT ROWID',
  )
  const empty = () => {
    statement(db, 'DELETE FROM temp.refile_moving').run()
    statement(db, 'DELETE FROM temp.refile_staying').run()
  }
  empty()
  try {
    statement(db, 'INSERT OR IGNORE INTO temp.refile_moving (id) SELECT value FROM json_each(?)').run(JSON.stringify(pages.map(p => p.id)))
    yield
    // The Library's pages that stay, in the list's order, a stretch a step.
    const stretch = statement(
      db,
      'SELECT p.position AS position, p.rowid AS row, b.created_at AS created, b.id AS id, ' +
        'EXISTS (SELECT 1 FROM temp.refile_moving m WHERE m.id = b.id) AS moving ' +
        'FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        'WHERE p.parent_id = @library AND (p.position, p.rowid) > (@position, @row) ORDER BY p.position, p.rowid LIMIT @limit',
    )
    const stay = statement(db, 'INSERT OR IGNORE INTO temp.refile_staying (created, position, id) VALUES (?, ?, ?)')
    let at = { position: '', row: 0 }
    for (;;) {
      const rows = stretch.all({ library: LIBRARY_BLOCK_ID, ...at, limit: REFILE_READ }) as Array<{
        position: string
        row: number
        created: number
        id: string
        moving: number
      }>
      for (const r of rows) if (r.moving === 0) stay.run(r.created, r.position, r.id)
      if (rows.length < REFILE_READ) break
      const last = present(rows[rows.length - 1])
      at = { position: last.position, row: last.row }
      yield
    }
    yield
    let placed: string | null = null
    let n = 0
    for (const page of pages) {
      placed = creationKey(db, page.created, page.position, 'table', placed)
      if (placed !== page.position) setPosition.run(placed, page.placement)
      if (++n % REFILE_PLACE === 0) yield
    }
  } finally {
    empty()
  }
}

/** `refileInLibrarySteps` in one go. */
export function refileInLibrary(db: Database, blockIds: readonly string[]): void {
  for (const _ of refileInLibrarySteps(db, blockIds)) {
    // Each step in turn.
  }
}

/**
 * The Library in the order its pages were made, those made in one minute in
 * the order the files list them: a load's pass. Each page takes the key at
 * its place in the list as it stands, so a list already in order writes
 * nothing. A key two pages share goes to the first, and the second takes one
 * between it and the next: the filing places a page among pages this pass
 * hasn't sorted yet, and the key it finds between those of its time's
 * neighbours can be one a page made later already holds.
 */
export function sortLibrary(db: Database): void {
  const rows = db
    .prepare(
      'SELECT p.id AS placement, p.position AS position, b.created_at AS created FROM placements p ' +
        'JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position, p.rowid',
    )
    .all(LIBRARY_BLOCK_ID) as Array<{ placement: string; position: string; created: number }>
  const keys = rows.map(row => row.position)
  for (let i = 1; i < keys.length; i++) {
    if (present(keys[i]) > present(keys[i - 1])) continue
    let next = i + 1
    while (next < keys.length && present(keys[next]) <= present(keys[i - 1])) next++
    keys[i] = generateKeyBetween(present(keys[i - 1]), keys[next] ?? null)
  }
  // Stable: pages made at one time keep their order.
  const sorted = [...rows].sort((a, b) => a.created - b.created)
  const setPosition = statement(db, 'UPDATE placements SET position = ? WHERE id = ?')
  sorted.forEach((row, i) => {
    if (row.position !== keys[i]) setPosition.run(keys[i], row.placement)
  })
}

/** A page whose making changed (the backlog's `created`) goes to its new place. */
export function refileByCreation(db: Database, blockId: string): void {
  statement(db, 'UPDATE placements SET position = ? WHERE block_id = ? AND parent_id = ?').run(
    libraryPosition(db, blockId),
    blockId,
    LIBRARY_BLOCK_ID,
  )
}

/** A Library placement for `blockId`, at its creation's place: the rule's own write. */
export function fileInLibrary(db: Database, blockId: string): Placement {
  const placement: Placement = {
    id: randomUUID(),
    blockId,
    parentId: LIBRARY_BLOCK_ID,
    position: libraryPosition(db, blockId),
    createdAt: now(),
    isReference: false,
  }
  statement(
    db,
    'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, 0)',
  ).run(placement.id, blockId, LIBRARY_BLOCK_ID, placement.position, placement.createdAt)
  return placement
}

function addLibraryPlacement(db: Database, blockId: string): void {
  fileInLibrary(db, blockId)
}

function removeLibraryPlacement(db: Database, blockId: string): void {
  statement(db, 'DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(blockId, LIBRARY_BLOCK_ID)
}

/**
 * Bring one node's Library entry in line with the rule. Adds or removes the
 * Library placement; never trashes and never moves anything to Home.
 */
function reconcileOne(db: Database, blockId: string, live: Liveness): void {
  if (filedApart(db, blockId) || isTrashed(db, blockId)) return
  const filed = hasLibraryPlacement(db, blockId)
  if (isTagged(db, blockId)) {
    if (!filed) addLibraryPlacement(db, blockId)
    return
  }
  // Its rows and the rows standing in for it, and, while it has one, the
  // fields that hold it: a field holding a row that exists elsewhere is a
  // clone, and goes in the Library; a value typed in its field files nothing
  // (your answer of 2026-11-19, docs/plans/exact-clones.md). An option's
  // home is its field's Options list.
  const outside = placesOutsideLibrary(db, blockId, live, null, true)
  const fields = outside >= 1 && !isOption(db, blockId) ? fieldsHolding(db, blockId, live, 2 - outside) : 0
  if (outside + fields >= 2) {
    if (!filed) addLibraryPlacement(db, blockId)
    return
  }
  // One place, and it is a placement of the node's. A row you typed is its
  // home: it lives there, and the next write puts its heading there. A row
  // made with @ is none: the Library stays its home until it's deleted (your
  // answer of 2026-11-19, reversing the night's; the row's line,
  // `[[ref:…]]`, marks it, as D5 of library-home-clones.md read it). A
  // stand-in's place is not enough to let the entry go either: the node
  // would have no placement to be written under.
  if (outside === 1 && placesOutsideLibrary(db, blockId, live, null, false) === 1) {
    if (hasReferencePlaceOutside(db, blockId, live)) {
      if (!filed) addLibraryPlacement(db, blockId)
      return
    }
    if (filed) removeLibraryPlacement(db, blockId)
    return
  }
  // No place of its own outside. A filed node stays, as a link target or an
  // orphan. A node with no placement at all that something links to (a
  // stand-in included) is filed: that is how a link target the loader
  // rebuilt gets written. A value with no row of its own is no such node:
  // its field is its place, and its holder writes it (#1930), unless every
  // holder stands inside its own subtree, which leaves it no home (#1993).
  if (!filed && homeless(db, blockId)) {
    addLibraryPlacement(db, blockId)
    return
  }
  if (!filed && linkedFromContent(db, blockId, live)) {
    const placed = statement(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', { pluck: true }).get(blockId) as number
    if (placed === 0 && fieldsHolding(db, blockId, live, 1) === 0) addLibraryPlacement(db, blockId)
  }
}

/**
 * After a change to where `blockIds` sit or what they carry: each one, and
 * the node each stands in for. Each question is a lookup of the links
 * table (EA5), so many blocks cost what each one does: asked of the texts,
 * deleting a tag with many carriers cost the square of the workspace
 * (docs/plans/p3-tag-changes-without-a-row-per-block.md).
 */
export function reconcileLibraryFiling(ctx: Ctx, ...blockIds: string[]): void {
  reconcileLibraryFilingOf(ctx, blockIds)
}

/**
 * `reconcileLibraryFiling` for ids as one array: a tag's carriers can be
 * more than a call's arguments hold (E18, docs/efficiency-audit.md).
 */
export function reconcileLibraryFilingOf(ctx: Ctx, blockIds: readonly string[]): void {
  const { db } = ctx
  const live = livenessOf(db)
  const seen = new Set<string>()
  for (const id of blockIds) {
    for (const target of [id, standInTarget(db, id)]) {
      if (target === null || seen.has(target)) continue
      seen.add(target)
      reconcileOne(db, target, live)
    }
  }
}

/** The node a stand-in row stands for, or null. */
function standInTarget(db: Database, blockId: string): string | null {
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(blockId) as string | undefined
  if (content === undefined) return null
  return parseOrgLink(content.trim())?.uuid ?? null
}

/** After a block went into the trash or came back: `reconcileBelow` from it. */
export function reconcileSubtree(ctx: Ctx, rootId: string): void {
  reconcileBelow(ctx, [rootId])
}

/**
 * After rows went into the trash, came back or moved (#2001): what stands
 * under them may have changed whether it is live, or whether a value's
 * holder stands inside the value's subtree. The rows, and of what stands
 * below them, each node whose filing a place's liveness can change: one in
 * two places or more (the Library's counted), one a field holds, a row that
 * stands in for a node, and every node a value below names. The walk goes
 * down through a value with no row of its own to the rows under it, as the
 * other walks below do (`ownFieldsBelowArm`, backlog #2011). A row in one
 * place that no field holds keeps its filing: a walk of 25,000 rows asked
 * each one's liveness. One statement for every root.
 */
export function reconcileBelow(ctx: Ctx, rootIds: readonly string[]): void {
  const ids = statement(
    ctx.db,
    `WITH RECURSIVE below(id) AS (SELECT value FROM json_each(?)
       UNION ${rowsBelowArm('below')} UNION ${ownFieldsBelowArm('below')})
     SELECT id FROM below WHERE id IN (SELECT value FROM json_each(?))
        OR (SELECT COUNT(*) FROM placements WHERE block_id = below.id) > 1
        OR EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = below.id)
        OR EXISTS (SELECT 1 FROM blocks WHERE id = below.id AND ltrim(content, char(32, 9, 10, 13)) LIKE '[[%')
     UNION SELECT v.ref_block_id FROM below JOIN block_properties bp ON bp.block_id = below.id
       JOIN block_property_values v ON v.property_id = bp.id WHERE v.ref_block_id IS NOT NULL`,
    PLUCK,
  ).all(JSON.stringify(rootIds), JSON.stringify(rootIds)) as string[]
  reconcileLibraryFilingOf(ctx, ids)
}

/**
 * The whole workspace, once, at load: a repair pass. Its candidates are read
 * in one statement over the whole tables, beside `node-places.ts`.
 */
export function reconcileAllLibraryFiling(db: Database): void {
  const live = liveBlocks(db)
  // Library placements are "filed under", never references.
  db.prepare('UPDATE placements SET is_reference = 0 WHERE parent_id = ?').run(LIBRARY_BLOCK_ID)
  const candidates = db
    .prepare(
      'SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND (' +
        'id IN (SELECT block_id FROM block_tags WHERE implied = 0) OR ' +
        'id IN (SELECT block_id FROM placements GROUP BY block_id HAVING COUNT(*) > 1) OR ' +
        'id IN (SELECT block_id FROM placements WHERE parent_id = ?) OR ' +
        "id IN (SELECT target FROM block_links WHERE kind = 'id' AND source_kind = 'block' AND sole = 1) OR " +
        'id IN (SELECT ref_block_id FROM block_property_values) OR ' +
        'id NOT IN (SELECT block_id FROM placements)) ' +
        // In the order the load made them, the file's: a reload files what it
        // touched in that order too (EA11), and both append alike.
        'ORDER BY rowid',
    )
    .pluck()
    .all(LIBRARY_BLOCK_ID) as string[]
  for (const id of candidates) reconcileOne(db, id, live)
}

/**
 * The load's pass over `blockIds` alone, in the order given: a reload's
 * (EA11, ../org-sync/reload.ts), over the blocks its writes touched, in the
 * order a load of the file makes them.
 */
export function reconcileFilingInOrder(db: Database, blockIds: readonly string[]): void {
  for (const _ of reconcileFilingInOrderSteps(db, blockIds, Number.MAX_SAFE_INTEGER)) {
    // Each step in turn.
  }
}

/**
 * `reconcileFilingInOrder` as steps, `every` blocks filed a step (EA15b
 * part 4b): the same writes in the same order, a reload of many headings
 * pausing between them.
 */
export function* reconcileFilingInOrderSteps(db: Database, blockIds: readonly string[], every: number): Generator<void, void, void> {
  const live = livenessOf(db)
  // Library placements are "filed under", never references.
  const filedUnder = statement(db, 'UPDATE placements SET is_reference = 0 WHERE parent_id = ? AND block_id = ? AND is_reference != 0')
  let n = 0
  for (const id of blockIds) {
    filedUnder.run(LIBRARY_BLOCK_ID, id)
    if (++n % (every * 4) === 0) yield
  }
  n = 0
  for (const id of blockIds) {
    reconcileOne(db, id, live)
    if (++n % every === 0) yield
  }
}

/**
 * The Library's own rows that are orphans: tagged or not, no place outside
 * the Library, nothing naming them (a field value and a mention are places
 * a node stands; the user's answer of 2026-11-14).
 */
export function libraryOrphans(db: Database): Set<string> {
  const filed = db
    .prepare(
      'SELECT block_id FROM placements WHERE parent_id = ? ' +
        'AND block_id NOT IN (SELECT block_id FROM trash)',
    )
    .pluck()
    .all(LIBRARY_BLOCK_ID) as string[]
  return orphansOf(db, filed)
}

/**
 * The orphans among `ids`, the Library rows of a window (EA10,
 * docs/plans/ea10-long-lists-by-window.md, §2): `libraryOrphans` asked of
 * them alone.
 */
export function libraryOrphansAmong(db: Database, ids: readonly string[]): Set<string> {
  if (ids.length === 0) return new Set()
  const filed = db
    .prepare(
      'SELECT block_id FROM placements WHERE parent_id = ? AND block_id IN (SELECT value FROM json_each(?)) ' +
        'AND block_id NOT IN (SELECT block_id FROM trash)',
    )
    .pluck()
    .all(LIBRARY_BLOCK_ID, JSON.stringify(ids)) as string[]
  return orphansOf(db, filed)
}

/** Of `filed` Library rows, those with no place outside the Library that nothing reaches. */
function orphansOf(db: Database, filed: readonly string[]): Set<string> {
  const live = livenessOf(db)
  const orphans = new Set<string>()
  for (const id of filed) {
    if (placesOutsideLibrary(db, id, live) === 0 && !isReferenced(db, id, live)) orphans.add(id)
  }
  return orphans
}

/**
 * The user writes nothing into the Library. Moving a row out of it is
 * allowed (an orphan goes to Home that way); the rule files it again if it
 * still belongs there.
 */
export function assertNotIntoLibrary(fromParentId: string | null, toParentId: string | null): void {
  if (toParentId === LIBRARY_BLOCK_ID && fromParentId !== LIBRARY_BLOCK_ID) {
    throw AppError.invalidInput('The Library files itself: new rows go to the Notebook.')
  }
}

/**
 * A node restored with every place it held in the trash is filed, as a load
 * of the trash file files it (`graftTrash`): until EA13d it came back under
 * its trashed parent, shown nowhere until a load put it in the Library.
 */
export function fileIfOrphaned(db: Database, blockId: string): void {
  if (filedApart(db, blockId) || isTrashed(db, blockId)) return
  const placed = statement(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', PLUCK).get(blockId) as number
  if (placed === 0) return
  if (statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?', PLUCK).get(blockId, LIBRARY_BLOCK_ID) !== undefined) return
  const live = livenessOf(db)
  const parents = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', PLUCK).all(blockId) as string[]
  // A pin is a link line, no home.
  if (!parents.some(p => p !== FAVORITES_BLOCK_ID && live.has(p))) addLibraryPlacement(db, blockId)
}

/**
 * A node that outlived the delete of its last place and has no placement
 * left is filed, so it keeps a heading for its note and children. The filing
 * rule can't do this itself: a free-text value is a block with no placement
 * too, and must stay one. The delete knows the node had a place.
 */
export function fileIfUnplaced(db: Database, blockId: string): void {
  if (filedApart(db, blockId) || isTrashed(db, blockId)) return
  const placed = db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?').pluck().get(blockId) as number
  if (placed === 0) addLibraryPlacement(db, blockId)
}

/**
 * A node with no place left but a pin is filed, one in the Trash too, whose
 * heading the Trash's file writes by its places; false for one never filed.
 * The caller knows it has none, and that no field holds it (`stranded.ts`).
 */
export function fileUnderNothing(db: Database, blockId: string): boolean {
  if (filedApart(db, blockId)) return false
  addLibraryPlacement(db, blockId)
  return true
}

/**
 * The rows among `blockIds` a merge left standing nowhere (backlog #1875): no
 * placement, no field holding them, out of the trash. One computer took a row
 * away for good as the other made a row under it, and the list the new row
 * stood in went with the row it belonged to. Each is filed, as
 * `fileIfUnplaced` files a node that outlived the delete of its last place,
 * so the files write it and a load reads it where the index holds it. A node
 * a field holds lives in that field, and stays as it is.
 */
export function fileUnplacedRows(db: Database, blockIds: readonly string[]): void {
  if (blockIds.length === 0) return
  const unplaced = statement(
    db,
    `SELECT b.id FROM blocks b WHERE b.id IN (SELECT value FROM json_each(?))
       AND NOT ${hasRowSql('b.id')} AND NOT ${inFieldSql('b.id')} AND b.id NOT IN (SELECT block_id FROM trash)
     ORDER BY b.rowid`,
    PLUCK,
  ).all(JSON.stringify(blockIds)) as string[]
  for (const id of unplaced) fileIfUnplaced(db, id)
}

/**
 * What deleting one rendering does, decided here once: another place
 * remains, or a property value uses it, or text elsewhere mentions it, or it
 * is a PDF's row a clipping elsewhere names → only this placement goes, and
 * the filing rule keeps the node in the Library; otherwise this was its last
 * place and the node is trashed, tagged or not (the user's answer of
 * 2026-11-14: a tag alone no longer keeps it, as a name does). A kept page
 * stays, named by its address (`keptByItsAddress`), and a place, named by
 * the rows made there (`madeThere`). A node left
 * without text goes whatever mentions it: an empty link target would only
 * be clutter. A place under a block that stands below the node alone holds
 * it in a ring no file writes, and the next open would drop it with its rows:
 * it doesn't count, so the node's last place outside its own subtree is its
 * last place (backlog #1981, `belowAlone`). A value names the node wherever
 * its holder stands, and keeps it, filed in the Library.
 */
export function deleteDecision(
  db: Database,
  placementId: string,
): { blockId: string; parentId: string | null; outcome: 'detach' | 'trash' } {
  const p = statement(db, 'SELECT block_id, parent_id FROM placements WHERE id = ?').get(placementId) as
    | { block_id: string; parent_id: string | null }
    | undefined
  if (p === undefined) throw AppError.notFound(placementId)
  if (p.parent_id === LIBRARY_BLOCK_ID) {
    throw AppError.invalidInput('A Library row is deleted with dissolveLibraryNode.')
  }
  if (p.parent_id === FAVORITES_BLOCK_ID) return { blockId: p.block_id, parentId: p.parent_id, outcome: 'detach' }
  const live = livenessOf(db)
  const holding: Liveness = { has: (id) => live.has(id) && !belowAlone(db, id, p.block_id) }
  const remaining = placesOutsideLibrary(db, p.block_id, holding, placementId)
  const values = fieldCount(db, p.block_id)
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(p.block_id) as string
  const mentioned = content.trim() !== '' && mentionedFromOutside(db, p.block_id, live)
  const keep =
    remaining > 0 || values > 0 || mentioned || clippedFromOutside(db, p.block_id, live) || keptByItsAddress(db, p.block_id) || madeThere(db, p.block_id, live)
  return { blockId: p.block_id, parentId: p.parent_id, outcome: keep ? 'detach' : 'trash' }
}
