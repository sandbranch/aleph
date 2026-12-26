// The tags' kept lineage (backlog #1526, migration v52): `tag_lineage` and
// `effective_tag_properties`, tables kept by triggers where the baseline had
// views. Each case holds the tables to the rows the two views gave, the
// baseline's own definitions made again here under other names:
// - through the services, on a parcel with a diamond in its tags' lineage, a
//   hidden field and a definition in the trash, then through the writes that
//   move a lineage (a rename, the trash, Extends, a binding, a delete);
// - after a load, which rests the triggers and fills both tables;
// - after each write of two seeded walks made straight to the tables, as a
//   take, a reload or a repair writes them: cycles, two tags of one name,
//   rows replaced, foreign keys off;
// - and the readers' statements seek their rows, with no walk.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database, Statement } from 'better-sqlite3'
import { present } from '@aleph/shared'
import { seeded } from '../../../test-support/writer-workspace.js'
import { openDatabase } from '../db/index.js'
import { BASELINE_SCHEMA } from '../db/schema.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock } from './block-edits.js'
import { hideBlockField } from './value-removal.js'
import type { Ctx } from './context.js'
import { BINDING_TAGS } from './formula-fields.js'
import { BINDERS } from './formula-snapshot-reads.js'
import { createPropertyDefinition } from './property-definitions.js'
import { addTag, deleteTag, renameTag } from './tag-edits.js'
import { setTagExtends } from './tag-extends.js'
import { liveTagIdOf } from './tag-lineage.js'
import { addTagProperty, removeTagProperty, updateTagPropertyRequired } from './tag-schema.js'
import { restoreBlock, trashBlock } from './trash.js'

const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const TAGS = '00000000-0000-0000-0000-000000000004'
const id = (n: number) => `01b2f700-0000-7a00-a000-${n.toString(16).padStart(12, '0')}`

let dir: string
let db: Database
let ctx: Ctx
/** Each statement compiled once for a case: the walk asks the same ones after every write, and compiling them anew took most of its time (backlog #2003). */
let statements: Map<string, Statement>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-tag-lineage-kept-'))
  db = openDatabase(dir)
  ctx = { db, requestOrgSync: () => {} }
  statements = new Map()
  // The two views as the baseline made them, under other names.
  const view = (name: string) => present(new RegExp(`CREATE VIEW ${name} AS[\\s\\S]*?;\\n`).exec(BASELINE_SCHEMA))[0]
  db.exec(view('tag_lineage').replace('VIEW tag_lineage', 'TEMP VIEW tag_lineage_then'))
  db.exec(
    view('effective_tag_properties')
      .replace('VIEW effective_tag_properties', 'TEMP VIEW effective_tag_properties_then')
      .replace('FROM tag_lineage l', 'FROM tag_lineage_then l'),
  )
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const LINEAGE = 'SELECT tag, ancestor, depth FROM tag_lineage ORDER BY 1, 2, 3'
const EFFECTIVE = 'SELECT tag, property_id, required, depth FROM effective_tag_properties ORDER BY 1, 2'
const all = (sql: string): string[] => (db.prepare(sql).raw().all() as unknown[][]).map((r) => r.join(' '))
const stmt = (sql: string): Statement => {
  let made = statements.get(sql)
  if (made === undefined) statements.set(sql, (made = db.prepare(sql)))
  return made
}

/** The snapshot's read of the tags binding a property with none above them binding it, as it stood over the views, each live tag found by a walk of the Tags' rows. */
const BINDERS_THEN =
  'WITH live(id, name) AS (SELECT b.id, b.content FROM placements p JOIN blocks b ON b.id = p.block_id ' +
  `WHERE p.parent_id = '${TAGS}' AND b.content != '' AND b.id NOT IN (SELECT block_id FROM trash)), ` +
  'binds(id, name) AS (SELECT l.id, l.name FROM live l JOIN tag_properties tp ON tp.tag = l.name WHERE tp.property_id = @def) ' +
  'SELECT b.id FROM binds b WHERE NOT EXISTS (SELECT 1 FROM tag_lineage_then tl JOIN binds o ON o.name = tl.ancestor ' +
  'WHERE tl.tag = b.name AND tl.depth > 0) ORDER BY b.id'

