// Two runs of a seed of each walk of devices.test.ts end alike (backlog #61
// for the walk apart, #2075 for the others): each device's index, row for row
// with every id, its document and the files it saves read the same at the end
// of every round. The walks seed every random source the app draws from and
// pin the clock (`test-support/seeded-sources.ts`), so a failing seed of a
// walk fails the same way at every run, and can be traced.

import { describe, expect, it } from 'vitest'
import type { Database } from 'better-sqlite3'
import { renderWorkspace } from '../org-sync/sync.js'
import type { BucketStore } from './store.js'
import { documentState } from './test-support.js'
import type { Device } from '../../../test-support/devices.js'
import { walkApart } from '../../../test-support/walk-apart.js'
import { JOIN_CASES, walkJoin, walkLanded, walkTakes, walkWhileLanding, type AfterRound } from '../../../test-support/device-walks.js'

/** Every table of the index, each row as JSON with its blobs in hex, the rows sorted. */
function tables(db: Database): string[] {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[]
  return names.flatMap((name) => {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>
    const json = rows.map((row) => JSON.stringify(row, (_, v: unknown) => (Buffer.isBuffer(v) ? v.toString('hex') : v)))
    return json.sort().map((line) => `${name} ${line}`)
  })
}

/** What a device holds at a round's end: its index's rows, its document and the files it saves. */
function dump(d: Device): string[] {
  const store: BucketStore = d.doc.store
  return [
    ...tables(d.ctx.db),
    `document ${JSON.stringify(documentState(store))}`,
    ...renderWorkspace(d.ctx.db)
      .text.split('\n')
      .map((l) => `file ${l}`),
  ]
}

/** Each round's dumps, the devices' in order (a, b, then c), from one run of a walk. */
async function run(walk: (after: AfterRound) => Promise<unknown>): Promise<string[][]> {
  const rounds: string[][] = []
  await walk((label, devices) => rounds.push([`at ${label}`, ...devices.flatMap((d, i) => dump(d).map((l) => `${'abc'.charAt(i)} ${l}`))]))
  return rounds
}

/** Where two runs of `walk` part: the first round they end otherwise, with a few lines of each; none when they end alike. */
async function runsApart(walk: (after: AfterRound) => Promise<unknown>): Promise<string[]> {
  const one = await run(walk)
  const two = await run(walk)
  const first = one.findIndex((round, i) => apart(round, two[i] ?? []).length > 0)
  if (first !== -1) return [`round ${first}`, ...apart(one[first] ?? [], two[first] ?? [])]
  return two.length === one.length ? [] : [`${one.length} rounds, then ${two.length}`]
}

/** The lines one round's dump holds and the other's doesn't, a few of each. */
function apart(one: readonly string[], two: readonly string[]): string[] {
  const inTwo = new Set(two)
  const inOne = new Set(one)
  return [
    ...one
      .filter((l) => !inTwo.has(l))
      .slice(0, 5)
      .map((l) => `- ${l}`),
    ...two
      .filter((l) => !inOne.has(l))
      .slice(0, 5)
      .map((l) => `+ ${l}`),
  ]
}

// Longer, more seeds: `REPEAT_SEEDS=6 REPEAT_STEPS=300` (about a minute).
const SEEDS = Number(process.env['REPEAT_SEEDS'] ?? 3)
const STEPS = Number(process.env['REPEAT_STEPS'] ?? 60)
const SEED_LIST = Array.from({ length: SEEDS }, (_, i) => i)

describe('the walk apart, run twice (backlog #61)', () => {
  it.each(SEED_LIST)(
    'ends every round alike at each run of a seed (seed %i)',
    async (seed) => {
      expect(
        await runsApart((after) =>
          walkApart(seed, {
            steps: STEPS,
            holds: false,
            load: false,
            after: (round, a, b) => {
              after(`round ${round}`, [a, b])
            },
          }),
        ),
      ).toEqual([])
    },
    300_000,
  )
})

describe('the other walks of devices.test.ts, run twice (backlog #2075)', () => {
  it.each(SEED_LIST)(
    "another device's writes taken from its log end every take alike at each run of a seed (seed %i)",
    async (seed) => {
      expect(await runsApart((after) => walkTakes(seed, { steps: STEPS, holds: false, after }))).toEqual([])
    },
    300_000,
  )

  it.each(JOIN_CASES.flatMap(([files]) => SEED_LIST.map((seed) => [files, seed] as const)))(
    'a computer new to the workspace ends every round and the join alike at each run of a seed: files %s (seed %i)',
    async (files, seed) => {
      expect(await runsApart((after) => walkJoin(seed, files, { holds: false, load: false, after }))).toEqual([])
    },
    300_000,
  )

  it.each(SEED_LIST)(
    'a walk landed through the record path ends alike at each run of a seed (seed %i)',
    async (seed) => {
      expect(await runsApart((after) => walkLanded(seed, { holds: false, after }))).toEqual([])
    },
    300_000,
  )

  it.each(
    SEED_LIST.flatMap((seed) => [
      { seed, writes: [true, false] as const },
      { seed, writes: [false, true] as const },
    ]),
  )(
    'a walk on both, one writing while its takes land, ends every round alike at each run of a seed (seed $seed, writers $writes)',
    async ({ seed, writes }) => {
      expect(await runsApart((after) => walkWhileLanding(seed, writes, { steps: STEPS, holds: false, after }))).toEqual([])
    },
    300_000,
  )
})
