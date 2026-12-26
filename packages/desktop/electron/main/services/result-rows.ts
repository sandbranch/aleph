// A result row's shape: the columns a search row selects, the block, the
// placement and the item built from one, each hit's canonical placement, a
// row's place in the outline, and the decorations a list of items carries
// (docs/plans/split-blocks.md, seam 6).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { rawAll, pluckGet } from './sql-rows.js'
import { present, type Block, type ContentKind, type Placement, type BlockWithPlacement, type ValueHolder } from '@aleph/shared'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID } from '@aleph/org'
import type { Ctx } from './context.js'
import { resolveCanonicalTarget } from './canonical.js'
import { batchCountBlockMentions, batchUnlistedPlacements } from './complete-rows.js'
import { pathParentId, buildAncestorPaths } from './ancestor-paths.js'
import { liveAmong } from './library-filing.js'
import { fieldCountSql, firstLiveFieldHolder } from './node-places.js'

/**
 * The row shape every mention / global-search hit is built from. Kept as one
 * string because `canonicalizeSearchHits` re-runs it for canonical blocks the
 * FTS match didn't reach, and two drifting copies would give the picker rows
 * with different columns.
 *
 * The LEFT JOIN picks the canonical placement (Library wins, else oldest) so
 * orphan blocks — most importantly property-value blocks that intentionally
 * have no placement — still surface. NULL placement fields are coerced to
 * safe defaults; the mention-insertion path only reads `block.id`, so
 * synthetic placement metadata is harmless.
 *
 * A pin in Favorites comes last: it is a bookmark, never where the node
 * lives, and a result or a mention suggestion showed a pinned node at its
 * pin (TASKS.md, 2026-09-30). Placements loaded together share one time, so
 * "oldest" alone left that to chance.
 */
export const SEARCH_ROW_SELECT = `SELECT b.id, b.content, b.type, b.created_at, b.updated_at,
                COALESCE(p.id, '') AS p_id,
                b.id AS p_block_id,
                p.parent_id,
                COALESCE(p.position, '') AS p_position,
                COALESCE(p.created_at, b.created_at) AS p_created_at,
                (SELECT COUNT(*) FROM placements WHERE block_id = b.id) AS placement_count,
                ${fieldCountSql('b.id')} AS prop_value_refs,
                b.kind, b.task_state, b.note, b.code_header, b.template_tag, b.clip_place, b.clip_document
         FROM blocks b
         LEFT JOIN placements p ON p.id = (
             SELECT id FROM placements
             WHERE block_id = b.id
             ORDER BY (parent_id = ?) DESC, (parent_id = '${FAVORITES_BLOCK_ID}') ASC, created_at ASC
             LIMIT 1
         )`

/**
 * The block of a row whose first thirteen columns are `SEARCH_ROW_SELECT`'s
 * (a search's hit, a row of a tag's listing): its id, text, type, kind and
 * times.
 */
export function blockOfRow(row: unknown[]): Block {
  return {
    id: row[0] as string,
    content: row[1] as string,
    type: row[2] as ContentKind | null,
    kind: row[12] as Block['kind'],
    createdAt: row[3] as number,
    updatedAt: row[4] as number,
  }
}

/** The placement of such a row, columns 5 to 9. Neither list reaches the reify rule. */
export function placementOfRow(row: unknown[]): Placement {
  return {
    id: row[5] as string,
    blockId: row[6] as string,
    parentId: row[7] as string | null,
    position: row[8] as string,
    createdAt: row[9] as number,
    isReference: false,
  }
}

export function toSearchItem(row: unknown[]): BlockWithPlacement {
  const placementCount = row[10] as number
  const propValueRefs = row[11] as number
  const block = blockOfRow(row)
  // What shapes the row's box comes with the row, as `toBlock` carries it,
  // so a result paints whole: its box waited on the live block's read, and
  // a search node's tasks grew their checkboxes a frame late (TASKS.md,
  // 2026-10-09).
  const task = row[13]
  if (task === 'todo' || task === 'done') block.task = task
  const note = row[14]
  if (typeof note === 'string' && note !== '') block.note = note
  const header = row[15]
  if (typeof header === 'string' && header !== '') block.codeHeader = header
  const templateTag = row[16]
  if (typeof templateTag === 'string') block.templateTag = templateTag
  // And a clipping's place (MD2) and its PDF (MD2b), so the quote's mark paints with them.
  const place = row[17]
  if (typeof place === 'string' && place !== '') block.clipPlace = place
  const document = row[18]
  if (typeof document === 'string' && document !== '') block.clipDocument = document
  return {
    block,
    placement: placementOfRow(row),
    placementCount,
    propValueRefCount: propValueRefs,
    referenceCount: placementCount + propValueRefs,
    tags: [],
    ancestors: [],
  }
}

