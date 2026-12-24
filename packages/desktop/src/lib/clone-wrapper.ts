// The wrapper a clone becomes under a Tab, made in the window (P4,
// docs/plans/p4-instant-row-move.md): the main process's own rule
// (`reifyPlacementToWrapper`), with the helpers it uses, so the window's
// wrapper is the one the main process would make.

import { CODE_KIND, labelOf, newBlockId, formatOrgLink, type BlockWithPlacement, type WrapperMade, now } from '@aleph/shared'
import { flattenOrgLabel, parseSolePlacementHeading } from '@aleph/org'

/**
 * The wrapper a clone becomes under a Tab (the clone rule), as
 * `reifyPlacementToWrapper` makes it: a new block whose text is one link to
 * the node, labelled with its text flattened (a code block's title), with an
 * id and a time made here. A node that is one link already is a wrapper as
 * it is: `'as-is'`.
 */
export function wrapperFor(clone: BlockWithPlacement): WrapperMade | 'as-is' {
  if (clone.block.kind !== CODE_KIND && clone.block.content !== '' && parseSolePlacementHeading(clone.block.content) !== null) return 'as-is'
  const label = labelOf(clone.block.content, clone.block.kind, flattenOrgLabel)
  const at = now()
  return { id: newBlockId(at), content: formatOrgLink(clone.block.id, label), at }
}
