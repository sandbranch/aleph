// References: where a node is cloned, mentioned and named as a value, its
// inverse relations, and each list's windows of entries
// (docs/plans/split-placements.md, seam 7).

import {
  MADE_HERE,
  FAVORITES_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  TAGS_BLOCK_ID,
  LIST_FIRST_WINDOW,
  ROOT_BLOCK_ID,
  noterPage,
  QUOTE_KIND,
  type Block,
  type Placement,
  type BlockWithPlacement,
  type ReferenceEntry,
  type ListWindow,
  type InverseRelation,
  type BlockReferences,
  type AncestorEntry,
  type ClonedInEntry,
  type PropertyReferenceGroup,
  present,
} from '@aleph/shared'
import { canonicalPlaces, namedSections, holdersOf, fieldGroups } from './holders.js'
import { toBlock, toPlacement, type Ctx, type BlockRow } from './context.js'
import { rawAll, pluckGet, pluckAll, countOr, rawGet } from './sql-rows.js'
import { completeRows, PROPERTY_HOMES_SQL } from './complete-rows.js'
import { buildAncestorPaths, pathParentId, pickCanonicalPlacement } from './ancestor-paths.js'
import { notCode } from './code-blocks.js'
import { madeHereCount, madeHerePlacements } from './place-pins.js'
import { fieldCountSql } from './node-places.js'

// --- query plumbing --------------------------------------------------------
//
// The SELECTs below are carried over verbatim, which means several of them
// project two columns that share a name (`b.id` and `p.id`, `b.created_at`
// and `p.created_at`). An object-mode row would silently collapse those into
// one key, so every multi-column read runs in better-sqlite3's raw mode and
// is indexed positionally, exactly as the original `row.get(n)` calls were.

/** `.skip(offset).take(limit)` over an already-materialised vector. */
function paginate<T>(items: T[], offset: number, limit: number): T[] {
  return items.slice(offset, offset + limit)
}

// A joined block + placement row, as the listings below select it:
// b.id, b.content, b.type, b.created_at, b.updated_at,
// p.id, p.block_id, p.parent_id, p.position, p.created_at,
// placement_count, prop_value_refs, b.kind
export type JoinedRow = [string, string, string | null, number, number, string, string, string | null, string, number, number, number, string | null]

/**
 * The placements a mentions list shows of a block `b`, placed at `p`: none
 * in Favorites, a pin being a sidebar affordance, and its Library entry only
 * when the block lives nowhere else (docs/plans/library-home-clones.md, D3).
 * "Mentioned in" and "Unlinked mentions" share it, so a filed row is listed
 * once in either: the unlinked list once showed it twice, at its Library
 * entry and at its place, both under the place's path.
 */
export const LISTED_MENTION_SQL = `(p.parent_id IS NULL OR p.parent_id != '${FAVORITES_BLOCK_ID}')
   AND (p.parent_id IS NOT '${LIBRARY_BLOCK_ID}' OR NOT EXISTS (
     SELECT 1 FROM placements o WHERE o.block_id = b.id
       AND o.parent_id IS NOT '${LIBRARY_BLOCK_ID}' AND o.parent_id IS NOT '${FAVORITES_BLOCK_ID}'))`

// --- references — commands -------------------------------------------------

interface MentionRow {
  block: Block
  placement: Placement
  placementCount: number
  referenceCount: number
}

interface ParentRow {
  parent: BlockWithPlacement
  grandparentId: string | null
}

/**
 * The rows at `placementIds`, in that order, as a References list reads its
 * entries: each block at that place, with its counts. A place gone since is
 * left out.
 */
export function entryRows(ctx: Ctx, placementIds: readonly string[]): MentionRow[] {
  if (placementIds.length === 0) return []
  const read = new Map<string, JoinedRow>()
  for (const row of rawAll(
    ctx.db,
    `SELECT b.id, b.content, b.type, b.created_at, b.updated_at,
            p.id, p.block_id, p.parent_id, p.position, p.created_at,
            (SELECT COUNT(*) FROM placements WHERE block_id = b.id) AS placement_count,
            ${fieldCountSql('b.id')} AS prop_value_refs,
            b.kind
       FROM json_each(?) j CROSS JOIN placements p ON p.id = j.value
       JOIN blocks b ON b.id = p.block_id`,
    JSON.stringify([...new Set(placementIds)]),
  ) as JoinedRow[]) {
    read.set(row[5], row)
  }
  return placementIds.flatMap((id) => {
    const row = read.get(id)
    return row === undefined ? [] : [mentionRow(row)]
  })
}

