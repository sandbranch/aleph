// A block's writes: a block made, its text and kind changed, its note and its
// task state set, and a text edit marked (docs/plans/split-blocks.md, seam 14).

import { randomUUID } from 'node:crypto'
import { statement } from '../db/statements.js'
import { touchOwnersOfOwnValue } from './field-edited.js'
import { pluckGet, rawAll } from './sql-rows.js'
import { resolveTagForTemplateBlock, syncTagTemplate, ensureTagContainer } from './tag-blocks.js'
import {
  ANCHOR_BLOCK_IDS,
  newBlockId,
  CODE_KIND,
  FORMULA_KIND,
  canonicalTagName,
  type TaskState,
  type TaskStateChange,
  type BlockWithPlacement,
  type ContentKind,
  type Block,
  now as clockNow,
} from '@aleph/shared'
import { normalizeNote, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID, FIELDS_KIND } from '@aleph/org'
import { takeDeferredLabels, deferLabels, keepRelabelReceipt, relabelRename } from './labels.js'
import { AppError, builtSql, withBuilt, type Ctx } from './context.js'
import { canonicalizeContentLinks, soleLinkTarget } from './canonical.js'
import { isSchemaBlock } from './schema-blocks.js'
import { isCalendarBlock, assertNotIntoCalendar } from './calendar-blocks.js'
import { repeatTask } from './task-repeat.js'
import { assertNotIntoLibrary, reconcileLibraryFiling } from './library-filing.js'
import { assertDefinitionNameFree, assertNameFreeOnHolders, ensureDefinitionRow } from './properties-anchor.js'
import { neighbourPosition, positionAfterLast } from './positions.js'
import { routeUnderTag } from './tag-routing.js'
import { ensureTagColors } from './tag-colors.js'
import { writeBox, applyBoxToFields, syncBoxesFromValueBlock } from './tag-tasks.js'
import { storedFormulaText, storedRowText } from './formula-text.js'
import { isBuilding, typedAsKept } from './built-rows.js'

/**
 * Set a block's note (O6): plain text, stored as the file will hold it
 * (`normalizeNote`), so the index and the org file agree. An empty note is
 * no note. A block with no placement is refused: it has no heading in the
 * file to carry one (an orphan value block's content lives on its drawer
 * line). docs/plans/o6-block-notes.md.
 */
