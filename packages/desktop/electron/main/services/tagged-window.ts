// A tag's window of rows: the blocks carrying a tag or one extending it,
// newest edit first, a window at a time (docs/plans/split-blocks.md, seam 8).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { rawAll } from './sql-rows.js'
import { blockOfRow, placementOfRow } from './result-rows.js'
import { tagCarrierCounts } from './kept-counts.js'
import type { ListWindow, ReferenceEntry, AncestorEntry } from '@aleph/shared'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID } from '@aleph/org'
import type { Ctx } from './context.js'
import { completeRows } from './complete-rows.js'
import { pathParentId, buildAncestorPaths } from './ancestor-paths.js'
import { planning } from './candidates.js'
import { fieldCountSql } from './node-places.js'

/**
 * A window of a tag's rows (EA10, docs/plans/ea10-long-lists-by-window.md,
 * §2): the blocks carrying it or a tag extending it, newest edit first,
 * `count` of them from `start`, and how many carry it, from the count kept as
 * they change (EA8, `tag_carriers`), which counts the rows this lists.
 */
export function readTaggedWindow(ctx: Ctx, tag: string, start: number, count: number): ListWindow<ReferenceEntry> {
  const length = tagCarrierCounts(ctx.db, [tag]).get(tag) ?? 0
  const from = Math.max(0, Math.min(Math.floor(start), length))
  return { length, start: from, rows: taggedRows(ctx, tag, from, Math.max(0, Math.floor(count)), length) }
}

/** A tag's rows, newest edit first, `limit` of them past `offset`; `carriers` is how many carry it. */
function taggedRows(ctx: Ctx, tag: string, offset: number, limit: number, carriers: number): ReferenceEntry[] {
  const { db } = ctx
  // One row per tagged block, at its canonical placement (Library wins;
  // otherwise oldest), so the Tagged blocks listing isn't multiplied by
  // clones. A pin in Favorites comes last, as in search results
  // (`SEARCH_ROW_SELECT`): a listing shows a node where it lives. The file's
  // own rule, `pickCanonicalPlacement`, stays as it is.
  // A block tagged with a tag that extends this one counts as its (T7),
  // once however many it carries. Its carriers are looked up first when they
  // are few, and the walk in update order finds them when most rows carry
  // it (`planning.lookupCap`, EA5).
  const TAGS = '(bt.tag = ? OR bt.tag IN (SELECT tag FROM tag_lineage WHERE ancestor = ?))'
  const from =
    carriers <= planning.lookupCap(db, 200)
      ? `FROM (SELECT DISTINCT bt.block_id AS id FROM block_tags bt WHERE ${TAGS}) c CROSS JOIN blocks b ON b.id = c.id`
      : 'FROM blocks b'
  const tagged = from === 'FROM blocks b' ? `EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id = b.id AND ${TAGS}) AND ` : ''
  // Rows edited in the same moment go newer node first, by its id, a UUIDv7
  // holding its making's time, as the phone orders them (backlog #1820).
  // The window's ids are ordered first, and its rows alone are built: a
  // placement and two counts for every carrier cost 8 µs each, 35 ms a window
  // of a tag on 4,500 rows (EA10's probe).
  const rawResults = rawAll(
    db,
    `SELECT b.id, b.content, b.type, b.created_at, b.updated_at,
                p.id, p.block_id, p.parent_id, p.position, p.created_at,
                (SELECT COUNT(*) FROM placements WHERE block_id = b.id) AS placement_count,
                ${fieldCountSql('b.id')} AS prop_value_refs,
                b.kind
         FROM (
             SELECT b.id, b.updated_at AS at
             ${from}
             WHERE ${tagged}b.id NOT IN (SELECT block_id FROM trash)
               AND EXISTS (SELECT 1 FROM placements WHERE block_id = b.id)
             ORDER BY b.updated_at DESC, b.id DESC
             LIMIT ${limit} OFFSET ${offset}
         ) w
         CROSS JOIN blocks b ON b.id = w.id
         JOIN placements p ON p.id = (
             SELECT id FROM placements
             WHERE block_id = b.id
             ORDER BY (parent_id = ?) DESC, (parent_id = '${FAVORITES_BLOCK_ID}') ASC, created_at ASC
             LIMIT 1
         )
         ORDER BY w.at DESC, w.id DESC`,
    // The placeholders in the statement's order: the window's tag, then the
    // ordering clause's Library.
    tag,
    tag,
    LIBRARY_BLOCK_ID,
  )

  const rows = rawResults.map((row) => {
    const placementCount = row[10] as number
    const propValueRefs = row[11] as number
    const block = blockOfRow(row)
    const placement = placementOfRow(row)
    return {
      block,
      placement,
      placementCount,
      referenceCount: placementCount + propValueRefs,
    }
  })

  const parentIds = rows.map((r) => pathParentId(ctx, r.block.id, r.placement.parentId))
  const ancestorMap = buildAncestorPaths(ctx, parentIds)

  const entries: ReferenceEntry[] = rows.map(({ block, placement, placementCount, referenceCount }) => {
    const pid = pathParentId(ctx, block.id, placement.parentId)
    const ancestors: AncestorEntry[] = pid !== null ? [...(ancestorMap.get(pid) ?? [])] : []
    return {
      block,
      placement,
      placementCount,
      referenceCount,
      ancestors,
    }
  })
  // Each as a row its list brought, with its counts and facts (EA6).
  return completeRows(ctx, entries)
}
