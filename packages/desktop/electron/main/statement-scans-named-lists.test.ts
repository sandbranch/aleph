// U4, drift 5: every list on screen names itself in its read (`within`),
// and the main process decides its filter from the view it reads already.
// So a list with no filter runs the same statements, named or bare. Kept
// apart from `statement-scans.test.ts`, which is at its length's limit.

import { describe, expect, it } from 'vitest'
import { countedAsync } from '../../test-support/counted.js'
import { withIndex } from '../../test-support/with-index.js'
import { HOME, PROJECT, SOURCE, STEP } from '../../test-support/writer-workspace.js'
import type { Ctx } from './services/context.js'
import { ListFilters } from './services/list-filter.js'
import { ListKeeper } from './services/list-kept.js'
import { readListWindows } from './services/list-window.js'

describe('a list that names itself in its read', () => {
  it('runs no statement more than one that names none, while it has no filter', () =>
    withIndex(SOURCE, async (ctx) => {
      const session: Ctx = { ...ctx, lists: new ListKeeper({ from: 0 }), filters: new ListFilters() }
      const count = async (named: boolean): Promise<number> => {
        const { runs } = await countedAsync(ctx.db, () =>
          readListWindows(
            session,
            [HOME, PROJECT, STEP].map((parentId) => ({ parentId, at: { index: 0 }, count: 50, ...(named ? { within: parentId } : {}) })),
          ),
        )
        return runs
      }
      // Once unmeasured, so both counts read a warm session.
      await count(false)
      const bare = await count(false)
      expect(bare).toBeGreaterThan(0)
      expect(await count(true)).toBe(bare)
    }))
})
