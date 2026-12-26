// What Related reads of a page's subtree, kept by change (backlog #1976).
//
// Related ranks a page by its rows, a level a list (`levels`), and leaves out
// what the page already has, among it every block under it by its places
// (`below`) and what the page and those blocks link to (`linked`). Read
// whole at each semantic pass that named the page, a page of 100,000 rows
// cost the main process about half a second a pass, for a pass that one new
// row made. So a page whose subtree holds `KEEP_FROM` blocks or more keeps
// its frame here, and triggers on the session's connection record each block
// whose places, text or trash change while a frame is kept, whatever made
// the change. A read takes each recorded block and puts it where the index
// holds it now: in `below` when one of its places is under the page or under
// a block of `below`, its links counted when it is the page or in `below`,
// and in a level where a whole read would list it, ordered by its parent's
// place in the level above, then its position, then its place's rowid, as
// the whole read orders them.
//
// A frame is read whole again when a patch can't be sure of its answer: a
// recorded block with rows of its own changed where it stands (its rows move
// with it, and nothing records them), a row that is one link or the block
// one stands for, a block that two places reach in the levels, more than
// `PATCH_MOST` blocks recorded, or a read inside a transaction, which a
// rollback would leave the frame ahead of. `related-frame.test.ts` holds a
// kept frame to a whole read after each write of a walk.

import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { extractInlineLinkTargets } from './graph-links.js'

/** A row whose whole text is one link stands for its target, as an embed does. */
export const SOLE_LINK = /^\s*\[\[id:([0-9a-fA-F-]{36})\](?:\[(?:[^\]]|\](?!\]))*\])?\]\s*$/

/** A subtree of this many blocks or more keeps its frame; a shorter one is read whole in a few milliseconds. */
const KEEP_FROM = 1000

/** Frames kept at most, the one read longest ago going first: a window shows a page or two. */
const KEPT = 2

/** More blocks recorded than this, and a frame is read whole. The feed's triggers stop recording past it (`n <= 200`). */
const PATCH_MOST = 200

/** One level of the page's rows: each block, and the place it was reached by, in the order a whole read lists them. */
interface Level {
  ids: string[]
  /** The block each was reached under: the page, or a block of the level above. */
  parents: string[]
  positions: string[]
  /** Each place's rowid, which orders two places of one position. */
  ats: number[]
}

/** What Related reads of a page's subtree. */
export interface RelatedFrame {
  readonly page: string
  readonly depth: number
  readonly levels: Level[]
  /** Each block of the levels, by the level it is in. */
  readonly levelOf: Map<string, number>
  /** The rows in reach of the levels that are one link, and the blocks they stand for. */
  readonly soleRows: Set<string>
  readonly soleTargets: Set<string>
  /** Every block under the page by its places, the Trash's included. */
  readonly below: Set<string>
  /** The targets of the links in the page's text and in each block's of `below`, by the block that holds them. */
  readonly links: Map<string, readonly string[]>
  /** How many of those blocks link to each target. */
  readonly linked: Map<string, number>
}

/** A block's place under a parent in reach of the levels: the level it puts the block in. */
interface Reach {
  level: number
  parent: string
  position: string
  at: number
}

const CHILDREN = `SELECT p.block_id AS id, b.content AS content, p.position AS position, p.rowid AS at
  FROM placements p JOIN blocks b ON b.id = p.block_id
 WHERE p.parent_id = ? AND p.block_id NOT IN (SELECT block_id FROM trash) ORDER BY p.position, p.rowid`

const BELOW = `WITH RECURSIVE down(id) AS (
    SELECT block_id FROM placements WHERE parent_id = ?
    UNION SELECT p.block_id FROM placements p JOIN down ON p.parent_id = down.id
  ) SELECT d.id, b.content FROM down d LEFT JOIN blocks b ON b.id = d.id`

/**
 * The page's descendants a level a list, `depth` levels down, each block
 * once (a block placed twice is counted where it is first reached). A child
 * that is one link stands for its target, whose children count from there
 * within what is left of the depth. The Trash is left out.
 */
function readLevels(db: Database, frame: RelatedFrame): void {
  const seen = new Set<string>([frame.page])
  let frontier = [frame.page]
  for (let d = 0; d < frame.depth && frontier.length > 0; d++) {
    const level = readLevel(db, frame, frontier, d, seen)
    if (level.ids.length === 0) break
    frame.levels.push(level)
    frontier = level.ids
  }
}

