// A tag on rows: a tag added and removed, put back by an undo, renamed and
// deleted, and its rows counted (docs/plans/split-blocks.md, seam 15).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { statement } from '../db/statements.js'
import { pluckGet, rawAll } from './sql-rows.js'
import { findTagBlock, findOrCreateTagBlock, copiesUnder, seedLineageTemplates, syncTagTemplate } from './tag-blocks.js'
import { removePropertyValue } from './block-properties.js'
import { rewriteSavedQueries, filterNamesField } from './query-rewrite.js'
import { runSteps } from './write-line.js'
import type { AddedTag, TaskBoxChange, TagBackItem, TagUsage, DeletedTag, TaggedBlock } from '@aleph/shared'
import { TAGS_BLOCK_ID } from '@aleph/org'
import { applyFieldDefaults } from './field-defaults.js'
import { fillFromParent } from './field-from-parent.js'
import { AppError, type Ctx, type WriteSteps } from './context.js'
import { joinTag } from './tag-join.js'
import { reconcileLibraryFiling, reconcileLibraryFilingOf } from './library-filing.js'
import { settleTrashHeld } from './trash-held.js'
import { ensureTagColors } from './tag-colors.js'
import { lineageOf, extendedBy, blocksAtOrBelow } from './tag-lineage.js'
import { undeclineForTag, restoreTemplateDeclines } from './template-declines.js'
import { beginTaking, takeAwayMade } from './take-away.js'
import { makesTaskNow, taskStateOf, reconcileBoxes, undoTagTaskSteps, STEP_ROWS } from './tag-tasks.js'
import { asRelabel } from '../db/relabel.js'
import { present, now as clockNow } from '@aleph/shared'
import { isCalendarTag, settleCalendarTags, settleCalendarTagsOf } from './calendar-tags.js'

/**
 * Tag a block, seeding the tag's Template onto it. Its fields come with the
 * tag as the block is read (./tag-fields.ts). The receipt names what else
 * the call made, so its undo can take that away too.
 */
export function addTag(ctx: Ctx, blockId: string, tag: string, opts: { keepDeclines?: boolean; keepBox?: boolean } = {}): AddedTag {
  const { db } = ctx
  const now = clockNow()
  const wasTask = makesTaskNow(db, [blockId])
  const carried = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ?', { pluck: true }).all(blockId) as string[]
  // Put on afresh, the tag gives the block every row of its Templates: the
  // rows the block kept out come back, and the undo puts the record back
  // (docs/plans/template-rows-you-delete.md). A copy's tags keep out what
  // its row kept out (`keepDeclines`, ./paste-rows.ts).
  const undeclined = carried.includes(tag) || opts.keepDeclines === true ? [] : undeclineForTag(ctx, blockId, tag, carried)
  // A tag its Calendar level gives it already becomes its own: the row stays, written in its file from now on (./calendar-tags.ts).
  const own =
    statement(db, 'UPDATE block_tags SET implied = 0, created_at = ? WHERE block_id = ? AND tag = ? AND implied = 1').run(now, blockId, tag).changes > 0
  if (!own) statement(db, 'INSERT OR REPLACE INTO block_tags (block_id, tag, created_at) VALUES (?, ?, ?)').run(blockId, tag, now)
  // A tag that makes tasks gives the block its box (T9). A copy of a row
  // keeps the box its row had (`keepBox`, ./paste-rows.ts): one whose box
  // was taken off gets none (your answer of 2026-11-23,
  // docs/plans/every-paste-at-the-key.md), as a load of its heading builds it.
  if (opts.keepBox !== true || taskStateOf(db, blockId) !== null) reconcileBoxes(db, wasTask, now)
  // Ensure the tag block exists under the Tags anchor (lazy registry —
  // first time this tag is used, the block springs into existence).
  const hadTagBlock = findTagBlock(ctx, tag) !== null
  const tagBlockId = findOrCreateTagBlock(ctx, tag, now)
  // Seed the template (the tag's `Template` container) onto the target. Template
  // content gets prepended even when the user has their own notes
  // underneath. Template-sourced blocks are marked via
  // `blocks.template_tag` so the UI can render their bullets in a
  // distinct color and the renumber step can float them to the top.
  //
  // The templates come along the tag's lineage (T7), farthest ancestor
  // first, each copy marked with the tag whose Template it came from.
  const copiesBefore = undeclined.length > 0 ? copiesUnder(db, blockId) : null
  const seeded = seedLineageTemplates(ctx, blockId, tag, now)
  // The rows it kept out come back now, beside copies it has, and the
  // undo takes them away with the rest it seeded.
  if (copiesBefore !== null) {
    for (const { tag: t } of lineageOf(db, tag)) syncTagTemplate(ctx, t, now, [blockId])
    const made = [...copiesUnder(db, blockId)].filter(([id]) => !copiesBefore.has(id))
    const madeIds = new Set(made.map(([id]) => id))
    for (const [id, parent] of made) if (!madeIds.has(parent) && !seeded.includes(id)) seeded.push(id)
  }
  // Its fields filled from the row it stands under, where switched on
  // (docs/plans/field-from-parent.md), then the defaults where the block
  // still has no value (FD4); undo takes both away.
  const defaulted = [...fillFromParent(ctx, blockId, tag), ...applyFieldDefaults(ctx, blockId, tag)]
  // A tag files the block in the Library (./library-filing.ts).
  reconcileLibraryFiling(ctx, blockId)
  ctx.requestOrgSync()
  return { tagBlockCreated: hadTagBlock ? null : tagBlockId, seeded, defaulted, ...(undeclined.length > 0 ? { undeclined } : {}) }
}