/**
 * A joined row as a listed entry's block and place, with its counts, before
 * its path: what References reads, and the sidebar's pins
 * (`getPinnedBlocks`), whose rows carry their tags after these columns.
 */
export function mentionRow(row: readonly [...JoinedRow, ...unknown[]]): MentionRow {
  const placementCount = row[10]
  const propValueRefs = row[11]
  return {
    block: toBlock({ id: row[0], content: row[1], type: row[2], kind: row[12], created_at: row[3], updated_at: row[4], template_tag: null }),
    // A listing's row, References' or a pin's: the reify rule doesn't fire here.
    placement: toPlacement({ id: row[5], block_id: row[6], parent_id: row[7], position: row[8], created_at: row[9], is_reference: 0 }),
    placementCount,
    referenceCount: placementCount + propValueRefs,
  }
}

/**
 * A block and its place, from the twelve columns the tag lists and the
 * clippings of `getBlockReferences` select first: the block's id, content,
 * type, kind and times, then the place's id, block, parent, position, time
 * and reference flag. `more` holds the block's columns a list selects after
 * them.
 */
function blockAndPlaceOf(r: unknown[], more: Partial<BlockRow> = {}): { block: Block; placement: Placement } {
  return {
    block: toBlock({
      id: r[0] as string,
      content: r[1] as string,
      type: r[2] as string | null,
      kind: r[3] as string | null,
      created_at: r[4] as number,
      updated_at: r[5] as number,
      ...more,
    }),
    placement: toPlacement({
      id: r[6] as string,
      block_id: r[7] as string,
      parent_id: r[8] as string | null,
      position: r[9] as string,
      created_at: r[10] as number,
      is_reference: r[11] as number,
    }),
  }
}

/**
 * A tag's row under Tags as a References entry. Its ancestor is the Tags
 * anchor, and the entry needs it: the bullet hoists along `ancestors`, so an
 * empty list lands nowhere.
 */
function tagEntry(r: unknown[]): ReferenceEntry {
  return { ...blockAndPlaceOf(r), placementCount: 1, referenceCount: 0, ancestors: [{ blockId: TAGS_BLOCK_ID, content: 'Tags' }] }
}

/** `rows` as References entries, each with the path to where it is listed, each a row its list brought (EA6). */
export function referenceEntries(ctx: Ctx, rows: readonly MentionRow[]): ReferenceEntry[] {
  const paths = buildAncestorPaths(
    ctx,
    rows.map((r) => pathParentId(ctx, r.block.id, r.placement.parentId)),
  )
  const entries = rows.map((r) => {
    const pid = pathParentId(ctx, r.block.id, r.placement.parentId)
    return { ...r, ancestors: (pid !== null ? paths.get(pid) : undefined) ?? [] }
  })
  completeRows(ctx, entries)
  return entries
}

/** A start and a count: a window a caller asks of a list. */
export type WindowAsked = readonly [start: number, count: number]

/** Entries for places (placements) as a page's sections list them, in that order. */
export function placementEntries(ctx: Ctx, placementIds: readonly string[]): ReferenceEntry[] {
  return referenceEntries(ctx, entryRows(ctx, placementIds))
}

/** Windows of a list held as its entries' places, in order: their rows built for the windows alone. */
export function placesWindows(ctx: Ctx, places: readonly string[], windows: readonly WindowAsked[]): Array<ListWindow<ReferenceEntry>> {
  return windows.map(([start, count]) => {
    const from = Math.max(0, Math.min(Math.floor(start), places.length))
    return { length: places.length, start: from, rows: referenceEntries(ctx, entryRows(ctx, places.slice(from, from + Math.max(0, Math.floor(count))))) }
  })
}

