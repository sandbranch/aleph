import type { BlockWithPlacement, DeletedRendering, DeletedTag, FieldAddress, PromotedAdhocKey, ReplacedTag, ReplaceTrailPathRequest, ReplacedTrailPath, TagTaskSetting, TaskState } from '@aleph/shared'
import { FAVORITES_BLOCK_ID, LAST_POSITION, present } from '@aleph/shared'
import type { LocalDataService } from '../local-data-service.js'
import { historyStore } from './history-store.js'
import { mirrorBlockTexts } from './dom-writes.js'
import { flushTextEdit, rebaseTextEdit } from './text-edit-coalesce.js'
import { bridgeBump } from '../data-version-bridge.js'
import { markTouched } from '../../lib/undo-mark.js'
import { boxesMade } from '../../lib/box-made.js'
import { announceStaysInLibrary } from '../../lib/stays-in-library.js'

/**
 * Helpers for mutations whose inverse needs pre-state that the data-service
 * decorator can't read on its own (no get-by-id endpoint). Callers already
 * know the pre-state, so they pass it explicitly here.
 *
 * All helpers operate on the raw service so the underlying call doesn't
 * double-record. The inverse-state arguments are baked into a typed Command
 * that the history store later replays.
 */

let raw: LocalDataService | null = null

export function setRawForRecord(svc: LocalDataService) {
  raw = svc
}

function svc(): LocalDataService {
  if (!raw) throw new Error('record helpers used before raw service was set')
  return raw
}

export async function recordMovePlacement(
  placementId: string,
  oldParentId: string | null,
  oldPos: string,
  newParentId: string | null,
  newPos: string,
): Promise<void> {
  // A gesture's move under a new parent fills the row's fields switched on
  // to fill from the row above (docs/plans/field-from-parent.md); the token
  // names that fill, which the undo takes away.
  const fill = newParentId !== oldParentId ? crypto.randomUUID() : undefined
  const placed = await svc().movePlacement(placementId, newParentId, newPos, false, false, fill === undefined ? {} : { fill })
  historyStore.run({
    kind: 'movePlacement',
    placementId,
    oldParentId,
    oldPos,
    newParentId,
    // Asked for the end, the redo takes the key the main process chose.
    newPos: newPos === LAST_POSITION ? placed.position : newPos,
    ...(fill !== undefined ? { fill } : {}),
  })
}

/**
 * A block's checkbox (O8): added, ticked, unticked or taken off, as one
 * undo step. The caller passes the state the row showed.
 */
export async function recordSetTaskState(
  blockId: string,
  before: TaskState | null,
  after: TaskState | null,
  madeByHand = false,
): Promise<void> {
  if (before === after) return
  // A box a selection's Cmd+Enter makes fades in as it mounts (U4 item C, lib/box-made.ts).
  if (madeByHand && before === null && after !== null) boxesMade([blockId])
  const { fields, repeat } = await svc().setTaskState(blockId, after)
  historyStore.run({ kind: 'setTaskState', blockId, before, after, fields, repeat }, blockId)
  // A repeating task stays to do, its dates moved on (DT3): the row takes
  // the mark an undo leaves (D44), so the tick reads as done.
  if (repeat !== null) requestAnimationFrame(() => { markTouched({ blocks: [blockId], placements: [] }) })
}

/**
 * "Delete this row", for every surface that deletes a rendering. The main
 * process decides what it means (`deleteRendering`, O7): another place
 * remains, or the node is tagged, or a property value uses it → only this
 * placement goes; otherwise it was the node's last place and the node is
 * trashed. The one command that ran is recorded.
 */
export async function recordDeleteRendering(
  placementId: string,
  blockId: string,
  parentId: string | null,
  position: string,
): Promise<void> {
  const done = await svc().deleteRendering(placementId)
  await pushDeletedRendering(placementId, blockId, parentId, position, done)
}

/**
 * A selection's Delete (the item of 2026-11-06): every row in one call, each
 * recorded as its own Delete would be, inside the caller's batch.
 */
export async function recordDeleteRenderings(
  rows: ReadonlyArray<{ placementId: string; blockId: string; parentId: string | null; position: string }>,
): Promise<void> {
  if (rows.length === 0) return
  const done = await svc().deleteRenderings(rows.map((r) => r.placementId))
  for (let i = 0; i < rows.length; i++) {
    const answer = done[i]
    if (answer === null || answer === undefined) continue
    const r = present(rows[i])
    await pushDeletedRendering(r.placementId, r.blockId, r.parentId, r.position, answer)
  }
}