export function removeTag(ctx: Ctx, blockId: string, tag: string): TaskBoxChange[] {
  const { db } = ctx
  const now = clockNow()
  const wasTask = makesTaskNow(db, [blockId])
  db.prepare('DELETE FROM block_tags WHERE block_id = ? AND tag = ? AND implied = 0').run(blockId, tag)
  // A day whose level gives this tag carries it on, by the setting alone (./calendar-tags.ts).
  settleCalendarTagsOf(db, [blockId])
  // Its fields go with it, as the block is read: an empty one is not shown,
  // and one holding a value reads "No tag gives this field any more" unless another
  // tag of the block binds it too.
  // The box it gave goes, unless another tag of the block makes it a task
  // (T9). Returned, so the undo gives it back as it was.
  const { boxes } = reconcileBoxes(db, wasTask, now)
  // Untagged, it stays filed only on the rule's other terms. With no place
  // outside the Library it stays there, as a link target or an orphan.
  reconcileLibraryFiling(ctx, blockId)
  ctx.requestOrgSync()
  return boxes
}

/**
 * `tag` on each of `blockIds` that lacks it, in one call: Add tag on the
 * rows' toolbar and on a selected row (backlog #112,
 * docs/plans/rows-toolbar.md, part 2). Each block as `addTag` tags it; a
 * block that carries the tag already is left as it is. The answer is each
 * tagged block with its receipt, in the order given, for the window's undo.
 */
export function addTagToBlocks(ctx: Ctx, tag: string, blockIds: readonly string[]): TaggedBlock[] {
  const out = ctx.db.transaction(() => runSteps(addTagToBlocksSteps(ctx, tag, blockIds).steps))()
  ctx.requestOrgSync()
  return out
}

/** `addTagToBlocks` as steps, a block a step (`write-line.ts`). */
export function addTagToBlocksSteps(ctx: Ctx, tag: string, blockIds: readonly string[]): WriteSteps<TaggedBlock[]> {
  const carries = statement(ctx.db, 'SELECT 1 FROM block_tags WHERE block_id = ? AND tag = ? AND implied = 0')
  function* steps(): Generator<number, TaggedBlock[], void> {
    const out: TaggedBlock[] = []
    let done = 0
    for (const blockId of new Set(blockIds)) {
      if (carries.get(blockId, tag) === undefined) out.push({ blockId, receipt: addTag(ctx, blockId, tag) })
      yield ++done
    }
    return out
  }
  return { kind: 'tag', total: new Set(blockIds).size, steps: steps() }
}

