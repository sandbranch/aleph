// The migrations that fill a kept table or column from the rows an index
// already holds (test audit MC7): v37 the Map's pins, v43 each list's counts,
// v47 which fields name each node, v52 the tags' lineage (backlog #1526, where
// the index held two views), v69 the mark of a property holding several
// values (backlog #1292). The other tests open fresh indexes, which run
// every migration on empty tables. Each case here opens an index, takes the
// migration's table and triggers off, writes rows as an index of the version
// before held them, runs the migration, and compares the table
// with what the migration should have counted, written out by hand and
// compared with the load's own whole count (`fillPins`, `fillListRows`,
// `fillCounts`, `restLineageTriggers`), as file-nodes.test.ts does for v50.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { fillCounts } from '../services/kept-counts.js'
import { fillListRows } from '../services/list-rows.js'
import { fillPins } from '../services/place-pins.js'
import { restLineageTriggers } from '../services/tag-lineage.js'
import { openDatabase } from './index.js'
import { BASELINE_SCHEMA } from './schema.js'
import { v37 } from './migrations/v37.js'
import { v43 } from './migrations/v43.js'
import { v47 } from './migrations/v47.js'
import { v52 } from './migrations/v52.js'
import { v69 } from './migrations/v69.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-kept-fills-'))
  db = openDatabase(dir)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const link = (id: string) => `see [[id:${id}]]`

/** Takes the objects of `table` off the index: its triggers by `triggers`, then the tables. */
function takeOff(triggers: string[], tables: string[]): void {
  for (const glob of triggers) {
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB ?").pluck().all(glob) as string[]
    for (const name of names) db.exec(`DROP TRIGGER ${name}`)
  }
  for (const table of tables) db.exec(`DROP TABLE ${table}`)
}

/** The migration run on the index, as the open that finds the version before it runs it. */
function migrate(run: (db: Database) => void): void {
  db.transaction(() => {
    run(db)
  })()
}

const putBlock = (id: string, content = '', fields: { task?: string; made?: string; geo?: string } = {}) =>
  db
    .prepare('INSERT INTO blocks (id, content, created_at, updated_at, task_state, made_at, geo) VALUES (?, ?, 0, 0, ?, ?, ?)')
    .run(id, content, fields.task ?? null, fields.made ?? null, fields.geo ?? null)

const place = (id: string, block: string, parent: string | null) =>
  db.prepare("INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, 'a', 0)").run(id, block, parent)

const field = (id: string, block: string, key: string, definition: string | null) =>
  db
    .prepare("INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES (?, ?, ?, '', 'adhoc', ?, 0, 0)")
    .run(id, block, key, definition)

const value = (id: string, field: string, ref: string | null, position: number, text = '') =>
  db
    .prepare('INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)')
    .run(id, field, text, ref, position)

describe("v37, the Map's pins, filled from the rows an index holds", () => {
  it('counts each place’s notes by how they reach it: made there, naming it, or both, and none in the Trash', () => {
    takeOff(['pin_changes_*'], ['place_notes', 'place_pins', 'pin_changes'])
    db.exec('DROP INDEX idx_blocks_geo; DROP INDEX idx_blocks_made_at')
    putBlock('place-p', 'A place', { geo: '41.1,-8.6' })
    putBlock('made', 'made here', { made: 'place-p' })
    putBlock('linked', link('place-p'))
    putBlock('valued', 'a field holds it')
    field('f-valued', 'valued', 'where', null)
    value('v-valued', 'f-valued', 'place-p', 0)
    // A link in a value's own text names the place too.
    putBlock('in-value', 'a value links it')
    field('f-in-value', 'in-value', 'note', null)
    value('v-in-value', 'f-in-value', null, 0, link('place-p'))
    putBlock('both', link('place-p'), { made: 'place-p' })
    putBlock('trashed', 'made here, gone', { made: 'place-p' })
    db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, 0)').run('trashed')
    putBlock('other-place', 'a second place', { geo: '10,10' })
    putBlock('stray', 'made nowhere known', { made: 'no-such-place' })
    migrate(v37)

    const notes = db.prepare('SELECT place_id, block_id, how FROM place_notes ORDER BY block_id').all()
    expect(notes).toEqual([
      { place_id: 'place-p', block_id: 'both', how: 3 },
      { place_id: 'place-p', block_id: 'in-value', how: 2 },
      { place_id: 'place-p', block_id: 'linked', how: 2 },
      { place_id: 'place-p', block_id: 'made', how: 1 },
      { place_id: 'place-p', block_id: 'valued', how: 2 },
    ])
    expect(db.prepare('SELECT place_id, made, named, notes FROM place_pins').all()).toEqual([{ place_id: 'place-p', made: 2, named: 4, notes: 5 }])

    // The load's own whole count gives the same.
    const kept = db.prepare('SELECT place_id, block_id, how FROM place_notes ORDER BY block_id, place_id').all()
    fillPins(db)
    expect(db.prepare('SELECT place_id, block_id, how FROM place_notes ORDER BY block_id, place_id').all()).toEqual(kept)
  })
})

