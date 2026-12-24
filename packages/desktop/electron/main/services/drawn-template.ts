// The Template rows a day draws from no block (backlog #1586,
// docs/plans/calendar-tags.md, part 3).
//
// A day carries its level's tag with no line in any file
// (./calendar-tags.ts), so the tag's Template is never copied onto it: a
// thousand days would each be written for rows nobody touched. The window
// draws the rows in their place, and a gesture on one makes its copy.
//
// Days alone draw them. A row written straight under a year or a month
// would read as a month or a day, which are what they are by their place
// (docs/engine.md, The folder and its files): a year's and a month's tag
// give their properties and no rows.
//
// `drawnTemplateOf` answers which rows a day draws: the copying itself, run
// for that day alone and rolled back, so a drawn row stands where its copy
// would, reads as its copy would, and leaves out what the day holds already
// or keeps out (`:TEMPLATE_DELETED:`). `makeDrawnCopy` writes one of them
// for good, under the ids the window drew it with.

import type { BlockWithPlacement, DrawnOp, DrawnRow, DrawnTemplate, SearchQuery } from '@aleph/shared'
import { TEMPLATE_KIND, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { dayTagOf } from './calendar-tags.js'
import { getChildUnder } from './child-rows.js'
import { keepingOwnWrappers } from './clones.js'
import { AppError, type Ctx } from './context.js'
import { readSearchResults } from './search.js'
import { getSearchQuery } from './search-queries.js'
import { findTagBlock, getTagContainer } from './tag-blocks.js'
import { lineageOf } from './tag-lineage.js'
import { broadcastTemplate, copyTemplateRow } from './template-broadcast.js'

/** A tag along a level tag's lineage that has a Template, farthest first, as a node takes them. */
interface LevelTemplate {
  tag: string
  tagId: string
  template: string
}

/** The tag blocks along `tag`'s lineage, and the Template of each that has one. */
function templatesOf(ctx: Ctx, tag: string): { tagIds: string[]; templates: LevelTemplate[] } {
  const tagIds: string[] = []
  const templates: LevelTemplate[] = []
  for (const { tag: source } of lineageOf(ctx.db, tag)) {
    const tagId = findTagBlock(ctx, source)
    if (tagId === null) continue
    tagIds.push(tagId)
    const template = getTagContainer(ctx, tagId, TEMPLATE_KIND)
    if (template !== null) templates.push({ tag: source, tagId, template })
  }
  return { tagIds, templates }
}

/** Every row under the Templates, at any depth. */
function rowsUnder(ctx: Ctx, templates: readonly LevelTemplate[]): string[] {
  if (templates.length === 0) return []
  return statement(
    ctx.db,
    'WITH RECURSIVE under(id) AS (SELECT block_id FROM placements WHERE parent_id IN (SELECT value FROM json_each(?)) ' +
      'UNION SELECT p.block_id FROM placements p JOIN under ON p.parent_id = under.id) SELECT id FROM under',
    { pluck: true },
  ).all(JSON.stringify(templates.map((t) => t.template))) as string[]
}

/**
 * The rows `nodeId` draws: null for a node that is no day, and for a day no
 * Calendar level tags. The
 * copying runs for the node and is rolled back, the memory a write keeps
 * with it put back, as a row made ahead is read (`madeUnder`).
 */
export function drawnTemplateOf(ctx: Ctx, nodeId: string): DrawnTemplate | null {
  const { db } = ctx
  const tag = dayTagOf(db, nodeId)
  if (tag === null) return null
  const { tagIds, templates } = templatesOf(ctx, tag)
  const sources = rowsUnder(ctx, templates)
  const containers = templates.map((t) => t.template)
  const reads = { blocks: [nodeId, ...tagIds, ...containers, ...sources], lists: [nodeId, ...tagIds, ...containers, ...sources] }
  if (sources.length === 0) return { nodeId, rows: [], reads }
  const quiet: Ctx = { ...ctx, requestOrgSync: () => {} }
  return keepingOwnWrappers(ctx, () => {
    db.exec('SAVEPOINT drawn_template')
    try {
      const last = (statement(db, 'SELECT MAX(rowid) FROM blocks', { pluck: true }).get() as number | null) ?? 0
      const now = clockNow()
      for (const t of templates) broadcastTemplate(db, t.tag, t.template, [nodeId], now)
      const made = statement(
        db,
        'SELECT b.id AS id, b.template_source_id AS sourceId, p.parent_id AS parentId FROM blocks b ' +
          'JOIN placements p ON p.block_id = b.id WHERE b.rowid > ? ORDER BY b.rowid',
      ).all(last) as Array<{ id: string; sourceId: string; parentId: string }>
      const rows: DrawnRow[] = []
      const parents = new Set<string>()
      for (const m of made) {
        const row: BlockWithPlacement | null = getChildUnder(quiet, m.parentId, m.id)
        if (row === null) continue
        const query = row.block.kind === 'search' ? getSearchQuery(quiet, m.sourceId) : null
        rows.push({ sourceId: m.sourceId, row, ...(query !== null ? { query } : {}) })
        parents.add(m.parentId)
      }
      const madeIds = new Set(made.map((m) => m.id))
      // A copy the node holds that a drawn row stands under: its list moves the row.
      for (const parent of parents) if (!madeIds.has(parent) && parent !== nodeId) reads.lists.push(parent)
      return { nodeId, rows, reads }
    } finally {
      db.exec('ROLLBACK TO drawn_template')
      db.exec('RELEASE drawn_template')
    }
  })
}

/** The Template row `sourceId` as a copy is made of it: the row it stands under, and the Template and tag it belongs to. */
function sourceOf(ctx: Ctx, sourceId: string, templates: readonly LevelTemplate[]): { parent: string; of: LevelTemplate } | null {
  const up = statement(
    ctx.db,
    'WITH RECURSIVE up(id, depth) AS (SELECT ?, 0 UNION ALL SELECT p.parent_id, up.depth + 1 FROM placements p JOIN up ON p.block_id = up.id ' +
      'WHERE p.parent_id IS NOT NULL AND up.depth < 64) SELECT id FROM up ORDER BY depth',
    { pluck: true },
  ).all(sourceId) as string[]
  const parent = up[1]
  if (parent === undefined) return null
  for (const id of up.slice(1)) {
    const of = templates.find((t) => t.template === id)
    if (of !== undefined) return { parent, of }
  }
  return null
}

/**
 * A drawn row made its copy, as the window drew it: refused where the node's
 * level gives no such row, the node keeps the row or one above it out, the
 * place is not the one the copying gives it, or a copy stands there already.
 */
export function makeDrawnCopy(ctx: Ctx, op: DrawnOp): void {
  const { db } = ctx
  const refuse = (why: string): never => {
    throw AppError.invalidInput(`${why}: ${op.sourceId} on ${op.nodeId}`)
  }
  const tag = dayTagOf(db, op.nodeId)
  if (tag === null) return refuse('The node is no day its level tags')
  const source = sourceOf(ctx, op.sourceId, templatesOf(ctx, tag).templates)
  if (source === null) return refuse("The row is in no Template of the node's level")
  const taken = statement(db, 'SELECT 1 FROM blocks WHERE id = ? UNION ALL SELECT 1 FROM placements WHERE id = ?').get(op.blockId, op.placementId)
  if (taken !== undefined) return refuse("The row's ids are taken")
  if (statement(db, 'SELECT 1 FROM block_template_declines WHERE block_id = ? AND source_id = ?').get(op.nodeId, op.sourceId) !== undefined) {
    return refuse('The node keeps the row out')
  }
  // Under the node for a row at the Template's top, under the copy of the row above it for any other.
  const under =
    source.parent === source.of.template
      ? op.parentId === op.nodeId
      : statement(db, 'SELECT 1 FROM blocks WHERE id = ? AND template_source_id = ? AND id NOT IN (SELECT block_id FROM trash)').get(
          op.parentId,
          source.parent,
        ) !== undefined
  if (!under) return refuse('The row stands somewhere else than the copying puts it')
  const copied = statement(
    db,
    'SELECT 1 FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.template_source_id = ? ' +
      'AND b.id NOT IN (SELECT block_id FROM trash)',
  ).get(op.parentId, op.sourceId)
  if (copied !== undefined) return refuse('A copy of the row stands there already')
  const at = { blockId: op.blockId, placementId: op.placementId, parentId: op.parentId, position: op.position }
  if (!copyTemplateRow(db, { tag: source.of.tag, sourceParent: source.parent, sourceId: op.sourceId }, at, op.at)) return refuse('The row seeds nothing')
  ctx.requestOrgSync()
}

/**
 * The results of a search row a day draws (part 4): the Template search
 * `sourceId`, run whole with `query` as if it stood under `under`, on the
 * day `day` (its "this day", #1587), in the Template search's view. Asked while the row is on screen and never kept:
 * a thousand days of one Template search cost nothing until one is looked
 * at, and a day looked at costs one run, then one each time writing pauses.
 */
export function drawnSearchResults(ctx: Ctx, sourceId: string, under: string, day: string, query: SearchQuery): Promise<BlockWithPlacement[]> {
  return readSearchResults(ctx, sourceId, query, { under, day })
}
