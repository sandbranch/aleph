// The weekly review's three lists (docs/plans/weekly-review.md): what a week
// finished, made and went back to, read from a real index with a home zone of
// its own, and what each leaves out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, present, TAGS_BLOCK_ID, zonedInstant, type WeekTagGroup } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { recordIndexZone } from '../org-file-state.js'
import type { ActivityPort, Ctx, PageVisits } from './context.js'
import { weekReview, weekReviewGroup } from './week-review.js'

const ZONE = 'Europe/Lisbon'
const DAY = 24 * 60 * 60 * 1000

let dir: string
let db: Database
let ctx: Ctx
let placed = 0

/** The instant of a time on the home zone's clock. */
const at = (m: number, d: number, h = 12, min = 0, y = 2026) => zonedInstant(y, m, d, h, min, ZONE)

interface Extra {
  parent?: string | null
  created?: number
  kind?: string
  task?: string
  closed?: number
  repeated?: number
  origin?: string
  radius?: number
  tags?: string[]
  templateTag?: string
}

function place(id: string, parentId: string): void {
  placed += 1
  db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, 0)').run(
    `p${placed}`,
    id,
    parentId,
    `a${String(placed).padStart(7, '0')}`,
    placed,
  )
}

function block(id: string, content: string, extra: Extra = {}): void {
  db.prepare(
    `INSERT INTO blocks (id, content, type, kind, created_at, updated_at, task_state, closed_at, last_repeat, origin, geo, radius, template_tag)
     VALUES (?, ?, NULL, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    content,
    extra.kind ?? null,
    extra.created ?? 0,
    extra.task ?? null,
    extra.closed ?? null,
    extra.repeated ?? null,
    extra.origin ?? null,
    extra.radius === undefined ? null : '38.7,-9.1',
    extra.radius ?? null,
    extra.templateTag ?? null,
  )
  const parent = extra.parent === undefined ? HOME_BLOCK_ID : extra.parent
  if (parent !== null) place(id, parent)
  for (const tag of extra.tags ?? []) db.prepare('INSERT INTO block_tags (block_id, tag, created_at) VALUES (?, ?, 0)').run(id, tag)
}

const trash = (id: string) => db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, 0)').run(id)

/** The ids of each group's rows, under its tag. */
const groups = (list: WeekTagGroup[]) => list.map((g) => [g.tag, g.total, g.entries.map((e) => e.block.id)])

/** An activity log that was open on these pages. */
function logOf(pages: PageVisits[], recording = true): ActivityPort {
  const nothing = () => {}
  return {
    report: nothing,
    beforeCall: () => null,
    windowFocus: nothing,
    idleSample: nothing,
    system: nothing,
    pageGone: nothing,
    setRecording: nothing,
    close: nothing,
    recentViews: () => [],
    isRecording: () => recording,
    visits: () => pages,
  }
}

function openOn(page: string, ...ms: number[]): PageVisits {
  return { page, days: ms.map((t, i) => ({ day: `2026-09-${14 + i}`, ms: t })) }
}

/** The clock at `ms`. */
function today(ms: number): void {
  vi.setSystemTime(ms)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // A Wednesday.
  today(at(9, 16))
  dir = mkdtempSync(join(tmpdir(), 'aleph-week-'))
  db = openDatabase(dir)
  recordIndexZone(db, ZONE)
  ctx = { db, requestOrgSync: () => {} }
  placed = 0
  // A year, a month and two days of the Calendar.
  block('year', '2026', { parent: DAYS_BLOCK_ID, created: at(9, 14) })
  block('month', 'September', { parent: 'year', created: at(9, 14) })
  block('mon', '14 September 2026, Monday', { parent: 'month', created: at(9, 14) })
  block('tue', '15 September 2026, Tuesday', { parent: 'month', created: at(9, 15) })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

describe('the week', () => {
  it('starts on Monday, this week when none is asked for, and never runs ahead of it', () => {
    expect(weekReview(ctx, null)).toMatchObject({ week: '2026-09-14', thisWeek: '2026-09-14' })
    expect(weekReview(ctx, '2026-09-13').week).toBe('2026-09-07')
    expect(weekReview(ctx, '2026-10-30').week).toBe('2026-09-14')
    expect(() => weekReview(ctx, '2026-13-01')).toThrow('not a date')
  })

  it('runs from midnight to midnight on the home zone clock, through a change of the clocks', () => {
    today(at(10, 28))
    // The clocks go back on Sunday 25 October: that week is an hour longer.
    block('before', 'Before', { task: 'done', closed: at(10, 19, 0, 0) - 1 })
    block('first', 'First', { task: 'done', closed: at(10, 19, 0, 0) })
    block('last', 'Last', { task: 'done', closed: at(10, 25, 23, 59) })
    block('after', 'After', { task: 'done', closed: at(10, 26, 0, 0) })
    expect(groups(weekReview(ctx, '2026-10-19').finished.groups)).toEqual([[null, 2, ['first', 'last']]])
  })

  it('crosses a new year', () => {
    today(at(1, 6, 12, 0, 2027))
    block('old-year', 'Old year', { task: 'done', closed: at(12, 31, 22) })
    block('new-year', 'New year', { task: 'done', closed: at(1, 2, 9, 0, 2027) })
    const review = weekReview(ctx, '2027-01-01')
    expect(review.week).toBe('2026-12-28')
    expect(review.finished.total).toBe(2)
  })
})

describe('Finished', () => {
  it('lists what was done and stayed done, a repeating task by its last time, each once', () => {
    block('done', 'Done', { task: 'done', closed: at(9, 14) })
    block('earlier', 'Done last week', { task: 'done', closed: at(9, 11) })
    block('undone', 'Done and undone', { task: 'todo' })
    block('repeats', 'Water the plants', { task: 'todo', repeated: at(9, 15) })
    block('both', 'Once, though twice told', { task: 'done', closed: at(9, 15, 13), repeated: at(9, 15, 13) })
    block('long-ago', 'Repeated last week', { task: 'todo', repeated: at(9, 10) })
    block('binned', 'Done and binned', { task: 'done', closed: at(9, 14) })
    trash('binned')
    const { finished } = weekReview(ctx, null)
    expect(finished.total).toBe(3)
    expect(groups(finished.groups)).toEqual([[null, 3, ['done', 'repeats', 'both']]])
  })

  it('groups by the first tag, the tag with most first and No tag last, five rows each', () => {
    for (let i = 1; i <= 7; i++) block(`t${i}`, `Task ${i}`, { task: 'done', closed: at(9, 14, i), tags: ['task'] })
    block('two', 'Two tags', { task: 'done', closed: at(9, 14), tags: ['task', 'errand'] })
    block('none', 'No tag', { task: 'done', closed: at(9, 14) })
    const { finished } = weekReview(ctx, null)
    expect(groups(finished.groups)).toEqual([
      ['task', 7, ['t1', 't2', 't3', 't4', 't5']],
      ['errand', 1, ['two']],
      [null, 1, ['none']],
    ])
    expect(weekReviewGroup(ctx, '2026-09-14', 'finished', 'task').map((e) => e.block.id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7'])
  })
})

describe('Made', () => {
  const made = () => weekReview(ctx, null).made
  const named = () => made().groups.flatMap((g) => g.entries.map((e) => e.block.id))
  // A week before, so the Calendar above isn't counted again by any test.
  const created = at(9, 15, 10)

  it('names a node with a tag, a page of its own, or rows under it in the Notebook or a day', () => {
    block('tagged', 'Tagged', { created, tags: ['book'] })
    block('filed', 'Filed', { created, parent: LIBRARY_BLOCK_ID })
    block('note', 'A note with rows', { created })
    block('note-row', 'Its row', { created, parent: 'note' })
    block('daily', 'Written on Tuesday', { created, parent: 'tue' })
    block('daily-row', 'Under it', { created, parent: 'daily' })
    block('plain', 'A plain row', { created })
    expect(named().sort()).toEqual(['daily', 'filed', 'note', 'tagged'])
    expect(made()).toMatchObject({ nodes: 4, rows: 3, days: [{ date: '2026-09-15', count: 3 }] })
  })

  it('counts the other rows by the day they were made', () => {
    block('a', 'One', { created: at(9, 14, 23, 59) })
    block('b', 'Two', { created: at(9, 15, 0, 0) })
    block('c', 'Three', { created: at(9, 15, 8) })
    expect(made()).toMatchObject({
      nodes: 0,
      rows: 3,
      days: [
        { date: '2026-09-14', count: 1 },
        { date: '2026-09-15', count: 2 },
      ],
    })
  })

  it('leaves out what you didn’t write', () => {
    block('empty', '   ', { created })
    block('value', 'A value', { created, parent: null })
    block('mcp', 'From a connected app', { created, origin: 'mcp Notes' })
    block('mcp-edited', 'From a connected app, edited', { created, origin: 'mcp Notes, edited' })
    block('near', 'A place Aleph made', { created, radius: 50, parent: LIBRARY_BLOCK_ID })
    block('templated', 'From a Template', { created, templateTag: 'book' })
    block('binned', 'Binned', { created })
    trash('binned')
    block('def', 'book', { created, parent: TAGS_BLOCK_ID })
    block('fields', 'Fields', { created, parent: 'def', kind: 'fields' })
    block('field', 'Author', { created, parent: 'fields' })
    block('template', 'Template', { created, parent: 'def', kind: 'template' })
    block('template-row', 'Notes', { created, parent: 'template' })
    block('template-deep', 'More notes', { created, parent: 'template-row' })
    block('formula', 'count', { created, parent: 'def', kind: 'formula' })
    expect(made()).toMatchObject({ nodes: 0, rows: 0, days: [] })
    // A place you name, a pasted row and a row from the phone are yours.
    block('mine', 'A place you named', { created, radius: 150, parent: LIBRARY_BLOCK_ID })
    block('pasted', 'Pasted', { created, origin: 'pasted' })
    block('phone', 'From the phone', { created, origin: 'phone' })
    expect(made()).toMatchObject({ nodes: 1, rows: 2 })
  })

  it('counts an import of 100,000 nodes and names the first 500', () => {
    // Made in one go, as an import makes them: 100,000 in the Library and 1,000 plain rows.
    const series = (n: number) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})`
    const add = (prefix: string, n: number, parent: string) => {
      db.prepare(`${series(n)} INSERT INTO blocks (id, content, created_at, updated_at) SELECT '${prefix}' || i, 'Imported', ? + i, 0 FROM n`).run(created)
      db.prepare(
        `${series(n)} INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference)
         SELECT 'p-${prefix}' || i, '${prefix}' || i, ?, printf('a%07d', i), 0, 0 FROM n`,
      ).run(parent)
    }
    db.transaction(() => {
      add('i', 100_000, LIBRARY_BLOCK_ID)
      add('r', 1000, HOME_BLOCK_ID)
    })()
    const list = made()
    expect(list.nodes).toBe(100_000)
    expect(list.groups).toEqual([expect.objectContaining({ tag: null, total: 500 })])
    expect(list.rows).toBe(1000)
  }, 60_000)
})