describe("v43, each list's counts, filled from the rows an index holds", () => {
  it('counts the rows, tasks and done of each list, the Trash apart', () => {
    takeOff(['list_rows_*'], ['list_rows'])
    putBlock('list-x', 'a list')
    putBlock('list-y', 'another list')
    putBlock('todo', 'a task', { task: 'todo' })
    putBlock('done', 'a done task', { task: 'done' })
    putBlock('plain', 'a plain row')
    putBlock('gone-task', 'a trashed done task', { task: 'done' })
    putBlock('gone-plain', 'a trashed row')
    putBlock('gone-todo', 'a trashed open task', { task: 'todo' })
    for (const [id, block, parent] of [
      ['p1', 'todo', 'list-x'],
      ['p2', 'done', 'list-x'],
      ['p3', 'plain', 'list-x'],
      ['p4', 'gone-task', 'list-x'],
      ['p5', 'gone-plain', 'list-x'],
      ['p8', 'gone-todo', 'list-x'],
      ['p6', 'plain', 'list-y'],
      ['p7', 'list-x', null],
    ] as const) {
      place(id, block, parent)
    }
    db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, 0), (?, 0), (?, 0)').run('gone-task', 'gone-plain', 'gone-todo')
    migrate(v43)

    const counts = () =>
      db
        .prepare("SELECT parent_id, rows, tasks, done, held, held_tasks, held_done FROM list_rows WHERE parent_id IN ('list-x', 'list-y') ORDER BY parent_id")
        .all()
    expect(counts()).toEqual([
      { parent_id: 'list-x', rows: 3, tasks: 2, done: 1, held: 3, held_tasks: 2, held_done: 1 },
      { parent_id: 'list-y', rows: 1, tasks: 0, done: 0, held: 0, held_tasks: 0, held_done: 0 },
    ])
    const kept = counts()
    fillListRows(db)
    expect(counts()).toEqual(kept)
  })
})

describe('v47, which fields name each node, filled from the rows an index holds', () => {
  it('counts a node’s values by the definition of the field holding them, a field with none as the empty one', () => {
    takeOff(['count_changes_value_fields_*'], ['value_fields'])
    db.exec('DROP INDEX idx_bpv_own_label')
    putBlock('holder', 'holds values')
    putBlock('node-a', 'a node')
    putBlock('node-b', 'another node')
    putBlock('def-1', 'a field')
    db.prepare("INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES ('def-1', 'free', 1, 0, 0)").run()
    field('f1', 'holder', 'one', 'def-1')
    field('f2', 'holder', 'two', null)
    value('v1', 'f1', 'node-a', 0)
    value('v2', 'f1', 'node-a', 1)
    value('v3', 'f2', 'node-a', 0)
    value('v4', 'f1', 'node-b', 2)
    value('v5', 'f1', null, 3)
    migrate(v47)

    const counts = () => db.prepare('SELECT node, definition, count FROM value_fields ORDER BY node, definition').all()
    expect(counts()).toEqual([
      { node: 'node-a', definition: '', count: 1 },
      { node: 'node-a', definition: 'def-1', count: 2 },
      { node: 'node-b', definition: 'def-1', count: 1 },
    ])
    const kept = counts()
    fillCounts(db)
    expect(counts()).toEqual(kept)
  })
})

