// A mention into a field value (FD1, docs/plans/fields.md): a pill in a
// row's text names a node, and the row's fields that accept that node are
// offered on the pill's menu. Aleph guesses nothing: the menu only lists.
// What a field accepts is `nodesTaken`'s test, the one the offers of an
// empty field use (backlog #1784, ./field-offers.ts).

import type { Ctx } from './context.js'
import { getBlockProperties } from './block-properties.js'
import { nodesTaken } from './nodes-taken.js'

/**
 * The definitions of `holderId`'s fields that accept `nodeId` as a value
 * and don't hold it yet: a field whose values are nodes with no source, or
 * whose source finds the node; a field with fixed options, one of them the node.
 * A field a variable or a formula sets is left out, as the empty-field offers leave it.
 */
export async function fieldsTakingNode(ctx: Ctx, holderId: string, nodeId: string): Promise<string[]> {
  const out: string[] = []
  for (const field of getBlockProperties(ctx, holderId)) {
    const defId = field.propertyId
    if (defId === null || field.hidden === true || field.propertySetBy !== null) continue
    if (field.values.some((v) => v.refBlockId === nodeId)) continue
    if ((await nodesTaken(ctx, field, [nodeId], 'run'))?.has(nodeId) === true) out.push(defId)
  }
  return out
}
