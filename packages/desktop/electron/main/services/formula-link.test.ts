// What a link to a formula says on hover (backlog #1493, `formula-link.ts`):
// a formula's text and kept value, and nothing, with no statement run, for any
// other node or where no keeper runs.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { counted } from '../../../test-support/counted.js'
import { HOME, INV1, INVOICES, ONE, PRICES, SUM, id } from '../../../test-support/invoice-workspace.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { FormulaKeeper } from './formula-kept.js'
import { readLinkFormula } from './formula-link.js'
import { SearchKeeper } from './search-kept.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-link-'))
  db = openDatabase(dir)
  loadWorkspace(db, INVOICES)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

async function opened(): Promise<Ctx> {
  const keeper = new FormulaKeeper()
  const ctx: Ctx = { db, requestOrgSync: () => {}, searches: new SearchKeeper(), formulas: keeper }
  keeper.open(ctx)
  await keeper.settled()
  return ctx
}

describe('readLinkFormula', () => {
  it('gives a formula its text and kept value, reading its text alone', async () => {
    const ctx = await opened()
    const read = counted(db, () => readLinkFormula(ctx, SUM))
    expect(read.result?.content).toBe(db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(SUM))
    expect(read.result?.kept).toEqual(ctx.formulas?.fact(SUM))
    expect(read.result?.kept).toHaveProperty('value')
    expect(read.runs).toBe(1)
    for (const formula of [ONE, PRICES]) expect(readLinkFormula(ctx, formula)).not.toBeNull()
  })

  it('answers null for any other node, or none, with no statement run', async () => {
    const ctx = await opened()
    for (const other of [HOME, INV1, id(999)]) {
      const read = counted(db, () => readLinkFormula(ctx, other))
      expect(read.result).toBeNull()
      expect(read.runs).toBe(0)
    }
  })

  it('answers null where no keeper runs, as in a past version', () => {
    expect(readLinkFormula({ db, requestOrgSync: () => {} }, SUM)).toBeNull()
  })
})
