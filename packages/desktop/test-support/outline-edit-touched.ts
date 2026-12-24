// What a gesture made at the key touches, as `electron/main/services/outline-edit.test.ts`
// compares the window's lists with the main process's read: the rows it names, and
// a row it leaves as the window holds it to.

import type { BlockWithPlacement, OutlineEdit } from '@aleph/shared'

/**
 * A row the edit doesn't touch, as the window holds it to: its counts and
 * clone mark left out, which the Library's filing and the places of the
 * clone rule move elsewhere, with the change set.
 */
export function untouched(row: BlockWithPlacement): unknown {
  const { isClone: _c, placementCount: _p, referenceCount: _r, orphan: _o, ...rest } = row
  return rest.facts === undefined ? rest : { ...rest, facts: { ...rest.facts, places: 0 } }
}

/**
 * An edit's own rows: by placement, the rows it moves, makes, brings back or
 * takes away, a wrapper's and a clone's it makes; by block, the rows whose
 * text, note or box it writes, wherever they show. `moved`: the rows it
 * moves, whose places the Library's filing may change as they go (a
 * stand-in, filed under its new parent), with the change set.
 */
export function touchedBy(edit: OutlineEdit): { placements: Set<string>; blocks: Set<string>; moved: Set<string> } {
  const placements = new Set<string>()
  const blocks = new Set<string>()
  const moved = new Set<string>()
  for (const op of edit.ops) {
    if (op.kind === 'copy') {
      for (const m of op.made) placements.add(m.placementId)
      continue
    }
    if (op.kind === 'text' || op.kind === 'note' || op.kind === 'task') blocks.add(op.blockId)
    else placements.add(op.kind === 'unwrap' ? op.newPlacementId : op.placementId)
    if (op.kind === 'move') moved.add(op.placementId)
  }
  return { placements, blocks, moved }
}
