// What a block's kind change checks and carries along (`setBlockKind` in
// `search.ts`): the changes a kind refuses, the template copies that follow
// it, and the labels that follow its name. A leaf of `search.ts`.
import { CODE_KIND, CONTAINER_KINDS, FORMULA_KIND, QUOTE_KIND, TAGS_BLOCK_ID } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { AppError, type Ctx } from './context.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { firstFormulaChild } from './field-formula.js'
import { keepRelabelReceipt, relabelSince, takeDeferredLabels, type NamedText } from './labels.js'

/** Throws where a block's kind may not change from `current` to `normalized`. */
export function assertKindChangeAllowed(ctx: Ctx, blockId: string, current: string | null, normalized: string | null): void {
  // A container's kind IS its identity — overwriting it silently turns a
  // tag's Fields or Template, or a property's Options, into something else.
  // A definition is written as a synthesised heading with no :KIND:, so a
  // kind given to one would be lost on the next save.
  if (current !== null && current !== normalized && (CONTAINER_KINDS as readonly string[]).includes(current)) {
    throw AppError.invalidInput('A Fields, Template or Options container keeps its kind.')
  }
  // A property's own formula (FX4, `field-formula.ts`) is the row Set by ·
  // Formula made: made a plain row, the property is set by a formula it no
  // longer has, and every node shows nothing for it (backlog #1555).
  if (current === FORMULA_KIND && normalized !== FORMULA_KIND && isFieldFormula(ctx, blockId)) {
    throw AppError.invalidInput('A property’s formula keeps its kind.')
  }
  if (normalized !== null && ctx.db.prepare('SELECT EXISTS(SELECT 1 FROM property_definitions WHERE id = ?)').pluck().get(blockId) === 1) {
    throw AppError.invalidInput('A property cannot be turned into a search node.')
  }
  // A year, month or day of the calendar is its date's heading, which no
  // kind changes: a day given one wrote a heading the files can't place, and
  // the trash file named the rows around it otherwise than a full render
  // (backlog 01a1e692-b414, the save walk's step 1219).
  if (normalized !== null && isCalendarBlock(ctx.db, blockId)) {
    throw AppError.invalidInput('A year, month or day of the calendar keeps no kind.')
  }
  // A tag block is written as a tag, whose heading is its name and whose
  // drawer has no `:KIND:`: it has no room for code (C3).
  if (
    normalized === CODE_KIND &&
    ctx.db.prepare('SELECT EXISTS(SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?)').pluck().get(blockId, TAGS_BLOCK_ID) === 1
  ) {
    throw AppError.invalidInput('A tag cannot be turned into a code block.')
  }
}

/** The definition a block sits right under, when it sits under one. */
const DEFINITION_ABOVE = 'SELECT p.parent_id FROM placements p JOIN property_definitions pd ON pd.id = p.parent_id WHERE p.block_id = ? LIMIT 1'

/** Whether the block is a property's own formula: the first formula row under its definition. */
function isFieldFormula(ctx: Ctx, blockId: string): boolean {
  const def = statement(ctx.db, DEFINITION_ABOVE, { pluck: true }).get(blockId) as string | undefined
  return def !== undefined && firstFormulaChild(ctx.db, def) === blockId
}

/** The template copies that follow a kind change, changed with it; their ids. */
export function followKindChange(ctx: Ctx, blockId: string, current: string | null, normalized: string | null, now: number): string[] {
  // A template copy follows its source while nobody edits it (spec §7.1),
  // into a code block and out of one: its text alone following would put
  // code in a plain row's heading. A formula follows too (backlog #1492): a
  // copy is its own row, so `CHILDREN` and `ABOVE` read its own place.
  const followers: string[] = []
  const follows = (k: string | null) => k === CODE_KIND || k === 'search' || k === FORMULA_KIND
  if (!follows(current) && !follows(normalized)) return followers
  followers.push(
    ...(ctx.db
      .prepare(
        'SELECT id FROM blocks WHERE template_source_id = ? AND kind IS ? ' +
          'AND content = (SELECT content FROM blocks WHERE id = ?) ' +
          'AND id NOT IN (SELECT block_id FROM trash)',
      )
      .pluck()
      .all(blockId, current, blockId) as string[]),
  )
  const follow = ctx.db.prepare(
    `UPDATE blocks SET kind = ?, code_header = CASE WHEN ? = '${CODE_KIND}' THEN code_header END, clip_place = CASE WHEN ? = '${QUOTE_KIND}' THEN clip_place END, updated_at = ? WHERE id = ?`,
  )
  for (const id of followers) follow.run(normalized, normalized, normalized, now, id)
  // A copy that becomes a search node takes its source's query; one that
  // stops being one leaves its own (FD2).
  for (const id of followers) {
    if (normalized === 'search') {
      statement(
        ctx.db,
        'INSERT OR REPLACE INTO block_search_queries (block_id, query_json, updated_at) ' +
          'SELECT ?, query_json, ? FROM block_search_queries WHERE block_id = ?',
      ).run(id, now, blockId)
    } else if (current === 'search') {
      statement(ctx.db, 'DELETE FROM block_search_queries WHERE block_id = ?').run(id)
    }
  }
  return followers
}

/**
 * The labels that follow the block's name, which its kind changed (backlog
 * #1730): from the text and kind it had (or the text a typing still defers
 * them from) to those it has now, by the rule a text write relabels with
 * (`relabelSince`, which the merge's upkeep runs too). What changed is kept
 * for the step that records the change (`takeRelabelReceipt`). `keep`: a
 * text write relabels after it, from the kind it had (a formula made or
 * unmade with its text, FX2), or it is undo's, which puts the labels back
 * itself.
 */
export function followKindLabels(ctx: Ctx, blockId: string, was: NamedText, labels: 'now' | 'keep', now: number): void {
  if (labels === 'keep') {
    keepRelabelReceipt(ctx.db, blockId, undefined)
    return
  }
  const from = { content: takeDeferredLabels(ctx.db, blockId) ?? was.content, kind: was.kind }
  keepRelabelReceipt(ctx.db, blockId, relabelSince(ctx.db, blockId, from, now))
}