const IDS = 'SELECT tag_id, ancestor_id, tag, ancestor, depth FROM tag_lineage ORDER BY 1, 2'
/** Each kept read beside the read it has to answer as. */
const READS = [
  ['tag_lineage', LINEAGE, LINEAGE.replace('tag_lineage', 'tag_lineage_then')],
  ['effective_tag_properties', EFFECTIVE, EFFECTIVE.replace('effective_tag_properties', 'effective_tag_properties_then')],
  ['the kept ids', IDS, IDS.replace('FROM tag_lineage', 'FROM tag_lineage_walk')],
] as const

/** Where the kept tables differ from the views' rows, the kept ids from the walk's, or the snapshot's binders from the read it replaced; `after` names the write. */
function apart(after: string): string[] {
  const out: string[] = []
  const compare = (what: string, kept: unknown[], then: unknown[]): void => {
    const [got, want] = [JSON.stringify(kept), JSON.stringify(then)]
    if (got !== want) out.push(`${what} after ${after}: ${got}, where it was ${want}`)
  }
  for (const def of stmt('SELECT DISTINCT property_id FROM tag_properties').pluck().all() as string[]) {
    compare(`the tags binding ${def}`, stmt(BINDERS).pluck().all({ def }), stmt(BINDERS_THEN).pluck().all({ def }))
  }
  for (const [what, kept, then] of READS) compare(what, stmt(kept).raw().all(), stmt(then).raw().all())
  return out
}

function holds(after: string): void {
  expect(apart(after)).toEqual([])
}

