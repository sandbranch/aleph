// Writing the workspace from outside (docs/engine.md, Writing the workspace
// from outside): a field whose values are nodes takes a value by its ref, and
// text is refused (docs/plans/one-field-type-for-writing.md, step 13).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { LIBRARY_BLOCK_ID, type WorkspaceOp } from '@aleph/shared'
import { getBlockProperties } from './block-properties.js'
import { addFieldValue, applyOp } from './workspace-ops.js'

const STAMP = '[2026-11-24 Tue 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `wo000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const FILM = id(1)
const DIRECTOR_NODE = id(2)
const DIRECTOR = id(10)
const NOTE = id(11)

const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, 'A film', FILM) +
  h(3, 'Lena Varga', DIRECTOR_NODE) +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'director', DIRECTOR, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n') +
  h(3, 'remark', NOTE, ':TYPE: free\n:MULTI: false\n')

let dir: string
let db: Database
const ctx = (): Ctx => ({ db, requestOrgSync: () => {} })
const valuesOf = (field: string) => (getBlockProperties(ctx(), FILM).find((p) => p.key === field)?.values ?? []).map((v) => v.refBlockId)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-workspace-ops-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('a field value written from outside', () => {
  it('is refused as text by a field whose values are nodes, and writes nothing', () => {
    const blocks = db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()
    expect(() => {
      addFieldValue(ctx(), FILM, 'director', 'Lena Varga', new Map())
    }).toThrow(/takes a node: give it by "ref"/u)
    expect(valuesOf('director')).toEqual([])
    expect(db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()).toBe(blocks)
  })

  it('is written as a pick by its ref in a field whose values are nodes', () => {
    addFieldValue(ctx(), FILM, 'director', { ref: DIRECTOR_NODE }, new Map())
    expect(valuesOf('director')).toEqual([DIRECTOR_NODE])
  })

  it('is written as text in a freeform field, as before', () => {
    addFieldValue(ctx(), FILM, 'remark', 'seen twice', new Map())
    const values = getBlockProperties(ctx(), FILM).find((p) => p.key === 'remark')?.values ?? []
    // One value, its own block holding the text as written, as the field's editor makes it (MB9, docs/test-audit.md).
    expect(values).toHaveLength(1)
    expect(
      db
        .prepare('SELECT content FROM blocks WHERE id = ?')
        .pluck()
        .get(values[0]?.refBlockId ?? ''),
    ).toBe('seen twice')
  })
})