/**
 * Replace every hit that is a wrapper — a block whose whole content is a link
 * — with the identity it renders, and drop the duplicates that collapse onto.
 *
 * FTS indexes `blocks.content`, and a wrapper's content carries the
 * canonical's label verbatim, so searching "lara" returns the canonical block
 * AND every wrapper of it. `SuggestionRow` renders all of them as the same
 * plain text, so the list shows one name several times with no way to tell
 * which row is the thing itself. Picking a wrapper writes a link to a
 * rendering, which is how a clone of a clone gets made. See ./canonical.ts.
 *
 * A wrapper whose chain has no canonical at the end of it (a cycle) resolves
 * to itself and stays in the list — an already-damaged node stays findable.
 */
export function canonicalizeSearchHits(ctx: Ctx, hits: BlockWithPlacement[]): BlockWithPlacement[] {
  const { db } = ctx
  const canonicalOf = new Map<string, string>()
  const needed: string[] = []
  for (const hit of hits) {
    const canonical = resolveCanonicalTarget(db, hit.block.id)
    canonicalOf.set(hit.block.id, canonical)
    if (canonical !== hit.block.id) needed.push(canonical)
  }
  if (needed.length === 0) return hits

  // One extra query for the canonicals the match itself didn't reach.
  const byId = new Map<string, BlockWithPlacement>()
  const placeholders = needed.map(() => '?').join(',')
  const rows = rawAll(db, `${SEARCH_ROW_SELECT} WHERE b.id IN (${placeholders}) ` + 'AND b.id NOT IN (SELECT block_id FROM trash)', LIBRARY_BLOCK_ID, ...needed)
  for (const row of rows) {
    const item = toSearchItem(row)
    byId.set(item.block.id, item)
  }

  const seen = new Set<string>()
  const out: BlockWithPlacement[] = []
  for (const hit of hits) {
    const canonical = canonicalOf.get(hit.block.id) ?? hit.block.id
    if (seen.has(canonical)) continue
    seen.add(canonical)
    out.push(canonical === hit.block.id ? hit : (byId.get(canonical) ?? hit))
  }
  return out
}

/**
 * The hits the outline holds (`liveAmong`): the rows of a block in the
 * Trash go with it, though the Trash names it alone. Asked after clones
 * fold into their node, so a clone under a trashed block still finds its
 * node where it lives.
 */
export function inOutline(ctx: Ctx, items: BlockWithPlacement[]): BlockWithPlacement[] {
  const live = liveAmong(
    ctx.db,
    items.map((i) => i.block.id),
  )
  return items.filter((i) => live.has(i.block.id))
}

/** The #tags of each block among `ids`, in tag order, one IN-list query. */
export function tagsOf(db: Ctx['db'], ids: readonly string[]): Map<string, string[]> {
  const tagMap = new Map<string, string[]>()
  if (ids.length === 0) return tagMap
  const placeholders = ids.map(() => '?').join(',')
  const sql = `SELECT block_id, tag FROM block_tags
             WHERE block_id IN (${placeholders}) AND implied = 0
             ORDER BY tag ASC`
  for (const row of rawAll(db, sql, ...ids)) {
    const blockId = row[0] as string
    const tag = row[1] as string
    const list = tagMap.get(blockId)
    if (list === undefined) {
      tagMap.set(blockId, [tag])
    } else {
      list.push(tag)
    }
  }
  return tagMap
}

/**
 * Fill in what a mention / global-search row displays beyond the block
 * itself: its reference count, its #tags and the breadcrumb of its
 * canonical placement. Batched, one query per kind for the whole list.
 */