/**
 * `tag` off each of `blockIds` in one call (EA15b part 3,
 * docs/plans/ea15-the-budgets.md): the redo of a tag's delete, which the
 * window sent as a call a block. Each block as `removeTag` takes it off, and
 * the answer is `removeTag`'s for each, in the order given.
 */
export function removeTagFromBlocks(ctx: Ctx, tag: string, blockIds: readonly string[]): TaskBoxChange[][] {
  const out = ctx.db.transaction(() => runSteps(removeTagFromBlocksSteps(ctx, tag, blockIds).steps))()
  ctx.requestOrgSync()
  return out
}

/** `removeTagFromBlocks` as steps, a block a step (`write-line.ts`). */
export function removeTagFromBlocksSteps(ctx: Ctx, tag: string, blockIds: readonly string[]): WriteSteps<TaskBoxChange[][]> {
  function* steps(): Generator<number, TaskBoxChange[][], void> {
    const out: TaskBoxChange[][] = []
    for (const blockId of blockIds) {
      out.push(removeTag(ctx, blockId, tag))
      yield out.length
    }
    return out
  }
  return { kind: 'untag', total: blockIds.length, steps: steps() }
}

/**
 * `tag` back on each of `items` in one call (EA15b part 3): the undo of a
 * tag's delete, which the window sent as several calls a block, 5,112 of
 * them for a tag on as many rows.
 */
export function putTagBackOnBlocks(ctx: Ctx, tag: string, items: readonly TagBackItem[]): void {
  ctx.db.transaction(() => {
    runSteps(putTagBackSteps(ctx, tag, items).steps)
  })()
  ctx.requestOrgSync()
}

/**
 * `putTagBackOnBlocks` as steps, a block a step (`write-line.ts`). Each
 * block as the undo of one `removeTag` puts the tag back (the window's
 * `history-store.ts`): only the tag comes back. Taking it off kept the
 * Template's rows, its fields' values and the rows the block kept out, so
 * what `addTag` seeds, defaults and gives back again goes; and the box the
 * tag took comes back as it was, where re-tagging gives an unticked one
 * (T9). A block that can't take the tag, gone for good since, is skipped
 * alone, as the window's replay skipped its command.
 */
export function putTagBackSteps(ctx: Ctx, tag: string, items: readonly TagBackItem[]): WriteSteps<void> {
  const { db } = ctx
  // The rows it takes away are one step's, for a redo to find (`take-away.ts`).
  beginTaking(db)
  /** One part of a block's undo, undone alone when it throws. */
  const alone = (run: () => void): boolean => {
    try {
      db.transaction(run)()
      return true
    } catch {
      return false // why: a part that throws is rolled back alone, and the rest of the undo goes on (above).
    }
  }
  function* steps(): Generator<number, void, void> {
    let done = 0
    for (const { blockId, boxes } of items) {
      alone(() => {
        const added = addTag(ctx, blockId, tag)
        // A row gone already doesn't keep the rest.
        for (const id of added.seeded) alone(() => void takeAwayMade(ctx, id))
        if ((added.undeclined?.length ?? 0) > 0) restoreTemplateDeclines(ctx, blockId, present(added.undeclined))
        for (const id of added.defaulted ?? [])
          alone(() => {
            removePropertyValue(ctx, id)
          })
        if (boxes !== undefined && boxes.length > 0) {
          runSteps(undoTagTaskSteps(ctx, null, { before: null, after: null, boxes, fields: [] }).steps)
        }
      })
      yield ++done
    }
  }
  return { kind: 'tag', total: items.length, steps: steps() }
}

/**
 * Rename `oldName` to `newName` everywhere a tag string appears: on
 * `block_tags`, on `tag_properties` (preserving the schema binding), and
 * inside any `block_search_queries.query_json` that references the tag in a
 * `kind: "tag"` filter node. The carriers keep their edit time (EA13,
 * question 9). Rejects
 * empty names, no-ops on identical names, and refuses to rename onto an
 * existing tag (caller can manually re-tag if a merge is desired).
 */