export function setBlockNote(
  ctx: Ctx,
  id: string,
  note: string,
  /** The time the window wrote it, a merge at the key (P4). */
  at?: number,
): string {
  const { db } = ctx
  const normalized = normalizeNote(note)
  const exists = pluckGet<number>(db, 'SELECT COUNT(*) FROM blocks WHERE id = ?', id) ?? 0
  if (exists === 0) throw AppError.notFound(id)
  const placed = pluckGet<number>(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', id) ?? 0
  if (placed === 0 && normalized !== '') {
    throw AppError.invalidInput('a block with no place in the outline cannot hold a note')
  }
  db.prepare('UPDATE blocks SET note = ?, updated_at = ? WHERE id = ?').run(normalized, at ?? clockNow(), id)
  ctx.requestOrgSync()
  return normalized
}

/** Only content with a place in the outline can be a task. */
function assertCanBeTask(ctx: Ctx, id: string, kind: string | null, placeCount: number): void {
  const { db } = ctx
  if (ANCHOR_BLOCK_IDS.has(id) || isCalendarBlock(db, id) || isSchemaBlock(db, id)) {
    throw AppError.invalidInput('only content can be a task')
  }
  if (kind !== null && kind !== '') throw AppError.invalidInput(`a ${kind} block cannot be a task`)
  if (placeCount === 0) throw AppError.invalidInput('a block with no place in the outline cannot be a task')
}

/**
 * Give a block a checkbox, tick or untick it, or take it off (`null`) (O8,
 * docs/plans/o8-task-blocks.md). Only content can be a task: anchors, the
 * calendar's years, months and days, schema blocks, search nodes, option
 * containers, and a block with no place in the outline (a value's block,
 * whose text lives on a drawer line) are refused. Returns the parents the
 * block sits under, whose counts of finished tasks just changed.
 */
export function setTaskState(
  ctx: Ctx,
  id: string,
  state: TaskState | null,
  /** The time the window ticked it, a tick at the key (P4). */
  at?: number,
): TaskStateChange {
  const { db } = ctx
  if (state !== null && state !== 'todo' && state !== 'done') {
    throw AppError.invalidInput(`unknown task state: ${String(state)}`)
  }
  const row = db.prepare('SELECT kind FROM blocks WHERE id = ?').get(id) as { kind: string | null } | undefined
  if (row === undefined) throw AppError.notFound(id)
  const parents = db.prepare('SELECT DISTINCT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').pluck().all(id) as string[]
  if (state !== null) assertCanBeTask(ctx, id, row.kind, parents.length)
  const now = at ?? clockNow()
  const before = (db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(id) as TaskState | null) ?? null
  // A tick on a repeating task moves its dates on and leaves it to do, as
  // Emacs does (docs/plans/datetime.md, DT3): the box and its fields stay.
  const repeat = state === 'done' && before === 'todo' ? repeatTask(db, id, now) : null
  if (repeat !== null) {
    ctx.requestOrgSync()
    return { parents, fields: [], repeat }
  }
  writeBox(db, id, state, now)
  // A tick or an untick sets the fields a tag maps the box onto (T9);
  // taking the box off sets none.
  const fields = state !== null && state !== before ? applyBoxToFields(db, id, state, now) : []
  ctx.requestOrgSync()
  return { parents, fields, repeat: null }
}

/**
 * The tag a template block belongs to, or null. An error walking the chain
 * leaves the templates alone rather than failing the write (the Rust matched
 * only on `Ok(Some(_))`).
 */
function templateTagOf(ctx: Ctx, blockId: string): [string, string] | null {
  try {
    return resolveTagForTemplateBlock(ctx, blockId)
  } catch {
    return null // why: an error walking the chain leaves the templates alone.
  }
}

/** A block just made, with its place: its own home, with no tags, no ancestors and no value references yet. */
function newBlockResult(
  made: { blockId: string; content: string; blockType: string | null; placementId: string; parentId: string | null; position: string },
  createdAt: number,
  now: number,
  placementCount: number,
): BlockWithPlacement {
  const { blockId, content, blockType, placementId, parentId, position } = made
  return {
    block: {
      id: blockId,
      content,
      type: blockType as ContentKind | null,
      kind: null,
      createdAt,
      updatedAt: now,
    },
    placement: {
      id: placementId,
      blockId,
      parentId,
      position,
      createdAt: now,
      // Fresh block = its own home, not a reference to anything.
      isReference: false,
    },
    placementCount,
    // Newly-created blocks have no property-value references yet.
    propValueRefCount: 0,
    referenceCount: placementCount,
    tags: [],
    ancestors: [],
  }
}

export function createBlock(
  ctx: Ctx,
  rawContent: string,
  blockType: string | null,
  requestedParentId: string | null,
  requestedPosition: string,
  /**
   * The id and the time made the block keeps when they come with it: a
   * phone's capture keeps its own (M2). Otherwise a new id, and now. A row
   * the window made at the key (P4) brings its placement's id too, and its
   * time, `at`, which the block takes as made and as edited, and the
   * placement as made. `origin`: where a row a paste made came from (F6).
   * `after`: the position of the row this one goes after, when the caller
   * doesn't hold that row's next sibling: the key is then chosen here, between
   * the two (backlog #1945), and `requestedPosition` is not used. `before`: the
   * same for the row this one goes before, between its previous sibling and it.
   */
  given: { id?: string; created?: number; placementId?: string; at?: number; origin?: string; after?: string; before?: string } = {},
): BlockWithPlacement {
  const { db } = ctx
  const content = rawContent.trimEnd()

  // The Library files itself: new rows go to the Notebook (./library-filing.ts).
  assertNotIntoLibrary(null, requestedParentId)

  // Only the calendar's commands (getOrCreateToday) make years, months and
  // days: a row goes in a day.
  assertNotIntoCalendar(db, requestedParentId)

  // A row created directly under a tag goes into its Template (C2,
  // ./tag-containers.ts): no row is typed on a tag.
  const routedParent = routeUnderTag(ctx, requestedParentId, { id: null, kind: null })
  const parentId = routedParent
  const position = routedParent !== requestedParentId ? positionAfterLast(db, routedParent ?? '') : neighbourPosition(db, parentId, requestedPosition, given)

  // A row created under Properties IS a definition (see
  // ./properties-anchor.ts). Checked before anything is written.
  const underProperties = parentId === PROPERTIES_BLOCK_ID
  if (underProperties) assertDefinitionNameFree(db, content, null)

  const now = given.at ?? clockNow()
  const createdAt = given.created ?? now
  const blockId = given.id ?? newBlockId(createdAt)
  const placementId = given.placementId ?? randomUUID()

  statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(blockId, content, blockType, createdAt, now)
  // A row an app made through a connection you turned on says so
  // (docs/plans/mcp-and-api.md, F6).
  const madeOrigin = ctx.actor !== undefined ? `mcp ${ctx.actor}` : given.origin
  if (madeOrigin !== undefined) statement(db, 'UPDATE blocks SET origin = ? WHERE id = ?').run(madeOrigin, blockId)
  if (underProperties) ensureDefinitionRow(db, blockId, now)

  // `parentId = null` means "orphan block, not placed in the tree" —
  // used for property-value blocks whose only existence is the prop@
  // reference in another block's drawer. Skip the placements insert in
  // that case; callers that want a tree node must pass a real parent.
  let placementCount = 0
  if (parentId !== null) {
    statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
      placementId,
      blockId,
      parentId,
      position,
      now,
    )
    placementCount = 1
  }

  // Template-content authoring: if this block was created inside a tag
  // block's subtree, broadcast the current template to every block
  // tagged with that tag. This is what makes "default content" feel
  // alive — adding a new line to a tag's template instantly seeds it
  // on every existing tagged node.
  if (parentId !== null) {
    const resolved = templateTagOf(ctx, parentId)
    if (resolved !== null) {
      syncTagTemplate(ctx, resolved[1], now)
    }
  }

  const result = newBlockResult({ blockId, content, blockType, placementId, parentId, position }, createdAt, now, placementCount)

  ctx.requestOrgSync()

  return result
}

