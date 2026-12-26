// What a device holds after it takes another's log (test audit W21). `devices.test.ts` compares the two documents, the
// two indexes and the list counts. Here one device writes, the other takes, and the taker is held to what a load of
// the files it would save builds: the files themselves, the trash file, the kept search words, the filters' tables,
// the Graph's nodes and edges, the pins, the counts and the tag settings (`graphOf`). The writer is held to a load of
// its own files too, since the index of a computer that wrote can differ from its load without any take (the kept
// index's tests hold that); what counts against a take is the difference the taker has and the writer has not.
//
// The semantic index is the one thing left out: it needs the model, and its own tests hold it to a rebuild.
//
// Each crossing is a test of its own (#1962). The first of a case runs the whole case, its writes and crossings, and
// keeps what each crossing left; each test then loads the files of its own crossing and compares. A load of the files
// is most of a crossing's time, so no test's time grows with its scenario's crossings.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { hostTimeZone, present } from '@aleph/shared'
import { DB_FILENAME, openDatabase, openMemoryDatabase } from '../db/index.js'
import { loadFiles } from '../org-sync/load-files.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { graphDiff, graphOf } from '../org-sync/test-support.js'
import { scenarioSteps, type Scenario } from '../../../test-support/scenario-steps.js'
import { exchange, saveDevices, settled, withSavedDevices } from '../../../test-support/devices.js'

// What every case starts from, made once for the file (#1962): a new index, migrated and seeded, which each load a
// check makes is read into, and the two devices, set up and closed. Each case takes its own copy of the pair and each
// check its own copy of the index, so none reads what another wrote. Making these anew for every case and check was
// two thirds of the file's time.
let emptyIndex: Buffer
let pair = ''

beforeAll(async () => {
  const db = openMemoryDatabase()
  emptyIndex = db.serialize()
  db.close()
  pair = mkdtempSync(join(tmpdir(), 'aleph-after-a-take-pair-'))
  await saveDevices(pair)
})

afterAll(() => {
  rmSync(pair, { recursive: true, force: true })
})

/**
 * What a crossing left of a device that wrote or took: the files it would save, its trash file, its clock, and what
 * its index held.
 */
interface Held {
  text: string
  trash: string
  now: number
  graph: ReturnType<typeof graphOf>
}

/** What the index `db` holds at `now`. Reading its graph settles its kept tables, as any read does. */
function held(db: Database, now: number): Held {
  const { text, written } = renderWorkspace(db)
  const trash = renderTrash(db, written).text
  return { text, trash, now, graph: graphOf(db) }
}

/** `held` of a copy of a device's index, taken at its crossing. */
function heldOf({ image, now }: { image: Buffer; now: number }): Held {
  const root = mkdtempSync(join(tmpdir(), 'aleph-after-a-take-'))
  try {
    writeFileSync(join(root, DB_FILENAME), image)
    const db = openDatabase(root)
    try {
      return held(db, now)
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** What a device's index held that a load of the files it would save does not, spelled out; empty when they hold alike. */
function apartFromItsFiles({ text, trash, now, graph }: Held): string {
  const root = mkdtempSync(join(tmpdir(), 'aleph-after-a-take-'))
  try {
    writeFileSync(join(root, DB_FILENAME), emptyIndex)
    const fresh = openDatabase(root)
    try {
      loadFiles(fresh, text, { zone: hostTimeZone(), trash, now })
      const againstLoad = graphDiff(graph, graphOf(fresh))
      return againstLoad
    } finally {
      fresh.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * The lines of the taker's difference that the writer's own difference lacks. The writer's difference is read only
 * when the taker has one: a taker apart from nothing has no line to take off, and the writer's load (a render, a
 * fresh index, a load) is half of a crossing's cost (#1935).
 */
const takeOnly = (taker: string, writer: () => string): string => {
  if (taker === '') return ''
  const known = new Set(writer().split('\n'))
  return taker
    .split('\n')
    .filter((line) => !known.has(line))
    .join('\n')
}

// A device is seeded from the files Aleph saved, as a computer new to the workspace is: the case that starts from a
// row only the writer's own load makes is left out, as devices-cases.test.ts leaves it (W14).
const LEFT_OUT = ['after a value takes children, loses them, and is shared']

// The crossings whose take leaves the taker apart from its files, each with the bug that says why: the case's name,
// the crossing's label and the bug. They fail until it is fixed, and the day it is, vitest reports the test as
// passing, which is the cue to take it off this list.
const TAKE_DRIFTS: ReadonlyArray<readonly [start: string, crossing: string, bug: string]> = []

/** One crossing of a case: its label, what the taker held after it, and a copy of the writer's index. */
interface Crossing {
  label: string
  taker: Held
  // The writer is read only when the taker is apart, so its index is copied and read then.
  writer: { image: Buffer; now: number }
}

/** What a case left: its crossings, and what a write or a crossing threw, where one did. */
interface Case {
  crossings: Crossing[]
  threw: { error: unknown } | null
}

/**
 * A case run on its own pair of devices, written on `from` and taken on `to` at each step it writes. A throw ends the
 * run and is kept, so the crossings before it are still compared.
 */
async function caseRun(run: Scenario['run'], from: 'a' | 'b', to: 'a' | 'b'): Promise<Case> {
  const crossings: Crossing[] = []
  try {
    await withSavedDevices(pair, (a, b) => {
      const by = { a, b }
      run(by[from].ctx, (label) => {
        by[from].clock.now += 60_000
        settled(by[from])
        exchange([a, b])
        const writer = { image: by[from].ctx.db.serialize(), now: by[from].clock.now }
        crossings.push({ label, taker: held(by[to].ctx.db, by[to].clock.now), writer })
      })
    })
  } catch (error) {
    return { crossings, threw: { error } }
  }
  return { crossings, threw: null }
}

for (const { name, run, steps } of scenarioSteps()) {
  if (LEFT_OUT.some((start) => name.startsWith(start))) continue
  for (const [from, to] of [
    ['a', 'b'],
    ['b', 'a'],
  ] as const) {
    describe(`a device after it takes another’s log holds what a load of its files builds: after ${name}, written on ${from} and taken on ${to}`, () => {
      let made: Promise<Case> | undefined
      afterAll(() => {
        made = undefined
      })
      // A case that wrote no step still has its test, which fails.
      for (let i = 0; i < Math.max(steps.length, 1); i++) {
        const step = steps[i] ?? 'none'
        const bug = TAKE_DRIFTS.find(([start, crossing]) => name.startsWith(start) && crossing === step)?.[2]
        const test = bug === undefined ? it : it.fails
        test(`crossing ${i + 1}: ${step}${bug === undefined ? '' : ` (known: ${bug})`}`, async () => {
          const { crossings, threw } = await (made ??= caseRun(run, from, to))
          const crossing = crossings[i]
          if (crossing === undefined && threw !== null) throw threw.error
          expect(
            crossings.map((c) => c.label),
            'the steps the case was read to write',
          ).toEqual(threw === null ? steps : steps.slice(0, crossings.length))
          expect(crossings.length).toBeGreaterThan(0)
          const { label, taker, writer } = present(crossing)
          const apart = takeOnly(apartFromItsFiles(taker), () => apartFromItsFiles(heldOf(writer)))
          if (apart !== '') expect.fail(`after ${label}, the taker holds what a load of its files does not:\n${apart}`)
          // A throw after the last crossing fails that crossing's test.
          if (i === steps.length - 1 && threw !== null) throw threw.error
        })
      }
    })
  }
}
