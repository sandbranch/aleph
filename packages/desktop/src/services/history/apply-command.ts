import type { LocalDataService } from '../local-data-service.js'
import type { Command } from './types.js'
import { LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, displayTagName, present, textOpLabels, type TextOp, now } from '@aleph/shared'
import { mirrorBlockTexts, setBlockDomContent, setNoteDomContent } from './dom-writes.js'
import { setNodeCover as writeNodeCover, setNodeIcon as writeNodeIcon } from '../../lib/looks-ipc.js'

type Dir = 'undo' | 'redo'
type Rebase = (blockId: string, content: string) => void

/** One handler for each kind of command: it undoes or redoes that kind through the data service. */
type Handlers = {
  [K in Command['kind']]: (svc: LocalDataService, cmd: Extract<Command, { kind: K }>, dir: Dir, rebase: Rebase) => Promise<void>
}

/** A path's last segment: an attachment's file name. */
function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

type UpdateCmd = Extract<Command, { kind: 'updateBlock' }>
interface UpdateWrite {
  target: string
  targetKind: UpdateCmd['beforeKind']
  origin: UpdateCmd['origin']
}

/** An origin the step set goes back with its text (F6). */
function updateOrigin(cmd: UpdateCmd, dir: Dir): UpdateCmd['origin'] {
  return cmd.origin === undefined ? undefined : dir === 'undo' ? { before: cmd.origin.after, after: cmd.origin.before } : cmd.origin
}

async function undoUpdateWithLabels(svc: LocalDataService, cmd: UpdateCmd, labels: NonNullable<UpdateCmd['labels']>, write: UpdateWrite): Promise<void> {
  const { target, targetKind, origin } = write
  // The labels the rename changed go back as they were, and only
  // those (docs/plans/clones-pills-links.md).
  await svc.updateBlock(cmd.blockId, target, targetKind, { keepLabels: true, ...(origin !== undefined ? { origin } : {}) })
  await restoreStepLabels(svc, labels)
}

async function updateAgain(svc: LocalDataService, cmd: UpdateCmd, dir: Dir, write: UpdateWrite): Promise<void> {
  const { target, targetKind, origin } = write
  if (origin !== undefined) await svc.updateBlock(cmd.blockId, target, targetKind, { origin })
  else await svc.updateBlock(cmd.blockId, target, targetKind)
  if (dir === 'redo') await relearnLabels(svc, cmd)
}

/** A step's text and the kind that changed with it, as the one op that writes both back. */
function kindAndText(cmd: UpdateCmd, dir: Dir): TextOp {
  const [before, after] = dir === 'undo' ? [cmd.after, cmd.before] : [cmd.before, cmd.after]
  const rowKind = dir === 'undo' ? { before: cmd.afterKind, after: cmd.beforeKind } : { before: cmd.beforeKind, after: cmd.afterKind }
  return { kind: 'text', blockId: cmd.blockId, content: after, before, at: now(), rowKind }
}

/** What a step's labels changed goes back: its write kept the labels, and these are put back, newest first. */
async function restoreStepLabels(svc: LocalDataService, labels: NonNullable<UpdateCmd['labels']>): Promise<void> {
  for (const receipt of [...labels].reverse()) await svc.restoreLabels(receipt)
}

/** What a redo's labels changed, learned again for the next undo. */
async function relearnLabels(svc: LocalDataService, cmd: { blockId: string; labels?: UpdateCmd['labels'] }): Promise<void> {
  const receipt = await svc.takeRelabelReceipt(cmd.blockId)
  cmd.labels = receipt ? [receipt] : []
}

/**
 * A kind that changed with the text (a formula made or unmade, FX2): both
 * back as one write. Its undo puts back what the step's labels changed
 * (backlog #1730), and its redo learns them again, from the edit's answer (#1837).
 */
async function kindAndTextAgain(svc: LocalDataService, cmd: UpdateCmd, dir: Dir): Promise<void> {
  const labels = dir === 'undo' ? cmd.labels : undefined
  const answer = await svc.applyOutlineEdit({ ops: [{ ...kindAndText(cmd, dir), ...(labels !== undefined ? { keepLabels: true as const } : {}) }] })
  if (labels !== undefined) await restoreStepLabels(svc, labels)
  if (dir === 'redo') cmd.labels = textOpLabels(answer.receipts[0])
}

/** A value as a call that may have no result reads it, where the types promise one. */
function orNone<T>(value: T | null | undefined): T | null | undefined {
  return value
}

