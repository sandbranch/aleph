// Which formulas of a cycle show `#REF!` (`formula-cycles.ts`): every one of
// them, whichever was worked out first (backlog #1707). A cycle whose members
// read past an error (IFERROR, COUNT, COUNTA) once held a value on
// one that the keeper reached after another was already found in the cycle, so
// a keeper that had been running and one opened fresh disagreed. The walk
// writes formulas reading each other at random, most past an error, two or
// three in a change set, and holds each kept value to a keeper built from
// scratch and to the graph the formulas' links draw: a formula in a ring
// shows `#REF!`, whatever it does with the errors it reads.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { FORMULA_ERRORS, FORMULA_KIND, present, type KeptFormula } from '@aleph/shared'
import { INVOICE, INVOICES, TOTAL, TOTAL_FORMULA } from '../../../test-support/invoice-workspace.js'
import { HOME, SOURCE, seeded, storedFormula } from '../../../test-support/writer-workspace.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { FormulaKeeper } from './formula-kept.js'
import { setBlockKind } from './search.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-cycles-'))
  db = openDatabase(dir)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const CYCLE: KeptFormula = { value: FORMULA_ERRORS.cycle }
const link = (id: string) => `[[id:${id}][x]]`

/** The index of `source` with a keeper beside it, the rows made under Home. */
function session(source = SOURCE) {
  loadWorkspace(db, source)
  const changes = new ChangeSets(db)
  changes.install()
  const keeper = new FormulaKeeper()
  const ctx: Ctx = { db, requestOrgSync: () => {}, formulas: keeper }
  let made = 0
  const row = (text: string) => createBlock(ctx, text, null, HOME, `z${String(++made).padStart(3, '0')}`).block.id
  const formula = (typed: string) => {
    const id = row('')
    setBlockKind(ctx, id, FORMULA_KIND)
    updateBlock(ctx, id, storedFormula(typed), null)
    return id
  }
  const step = () => {
    const body = changes.drain()
    if (body !== null) keeper.take(ctx, { ...body, results: [] })
  }
  return { ctx, keeper, row, formula, step }
}

/** The named formulas' values as a keeper opened now works them out. */
async function fresh(ids: readonly string[]): Promise<Array<KeptFormula | undefined>> {
  const keeper = new FormulaKeeper()
  keeper.open({ db, requestOrgSync: () => {} })
  await keeper.settled()
  return ids.map((id) => keeper.fact(id))
}

describe('a cycle of three formulas or more', () => {
  it('shows #REF! on a formula reading past an error that is reached after another of the cycle was found in it', async () => {
    const { ctx, keeper, row, formula, step } = session()
    const [w, m] = [row('2'), row('5')]
    const y = formula(`=${link(m)}`)
    const x = formula(`=IFERROR(${link(y)};0)`)
    const z = formula(`=${link(w)}*0+IFERROR(${link(y)};0)+${link(x)}`)
    step()
    keeper.open(ctx)
    await keeper.settled()
    expect([x, y, z].map((id) => keeper.fact(id))).toEqual([5, 5, 10].map((value) => ({ value: { kind: 'number', value } })))
    // The ring closed by a row that is one link, and a number the last formula reads, in one change set.
    updateBlock(ctx, m, link(z), null)
    updateBlock(ctx, w, '3', null)
    step()
    expect([x, y, z].map((id) => keeper.fact(id))).toEqual([CYCLE, CYCLE, CYCLE])
    expect(await fresh([x, y, z])).toEqual([CYCLE, CYCLE, CYCLE])
    updateBlock(ctx, m, '1', null)
    step()
    expect([x, y, z].map((id) => keeper.fact(id))).toEqual([1, 1, 2].map((value) => ({ value: { kind: 'number', value } })))
  })

  for (const seed of [0xc1c1, 0xc1c2, 0xc1c3]) {
    it(`shows it on the same formulas in any order they are worked out (seed ${seed.toString(16)})`, async () => {
      const { ctx, keeper, formula, step } = session()
      const random = seeded(seed)
      const ids = Array.from({ length: 7 }, () => formula('=1'))
      const reads = new Map<string, string[]>()
      const pick = (but?: string) => {
        const from = ids.filter((id) => id !== but)
        return present(from[Math.floor(random() * from.length)])
      }
      // Each body reads all the nodes it names, whatever they yield.
      const bodies: ReadonlyArray<(a: string, b: string) => string> = [
        (a, b) => `=IFERROR(${a};0)+IFERROR(${b};1)`,
        (a, b) => `=COUNTA(${a};${b})`,
        (a, b) => `=COUNT(${a})+IFERROR(${b};2)`,
        (a, b) => `=IF(COUNT(${a})=0;1;2)*COUNTA(${b})`,
        (a, b) => `=IFERROR(${a};0)&COUNT(${b})`,
        (a) => `=IFERROR(${a};3)`,
      ]
      /** Whether `id` reads itself through the links written. */
      const inRing = (id: string) => {
        const met = new Set(reads.get(id))
        for (const at of met) for (const next of reads.get(at) ?? []) met.add(next)
        return met.has(id)
      }
      step()
      keeper.open(ctx)
      await keeper.settled()
      let rings = 0
      for (let n = 0; n < 250; n++) {
        for (let writes = 1 + Math.floor(random() * 3); writes > 0; writes--) {
          // A link to its own row is written as its text, so no body names its own.
          const id = pick()
          const [a, b] = [pick(id), pick(id)]
          const plain = random() < 0.4
          const body = present(bodies[Math.floor(random() * bodies.length)])
          updateBlock(ctx, id, storedFormula(plain ? `=${String(n)}` : body(link(a), link(b))), null)
          reads.set(id, plain ? [] : body.length === 1 ? [a] : [a, b])
        }
        step()
        const now = ids.map((id) => keeper.fact(id))
        const ring = ids.map(inRing)
        if (ring.filter(Boolean).length > 2) rings++
        expect(now, `step ${String(n)}`).toEqual(await fresh(ids))
        expect(
          now.map((fact) => fact !== undefined && 'value' in fact && fact.value.kind === 'error' && fact.value.code === '#REF!'),
          `step ${String(n)}`,
        ).toEqual(ring)
      }
      expect(rings).toBeGreaterThan(20)
    }, 60_000)
  }

  for (const first of ['column', 'formula'] as const) {
    it(`shows it on the formulas in a cycle with a property’s column, the ${first} written first`, async () => {
      const { ctx, keeper, formula, step } = session(INVOICES)
      // Total, a property set by a formula, across every invoice.
      const totals = `SUM([[id:${INVOICE}][invoice]][[[id:${TOTAL}][Total]]])`
      const kept = formula(`=IFERROR(${totals};0)`)
      const both = formula(`=${link(kept)}`)
      step()
      keeper.open(ctx)
      await keeper.settled()
      const total = { value: { kind: 'number', value: 36 } }
      expect([kept, both].map((id) => keeper.fact(id))).toEqual([total, total])
      const writes = [
        () => updateBlock(ctx, TOTAL_FORMULA, storedFormula(`=${link(both)}`), null),
        () => updateBlock(ctx, both, storedFormula(`=IFERROR(${totals};0)+${link(kept)}`), null),
      ]
      for (const write of first === 'column' ? writes : writes.reverse()) write()
      step()
      await keeper.settled()
      expect([kept, both].map((id) => keeper.fact(id))).toEqual([CYCLE, CYCLE])
      expect(await fresh([kept, both])).toEqual([CYCLE, CYCLE])
    })
  }
})