/** Windows of a list held as its entries' holders, in order: each window's holders placed (`canonicalPlaces`) and their rows built for it alone. */
function holderWindows(ctx: Ctx, holders: readonly string[], windows: readonly WindowAsked[]): Array<ListWindow<ReferenceEntry>> {
  return windows.map(([start, count]) => {
    const from = Math.max(0, Math.min(Math.floor(start), holders.length))
    const page = holders.slice(from, from + Math.max(0, Math.floor(count)))
    return { length: holders.length, start: from, rows: referenceEntries(ctx, entryRows(ctx, canonicalPlaces(ctx, page))) }
  })
}

/**
 * The named sections under a block's Properties: the blocks whose fields
 * point at it, grouped by the inverse name their definitions give, two
 * fields of one name in one section (Miguel's answers of 2026-10-18), in
 * the order References lists them. Unfiltered. Each with its first `limit`
 * entries and its total; a window reads the rest (`readEntriesWindows`,
 * EA10).
 */
export function getInverseRelations(ctx: Ctx, blockId: string, limit: number = LIST_FIRST_WINDOW, withMade = false): InverseRelation[] {
  const sections: InverseRelation[] = namedSections(holdersOf(ctx, blockId)).map(({ name, propertyIds, holders }) => ({
    name,
    propertyIds,
    entries: referenceEntries(ctx, entryRows(ctx, canonicalPlaces(ctx, holders.slice(0, limit)))),
    total: holders.length,
  }))
  // On a place's own page, the notes made there come first (docs/plans/map-section.md, part 2).
  if (!withMade) return sections
  const made = madeHereCount(ctx, blockId)
  if (made === 0) return sections
  return [
    { name: MADE_HERE, made: true, propertyIds: [], entries: placementEntries(ctx, madeHerePlacements(ctx, blockId, 0, limit)), total: made },
    ...sections,
  ]
}

/** "Mentioned in": each place of a block whose text links to the block, as its count reads them (EA5). */
function mentionsSql(): string {
  // The links come first (CROSS JOIN keeps that order): ordered by when each
  // changed, SQLite would rather walk every block in that order and look
  // each up. Different blocks only: clones (which share block_id and
  // resolve through the placements table) are "Cloned in". A pin in
  // Favorites is a sidebar affordance, no reference, and a mentioning
  // block's Library entry counts only when the block lives nowhere else
  // (docs/plans/library-home-clones.md, D3).
  return `FROM block_links l
         CROSS JOIN blocks b ON b.id = l.source_id
         JOIN placements p ON p.block_id = b.id
         WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block'
         AND b.id != ?
         AND b.id NOT IN (SELECT block_id FROM trash)
         AND ${notCode('b')}
         AND ${LISTED_MENTION_SQL}`
}

/** "Mentioned in" from `offset`, newest edit first, `limit` of them, and how many it lists: a window in SQL (EA10). */
function mentionsPage(ctx: Ctx, blockId: string, offset: number, limit: number, counted?: number): { rows: MentionRow[]; total: number } {
  const total = counted ?? pluckGet<number>(ctx.db, `SELECT COUNT(*) ${mentionsSql()}`, blockId, blockId) ?? 0
  const from = Math.max(0, Math.min(Math.floor(offset), total))
  const places = pluckAll<string>(
    ctx.db,
    `SELECT p.id ${mentionsSql()} ORDER BY b.updated_at DESC, b.id DESC, p.id LIMIT ? OFFSET ?`,
    blockId,
    blockId,
    Math.max(0, Math.floor(limit)),
    from,
  )
  return { rows: entryRows(ctx, places), total }
}

