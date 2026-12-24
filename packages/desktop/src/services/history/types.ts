import type { ConnectionStep, OriginChange, OutlineEditAnswer, OwnTagRole, RelinkedFromTrash, TagTextBy, TrashValueFrom } from '@aleph/shared'
import type { BlockWithPlacement, PasteReceipt, RelabelReceipt, AddedTag, ClearedTemplateMark, FieldAddress, SetTagTaskResult, TaskBoxChange, TaskFieldSnapshot, RepeatReceipt, BlockKind, BoundFieldRow, DissolvedLibraryNode, TaskState, PromotedAdhocKey, NodeNames, PropertyDefinitionPatch, TagFieldSettingPatch, SearchQuery, BlockView, RestoreReceipt, HiddenBlockField, DateRepeatChange, RemovedRow, SetFieldReceipt, SetFieldRequest } from '@aleph/shared'

// One user-facing mutation, with enough state to forward-apply and inverse-apply
// without further reads. Replay uses the raw (non-recording) data service.
export type Command =
  | {
      // A paste of rows, a Paste as Clones or a Duplicate
      // (docs/plans/rows-on-the-clipboard.md), in one transaction: undo
      // hands the receipt back to the main process, and redo puts the same
      // IDs back and returns the receipt with the placements it made afresh.
      kind: 'pasteRows'
      receipt: PasteReceipt
    }
  | {
      // An attachment's file renamed, and every link to it with it
      // (docs/plans/clones-pills-links.md): undo renames it back. `blocks`
      // are the texts the links moved in, for the mark.
      kind: 'renameAsset'
      from: string
      to: string
      blocks: string[]
    }
  | {
      kind: 'updateBlock'
      blockId: string
      before: string
      after: string
      beforeKind: BlockKind | null
      afterKind: BlockKind | null
      // What the rename's labels changed, oldest first: undo writes `before`
      // and puts these back, and nothing else (docs/plans/clones-pills-links.md).
      // Absent when it was never learned: undo then relabels backwards.
      labels?: RelabelReceipt[]
      // The origin the write set, and the one it held: a paste that filled
      // an empty row (docs/plans/mcp-and-api.md, F6). Undo writes `before`.
      origin?: OriginChange
    }
  // The forward path was a `createBlock(content, type, parent, position)` whose
  // result we captured. Undo trashes the block; redo restores it (trash is a
  // row in the trash table — the block, placement, and its content survive).
  //
  // Replay reads `blockId` and nothing else. The rest is descriptive, and
  // optional because not every creation has one placement to name: a property
  // definition is created with its placement synthesised under the Properties
  // anchor, and restoring the block restores that with it.
  | {
      kind: 'createBlock'
      blockId: string
      placementId?: string
      parentId?: string | null
      position?: string
      content?: string
      blockType?: string | null
    }
  | { kind: 'trashBlock'; blockId: string }
  // An empty row the caret left, gone for good (it held nothing for the
  // Trash to keep): undo makes it again as it was; redo takes it again.
  // A block brought back from the Trash view (TV1): undo puts it back in the trash.
  // With what it put back, its undo takes the links out again and keeps the
  // row and field a value's entry left (docs/plans/restore-puts-links-back.md).
  | { kind: 'restoreFromTrash'; blockId: string; relinked?: RelinkedFromTrash; from?: TrashValueFrom }
  | {
      kind: 'createPlacement'
      placementId: string
      blockId: string
      parentId: string | null
      position: string
      isReference?: boolean
    }
  | {
      kind: 'removePlacement'
      placementId: string
      blockId: string
      parentId: string | null
      position: string
      isReference?: boolean
    }
  | {
      kind: 'movePlacement'
      placementId: string
      oldParentId: string | null
      oldPos: string
      newParentId: string | null
      newPos: string
      /** The row's block, for a step made at the key, which undo replays at the key too (P4). */
      blockId?: string
      /**
       * A gesture's move under a new parent: the token its fill from the row
       * above took (docs/plans/field-from-parent.md). Undo takes that fill
       * away as it moves the row back; redo fills again with the same ids.
       */
      fill?: string
    }
  // `receipt` names the tag's block, when the tag was new, and the Template
  // rows the tag seeded: undo takes them away with the tag. Redo tags again
  // and keeps the fresh receipt.
  | { kind: 'addTag'; blockId: string; tag: string; receipt?: AddedTag }
  // `boxes`: the boxes taking the tag off took (T9), given back as they were.
  | { kind: 'removeTag'; blockId: string; tag: string; boxes?: TaskBoxChange[] }
  // A property definition's own settings — the Type / Multi / Values / Suggest
  // saved rows. Carries both states and applies whichever the direction asks
  // for, like `updateBlock`.
  //
  // One asymmetry, deliberate: declaring a property `fixed` creates its
  // `Options` container, and undoing back to `freeform` LEAVES IT STANDING —
  // which is what setting `freeform` by hand does too. The container holds
  // real user blocks, so it survives and simply stops being enforced. The
  // undo is faithful to the setting, not to the container.
  | {
      kind: 'updatePropertyDefinition'
      id: string
      before: PropertyDefinitionPatch
      after: PropertyDefinitionPatch
    }
  // A field's heading and part-of switch for one tag (docs/plans/inverse-by-tag.md).
  | {
      kind: 'setTagFieldSetting'
      propertyId: string
      tag: string
      before: TagFieldSettingPatch
      after: TagFieldSettingPatch
    }
  // `required` is per-(tag, property), so both name the binding.
  | {
      kind: 'setTagPropertyRequired'
      tag: string
      propertyId: string
      before: boolean
      after: boolean
    }
  | { kind: 'reorderTagProperties'; tag: string; before: string[]; after: string[] }
  // Typing a name into a tag's `Fields` container, which resolves the row to
  // a property definition bound to that tag. Compound and conditional — it
  // may mint the definition, it replaces a placement per container, and it
  // trashes the typed row — so the receipt says what happened and
  // `unbindTypedFieldRow` reverses exactly that.
  //
  // Redo re-runs the bind and REPLACES the receipt, because the second run
  // mints different placement ids than the first. Without that, a second undo
  // would reverse placements that no longer exist. Same hazard the
  // `reifyPlacementToWrapper` comment describes.
  | { kind: 'bindTypedFieldRow'; bound: BoundFieldRow }
  // A tag's colour chosen (docs/plans/tag-colours.md): undo puts the one it had.
  | { kind: 'setTagColor'; tagId: string; before: string; after: string }
  /** A node's icon set, changed or taken away (docs/plans/page-icons-and-covers.md). */
  | { kind: 'setNodeIcon'; id: string; before: string | null; after: string | null }
  /** A node's cover set, changed or taken away: a picture's path in `assets/`, or null. */
  | { kind: 'setNodeCover'; id: string; before: string | null; after: string | null }
  // A Date value picked (docs/plans/datetime.md, DT1): its value strings,
  // '' for none. Undo writes the one it had; the old stamp's repeater stays,
  // unless the pick set one (DT4), which undo puts back as it was.
  | { kind: 'setDateValue'; valueId: string; before: string; after: string; repeat?: DateRepeatChange }
  // The workspace's clippings tag chosen, or cleared (Settings › PDFs).
  | { kind: 'setClippingsTag'; before: string | null; after: string | null }
  // One of Aleph's own roles handed from a tag to another by a replace (CLAUDE.md, rule 12).
  | { kind: 'setOwnTagRole'; role: OwnTagRole; before: string | null; after: string | null }
  // A tag's default tag for children chosen, or cleared (Properties & tags).
  | { kind: 'setTagChildTag'; tagId: string; before: string | null; after: string | null }
  | { kind: 'setTagTextBy'; tagId: string; before: TagTextBy; after: TagTextBy }
  // A row's building turned on again (backlog #31, D6), or off by its undo: the text the row had before.
  | { kind: 'setRowBuilding'; blockId: string; on: boolean; before: string }
  // Template copies kept as their rows' own when a tag replace took their
  // tag (docs/plans/tag-deletion.md): undo puts their marks back.
  | { kind: 'clearTemplateMarks'; marks: ClearedTemplateMark[] }
  // A page restored from a past version (H2, docs/plans/history.md): undo
  // writes the receipt's rows before, redo its rows after.
  | { kind: 'restoreVersion'; receipt: RestoreReceipt; pageId: string }
  // A field taken off a block ("Remove from this block"): undo puts its row
  // and values back from the receipt and shows it; redo takes it off again.
  | { kind: 'hideBlockField'; receipt: HiddenBlockField }
  // A field set on a selection (the rows' toolbar, Repeat; #112): one call,
  // its receipt holding each block's values as they were. Redo sets again.
  | { kind: 'setFieldOnBlocks'; request: SetFieldRequest; receipt: SetFieldReceipt }
  // A top-level Library row deleted (O7): its places, mentions and values
  // became plain text. Undo puts the node back by the receipt; redo
  // dissolves again and keeps the fresh receipt.
  | { kind: 'dissolveLibraryNode'; receipt: DissolvedLibraryNode }
  // A tag row renamed in the Tags outline. The rename moves every carrier,
  // binding, template copy and saved query; undo renames them back.
  | { kind: 'renameTag'; blockId: string; before: string; after: string }
  // A tag's Extends changed (T7). The change seeded fields and template
  // copies onto every block of the tag and below; undo sets the old list,
  // which takes the empty fields back, and trashes the copies. Redo sets the
  // new list again and keeps the fresh receipt.
  | { kind: 'setTagExtends'; tagId: string; before: string[]; after: string[]; seeded: string[]; tasks?: SetTagTaskResult }
  // A tag's task setting (T9). Undo puts back the setting, every box it gave
  // or took, and every field it set; redo sets it again, keeping the fresh
  // receipt.
  | { kind: 'setTagTask'; tagId: string; receipt: SetTagTaskResult }
  // A field's default filled into the empty fields of the blocks already
  // tagged. Undo takes the values written away; redo fills again, keeping
  // the fresh ids.
  | { kind: 'fillFieldDefault'; propertyId: string; written: string[] }
  // The boxes a tag's delete took (T9). Undone last in the delete's batch,
  // after the tag and its carriers are back; redo has nothing to do, since
  // redoing the delete takes them again.
  | { kind: 'restoreTaskBoxes'; receipt: SetTagTaskResult }
  // An ad-hoc key given a definition. Undo unlinks exactly the rows the
  // receipt names; redo promotes again and keeps the fresh receipt.
  | { kind: 'promoteAdhocKey'; receipt: PromotedAdhocKey }
  | { kind: 'addTagProperty'; tag: string; propertyId: string }
  | { kind: 'removeTagProperty'; tag: string; propertyId: string }
  | {
      kind: 'setBlockKind'
      blockId: string
      before: BlockKind | null
      after: BlockKind | null
      // A code block's header as it was (C3): leaving code clears it.
      beforeHeader?: string
      // What the change's labels changed (backlog #1730), as `updateBlock`'s:
      // undo puts back these; absent, it relabels backwards.
      labels?: RelabelReceipt[]
    }
  // A code block's header (C3): its language, then what else it keeps.
  | { kind: 'setCodeHeader'; blockId: string; before: string | null; after: string | null }
  // A block's note (O6), one step per editing run.
  | { kind: 'setBlockNote'; blockId: string; before: string; after: string }
  /**
   * A connection's write (docs/plans/mcp-and-api.md): the ops that undo it,
   * run as you, and the ops that make it again, run as its app.
   */
  | { kind: 'connectionStep'; step: ConnectionStep }
  // A node's other names (docs/plans/other-names.md). `renamed` pairs a name
  // with what it became; undo pairs them the other way.
  | {
      kind: 'setOtherNames'
      blockId: string
      before: string[]
      after: string[]
      renamed: Array<{ from: string; to: string }>
    }
  // "Make main": the node's text and other names swapped, no label changed.
  | { kind: 'restoreNames'; blockId: string; before: NodeNames; after: NodeNames }
  // A block's checkbox added, ticked, unticked or taken off (O8).
  // `fields`: the fields a tag maps the box onto, as they were (T9).
  | {
      kind: 'setTaskState'
      blockId: string
      before: TaskState | null
      after: TaskState | null
      fields?: TaskFieldSnapshot[]
      // A tick on a repeating task moved its dates on (DT3): what it held.
      repeat?: RepeatReceipt | null
    }
  | {
      kind: 'setSearchQuery'
      blockId: string
      before: SearchQuery | null
      after: SearchQuery | null
    }
  // A list's view set or cleared (V1, docs/plans/views.md).
  | {
      kind: 'setBlockView'
      blockId: string
      before: BlockView | null
      after: BlockView | null
    }
  // A value added to a field, or taken off it. The field is named by its
  // address, so a redo or an undo that adds the value again finds the field
  // whether its row still exists or not (P3).
  | {
      kind: 'addPropertyValue'
      valueId: string
      field: FieldAddress
      value: string
      refBlockId: string | null
    }
  | {
      kind: 'removePropertyValue'
      valueId: string
      field: FieldAddress
      value: string
      refBlockId: string | null
      /** The node the removal put in the Trash with it, which the undo restores first. */
      trashed: string | null
    }
  | {
      kind: 'reorderPropertyValues'
      propertyId: string
      before: string[]
      after: string[]
    }
  | {
      kind: 'rebindPropertyValueRef'
      valueId: string
      oldRefBlockId: string | null
      oldLabel: string
      newRefBlockId: string
      newLabel: string
      /** The old node, when the rebind put it in the Trash: the undo brings it back. */
      trashedOld?: string | null
      /** The new node, when the undo put it in the Trash: the redo brings it back. */
      trashedNew?: string | null
      /** What the cell held when it was entered: the redo lists the old node in the Trash with it again. */
      entered?: string | null
      /** The old node's text at the pick, when the pick listed it in the Trash: the undo puts it back. */
      replacedOld?: string | null
    }
  // ConvertToClone: takes the container block away and adds a placement of
  // the referenced block. Inverse:
  //   restoreRemovedRow(removed), or restoreBlock(containerBlockId) when it
  //     went to the trash
  //   if newPlacementWasCreated: removePlacement(newPlacementId)
  // The Library entry follows by the filing rule (O7).
  | {
      kind: 'convertToClone'
      containerPlacementId: string
      containerBlockId: string
      referencedBlockId: string
      newPlacementId: string
      newPlacementWasCreated: boolean
      /**
       * The container as it was, when it went for good: a row that held
       * nothing but its link (your answer of 2026-10-28). Null when it went
       * to the trash; left out until the main process answers an edit made
       * at the key.
       */
      removed?: RemovedRow | null
    }
  | {
      kind: 'linkUnlinkedMention'
      blockId: string
      beforeContent: string
      afterContent: string
    }
  // ReifyPlacementToWrapper: a placement that was pointing at canonical X is
  // swapped to point at a fresh wrapper block W with content `[[id:X][label]]`.
  // Inverse:
  //   convertToClone(placementId, canonicalBlockId) — collapses
  //   the empty wrapper back into a placement of X. Replay forward calls
  //   reifyPlacementToWrapper directly; the wrapper id is not the same on
  //   redo (Rust mints a fresh uuid), so we update `wrapperBlockId` after
  //   redo so a subsequent undo targets the right block.
  | {
      kind: 'reifyPlacementToWrapper'
      placementId: string
      canonicalBlockId: string
      wrapperBlockId: string
      /**
       * Whether the place was a reference placement before it became a
       * wrapper. Undo puts it back as it was: the node's own placement
       * stays `[[id:…]]` in the file, a mention's `[[ref:…]]`.
       */
      wasReference: boolean
    }