export function updateBlock(
  ctx: Ctx,
  id: string,
  rawContent: string,
  blockType: string | null,
  /**
   * `at`: the time the window wrote it, a text written at the key (P4).
   * `origin`: the block's origin the write sets, exactly, in place of the
   * mark your edit leaves: a paste that fills an empty row, and its undo (F6).
   * `kindBefore`: the kind the row had before a change of kind this text goes
   * with (a formula made or unmade, FX2), which its labels follow from (#1730).
   */
  { labels = 'now', at, origin, kindBefore }: { labels?: 'now' | 'later' | 'keep'; at?: number; origin?: string | null; kindBefore?: string | null } = {},
): Block {
  const { db } = ctx
  const now = at ?? clockNow()

  // A year's, a month's or a day's heading is its date: the calendar names
  // it, and the folder of org files writes each year and month in a file
  // named for it (EA12a).
  if (isCalendarBlock(db, id) && pluckGet<string>(db, 'SELECT content FROM blocks WHERE id = ?', id) !== rawContent) {
    throw AppError.invalidInput('A date’s heading is the calendar’s own.')
  }

  // A code block's content is its code, as typed (C3): nothing in it is a
  // link, so nothing is canonicalised and no sole link is trimmed.
  const priorKind = pluckGet<string | null>(db, 'SELECT kind FROM blocks WHERE id = ?', id) ?? null
  const isCode = priorKind === CODE_KIND

  // Every link in the incoming content has to name an identity, not a
  // rendering of one. The mention picker matches on content, and a wrapper's
  // content carries the canonical's label verbatim, so `@lara` offers the
  // canonical block and every wrapper of it as identical-looking rows. Left
  // alone, picking the wrong one lands here and is written straight to disk —
  // that is how ACME.org ended up with a "lara" whose two halves link to each
  // other and to no canonical at all. See ./canonical.ts.
  const linked = isCode ? rawContent : canonicalizeContentLinks(db, rawContent, id)

  const isTagRow = pluckGet<number>(db, 'SELECT EXISTS(SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?)', id, TAGS_BLOCK_ID) ?? 0
  // A formula's text is kept in its one stored form, whoever writes it (FX2),
  // and so is a formula in a sentence (FX5 2.10); code and a tag's name hold none.
  const named = nameInOrgForm(linked, isCode, isTagRow > 0)
  const content = storedText(db, named, priorKind, isTagRow > 0)
  assertNameFree(db, id, content, isTagRow > 0)

  // A built row's text is its tag's to build (docs/plans/built-text.md, D9):
  // what anyone writes is its typed text, and the drain builds the row.
  if (isBuilding(db, id)) {
    writeTyped(ctx, { id, typed: typedAsKept(content), blockType, now, origin })
    ctx.requestOrgSync()
    // With its typed text, which the row's editor holds and records as stored.
    const block = readBlockRow(db, id)
    withBuilt(block, statement(db, `SELECT ${builtSql('?')}`, { pluck: true }).get(id))
    return block
  }

  // Capture the pre-update content so we can decide which template
  // copies are still "unedited" (i.e., match the source) and should
  // therefore receive the new content. Copies that have diverged from
  // the source's old content are user-edited and stay put.
  const priorContent = pluckGet<string>(db, 'SELECT content FROM blocks WHERE id = ?', id)

  writeText(ctx, { id, content, blockType, now, origin, changed: priorContent !== content })

  const labelsKind = kindBefore === undefined ? priorKind : kindBefore
  const written: Written = { id, content, priorContent, priorKind, labelsKind, now, isTagRow: isTagRow > 0, isCode }
  followTemplates(ctx, written)

  const block = readBlockRow(db, id)

  followText(ctx, written, labels)

  ctx.requestOrgSync()

  return block
}