/** Level `d`: the rows under each block of `frontier`, in its order, each block once. */
function readLevel(db: Database, frame: RelatedFrame, frontier: readonly string[], d: number, seen: Set<string>): Level {
  const children = statement(db, CHILDREN)
  const level: Level = { ids: [], parents: [], positions: [], ats: [] }
  for (const parent of frontier) {
    for (const row of children.all(parent) as Array<{ id: string; content: string; position: string; at: number }>) {
      const target = SOLE_LINK.exec(row.content)?.[1]
      if (target !== undefined) {
        frame.soleRows.add(row.id)
        frame.soleTargets.add(target)
      }
      const id = target ?? row.id
      if (seen.has(id)) continue
      seen.add(id)
      put(level, level.ids.length, id, { level: d, parent, position: row.position, at: row.at })
      frame.levelOf.set(id, d)
    }
  }
  return level
}

/** Every block under the page by its places, and the links in its text and theirs. */
function readBelow(db: Database, frame: RelatedFrame): void {
  hold(frame, frame.page, statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(frame.page) as string | undefined)
  for (const [id, content] of statement(db, BELOW, { raw: true }).all(frame.page) as Array<[string, string | null]>) {
    frame.below.add(id)
    hold(frame, id, content)
  }
}

/** A frame with nothing read into it yet. */
function emptyFrame(page: string, depth: number): RelatedFrame {
  return { page, depth, levels: [], levelOf: new Map(), soleRows: new Set(), soleTargets: new Set(), below: new Set(), links: new Map(), linked: new Map() }
}

/** The page's frame, read whole from the index. */
export function readFrame(db: Database, page: string, depth: number): RelatedFrame {
  const frame = emptyFrame(page, depth)
  readLevels(db, frame)
  readBelow(db, frame)
  return frame
}

/** The page's levels alone, read whole: a block's rank vector (`subtreeLevels`) reads nothing else. */
export function readLevelIds(db: Database, page: string, depth: number): string[][] {
  const frame = emptyFrame(page, depth)
  readLevels(db, frame)
  return frame.levels.map((level) => level.ids)
}

/** The frame's levels as lists of ids, copies the frame's later patches leave alone. */
export function levelIds(frame: RelatedFrame): string[][] {
  return frame.levels.map((level) => level.ids.slice())
}

/** `holder`'s links counted as `content` holds them, in place of what it held. */
function hold(frame: RelatedFrame, holder: string, content: string | null | undefined): void {
  release(frame, holder)
  const found = extractInlineLinkTargets(content ?? '')
  if (found.length === 0) return
  const targets = [...new Set(found)]
  frame.links.set(holder, targets)
  for (const target of targets) frame.linked.set(target, (frame.linked.get(target) ?? 0) + 1)
}

/** `holder`'s links no longer counted. */
function release(frame: RelatedFrame, holder: string): void {
  const had = frame.links.get(holder)
  if (had === undefined) return
  frame.links.delete(holder)
  for (const target of had) {
    const left = (frame.linked.get(target) ?? 1) - 1
    if (left === 0) frame.linked.delete(target)
    else frame.linked.set(target, left)
  }
}

/** What a patch reads of a recorded block now. */
interface Facts {
  content: string | undefined
  trashed: boolean
  places: Array<{ parent: string; position: string; at: number }>
  /** It has rows of its own, trashed or not. */
  rows: boolean
}

function factsOf(db: Database, id: string): Facts {
  return {
    content: statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | undefined,
    trashed: statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', { pluck: true }).get(id) !== undefined,
    places: statement(db, 'SELECT parent_id AS parent, position, rowid AS at FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').all(
      id,
    ) as Facts['places'],
    rows: statement(db, 'SELECT 1 FROM placements WHERE parent_id = ? LIMIT 1', { pluck: true }).get(id) !== undefined,
  }
}

/**
 * `frame` brought up to the index for the blocks in `changed`, in place;
 * false where it can't be sure, and the frame is then to be read whole.
 */
function patchFrame(db: Database, frame: RelatedFrame, changed: readonly string[]): boolean {
  const ranks = new Ranks(frame)
  for (const id of changed) {
    const facts = factsOf(db, id)
    if (!patchBelow(frame, id, facts) || !patchLevels(frame, id, facts, ranks)) return false
  }
  while (frame.levels.at(-1)?.ids.length === 0) frame.levels.pop()
  return true
}

function patchBelow(frame: RelatedFrame, id: string, facts: Facts): boolean {
  const under = facts.places.some((p) => p.parent === frame.page || frame.below.has(p.parent))
  if (under !== frame.below.has(id)) {
    if (facts.rows) return false
    if (under) frame.below.add(id)
    else frame.below.delete(id)
  }
  if (id === frame.page || under) hold(frame, id, facts.content)
  else release(frame, id)
  return true
}