export function renameTag(ctx: Ctx, oldName: string, newName: string): void {
  if (newName.trim() === '') {
    throw AppError.invalidInput('tag name cannot be empty')
  }
  if (oldName === newName) {
    return
  }

  const { db } = ctx
  const now = clockNow()

  // Collision guard: refuse if anything already uses newName.
  const collision =
    pluckGet<number>(db, 'SELECT EXISTS(SELECT 1 FROM block_tags WHERE tag = ?) ' + '+ EXISTS(SELECT 1 FROM tag_properties WHERE tag = ?)', newName, newName) ??
    0
  if (collision > 0) {
    throw AppError.invalidInput(`tag '${newName}' already exists`)
  }

  // Block-tag membership: the carriers show the new name, which the
  // document keeps by the tag's id (EA13).
  asRelabel(db, () => db.prepare('UPDATE block_tags SET tag = ? WHERE tag = ?').run(newName, oldName))

  // The tag block itself, when it still carries the old name. Renaming the
  // row in the Tags outline has already saved the new one by the time this
  // runs; undo arrives with the block still named `newName`'s inverse. A
  // trashed tag of that name keeps it: a rename that joined it (its rows
  // given to this tag, then this tag named as it was) is undone this name
  // first, and the tag that comes back from the trash comes back as itself.
  const tagBlocks = db
    .prepare(
      'UPDATE blocks SET content = ?, updated_at = ? WHERE content = ? AND id IN ' +
        '(SELECT block_id FROM placements WHERE parent_id = ?) AND id NOT IN (SELECT block_id FROM trash)',
    )
    .run(newName, now, oldName, TAGS_BLOCK_ID).changes
  // A blank Tags row named this way is a tag that just came to exist
  // (docs/plans/tag-colours.md); a tag with a colour keeps it.
  if (tagBlocks > 0) ensureTagColors(db)

  // Template copies are marked with the tag's name; left alone, the next
  // template sync would not recognise them and seed a second set. And the
  // schema binding. The document keeps both by the tag's id.
  asRelabel(db, () => {
    db.prepare('UPDATE blocks SET template_tag = ? WHERE template_tag = ?').run(newName, oldName)
    db.prepare('UPDATE tag_properties SET tag = ? WHERE tag = ?').run(newName, oldName)
  })
  // A field's settings for the tag (docs/plans/inverse-by-tag.md) follow
  // it: the document keeps them by name, as the field's drawer writes them,
  // so this is a change of the field's between devices.
  db.prepare('UPDATE OR REPLACE tag_field_settings SET tag = ? WHERE tag = ?').run(newName, oldName)

  // Search-node queries: rewrite tag-kind filter nodes naming the old tag.
  rewriteSavedQueries(db, { kind: 'tag', field: 'tags', old: oldName, next: newName }, now)

  // A tag's name is one tag, as two devices' tags of one name join and a tag
  // back from the trash joins one of its name: a rename that leaves two live
  // tag blocks of `newName` joins them into the first under Tags, the one the
  // index reads the name as. A join on rename once left two (2026-11-18: the
  // window's steps ran out of order, and the rename renamed a tag the
  // replace had just made); whatever the steps, a name stays one tag.
  const ofName = db
    .prepare(
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        'WHERE p.parent_id = ? AND b.content = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position, p.rowid',
    )
    .pluck()
    .all(TAGS_BLOCK_ID, newName) as string[]
  const [first, ...others] = ofName
  if (first !== undefined) for (const other of others) joinTag(ctx, now, first, other, newName)

  // Its carriers keep their edit time: the rename edited the tag alone, and
  // the document keeps a block's tags by the tag's id, so a rename is one
  // change between devices (EA13, question 9). The writer's triggers name
  // each carrier's file from `block_tags`.
  ctx.requestOrgSync()
}

