// A save takes a long list from the text it last wrote (#1977,
// docs/plans/save-long-lists.md): a row made or typed in a page of many rows
// reads the rows the writes named, copies the rows around them as runs, and
// every file it writes equals a full render.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { HOME_BLOCK_ID, ROOT_BLOCK_ID } from '@aleph/org'
import { present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import type { Ctx } from '../services/context.js'
import { createBlock, updateBlock } from '../services/block-edits.js'
import { createPlacement, movePlacement, removePlacement } from '../services/placement-edits.js'
import { positionAfterLast, positionBeforeFirst } from '../services/positions.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import { getOrCreateDate } from '../services/calendar-dates.js'
import { addPropertyValue } from '../services/block-properties.js'
import { createPropertyDefinition } from '../services/property-definitions.js'
import { fieldRowId } from '../services/tag-fields.js'
import { counted } from '../../../test-support/counted.js'
import { onTheMac } from '../../../test-support/on-the-mac.js'
import { loadWorkspace } from './load.js'
import { OrgWriter, type RenderedOrg } from './org-writer.js'
import { renderFolder } from './sync.js'

const PAGE = 'bd000000-0000-4000-a000-000000000000'
const row = (n: number) => `bd000000-0000-4000-a000-${(n + 1).toString(16).padStart(12, '0')}`
/** A row under row `n`, for the rows that hold rows. */
const under = (n: number) => `bd000000-0000-4000-b000-${(n + 1).toString(16).padStart(12, '0')}`
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-09-27 Sun 09:00]\n:END:\n`

interface Bench {
  db: Database
  ctx: Ctx
  writer: OrgWriter
  /** The writer's render, its files landed in the folder and each held to a full render. */
  save: () => RenderedOrg
  /** `writer.render()` timed and counted, its files then landed and held to a full render. */
  measure: () => { ms: number; rows: number }
  position: (id: string, parent?: string) => string
  placement: (id: string, parent: string) => string
}

/** A workspace whose page holds `rows` rows, rows 10 and 20 each with a row under it, saved by a writer from the folder's text. */
function withPage(rows: number, act: (bench: Bench) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-held-rows-'))
  const db = openDatabase(dir)
  try {
    let text = `* Root\n${drawer(ROOT_BLOCK_ID)}** Home\n${drawer(HOME_BLOCK_ID)}*** A page\n${drawer(PAGE)}`
    for (let i = 0; i < rows; i++) {
      text += `**** Row ${i}\n${drawer(row(i))}`
      if (i === 10 || i === 20) text += `***** Under row ${i}\n${drawer(under(i))}`
    }
    loadWorkspace(db, text)
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    const folder = new Map<string, string>(renderFolder(db).files)
    const writer = new OrgWriter(db, null, (path) => folder.get(path) ?? null)
    writer.install()
    const land = (saved: RenderedOrg): RenderedOrg => {
      const full = renderFolder(db).files
      for (const [path, text] of saved.files) {
        expect(text === null ? null : String(text), path).toBe(full.get(path) ?? null)
        if (text !== null) folder.set(path, String(text))
      }
      return saved
    }
    const positionOf = db.prepare('SELECT position FROM placements WHERE block_id = ? AND parent_id = ?').pluck()
    const placementOf = db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck()
    const bench: Bench = {
      db,
      ctx,
      writer,
      save: () => land(writer.render()),
      measure: () => {
        const t0 = performance.now()
        const run = counted(db, () => writer.render())
        const ms = performance.now() - t0
        land(run.result)
        return { ms, rows: run.rows }
      },
      position: (id, parent = PAGE) => positionOf.get(id, parent) as string,
      placement: (id, parent) => placementOf.get(id, parent) as string,
    }
    try {
      act(bench)
    } finally {
      writer.uninstall()
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('a save by runs', () => {
  it.each([25_000, 50_000])(
    'a row made or typed in a page of %i rows reads the rows it named',
    (rows) => {
      withPage(rows, ({ ctx, save, measure, position }) => {
        // Act 1: a row made after row 3 and a word typed in it. Act 2: a word typed in row 5.
        const make = () => {
          const made = createBlock(ctx, '', null, PAGE, '', { after: position(row(3)) })
          updateBlock(ctx, made.block.id, 'xyz', null)
        }
        let typed = 0
        const type = () => updateBlock(ctx, row(5), `Row 5 ${String(++typed)}`, null)
        // The first save starts from the folder's text, which it cuts once.
        type()
        save()
        for (const [name, act] of [
          ['a row made', make],
          ['a word typed', type],
        ] as const) {
          const runs: Array<{ ms: number; rows: number }> = []
          for (let i = 0; i < 5; i++) {
            act()
            runs.push(measure())
          }
          const fastest = Math.min(...runs.map((r) => r.ms))
          const most = Math.max(...runs.map((r) => r.rows))
          console.info(`[#1977] ${String(rows)} rows, ${name}: at most ${String(most)} rows read, fastest render ${fastest.toFixed(1)} ms`)
          expect(most, `${name}: the rows the statements gave back`).toBeLessThan(500)
          // The time is held at 50,000 rows, where the list's cost showed most.
          expect(fastest, `${name}: the fastest of five renders`).toBeLessThan(rows === 50_000 ? onTheMac(40) : Infinity)
        }
      })
    },
    300_000,
  )

  it('every shape of a change to a page of 50 rows saves as a full render writes it', () => {
    withPage(50, ({ db, ctx, save, position, placement }) => {
      // Rows made first, in the middle and last.
      createBlock(ctx, 'First', null, PAGE, positionBeforeFirst(db, PAGE))
      save()
      createBlock(ctx, 'Middle', null, PAGE, '', { after: position(row(24)) })
      save()
      createBlock(ctx, 'Last', null, PAGE, positionAfterLast(db, PAGE))
      save()
      // A word typed.
      updateBlock(ctx, row(12), 'Row 12 and more', null)
      save()
      // A row moved to the top, and one to the end.
      movePlacement(ctx, placement(row(30), PAGE), PAGE, positionBeforeFirst(db, PAGE))
      save()
      movePlacement(ctx, placement(row(2), PAGE), PAGE, positionAfterLast(db, PAGE))
      save()
      // A row put under the row before it, and brought back.
      const back = position(row(15))
      movePlacement(ctx, placement(row(15), PAGE), row(14), 'a0')
      save()
      movePlacement(ctx, placement(row(15), row(14)), PAGE, back)
      save()
      // A row trashed and restored.
      trashBlock(ctx, row(20))
      save()
      restoreBlock(ctx, row(20))
      save()
      // A second place under Home, then that place removed.
      const second = createPlacement(ctx, row(33), HOME_BLOCK_ID, positionAfterLast(db, HOME_BLOCK_ID))
      save()
      removePlacement(ctx, second.id)
      save()
      // A field value on the page, which writes its Properties outline, then a row made.
      const field = createPropertyDefinition(ctx, 'Shelf', 'free', false).id
      addPropertyValue(ctx, { id: fieldRowId(PAGE, field), blockId: PAGE, propertyId: field }, 'top', null)
      save()
      createBlock(ctx, 'After the outline', null, PAGE, positionBeforeFirst(db, PAGE))
      save()
      // Two acts before one save.
      updateBlock(ctx, row(40), 'Row 40 typed', null)
      createBlock(ctx, 'Beside row 40', null, PAGE, '', { after: position(row(40)) })
      save()
      // A row made directly under Home.
      createBlock(ctx, 'On Home', null, HOME_BLOCK_ID, positionAfterLast(db, HOME_BLOCK_ID))
      save()
      // Under the Calendar: a row under a day, a row under a second day, and the only row of a day removed.
      const day = getOrCreateDate(ctx, 2026, 12, 20).dayId
      const made = createBlock(ctx, 'On the 20th', null, day, positionAfterLast(db, day))
      save()
      const other = getOrCreateDate(ctx, 2026, 12, 21).dayId
      createBlock(ctx, 'On the 21st', null, other, positionAfterLast(db, other))
      save()
      trashBlock(ctx, made.block.id)
      save()
      expect(present(db.prepare('SELECT COUNT(*) FROM placements WHERE parent_id = ?').pluck().get(PAGE))).toBeGreaterThan(50)
    })
  }, 120_000)
})
