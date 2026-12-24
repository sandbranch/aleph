// An invented Cards list for the phone's snapshot fixture (backlog #1773):
// "Garden reading", three cards laid out with their pictures shown whole.
// The first two have covers, and the first and the last a rating, which the
// cards show as each card's own first fields; the first a second field too. The fixture's test
// (`snapshot.test.ts`) makes it in its workspace, so the fixture it writes
// again keeps a Cards list for the phone's tests to decode.

import { NO_VIEW, present, type SnapshotCards } from '@aleph/shared'
import { createBlock } from '../electron/main/services/block-edits.js'
import { addPropertyValue, getEmptyField } from '../electron/main/services/block-properties.js'
import type { Ctx } from '../electron/main/services/context.js'
import { setNodeCover } from '../electron/main/services/node-looks.js'
import { setBlockView } from '../electron/main/services/views.js'

export const GARDEN = 'f3000000-0000-4000-a000-000000000001'
const PEAR = 'f3000000-0000-4000-a000-000000000002'
const GREENHOUSE = 'f3000000-0000-4000-a000-000000000003'
const COMPOST = 'f3000000-0000-4000-a000-000000000004'

/** The list under `parent` at `position`, its cards rated in the field `rating`, a Number, the first named in `about` too. */
export function gardenReading(ctx: Ctx, parent: string, position: string, rating: string, about: string): void {
  createBlock(ctx, 'Garden reading', null, parent, position, { id: GARDEN })
  createBlock(ctx, 'Pruning a pear tree', null, GARDEN, 'a0', { id: PEAR })
  createBlock(ctx, 'Building a greenhouse', null, GARDEN, 'a1', { id: GREENHOUSE })
  createBlock(ctx, 'Composting in winter', null, GARDEN, 'a2', { id: COMPOST })
  setNodeCover(ctx, PEAR, 'assets/pear-tree.jpg')
  setNodeCover(ctx, GREENHOUSE, 'assets/greenhouse.png')
  addPropertyValue(ctx, present(getEmptyField(ctx, PEAR, rating)), '4', null)
  addPropertyValue(ctx, present(getEmptyField(ctx, PEAR, about)), 'the pear book', null)
  addPropertyValue(ctx, present(getEmptyField(ctx, COMPOST, rating)), '2', null)
  setBlockView(ctx, GARDEN, { ...NO_VIEW, layout: 'cards', cardPicture: { source: 'cover', propertyId: null, fit: true } })
}

/** The cards the snapshot carries for the list. */
export const gardenCards = (rating: string, about: string): SnapshotCards => ({
  fit: true,
  pictures: { [PEAR]: 'assets/pear-tree.jpg', [GREENHOUSE]: 'assets/greenhouse.png' },
  fields: { [PEAR]: [rating, about], [COMPOST]: [rating] },
})
