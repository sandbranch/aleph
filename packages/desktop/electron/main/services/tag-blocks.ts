// Tag blocks and their templates: a node's tags read, a tag's block found and
// made, its Fields container, and the template copies its rows follow
// (docs/plans/split-blocks.md, seam 12).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { rawAll, pluckGet } from './sql-rows.js'
import { newBlockId, CODE_KIND, QUOTE_KIND, TRAIL_KIND, type BlockTag, now as clockNow } from '@aleph/shared'
import { TAGS_BLOCK_ID, FIELDS_KIND, TEMPLATE_KIND } from '@aleph/org'
import { copyTrailQuestion } from './trail-question.js'
import { AppError, type Ctx } from './context.js'
import { positionAfterLast, positionBeforeFirst } from './positions.js'
import { ensureTagColors } from './tag-colors.js'
import { blocksAtOrBelow, lineageOf } from './tag-lineage.js'
import { COPIED_KINDS, broadcastTemplate, promoteTemplateChildrenToTop } from './template-broadcast.js'
import { declinesUnder } from './template-declines.js'

export function getBlockTags(ctx: Ctx, blockId: string): BlockTag[] {
  const rows = rawAll(ctx.db, 'SELECT block_id, tag, created_at FROM block_tags WHERE block_id = ? AND implied = 0 ORDER BY tag ASC', blockId)
  return rows.map((row) => ({
    blockId: row[0] as string,
    tag: row[1] as string,
    createdAt: row[2] as number,
  }))
}

/**
 * Find the canonical block under the Tags anchor whose content matches
 * `tag`, creating one if it doesn't exist. Tags are first-class blocks
 * from this point on — their children form the tag's default-content
 * template. Each tag block is uniquely identified by name (canonical
 * lowercase-kebab form, set by the caller). The block lives directly
 * under `TAGS_BLOCK_ID`; its children are the template tree.
 */
/** The tag's block under the Tags anchor, if the tag has one. */
export function findTagBlock(ctx: Ctx, tag: string): string | null {
  return (
    pluckGet<string>(
      ctx.db,
      'SELECT b.id FROM blocks b ' +
        'JOIN placements p ON p.block_id = b.id ' +
        'WHERE p.parent_id = ? AND b.content = ? ' +
        'AND b.id NOT IN (SELECT block_id FROM trash)',
      TAGS_BLOCK_ID,
      tag,
    ) ?? null
  )
}

export function findOrCreateTagBlock(ctx: Ctx, tag: string, now: number): string {
  const { db } = ctx
  const existing = findTagBlock(ctx, tag)
  if (existing !== null) {
    return existing
  }
  const blockId = newBlockId(now)
  statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(blockId, tag, now, now)
  const placementId = randomUUID()
  const pos = positionAfterLast(db, TAGS_BLOCK_ID)
  statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
    placementId,
    blockId,
    TAGS_BLOCK_ID,
    pos,
    now,
  )
  // A tag takes its colour when it comes to exist (docs/plans/tag-colours.md),
  // and its Fields, shown from the start, empty until a field is added.
  ensureTagColors(db)
  ensureTagContainer(ctx, blockId, FIELDS_KIND, now)
  return blockId
}

/**
 * Recursively copy every descendant of `sourceBlockId` under
 * `targetBlockId`, generating fresh UUIDs for both blocks and placements.
 * Source positions are preserved (different parent → no collision). Used by
 * `addTag` to seed the tag's template tree onto a freshly-tagged block.
 * When `templateTag` is non-null, every freshly-created block gets
 * `blocks.template_tag` set to that tag — this drives the colored-bullet UI
 * affordance and the always-on-top ordering. The marker propagates down the
 * recursive copy so a template tree two levels deep stays fully marked.
 */