/** The command a Delete that already ran leaves, as one step. */
async function pushDeletedRendering(
  placementId: string,
  blockId: string,
  parentId: string | null,
  position: string,
  done: DeletedRendering,
): Promise<void> {
  // Kept in the Library alone by what names it: the toast says so.
  if (done.kind === 'detached' && done.staysNamed !== undefined) announceStaysInLibrary({ blockId, ...done.staysNamed })
  if (done.kind === 'detached' && done.unpinned !== null) {
    // The node's last place went, and its pin with it
    // (docs/plans/library-out-of-paths.md, §5): one step, so Undo puts both
    // back.
    const pin = done.unpinned
    await historyStore.batch('delete-block', () => {
      historyStore.run(
        { kind: 'removePlacement', placementId, blockId, parentId, position, isReference: done.isReference },
        blockId,
      )
      historyStore.run(
        { kind: 'removePlacement', placementId: pin.placementId, blockId, parentId: FAVORITES_BLOCK_ID, position: pin.position },
        blockId,
      )
    }, blockId)
  } else if (done.kind === 'detached') {
    historyStore.run(
      { kind: 'removePlacement', placementId, blockId, parentId, position, isReference: done.isReference },
      blockId,
    )
  } else {
    historyStore.run({ kind: 'trashBlock', blockId }, blockId)
  }
}

/**
 * Answer again's Keep (TQ3): the trail's rows give way to another path. The
 * main process takes each row as Delete would and pastes the new ones in
 * one transaction; here they are one step, so one Undo puts the old path
 * back.
 */
export async function recordReplaceTrailPath(request: ReplaceTrailPathRequest): Promise<ReplacedTrailPath> {
  const replaced = await svc().replaceTrailPath(request)
  await historyStore.batch('replace-trail-path', async () => {
    for (const row of replaced.removed) {
      await pushDeletedRendering(row.placementId, row.blockId, request.trailId, row.position, row.done)
    }
    historyStore.run({ kind: 'pasteRows', receipt: replaced.pasted.receipt }, replaced.pasted.rows[0]?.blockId ?? null)
  }, request.trailId)
  bridgeBump()
  return replaced
}

/**
 * Delete a top-level Library row (O7): what used it keeps plain text. The
 * receipt makes the undo; redo dissolves again.
 */
export async function recordDissolveLibraryNode(blockId: string): Promise<void> {
  // The typing so far is a step of its own, before the delete's.
  flushTextEdit()
  const receipt = await svc().dissolveLibraryNode(blockId)
  // The mentions it rewrote show the text they took, open in an editor too
  // (a row in the side pane while the Library deletes its node), so typing
  // or leaving there writes no link back.
  mirrorBlockTexts(
    receipt.mentions.map((r) => ({ id: r.blockId, content: r.after })),
    (id, content) => { historyStore.rebaseText(id, content) },
  )
  historyStore.run({ kind: 'dissolveLibraryNode', receipt }, blockId)
  // Copies, mentions and values anywhere in the workspace changed.
  bridgeBump()
}

/**
 * Delete a tag, and record the inverse.
 *
 * One service call does the work in one transaction; the commands are pushed
 * afterwards as already-applied, the same shape `recordDeleteRendering`
 * uses. No new `Command` kind is needed — the store already inverts every
 * piece of a tag delete:
 *
 *   removeTagProperty → addTagProperty   (the binding back: the carriers
 *                                         read the field again, P3)
 *   removeTag         → addTag
 *   trashBlock        → restoreBlock
 *
 * The ORDER is load-bearing. Undo replays inverses in reverse, so pushing
 * bindings → carriers → tag block means undo runs restore → re-tag → re-bind.
 * `addTagProperty` binds under the tag block's `Fields`, so the block has to
 * be back before the bindings are; the other order makes a second tag block.
 */
export async function recordDeleteTag(tag: string): Promise<void> {
  const removed = await svc().deleteTag(tag)
  await historyStore.batch(`delete-tag-${tag}`, async () => {
    pushDeletedTag(tag, removed)
  }, removed.tagBlockId)
  bridgeBump()
}

