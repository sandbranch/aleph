// The walk apart of two devices (devices.test.ts, "write apart and take each
// other's"): each writes a few steps of its own walk, every other round both
// make a crossing from the state they share, then each takes the other's until
// neither writes. It runs with every random source seeded from its seed and
// the clock pinned (`seeded-sources.ts`, backlog #61), so a seed makes the
// same moves at every run (devices-repeat.test.ts).

import { expect } from 'vitest'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, present } from '@aleph/shared'
import type { Ctx } from '../electron/main/services/context.js'
import { updateBlock } from '../electron/main/services/block-edits.js'
import { movePlacement } from '../electron/main/services/placement-edits.js'
import { positionAfterLast } from '../electron/main/services/positions.js'
import { differences, documentState, indexState, layoutOps } from '../electron/main/document/test-support.js'
import { loadsAsSaved, settled, withDevices, type Device } from './devices.js'
import { actAs, withSeededSources } from './seeded-sources.js'
import { placementOf, seeded, walkOps } from './writer-workspace.js'

/** Steps each device writes apart before they take each other's. */
export const APART = 5

/** The same parents in the order they were placed: what a seeded pick chooses from, since ids order by random bits. */
export const parentsMade = (d: Device, id: string): string[] =>
  d.ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id != ? ORDER BY rowid').pluck().all(id, LIBRARY_BLOCK_ID) as string[]

/** The blocks that stand under themselves: none reaches a root, and the files would never end. */
export function cycles(db: Ctx['db']): string[] {
  return db
    .prepare(
      `WITH RECURSIVE up(start, id) AS (
         SELECT block_id, parent_id FROM placements WHERE parent_id IS NOT NULL
         UNION SELECT up.start, p.parent_id FROM up JOIN placements p ON p.block_id = up.id WHERE p.parent_id IS NOT NULL)
       SELECT DISTINCT start FROM up WHERE start = id ORDER BY start`,
    )
    .pluck()
    .all() as string[]
}

/** The stream a device of the pair draws from in a seeded walk: its name. */
const nameOf = (both: readonly Device[], d: Device): string => (d === both[0] ? 'a' : 'b')

/** Each takes the other's, and what that writes back, until neither writes (four passes at most). */
export function takeEachOther(both: readonly Device[]): void {
  for (let pass = 0; pass < 4; pass++) {
    let wrote = false
    for (const d of both) {
      actAs(nameOf(both, d))
      d.doc.take()
      d.doc.settle()
      d.doc.saved()
    }
    for (const d of both) {
      actAs(nameOf(both, d))
      if (d.doc.take() !== null) wrote = true
    }
    for (const d of both) {
      actAs(nameOf(both, d))
      d.doc.settle()
    }
    if (!wrote) break
  }
}

/** After a round: each document reads as its own index, the two documents and the two indexes read alike, and no row stands under itself. */
export function roundHolds(a: Device, b: Device, label: string): void {
  for (const d of [a, b]) expect(differences(documentState(d.doc.store), indexState(d.ctx.db)), `${label}, ${d === a ? 'a' : 'b'}'s own`).toEqual([])
  expect(differences(documentState(b.doc.store), documentState(a.doc.store)), label).toEqual([])
  expect(differences(indexState(b.ctx.db), indexState(a.ctx.db)), label).toEqual([])
  expect(cycles(a.ctx.db), label).toEqual([])
}

/**
 * A crossing made on purpose from a state both devices share: one row moved
 * two ways, the same row moved under one parent on both, one row's text
 * edited on both, or two rows each put under the other. A move the app would
 * refuse (a row under its own) is refused here too.
 */