export function getBlockReferences(
  ctx: Ctx,
  blockId: string,
  mentionsLimit: number,
  mentionsOffset: number,
  clonesLimit: number,
  clonesOffset: number,
  propertyLimit: number,
  propertyOffset: number,
  currentParentId: string | null,
): BlockReferences {
  // --- 1. Mentions: every place of a block whose text links to it, the
  // page asked for read in SQL (EA10). ---
  const mentions = mentionsPage(ctx, blockId, mentionsOffset, mentionsLimit)

  // --- 2. Clones: every other placement of this same block, surfaced
  // as the *parent* it lives under (not the clone itself, which the
  // hoisted view already shows). Two clones sharing a parent collapse
  // to one entry; the breadcrumb stops at the grandparent so the parent
  // can render as an OutlineItem. Skip when the cloned block itself is
  // trashed — its placements are orphan rows the org file no longer
  // carries, and surfacing them produces phantom "Cloned in" entries.
  // The oldest parent comes first: when a place was made is in no file, so a
  // reload gives them all one time, where each parent's own time is in its
  // heading (backlog #1816). The phone's `places` keep the same order
  // (`org-sync/snapshot-relations.ts`).
  const blockTrashed = countOr(ctx.db, 0, 'SELECT COUNT(*) FROM trash WHERE block_id = ?', blockId)

  const fieldsParents = new Set(pluckAll<string>(ctx.db, `SELECT parent_id FROM placements WHERE block_id = ? AND ${PROPERTY_HOMES_SQL}`, blockId))
  const cloneParentIds: Array<string | null> =
    blockTrashed > 0
      ? []
      : pluckAll<string | null>(
          ctx.db,
          `SELECT p.parent_id FROM placements p LEFT JOIN blocks b ON b.id = p.parent_id
         WHERE p.block_id = ?
         ORDER BY b.created_at, p.parent_id`,
          blockId,
        )
          // Exclude the placement the user is currently viewing through —
          // otherwise the hoisted location would appear in its own list.
          .filter((pid) => pid !== currentParentId)
          // Pinning the block adds a placement under Favorites, but pins
          // are a sidebar affordance — never surface them as a clone.
          .filter((pid) => pid !== FAVORITES_BLOCK_ID)
          // Nor the Library entry, which filing makes
          // (docs/plans/library-home-clones.md, D3).
          .filter((pid) => pid !== LIBRARY_BLOCK_ID)
          // Nor, for a property, the Properties anchor or a tag's Fields, Options
          // or Template: "Used by tags" lists those.
          .filter((pid) => pid === null || !fieldsParents.has(pid))

  // Dedup parent ids while preserving order.
  const seenParents = new Set<string>()
  const uniqueParentIds: string[] = cloneParentIds
    .filter((pid): pid is string => pid !== null)
    .filter((pid) => {
      if (seenParents.has(pid)) return false
      seenParents.add(pid)
      return true
    })
    // Skip placements directly under root — they have no parent block
    // to render as an outline item.
    .filter((pid) => pid !== ROOT_BLOCK_ID)

  // Each parent as a row at its canonical placement; its counts and marks
  // come with the rest of the entries (`completeRows`).
  const parents: ParentRow[] = []
  for (const pid of uniqueParentIds) {
    // Skip if the parent block is trashed.
    const trashed = countOr(ctx.db, 0, 'SELECT COUNT(*) FROM trash WHERE block_id = ?', pid)
    if (trashed > 0) {
      continue
    }
    const parentBlockRow = rawGet(ctx.db, 'SELECT id, content, type, created_at, updated_at, kind FROM blocks WHERE id = ?', pid) as
      | [string, string, string | null, number, number, string | null]
      | undefined
    if (parentBlockRow === undefined) {
      continue
    }
    const parentBlock = toBlock({
      id: parentBlockRow[0],
      content: parentBlockRow[1],
      type: parentBlockRow[2],
      kind: parentBlockRow[5],
      created_at: parentBlockRow[3],
      updated_at: parentBlockRow[4],
      template_tag: null,
    })
    const canonical = pickCanonicalPlacement(ctx, pid)
    if (canonical === null) {
      continue
    }
    parents.push({
      parent: { block: parentBlock, placement: canonical, placementCount: 0, referenceCount: 0 },
      grandparentId: canonical.parentId,
    })
  }

  const mentionedInTotal = mentions.total
  const clonedInTotal = parents.length

  // --- 3. Apply pagination ---
  const parentsPage = paginate(parents, clonesOffset, clonesLimit)

  // --- 4. Property references: the holders of a field naming the block,
  // grouped by the field's name (`holders.ts`), each holder at its
  // canonical placement (Library if present, else oldest) so a block with
  // multiple clones produces one entry, not one per clone, picked for the
  // page alone. A holder whose value holds a pill of the block beside text
  // is listed under that property too (O5): "Directed by @Chen Ka-wing" on
  // the film; a day lists the Date values it falls in
  // (docs/plans/datetime.md, DT1). The holders of a field with an inverse
  // name are listed in its section under the block's Properties
  // (`getInverseRelations`), not here.
  const propGroups = fieldGroups(holdersOf(ctx, blockId))
  const propPages = propGroups.map(({ holders }) => entryRows(ctx, canonicalPlaces(ctx, paginate(holders, propertyOffset, propertyLimit))))

  // --- 5. Build ancestor paths for all paginated results.
  // Mentions and property entries breadcrumb to their placement.parentId.
  // Cloned-in entries breadcrumb to the *grandparent* — the parent's own
  // canonical placement parent — since the parent itself is rendered as
  // an OutlineItem below the breadcrumb. A Library entry or a pin there
  // starts the path where the node lives instead (`pathParentId`).
  const allParentIds: Array<string | null> = [
    ...mentions.rows.map((r) => pathParentId(ctx, r.block.id, r.placement.parentId)),
    ...parentsPage.map((p) => pathParentId(ctx, p.parent.block.id, p.grandparentId)),
    ...propPages.flatMap((rows) => rows.map((r) => pathParentId(ctx, r.block.id, r.placement.parentId))),
  ]

  const ancestorMap = buildAncestorPaths(ctx, allParentIds)

  // --- 6. Assemble result ---
  const toRefEntry = (fts: MentionRow, ancestors: Map<string, AncestorEntry[]>): ReferenceEntry => {
    const pid = pathParentId(ctx, fts.block.id, fts.placement.parentId)
    const anc = (pid !== null ? ancestors.get(pid) : undefined) ?? []
    return {
      block: fts.block,
      placement: fts.placement,
      placementCount: fts.placementCount,
      referenceCount: fts.referenceCount,
      ancestors: anc,
    }
  }

  const mentionedIn: ReferenceEntry[] = mentions.rows.map((r) => toRefEntry(r, ancestorMap))

  const clonedIn: ClonedInEntry[] = parentsPage.map((p) => {
    const gid = pathParentId(ctx, p.parent.block.id, p.grandparentId)
    const anc = (gid !== null ? ancestorMap.get(gid) : undefined) ?? []
    return {
      parent: p.parent,
      clonedBlockId: blockId,
      ancestors: anc,
    }
  })

  const appearsAsProperty: PropertyReferenceGroup[] = propGroups.map(({ name, propertyId: pid, holders }, g) => {
    const total = holders.length
    const entries: ReferenceEntry[] = present(propPages[g]).map((pr) => {
      const parentId = pathParentId(ctx, pr.block.id, pr.placement.parentId)
      const anc = (parentId !== null ? ancestorMap.get(parentId) : undefined) ?? []
      return {
        block: pr.block,
        placement: pr.placement,
        placementCount: pr.placementCount,
        referenceCount: pr.referenceCount,
        ancestors: anc,
      }
    })
    // A key typed by hand has no definition: its group's id is null, as it
    // always reached the window, whatever the type says.
    return { propertyName: name, propertyId: pid as string, entries, total }
  })

  // --- 7. Tag blocks whose schema includes this block as a property ---
  const usedByTags: ReferenceEntry[] = rawAll(
    ctx.db,
    'SELECT DISTINCT t.id, t.content, t.type, t.kind, t.created_at, t.updated_at, ' +
      '       pl.id, pl.block_id, pl.parent_id, pl.position, pl.created_at, pl.is_reference ' +
      'FROM tag_properties tp ' +
      'JOIN placements pl ON pl.parent_id = ? ' +
      'JOIN blocks t ON t.id = pl.block_id AND t.content = tp.tag ' +
      'WHERE tp.property_id = ? AND t.id NOT IN (SELECT block_id FROM trash) ' +
      'ORDER BY t.content ASC',
    TAGS_BLOCK_ID,
    blockId,
  ).map(tagEntry)

  // --- 7b. The nodes holding this property ad hoc, each at its first place outside the Library ---
  const heldBy = referenceEntries(
    ctx,
    rawAll(
      ctx.db,
      'SELECT b.id, b.content, b.type, b.kind, b.created_at, b.updated_at, ' +
        '       pl.id, pl.block_id, pl.parent_id, pl.position, pl.created_at, pl.is_reference ' +
        'FROM block_properties bp JOIN blocks b ON b.id = bp.block_id ' +
        'JOIN placements pl ON pl.id = (SELECT p.id FROM placements p WHERE p.block_id = b.id ORDER BY p.parent_id = ?, p.created_at LIMIT 1) ' +
        "WHERE bp.property_id = ? AND bp.source = 'adhoc' AND b.id NOT IN (SELECT block_id FROM trash) " +
        'AND EXISTS (SELECT 1 FROM block_property_values v WHERE v.property_id = bp.id) ' +
        'ORDER BY b.content COLLATE NOCASE',
      LIBRARY_BLOCK_ID,
      blockId,
    ).map((r) => ({ ...blockAndPlaceOf(r), placementCount: 1, referenceCount: 0 })),
  )

  // --- 8. Tags that extend this one (T7), when this block is a tag ---
  const extendedBy: ReferenceEntry[] = rawAll(
    ctx.db,
    'SELECT t.id, t.content, t.type, t.kind, t.created_at, t.updated_at, ' +
      '       pl.id, pl.block_id, pl.parent_id, pl.position, pl.created_at, pl.is_reference ' +
      'FROM tag_extends e ' +
      'JOIN blocks t ON t.id = e.tag_id ' +
      'JOIN placements pl ON pl.block_id = t.id AND pl.parent_id = ? ' +
      "WHERE e.parent_id = ? AND t.content != '' AND t.id NOT IN (SELECT block_id FROM trash) " +
      'ORDER BY pl.position ASC',
    TAGS_BLOCK_ID,
    blockId,
  ).map(tagEntry)

  // --- 9. The clippings of the PDF this block holds (MD2b), wherever they
  // are: every quote block whose `:NOTER_DOCUMENT:` names the PDF, and the
  // quote blocks with a place under this block that name none, from before
  // a clipping carried its PDF. Each as its row at its first place, in page
  // order. ---
  const CLIP_COLUMNS =
    'SELECT DISTINCT q.id, q.content, q.type, q.kind, q.created_at, q.updated_at, ' +
    '       pl.id, pl.block_id, pl.parent_id, pl.position, pl.created_at, pl.is_reference, ' +
    '       q.clip_place, q.clip_document, (SELECT COUNT(*) FROM placements WHERE block_id = q.id) ' +
    'FROM blocks q ' +
    'JOIN placements pl ON pl.id = (SELECT id FROM placements WHERE block_id = q.id ORDER BY created_at ASC, rowid ASC LIMIT 1) '
  const placeOf = (r: unknown[]) => noterPage(r[12] as string | null) ?? { page: Number.MAX_SAFE_INTEGER, top: null, left: null }
  const inPageOrder = (rows: unknown[][]) =>
    rows.sort((a, b) => {
      const pa = placeOf(a)
      const pb = placeOf(b)
      return pa.page - pb.page || (pa.top ?? 0) - (pb.top ?? 0)
    })
  const entriesOf = (rows: unknown[][]): ReferenceEntry[] => {
    const ancestorsOf = buildAncestorPaths(
      ctx,
      rows.map((r) => r[8] as string | null),
    )
    return rows.map((r) => {
      const pid = pathParentId(ctx, r[0] as string, r[8] as string | null)
      return {
        ...blockAndPlaceOf(r, { clip_place: r[12] as string | null, clip_document: r[13] as string | null }),
        placementCount: r[14] as number,
        referenceCount: 0,
        ancestors: (pid !== null ? ancestorsOf.get(pid) : undefined) ?? [],
      }
    })
  }
  const own = ctx.db.prepare('SELECT content, kind, clip_document FROM blocks WHERE id = ?').get(blockId) as
    | { content: string; kind: string | null; clip_document: string | null }
    | undefined
  const pdfPaths = [...(own?.content ?? '').matchAll(/\[\[file:([^\]\n]+?\.pdf)\]/giu)].map((m) => present(m[1]))
  const clippings = entriesOf(
    pdfPaths.length === 0
      ? []
      : inPageOrder(
          rawAll(
            ctx.db,
            CLIP_COLUMNS +
              `WHERE q.kind = '${QUOTE_KIND}' AND q.clip_place IS NOT NULL AND q.id NOT IN (SELECT block_id FROM trash) ` +
              `AND (q.clip_document IN (${pdfPaths.map(() => '?').join(', ')}) ` +
              '     OR (q.clip_document IS NULL AND EXISTS (SELECT 1 FROM placements WHERE block_id = q.id AND parent_id = ?))) ' +
              'ORDER BY q.created_at ASC',
            ...pdfPaths,
            blockId,
          ),
        ),
  )

  // --- 9b. A clipping's own page (your answer of 2026-11-13): the rows
  // holding the PDF it was clipped from, as Clipped from, each at its first
  // place, by when it was made; then the other clippings of the same PDF in
  // page order, as the PDF's page lists them. Read by its
  // `:NOTER_DOCUMENT:`, so a copy of a clipping lists the same; the rows by
  // the links index, a lookup. ---
  const clipDocument = own?.kind === QUOTE_KIND ? own.clip_document : null
  const clippedFrom = entriesOf(
    clipDocument === null
      ? []
      : rawAll(
          ctx.db,
          CLIP_COLUMNS +
            "WHERE q.id IN (SELECT source_id FROM block_links WHERE target = ? AND kind = 'file' AND source_kind = 'block') " +
            `AND q.id NOT IN (SELECT block_id FROM trash) AND q.kind IS NOT '${QUOTE_KIND}' ` +
            'ORDER BY q.created_at ASC, q.id ASC',
          clipDocument,
        ),
  )
  const otherClippings = entriesOf(
    clipDocument === null
      ? []
      : inPageOrder(
          rawAll(
            ctx.db,
            CLIP_COLUMNS +
              `WHERE q.clip_document = ? AND q.kind = '${QUOTE_KIND}' AND q.clip_place IS NOT NULL AND q.id <> ? ` +
              'AND q.id NOT IN (SELECT block_id FROM trash) ' +
              'ORDER BY q.created_at ASC',
            clipDocument,
            blockId,
          ),
        ),
  )

  // --- 10. Every entry as a row its list brought (EA6), in one read: an
  // entry reads nothing for itself as it mounts. ---
  completeRows(ctx, [
    ...mentionedIn,
    ...clonedIn.map((c) => c.parent),
    ...appearsAsProperty.flatMap((g) => g.entries),
    ...usedByTags,
    ...extendedBy,
    ...clippings,
    ...clippedFrom,
    ...otherClippings,
  ])

  return {
    mentionedIn,
    mentionedInTotal,
    clonedIn,
    clonedInTotal,
    appearsAsProperty,
    usedByTags,
    heldBy,
    extendedBy,
    clippings,
    clipDocument,
    clippedFrom,
    otherClippings,
  }
}