const STAMP = '[2026-11-24 Tue 10:00]'
const head = (lvl: number, title: string, at: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n${extra}:END:\n`

/** Home alone, for the cases that build their tags through the services. */
const BARE = head(1, 'Root', ROOT) + head(2, 'Library', '00000000-0000-0000-0000-000000000002') + head(2, 'Home', HOME)

describe('the kept lineage holds the rows the views gave', () => {
  it('on a parcel with a diamond in its tags’ lineage, a hidden field and a definition in the trash', () => {
    loadWorkspace(db, BARE)
    const made = new Map<string, string>()
    const def = (name: string): string => {
      const at = made.get(name) ?? createPropertyDefinition(ctx, name, 'free', false).id
      made.set(name, at)
      return at
    }
    const parcel = createBlock(ctx, 'Parcel', null, HOME, 'zz1').block.id
    const scratch = createBlock(ctx, 'Scratch', null, HOME, 'zz2').block.id
    // #both extends #left then #right; #left extends #far then #base; #right extends #base: #base is met twice, two steps up.
    const binds: Array<[string, string[]]> = [
      ['base', ['Weight', 'Shared', 'Depot']],
      ['far', ['Origin']],
      ['left', ['Lane', 'Shared']],
      ['right', ['Route', 'Weight']],
      ['both', ['Label']],
      ['other', ['Stamp', 'Lane', 'Seal']],
    ]
    for (const [tag, fields] of binds) {
      addTag(ctx, scratch, tag)
      holds(`#${tag} made`)
      for (const field of fields) {
        addTagProperty(ctx, tag, def(field))
        holds(`#${tag} binding ${field}`)
      }
    }
    const tag = (name: string) => liveTagIdOf(db, name) ?? ''
    setTagExtends(ctx, tag('left'), ['far', 'base'])
    holds('#left extending #far and #base')
    setTagExtends(ctx, tag('right'), ['base'])
    setTagExtends(ctx, tag('both'), ['left', 'right'])
    holds('#both extending #left and #right')
    addTag(ctx, parcel, 'both')
    addTag(ctx, parcel, 'other')
    hideBlockField(ctx, parcel, def('Route'))
    trashBlock(ctx, def('Seal'))
    updateTagPropertyRequired(ctx, 'right', def('Weight'), true)
    holds('a field hidden, a definition trashed and a binding made Required')

    expect(all("SELECT ancestor, depth FROM tag_lineage WHERE tag = 'both' ORDER BY depth, ancestor")).toEqual([
      'both 0',
      'left 1',
      'right 1',
      'base 2',
      'far 2',
    ])
    expect(all("SELECT tag FROM tag_lineage WHERE ancestor = 'base' ORDER BY tag")).toEqual(['base', 'both', 'left', 'right'])
    // #both has Weight from #right, one step up and Required there, where #base binds it two steps up; Shared from #left. Seal went to the trash, and its binding with it.
    const names = new Map([...made].map(([name, at]) => [at, name]))
    const effective = (of: string) =>
      (db.prepare('SELECT property_id, required, depth FROM effective_tag_properties WHERE tag = ?').raw().all(of) as Array<[string, number, number]>)
        .map(([at, required, depth]) => `${present(names.get(at))} ${String(depth)}${required === 1 ? ' required' : ''}`)
        .sort()
    expect(effective('both')).toEqual(['Depot 2', 'Label 0', 'Lane 1', 'Origin 2', 'Route 1', 'Shared 1', 'Weight 1 required'])
    expect(effective('other')).toEqual(['Lane 0', 'Stamp 0'])

    // The writes that move a lineage, each through its service.
    renameTag(ctx, 'left', 'port')
    holds('#left renamed, a tag with tags above and below it')
    expect(all("SELECT ancestor FROM tag_lineage WHERE tag = 'both' AND depth = 1 ORDER BY 1")).toEqual(['port', 'right'])
    trashBlock(ctx, tag('right'))
    holds('#right trashed')
    expect(effective('both')).toEqual(['Depot 2', 'Label 0', 'Lane 1', 'Origin 2', 'Shared 1', 'Weight 2'])
    restoreBlock(
      ctx,
      tag('right') === '' ? present(db.prepare("SELECT id FROM blocks WHERE content = 'right'").pluck().get() as string | undefined) : tag('right'),
    )
    holds('#right restored')
    removeTagProperty(ctx, 'port', def('Shared'))
    holds('#port no longer binding Shared')
    expect(effective('both')).toContain('Shared 2')
    setTagExtends(ctx, tag('both'), ['right'])
    holds('#both extending #right alone')
    deleteTag(ctx, 'far')
    holds('#far deleted')
    renameTag(ctx, 'other', 'spare')
    holds('#other renamed, a tag no link names')
    expect(effective('spare')).toEqual(['Lane 0', 'Stamp 0'])
    expect(effective('other')).toEqual([])
  })

  it('after a load, which rests the triggers and fills both tables once the tree is in', () => {
    const [weight, lane, label] = [id(1), id(2), id(3)]
    const fields = (lvl: number, at: string, ...refs: Array<[string, string]>) =>
      head(lvl, 'Fields', at, ':KIND: fields\n') + refs.map(([to, name]) => `${'*'.repeat(lvl + 1)} [[ref:${to}][${name}]]\n`).join('')
    const source =
      BARE +
      head(3, 'A parcel  :both:', id(20)) +
      head(2, 'Tags', TAGS) +
      head(3, 'base', id(10)) +
      fields(4, id(11), [weight, 'Weight']) +
      head(3, 'left', id(12), ':EXTENDS: base\n') +
      fields(4, id(13), [lane, 'Lane']) +
      head(3, 'right', id(14), ':EXTENDS: base\n') +
      fields(4, id(15), [weight, 'Weight']) +
      // #both extends a tag no heading holds: the load makes its block, after the fill.
      head(3, 'both', id(16), ':EXTENDS: left right elsewhere\n') +
      fields(4, id(17), [label, 'Label']) +
      head(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
      head(3, 'Weight', weight) +
      head(3, 'Lane', lane) +
      head(3, 'Label', label)
    loadWorkspace(db, source)
    holds('a load')
    expect(all("SELECT ancestor, depth FROM tag_lineage WHERE tag = 'both' ORDER BY depth, ancestor")).toEqual([
      'both 0',
      'elsewhere 1',
      'left 1',
      'right 1',
      'base 2',
    ])
    expect(all("SELECT property_id, depth FROM effective_tag_properties WHERE tag = 'both' ORDER BY 1")).toEqual([`${weight} 1`, `${lane} 1`, `${label} 0`])
    // The triggers are back: a write after the load is kept.
    renameTag(ctx, 'base', 'ground')
    holds('a rename after the load')
    expect(all("SELECT tag FROM tag_lineage WHERE ancestor = 'ground' ORDER BY 1")).toEqual(['both', 'ground', 'left', 'right'])
    // A second load, over an index that holds a lineage already.
    loadWorkspace(db, source)
    holds('a second load')
    expect(all("SELECT tag FROM tag_lineage WHERE ancestor = 'base' ORDER BY 1")).toEqual(['base', 'both', 'left', 'right'])
  })

  // A case for each seed, so that neither carries the other's time.
  it.each([0x1526, 0x52])('after each write of a seeded walk made straight to the tables, seed %i', (seed) => {
    const blocks = ['t0', 't1', 't2', 't3', 't4', 't5', 't6']
    const defs = ['d0', 'd1', 'd2']
    // Two tags can hold one name, and a tag can hold none.
    const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'alpha', 'beta', '']
    const parents = [TAGS, TAGS, TAGS, HOME, null]
    loadWorkspace(db, BARE)
    const random = seeded(seed)
    const pick = <T>(of: readonly T[]): T => present(of[Math.floor(random() * of.length)])
    const run = (sql: string, ...args: unknown[]) => stmt(sql).run(...args)
    for (const d of defs) {
      run('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 0, 0)', d, d)
      run('INSERT INTO property_definitions (id, created_at, updated_at) VALUES (?, 0, 0)', d)
    }
    const place = (parent: string | null) =>
      run("INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, 'a', 0)", `p-${String(random())}`, pick(blocks), parent)
    const bind = (how: string, required: number) =>
      run(`${how} INTO tag_properties (tag, property_id, position, created_at, required) VALUES (?, ?, 0, 0, ?)`, pick(names), pick(defs), required)
    const link = (how: string) => run(`${how} INTO tag_extends (tag_id, parent_id, position) VALUES (?, ?, 0)`, pick(blocks), pick(blocks))
    // Each write with its weight: the ones that build a lineage come more often than the ones that take it down.
    const writes: Array<[number, () => unknown]> = [
      [5, () => run('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 0, 0)', pick(blocks), pick(names))],
      [1, () => run('INSERT OR REPLACE INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 0, 0)', pick(blocks), pick(names))],
      [1, () => run('DELETE FROM blocks WHERE id = ?', pick(blocks))],
      [5, () => run('UPDATE blocks SET content = ? WHERE id = ?', pick(names), pick(blocks))],
      [6, () => place(TAGS)],
      [1, () => place(pick(parents))],
      [1, () => run('DELETE FROM placements WHERE block_id = ? AND parent_id IS ?', pick(blocks), pick(parents))],
      [1, () => run('UPDATE placements SET parent_id = ? WHERE block_id = ? AND parent_id IS ?', pick(parents), pick(blocks), pick(parents))],
      [1, () => run('UPDATE placements SET block_id = ? WHERE block_id = ? AND parent_id IS ?', pick(blocks), pick(blocks), pick(parents))],
      [2, () => run('INSERT INTO trash (block_id, trashed_at) VALUES (?, 0)', pick(blocks))],
      [3, () => run('DELETE FROM trash WHERE block_id = ?', pick(blocks))],
      [9, () => link('INSERT')],
      [1, () => link('INSERT OR IGNORE')],
      [1, () => link('INSERT OR REPLACE')],
      [2, () => run('DELETE FROM tag_extends WHERE tag_id = ? AND parent_id = ?', pick(blocks), pick(blocks))],
      [1, () => run('DELETE FROM tag_extends WHERE tag_id = ?', pick(blocks))],
      [1, () => run('UPDATE tag_extends SET parent_id = ? WHERE tag_id = ? AND parent_id = ?', pick(blocks), pick(blocks), pick(blocks))],
      [1, () => run('UPDATE tag_extends SET tag_id = ? WHERE tag_id = ? AND parent_id = ?', pick(blocks), pick(blocks), pick(blocks))],
      [6, () => bind('INSERT', random() < 0.3 ? 1 : 0)],
      [1, () => bind('INSERT OR REPLACE', random() < 0.5 ? 1 : 0)],
      [2, () => run('DELETE FROM tag_properties WHERE tag = ? AND property_id = ?', pick(names), pick(defs))],
      [2, () => run('UPDATE tag_properties SET required = 1 - required WHERE tag = ? AND property_id = ?', pick(names), pick(defs))],
      [1, () => run('UPDATE tag_properties SET tag = ? WHERE tag = ?', pick(names), pick(names))],
      [1, () => run('UPDATE tag_properties SET property_id = ? WHERE tag = ? AND property_id = ?', pick(defs), pick(names), pick(defs))],
      [1, () => db.pragma(`foreign_keys = ${random() < 0.5 ? 'ON' : 'OFF'}`)],
    ]
    const weighed = writes.flatMap(([weight, write], at) => Array.from({ length: weight }, () => ({ at, write })))
    let landed = 0
    const seen = { rows: 0, deep: 0, bound: 0 }
    const wrong: string[] = []
    for (let step = 0; step < 1500; step++) {
      const { at, write } = pick(weighed)
      try {
        write()
        landed++
      } catch {
        // why: a write the tables refuse (a key held already, a foreign key) changes nothing, and the walk goes on.
      }
      wrong.push(...apart(`write ${String(at)} at step ${String(step)} of seed ${seed.toString(16)}`))
      // The first write that leaves them apart is the one to read.
      if (wrong.length > 0) break
      const rows = stmt('SELECT COUNT(*), COALESCE(MAX(depth), 0) FROM tag_lineage').raw().get() as [number, number]
      seen.rows = Math.max(seen.rows, rows[0])
      seen.deep = Math.max(seen.deep, rows[1])
      seen.bound = Math.max(seen.bound, stmt('SELECT COUNT(*) FROM effective_tag_properties WHERE depth > 0').pluck().get() as number)
    }
    db.pragma('foreign_keys = ON')
    expect(wrong).toEqual([])
    // The walk reached lineages worth holding: tags several links deep, and properties had through a link.
    expect(landed).toBeGreaterThan(800)
    expect(seen.rows).toBeGreaterThan(8)
    expect(seen.deep).toBeGreaterThan(2)
    expect(seen.bound).toBeGreaterThan(1)
  })
})

