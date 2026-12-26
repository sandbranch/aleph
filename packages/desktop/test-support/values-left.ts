// The gestures that take a node out of the field that held it (backlog
// #2016), for the tests that follow where the node lands: `values-left.test.ts`
// across sessions, and `devices-values-left.test.ts` across two computers.
// Each makes its node as a field's cell makes one, with no text and no place.

import { generateKeyBetween } from '@aleph/shared'
import type { Ctx } from '../electron/main/services/context.js'
import { addPropertyValue } from '../electron/main/services/block-properties.js'
import { createBlock, updateBlock } from '../electron/main/services/block-edits.js'
import { hideBlockField, rebindValue, removeValue } from '../electron/main/services/value-removal.js'

/** Where a gesture acts: the row whose field it changes, the field's definition, and a node a pick takes. */
export interface ValueAt {
  row: string
  field: string
  picked: string
}

/** A gesture: what it does, whether the Trash keeps its node, and the run, which answers the node. */
export interface ValueGesture {
  what: string
  trashed: boolean
  run: (ctx: Ctx, at: ValueAt) => string
}

/** A node made as a field's cell makes one: no text, no place. */
function madeNode(ctx: Ctx): string {
  return createBlock(ctx, '', null, null, generateKeyBetween(null, null)).block.id
}

/** A value of the row's field naming `node`, as the + row adds it. */
function valueOf(ctx: Ctx, at: ValueAt, node: string): string {
  return addPropertyValue(ctx, { id: `field-${at.row}`, blockId: at.row, propertyId: at.field }, '', node).id
}

/** A value whose node holds `text`, as the cell leaves it once typed in. */
function typed(ctx: Ctx, at: ValueAt, text: string): { node: string; value: string } {
  const node = madeNode(ctx)
  const value = valueOf(ctx, at, node)
  updateBlock(ctx, node, text, null)
  return { node, value }
}

export const VALUE_GESTURES: readonly ValueGesture[] = [
  {
    what: 'a value made on the + row and left empty',
    trashed: false,
    run: (ctx, at) => {
      const node = madeNode(ctx)
      removeValue(ctx, valueOf(ctx, at, node), true)
      return node
    },
  },
  {
    what: 'a value typed, then taken out of its field by an undo',
    trashed: false,
    run: (ctx, at) => {
      const { node, value } = typed(ctx, at, 'Buy oat milk')
      removeValue(ctx, value, false)
      return node
    },
  },
  { what: 'an empty node made for a pick to land on, and never picked', trashed: false, run: (ctx) => madeNode(ctx) },
  {
    what: 'an empty value whose field is hidden with ×',
    trashed: false,
    run: (ctx, at) => {
      const node = madeNode(ctx)
      valueOf(ctx, at, node)
      hideBlockField(ctx, at.row, at.field)
      return node
    },
  },
  {
    what: 'a value replaced by a pick, its cell entered empty',
    trashed: false,
    run: (ctx, at) => {
      const node = madeNode(ctx)
      rebindValue(ctx, valueOf(ctx, at, node), at.picked, 'Ana', false, { entered: '' })
      return node
    },
  },
  {
    what: 'a value replaced by a pick, with the letters typed to find it',
    trashed: false,
    run: (ctx, at) => {
      const { node, value } = typed(ctx, at, 'An')
      rebindValue(ctx, value, at.picked, 'Ana', false)
      return node
    },
  },
  {
    what: 'a value typed and removed by the user',
    trashed: true,
    run: (ctx, at) => {
      const { node, value } = typed(ctx, at, 'Call the plumber')
      removeValue(ctx, value, true)
      return node
    },
  },
]