function deepCopySubtree(ctx: Ctx, sourceBlockId: string, targetBlockId: string, now: number, templateTag: string | null): void {
  const { db } = ctx
  // A code block's copy is a code block (C3): its kind and header go with
  // it. A quote block's is a quote block, with its place (MD2). A search
  // node's is a search node, with its query (FD2). A trail's is a trail, with
  // its question. A formula's is a formula (FX2). The kinds are `COPIED_KINDS`.
  const children = rawAll(
    db,
    'SELECT b.id, b.content, p.position, ' +
      `CASE WHEN b.kind IN (${COPIED_KINDS}) THEN b.kind END, CASE WHEN b.kind = '${CODE_KIND}' THEN b.code_header END, ` +
      `CASE WHEN b.kind = '${QUOTE_KIND}' THEN b.clip_place END, b.clip_document ` +
      'FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? ' +
      'AND b.id NOT IN (SELECT block_id FROM trash) ' +
      'AND b.id NOT IN (SELECT id FROM property_definitions) ' +
      'ORDER BY p.position ASC',
    sourceBlockId,
  )
  for (const child of children) {
    const srcChildId = child[0] as string
    const content = child[1] as string
    const position = child[2] as string
    const copyId = newBlockId(now)
    statement(
      db,
      'INSERT INTO blocks (id, content, type, template_tag, template_source_id, kind, code_header, clip_place, clip_document, created_at, updated_at) ' +
        'VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(copyId, content, templateTag, srcChildId, child[3] ?? null, child[4] ?? null, child[5] ?? null, child[6] ?? null, now, now)
    const newPlacementId = randomUUID()
    statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
      newPlacementId,
      copyId,
      targetBlockId,
      position,
      now,
    )
    if (child[3] === 'search') {
      statement(
        db,
        'INSERT OR IGNORE INTO block_search_queries (block_id, query_json, updated_at) ' +
          'SELECT ?, query_json, ? FROM block_search_queries WHERE block_id = ?',
      ).run(copyId, now, srcChildId)
    }
    if (child[3] === TRAIL_KIND) copyTrailQuestion(db, srcChildId, copyId, now)
    deepCopySubtree(ctx, srcChildId, copyId, now, templateTag)
  }
}

/**
 * If `blockId` lives inside the Tags anchor's subtree, return
 * `[tagBlockId, tagName]`. Used by mutations that change template content —
 * they need to know which tag to broadcast the change to. Returns null for
 * blocks outside the Tags subtree (the common case).
 */
export function resolveTagForTemplateBlock(ctx: Ctx, blockId: string): [string, string] | null {
  const { db } = ctx
  // Walk up the placement chain until we hit either TAGS_BLOCK_ID
  // (template territory) or a non-tag root (regular content). The
  // tag block is the descendant of TAGS_BLOCK_ID along this path —
  // i.e. the block whose parent_id == TAGS_BLOCK_ID.
  let cur = blockId
  for (;;) {
    const parent = pluckGet<string | null>(db, 'SELECT parent_id FROM placements WHERE block_id = ? LIMIT 1', cur)
    if (parent === undefined || parent === null) {
      return null
    }
    if (parent === TAGS_BLOCK_ID) {
      const name = pluckGet<string>(db, 'SELECT content FROM blocks WHERE id = ?', cur)
      if (name === undefined) {
        throw AppError.notFound(cur)
      }
      return [cur, name]
    }
    cur = parent
  }
}

/**
 * Make every block tagged with `tag`, or with a tag below it, carry a copy
 * of the current template subtree under the tag block. Existing copies are
 * preserved (matched by `template_source_id`); only missing pieces are
 * added, in bulk (./template-broadcast.ts). This is the broadcast
 * counterpart to `cascadeTrashTemplateCopies`: when the user authors new
 * template content, every existing tagged block picks it up automatically.
 */
export function syncTagTemplate(ctx: Ctx, tag: string, now: number, targets?: readonly string[]): void {
  const { db } = ctx
  const tagBlockId = findOrCreateTagBlock(ctx, tag, now)
  // The SOURCE is the tag's `Template` container, and ONLY that.
  //
  // There used to be a `?? tagBlockId` fallback here for unmigrated tags.
  // It did exactly the damage this comment warned about: once `Fields` is a
  // child of the tag block, sourcing from the tag block clones the container
  // onto every block carrying the tag. It put ~180 blocks named "Fields"
  // into the real workspace before a test caught it — and the test that was
  // supposed to catch it used a fixture that HAD a Template container, so it
  // never took the fallback.
  //
  // The fallback was unnecessary as well as harmful: `ensureTagContainers`
  // runs at load and gives any tag with loose children a Template container,
  // and it runs BEFORE this broadcast. No container means no template.
  const sourceParent = getTagContainer(ctx, tagBlockId, TEMPLATE_KIND)
  if (sourceParent === null) return
  // A tag's Template reaches the blocks of every tag that extends it too
  // (T7): their copies are marked with this tag, the one they came from.
  // `targets`, a reload's (EA11): the blocks it touched that carry the tag.
  db.transaction(() => {
    broadcastTemplate(db, tag, sourceParent, targets === undefined ? blocksAtOrBelow(db, tag) : [...targets], now)
  })()
}

