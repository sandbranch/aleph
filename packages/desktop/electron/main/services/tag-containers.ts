// A tag holds its `Fields` and `Template` containers, and nothing else.
//
// A tag has its Fields from the start (Miguel's answer of 2026-10-13), and a
// plain row placed on a tag goes into its Template, made by the first row it
// takes (docs/plans/tag-property-creation.md, C2). No row is typed on a tag
// (docs/plans/tag-page-config-only.md): Enter on it rings, Fields and
// Template each end in their + row, and Template is drawn while there is
// none. No row becomes a container by its name or by a menu: that was C3
// (docs/plans/no-legacy-paths.md).
import type {
  AddedTagSlotRow,
  BlockWithPlacement,
  TagContainerKind,
} from '@aleph/shared'
import { createBlock } from './block-edits.js'
import { ensureTagContainer, getTagContainer } from './tag-blocks.js'
import { AppError, type Ctx } from './context.js'
import { positionAfterLast } from './positions.js'
import { isTagBlock } from './tag-routing.js'
import { now } from '@aleph/shared/clock'

interface PlacementRow {
  id: string
  parent_id: string
  position: string
}

function placementOf(ctx: Ctx, blockId: string, parentId: string): PlacementRow {
  const row = ctx.db.prepare('SELECT id, parent_id, position FROM placements WHERE block_id = ? AND parent_id = ?').get(blockId, parentId) as
    | PlacementRow
    | undefined
  if (row === undefined) throw AppError.notFound(`${blockId} under ${parentId}`)
  return row
}

/**
 * `+ Add property` / `+ Add template content` on a tag page: an empty row at the
 * end of the container, creating the container when the tag has none.
 */
export function addTagSlotRow(ctx: Ctx, tagBlockId: string, kind: TagContainerKind): AddedTagSlotRow {
  if (!isTagBlock(ctx, tagBlockId)) throw AppError.invalidInput('Not a tag.')
  const existing = getTagContainer(ctx, tagBlockId, kind)
  const containerId = existing ?? ensureTagContainer(ctx, tagBlockId, kind, now())
  const containerPlacementId = placementOf(ctx, containerId, tagBlockId).id
  const row: BlockWithPlacement = createBlock(ctx, '', null, containerId, positionAfterLast(ctx.db, containerId))
  return { containerId, containerPlacementId, containerCreated: existing === null, row }
}