describe('a statement naming the kept lineage', () => {
  it('seeks its rows by an index, with no walk of the tags', () => {
    loadWorkspace(db, BARE)
    const plan = (sql: string): string[] => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((r) => r.detail)
    const reads = [
      "SELECT tag FROM tag_lineage WHERE ancestor = 'x'",
      "SELECT ancestor FROM tag_lineage WHERE tag = 'x'",
      "SELECT 1 FROM block_tags bt WHERE bt.tag IN (SELECT tag FROM tag_lineage WHERE ancestor = 'x')",
      "SELECT property_id FROM effective_tag_properties WHERE tag = 'x' ORDER BY property_id",
      "SELECT tag FROM effective_tag_properties WHERE property_id = 'x'",
      BINDING_TAGS.replaceAll('@def', "'x'"),
      BINDERS.replaceAll('@def', "'x'"),
    ]
    for (const sql of reads) {
      const steps = plan(sql).filter((d) => /tag_lineage|effective_tag_properties|tag_properties|\b(l|tp|k|tl|up)\b/.test(d))
      expect(steps.length, sql).toBeGreaterThan(0)
      for (const step of steps) expect(step, sql).toMatch(/^SEARCH /)
      expect(plan(sql).join('\n'), sql).not.toMatch(/RECURSIVE|CO-ROUTINE|MATERIALIZE/)
    }
  })
})