type AnyHandler = (svc: LocalDataService, cmd: Command, dir: Dir, rebase: Rebase) => Promise<void>

const HANDLERS: Handlers = {
  renameAsset: async (svc, cmd, dir, rebase) => {
    // The file goes back to its name, or to the next free one if that was
    // taken since; redo goes on from wherever undo left it.
    const [from, to] = dir === 'undo' ? [cmd.to, cmd.from] : [cmd.from, cmd.to]
    const renamed = await svc.renameAsset(from, fileNameOf(to))
    if (dir === 'undo') cmd.from = renamed.relPath
    else cmd.to = renamed.relPath
    mirrorBlockTexts(renamed.touched, rebase)
  },
  updateBlock: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.before : cmd.after
    const targetKind = dir === 'undo' ? cmd.beforeKind : cmd.afterKind
    const origin = updateOrigin(cmd, dir)
    if (cmd.beforeKind !== cmd.afterKind) await kindAndTextAgain(svc, cmd, dir)
    else if (dir === 'undo' && cmd.labels !== undefined) await undoUpdateWithLabels(svc, cmd, cmd.labels, { target, targetKind, origin })
    else await updateAgain(svc, cmd, dir, { target, targetKind, origin })
    // Mirror the change to any rendered editor for the same block so
    // contenteditable doesn't repaint the stale text on the next React tick.
    setBlockDomContent(cmd.blockId, target)
  },
  createBlock: async (svc, cmd, dir) => {
    // A row an undo takes away is gone for good, and Redo makes it again
    // (your answer of 2026-11-13, take-away.ts): to the trash only when
    // something else holds it by then.
    if (dir === 'undo') {
      await svc.takeAwayMade(cmd.blockId)
    } else {
      await svc.restoreBlock(cmd.blockId)
    }
  },
  trashBlock: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      await svc.restoreBlock(cmd.blockId)
    } else {
      await svc.trashBlock(cmd.blockId)
    }
  },
  restoreFromTrash: async (svc, cmd, dir, rebase) => {
    if (cmd.relinked === undefined && cmd.from === undefined) {
      if (dir === 'undo') await svc.trashBlock(cmd.blockId)
      else await svc.restoreBlock(cmd.blockId)
      return
    }
    // The Trash's Restore that put links back or named a value's row and
    // field (docs/plans/restore-puts-links-back.md): its undo takes them out
    // again, and its redo restores afresh and keeps the new receipt.
    if (dir === 'undo') {
      await svc.unrestoreFromTrash({ blockId: cmd.blockId, relinked: cmd.relinked ?? null, from: cmd.from ?? null })
      mirrorBlockTexts(
        (cmd.relinked?.mentions ?? []).map((m) => ({ id: m.blockId, content: m.plain })),
        rebase,
      )
      return
    }
    const r = await svc.restoreFromTrash(cmd.blockId)
    if (r.relinked !== null) cmd.relinked = r.relinked
    else delete cmd.relinked
    if (r.from !== null) cmd.from = r.from
    else delete cmd.from
    mirrorBlockTexts(
      (r.relinked?.mentions ?? []).map((m) => ({ id: m.blockId, content: m.linked })),
      rebase,
    )
  },
  createPlacement: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      await svc.removePlacement(cmd.placementId)
    } else {
      // The placement again at the same coordinates, under the id it had.
      await svc.createPlacement(cmd.blockId, cmd.parentId, cmd.position, cmd.isReference, cmd.placementId)
    }
  },
  removePlacement: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      // Back under the id it had, so every step that names it still does.
      await svc.createPlacement(cmd.blockId, cmd.parentId, cmd.position, cmd.isReference, cmd.placementId)
    } else {
      await svc.removePlacement(cmd.placementId)
    }
  },
  movePlacement: async (svc, cmd, dir) => {
    const parent = dir === 'undo' ? cmd.oldParentId : cmd.newParentId
    const pos = dir === 'undo' ? cmd.oldPos : cmd.newPos
    // Moving a plain block into Properties made it a property; undoing
    // that is the one move out of Properties the main process allows.
    const undoingPromotion = dir === 'undo' && cmd.newParentId === PROPERTIES_BLOCK_ID && cmd.oldParentId !== PROPERTIES_BLOCK_ID
    // A row moved out of the Library (an orphan to Home) goes back: the
    // one move into the Library the main process allows.
    const restoringLibrary = dir === 'undo' && cmd.oldParentId === LIBRARY_BLOCK_ID && cmd.newParentId !== LIBRARY_BLOCK_ID
    // Undo takes the move's fill away; redo fills again, the same ids.
    if (cmd.fill === undefined) await svc.movePlacement(cmd.placementId, parent, pos, undoingPromotion, restoringLibrary)
    else await svc.movePlacement(cmd.placementId, parent, pos, undoingPromotion, restoringLibrary, dir === 'undo' ? { unfill: cmd.fill } : { fill: cmd.fill })
  },
  addTag: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      // The values its fields' defaults wrote (FD4) go first.
      for (const id of cmd.receipt?.defaulted ?? [])
        await svc.removePropertyValue(id).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
      await svc.removeTag(cmd.blockId, cmd.tag)
      // What the tag made goes with it: the Template's rows for good, as
      // an undo takes a made row (take-away.ts), then the tag's block if
      // it was new, for good while nothing holds it, else to the trash.
      // Each alone, so one gone already doesn't keep the rest.
      for (const id of cmd.receipt?.seeded ?? [])
        await svc.takeAwayMade(id).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
      // The rows the block kept out before the tag came on, kept out again.
      if ((cmd.receipt?.undeclined?.length ?? 0) > 0) await svc.restoreTemplateDeclines(cmd.blockId, present(present(cmd.receipt).undeclined))
      if (cmd.receipt?.tagBlockCreated)
        await svc.takeAwayMade(cmd.receipt.tagBlockCreated).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
    } else {
      // The tag the undo took away comes back first, with its id and its
      // colour, so the tag is made again as it was.
      const made = cmd.receipt?.tagBlockCreated ?? null
      if (made !== null)
        await svc.restoreBlock(made).catch(() => {
          /* why: a block that can't be restored is made again by the addTag below. */
        })
      cmd.receipt = await svc.addTag(cmd.blockId, cmd.tag)
      const fresh = orNone(cmd.receipt)
      if (made !== null && fresh !== undefined && fresh !== null) cmd.receipt = { ...fresh, tagBlockCreated: made }
    }
  },
  removeTag: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      // Only the tag comes back. Taking it off kept the Template's rows;
      // any the tag seeds again, because they were deleted before, go.
      const added = orNone(await svc.addTag(cmd.blockId, cmd.tag))
      for (const id of added?.seeded ?? [])
        await svc.takeAwayMade(id).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
      // And the rows the block kept out stay out: the tag came back, as it was.
      if ((added?.undeclined?.length ?? 0) > 0) await svc.restoreTemplateDeclines(cmd.blockId, present(present(added).undeclined))
      // Nor any default: the fields kept their values when it came off.
      for (const id of added?.defaulted ?? [])
        await svc.removePropertyValue(id).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
      // The box the tag took, back as it was: re-tagging gives an
      // unticked one (T9).
      if (cmd.boxes && cmd.boxes.length > 0) {
        await svc.undoTagTask(null, { before: null, after: null, boxes: cmd.boxes, fields: [] })
      }
    } else {
      cmd.boxes = await svc.removeTag(cmd.blockId, cmd.tag)
    }
  },
  addTagProperty: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.removeTagProperty(cmd.tag, cmd.propertyId)
    else await svc.addTagProperty(cmd.tag, cmd.propertyId)
  },
  updatePropertyDefinition: async (svc, cmd, dir) => {
    await svc.updatePropertyDefinition(cmd.id, dir === 'undo' ? cmd.before : cmd.after)
  },
  setTagFieldSetting: async (svc, cmd, dir) => {
    await svc.setTagFieldSetting(cmd.propertyId, cmd.tag, dir === 'undo' ? cmd.before : cmd.after)
  },
  setTagPropertyRequired: async (svc, cmd, dir) => {
    await svc.updateTagPropertyRequired(cmd.tag, cmd.propertyId, dir === 'undo' ? cmd.before : cmd.after)
  },
  reorderTagProperties: async (svc, cmd, dir) => {
    await svc.reorderTagProperties(cmd.tag, dir === 'undo' ? cmd.before : cmd.after)
  },
  setTagExtends: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      await svc.setTagExtends(cmd.tagId, cmd.before)
      for (const id of cmd.seeded)
        await svc.takeAwayMade(id).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
      // The boxes the change gave or took, as they were (T9).
      if (cmd.tasks) await svc.undoTagTask(null, cmd.tasks)
    } else {
      const again = await svc.setTagExtends(cmd.tagId, cmd.after)
      cmd.seeded = again.seeded
      cmd.tasks = again.tasks
    }
  },
  setTagTask: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.undoTagTask(cmd.tagId, cmd.receipt)
    else cmd.receipt = await svc.setTagTask(cmd.tagId, cmd.receipt.after)
  },
  restoreTaskBoxes: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.undoTagTask(null, cmd.receipt)
  },
  fillFieldDefault: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      for (const id of cmd.written)
        await svc.removePropertyValue(id).catch(() => {
          /* why: each alone, so one gone already doesn't keep the rest. */
        })
    } else {
      cmd.written = await svc.fillFieldDefault(cmd.propertyId)
    }
  },
  setTagColor: async (svc, cmd, dir) => {
    await svc.setTagColor(cmd.tagId, dir === 'undo' ? cmd.before : cmd.after)
  },
  // The look's own channel (`lib/looks-ipc.ts`), beside the data service's.
  setNodeIcon: async (_svc, cmd, dir) => {
    await writeNodeIcon(cmd.id, dir === 'undo' ? cmd.before : cmd.after)
  },
  setNodeCover: async (_svc, cmd, dir) => {
    await writeNodeCover(cmd.id, dir === 'undo' ? cmd.before : cmd.after)
  },
  setDateValue: async (svc, cmd, dir) => {
    const repeat = cmd.repeat === undefined ? undefined : dir === 'undo' ? { before: cmd.repeat.after, after: cmd.repeat.before } : cmd.repeat
    await svc.setDatePropertyValue(cmd.valueId, dir === 'undo' ? cmd.before : cmd.after, dir === 'undo' ? cmd.after : cmd.before, repeat)
  },
  setClippingsTag: async (svc, cmd, dir) => {
    await svc.setClippingsTag(dir === 'undo' ? cmd.before : cmd.after)
  },
  setOwnTagRole: async (svc, cmd, dir) => {
    await svc.setOwnTagRole(cmd.role, dir === 'undo' ? cmd.before : cmd.after)
  },
  setTagChildTag: async (svc, cmd, dir) => {
    await svc.setTagChildTag(cmd.tagId, dir === 'undo' ? cmd.before : cmd.after)
  },
  setTagTextBy: async (svc, cmd, dir) => {
    await svc.setTagTextBy(cmd.tagId, dir === 'undo' ? cmd.before : cmd.after)
  },
  setRowBuilding: async (svc, cmd, dir) => {
    const on = dir === 'undo' ? !cmd.on : cmd.on
    await svc.setRowBuilding(cmd.blockId, on, on ? null : cmd.before)
  },
  clearTemplateMarks: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.restoreTemplateMarks(cmd.marks)
    else await svc.clearTemplateMarks(cmd.marks.map((m) => m.blockId))
  },
  bindTypedFieldRow: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      await svc.unbindTypedFieldRow(cmd.bound)
    } else {
      // A picked bind may have an empty row, so it binds the same definition
      // by id. A bind that MINTED its definition had it trashed by the undo,
      // so it binds by name again and mints afresh.
      const again = await svc.bindTypedFieldRow(cmd.bound.placeholderId, cmd.bound.defWasCreated ? null : cmd.bound.defId)
      // The receipt is only good for the run that produced it: the second
      // bind mints fresh placement ids. Keep the command pointing at what
      // is actually on disk so the next undo reverses the right rows.
      if (again !== null) cmd.bound = again
    }
  },
  setFieldOnBlocks: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.undoSetFieldOnBlocks(cmd.receipt)
    else cmd.receipt = await svc.setFieldOnBlocks(cmd.request)
  },
  hideBlockField: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.unhideBlockField(cmd.receipt)
    else cmd.receipt = await svc.hideBlockField(cmd.receipt.blockId, cmd.receipt.propertyId, cmd.receipt.key)
  },
  restoreVersion: async (svc, cmd, dir, rebase) => {
    if (dir === 'undo') await svc.undoRestoreVersion(cmd.receipt)
    else await svc.redoRestoreVersion(cmd.receipt)
    // The rows on screen show the text they take back.
    const rows = cmd.receipt[dir === 'undo' ? 'before' : 'after']['blocks'] ?? []
    mirrorBlockTexts(
      rows.map((r) => ({ id: String(r['id']), content: typeof r['content'] === 'string' ? r['content'] : '' })),
      rebase,
    )
  },
  dissolveLibraryNode: async (svc, cmd, dir, rebase) => {
    if (dir === 'undo') await svc.undissolveLibraryNode(cmd.receipt)
    else cmd.receipt = await svc.dissolveLibraryNode(cmd.receipt.blockId)
    // The mentions it rewrote show the text they take, open in an editor
    // too, so leaving one writes nothing back over it (01a1fc2e-e39b).
    mirrorBlockTexts(
      cmd.receipt.mentions.map((r) => ({ id: r.blockId, content: dir === 'undo' ? r.before : r.after })),
      rebase,
    )
  },
  pasteRows: async (svc, cmd, dir) => {
    // The main process takes the paste back, or puts it back with the same
    // IDs; a clone it places again gets a fresh placement, in the receipt.
    if (dir === 'undo') await svc.undoPasteRows(cmd.receipt)
    else cmd.receipt = await svc.redoPasteRows(cmd.receipt)
  },
  promoteAdhocKey: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.unpromoteAdhocKey(cmd.receipt)
    else cmd.receipt = await svc.promoteAdhocKey(cmd.receipt.key)
  },
  renameTag: async (svc, cmd, dir) => {
    if (dir === 'undo') await svc.renameTag(cmd.after, cmd.before)
    else await svc.renameTag(cmd.before, cmd.after)
    // The rename moved the tag's own row too; its editor shows the name.
    setBlockDomContent(cmd.blockId, displayTagName(dir === 'undo' ? cmd.before : cmd.after))
  },
  removeTagProperty: async (svc, cmd, dir) => {
    // Inverse calls addTagProperty: the tagged blocks read the field
    // again, and a filled one reads 'tag' again, its values kept (P3).
    // Symmetric with the remove path.
    if (dir === 'undo') await svc.addTagProperty(cmd.tag, cmd.propertyId)
    else await svc.removeTagProperty(cmd.tag, cmd.propertyId)
  },
  setBlockKind: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.before : cmd.after
    // What the change's labels changed goes back, as a text step's does (backlog #1730).
    const labels = dir === 'undo' ? cmd.labels : undefined
    if (labels !== undefined) {
      await svc.setBlockKind(cmd.blockId, target, { keepLabels: true })
      await restoreStepLabels(svc, labels)
    } else await svc.setBlockKind(cmd.blockId, target)
    if (dir === 'redo') await relearnLabels(svc, cmd)
    if (dir === 'undo' && cmd.beforeHeader !== undefined) await svc.setCodeHeader(cmd.blockId, cmd.beforeHeader)
  },
  setCodeHeader: async (svc, cmd, dir) => {
    await svc.setCodeHeader(cmd.blockId, dir === 'undo' ? cmd.before : cmd.after)
  },
  setOtherNames: async (svc, cmd, dir) => {
    // A name the step renamed is renamed back, and its labels with it.
    const target = dir === 'undo' ? cmd.before : cmd.after
    const renamed = dir === 'undo' ? cmd.renamed.map(({ from, to }) => ({ from: to, to: from })) : cmd.renamed
    await svc.setOtherNames(cmd.blockId, target, renamed)
  },
  restoreNames: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.before : cmd.after
    await svc.restoreNames(cmd.blockId, target.content, target.names)
    setBlockDomContent(cmd.blockId, target.content)
  },
  setBlockNote: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.before : cmd.after
    await svc.setBlockNote(cmd.blockId, target)
    setNoteDomContent(cmd.blockId, target)
  },
  connectionStep: async (svc, cmd, dir) => {
    // An undo as you; a redo as the app that made it (docs/plans/mcp-and-api.md).
    await svc.applyConnectionOps(dir === 'undo' ? cmd.step.undo : cmd.step.redo, dir === 'undo' ? null : cmd.step.app)
  },
  setTaskState: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      await svc.setTaskState(cmd.blockId, cmd.before)
      // A tick set the fields a tag maps the box onto; put back what
      // they held (T9), Doing and all.
      if (cmd.fields && cmd.fields.length > 0) await svc.restoreTaskFields(cmd.fields)
      // A tick on a repeating task moved its dates on (DT3).
      if (cmd.repeat) await svc.undoRepeat(cmd.repeat)
    } else {
      const change = await svc.setTaskState(cmd.blockId, cmd.after)
      cmd.fields = change.fields
      cmd.repeat = change.repeat
    }
  },
  setBlockView: async (svc, cmd, dir) => {
    await svc.setBlockView(cmd.blockId, dir === 'undo' ? cmd.before : cmd.after)
  },
  setSearchQuery: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.before : cmd.after
    if (target) await svc.setSearchQuery(cmd.blockId, target)
    // null target on undo means there was no prior query — leave the row
    // alone; turning the kind back off is a separate command.
  },
  addPropertyValue: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      await svc.removePropertyValue(cmd.valueId)
    } else {
      // The value comes back under its first id, as a redone row does
      // (createBlock): the commands after it in the step, a reorder
      // among them, name that id. An undo took the row away whole, so
      // the id is free.
      const created = await svc.addPropertyValue(cmd.field, cmd.value, cmd.refBlockId, cmd.valueId)
      cmd.valueId = created.id
    }
  },
  removePropertyValue: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      const created =
        cmd.trashed !== null
          ? await svc.restoreRemovedValue(cmd.field, cmd.value, cmd.refBlockId, cmd.trashed)
          : await svc.addPropertyValue(cmd.field, cmd.value, cmd.refBlockId)
      cmd.valueId = created.id
    } else {
      cmd.trashed = (await svc.removePropertyValue(cmd.valueId, true)).trashed
    }
  },
  reorderPropertyValues: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.before : cmd.after
    await svc.reorderPropertyValues(cmd.propertyId, target)
  },
  rebindPropertyValueRef: async (svc, cmd, dir) => {
    // A node the other direction put in the Trash (the value it held
    // before, when nothing else held it) comes back as the value takes it.
    if (dir === 'undo') {
      if (cmd.oldRefBlockId !== null) {
        // A value the pick listed in the Trash comes back with the text it held at the pick. The value takes
        // back the node it held as it stands: a typed link's typing, in the same step, goes back after (#1928).
        const back = await svc.rebindPropertyValueRef(cmd.valueId, cmd.oldRefBlockId, cmd.oldLabel, (cmd.trashedOld ?? null) !== null, {
          back: cmd.replacedOld ?? null,
          exact: true,
        })
        cmd.trashedNew = back.trashed
      }
    } else {
      const again = await svc.rebindPropertyValueRef(cmd.valueId, cmd.newRefBlockId, cmd.newLabel, (cmd.trashedNew ?? null) !== null, {
        entered: cmd.entered ?? null,
      })
      cmd.trashedOld = again.trashed
      cmd.replacedOld = again.replaced ?? null
    }
  },
  convertToClone: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      // The container made again as it was, or brought back from the
      // trash, then the placements we created peeled off.
      if (cmd.removed != null) await svc.restoreRemovedRow(cmd.removed)
      else await svc.restoreBlock(cmd.containerBlockId)
      if (cmd.newPlacementWasCreated) {
        try {
          await svc.removePlacement(cmd.newPlacementId)
        } catch {
          /* why: a placement gone already needs no peeling. */
        }
      }
    } else {
      // Replay forward via the raw API. The placement it adds may be a new
      // one; the next undo peels off whichever it is.
      const result = await svc.convertToClone(cmd.containerPlacementId, cmd.referencedBlockId)
      cmd.newPlacementId = result.placement.id
      cmd.removed = result.removed
    }
  },
  linkUnlinkedMention: async (svc, cmd, dir) => {
    const target = dir === 'undo' ? cmd.beforeContent : cmd.afterContent
    await svc.updateBlock(cmd.blockId, target, null)
    setBlockDomContent(cmd.blockId, target)
  },
  reifyPlacementToWrapper: async (svc, cmd, dir) => {
    if (dir === 'undo') {
      // Collapse the wrapper back into a placement of the canonical. The
      // wrapper must be empty for this to be the right inverse — handlers
      // that record `reifyPlacementToWrapper` always pair it with the
      // child-creation that follows, both inside the same batch, so undo
      // pops the child first and then runs this.
      // As it was: the node's own placement, or a reference. Always a
      // reference used to turn the node's own place into a mention's.
      await svc.convertToClone(cmd.placementId, cmd.canonicalBlockId, cmd.wasReference)
    } else {
      // Redo mints a fresh wrapper id. Update the captured id so a future
      // undo targets the right block.
      const result = await svc.reifyPlacementToWrapper(cmd.placementId)
      cmd.wrapperBlockId = result.block.id
    }
  },
}

/**
 * Undo or redo one command. `rebase` is the store's `rebaseText`, which the
 * handlers that rewrite other rows' texts call, so this module never imports
 * the store.
 */
export function applyCommand(svc: LocalDataService, cmd: Command, dir: Dir, rebase: Rebase): Promise<void> {
  const handler = HANDLERS[cmd.kind] as AnyHandler
  return handler(svc, cmd, dir, rebase)
}
