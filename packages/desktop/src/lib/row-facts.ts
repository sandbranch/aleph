import { LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, type BlockKind, type BlockWithPlacement } from '@aleph/shared'
import { getBlockRole } from './block-role.js'
import { defaultsFor } from './decoration.js'
import type { RowFacts } from './visible-rows.js'

/**
 * What a page's top-level row registers in the visible-rows model
 * (`BlockRowShell`), read from its entry by the same pure reads the row
 * makes (`OutlineItem`: its role and decoration, its Library mark, its
 * task): for a row the window leaves out, so a selection knows it
 * (docs/plans/select-all-windowed.md). A day of the continuous calendar is
 * the day stream's, not a page entry's.
 */
export function entryRowFacts(
  item: BlockWithPlacement,
  parentBlockId: string,
  ancestorIds: string[],
  parentKind: BlockKind | null,
): RowFacts {
  const role = getBlockRole(item.block, item.placement, ancestorIds, parentKind)
  const decoration = defaultsFor(role)
  const taskable = decoration.task && (item.block.kind ?? null) === null && item.placement.parentId !== TAGS_BLOCK_ID
  return {
    key: item.placement.id,
    blockId: item.block.id,
    placementId: item.placement.id,
    collapseKey: null,
    parentBlockId,
    propertyValueId: null,
    propertyId: null,
    libraryEntry: item.placement.parentId === LIBRARY_BLOCK_ID,
    notTreePosition: !decoration.structural,
    hidden: false,
    calendar: decoration.bullet === 'calendar-readonly' && decoration.contentCell === null,
    placeFixed: decoration.placeFixed === true,
    frame: decoration.frame === true,
    stayOpen: false,
    foldable: true,
    foldShows: false,
    holds: (item.facts?.children ?? 0) > 0,
    task: taskable ? (item.block.task ?? null) : null,
    content: item.block.content,
  }
}
