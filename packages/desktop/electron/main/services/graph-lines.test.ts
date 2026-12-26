// What a line of the Graph is (docs/plans/graph-line-names.md): each kind of
// line on an invented workspace, its answer written out, read for the lines
// asked and whole, and the filter's hidden lines. The walk of
// graph-kept.test.ts holds the two reads to one another after each write.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import { lineHidden, newBlockId, present, type GraphLine } from '@aleph/shared'
import { drawer } from '../../../test-support/org-headings.js'
import { DB_FILENAME, openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { updateBlock } from './block-edits.js'
import { addPropertyValue } from './block-properties.js'
import { getOrCreateDate } from './calendar-dates.js'
import { settleGraph } from './graph-kept.js'
import { graphLines, graphLinesWhole, readLinesWhole } from './graph-lines.js'
import { startSearchRuns } from './search-runs.js'
import { trashBlock } from './trash.js'

const id = (n: number) => `9a000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const link = (to: string, label: string) => `[[id:${to}][${label}]]`
const [ACME, MOVE, PAINT, NOTE, VERA, FILM, TWIN_A, TWIN_B, DONE] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const [COMPANY, CLIENT, CONTACT, SHOWS, DUE, STATUS] = [11, 12, 13, 14, 15, 16].map(id) as [string, string, string, string, string, string]
const def = (name: string, at: string, extra = '') => `*** ${name}\n${drawer(at, `:TYPE: free\n${extra}`)}`

// The move's company and client are both Acme, whose contact is the move; the
// painting's company is Acme and its text links there too; the note only
// links. The film's own value links to Vera, and the twins' one value is shared.
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Acme
${drawer(ACME, `:contact: ${link(MOVE, 'Move')}\n`)}*** Move offices  :job:
${drawer(MOVE, `:company: ${link(ACME, 'Acme')}\n:client: ${link(ACME, 'Acme')}\n:status: ${link(DONE, 'Done')}\n`)}*** Paint for ${link(ACME, 'Acme')}  :visit:
${drawer(PAINT, `:company: ${link(ACME, 'Acme')}\n`)}*** Lunch at ${link(ACME, 'Acme')}
${drawer(NOTE)}*** Vera
${drawer(VERA)}*** The long film
${drawer(FILM, `:shows: Vera, by ${link(VERA, 'Vera')}\n`)}*** Twin one
${drawer(TWIN_A)}*** Twin two
${drawer(TWIN_B)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** job
${drawer(id(21))}**** Fields
${drawer(id(22), ':KIND: fields\n')}***** [[ref:${COMPANY}][company]]
*** visit
${drawer(id(23))}**** Fields
${drawer(id(24), ':KIND: fields\n')}***** [[ref:${COMPANY}][company]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}${def('company', COMPANY, ':INVERSE: Jobs\n:INVERSE_FOR: #visit "Visits"\n')}${def('client', CLIENT)}${def('contact', CONTACT, ':PART_OF: t\n')}${def('shows', SHOWS)}*** due
${drawer(DUE, ':TYPE: date\n')}${def('status', STATUS, ':VALUES: fixed\n')}**** Options
${drawer(id(25), ':KIND: options\n')}***** Done
${drawer(DONE)}`

let dir: string
let db: Database
let ctx: Ctx

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-graph-lines-'))
  db = openDatabase(dir)
  loadWorkspace(db, ORG)
  ctx = { db, requestOrgSync: () => {} }
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The slot of the line from one block to another, null when the graph draws none. */
function slotOf(from: string, to: string): number | null {
  settleGraph(db)
  const slot = db
    .prepare(
      'SELECT e.slot FROM graph_edges e JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target WHERE s.id = ? AND t.id = ? AND e.kind = 1',
    )
    .pluck()
    .get(from, to) as number | undefined
  return slot ?? null
}

const line = (from: string, to: string): GraphLine | null => {
  const slot = slotOf(from, to)
  return slot === null ? null : present(graphLines(ctx, [slot]).lines[0])
}
/** A line in words: its fields' names, each with its other end's, and whether a link joins it too. */
const said = (l: GraphLine | null) => l && [...l.fields.map((f) => (f.inverse === null ? f.name : `${f.name} / ${f.inverse}`)), ...(l.linked ? ['+ link'] : [])]

describe('the lines asked', () => {
  it('name two fields on one pair, and the line the other way by its own', () => {
    expect(said(line(MOVE, ACME))).toEqual(['company / Jobs', 'client'])
    expect(said(line(ACME, MOVE))).toEqual(['contact / Parts'])
  })

  it("take the other end's name from the holder's tag, and say a link in text joins the pair too", () => {
    expect(said(line(PAINT, ACME))).toEqual(['company / Visits', '+ link'])
    expect(said(line(NOTE, ACME))).toEqual(['+ link'])
  })

  it('name an option by its field', () => {
    expect(said(line(MOVE, DONE))).toEqual(['status'])
  })

  it("name a value's own link by the field that holds the value", () => {
    expect(said(line(FILM, VERA))).toEqual(['shows'])
  })

  it('name a value two rows share by the field of the row the line leaves', () => {
    const value = newBlockId()
    db.prepare("INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, 'blue', NULL, 1, 1)").run(value)
    addPropertyValue(ctx, { id: newBlockId(), blockId: TWIN_A, propertyId: SHOWS }, 'blue', value)
    addPropertyValue(ctx, { id: newBlockId(), blockId: TWIN_B, propertyId: CLIENT }, 'blue', value)
    expect(said(line(TWIN_A, TWIN_B))).toEqual(['shows'])
    expect(said(line(TWIN_B, TWIN_A))).toEqual(['client'])
  })

  it('name a Date value’s line to its day by the date field', () => {
    const day = getOrCreateDate(ctx, 2026, 10, 2).dayId
    addPropertyValue(ctx, { id: newBlockId(), blockId: NOTE, propertyId: DUE }, '2026-10-02', null)
    expect(said(line(NOTE, day))).toEqual(['due'])
  })

  it('follow a field renamed, and go with an end in the trash', () => {
    updateBlock(ctx, CLIENT, 'customer', null)
    expect(said(line(MOVE, ACME))).toEqual(['company / Jobs', 'customer'])
    trashBlock(ctx, ACME)
    expect(line(MOVE, ACME)).toBeNull()
  })

  // A row keeps the values of a field in the trash, and its line, until the field is gone for good.
  it('keep the name of a field in the trash', () => {
    trashBlock(ctx, CONTACT)
    expect(line(ACME, MOVE)?.fields.map((f) => f.name)).toEqual(['contact'])
  })

  it('answer null for a slot no link holds', () => {
    expect(graphLines(ctx, [999_999])).toEqual({ slots: [999_999], lines: [null] })
  })
})

describe('the lines whole', () => {
  it('count each field’s lines, by name', () => {
    settleGraph(db)
    expect(readLinesWhole(db, { fields: [], properties: true })).toEqual({
      fields: [
        { id: CLIENT, name: 'client', count: 1 },
        { id: COMPANY, name: 'company', count: 2 },
        { id: CONTACT, name: 'contact', count: 1 },
        { id: SHOWS, name: 'shows', count: 1 },
        { id: STATUS, name: 'status', count: 1 },
      ],
      hidden: [],
      gone: [],
    })
  })

  it('hide a line once every field on it is off, every field’s with Show properties off, and never one a link in text joins', () => {
    const hidden = (fields: string[], properties: boolean) => readLinesWhole(db, { fields, properties }).hidden
    const move = present(slotOf(MOVE, ACME))
    const paint = present(slotOf(PAINT, ACME))
    const note = present(slotOf(NOTE, ACME))
    expect(hidden([COMPANY], true)).toEqual([])
    expect(hidden([COMPANY, CLIENT], true)).toEqual([move])
    const off = hidden([], false)
    expect(off).toContain(move)
    expect(off).not.toContain(paint)
    expect(off).not.toContain(note)
    // Five lines hold a field, and one of them a link too.
    expect(off).toHaveLength(4)
    expect(hidden([COMPANY], false)).toEqual(off)
  })

  it('say which of the filter’s fields are gone for good, one in the trash not among them', () => {
    trashBlock(ctx, CONTACT)
    expect(readLinesWhole(db, { fields: [CONTACT, id(99), 'key:nowhere'], properties: true }).gone).toEqual([id(99), 'key:nowhere'])
  })

  it('read the same on the search thread', async () => {
    process.env['ALEPH_TSX_WORKER_ENTRY'] = resolve(import.meta.dirname, '../search-worker.ts')
    const runs = startSearchRuns({ workerPath: resolve(import.meta.dirname, '../../../test-support/tsx-worker.mjs'), indexPath: join(dir, DB_FILENAME) })
    try {
      const filter = { fields: [COMPANY], properties: false }
      const whole = await runs.graphLines(filter)
      expect(whole?.hidden).toEqual(readLinesWhole(db, filter).hidden)
      expect(whole?.hidden).not.toEqual([])
      expect(await graphLinesWhole(ctx, filter)).toEqual(whole)
      expect(await graphLinesWhole({ ...ctx, graphLines: () => Promise.resolve(whole) }, filter)).toBe(whole)
    } finally {
      runs.stop()
    }
  }, 60_000)
})

describe('lineHidden', () => {
  const off = new Set(['a', 'b'])
  it.each([
    [['a'], false, true, true],
    [['a', 'b'], false, true, true],
    [['a', 'c'], false, true, false],
    [['a'], true, true, false],
    [['a'], true, false, false],
    [['c'], false, false, true],
    [['c'], true, false, false],
    [[], true, false, false],
    [[], true, true, false],
  ])('fields %j, linked %j, Show properties %j: hidden %j', (fields, linked, properties, hidden) => {
    expect(lineHidden(fields, linked, off, properties)).toBe(hidden)
  })
})
