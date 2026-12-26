// The years, months and days the files leave out for holding nothing: the
// writer's calendar pruning (`@aleph/org`'s `isEmptyCalendarSubtree`) asked
// of the index, for a reader with no render to ask. The document's reader
// keeps no record of such a date (`../document/reader.ts`), and a save
// answers by it for a file it left alone (`FilesCarry`, backlog #1944).

import type { Database } from 'better-sqlite3'
import { CODE_KIND, DAYS_BLOCK_ID } from '@aleph/shared'
import { statement } from '../db/statements.js'

/** An id in a query's text: the shape every block id has. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** The writer's calendar pruning, read from the index. Each answer is kept for the instance's life: make one a read. */
export class EmptyDates {
  /** Each block's depth in the calendar, as asked. */
  private readonly depths = new Map<string, number | null>()
  /**
   * The ids the search nodes' queries name, read once: asked of every
   * query's text a calendar block at a time, the 760 blocks a paste of three
   * rows asked of at a million blocks cost 520 ms (EA15b part 20).
   */
  private queried: Set<string> | null = null

  constructor(private readonly db: Database) {}

  /** Where `id` stands in the calendar: 1 for a year under it, 2 for a month, 3 for a day; null anywhere else. */
  depth(id: string): number | null {
    // Walked up from the block, its places sought by its id: listing the
    // Calendar's every year, month and day at each pass cost every write
    // the workspace's days (EA13d, 5 ms a typed word at 100,000 blocks).
    const known = this.depths.get(id)
    if (known !== undefined) return known
    // A block in two places of the calendar stands at the shallower.
    const depth = statement(
      this.db,
      `SELECT CASE
         WHEN EXISTS (SELECT 1 FROM placements p1 WHERE p1.block_id = @id AND p1.parent_id = @days) THEN 1
         WHEN EXISTS (SELECT 1 FROM placements p2 CROSS JOIN placements p1 ON p1.block_id = p2.parent_id
                      WHERE p2.block_id = @id AND p1.parent_id = @days) THEN 2
         WHEN EXISTS (SELECT 1 FROM placements p3 CROSS JOIN placements p2 ON p2.block_id = p3.parent_id
                      CROSS JOIN placements p1 ON p1.block_id = p2.parent_id WHERE p3.block_id = @id AND p1.parent_id = @days) THEN 3
       END`,
      { pluck: true },
    ).get({ id, days: DAYS_BLOCK_ID }) as number | null
    this.depths.set(id, depth)
    return depth
  }

  /** Whether `id` is a year, month or day the files leave out. */
  leftOut(id: string): boolean {
    const depth = this.depth(id)
    return depth !== null && this.empty(id, depth)
  }

  /**
   * Whether a calendar block at `depth` holds nothing worth writing: below
   * it a day holds no row, nothing links to it, it carries nothing of its
   * own, and it stands in one place outside the trash. A place under a
   * trashed row is none the writer reaches (`setCanonical`). The rows below
   * are asked first: a date with a row is written whatever else it holds.
   */
  empty(id: string, depth: number): boolean {
    const kids = statement(this.db, 'SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash)', {
      pluck: true,
    }).all(id) as string[]
    if (depth >= 3 ? kids.length > 0 : !kids.every((k) => this.empty(k, depth + 1))) return false
    const held = statement(
      this.db,
      `SELECT EXISTS (SELECT 1 FROM block_links l JOIN blocks s ON s.id = l.source_id
                       WHERE l.target = @id AND l.source_kind = 'block' AND l.kind = 'id'
                         AND (s.kind IS NULL OR s.kind != '${CODE_KIND}') AND s.id NOT IN (SELECT block_id FROM trash))
           OR EXISTS (SELECT 1 FROM block_trails WHERE from_id = @id OR to_id = @id)
           OR EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = @id)
           OR EXISTS (SELECT 1 FROM blocks WHERE id = @id AND note != '')
           OR (SELECT count(*) FROM placements WHERE block_id = @id AND parent_id IS NOT NULL
                 AND parent_id NOT IN (SELECT block_id FROM trash)) > 1
           OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = @id AND implied = 0)
           OR EXISTS (SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = @id)
           OR EXISTS (SELECT 1 FROM block_hidden_fields WHERE block_id = @id)
           OR EXISTS (SELECT 1 FROM block_template_declines WHERE block_id = @id)
           OR EXISTS (SELECT 1 FROM block_views WHERE block_id = @id)`,
      { pluck: true },
    ).get({ id }) as number
    return held !== 1 && !this.namedByQuery(id)
  }

  /** Whether a search node's query names `id`, its text holding it, as `instr` read each query: ids are UUIDs. */
  private namedByQuery(id: string): boolean {
    if (this.queried === null) {
      const ids = new Set<string>()
      for (const text of statement(this.db, 'SELECT query_json FROM block_search_queries', { pluck: true }).all() as string[]) {
        for (const m of text.matchAll(UUID)) ids.add(m[0])
      }
      this.queried = ids
    }
    return this.queried.has(id)
  }
}