describe("v52, the tags' lineage, filled from the rows an index holds", () => {
  it('holds each live tag with the tags it extends, and the nearest binding of each property up its lineage', () => {
    // The index as version 51 held it: the two views, and none of the tables, the indexes and the views v52 makes,
    // nor v60's triggers, which read the lineage's table.
    takeOff(['tag_lineage_*', 'builds_owed_*'], ['tag_lineage', 'effective_tag_properties'])
    db.exec('DROP VIEW tag_lineage_walk; DROP VIEW effective_tag_properties_nearest; DROP INDEX idx_tag_extends_parent; DROP INDEX idx_tag_properties_property')
    for (const view of ['tag_lineage', 'effective_tag_properties']) {
      db.exec((new RegExp(`CREATE VIEW ${view} AS[\\s\\S]*?;\\n`).exec(BASELINE_SCHEMA) ?? [''])[0])
    }
    const TAGS = '00000000-0000-0000-0000-000000000004'
    // #crate extends #box and #load, which both extend #thing: #thing is two links up, by two routes. #gone is in the Trash, #loose under no Tags.
    for (const tag of ['thing', 'box', 'load', 'crate', 'gone', 'loose']) {
      putBlock(`t-${tag}`, tag)
      place(`p-${tag}`, `t-${tag}`, tag === 'loose' ? null : TAGS)
    }
    db.prepare("INSERT INTO trash (block_id, trashed_at) VALUES ('t-gone', 0)").run()
    const link = db.prepare('INSERT INTO tag_extends (tag_id, parent_id, position) VALUES (?, ?, ?)')
    for (const [tag, parent, at] of [
      ['box', 'thing', 0],
      ['load', 'thing', 0],
      ['crate', 'box', 0],
      ['crate', 'load', 1],
      ['crate', 'gone', 2],
      ['gone', 'thing', 0],
      ['loose', 'thing', 0],
    ] as const) {
      link.run(`t-${tag}`, `t-${parent}`, at)
    }
    const bind = db.prepare('INSERT INTO tag_properties (tag, property_id, position, created_at, required) VALUES (?, ?, 0, 0, ?)')
    for (const def of ['weight', 'lane', 'seal']) {
      putBlock(`d-${def}`, def)
      db.prepare("INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, 'free', 1, 0, 0)").run(`d-${def}`)
    }
    // Weight is bound at #thing and, Required, at #load; Lane at #box and at #load, Required at one; Seal at #gone alone.
    for (const [tag, def, required] of [
      ['thing', 'weight', 0],
      ['load', 'weight', 1],
      ['box', 'lane', 0],
      ['load', 'lane', 1],
      ['gone', 'seal', 0],
    ] as const) {
      bind.run(tag, `d-${def}`, required)
    }
    const lineage = () => (db.prepare('SELECT tag, ancestor, depth FROM tag_lineage ORDER BY 1, 3, 2').raw().all() as unknown[][]).map((r) => r.join(' '))
    const effective = () =>
      (db.prepare('SELECT tag, property_id, required, depth FROM effective_tag_properties ORDER BY 1, 2').raw().all() as unknown[][]).map((r) => r.join(' '))
    const viewed = { lineage: lineage(), effective: effective() }
    migrate(v52)

    expect(lineage()).toEqual([
      'box box 0',
      'box thing 1',
      'crate crate 0',
      'crate box 1',
      'crate load 1',
      'crate thing 2',
      'load load 0',
      'load thing 1',
      'thing thing 0',
    ])
    expect(effective()).toEqual([
      'box d-lane 0 0',
      'box d-weight 0 1',
      'crate d-lane 1 1',
      'crate d-weight 1 1',
      'load d-lane 1 0',
      'load d-weight 1 0',
      'thing d-weight 0 0',
    ])
    // The rows the views gave, and the rows the load's own fill makes.
    expect({ lineage: lineage(), effective: effective() }).toEqual(viewed)
    expect(db.prepare('SELECT tag_id, ancestor_id FROM tag_lineage WHERE tag = ? AND depth = 2').raw().all('crate')).toEqual([['t-crate', 't-thing']])
    restLineageTriggers(db)()
    expect({ lineage: lineage(), effective: effective() }).toEqual(viewed)
    // And the triggers are in: a write after the migration is kept.
    db.prepare("DELETE FROM trash WHERE block_id = 't-gone'").run()
    expect(effective()).toContain('crate d-seal 0 1')
  })
})

describe('v69, the properties holding several values, marked from the rows an index holds', () => {
  it('marks a property holding two values or more, and none holding one or none', () => {
    takeOff(['block_property_values_several_*'], [])
    db.exec('DROP INDEX idx_block_properties_several; ALTER TABLE block_properties DROP COLUMN several')
    putBlock('holder', 'holds values')
    putBlock('node-a', 'a node')
    const held = { none: 0, one: 1, two: 2, three: 3 }
    for (const [name, count] of Object.entries(held)) {
      field(`f-${name}`, 'holder', name, null)
      for (let i = 0; i < count; i++) value(`v-${name}-${i}`, `f-${name}`, 'node-a', i)
    }
    migrate(v69)

    const marks = db.prepare('SELECT key, several FROM block_properties ORDER BY key').raw().all()
    expect(marks).toEqual([
      ['none', 0],
      ['one', 0],
      ['three', 1],
      ['two', 1],
    ])
    // And the triggers are in: a second value written marks its property.
    value('v-one-1', 'f-one', 'node-a', 1)
    expect(db.prepare("SELECT several FROM block_properties WHERE id = 'f-one'").pluck().get()).toBe(1)
  })
})
