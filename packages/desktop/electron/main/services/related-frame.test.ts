// What Related reads of a page's subtree, kept by change (backlog #1976,
// `related-frame.ts`). Over the writer's walk, with steps that make a row one
// link and back, trash a row and make rows deep under the pages, each kept
// frame equals a whole read after every write: its levels in their order with
// the place each block was reached by, the blocks under the page, the links
// they hold, and the rows that are one link. Then a page of 25,000 rows: a
// semantic pass after an Enter and a typed word reads the rows the writes
// changed and lists what a whole read lists. Before the frame was kept, each
// pass read the page's whole subtree three times over and climbed from each
// of the 5,000 nearest blocks, its own rows among them: about 100,000 rows a
// pass at this size, 0.4 to 0.5 s of the main process at 100,000 rows.
//
// related.test.ts holds Related's answers with their rules written out, on an
// index with no keeper, where each read is whole: a change to what the whole
// read gives, made alike on both sides, passes the walk here.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { RELATED_CONFIG, type SemanticHit } from '@aleph/shared'
import { DAY, HOME, PROJECT, SOURCE, placementOf, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { drawer } from '../../../test-support/org-headings.js'
import { countedAsync } from '../../../test-support/counted.js'
import { letGo } from '../../../test-support/let-go.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { movePlacement } from './placement-edits.js'
import { getRelated } from './related.js'
import { readFrame, RelatedFrames, type RelatedFrame } from './related-frame.js'
import type { SemanticIndex } from './semantic-search.js'
import { trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'

const DEPTH = RELATED_CONFIG.subtreeMaxDepth

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-related-frame-'))
  db = openDatabase(dir)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A frame as a whole read gives it, its sets and maps in one order, to compare. */
function shape(frame: RelatedFrame): unknown {
  const sorted = (xs: Iterable<string>) => [...xs].sort()
  return {
    levels: frame.levels,
    below: sorted(frame.below),
    links: [...frame.links].sort(([a], [b]) => (a < b ? -1 : 1)),
    linked: [...frame.linked].sort(([a], [b]) => (a < b ? -1 : 1)),
    soleRows: sorted(frame.soleRows),
    soleTargets: sorted(frame.soleTargets),
  }
}

describe("a page's frame, kept by change", () => {
  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
  for (const seed of [0x1976, 0x5eed]) {
    it(`equals a whole read after every write of a ${STEPS}-step walk (seed ${seed.toString(16)})`, async () => {
      loadWorkspace(db, SOURCE)
      const trashHeld = new TrashHeldWatch(db)
      trashHeld.install()
      const frames = new RelatedFrames({ from: 0 })
      const ctx: Ctx = {
        db,
        requestOrgSync: () => {
          trashHeld.settle()
        },
        related: frames,
      }
      const random = seeded(seed)
      const { ops, at, pick, live } = walkOps(ctx, random)
      const pages = [HOME, PROJECT]
      ops.push(
        // A row made one link, which stands for its target, and back.
        () => updateBlock(ctx, pick(live()), `[[id:${pick(live())}][x]]`, null),
        () => updateBlock(ctx, pick(live()), `Back to words ${at.n}`, null),
        // A row trashed, and rows made deep under the pages, past the levels' depth.
        () => {
          trashBlock(ctx, pick(live()))
        },
        () => createBlock(ctx, `Deep ${at.n}`, null, pick(live()), `z${String(at.n).padStart(5, '0')}`),
        () => createBlock(ctx, `Under a page ${at.n}`, null, pick(pages), `y${String(at.n).padStart(5, '0')}`),
        // A row with a row of its own moved under a page from the day, or from a page to the day: its row goes
        // with it, and nothing records the row.
        () => {
          const branch = createBlock(ctx, `Branch ${at.n}`, null, DAY, `b${String(at.n).padStart(5, '0')}`).block.id
          createBlock(ctx, `Leaf ${at.n}`, null, branch, 'a0')
          movePlacement(ctx, placementOf(db, branch, DAY), pick(pages), `x${String(at.n).padStart(5, '0')}`)
        },
        () => {
          const page = pick(pages)
          const branches = db
            .prepare(
              'SELECT p.id FROM placements p WHERE p.parent_id = ? AND EXISTS (SELECT 1 FROM placements c WHERE c.parent_id = p.block_id) ORDER BY p.rowid',
            )
            .pluck()
            .all(page) as string[]
          if (branches.length > 0) movePlacement(ctx, pick(branches), DAY, `w${String(at.n).padStart(5, '0')}`)
        },
      )
      for (const page of pages) frames.read(db, page, DEPTH)
      for (at.n = 0; at.n < STEPS; at.n++) {
        if (at.n % 10 === 0) await letGo()
        try {
          pick(ops)()
        } catch {
          // A refused operation changes nothing, or rolls back what it began.
        }
        for (const page of pages) {
          expect(shape(frames.read(db, page, DEPTH)), `${page} after step ${String(at.n)}`).toEqual(shape(readFrame(db, page, DEPTH)))
        }
      }
      // Most steps were taken by patch: a walk read whole at every step would hold nothing.
      const { whole, patched } = frames.counts()
      expect(patched).toBeGreaterThan(STEPS / 2)
      expect(whole).toBeLessThan(STEPS)
    }, 120_000)
  }
})

const ROWS = 25_000
const rowId = (i: number) => `a1976000-0000-4000-a000-${String(i).padStart(12, '0')}`
const LONG = 'a1976000-0000-4000-b000-000000000001'
const FAR = ['a1976000-0000-4000-c000-000000000001', 'a1976000-0000-4000-c000-000000000002']

/** A long page of rows under Home, a row that links to it, and two rows elsewhere a pass can find near it. */
function longPage(n: number): string {
  const parts = [`* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`]
  parts.push(`*** See [[id:${LONG}][the long page]]\n${drawer(rowId(0))}*** The long page of rows\n${drawer(LONG)}`)
  for (let i = 1; i <= n; i++) parts.push(`**** Row ${String(i)} of the long page, with a few words more\n${drawer(rowId(i))}`)
  parts.push(`** Elsewhere\n${drawer('a1976000-0000-4000-c000-000000000000')}`)
  parts.push(`*** Notes on keeping long lists of rows in order\n${drawer(FAR[0] ?? '')}`)
  parts.push(`*** A page of rows that grew past what anyone reads\n${drawer(FAR[1] ?? '')}`)
  return parts.join('')
}

/** A semantic index whose nearest blocks are the page's own rows, as a long page's are, with the two rows elsewhere among them. */
function nearestAreRows(): SemanticIndex {
  return {
    search: async () => [],
    pool: async () => [],
    related: async (_page, _levels, _decay, limit) => {
      const hits: SemanticHit[] = []
      for (let i = 1; i <= Math.min(limit, ROWS); i++) hits.push({ blockId: rowId(i), score: 0.99 - i * 1e-6 })
      hits.splice(10, 0, { blockId: FAR[0] ?? '', score: 0.99 - 10 * 1e-6 })
      hits.splice(400, 0, { blockId: FAR[1] ?? '', score: 0.99 - 400 * 1e-6 })
      return hits
    },
    similarity: async () => new Float32Array(),
    status: async () => ({ model: 'fake', indexed: 20, total: 20, indexing: false, error: null }),
    changed: () => {},
    saved: () => {},
    reopened: () => {},
    stop: () => {},
  }
}

describe('Related on a page of 25,000 rows', () => {
  it('reads the rows the writes changed at a pass after the first, and lists what a whole read lists', async () => {
    loadWorkspace(db, longPage(ROWS))
    const semantic = nearestAreRows()
    const frames = new RelatedFrames()
    const ctx: Ctx = { db, requestOrgSync: () => {}, semantic, related: frames }
    const whole: Ctx = { db, requestOrgSync: () => {}, semantic }
    const first = await getRelated(ctx, LONG)
    expect(first.entries.map((e) => e.block.id)).toEqual(FAR)
    // An Enter at the end of the third row, and a word typed into the row it made.
    const made = createBlock(ctx, '', null, LONG, '', {
      after: db.prepare('SELECT position FROM placements WHERE block_id = ?').pluck().get(rowId(3)) as string,
    }).block.id
    updateBlock(ctx, made, 'xyz', null)
    const pass = await countedAsync(db, () => getRelated(ctx, LONG))
    // A whole read takes about 100,000 rows here (75,000 of them the subtree's, three times over), and as many
    // statements; a pass by change reads the two rows' facts, the page's own neighbours and what it lists.
    expect(pass.rows, `rows read by a pass after the first:\n${pass.sources.slice(0, 20).join('\n')}`).toBeLessThan(200)
    expect(pass.runs).toBeLessThan(200)
    expect(frames.counts().whole).toBe(1)
    expect(frames.counts().patched).toBeGreaterThan(0)
    expect(pass.result).toEqual(await getRelated(whole, LONG))
  }, 120_000)
})