/** A tag delete's commands, as applied, in the order its undo needs. */
function pushDeletedTag(tag: string, removed: DeletedTag): void {
  // First, so the undo runs it last: the boxes the delete took (T9), back
  // as they were once the tag and its carriers are.
  if (removed.tasks.boxes.length > 0 || removed.tasks.fields.length > 0) {
    historyStore.run({ kind: 'restoreTaskBoxes', receipt: removed.tasks })
  }
  for (const propertyId of removed.bindings) {
    historyStore.run({ kind: 'removeTagProperty', tag, propertyId })
  }
  for (const blockId of removed.carriers) {
    historyStore.run({ kind: 'removeTag', blockId, tag })
  }
  if (removed.tagBlockId !== null) {
    historyStore.run({ kind: 'trashBlock', blockId: removed.tagBlockId }, removed.tagBlockId)
  }
}

/**
 * Replace a tag with another (docs/plans/tag-deletion.md, Replace with
 * another tag): one service call does the merge in one write, and each part
 * is recorded here as applied, in the order it was done, so the undo runs
 * them back in reverse: the old tag and its carriers first, then the marks,
 * the links, the lineage, the queries, the template copies, and last the
 * new tag off the blocks that took it. One undo step; a redo replays them.
 */
export async function recordReplaceTag(old: string, next: string): Promise<ReplacedTag> {
  // The typing so far is a step of its own, before the replace's.
  flushTextEdit()
  const r = await svc().replaceTag(old, next)
  // The rows whose links it rewrote show the new tag's link, open in an
  // editor too (a row in the side pane while the Tags page replaces the
  // tag), so typing or leaving there writes no stale link back.
  mirrorBlockTexts(
    r.links.map((l) => ({ id: l.blockId, content: l.after })),
    (id, content) => { historyStore.rebaseText(id, content) },
  )
  await historyStore.batch(`replace-tag-${old}`, async () => {
    for (const { blockId, receipt } of r.added) historyStore.run({ kind: 'addTag', blockId, tag: next, receipt })
    for (const blockId of r.copiesTrashed) historyStore.run({ kind: 'trashBlock', blockId })
    if (r.marksCleared.length > 0) historyStore.run({ kind: 'clearTemplateMarks', marks: r.marksCleared })
    for (const q of r.queries) historyStore.run({ kind: 'setSearchQuery', blockId: q.blockId, before: q.before, after: q.after })
    for (const l of r.lineage) {
      historyStore.run({ kind: 'setTagExtends', tagId: l.tagId, before: l.before, after: l.after, seeded: l.seeded, ...(l.tasks === undefined ? {} : { tasks: l.tasks }) })
    }
    for (const t of r.links) {
      historyStore.run({ kind: 'updateBlock', blockId: t.blockId, before: t.before, after: t.after, beforeKind: t.kind, afterKind: t.kind })
    }
    for (const v of r.values) historyStore.run({ kind: 'rebindPropertyValueRef', ...v })
    if (r.clippingsTag !== null) historyStore.run({ kind: 'setClippingsTag', before: r.clippingsTag.before, after: r.clippingsTag.after })
    if (r.ownRole !== null) historyStore.run({ kind: 'setOwnTagRole', role: r.ownRole.role, before: r.ownRole.before, after: r.ownRole.after })
    for (const c of r.childTags) historyStore.run({ kind: 'setTagChildTag', tagId: c.tagId, before: c.before, after: c.after })
    pushDeletedTag(old, r.deleted)
  }, r.deleted.tagBlockId)
  bridgeBump()
  return r
}

/**
 * Set the tags a tag extends (T7), and record the inverse: one step takes
 * the link back, with the template copies it seeded.
 */
export async function recordSetTagExtends(tagId: string, parents: string[]): Promise<void> {
  const r = await svc().setTagExtends(tagId, parents)
  historyStore.run({ kind: 'setTagExtends', tagId, before: r.before, after: r.after, seeded: r.seeded, tasks: r.tasks })
  // Fields, templates and every set a tag stands for changed.
  bridgeBump()
}

/**
 * Fill a field's default into the empty fields of the blocks already tagged:
 * one undo step, which takes every value it wrote away.
 */
export async function recordFillFieldDefault(propertyId: string): Promise<void> {
  const written = await svc().fillFieldDefault(propertyId)
  if (written.length === 0) return
  historyStore.run({ kind: 'fillFieldDefault', propertyId, written })
  bridgeBump()
}

/**
 * Set a tag's task setting (T9), or clear it to follow the nearest tag up its
 * lineage. One undo step, with every box and field it changed.
 */
export async function recordSetTagTask(tagId: string, setting: TagTaskSetting | null): Promise<void> {
  const receipt = await svc().setTagTask(tagId, setting)
  historyStore.run({ kind: 'setTagTask', tagId, receipt })
  // Boxes and fields on many blocks changed.
  bridgeBump()
}

