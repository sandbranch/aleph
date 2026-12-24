// Where a block placed on a tag goes, and whether a block is a live tag or
// one of its containers: the reads a block's writes and its moves ask of a
// tag. A leaf below the writes (docs/plans/split-blocks.md, seam 14).
import { TAGS_BLOCK_ID, TEMPLATE_KIND } from '@aleph/org'
import { ensureTagContainer, getTagContainer } from './tag-blocks.js'
import { AppError, type Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { isPropertyDefinition } from './properties-anchor.js'
import { now } from '@aleph/shared/clock'

function tagName(ctx: Ctx, tagBlockId: string): string | null {
  const row = statement(
    ctx.db,
    'SELECT b.content FROM blocks b JOIN placements p ON p.block_id = b.id ' +
      'WHERE b.id = ? AND p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash)',
    { pluck: true },
  ).get(tagBlockId, TAGS_BLOCK_ID) as string | undefined
  return row === undefined || row === '' ? null : row
}

/**
 * Whether `blockId` is one of a live tag's containers of `kinds`, placed on
 * it, or on the tag `on` when given. The file writes a tag's fields and
 * template as its containers' rows, and a load reads them only on a tag
 * (EA13d): a container off its tag, or its Fields in the trash while the tag
 * isn't, loses them at the next load. Every container of a kind counts, not
 * only the first (`getTagContainer`): a tag can hold two Templates, one
 * restored beside one made meanwhile, or one from each of two computers.
 */
export function isTagContainerOnTag(ctx: Ctx, blockId: string, kinds: readonly string[], on?: string): boolean {
  const onTag = on === undefined ? [] : [on]
  return (
    statement(
      ctx.db,
      'SELECT 1 FROM blocks c JOIN placements p ON p.block_id = c.id JOIN placements t ON t.block_id = p.parent_id ' +
        `WHERE c.id = ? AND c.kind IN (${kinds.map(() => '?').join(', ')}) AND t.parent_id = ? ` +
        'AND p.parent_id NOT IN (SELECT block_id FROM trash)' +
        (on === undefined ? '' : ' AND p.parent_id = ?'),
    ).get(blockId, ...kinds, TAGS_BLOCK_ID, ...onTag) !== undefined
  )
}

/** Is `blockId` a live tag block — a named direct child of the Tags anchor? */
export function isTagBlock(ctx: Ctx, blockId: string): boolean {
  return tagName(ctx, blockId) !== null
}

/**
 * Where a block created or placed directly under a tag actually goes (C2).
 *
 * A plain block goes into the tag's Template, created if missing, empty or
 * named: no row is typed on a tag (docs/plans/tag-page-config-only.md).
 * Anything with a kind (the containers themselves, a search node) stays on
 * the tag. Returns `parentId` unchanged for any parent that is not a tag.
 */
export function routeUnderTag(ctx: Ctx, parentId: string | null, block: { id: string | null; kind: string | null }): string | null {
  if (parentId === null || block.kind !== null || !isTagBlock(ctx, parentId)) return parentId
  if (block.id !== null && isPropertyDefinition(ctx.db, block.id)) {
    throw AppError.invalidInput('A field stays in its tag’s Fields.')
  }
  return getTagContainer(ctx, parentId, TEMPLATE_KIND) ?? ensureTagContainer(ctx, parentId, TEMPLATE_KIND, now())
}