function crossing(a: Device, b: Device, live: () => string[], random: () => number): void {
  const pick = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(random() * xs.length)]
  const tryMove = (d: Device, id: string, from: string, to: string) => {
    actAs(nameOf([a, b], d))
    d.clock.now += Math.floor(random() * 3) * 60_000
    try {
      movePlacement(d.ctx, placementOf(d.ctx.db, id, from), to, positionAfterLast(d.ctx.db, to))
    } catch {
      // Refused.
    }
    settled(d)
  }
  const rows = live()
  const x = pick(rows)
  const from = x === undefined ? undefined : pick(parentsMade(a, x))
  if (x === undefined || from === undefined) return
  const kind = random()
  if (kind < 0.3) {
    tryMove(a, x, from, present(pick([HOME_BLOCK_ID, ...rows])))
    tryMove(b, x, from, present(pick([HOME_BLOCK_ID, ...rows])))
  } else if (kind < 0.45) {
    const to = present(pick([HOME_BLOCK_ID, ...rows]))
    tryMove(a, x, from, to)
    tryMove(b, x, from, to)
  } else if (kind < 0.7) {
    for (const d of [a, b]) {
      actAs(nameOf([a, b], d))
      updateBlock(d.ctx, x, `Crossed on ${d === a ? 'a' : 'b'} ${Math.floor(random() * 1000)}`, null)
      settled(d)
    }
  } else {
    const y = present(pick(rows))
    const yFrom = pick(parentsMade(a, y))
    if (y === x || yFrom === undefined) return
    tryMove(a, x, from, y)
    tryMove(b, y, yFrom, x)
  }
}

export interface WalkApart {
  /** The steps each device walks, in rounds of `APART`. */
  steps: number
  /**
   * Whether the walk holds what it checks: each document reads as its own
   * index before the takes, and the round's end (`roundHolds`, and with
   * `load`, a load of the writer's files). Off, it only walks.
   */
  holds: boolean
  /** Whether each round loads the writer's saved files and holds the load to its index. */
  load: boolean
  /** Called at each round's end, after its checks. */
  after?: (round: number, a: Device, b: Device) => void
}

/** The walk apart of seed `seed`, the first device writing the files. Returns the rounds it walked. */
export async function walkApart(seed: number, { steps, holds, load, after }: WalkApart): Promise<number> {
  let rounds = 0
  await withSeededSources(seed, () =>
    withDevices(
      async (a, b) => {
        const walks = [walkOps(a.ctx, seeded(0xa5a + seed), { calendar: false }), walkOps(b.ctx, seeded(0xb5b + seed), { calendar: false })]
        for (const [i, d] of [a, b].entries()) present(walks[i]).ops.push(...layoutOps(d.ctx, present(walks[i])))
        const crossings = seeded(0xc55 + seed)
        const both = [a, b]
        for (let round = 0; round * APART < steps; round++) {
          await new Promise((resolve) => setImmediate(resolve))
          // Every other round, a crossing from the state they share.
          if (round % 2 === 0) crossing(a, b, present(walks[0]).live, crossings)
          // Each writes apart.
          for (const [i, d] of both.entries()) {
            actAs(nameOf(both, d))
            const { ops, at, pick } = present(walks[i])
            for (let k = 0; k < APART; k++, at.n++) {
              try {
                pick(ops)()
              } catch {
                // Refused.
              }
              d.doc.changed()
              d.doc.settle()
            }
            // Each holds its own document: what a take wrote under the translator reads as the index does.
            if (holds) expect(differences(documentState(d.doc.store), indexState(d.ctx.db)), `round ${round}, ${nameOf(both, d)}'s own`).toEqual([])
            d.doc.saved()
          }
          // Then each takes the other's, and what that writes back, until neither writes.
          takeEachOther(both)
          const label = `round ${round}`
          if (holds) roundHolds(a, b, label)
          // The files the writer saves load back as its index (EA13d's probe).
          // The load's own ids come from a stream of its own, so the walks draw alike with it or without it.
          actAs('load')
          if (holds && load) expect(loadsAsSaved(a.ctx.db), `${label}, a load of a's files`).toEqual([])
          after?.(round, a, b)
          rounds++
        }
      },
      [true, false],
    ),
  )
  return rounds
}
