import type { Command } from './types.js'

// What a step touched, for the mark undo and redo leave on its rows
// (docs/plans/u3b-rows-undo-views.md, item 3; design-system D44).
//
// Blocks mark every row on screen that shows them, clones included;
// placements mark one row. A step that changed a tag's settings marks the
// tag's rows, and leaves alone the blocks that carry the tag: marking every
// carrier would light up the page for a change made in one place.

export interface Touched {
  blocks: string[]
  placements: string[]
}

export function touchedBy(commands: readonly Command[]): Touched {
  const blocks = new Set<string>()
  const placements = new Set<string>()
  for (const c of commands) {
    switch (c.kind) {
      case 'updateBlock':
      case 'createBlock':
      case 'trashBlock':
      case 'addTag':
      case 'removeTag':
      case 'setBlockKind':
      case 'setCodeHeader':
      case 'setBlockNote':
      case 'setOtherNames':
      case 'restoreNames':
      case 'setTaskState':
      case 'setSearchQuery':
      case 'setBlockView':
      case 'linkUnlinkedMention':
      case 'renameTag':
        blocks.add(c.blockId)
        break
      case 'renameAsset':
        for (const id of c.blocks) blocks.add(id)
        break
      case 'restoreFromTrash':
        // And the rows and holders whose links it put back.
        blocks.add(c.blockId)
        for (const m of c.relinked?.mentions ?? []) blocks.add(m.blockId)
        for (const v of c.relinked?.values ?? []) blocks.add(v.holderId)
        break
      case 'createPlacement':
      case 'removePlacement':
        // A placement put back gets a new id, so its block names the row.
        placements.add(c.placementId)
        blocks.add(c.blockId)
        break
      case 'movePlacement':
        placements.add(c.placementId)
        break
      case 'updatePropertyDefinition':
        blocks.add(c.id)
        break
      case 'setTagFieldSetting':
        blocks.add(c.propertyId)
        break
      case 'fillFieldDefault':
        blocks.add(c.propertyId)
        break
      case 'setTagPropertyRequired':
      case 'addTagProperty':
      case 'removeTagProperty':
        blocks.add(c.propertyId)
        break
      case 'setClippingsTag':
      case 'setOwnTagRole':
        for (const id of [c.before, c.after]) if (id !== null) blocks.add(id)
        break
      case 'clearTemplateMarks':
        for (const m of c.marks) blocks.add(m.blockId)
        break
      case 'setNodeIcon':
      case 'setNodeCover':
        blocks.add(c.id)
        break
      case 'setRowBuilding':
        blocks.add(c.blockId)
        break
      case 'setTagColor':
      case 'setTagExtends':
      case 'setTagChildTag':
      case 'setTagTextBy':
      case 'setTagTask':
        blocks.add(c.tagId)
        break
      case 'bindTypedFieldRow':
        blocks.add(c.bound.defId)
        break
      case 'restoreVersion':
        for (const id of c.receipt.blocks) blocks.add(id)
        break
      case 'hideBlockField':
        blocks.add(c.receipt.blockId)
        break
      case 'setFieldOnBlocks':
        for (const row of c.receipt.rows) blocks.add(row.blockId)
        break
      case 'dissolveLibraryNode':
        blocks.add(c.receipt.blockId)
        break
      case 'pasteRows':
        for (const row of c.receipt.created) {
          blocks.add(row.blockId)
          placements.add(row.placementId)
        }
        for (const row of c.receipt.placed) placements.add(row.placementId)
        for (const row of c.receipt.restored) {
          blocks.add(row.blockId)
          placements.add(row.placementId)
        }
        break
      case 'promoteAdhocKey':
        blocks.add(c.receipt.definitionId)
        break
      case 'addPropertyValue':
      case 'removePropertyValue':
        blocks.add(c.field.blockId)
        break
      case 'convertToClone':
        placements.add(c.containerPlacementId)
        placements.add(c.newPlacementId)
        break
      case 'reifyPlacementToWrapper':
        placements.add(c.placementId)
        blocks.add(c.wrapperBlockId)
        break
      // Order and wiring with no row of their own to point at.
      case 'reorderTagProperties':
      case 'reorderPropertyValues':
      case 'rebindPropertyValueRef':
      case 'setDateValue':
      case 'restoreTaskBoxes':
        break
      // A connection's step names its rows by its ops, which the main process
      // runs; a change set lands what they changed.
      case 'connectionStep':
        break
      default: {
        // A new command kind says what it touches here.
        c satisfies never
      }
    }
  }
  return { blocks: [...blocks], placements: [...placements] }
}