export function decorateSearchItems(ctx: Ctx, items: BlockWithPlacement[]): BlockWithPlacement[] {
  const { db } = ctx
  const ids = items.map((i) => i.block.id)
  const mentionCounts = batchCountBlockMentions(ctx, ids)
  // A Library entry and a pin are placements References never lists
  // (`batchUnlistedPlacements`).
  const unlisted = batchUnlistedPlacements(ctx, ids)

  // Batch-load tags so mention / global-search rows can render the
  // block's #tags inline without a per-row fetch. One IN-list query
  // for the whole result set.
  const tagMap = tagsOf(db, ids)

  // Batch-walk ancestor chains for breadcrumb display. Reuses the same
  // helper that powers the references panel breadcrumbs.
  // Where each node lives, past its Library entry or pin
  // (docs/plans/library-out-of-paths.md, §3).
  const parentIds = items.map((i) => pathParentId(ctx, i.block.id, i.placement.parentId))
  const ancestorMap = buildAncestorPaths(ctx, parentIds)
  const holders = valueHolders(
    ctx,
    items.filter((i) => i.placementCount === 0).map((i) => i.block.id),
  )

  for (const item of items) {
    const c = mentionCounts.get(item.block.id)
    if (c !== undefined) {
      item.referenceCount += c
    }
    item.referenceCount -= unlisted.get(item.block.id) ?? 0
    const tags = tagMap.get(item.block.id)
    if (tags !== undefined) {
      item.tags = tags
      tagMap.delete(item.block.id)
    }
    const pid = pathParentId(ctx, item.block.id, item.placement.parentId)
    if (pid !== null) {
      const entries = ancestorMap.get(pid)
      if (entries !== undefined) {
        item.ancestors = [...entries]
      }
    }
    const heldIn = holders.get(item.block.id)
    if (heldIn !== undefined) item.heldIn = heldIn
  }
  return items
}

/**
 * Where each field value among `valueIds` is held: its node's path, the node
 * last, and the field's name, the definition's title. A value held twice
 * names its home, the holder its path runs through (`firstLiveFieldHolder`).
 */
function valueHolders(ctx: Ctx, valueIds: string[]): Map<string, ValueHolder> {
  const out = new Map<string, ValueHolder>()
  if (valueIds.length === 0) return out
  const rows = rawAll(
    ctx.db,
    `SELECT v.ref_block_id, bp.block_id, hb.content, COALESCE(db.content, bp.key)
       FROM block_property_values v
       JOIN block_properties bp ON bp.id = v.property_id
       JOIN blocks hb ON hb.id = bp.block_id
       LEFT JOIN blocks db ON db.id = bp.property_id
      WHERE v.ref_block_id IN (${valueIds.map(() => '?').join(', ')})
        AND hb.id NOT IN (SELECT block_id FROM trash)
      ORDER BY v.created_at ASC, v.position ASC`,
    ...valueIds,
  )
  const held = new Map<string, Array<{ holder: string; content: string; field: string }>>()
  for (const row of rows) {
    const value = row[0] as string
    const holder = { holder: row[1] as string, content: row[2] as string, field: row[3] as string }
    const list = held.get(value)
    if (list === undefined) held.set(value, [holder])
    else list.push(holder)
  }
  const first = new Map<string, { holder: string; content: string; field: string }>()
  for (const [value, list] of held) {
    const home = new Set(list.map((h) => h.holder)).size > 1 ? firstLiveFieldHolder(ctx.db, value) : null
    first.set(value, list.find((h) => h.holder === home) ?? present(list[0]))
  }
  const holderParents = [...first.values()].map(({ holder }) => {
    const parent = pluckGet<string>(
      ctx.db,
      'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL ORDER BY created_at ASC LIMIT 1',
      holder,
    )
    return pathParentId(ctx, holder, parent ?? null)
  })
  const paths = buildAncestorPaths(ctx, holderParents)
  ;[...first.entries()].forEach(([value, { holder, content, field }], i) => {
    const parent = holderParents[i]
    const above = parent === null || parent === undefined ? [] : (paths.get(parent) ?? [])
    out.set(value, { path: [...above, { blockId: holder, content }], field })
  })
  return out
}

/**
 * One block as a row: its canonical placement (Library first, else the
 * oldest), decorated like a search hit. Null for a block that is gone or in
 * the trash. The search node's node clause renders its target through this
 * (O2b), as a real outline row.
 */
export function getBlockRow(ctx: Ctx, blockId: string): BlockWithPlacement | null {
  return getBlockRows(ctx, [blockId]).get(blockId) ?? null
}

/** Several blocks as rows, as `getBlockRow` makes one, in one read: Recent's. */
export function getBlockRows(ctx: Ctx, blockIds: string[]): Map<string, BlockWithPlacement> {
  const ids = [...new Set(blockIds)]
  if (ids.length === 0) return new Map()
  const rows = rawAll(
    ctx.db,
    `${SEARCH_ROW_SELECT}
         WHERE b.id IN (${ids.map(() => '?').join(', ')}) AND b.id NOT IN (SELECT block_id FROM trash)`,
    LIBRARY_BLOCK_ID,
    ...ids,
  )
  return new Map(decorateSearchItems(ctx, rows.map(toSearchItem)).map((r) => [r.block.id, r]))
}