/**
 * `named` as the index keeps it: a formula row's stored form, a sentence's formulas in theirs, a tag's name as it is.
 * It ends at its last character, as the file's line and a load of it do (#1739): a space typed at the end stays in the
 * editor until the row is left. Code is kept whole.
 */
function storedText(db: Ctx['db'], named: string, kind: string | null, isTagRow: boolean): string {
  if (kind === CODE_KIND) return named
  const text = named.trimEnd()
  if (kind === FORMULA_KIND) return storedFormulaText(db, text).trimEnd()
  return isTagRow ? text : storedRowText(db, text)
}

/** What one text write changed, as the steps after it read it. */
interface Written {
  id: string
  content: string
  priorContent: string | null | undefined
  priorKind: string | null
  /** The kind the labels read the name under before the write: `priorKind`, or the one a kind change with the text left. */
  labelsKind: string | null
  now: number
  isTagRow: boolean
  isCode: boolean
}

/** The tag colours and Fields a new tag takes, and the template copies and sync a template source's edit reaches. */
function followTemplates(ctx: Ctx, w: Written): void {
  const { db } = ctx
  const { id, content, priorContent, priorKind, now, isTagRow } = w
  // A blank Tags row just named is a tag that came to exist, and takes its
  // colour here (docs/plans/tag-colours.md), and its Fields: a tag
  // has its Fields row from the start (Miguel's answer of 2026-10-08, asked
  // again 2026-10-13), empty until a field is added.
  if (isTagRow && (priorContent ?? '').trim() === '' && content.trim() !== '') {
    ensureTagColors(db)
    ensureTagContainer(ctx, id, FIELDS_KIND, now)
  }

  // If this block is a template source (has copies elsewhere via
  // `template_source_id`), propagate the content change to copies
  // that haven't been edited by the user. The "unedited" gate is
  // `copy.content == priorContent` — copies that already diverged
  // from the source represent user authorship and must not be
  // overwritten. Without this, users would have to type their template
  // names twice (once at the source, once on every existing copy),
  // and the bullet-but-no-content rendering bug returns.
  if (priorContent !== undefined && priorContent !== null && priorContent !== content) {
    // Only a copy of the same kind: code never lands in a plain row's
    // heading, nor a row's text in a code block (C3).
    db.prepare(
      'UPDATE blocks SET content = ?, updated_at = ? ' +
        'WHERE template_source_id = ? AND content = ? AND kind IS ? ' +
        'AND id NOT IN (SELECT block_id FROM trash)',
    ).run(content, now, id, priorContent, priorKind)
  }

  // When the edit is on a tag-template node (descendant of a tag
  // block under the Tags anchor), re-run the tag-wide sync. The
  // createBlock hook above only seeds non-empty sources, so a
  // brand-new template item is born blank → unseeded; the user's
  // first keystroke into it lands here, which is when the sync
  // should propagate. Idempotent for non-template blocks (resolves
  // to null and does nothing).
  const resolvedTag = templateTagOf(ctx, id)
  // Skip when the source is still empty — same rule as
  // the broadcast (./template-broadcast.ts) — and when priorContent was already
  // non-empty (in which case the in-place propagation above
  // covered it; running sync would be redundant).
  if (resolvedTag !== null && content !== '' && (priorContent ?? '') === '') {
    syncTagTemplate(ctx, resolvedTag[1], now)
  }
}

