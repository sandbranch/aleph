// A tag's Text (backlog #31, docs/plans/built-text.md D1): Typed, where each
// row's text is the text you type, or Formula, where the tag's formula builds
// the text of every row it tags. The switch is `:TEXT_BY: formula` in the
// tag's drawer and a row of `tag_text_formulas` in the index; the formula is
// the tag's first live child of kind `formula` (`firstFormulaChild`), as a
// property set by a formula keeps its own (FX4, ./field-formula.ts).
//
// Choosing Formula writes the key and, when the tag has no formula row, one
// holding `=THIS`, last under the tag: THIS is each row's typed text, so no
// row changes until the formula grows (answer 2: no text is lost). Choosing
// Typed takes the key off and keeps the formula row, hidden; choosing
// Formula again finds it as it was. The builds follow from the log the
// switch's triggers fill (`builds_owed`, ./built-settle.ts).

import { BUILT_TEXT_STAND_IN, contentToPlainText, FORMULA_KIND, type BlockWithPlacement, type BuiltTextPreview, type TagTextBy, now } from '@aleph/shared'
import { TextBuilds } from './built-text.js'
import { AppError, type Ctx } from './context.js'
import { writeDefinitionRow } from './definition-rows.js'
import { firstFormulaChild } from './field-formula.js'
import { assertTag } from './tag-marks.js'
import { statement } from '../db/statements.js'

/** A new text formula's text: each row's typed text, so no row changes. */
const TYPED_ALONE = '=THIS'

/** What a tag's Text may be, checked at the IPC's edge, where any value can arrive. */
const TEXT_BYS: readonly unknown[] = ['typed', 'formula'] satisfies TagTextBy[]

/** What builds the text of the rows `tagId` tags: the text you type, or its formula. */
export function getTagTextBy(ctx: Ctx, tagId: string): TagTextBy {
  const on = statement(ctx.db, 'SELECT EXISTS (SELECT 1 FROM tag_text_formulas WHERE tag_id = ?)', { pluck: true }).get(tagId) as number
  return on === 1 ? 'formula' : 'typed'
}

/**
 * Set what builds the text of the rows `tagId` tags. Formula writes `=THIS`
 * last under the tag when it has no formula row, and returns that row for the
 * caret to go to; null otherwise.
 */
export function setTagTextBy(ctx: Ctx, tagId: string, by: TagTextBy): BlockWithPlacement | null {
  if (!TEXT_BYS.includes(by)) throw AppError.invalidInput(`not a tag's Text: ${JSON.stringify(by)}`)
  assertTag(ctx, tagId)
  if (getTagTextBy(ctx, tagId) === by) return null
  return ctx.db.transaction(() => {
    if (by === 'formula') statement(ctx.db, 'INSERT OR IGNORE INTO tag_text_formulas (tag_id) VALUES (?)').run(tagId)
    else statement(ctx.db, 'DELETE FROM tag_text_formulas WHERE tag_id = ?').run(tagId)
    // The tag's drawer gains or loses the key: your own edit of the tag.
    statement(ctx.db, 'UPDATE blocks SET updated_at = ? WHERE id = ?').run(now(), tagId)
    const made = by === 'formula' && firstFormulaChild(ctx.db, tagId) === null ? writeDefinitionRow(ctx, tagId, TYPED_ALONE, FORMULA_KIND) : null
    ctx.requestOrgSync()
    return made
  })()
}

/**
 * Turn building on again for a row an edit outside Aleph stopped (D6, case
 * 4): "Build text from #meeting" on its menu. The row's line takes building
 * back, and the drain builds it from its kept typed text. Off, which only
 * that entry's undo asks for, stops it again with `text` as its own, the
 * text the edit outside Aleph gave it. Your own edit of the row: its
 * `:TEXT_BY: typed` comes or goes, so `updated_at` moves.
 */
export function setRowBuilding(ctx: Ctx, blockId: string, on: boolean, text: string | null): void {
  ctx.db.transaction(() => {
    const changed = statement(ctx.db, 'UPDATE built_rows SET stopped = ? WHERE block_id = ? AND stopped = ?').run(on ? 0 : 1, blockId, on ? 1 : 0)
    if (changed.changes === 0) throw AppError.invalidInput(`no row to ${on ? 'build again' : 'stop'}: ${blockId}`)
    if (!on && text !== null) statement(ctx.db, 'UPDATE blocks SET content = ? WHERE id = ?').run(text, blockId)
    statement(ctx.db, 'UPDATE blocks SET updated_at = ? WHERE id = ?').run(now(), blockId)
    ctx.requestOrgSync()
  })()
}

/** The tag a formula row is under while the tag builds its rows' text; the row must also be its first live formula row. */
const TITLE_TAG_OF =
  'SELECT p.parent_id FROM placements p JOIN tag_text_formulas f ON f.tag_id = p.parent_id ' +
  'WHERE p.block_id = ? AND p.parent_id NOT IN (SELECT block_id FROM trash)'

/**
 * The newest row carrying a tag, with what it typed: its line's typed text,
 * or its own text before the steps give it a line. A row built by another
 * tag, or stopped, is left out. A row's id (UUIDv7) sorts by when it was made.
 */
const NEWEST_CARRIER =
  'SELECT bt.block_id AS id, COALESCE(r.typed, b.content) AS typed FROM tag_lineage l ' +
  'JOIN block_tags bt ON bt.tag = l.tag AND bt.implied = 0 JOIN blocks b ON b.id = bt.block_id ' +
  'LEFT JOIN built_rows r ON r.block_id = bt.block_id ' +
  'WHERE l.tag_id = ? AND l.depth = 0 AND bt.block_id NOT IN (SELECT block_id FROM trash) ' +
  'AND (r.block_id IS NULL OR (r.tag_id = l.tag_id AND r.stopped = 0)) ORDER BY bt.block_id DESC LIMIT 1'

/**
 * What the tag's text formula row `row` builds, shown after it while it is
 * edited (backlog #1748), from `content`, its text as the editor holds it:
 * the text of the newest row carrying the tag; while no row has the tag, the
 * text it builds from a stand-in for the typed text. Kept nowhere. Null for
 * a row that is no tag's text formula.
 */
export function builtTextPreview(ctx: Ctx, row: string, content: string): BuiltTextPreview | null {
  if (typeof content !== 'string') throw AppError.invalidInput('a text formula’s preview takes its text')
  const tag = statement(ctx.db, TITLE_TAG_OF, { pluck: true }).get(row) as string | undefined
  if (tag === undefined || firstFormulaChild(ctx.db, tag) !== row) return null
  const builds = new TextBuilds(ctx.db)
  builds.formulaIs(tag, content)
  const sample = statement(ctx.db, NEWEST_CARRIER).get(tag) as { id: string; typed: string } | undefined
  const built = sample === undefined ? builds.buildAs(tag, '', BUILT_TEXT_STAND_IN) : builds.buildAs(tag, sample.id, sample.typed)
  if ('error' in built) return { error: built.error, why: built.why, ...(built.read === undefined ? {} : { read: built.read }) }
  return { text: contentToPlainText(built.content), sample: sample !== undefined }
}
