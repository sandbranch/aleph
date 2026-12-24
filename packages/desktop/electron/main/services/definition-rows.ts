// A row Aleph writes under a property's definition for the user to fill: the
// Nodes search (./node-sources.ts) and the formula of a property set by one
// (./field-formula.ts). Each is a block of its kind, placed last among the
// definition's children.

import type { BlockKind, BlockWithPlacement } from '@aleph/shared'
import { newBlockId, now as clockNow } from '@aleph/shared'
import { randomUUID } from 'node:crypto'
import { type Ctx } from './context.js'
import { positionAfterLast } from './positions.js'

/** A new block of `kind` holding `content`, placed last under the definition `defId`. */
export function writeDefinitionRow(ctx: Ctx, defId: string, content: string, kind: BlockKind): BlockWithPlacement {
  const { db } = ctx
  const now = clockNow()
  const id = newBlockId(now)
  const placementId = randomUUID()
  const position = positionAfterLast(db, defId)
  db.prepare('INSERT INTO blocks (id, content, type, kind, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)').run(id, content, kind, now, now)
  db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(placementId, id, defId, position, now)
  ctx.requestOrgSync()
  return {
    block: { id, content, type: null, kind, createdAt: now, updatedAt: now },
    placement: { id: placementId, blockId: id, parentId: defId, position, createdAt: now },
    placementCount: 1,
    propValueRefCount: 0,
    referenceCount: 1,
    tags: [],
    ancestors: [],
  }
}