/** The labels, definition keys, Library filing and boxes that follow a text write. */
function followText(ctx: Ctx, w: Written, labels: 'now' | 'later' | 'keep'): void {
  const { db } = ctx
  const { id, content, priorContent, priorKind, labelsKind, now, isCode } = w
  // The labels that follow the block's main name, on mentions and on values
  // (./labels.ts). A typing save defers them to the edit's end; any other
  // write relabels from the text they still read, under the kind it had; a
  // swap of names (./other-names.ts) relabels nothing.
  // What the relabel changed is kept for the step that records this write
  // (`takeRelabelReceipt`); `keep` is undo's, which puts labels back itself.
  const labelsFrom = takeDeferredLabels(db, id) ?? priorContent ?? ''
  if (labels === 'later') deferLabels(db, id, labelsFrom)
  const relabel = () => relabelRename(db, id, { content: labelsFrom, kind: labelsKind }, { content, kind: priorKind }, now)
  keepRelabelReceipt(db, id, labels === 'now' ? relabel() : undefined)

  // If this block is a property definition, update block_properties.key
  // for all properties referencing this definition.
  db.prepare('UPDATE block_properties SET key = ?, updated_at = ? WHERE property_id = ?').run(content, now, id)

  // A row that stood in for a block (its whole content one link) and no
  // longer does, or starts to: that block's places changed.
  const stoodFor = isCode ? null : soleLinkTarget(priorContent ?? '')
  const standsFor = isCode ? null : soleLinkTarget(content)
  if (stoodFor !== standsFor) {
    reconcileLibraryFiling(ctx, ...[stoodFor, standsFor].filter((t): t is string => t !== null))
  }

  // A value's text is a Boolean's value: `true` ticks a box it maps (T9).
  syncBoxesFromValueBlock(db, id, now, { before: priorContent ?? '', after: content })
}

/** The block's row as the write reads it back, or not found. */
function readBlockRow(db: Ctx['db'], id: string): Block {
  const blockRow = rawAll(db, 'SELECT id, content, type, created_at, updated_at, kind FROM blocks WHERE id = ?', id)[0]
  if (blockRow === undefined) {
    throw AppError.notFound(id)
  }
  return {
    id: blockRow[0] as string,
    content: blockRow[1] as string,
    type: blockRow[2] as ContentKind | null,
    kind: blockRow[5] as Block['kind'],
    createdAt: blockRow[3] as number,
    updatedAt: blockRow[4] as number,
  }
}

/** The text and kind written, and where the edit came from marked. */
function writeText(
  ctx: Ctx,
  w: { id: string; content: string; blockType: string | null; now: number; origin: string | null | undefined; changed: boolean },
): void {
  const { db } = ctx
  const { id, content, blockType, now, origin } = w
  const rows = db.prepare('UPDATE blocks SET content = ?, type = ?, updated_at = ? WHERE id = ?').run(content, blockType, now, id).changes

  if (rows === 0) {
    throw AppError.notFound(id)
  }
  // A value of a field's own is its node's text too (backlog #1664).
  touchOwnersOfOwnValue(db, id, now)
  if (origin !== undefined && ctx.actor === undefined) db.prepare('UPDATE blocks SET origin = ?, changed_by = NULL WHERE id = ?').run(origin, id)
  else if (w.changed) markTextEdit(ctx, id)
}

/** A built row's typed text written, its text left to the build; the time and the mark of your edit as `writeText` writes them. */
function writeTyped(ctx: Ctx, w: { id: string; typed: string; blockType: string | null; now: number; origin: string | null | undefined }): void {
  const { db } = ctx
  const changed = db.prepare('UPDATE built_rows SET typed = ? WHERE block_id = ? AND typed IS NOT ?').run(w.typed, w.id, w.typed).changes > 0
  db.prepare('UPDATE blocks SET type = ?, updated_at = ? WHERE id = ?').run(w.blockType, w.now, w.id)
  if (w.origin !== undefined && ctx.actor === undefined) db.prepare('UPDATE blocks SET origin = ?, changed_by = NULL WHERE id = ?').run(w.origin, w.id)
  else if (changed) markTextEdit(ctx, w.id)
}

