// A place asked for at a list's end (`LAST_POSITION`, a row dropped on a
// tab, docs/plans/drag-to-a-tab.md): the main process chooses the key after
// every row the parent holds, so the caller reads no list.

import { describe, expect, it } from 'vitest'
import { LAST_POSITION, present } from '@aleph/shared'
import { createPlacement, movePlacement } from './placement-edits.js'
import { withIndex } from '../../../test-support/with-index.js'
import { drawer } from '../../../test-support/org-headings.js'

const HOME = '00000000-0000-0000-0000-000000000008'
const A = 'e1400000-0000-4000-a000-000000000001'
const B = 'e1400000-0000-4000-a000-000000000002'
const PAGE = 'e1400000-0000-4000-a000-000000000003'
const HELD = 'e1400000-0000-4000-a000-000000000004'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer(HOME)}*** A
${drawer(A)}*** B
${drawer(B)}*** Page
${drawer(PAGE)}**** Held
${drawer(HELD)}`

type Ctx = Parameters<typeof movePlacement>[0]
const under = (ctx: Ctx, parentId: string) => ctx.db.prepare('SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position').pluck().all(parentId)
const placementOf = (ctx: Ctx, blockId: string) =>
  present(ctx.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, HOME)) as string

describe('a place asked for at a list’s end', () => {
  it('moves a row to the end of another node', () => {
    withIndex(SOURCE, (ctx) => {
      const moved = movePlacement(ctx, placementOf(ctx, A), PAGE, LAST_POSITION)
      expect(moved.position).not.toBe(LAST_POSITION)
      expect(under(ctx, PAGE)).toEqual([HELD, A])
      expect(under(ctx, HOME)).toEqual([B, PAGE])
    })
  })

  it('moves a row to the end of its own node', () => {
    withIndex(SOURCE, (ctx) => {
      movePlacement(ctx, placementOf(ctx, A), HOME, LAST_POSITION)
      expect(under(ctx, HOME)).toEqual([B, PAGE, A])
    })
  })

  it('places a node at the end of another', () => {
    withIndex(SOURCE, (ctx) => {
      const placed = createPlacement(ctx, B, PAGE, LAST_POSITION)
      expect(placed.position).not.toBe(LAST_POSITION)
      expect(under(ctx, PAGE)).toEqual([HELD, B])
    })
  })
})
