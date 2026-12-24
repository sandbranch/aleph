// A node's other names (docs/plans/other-names.md): set from the names
// editor, swapped with the main name by "Make main", and put back by undo.
// How the labels follow them is ./labels.ts.

import { ANCHOR_BLOCK_IDS, CODE_KIND, CONTAINER_KINDS, type BlockKind, type NodeNames, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { updateBlock } from './block-edits.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { blockLabel } from './code-blocks.js'
import { AppError, type Ctx } from './context.js'
import { followRenamedLabels, rewriteMentionLabels, rewriteTrailLabels, rewriteValueLabels, settleLabels } from './labels.js'
import { namesColumn, normalizeNames, readNames } from './names.js'
import { isPropertyDefinition } from './properties-anchor.js'
import { isTagBlock } from './tag-routing.js'
import { nodeValueLabel } from './value-labels.js'

interface NamesRow {
  content: string
  kind: string | null
  type: string | null
  aliases: string | null
}

function namesRow(ctx: Ctx, id: string): NamesRow {
  const row = statement(ctx.db, 'SELECT content, kind, type, aliases FROM blocks WHERE id = ?').get(id) as
    | NamesRow
    | undefined
  if (row === undefined) throw AppError.notFound(id)
  return row
}

/**
 * Whether the block may have other names. A tag's or a field's name is
 * schema and a day's is its date; an anchor, a container and a code block
 * have no name a mention stands for; a block with no place has no heading.
 */
export function mayHaveOtherNames(ctx: Ctx, id: string): boolean {
  if (ANCHOR_BLOCK_IDS.has(id)) return false
  const { kind } = namesRow(ctx, id)
  // A block with no place has no heading to carry them: a value's own block
  // is written on its holder's drawer line.
  if (statement(ctx.db, 'SELECT EXISTS(SELECT 1 FROM placements WHERE block_id = ?)', { pluck: true }).get(id) === 0) return false
  if (kind === CODE_KIND || CONTAINER_KINDS.includes(kind as BlockKind)) return false
  return !isTagBlock(ctx, id) && !isPropertyDefinition(ctx.db, id) && !isCalendarBlock(ctx.db, id)
}

/**
 * Set the node's other names, in order. `renamed` pairs a name with what the
 * editor made of it: the labels that said the old one take the new one.
 * Returns the names kept (`normalizeNames`).
 */
export function setOtherNames(
  ctx: Ctx,
  id: string,
  names: readonly string[],
  renamed: ReadonlyArray<{ from: string; to: string }>,
): string[] {
  if (!mayHaveOtherNames(ctx, id)) throw AppError.invalidInput('this block takes no other names')
  const row = namesRow(ctx, id)
  const before = readNames(row.aliases)
  const next = normalizeNames(names, blockLabel(row.content, row.kind))
  if (JSON.stringify(next) === JSON.stringify(before)) return next
  const now = clockNow()
  ctx.db.transaction(() => {
    statement(ctx.db, 'UPDATE blocks SET aliases = ?, updated_at = ? WHERE id = ?').run(namesColumn(next), now, id)
    for (const { from, to } of renamed) {
      if (!before.includes(from) || next.includes(from) || !next.includes(to)) continue
      rewriteMentionLabels(ctx.db, id, from, to)
      rewriteValueLabels(ctx.db, id, from, to, now)
      rewriteTrailLabels(ctx.db, id, from, to, now)
    }
  })()
  ctx.requestOrgSync()
  return next
}

/**
 * "Make main": `name` becomes the node's text and its text one of its other
 * names, in `name`'s place. No label changes: each mention keeps its words,
 * and from now on follows the name it says.
 */
export function makeMainName(ctx: Ctx, id: string, name: string): NodeNames {
  settleLabels(ctx, id)
  const row = namesRow(ctx, id)
  const names = readNames(row.aliases)
  const at = names.indexOf(name)
  if (at === -1) throw AppError.invalidInput(`"${name}" is not one of its names`)
  const swapped = [...names]
  swapped[at] = blockLabel(row.content, row.kind)
  return restoreNames(ctx, id, name, swapped)
}

/**
 * Set the node's text and other names at once, relabelling nothing: what
 * undo and redo of "Make main" write.
 */
export function restoreNames(ctx: Ctx, id: string, content: string, names: readonly string[]): NodeNames {
  settleLabels(ctx, id)
  const { type, content: was, kind: wasKind } = namesRow(ctx, id)
  return ctx.db.transaction(() => {
    const block = updateBlock(ctx, id, content, type, { labels: 'keep' })
    const kept = normalizeNames(names, blockLabel(block.content, block.kind))
    statement(ctx.db, 'UPDATE blocks SET aliases = ? WHERE id = ?').run(namesColumn(kept), id)
    // No label changes: a value that followed the main name keeps the words
    // it showed, stored as its own (EA15b part 2), and one that says the new
    // main name follows it, as a load of the files reads them.
    const before = nodeValueLabel(was, wasKind)
    if (nodeValueLabel(block.content, block.kind) !== before) {
      const now = clockNow()
      statement(ctx.db, "UPDATE block_property_values SET value = ?, updated_at = ? WHERE ref_block_id = ? AND value = ''").run(before, now, id)
      followRenamedLabels(ctx.db, id, block.content, block.kind, now)
    }
    return { content: block.content, names: kept }
  })()
}