// --- a list of entries by window (EA10, docs/plans/ea10-long-lists-by-window.md, §2) ---

// Each takes a call's windows of one list together, so the list's length,
// or its entries' places, are read once however many windows it holds.

/** "Mentioned in"'s windows, each its entries from its start, with the list's length. */
export function readMentionsWindows(ctx: Ctx, blockId: string, windows: readonly WindowAsked[]): Array<ListWindow<ReferenceEntry>> {
  const total = pluckGet<number>(ctx.db, `SELECT COUNT(*) ${mentionsSql()}`, blockId, blockId) ?? 0
  return windows.map(([start, count]) => {
    const { rows } = mentionsPage(ctx, blockId, start, count, total)
    return { length: total, start: Math.max(0, Math.min(Math.floor(start), total)), rows: referenceEntries(ctx, rows) }
  })
}

/** "Appears as" the field named `name`, by window. */
export function readFieldWindows(ctx: Ctx, blockId: string, name: string, windows: readonly WindowAsked[]): Array<ListWindow<ReferenceEntry>> {
  return holderWindows(ctx, fieldGroups(holdersOf(ctx, blockId)).find((group) => group.name === name)?.holders ?? [], windows)
}

/** A named section of `blockId`, by window: none when it has no such section. */
export function readNamedWindows(ctx: Ctx, blockId: string, name: string, windows: readonly WindowAsked[]): Array<ListWindow<ReferenceEntry>> {
  return holderWindows(ctx, namedSections(holdersOf(ctx, blockId)).find((section) => section.name === name)?.holders ?? [], windows)
}
