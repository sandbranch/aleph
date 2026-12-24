// Cloned in lists a node's places in one order, before and after the files
// are read again (backlog #1816): the oldest parent first, whatever order the
// places were made in. `snapshot-relations.test.ts` holds the phone's `places` to it.

import { expect, it } from 'vitest'
import { HOME_BLOCK_ID } from '@aleph/shared'
import { serializeWorkspace } from '../org-sync/sync.js'
import { withIndex } from '../../../test-support/with-index.js'
import type { Ctx } from './context.js'
import { createPlacement } from './placement-edits.js'
import { getBlockReferences } from './references.js'

const id = (n: number) => `f1816000-0000-4000-a000-${String(n).padStart(12, '0')}`
const BOOK = id(1)
// The files hold the newest parent first, and the ids sort another way again.
const NEWEST = id(4)
const OLDEST = id(9)
const MIDDLE = id(6)

const h = (level: number, title: string, at: string, day: string) =>
  `${'*'.repeat(level)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: [2026-10-${day} 12:00]\n:END:\n`

const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001', '01 Thu') +
  h(2, 'Home', HOME_BLOCK_ID, '01 Thu') +
  h(3, 'Atlas', BOOK, '02 Fri') +
  h(3, 'Newest list', NEWEST, '20 Tue') +
  h(3, 'Oldest list', OLDEST, '05 Mon') +
  h(3, 'Middle list', MIDDLE, '12 Mon') +
  h(2, 'Library', '00000000-0000-0000-0000-000000000002', '01 Thu')

const clonedIn = (ctx: Ctx) => getBlockReferences(ctx, BOOK, 50, 0, 50, 0, 50, 0, HOME_BLOCK_ID).clonedIn.map((c) => c.parent.block.id)

it('lists the oldest parent first, before a reload and after it', () => {
  const inOrder = [OLDEST, MIDDLE, NEWEST]
  const file = withIndex(SOURCE, (ctx) => {
    for (const [i, parent] of [MIDDLE, NEWEST, OLDEST].entries()) {
      createPlacement(ctx, BOOK, parent, 'a0')
      ctx.db.prepare('UPDATE placements SET created_at = ? WHERE block_id = ? AND parent_id = ?').run(1_800_000_000_000 + i, BOOK, parent)
    }
    expect(clonedIn(ctx)).toEqual(inOrder)
    return serializeWorkspace(ctx.db)
  })
  withIndex(file, (ctx) => {
    expect(clonedIn(ctx)).toEqual(inOrder)
  })
})