/**
 * What deleting `tag` would cost, for the confirmation that precedes it.
 *
 * Two numbers, because they are affected differently. The blocks lose the
 * tag. The search nodes keep a filter naming a tag nothing carries, and go on
 * returning nothing until someone edits them — see `deleteTag` for why they
 * are not rewritten.
 */
export function getTagUsage(ctx: Ctx, tag: string): TagUsage {
  const { db } = ctx
  const blockCount = pluckGet<number>(db, 'SELECT COUNT(*) FROM block_tags WHERE tag = ? ' + 'AND block_id NOT IN (SELECT block_id FROM trash)', tag) ?? 0

  let searchNodeCount = 0
  const queries = rawAll(db, 'SELECT query_json FROM block_search_queries ' + 'WHERE block_id NOT IN (SELECT block_id FROM trash)') as Array<[string]>
  for (const [raw] of queries) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      // why: a query we cannot parse is a query we cannot claim names this tag.
      continue
    }
    if (filterNamesField(parsed, 'tag', 'tags', tag)) {
      searchNodeCount += 1
    }
  }

  const tagBlockId = findTagBlock(ctx, tag)
  const extendedByCount = tagBlockId === null ? 0 : extendedBy(db, tagBlockId).length

  return { blockCount, searchNodeCount, extendedByCount }
}

/**
 * Delete a tag: strip it from every block, drop its schema, trash its block.
 *
 * Decision #9 of the tag & property program. The gesture exists because the
 * Tags anchor is an ordinary outline now — typing a row creates a tag, so
 * deleting one has to delete a tag. Until this, it did not: the tag block
 * was trashed and `block_tags` kept every carrier, so the loader's pass 4
 * (`syncTagTemplate` over `SELECT DISTINCT tag FROM block_tags`) called
 * `findOrCreateTagBlock` and the row came back on the next sync. A user
 * could delete a tag, watch it go, and find it again later.
 *
 * Property values survive. A property the user typed into is theirs, and it
 * reads "No tag gives this field any more" (`'trashed'`), as after `removeTagProperty`.
 * A field with no value has no row (./tag-fields.ts), so nothing goes per
 * block.
 *
 * Saved queries are NOT rewritten. A rename has somewhere to point; a delete
 * does not. Stripping the filter node would silently widen a two-clause
 * query into a one-clause one, which nobody notices until the results are
 * wrong. `getTagUsage` counts them so the confirmation can say so.
 *
 * The property DEFINITIONS the schema bound are untouched — they live under
 * the Properties anchor and may be bound to other tags.
 *
 * Returns what it removed, read before the delete, so the caller can record
 * the inverse. Afterwards there is nothing left to ask.
 */
export function deleteTag(ctx: Ctx, tag: string): DeletedTag {
  const out = ctx.db.transaction(() => runSteps(deleteTagSteps(ctx, tag).steps))()
  ctx.requestOrgSync()
  return out
}

/** How many blocks carry `tag`: the size of its delete, which runs in slices from `LONG_ROWS` on. */
export function tagCarrierCount(ctx: Ctx, tag: string): number {
  return statement(ctx.db, 'SELECT COUNT(*) FROM block_tags WHERE tag = ?', { pluck: true }).get(tag) as number
}

/**
 * `deleteTag` as steps (EA15b part 3, `write-line.ts`), `STEP_ROWS` blocks a
 * step, in the order the delete always took: what it removes read, each
 * block's makes-task answer read, the bindings gone, the tag off its
 * carriers with their filing, the tag block to the trash, the boxes, the
 * carriers' times. Its progress counts carriers: 60% of them across the
 * tags, 30% across the boxes, 10% across the times.
 */