/** A tag block's `Fields` or `Template` container, if it has one yet. */
export function getTagContainer(ctx: Ctx, tagBlockId: string, kind: string): string | null {
  return (
    pluckGet<string>(
      ctx.db,
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        'WHERE p.parent_id = ? AND b.kind = ? AND b.id NOT IN (SELECT block_id FROM trash) ' +
        'ORDER BY p.position ASC',
      tagBlockId,
      kind,
    ) ?? null
  )
}

/** The container, created on first use. Mirrors `ensureOptionsContainer`. */
export function ensureTagContainer(ctx: Ctx, tagBlockId: string, kind: string, now: number): string {
  const existing = getTagContainer(ctx, tagBlockId, kind)
  if (existing !== null) return existing
  const { db } = ctx
  const id = newBlockId(now)
  statement(db, 'INSERT INTO blocks (id, content, type, kind, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)').run(
    id,
    kind === FIELDS_KIND ? 'Fields' : 'Template',
    kind,
    now,
    now,
  )
  // Fields sorts before Template, which is the reading order of a tag page:
  // what the tag records, then what it seeds.
  const position = kind === FIELDS_KIND ? positionBeforeFirst(db, tagBlockId) : positionAfterLast(db, tagBlockId)
  statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
    randomUUID(),
    id,
    tagBlockId,
    position,
    now,
  )
  return id
}

/**
 * Seed onto `blockId` the Templates along `tag`'s lineage (T7): the farthest
 * ancestor's first, then each nearer tag's, `tag`'s own last. Each source tag
 * seeds once per block: a block whose direct children already hold copies
 * marked with a tag keeps them and gets no second set, so re-applying a tag,
 * or carrying a tag and a tag that extends it, or reaching one tag through
 * two parents, copies its rows once.
 *
 * The source is each tag's `Template` container and nothing else — the same
 * rule `syncTagTemplate` follows, for the same reason. Copying from the tag
 * block put its `Fields` and `Template` containers, as plain blocks named
 * "Fields" and "Template", on every block tagged with `#`.
 *
 * Returns the top-level copies made, for the caller's undo.
 */
export function seedLineageTemplates(ctx: Ctx, blockId: string, tag: string, now: number): string[] {
  const { db } = ctx
  const copiesOf = (source: string): string[] =>
    rawAll(
      db,
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        'WHERE p.parent_id = ? AND b.template_tag = ? AND b.id NOT IN (SELECT block_id FROM trash)',
      blockId,
      source,
    ).map((row) => row[0] as string)
  const seeded: string[] = []
  for (const { tag: source } of lineageOf(db, tag)) {
    const sourceBlock = findTagBlock(ctx, source)
    if (sourceBlock === null) continue
    const template = getTagContainer(ctx, sourceBlock, TEMPLATE_KIND)
    if (template === null || copiesOf(source).length > 0) continue
    // A block that keeps some of the rows out takes the rest
    // (docs/plans/template-rows-you-delete.md).
    if (declinesUnder(db, blockId, template)) broadcastTemplate(db, source, template, [blockId], now)
    else deepCopySubtree(ctx, template, blockId, now, source)
    seeded.push(...copiesOf(source))
  }
  if (seeded.length > 0) promoteTemplateChildrenToTop(db, blockId)
  return seeded
}

/**
 * Wrapper around `findOrCreateTagBlock`. Used by TagView to know which block
 * to render the template-authoring outliner against. Idempotent — callers
 * can mount/unmount freely.
 */
export function getOrCreateTagBlock(ctx: Ctx, tag: string): string {
  const now = clockNow()
  const id = findOrCreateTagBlock(ctx, tag, now)
  ctx.requestOrgSync()
  return id
}

/** The copies of Template rows under `blockId`, at every depth, each with its parent. */
export function copiesUnder(db: Database, blockId: string): Map<string, string> {
  return new Map(
    db
      .prepare(
        'WITH RECURSIVE under(id, parent) AS (SELECT block_id, parent_id FROM placements WHERE parent_id = ? ' +
          'UNION SELECT p.block_id, p.parent_id FROM placements p JOIN under ON p.parent_id = under.id) ' +
          'SELECT u.id, u.parent FROM under u JOIN blocks b ON b.id = u.id ' +
          'WHERE b.template_source_id IS NOT NULL AND b.id NOT IN (SELECT block_id FROM trash)',
      )
      .raw()
      .all(blockId) as Array<[string, string]>,
  )
}
