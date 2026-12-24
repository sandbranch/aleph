import type { BlockProperty, FieldAddress, FieldOfferNode } from '@aleph/shared'
import { historyStore } from './history/index.js'
import { localDataService } from './local-data-service.js'

// An empty property filled from the links in its node's text (backlog
// #1784, docs/plans/fill-from-links.md): a value for each node, as a pick by
// hand writes it, in one undo step however many there are. The links stay
// in the text.

/** Fill `field` with `nodes`, in their order, as one undo step. */
export async function fillFromLinks(field: BlockProperty, nodes: readonly FieldOfferNode[]): Promise<void> {
  const address: FieldAddress = { id: field.id, blockId: field.blockId, propertyId: field.propertyId }
  await historyStore.batch(
    'fill-from-links',
    async () => {
      for (const node of nodes) await localDataService.addPropertyValue(address, node.label, node.id)
    },
    field.blockId,
  )
}