export function deleteTagSteps(ctx: Ctx, tag: string, rows: number = STEP_ROWS): WriteSteps<DeletedTag> {
  const { db } = ctx
  const total = tagCarrierCount(ctx, tag)
  // `rows` past every carrier is the delete as it ran before it had steps:
  // each pass whole, after the one before it. The tests hold the steps to it.
  const size = Math.max(1, rows)
  function* steps(): Generator<number, DeletedTag, void> {
    const now = clockNow()

    const carriers = db.prepare('SELECT block_id FROM block_tags WHERE tag = ? AND implied = 0').pluck().all(tag) as string[]
    const bindings = db.prepare('SELECT property_id FROM tag_properties WHERE tag = ? ORDER BY position ASC').pluck().all(tag) as string[]
    const tagBlockId =
      pluckGet<string>(
        db,
        'SELECT b.id FROM blocks b ' +
          'JOIN placements p ON p.block_id = b.id ' +
          'WHERE p.parent_id = ? AND b.content = ? ' +
          'AND b.id NOT IN (SELECT block_id FROM trash)',
        TAGS_BLOCK_ID,
        tag,
      ) ?? null
    const part = (share: number, done: number, of: number): number => Math.round(carriers.length * share * (of === 0 ? 1 : done / of))
    // Read before the tag goes: its carriers, and the blocks of every tag that
    // extends it (T7), whose boxes may come from it. The links stay in
    // `tag_extends` while the tag is trashed, so an undo brings them back; the
    // writer leaves a trashed parent out of the file.
    const below = [...new Set(blocksAtOrBelow(db, tag))]
    const wasTask = new Map<string, boolean>()
    for (let i = 0; i < below.length; i += size) {
      for (const [id, was] of makesTaskNow(db, below.slice(i, i + size))) wasTask.set(id, was)
      yield 0
    }

    db.prepare('DELETE FROM tag_properties WHERE tag = ?').run(tag)
    // The ids as one parameter: a tag can be on more rows than a statement
    // takes parameters (E18, docs/efficiency-audit.md).
    const untag = statement(db, 'DELETE FROM block_tags WHERE tag = ? AND block_id IN (SELECT value FROM json_each(?))')
    for (let i = 0; i < carriers.length; i += size) {
      const chunk = carriers.slice(i, i + size)
      untag.run(tag, JSON.stringify(chunk))
      // Every former carrier is filed on the rule's other terms now.
      reconcileLibraryFilingOf(ctx, chunk)
      yield part(0.6, i + chunk.length, carriers.length)
    }

    // The tag block to the trash, and with it what hangs only under it, its
    // `Fields` and `Template` (`settleTrashHeld`, EA4). A field its `Fields`
    // binds lives under Properties and stays: until 2026-10-22 the delete
    // walked every placement under the tag, a binding's among them, and took
    // the fields it bound into the trash.
    if (tagBlockId !== null) {
      db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(tagBlockId, now)
      settleTrashHeld(db)
      // In the Trash it gives its Calendar level nothing (./calendar-tags.ts).
      if (isCalendarTag(db, tagBlockId)) settleCalendarTags(db)
    }
    yield part(0.6, 1, 1)

    // The boxes the tag gave go, unless another tag makes the block a task (T9).
    const tasks: DeletedTag['tasks'] = { before: null, after: null, boxes: [], fields: [] }
    const was = [...wasTask]
    for (let i = 0; i < was.length; i += size) {
      const chunk = was.slice(i, i + size)
      const changed = reconcileBoxes(db, new Map(chunk), now)
      tasks.boxes.push(...changed.boxes)
      tasks.fields.push(...changed.fields)
      yield part(0.6, 1, 1) + part(0.3, i + chunk.length, was.length)
    }

    // Every former carrier is rewritten without its `:tag:` marker.
    const touch = statement(db, 'UPDATE blocks SET updated_at = ? WHERE id IN (SELECT value FROM json_each(?))')
    for (let i = 0; i < carriers.length; i += size) {
      const chunk = carriers.slice(i, i + size)
      touch.run(now, JSON.stringify(chunk))
      yield part(0.6, 1, 1) + part(0.3, 1, 1) + part(0.1, i + chunk.length, carriers.length)
    }

    return { carriers, bindings, tagBlockId, tasks }
  }
  return { kind: 'untag', total, steps: steps() }
}
