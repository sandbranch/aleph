// An empty property's offers from the links in its node's text (backlog
// #1784, docs/plans/fill-from-links.md): its call to the main process,
// beside the bridge's others in `ipc.ts`, through its one `invoke`.

import type { FieldOffer } from '@aleph/shared'
import { invoke } from './ipc.js'

/** The offers of a node's empty properties: the nodes its text links that each accepts. */
export function fieldOffers(blockId: string): Promise<FieldOffer[]> {
  return invoke<FieldOffer[]>('field_offers', { blockId })
}