function patchLevels(frame: RelatedFrame, id: string, facts: Facts, ranks: Ranks): boolean {
  if (id === frame.page) return true
  if (frame.soleRows.has(id)) return false
  // Its places under the page or a block of a level above the last, each with the level it reaches.
  const reached: Reach[] = facts.places.flatMap((p) => {
    const level = p.parent === frame.page ? 0 : (frame.levelOf.get(p.parent) ?? frame.depth) + 1
    return level < frame.depth ? [{ level, ...p }] : []
  })
  // A block a row stands for stays where it is, while no place of its own reaches the levels too.
  if (frame.soleTargets.has(id)) return reached.length === 0
  const live = facts.content !== undefined && !facts.trashed
  if (!live) return moveTo(frame, id, null, facts.rows, ranks)
  if (reached.length > 1 || (reached.length === 1 && SOLE_LINK.test(facts.content ?? ''))) return false
  return moveTo(frame, id, reached[0] ?? null, facts.rows, ranks)
}

/** `id` taken out of the level it was in and put where `next` places it; false where its rows would move with it. */
function moveTo(frame: RelatedFrame, id: string, next: Reach | null, rows: boolean, ranks: Ranks): boolean {
  const was = frame.levelOf.get(id)
  const level = was === undefined ? undefined : frame.levels[was]
  const at = level === undefined ? -1 : level.ids.indexOf(id)
  if (was === undefined || level === undefined || at === -1) return next === null || (!rows && putIn(frame, id, next, ranks))
  const same = next?.level === was && level.parents[at] === next.parent && level.positions[at] === next.position && level.ats[at] === next.at
  if (same) return true
  if (rows) return false
  level.ids.splice(at, 1)
  level.parents.splice(at, 1)
  level.positions.splice(at, 1)
  level.ats.splice(at, 1)
  frame.levelOf.delete(id)
  ranks.changed(was)
  return next === null || putIn(frame, id, next, ranks)
}

/** `id` put in its level where `place` puts it; false where the order can't be found. */
function putIn(frame: RelatedFrame, id: string, place: Reach, ranks: Ranks): boolean {
  if (frame.levels.length === place.level) frame.levels.push({ ids: [], parents: [], positions: [], ats: [] })
  const into = frame.levels[place.level]
  const where = ranks.where(place)
  if (into === undefined || where === null) return false
  put(into, where, id, place)
  frame.levelOf.set(id, place.level)
  ranks.changed(place.level)
  return true
}

function put(level: Level, at: number, id: string, place: Reach): void {
  level.ids.splice(at, 0, id)
  level.parents.splice(at, 0, place.parent)
  level.positions.splice(at, 0, place.position)
  level.ats.splice(at, 0, place.at)
}

/** A position JavaScript and SQLite order alike: they part only over characters past U+FFFF, which no order key holds. */
const PAIRED = /[\uD800-\uDFFF]/

/** Where each block stands in its level, read once a patch and again after the level changes. */
class Ranks {
  private readonly maps = new Map<number, Map<string, number>>()

  constructor(private readonly frame: RelatedFrame) {}

  changed(level: number): void {
    this.maps.delete(level)
  }