/**
 * Remove a field's value as one undo step: the one path every removal in the
 * window takes (backlog #2000). The main process answers with the value as it
 * held it, so the undo writes back what the index held, whatever the window
 * had read of it. The node it named goes to the Trash with it when it lived
 * only in the field and held something (2026-11-14); the undo brings both
 * back. A value gone already is removed by nothing and records no step: false.
 */
export async function recordRemovePropertyValue(valueId: string): Promise<boolean> {
  const { removed, trashed } = await svc().removePropertyValue(valueId, true)
  if (removed === null) return false
  historyStore.run({
    kind: 'removePropertyValue',
    valueId,
    field: removed.field,
    value: removed.value,
    refBlockId: removed.refBlockId,
    trashed,
  })
  return true
}

export async function recordReorderPropertyValues(
  propertyId: string,
  before: string[],
  after: string[],
): Promise<void> {
  await svc().reorderPropertyValues(propertyId, after)
  historyStore.run({
    kind: 'reorderPropertyValues',
    propertyId,
    before,
    after,
  })
}

export async function recordRebindPropertyValueRef(
  valueId: string,
  oldRefBlockId: string | null,
  oldLabel: string,
  newRefBlockId: string,
  newLabel: string,
  /** What the cell held when it was entered: the value the pick replaces goes to the Trash's list with it. */
  entered: string | null = null,
): Promise<void> {
  const { trashed, replaced } = await svc().rebindPropertyValueRef(valueId, newRefBlockId, newLabel, false, { entered })
  historyStore.run({
    kind: 'rebindPropertyValueRef',
    valueId,
    oldRefBlockId,
    oldLabel,
    newRefBlockId,
    newLabel,
    trashedOld: trashed,
    entered,
    replacedOld: replaced ?? null,
  })
}

/**
 * Reify-placement-to-wrapper: swap a placement that points at canonical X to
 * point at a fresh wrapper block W with content `[[id:X][label]]`. Returns
 * the new wrapper so callers can use its block id as the parent of the child
 * they're about to create. Pre-state is captured so undo can collapse W back
 * into a placement of X via the existing `convert_to_clone` path.
 */
export async function recordReifyPlacementToWrapper(
  placementId: string,
  canonicalBlockId: string,
): Promise<BlockWithPlacement> {
  const result = await svc().reifyPlacementToWrapper(placementId)
  historyStore.run({
    kind: 'reifyPlacementToWrapper',
    placementId,
    canonicalBlockId,
    wrapperBlockId: result.block.id,
    // The swap keeps the placement's flag, so the wrapper's says what the
    // place was.
    wasReference: result.placement.isReference ?? true,
  }, result.block.id)
  return result
}

/**
 * Set a block's note as its own undo step (O6). Used where a note changes as
 * part of a structural action, such as a merge joining two notes; typing in a
 * note is recorded by the note run in text-edit-coalesce.
 */
export async function recordSetBlockNote(blockId: string, before: string, after: string): Promise<void> {
  const stored = await svc().setBlockNote(blockId, after)
  historyStore.run({ kind: 'setBlockNote', blockId, before, after: stored }, blockId)
}

/**
 * Convert-to-clone: trashes the container block and adds a placement of the
 * referenced block at the container's slot. Pre-state is captured here so
 * undo can restore the container and peel off the new placement. The
 * Library entry, if the node gained one, is the filing rule's (O7): it
 * follows the placements on undo by itself. Returns the new placement's id:
 * the caller's bump names the swap, so the row neither leaves nor arrives
 * (`lib/row-presence.ts`).
 */
export async function recordConvertToClone(
  containerPlacementId: string,
  containerBlockId: string,
  referencedBlockId: string,
): Promise<string> {
  const result = await svc().convertToClone(containerPlacementId, referencedBlockId)
  // The result placement may be a brand-new row at the container's slot or a
  // pre-existing placement under the same parent that the Rust side reused.
  // We can't distinguish without an extra read; treat as created for undo and
  // rely on stale-entry tolerance if the placement turns out to still be in
  // active use (removePlacement will fail and replay skips it).
  historyStore.run({
    kind: 'convertToClone',
    containerPlacementId,
    containerBlockId,
    referencedBlockId,
    newPlacementId: result.placement.id,
    newPlacementWasCreated: true,
    removed: result.removed,
  }, containerBlockId)
  return result.placement.id
}

/** A clone the main process refused: the step it opened goes (`historyStore.batch` drops a step whose work throws). */
class CloneRefused extends Error {}

