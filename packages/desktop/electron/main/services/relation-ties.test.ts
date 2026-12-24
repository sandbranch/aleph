// Rows edited in the same moment keep one order in a page's lists, the
// phone's too (backlog #1820): the newer node first, by its id, a UUIDv7
// holding its making's time. Mentioned in, Unlinked mentions and Tagged with
// this once broke a tie by a placement's id, which the load makes at random
// and the phone never sees, or by the block's rowid, the file's order.
//
// The three rows here share one time, and the file holds them in the order
// B, A, C, their ids rising from A to C: each list reads C, B, A.

import { describe, expect, it, vi } from 'vitest'
import { readMentionsWindows } from './references.js'
import { readTaggedWindow } from './tagged-window.js'
import { getUnlinkedMentions } from './unlinked-mentions.js'
import { withIndex } from '../../../test-support/with-index.js'

// The placements' ids drawn in the file's order, so the old rule's order is the file's and the test fails on it.
const drawn = vi.hoisted(() => ({ n: 0 }))
vi.mock('node:crypto', async (original) =>
  (await import('../../../test-support/twin-writes.js')).withDrawnIds(await original<typeof import('node:crypto')>(), drawn),
)

const STAMP = '[2026-09-29 Tue 10:00]'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`

const KITE = 'ab000000-0000-4000-a000-000000000001'
const A = 'ab000000-0000-4000-a000-00000000000a'
const B = 'ab000000-0000-4000-a000-00000000000b'
const C = 'ab000000-0000-4000-a000-00000000000c'
const ROW = (title: string, id: string) => `*** ${title}  :errand:\n${drawer(id)}`

const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Library\n${drawer('00000000-0000-0000-0000-000000000002')}` +
  `*** Kite\n${drawer(KITE)}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  ROW(`Fly the [[id:${KITE}][Kite]] on the beach`, B) +
  ROW(`Mend the [[id:${KITE}][Kite]] string`, A) +
  ROW(`Buy a [[id:${KITE}][Kite]] for the park`, C) +
  `*** The kite shop opens at ten\n${drawer('ab000000-0000-4000-a000-000000000002')}` +
  `*** A kite in the window\n${drawer('ab000000-0000-4000-a000-000000000003')}` +
  `*** Kite festival on Sunday\n${drawer('ab000000-0000-4000-a000-000000000004')}` +
  `** Tags\n${drawer('00000000-0000-0000-0000-000000000004')}` +
  `*** errand\n${drawer('ab000000-0000-4000-a000-000000000005')}`

describe('rows that tie on their last edit', () => {
  it('list the newer node first in Mentioned in, Unlinked mentions and Tagged with this', () => {
    drawn.n = 0
    withIndex(SOURCE, (ctx) => {
      const [mentions] = readMentionsWindows(ctx, KITE, [[0, 10]])
      expect(mentions?.rows.map((r) => r.block.id)).toEqual([C, B, A])
      expect(getUnlinkedMentions(ctx, KITE, 10, 0).entries.map((e) => e.block.id)).toEqual([
        'ab000000-0000-4000-a000-000000000004',
        'ab000000-0000-4000-a000-000000000003',
        'ab000000-0000-4000-a000-000000000002',
      ])
      expect(readTaggedWindow(ctx, 'errand', 0, 10).rows.map((r) => r.block.id)).toEqual([C, B, A])
    })
  })
})