describe('Went back to', () => {
  beforeEach(() => {
    block('house', 'Moving house')
    block('garden', 'The garden')
    block('once', 'Read once')
  })

  it('lists the pages open on two days or more, ten seconds each, the most days first', () => {
    block('binned', 'Binned')
    trash('binned')
    ctx.activity = logOf([
      openOn('garden', DAY / 24, DAY / 24),
      openOn('house', 10_000, 20_000, 15_000),
      openOn('once', DAY / 24, 9999),
      openOn('binned', 20_000, 20_000),
      openOn('gone', 20_000, 20_000),
      openOn('tue', 20_000, 20_000),
      openOn(HOME_BLOCK_ID, 20_000, 20_000),
    ])
    const { visits } = weekReview(ctx, null)
    expect(visits.missing).toBeNull()
    expect(visits.missing === null && visits.pages.map((p) => [p.entry.block.id, p.days])).toEqual([
      ['house', 3],
      ['garden', 2],
    ])
    expect(visits.missing === null && present(visits.pages[0]).entry.ancestors.length).toBeGreaterThan(0)
  })

  it('says why it has nothing to read: the log off, or a week older than it keeps', () => {
    expect(weekReview(ctx, null).visits).toEqual({ missing: 'off' })
    ctx.activity = logOf([], false)
    expect(weekReview(ctx, null).visits).toEqual({ missing: 'off' })
    ctx.activity = logOf([])
    // Last week is whole in the log's 14 days, the one before is not.
    expect(weekReview(ctx, '2026-09-07').visits).toEqual({ missing: null, pages: [] })
    expect(weekReview(ctx, '2026-08-31').visits).toEqual({ missing: 'old' })
  })
})