  /** Where `place` goes in its level, as a whole read would list it; null where JavaScript can't order it as SQLite does. */
  where(place: Reach): number | null {
    const level = this.frame.levels[place.level]
    if (level === undefined || PAIRED.test(place.position)) return null
    const rank = this.rankIn(place.level - 1)
    const parent = rank(place.parent)
    let lo = 0
    let hi = level.ids.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const position = level.positions[mid] ?? ''
      if (PAIRED.test(position)) return null
      const p = rank(level.parents[mid] ?? '')
      const before = p < parent || (p === parent && (position < place.position || (position === place.position && (level.ats[mid] ?? 0) < place.at)))
      if (before) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /** Each block's place in `level`: the page alone stands above the first. */
  private rankIn(level: number): (id: string) => number {
    if (level < 0) return () => 0
    let map = this.maps.get(level)
    if (map === undefined) {
      map = new Map((this.frame.levels[level]?.ids ?? []).map((id, i) => [id, i]))
      this.maps.set(level, map)
    }
    const ranks = map
    return (id) => ranks.get(id) ?? -1
  }
}

/**
 * The feed: the pages kept, each with how many blocks it recorded, and the
 * blocks whose places, text or trash changed since the frame took them. Each
 * placement row names its block old and new, so a row moved is named once
 * each way. With `recursive_triggers` on (`db/index.ts`), a row an
 * `INSERT OR REPLACE` takes away is named too. The `NOT EXISTS` stands in for
 * a conflict clause, which an upsert's own would override (`triggers.ts`).
 * Past `PATCH_MOST` blocks a page records nothing more, and is read whole.
 */
const FEED: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS temp.related_frame_watch (page TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS temp.related_frame_change (page TEXT NOT NULL, block TEXT NOT NULL, PRIMARY KEY (page, block)) WITHOUT ROWID',
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_place_insert AFTER INSERT ON main.placements
     WHEN EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, new.block_id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = new.block_id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_place_delete AFTER DELETE ON main.placements
     WHEN EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, old.block_id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = old.block_id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_place_update AFTER UPDATE ON main.placements
     WHEN (old.block_id IS NOT new.block_id OR old.parent_id IS NOT new.parent_id OR old.position IS NOT new.position)
       AND EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, old.block_id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = old.block_id);
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, new.block_id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = new.block_id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_text AFTER UPDATE OF content ON main.blocks
     WHEN old.content IS NOT new.content AND EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, new.id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = new.id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_gone AFTER DELETE ON main.blocks
     WHEN EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, old.id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = old.id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_trash_insert AFTER INSERT ON main.trash
     WHEN EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, new.block_id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = new.block_id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS related_frame_trash_delete AFTER DELETE ON main.trash
     WHEN EXISTS (SELECT 1 FROM temp.related_frame_watch WHERE n <= 200)
   BEGIN
     INSERT INTO temp.related_frame_change (page, block) SELECT w.page, old.block_id FROM temp.related_frame_watch w
       WHERE w.n <= 200 AND NOT EXISTS (SELECT 1 FROM temp.related_frame_change c WHERE c.page = w.page AND c.block = old.block_id);
     UPDATE temp.related_frame_watch SET n = (SELECT COUNT(*) FROM temp.related_frame_change c WHERE c.page = related_frame_watch.page) WHERE n <= 200;
   END`,
]

/** What the frames spared, counted: for tests, which hold a pass after the first to the rows it changed. */
export interface RelatedFrameCounts {
  /** Frames of `from` blocks or more read whole. */
  whole: number
  /** Blocks the feed recorded that a frame took by patch. */
  patched: number
}

/** The long pages' frames, kept as the writes come (Ctx's `related`). */
export class RelatedFrames {
  private db: Database | null = null
  private readonly kept = new Map<string, RelatedFrame>()
  private readonly counted: RelatedFrameCounts = { whole: 0, patched: 0 }
  private readonly from: number

  /** `from`: the blocks under a page from which its frame is kept (a test keeps every page). */
  constructor({ from = KEEP_FROM }: { from?: number } = {}) {
    this.from = from
  }

  /** The page's frame as the index holds it now, from the frame kept where there is one. */
  read(db: Database, page: string, depth: number): RelatedFrame {
    if (db !== this.db) this.clear(db)
    if (db.inTransaction) return readFrame(db, page, depth)
    const had = this.kept.get(page)
    const changed = had?.depth === depth ? this.changes(page) : null
    if (had !== undefined && changed !== null && patchFrame(db, had, changed)) {
      this.counted.patched += changed.length
      this.keep(page, had)
      return had
    }
    this.forget(page)
    const frame = readFrame(db, page, depth)
    if (frame.below.size < this.from) return frame
    this.counted.whole++
    for (const sql of FEED) db.exec(sql)
    statement(db, 'INSERT OR REPLACE INTO temp.related_frame_watch (page, n) VALUES (?, 0)').run(page)
    this.keep(page, frame)
    return frame
  }

  /** Every frame let go: the next read of each is whole. */
  clear(db: Database | null = this.db): void {
    for (const page of [...this.kept.keys()]) this.forget(page)
    this.db = db
  }

  /** What the frames spared since this began, counted: for tests. */
  counts(): RelatedFrameCounts {
    return { ...this.counted }
  }

  /** The blocks the feed recorded for `page` since its frame took them, taken off the feed; null past what a patch takes. */
  private changes(page: string): string[] | null {
    const db = this.db
    if (db === null) return null
    const n = statement(db, 'SELECT n FROM temp.related_frame_watch WHERE page = ?', { pluck: true }).get(page) as number | undefined
    if (n === undefined || n > PATCH_MOST) return null
    const blocks = statement(db, 'SELECT block FROM temp.related_frame_change WHERE page = ?', { pluck: true }).all(page) as string[]
    if (blocks.length === 0) return blocks
    statement(db, 'DELETE FROM temp.related_frame_change WHERE page = ?').run(page)
    statement(db, 'UPDATE temp.related_frame_watch SET n = 0 WHERE page = ?').run(page)
    return blocks
  }

  /** `page`'s frame, the one read last; past `KEPT`, the one read longest ago goes. */
  private keep(page: string, frame: RelatedFrame): void {
    this.kept.delete(page)
    this.kept.set(page, frame)
    for (const old of this.kept.keys()) {
      if (this.kept.size <= KEPT) break
      this.forget(old)
    }
  }

  /** `page`'s frame and its watch gone, with what the feed recorded for it. */
  private forget(page: string): void {
    const had = this.kept.delete(page)
    if (!had || this.db?.open !== true) return
    statement(this.db, 'DELETE FROM temp.related_frame_watch WHERE page = ?').run(page)
    statement(this.db, 'DELETE FROM temp.related_frame_change WHERE page = ?').run(page)
  }
}