/**
 * A tag block's name is always in Org form (`canonicalTagName`). The Tags
 * outline shows it with spaces (`displayTagName`), and every path that
 * saves the row's text (Enter, paste, a merge, the typing autosave) handed
 * the spaced form over: the tag then named nothing its carriers carry, its
 * new fields bound to that name, and the next load made a second block for
 * the real one. A name that folds to nothing stays as typed. Whitespace around
 * a sole link is stored trimmed, for the same reason the loader trims it
 * (packages/org parse.ts): content that differs from one link only by
 * invisible spaces wore a clone's look while behaving as a wrapper
 * (TASKS.md, Xavier, 2026-10-02).
 */
function nameInOrgForm(linked: string, isCode: boolean, isTagRow: boolean): string {
  const orgName = isTagRow ? canonicalTagName(linked) : ''
  const soleTrimmed = linked.trim()
  const normalized = !isCode && soleTrimmed !== linked && soleLinkTarget(soleTrimmed) !== null ? soleTrimmed : linked
  return orgName !== '' ? orgName : normalized
}

/**
 * Two tag blocks sharing a name are one tag in every lookup and two rows in
 * the Tags outline, and two property definitions sharing a name make lookup by
 * name undefined (`findOrCreatePropertyDefinition`): a rename onto a name
 * another owns is refused, and the caller surfaces the error inline.
 */
function assertNameFree(db: Ctx['db'], id: string, content: string, isTagRow: boolean): void {
  if (isTagRow && content.trim() !== '') {
    const taken =
      pluckGet<number>(
        db,
        'SELECT EXISTS(SELECT 1 FROM placements p JOIN blocks b ON b.id = p.block_id ' +
          'WHERE p.parent_id = ? AND b.content = ? AND b.id != ? ' +
          'AND b.id NOT IN (SELECT block_id FROM trash))',
        TAGS_BLOCK_ID,
        content.trim(),
        id,
      ) ?? 0
    if (taken > 0) throw AppError.invalidInput(`Tag "${content.trim()}" already exists.`)
  }
  const isPropertyDef = pluckGet<number>(db, 'SELECT EXISTS(SELECT 1 FROM property_definitions WHERE id = ?)', id) ?? 0
  const trimmed = content.trim()
  if (isPropertyDef > 0 && trimmed !== '') {
    const collision =
      pluckGet<number>(
        db,
        'SELECT EXISTS( ' +
          'SELECT 1 FROM property_definitions pd ' +
          'CROSS JOIN blocks b ON b.id = pd.id ' +
          'WHERE b.content = ? AND pd.id != ? ' +
          'AND b.id NOT IN (SELECT block_id FROM trash))',
        trimmed,
        id,
      ) ?? 0
    if (collision > 0) throw AppError.invalidInput(`Property "${trimmed}" already exists.`)
    // Its holders take the name as their rows' key (`followText`).
    if (pluckGet<string>(db, 'SELECT content FROM blocks WHERE id = ?', id) !== content) assertNameFreeOnHolders(db, id, content)
  }
}

/**
 * Where a block came from, after a text edit (docs/plans/mcp-and-api.md, F6):
 * your first edit of a block from elsewhere adds `, edited` to its origin
 * and takes away an app's mark; an app's edit of a block it didn't make
 * marks it as changed by it, until your next edit.
 */
function markTextEdit(ctx: Ctx, id: string): void {
  const row = ctx.db.prepare('SELECT origin, changed_by FROM blocks WHERE id = ?').get(id) as { origin: string | null; changed_by: string | null } | undefined
  if (row === undefined) return
  if (ctx.actor !== undefined) {
    const own = row.origin !== null && row.origin.replace(/, edited$/, '') === `mcp ${ctx.actor}`
    if (!own && row.changed_by !== ctx.actor) ctx.db.prepare('UPDATE blocks SET changed_by = ? WHERE id = ?').run(ctx.actor, id)
    return
  }
  const origin = row.origin !== null && !row.origin.endsWith(', edited') ? `${row.origin}, edited` : row.origin
  if (origin !== row.origin || row.changed_by !== null) ctx.db.prepare('UPDATE blocks SET origin = ?, changed_by = NULL WHERE id = ?').run(origin, id)
}
