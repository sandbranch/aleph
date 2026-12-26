// The order a load of the files reads the blocks in, read from the index
// (backlog #1971, `load-order.ts`), against a load of the files the index
// saves: the fresh index's rows stand in the order the load read them. Rows
// made after the files were read stand last in the index's rows and anywhere
// in the files, so a case puts them first under Home, under a step, in a
// year before the one there, and as a clone the Library files. Then every
// case of the writer's walk, after each step.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { joinFolder } from '@aleph/org'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, hostTimeZone } from '@aleph/shared'
import { PROJECT, SOURCE, STEP } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { openDatabase } from '../db/index.js'
import { createBlock } from '../services/block-edits.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import type { Ctx } from '../services/context.js'
import { reconcileLibraryFiling } from '../services/library-filing.js'
import { createPlacement } from '../services/placement-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { loadWorkspace } from './load.js'
import { LoadOrder } from './load-order.js'
import { renderFolder, renderWorkspace } from './sync.js'
import { renderTrash } from './trash-render.js'
import { throughFolder } from './test-support.js'

const ZONE = hostTimeZone()

let dir: string
let db: Database
let ctx: Ctx
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-load-order-'))
  db = openDatabase(dir)
  loadWorkspace(db, throughFolder(SOURCE, ZONE), { zone: ZONE })
  ctx = { db, requestOrgSync: () => {} }
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const outOfTrash = (index: Database): string[] =>
  index.prepare('SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) ORDER BY rowid').pluck().all() as string[]

/** The blocks out of the trash both hold, in the order a load of the saved files made their rows, and as `LoadOrder` sorts them. */
function orders(index: Database): { loaded: string[]; sorted: string[] } {
  const saved = renderFolder(index).files
  const trash = renderTrash(index, renderWorkspace(index).written).text
  const again = mkdtempSync(join(tmpdir(), 'aleph-load-order-again-'))
  const fresh = openDatabase(again)
  try {
    loadWorkspace(fresh, joinFolder(saved).text, { zone: ZONE, trash })
    const kept = new Set(outOfTrash(index))
    const loaded = outOfTrash(fresh).filter((id) => kept.has(id))
    const both = new Set(loaded)
    return { loaded, sorted: new LoadOrder(index).sort(outOfTrash(index).filter((id) => both.has(id))) }
  } finally {
    fresh.close()
    rmSync(again, { recursive: true, force: true })
  }
}

describe('the order a load reads the blocks in, read from the index', () => {
  it('is the order a load of the saved files makes their rows in, rows made since put anywhere', () => {
    const before = db.prepare('SELECT position FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PROJECT, HOME_BLOCK_ID) as string
    createBlock(ctx, 'First under Home', null, HOME_BLOCK_ID, '', { before })
    createBlock(ctx, 'After the step', null, PROJECT, positionAfterLast(db, PROJECT))
    createBlock(ctx, 'Under the step', null, STEP, positionAfterLast(db, STEP))
    const day = getOrCreateDate(ctx, 2025, 3, 4).dayId
    createBlock(ctx, 'A year earlier', null, day, positionAfterLast(db, day))
    const clone = createBlock(ctx, 'A clone', null, HOME_BLOCK_ID, positionAfterLast(db, HOME_BLOCK_ID)).block.id
    createPlacement(ctx, clone, day, positionAfterLast(db, day))
    reconcileLibraryFiling(ctx, clone)
    expect(db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(clone, LIBRARY_BLOCK_ID), 'the clone is filed').toBeDefined()
    const { loaded, sorted } = orders(db)
    const both = new Set(loaded)
    expect(
      outOfTrash(db).filter((id) => both.has(id)),
      "the index's own order",
    ).not.toEqual(loaded)
    expect(sorted).toEqual(loaded)
  })

  for (const [name, run] of SCENARIOS) {
    it(`is the order a load makes their rows in, after ${name}`, () => {
      // Every step, the two that saved-files-load.test.ts skips included: the order holds after them too (#1992).
      run(ctx, (label) => {
        const { loaded, sorted } = orders(db)
        expect(sorted, label).toEqual(loaded)
      })
    })
  }
})