describe('the ops a script or a connection writes through (MB10, MA15)', () => {
  const HOME = '00000000-0000-0000-0000-000000000008'
  const run = (op: WorkspaceOp, named = new Map<string, string>()) => applyOp(ctx(), op, named)
  const row = (id: string) =>
    db.prepare('SELECT content, note, task_state AS task, closed_at AS closed, created_at AS created FROM blocks WHERE id = ?').get(id) as {
      content: string
      note: string
      task: string | null
      closed: number | null
      created: number
    }
  const tagsOf = (blockId: string) => db.prepare('SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag').pluck().all(blockId) as string[]
  const parentOf = (blockId: string) => db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(blockId)
  const made = (text: string) => db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().get(text) as string

  it('names a row an add made, and a later op in the batch reaches it by $name', () => {
    const named = new Map<string, string>()
    run({ op: 'add', parent: HOME, text: 'Plan', as: 'plan' }, named)
    run({ op: 'add', parent: '$plan', text: 'Step one' }, named)
    expect(parentOf(made('Step one'))).toBe(made('Plan'))
    run({ op: 'note', id: '$plan', note: 'the plan, in a line' }, named)
    expect(row(made('Plan')).note).toBe('the plan, in a line')
    expect(() => run({ op: 'note', id: '$nowhere', note: 'x' }, named)).toThrow(/no node named \$nowhere/u)
  })

  it('refuses an id it cannot tell in the words the MCP uses', () => {
    const note = (ref: string) => () => run({ op: 'note', id: ref, note: 'x' })
    expect(note(FILM.slice(0, 4))).toThrow(`“${FILM.slice(0, 4)}” is too short for an id: give 8 characters or more.`)
    expect(note('ffffffff')).toThrow('no node has an id starting “ffffffff”.')
    expect(note(FILM.slice(0, 8))).toThrow(`more than one node has an id starting “${FILM.slice(0, 8)}”: give more of it.`)
  })

  it("writes a row's note, a tag and its removal", () => {
    run({ op: 'note', id: FILM, note: 'seen at the cinema' })
    expect(row(FILM).note).toBe('seen at the cinema')
    run({ op: 'tag', id: FILM, tag: 'watched' })
    run({ op: 'tag', id: FILM, tag: 'favourite' })
    expect(tagsOf(FILM)).toEqual(['favourite', 'watched'])
    run({ op: 'untag', id: FILM, tag: 'watched' })
    expect(tagsOf(FILM)).toEqual(['favourite'])
  })

  it('gives a field a text value and a node by its ref, and takes every value of it away', () => {
    expect(run({ op: 'field', id: FILM, field: 'remark', value: 'seen twice' })).toContain('remark of')
    expect(valuesOf('remark')).toHaveLength(1)
    run({ op: 'field', id: FILM, field: 'director', ref: DIRECTOR_NODE })
    expect(valuesOf('director')).toEqual([DIRECTOR_NODE])
    expect(() => run({ op: 'field', id: FILM, field: 'remark' })).toThrow(/takes a value or a ref/u)
    expect(run({ op: 'unfield', id: FILM, field: 'director' })).toContain('1 value(s) gone')
    expect(valuesOf('director')).toEqual([])
    expect(run({ op: 'unfield', id: FILM, field: 'director' })).toContain('0 value(s) gone')
    expect(() => run({ op: 'unfield', id: FILM, field: 'no such field' })).toThrow(/no property named “no such field”/u)
  })

  it('ticks a row, with the day it closed when given, and unticks it', () => {
    run({ op: 'tick', id: FILM, on: '2026-10-18 09:30' })
    expect(row(FILM).task).toBe('done')
    expect(row(FILM).closed).toBe(new Date(2026, 9, 18, 9, 30).getTime())
    run({ op: 'untick', id: FILM })
    expect(row(FILM).task).toBe('todo')
    run({ op: 'tick', id: FILM })
    expect(row(FILM).task).toBe('done')
    expect(() => run({ op: 'tick', id: FILM, on: 'last Tuesday' })).toThrow(/is no time/u)
  })

  it('defines a field on a tag with its options, refuses a name already taken, and sets its settings', () => {
    run({ op: 'define', tag: 'film', field: 'rating', type: 'free', multi: false, options: ['good', 'bad'] })
    const def = db
      .prepare("SELECT d.id AS id, d.multi AS multi, d.values_mode AS mode FROM property_definitions d JOIN blocks b ON b.id = d.id WHERE b.content = 'rating'")
      .get() as { id: string; multi: number; mode: string }
    expect(def.multi).toBe(0)
    expect(def.mode).toBe('fixed')
    const options = db
      .prepare(
        "SELECT b.content FROM blocks c JOIN placements cp ON cp.block_id = c.id JOIN placements p ON p.parent_id = c.id JOIN blocks b ON b.id = p.block_id WHERE cp.parent_id = ? AND c.kind = 'options' ORDER BY p.position",
      )
      .pluck()
      .all(def.id)
    expect(options).toEqual(['good', 'bad'])
    expect(db.prepare('SELECT COUNT(*) FROM tag_properties WHERE tag = ? AND property_id = ?').pluck().get('film', def.id)).toBe(1)
    expect(() => run({ op: 'define', tag: 'film', field: 'rating' })).toThrow(/a property named “rating” exists already/u)
    // A field defined with no word on it holds one value.
    run({ op: 'define', tag: 'film', field: 'mood' })
    expect(db.prepare("SELECT d.multi FROM property_definitions d JOIN blocks b ON b.id = d.id WHERE b.content = 'mood'").pluck().get()).toBe(0)
    expect(run({ op: 'definition', field: 'rating', multi: true, partOf: true })).toBe('rating: multi true, part of true')
    const after = db.prepare('SELECT multi, part_of AS partOf FROM property_definitions WHERE id = ?').get(def.id)
    expect(after).toEqual({ multi: 1, partOf: 1 })
    expect(() => run({ op: 'definition', field: 'no such field' })).toThrow(/no property named “no such field”/u)
  })

  it('files a page in the Library by the time it was made, not by when it was added', () => {
    // A tagged page is filed in the Library, which keeps its pages in the order they were made.
    run({ op: 'add', parent: HOME, text: 'Later page', tags: ['kept'], created: '2026-03-10' })
    run({ op: 'add', parent: HOME, text: 'Earlier page', tags: ['kept'], created: '2026-01-05' })
    run({ op: 'add', parent: HOME, text: 'Middle page', tags: ['kept'], created: '2026-02-01 08:00' })
    const order = db
      .prepare("SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.content LIKE '% page' ORDER BY p.position")
      .pluck()
      .all(LIBRARY_BLOCK_ID)
    expect(order).toEqual(['Earlier page', 'Middle page', 'Later page'])
    expect(row(made('Middle page')).created).toBe(new Date(2026, 1, 1, 8, 0).getTime())
  })
})