/**
 * Paste as Clones of an `aleph://` address (`useBlockEditor`'s
 * `pasteNodeAddress`): the row holds the address, typed as a step of its
 * own, and a clone of the node lands where Paste as Clones puts rows: in the
 * row's place when it was empty (`replace`), before or after it otherwise.
 * One step: the clone, which `place` pastes and records, and the row's text
 * as it was (`row.before`). Each write is recorded in the order it runs, so
 * the undo takes them back in reverse. An empty row is empty again before
 * the paste, as the main process takes only an empty row's place, and for
 * good (`take-away.ts`): the undo makes it again as the paste found it,
 * empty, then writes the address back into it. False when the main process
 * refused the clone (the node under this parent already, or the parent
 * inside it): the row keeps the address, and no step is left.
 */
export async function recordAddressAsClone(
  row: { blockId: string; typed: string; before: string },
  at: 'before' | 'after' | 'replace',
  place: () => Promise<boolean>,
): Promise<boolean> {
  const { blockId, typed, before } = row
  const writeText = async () => {
    await svc().updateBlock(blockId, before, null)
    const receipt = await svc().takeRelabelReceipt(blockId)
    historyStore.run({ kind: 'updateBlock', blockId, before: typed, after: before, beforeKind: null, afterKind: null, labels: receipt ? [receipt] : [] }, blockId)
    historyStore.rebaseText(blockId, before)
  }
  try {
    await historyStore.batch('paste-rows', async () => {
      if (at === 'replace') await writeText()
      if (!(await place())) {
        if (at === 'replace') {
          await svc().updateBlock(blockId, typed, null)
          historyStore.rebaseText(blockId, typed)
        }
        throw new CloneRefused()
      }
      if (at !== 'replace') await writeText()
    }, blockId)
    return true
  } catch (err) {
    if (err instanceof CloneRefused) return false
    throw err
  }
}

/**
 * "Turn into property" on an ad-hoc key, and record the inverse. Returns the
 * receipt so the caller can open the new property's settings.
 */
export async function recordPromoteAdhocKey(key: string): Promise<PromotedAdhocKey> {
  const receipt = await svc().promoteAdhocKey(key)
  historyStore.run({ kind: 'promoteAdhocKey', receipt }, receipt.definitionId)
  bridgeBump()
  return receipt
}

/**
 * "Add to #tag fields" from a block's properties: bind the property to the
 * tag, turning an ad-hoc key into a property first, as one undo step.
 * `addTagProperty` seeds the property's row on every block carrying the tag.
 */
export async function recordAddToTagFields(
  tag: string,
  property: { propertyId: string } | { adhocKey: string },
): Promise<void> {
  await historyStore.batch(`add-to-fields-${tag}`, async () => {
    const propertyId =
      'propertyId' in property
        ? property.propertyId
        : (await recordPromoteAdhocKey(property.adhocKey)).definitionId
    await svc().addTagProperty(tag, propertyId)
    historyStore.run({ kind: 'addTagProperty', tag, propertyId })
  }, null)
  bridgeBump()
}

/** The row `name::` was typed in (docs/plans/ad-hoc-keys.md, step 2). */
export interface RowIntoField {
  placementId: string
  blockId: string
  parentId: string
  position: string
}

/**
 * `name::` typed in a row: the row itself, with its id, note and rows, becomes
 * the first value of its parent's field, as one step. The caller has stored
 * the text as typed, under the typing's own step, so an undo puts the row
 * back with `name::` in it, as an autoformat's undo does.
 */
export async function recordRowIntoField(row: RowIntoField, field: FieldAddress, text: { typed: string; rest: string }): Promise<void> {
  const { blockId, placementId, parentId, position } = row
  await historyStore.batch(
    `row-into-field-${blockId}`,
    async () => {
      await svc().updateBlock(blockId, text.rest, null)
      rebaseTextEdit(blockId, text.rest)
      historyStore.run({ kind: 'updateBlock', blockId, before: text.typed, after: text.rest, beforeKind: null, afterKind: null }, blockId)
      // Out of the outline first: a value naming a row still there would file it in the Library as a clone,
      // and the file would write it there; with no other place, the field writes it in full.
      await svc().removePlacement(placementId)
      historyStore.run({ kind: 'removePlacement', placementId, blockId, parentId, position })
      const value = await svc().addPropertyValue(field, text.rest, blockId)
      historyStore.run({ kind: 'addPropertyValue', valueId: value.id, field, value: text.rest, refBlockId: blockId })
    },
    blockId,
  )
  bridgeBump()
}
