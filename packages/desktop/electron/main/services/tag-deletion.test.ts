// Deleting a tag, per decision #9 of the tag & property outline program.
//
// The half that matters is durability. Before this existed, deleting the tag
// BLOCK left every row in `block_tags` alone, so the loader's pass 4 —
// `syncTagTemplate` over `SELECT DISTINCT tag FROM block_tags` — called
// `findOrCreateTagBlock` and put the tag back on the next sync. The gesture
// appeared to work and then undid itself. So the assertions below are mostly
// about what is NOT left behind.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, type TagBackItem, type TaskBoxChange } from '@aleph/shared'
import { DB_FILENAME, openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { loadBroadcast } from '../org-sync/load-files.js'
import type { Ctx, WriteSteps } from './context.js'
import {
  addTag,
  deleteTag,
  getTagUsage,
  putTagBackOnBlocks,
  putTagBackSteps,
  removeTag,
  removeTagFromBlocks,
  removeTagFromBlocksSteps,
} from './tag-edits.js'
import { setTaskState } from './block-edits.js'
import { addTagProperty } from './tag-schema.js'
import { getBlockProperties, removePropertyValue } from './block-properties.js'
import { takeValueBack } from './value-removal.js'
import { deleteRendering } from './delete-rendering.js'
import { settleDayRows } from './day-rows.js'
import { settleGraph } from './graph-kept.js'
import { settleCounts } from './kept-counts.js'
import { setTagTask, undoTagTask } from './tag-tasks.js'
import { beginTaking, takeAwayMade } from './take-away.js'
import { restoreTemplateDeclines } from './template-declines.js'
import { TrashHeldWatch } from './trash-held.js'
import { emptyTrash } from './trash-view.js'
import { restoreBlock } from './trash.js'
import { everyTable, fixClockAndDrawBytes } from '../../../test-support/twin-writes.js'
import { WriteLine } from './write-line.js'

// The ids a write makes are drawn in the same order on a twin: one counter
// behind both makers, set to the same number before each of the runs held equal.
const drawn = vi.hoisted(() => ({ n: 0 }))
vi.mock('node:crypto', async (original) => (await import('../../../test-support/twin-writes.js')).withDrawnIds(await original<typeof import('node:crypto')>(), drawn))

const TAGS_BLOCK_ID = '00000000-0000-0000-0000-000000000004'

let db: Database
let dir: string
let ctx: Ctx

function block(id: string, content: string, parent: string | null): void {
  db.prepare(
    'INSERT OR REPLACE INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, 0, 0)',
  ).run(id, content)
  if (parent !== null) {
    db.prepare(
      'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, 0)',
    ).run(`p-${id}`, id, parent, 'a0')
  }
}

function tagBlock(name: string): void {
  block(`tagblock-${name}`, name, TAGS_BLOCK_ID)
}

function tag(blockId: string, name: string): void {
  db.prepare('INSERT INTO block_tags (block_id, tag, created_at) VALUES (?, ?, 0)').run(
    blockId,
    name,
  )
}

/** Bind `propId` to `name`. Its blocks read the field; none stores a row (P3). */
function bind(name: string, propId: string): void {
  // A definition is a block under the Properties anchor with a
  // `property_definitions` row; `tag_properties.property_id` has a foreign key
  // onto it, and that onto `blocks(id)`.
  db.prepare(
    'INSERT OR IGNORE INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, 0, 0)',
  ).run(propId, propId)
  db.prepare(
    "INSERT OR IGNORE INTO property_definitions (id, type, multi, created_at, updated_at) " +
      "VALUES (?, 'text', 1, 0, 0)",
  ).run(propId)
  db.prepare(
    'INSERT INTO tag_properties (tag, property_id, position, required, created_at) VALUES (?, ?, 0, 0, 0)',
  ).run(name, propId)
}

/** A value in `propId`'s field on `blockId`, with the row its first value stores. */
function value(blockId: string, propId: string, text: string): void {
  const row = `bp-${blockId}-${propId}`
  db.prepare(
    "INSERT INTO block_properties (id, block_id, key, property_id, source, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, 'tag', 0, 0)",
  ).run(row, blockId, propId, propId)
  db.prepare(
    'INSERT INTO block_property_values (id, property_id, value, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)',
  ).run(`v-${row}`, row, text, 'a0')
}

/** Each field `blockId` reads: its definition, source and values. */
function fields(blockId: string): Array<[string | null, string, string[]]> {
  return getBlockProperties(ctx, blockId).map(p => [p.propertyId, p.source, p.values.map(v => v.value)])
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-tagdel-'))
  db = openDatabase(dir)
  ctx = { db, requestOrgSync: () => {} }
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('deleteTag', () => {
  it('strips the tag from every block, so the loader cannot resurrect it', () => {
    tagBlock('album')
    for (const id of ['b1', 'b2', 'b3']) {
      block(id, id, null)
      tag(id, 'album')
    }

    const removed = deleteTag(ctx, 'album')

    expect(removed.carriers.sort()).toEqual(['b1', 'b2', 'b3'])
    // The one that matters: pass 4 iterates DISTINCT tag from block_tags.
    const distinct = db.prepare('SELECT DISTINCT tag FROM block_tags').pluck().all()
    expect(distinct).not.toContain('album')
    // And the tag block is trashed, so `findOrCreateTagBlock` would not find it.
    const trashed = db.prepare('SELECT block_id FROM trash').pluck().all()
    expect(trashed).toContain('tagblock-album')
  })

  it('trashes the containers under the tag block, not just its root', () => {
    // Leaving `Fields` behind points its placement at a trashed parent:
    // invisible in the org file, because the serializer walks down from Root
    // and never reaches it, and still sitting in SQLite until a full reload.
    tagBlock('album')
    block('fields', 'Fields', 'tagblock-album')
    block('binding', 'author', 'fields')
    block('template', 'Template', 'tagblock-album')

    deleteTag(ctx, 'album')

    const trashed = db.prepare('SELECT block_id FROM trash').pluck().all()
    expect(trashed).toEqual(
      expect.arrayContaining(['tagblock-album', 'fields', 'binding', 'template']),
    )
  })

  it('keeps a property the user filled in, and drops an empty one', () => {
    tagBlock('album')
    block('b1', 'Kind of Blue', null)
    tag('b1', 'album')
    bind('album', 'prop-year')
    bind('album', 'prop-label')
    value('b1', 'prop-year', '1959')
    expect(fields('b1')).toEqual([
      ['prop-year', 'tag', ['1959']],
      ['prop-label', 'tag', []],
    ])

    deleteTag(ctx, 'album')

    // The filled one survives, no longer claiming a schema, its value
    // untouched; the empty one goes with the tag.
    expect(fields('b1')).toEqual([['prop-year', 'trashed', ['1959']]])
    // Nothing was written per block: the stored row is as it was.
    expect(db.prepare('SELECT id, source FROM block_properties').all()).toEqual([
      { id: 'bp-b1-prop-year', source: 'tag' },
    ])
  })

  it('leaves the property definitions alone', () => {
    // They live under the Properties anchor and may be bound to other tags.
    tagBlock('album')
    block('b1', 'Kind of Blue', null)
    tag('b1', 'album')
    bind('album', 'prop-year')

    const removed = deleteTag(ctx, 'album')

    expect(removed.bindings).toEqual(['prop-year'])
    expect(db.prepare('SELECT COUNT(*) FROM blocks WHERE id = ?').pluck().get('prop-year')).toBe(1)
    const trashed = db.prepare('SELECT block_id FROM trash').pluck().all()
    expect(trashed).not.toContain('prop-year')
  })

  it("does not disturb another tag's binding to the same definition", () => {
    tagBlock('album')
    tagBlock('record')
    block('b1', 'Kind of Blue', null)
    block('b2', 'Blue Train', null)
    tag('b1', 'album')
    tag('b2', 'record')
    bind('album', 'prop-year')
    bind('record', 'prop-year')

    deleteTag(ctx, 'album')

    const stillBound = db
      .prepare('SELECT tag FROM tag_properties WHERE property_id = ?')
      .pluck()
      .all('prop-year')
    expect(stillBound).toEqual(['record'])
    // b2's field still comes from its schema, because b2 still has its tag.
    expect(fields('b2')).toEqual([['prop-year', 'tag', []]])
    expect(fields('b1')).toEqual([])
  })

  it('returns what it removed, read before the delete', () => {
    tagBlock('album')
    block('b1', 'one', null)
    tag('b1', 'album')
    bind('album', 'prop-year')

    const removed = deleteTag(ctx, 'album')

    expect(removed).toEqual({
      carriers: ['b1'],
      bindings: ['prop-year'],
      tagBlockId: 'tagblock-album',
      // No tag here makes tasks, so no box came or went (T9).
      tasks: { before: null, after: null, boxes: [], fields: [] },
    })
  })

  it('handles a tag nothing carries', () => {
    tagBlock('unused')
    const removed = deleteTag(ctx, 'unused')
    expect(removed.carriers).toEqual([])
    expect(db.prepare('SELECT block_id FROM trash').pluck().all()).toContain('tagblock-unused')
  })
})

describe('getTagUsage', () => {
  it('counts carriers and the search nodes that filter on the tag', () => {
    tagBlock('album')
    for (const id of ['b1', 'b2']) {
      block(id, id, null)
      tag(id, 'album')
    }
    block('s1', 'Albums', null)
    block('s2', 'Records', null)
    block('s3', 'Everything', null)
    const q = db.prepare(
      'INSERT INTO block_search_queries (block_id, query_json, updated_at) VALUES (?, ?, 0)',
    )
    q.run('s1', '{"kind":"tag","op":"has-any","tags":["album"]}')
    // Nested inside a boolean group — the walk has to reach it.
    q.run('s2', '{"kind":"and","clauses":[{"kind":"tag","op":"has-any","tags":["album"]},{"kind":"tag","op":"has-any","tags":["jazz"]}]}')
    q.run('s3', '{"kind":"tag","op":"has-any","tags":["jazz"]}')

    expect(getTagUsage(ctx, 'album')).toEqual({ blockCount: 2, searchNodeCount: 2, extendedByCount: 0 })
  })

  it('ignores a query it cannot parse', () => {
    block('s1', 'Broken', null)
    db.prepare(
      'INSERT INTO block_search_queries (block_id, query_json, updated_at) VALUES (?, ?, 0)',
    ).run('s1', 'not json')
    expect(getTagUsage(ctx, 'album')).toEqual({ blockCount: 0, searchNodeCount: 0, extendedByCount: 0 })
  })
})

// A tag's delete undone and redone in one call each (EA15b part 3,
// docs/plans/ea15-the-budgets.md): the window's replay sent a call a carrier,
// several for an undo, 5,112 of them for a tag on as many rows.
describe("a tag's delete undone and redone in one call each", () => {
  const STAMP = '[2026-11-01 Sun 09:00]'
  const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
  const id = (n: number) => `ad000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`
  const HOME = '00000000-0000-0000-0000-000000000008'
  const LIBRARY = '00000000-0000-0000-0000-000000000002'
  const PROJ = id(1)
  const FIELD = id(5)
  const ROWS = 30
  const row = (i: number) => id(100 + i)

  /**
   * #proj with a Template of two rows, one with a row under it, a field
   * whose default every new carrier takes, and a task setting; and 30 plain
   * rows under `parent`.
   */
  const source = (parent: 'Home' | 'Library') =>
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
    `** Library\n${drawer(LIBRARY)}` +
    (parent === 'Library' ? Array.from({ length: ROWS }, (_, i) => `*** Row ${i}\n${drawer(row(i))}`).join('') : '') +
    `** Home\n${drawer(HOME)}` +
    (parent === 'Home' ? Array.from({ length: ROWS }, (_, i) => `*** Row ${i}\n${drawer(row(i))}`).join('') : '') +
    `** Tags\n${drawer(TAGS_BLOCK_ID)}` +
    `*** proj\n${drawer(PROJ)}` +
    `**** Fields\n${drawer(id(2), ':KIND: fields\n')}` +
    `***** [[ref:${FIELD}][nota]]\n` +
    `**** Template\n${drawer(id(3), ':KIND: template\n')}` +
    `***** Tarefas\n${drawer(id(6))}` +
    `****** First task\n${drawer(id(7))}` +
    `***** Notes\n${drawer(id(8))}` +
    `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
    `*** nota\n${drawer(FIELD, ':TYPE: free\n:MULTI: false\n:DEFAULT: por ver\n')}`

  interface Opened {
    db: Database
    ctx: Ctx
  }
  const dirs: string[] = []
  const opened: Database[] = []

  /** The index as a session holds it: the trash's held rows settled at each write's signal. */
  function session(of: Database): Opened {
    const trashHeld = new TrashHeldWatch(of)
    trashHeld.install()
    return { db: of, ctx: { db: of, requestOrgSync: () => { trashHeld.settle() } } }
  }

  /** A second index holding what `of` holds now, row for row. */
  function twinOf(of: Opened): Opened {
    const twinDir = mkdtempSync(join(tmpdir(), 'aleph-tagdel-'))
    dirs.push(twinDir)
    of.db.exec(`VACUUM INTO '${join(twinDir, DB_FILENAME)}'`)
    const twin = openDatabase(twinDir)
    opened.push(twin)
    return session(twin)
  }

  /**
   * Every table of the index, each row as JSON, in a stable order, with what
   * a session settles settled. `pin_changes` is left out: a log of the blocks
   * the map's pins read again, which only grows until its reader takes it.
   * And `fields_owed`: the log of the blocks whose field rows the next open
   * settles (EA15b part 6), which grows until that open.
   */
  function tables(of: Database): Record<string, string[]> {
    settleDayRows(of)
    settleCounts(of)
    settleGraph(of)
    return everyTable(of, ['pin_changes', 'fields_owed'])
  }

  /** `steps` through a write line, a slice a step, as a session runs a large write. */
  function sliced<T>(of: Opened, steps: WriteSteps<T>): Promise<T> {
    const line = new WriteLine(
      { ready: () => true, begin: () => {}, end: () => {}, changed: () => { of.ctx.requestOrgSync(); settleCounts(of.db) }, progress: () => {} },
      { sliceMs: 0 },
    )
    return line.long(of.db, steps, (fn) => fn())
  }

  const copiesUnder = (of: Database, parent: string) =>
    of
      .prepare(
        'SELECT p.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
          'WHERE p.parent_id = ? AND b.template_source_id IS NOT NULL AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position',
      )
      .pluck()
      .all(parent) as string[]
  const valuesOn = (of: Database, blockId: string) =>
    of
      .prepare('SELECT v.id FROM block_property_values v JOIN block_properties p ON p.id = v.property_id WHERE p.block_id = ?')
      .pluck()
      .all(blockId) as string[]
  const carriers = (of: Database) => of.prepare("SELECT COUNT(*) FROM block_tags WHERE tag = 'proj'").pluck().get() as number

  /**
   * The 30 rows tagged, each with the Template's copies, the field's default
   * and a box; then, as a person leaves them: every third ticked, every
   * fifth with a copy deleted, and with `cleared` every fourth with its
   * default removed. With `emptied` the Trash is emptied after.
   */
  function tagged(parent: 'Home' | 'Library', { cleared, emptied }: { cleared: boolean; emptied: boolean }): Opened {
    loadWorkspace(db, source(parent), { syncTagTemplate: loadBroadcast })
    const made = session(db)
    setTagTask(made.ctx, PROJ, { mode: 'on', fieldId: null, doneId: null, todoId: null })
    for (let i = 0; i < ROWS; i++) {
      addTag(made.ctx, row(i), 'proj')
      if (i % 3 === 0) setTaskState(made.ctx, row(i), 'done')
      if (cleared && i % 4 === 0) for (const v of valuesOn(db, row(i))) removePropertyValue(made.ctx, v)
      if (i % 5 === 0) deleteRendering(made.ctx, present(copiesUnder(db, row(i))[0]))
    }
    if (emptied) emptyTrash(made.ctx)
    expect(carriers(db)).toBe(ROWS)
    expect(db.prepare('SELECT COUNT(*) FROM block_template_declines').pluck().get()).toBe(6)
    expect(db.prepare('SELECT COUNT(*) FROM block_property_values').pluck().get()).toBe(cleared ? ROWS - 8 : ROWS)
    expect(db.prepare("SELECT COUNT(*) FROM blocks WHERE task_state = 'done'").pluck().get()).toBe(10)
    return made
  }

  beforeEach(() => {
    // One clock for a write and its undo: a row's times are the call's.
    fixClockAndDrawBytes(drawn)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const twin of opened.splice(0)) if (twin.open) twin.close()
    for (const twinDir of dirs.splice(0)) rmSync(twinDir, { recursive: true, force: true })
  })

  /**
   * The undo of the tag off each of `items` a call a carrier, as the window
   * replayed it, and the calls each asks for: a default the tag writes again
   * goes with the node made for it (backlog #1857).
   */
  function backByCalls({ ctx }: Opened, items: readonly TagBackItem[]): void {
    for (const { blockId, boxes } of items) {
      const added = addTag(ctx, blockId, 'proj')
      for (const seeded of added.seeded) {
        try {
          beginTaking(ctx.db)
          takeAwayMade(ctx, seeded)
        } catch {
          // Gone already.
        }
      }
      if ((added.undeclined?.length ?? 0) > 0) restoreTemplateDeclines(ctx, blockId, present(added.undeclined))
      for (const value of added.defaulted ?? []) {
        try {
          takeValueBack(ctx, value)
        } catch {
          // Gone already.
        }
      }
      if (boxes !== undefined && boxes.length > 0) undoTagTask(ctx, null, { before: null, after: null, boxes, fields: [] })
    }
  }

  /**
   * A tag's delete undone three ways, each from the index the delete left:
   * the carriers in one call through a write line, in one call in one go,
   * and a call a carrier. In the window's order: the tag's block, the tag on
   * its carriers, last first, its bindings, the boxes.
   */
  async function undone(base: Opened): Promise<{ inSlices: Opened; whole: Opened; byCalls: Opened }> {
    const removed = deleteTag(base.ctx, 'proj')
    expect(removed.carriers).toHaveLength(ROWS)
    expect(removed.tasks.boxes).toHaveLength(ROWS)
    expect(removed.bindings).toEqual([FIELD])
    expect(carriers(base.db)).toBe(0)
    const whole = twinOf(base)
    const byCalls = twinOf(base)
    const items: TagBackItem[] = [...removed.carriers].reverse().map((blockId) => ({ blockId }))
    const at = drawn.n
    const run = async (to: Opened, back: () => void | Promise<void>): Promise<void> => {
      drawn.n = at
      restoreBlock(to.ctx, present(removed.tagBlockId))
      await back()
      for (const propertyId of [...removed.bindings].reverse()) addTagProperty(to.ctx, 'proj', propertyId)
      undoTagTask(to.ctx, null, removed.tasks)
      expect(carriers(to.db)).toBe(ROWS)
    }
    await run(base, () => sliced(base, putTagBackSteps(base.ctx, 'proj', items)))
    await run(whole, () => { putTagBackOnBlocks(whole.ctx, 'proj', items) })
    await run(byCalls, () => { backByCalls(byCalls, items) })
    return { inSlices: base, whole, byCalls }
  }

  it('the tag back on 30 rows leaves every table as before the delete: in slices, in one go, and as a call a row left it', async () => {
    // Pages of the Library, whose filing a tag doesn't move; each keeps its
    // default, so none is written again (one written and taken back leaves
    // its node, which no file holds); and the copies deleted are gone for
    // good, so the tag's Template seeds each again and the undo takes it away.
    const base = tagged('Library', { cleared: false, emptied: true })
    const before = tables(db)
    const { inSlices, whole, byCalls } = await undone(base)
    expect(tables(inSlices.db)).toEqual(before)
    expect(tables(whole.db)).toEqual(before)
    expect(tables(byCalls.db)).toEqual(before)
  })

  it('rows the Library files by their tag, a default written again, a copy in the Trash: one call leaves what a call a row left', async () => {
    const base = tagged('Home', { cleared: true, emptied: false })
    expect(db.prepare('SELECT COUNT(*) FROM trash WHERE root_id IS NULL').pluck().get()).toBe(6)
    const { inSlices, whole, byCalls } = await undone(base)
    const left = tables(byCalls.db)
    expect(tables(inSlices.db)).toEqual(left)
    expect(tables(whole.db)).toEqual(left)
  })

  it('a row gone for good since is skipped alone, and the rest take the tag back', () => {
    const base = tagged('Home', { cleared: true, emptied: false })
    const removed = deleteTag(base.ctx, 'proj')
    restoreBlock(base.ctx, present(removed.tagBlockId))
    const items: TagBackItem[] = [{ blockId: row(0) }, { blockId: 'ad000000-0000-4000-a009-000000000000' }, { blockId: row(1) }]
    putTagBackOnBlocks(base.ctx, 'proj', items)
    expect(carriers(db)).toBe(2)
  })

  it("the tag off 30 rows in one call leaves what 30 removeTag calls leave, and answers each row's box", async () => {
    const base = tagged('Home', { cleared: true, emptied: false })
    const whole = twinOf(base)
    const inSlices = twinOf(base)
    const ids = Array.from({ length: ROWS }, (_, i) => row(i))
    const at = drawn.n

    const byCalls: TaskBoxChange[][] = ids.map((blockId) => removeTag(base.ctx, blockId, 'proj'))
    expect(carriers(db)).toBe(0)
    // Each row's box went, as it stood: every third was ticked.
    expect(byCalls.map((b) => b.map((x) => x.before))).toEqual(ids.map((_, i) => [i % 3 === 0 ? 'done' : 'todo']))
    const left = tables(db)

    drawn.n = at
    expect(removeTagFromBlocks(whole.ctx, 'proj', ids)).toEqual(byCalls)
    expect(tables(whole.db)).toEqual(left)

    drawn.n = at
    expect(await sliced(inSlices, removeTagFromBlocksSteps(inSlices.ctx, 'proj', ids))).toEqual(byCalls)
    expect(tables(inSlices.db)).toEqual(left)

    // And back, each with its box as it was: the redo's answer is the next undo's.
    const items = ids.map((blockId, i) => ({ blockId, boxes: present(byCalls[i]) })).reverse()
    const then = drawn.n
    backByCalls(base, items)
    drawn.n = then
    putTagBackOnBlocks(whole.ctx, 'proj', items)
    expect(carriers(whole.db)).toBe(ROWS)
    expect(whole.db.prepare("SELECT COUNT(*) FROM blocks WHERE task_state = 'done'").pluck().get()).toBe(10)
    expect(tables(whole.db)).toEqual(tables(db))
  })
})