/** A grouped sequence of commands that undo/redo together. */
export interface Batch {
  label: string
  commands: Command[]
  /** Block id that should be focused after replaying this batch. */
  primaryBlockId: string | null
  /**
   * Where the caret stood in that block when the step began, if it was
   * there: an undo puts it back (docs/plans/u3b-rows-undo-views.md, item 3).
   * Set by `batch`, which opens before the step runs; a step recorded after
   * the fact (typing, a lone command) has none.
   */
  caretBefore?: number
  /**
   * A block it names changed outside Aleph since (a reload, LR1): undoing or
   * redoing it would revert that edit, so it is dropped when reached.
   */
  stale?: boolean
  /**
   * A step made at the key (P4, docs/plans/p4-instant-row-move.md): the rows
   * it made or took away, by placement, as the window showed them, which its
   * undo or redo shows again at the key.
   */
  rows?: Map<string, BlockWithPlacement>
  /**
   * The lists under a row the step took away at the key, by key, as the
   * window showed them, which its undo shows again with the row (#1958).
   */
  under?: ReadonlyMap<string, readonly BlockWithPlacement[]>
}

/** What a replay at the key takes besides its ops (`../outline-edit.ts`'s `replayAtKey`). */
export interface ReplayExtras {
  /** What the main process answered, which a redo learns its labels from (backlog #1837). */
  answered?: (answer: OutlineEditAnswer) => void
  /** The lists under a row an undo brings back, as the step kept them (#1958). */
  under?: ReadonlyMap<string, readonly BlockWithPlacement[]> | undefined
}
