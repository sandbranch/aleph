// The SQL of a node's places (`node-places.ts`, docs/plans/values-as-places.md):
// each export against a hand count on a small workspace, and the plans of a
// walk up and a walk down built from the arms, which read no large table whole.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../db/index.js'
import { partialIndexes, planOf, wholeScans } from '../db/whole-scans.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { trashBlock } from './trash.js'
import {
  everyFieldBelowArm,
  fieldAboveArm,
  fieldCount,
  fieldCountSql,
  fieldHolders,
  firstLiveFieldHolder,
  FIELD_HOLDERS_SQL,
  hasRowSql,
  inField,
  inFieldSql,
  ownBelow,
  ownFieldsBelowArm,
  rowsAboveArm,
  rowsBelowArm,
} from './node-places.js'

const STAMP = '[2026-11-25 Wed 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const outline = (lvl: number) => `${'*'.repeat(lvl)} Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n`
const property = (lvl: number, name: string, def: string) => `${'*'.repeat(lvl)} ${name}\n:PROPERTIES:\n:PROPERTY: ${def}\n:END:\n`
const line = (lvl: number, id: string, label: string) => `${'*'.repeat(lvl)} [[id:${id}][${label}]]\n`
const id = (n: number) => `0b000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`

const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const HOME = '00000000-0000-0000-0000-000000000008'
const DEFINITIONS = '00000000-0000-0000-0000-000000000005'
const GARDEN = id(1)
const TYPED = id(2)
const UNDER_TYPED = id(3)
const ROW = id(4)
const ORCHARD = id(5)
const SHARED = id(6)
const PEOPLE = id(7)
const PICKED = id(8)
const UNDER_PICKED = id(9)
const PLAIN = id(10)
const REMARK = id(11)
const KEEPER = id(12)
const MOTTO = id(13)

// A garden whose `remark` holds a typed value with a row under it, whose
// `keeper` holds a node with a row of its own, and whose `motto` holds a
// node made in a field that an orchard's `motto` holds too.
const SOURCE =
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'A garden', GARDEN) +
  outline(4) +
  property(5, 'remark', REMARK) +
  h(6, 'Dry by August', TYPED) +
  h(7, 'the far bed first', UNDER_TYPED) +
  property(5, 'keeper', KEEPER) +
  line(6, PICKED, 'Ines Prado') +
  property(5, 'motto', MOTTO) +
  h(6, 'Water at dusk', SHARED) +
  h(4, 'A row of the garden', ROW) +
  h(3, 'An orchard', ORCHARD) +
  outline(4) +
  property(5, 'motto', MOTTO) +
  line(6, SHARED, 'Water at dusk') +
  h(3, 'People', PEOPLE) +
  h(4, 'Ines Prado', PICKED) +
  h(5, 'keeps bees', UNDER_PICKED) +
  h(3, 'A plain row', PLAIN) +
  h(2, 'Properties', DEFINITIONS) +
  h(3, 'remark', REMARK, ':TYPE: free\n') +
  h(3, 'keeper', KEEPER, ':TYPE: free\n') +
  h(3, 'motto', MOTTO, ':TYPE: free\n')

function withDb(fn: (db: Database, ctx: Ctx) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-node-places-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, SOURCE)
    fn(db, { db, requestOrgSync: () => {} })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const sorted = (ids: readonly string[]) => [...ids].sort()
const up = (extraRows = '', extraFields = '') =>
  `WITH RECURSIVE up(id) AS (SELECT ? UNION ${rowsAboveArm('up', extraRows)} UNION ${fieldAboveArm('up', extraFields)}) SELECT id FROM up`
const down = (fields: string) => `WITH RECURSIVE sub(id) AS (SELECT ? UNION ${rowsBelowArm('sub')} UNION ${fields}) SELECT id FROM sub`
const all = (db: Database, sql: string, ...args: unknown[]) => db.prepare(sql).pluck().all(...args) as string[]

describe('a node’s places, read from both tables', () => {
  it('loads the workspace it describes', () =>
    { withDb(db => {
      const rows = (block: string) => db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?').pluck().get(block)
      const values = (block: string) => db.prepare('SELECT COUNT(*) FROM block_property_values WHERE ref_block_id = ?').pluck().get(block)
      expect([rows(TYPED), values(TYPED)]).toEqual([0, 1])
      expect([rows(SHARED), values(SHARED)]).toEqual([0, 2])
      // A node with a row that a field holds too is in two places: the Library files it.
      expect([rows(PICKED), values(PICKED)]).toEqual([2, 1])
      expect(sorted(all(db, 'SELECT parent_id FROM placements WHERE block_id = ?', PICKED))).toEqual(sorted([LIBRARY, PEOPLE]))
      expect([rows(PLAIN), values(PLAIN)]).toEqual([1, 0])
      expect(db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(UNDER_TYPED)).toBe(TYPED)
    }) })

  it('counts the fields that hold a node, and says whether one does', () =>
    { withDb(db => {
      expect([TYPED, SHARED, PICKED, PLAIN].map(block => fieldCount(db, block))).toEqual([1, 2, 1, 0])
      expect([TYPED, SHARED, PICKED, PLAIN].map(block => inField(db, block))).toEqual([true, true, true, false])
      const read = db.prepare(`SELECT ${fieldCountSql('b.id')} AS fields, ${inFieldSql('b.id')} AS held, ${hasRowSql('b.id')} AS row FROM blocks b WHERE b.id = ?`)
      expect(read.get(TYPED)).toEqual({ fields: 1, held: 1, row: 0 })
      expect(read.get(SHARED)).toEqual({ fields: 2, held: 1, row: 0 })
      expect(read.get(PICKED)).toEqual({ fields: 1, held: 1, row: 1 })
      expect(read.get(PLAIN)).toEqual({ fields: 0, held: 0, row: 1 })
    }) })

  it('names a node’s holders, each once, and the first of them out of the Trash', () =>
    { withDb((db, ctx) => {
      expect(sorted(fieldHolders(db, SHARED))).toEqual(sorted([GARDEN, ORCHARD]))
      expect(sorted(all(db, FIELD_HOLDERS_SQL, SHARED))).toEqual(sorted([GARDEN, ORCHARD]))
      expect(fieldHolders(db, TYPED)).toEqual([GARDEN])
      expect(fieldHolders(db, PLAIN)).toEqual([])
      expect(firstLiveFieldHolder(db, TYPED)).toBe(GARDEN)
      expect(firstLiveFieldHolder(db, SHARED)).toBe(GARDEN)
      expect(firstLiveFieldHolder(db, PLAIN)).toBeNull()
      // The holder whose id sorts first wins, whichever value was made first:
      // the files carry ids, and a load stamps every value with one time, so a
      // value's age is lost at every open (backlog #1994).
      db.prepare(
        `UPDATE block_property_values SET created_at = created_at - 1000
          WHERE ref_block_id = ? AND property_id IN (SELECT id FROM block_properties WHERE block_id = ?)`,
      ).run(SHARED, ORCHARD)
      expect(firstLiveFieldHolder(db, SHARED)).toBe(GARDEN)
      trashBlock(ctx, GARDEN)
      expect(firstLiveFieldHolder(db, SHARED)).toBe(ORCHARD)
      trashBlock(ctx, ORCHARD)
      expect(firstLiveFieldHolder(db, SHARED)).toBeNull()
    }) })

  it('walks up through a field only from a node with no row of its own', () =>
    { withDb(db => {
      expect(sorted(all(db, up(), UNDER_TYPED))).toEqual(sorted([UNDER_TYPED, TYPED, GARDEN, HOME, ROOT]))
      expect(sorted(all(db, up(), SHARED))).toEqual(sorted([SHARED, GARDEN, ORCHARD, HOME, ROOT]))
      // The picked node climbs its row: the garden that holds it is no parent of it.
      expect(sorted(all(db, up(), UNDER_PICKED))).toEqual(sorted([UNDER_PICKED, PICKED, PEOPLE, LIBRARY, HOME, ROOT]))
      // Each arm's further condition.
      expect(sorted(all(db, up(`p.parent_id != '${HOME}'`), UNDER_TYPED))).toEqual(sorted([UNDER_TYPED, TYPED, GARDEN]))
      expect(sorted(all(db, up('', `bp.block_id != '${GARDEN}'`), SHARED))).toEqual(sorted([SHARED, ORCHARD, HOME, ROOT]))
    }) })

  it('walks down to the values that live in a field, or to every value', () =>
    { withDb(db => {
      const own = sorted([GARDEN, ROW, TYPED, UNDER_TYPED, SHARED])
      expect(sorted(all(db, down(ownFieldsBelowArm('sub')), GARDEN))).toEqual(own)
      expect(sorted(ownBelow(db, GARDEN))).toEqual(own)
      expect(sorted(ownBelow(db, ORCHARD))).toEqual(sorted([ORCHARD, SHARED]))
      expect(ownBelow(db, PLAIN)).toEqual([PLAIN])
      expect(sorted(all(db, down(everyFieldBelowArm('sub')), GARDEN))).toEqual(sorted([...own, PICKED, UNDER_PICKED]))
      // Each arm's further condition.
      expect(sorted(all(db, down(ownFieldsBelowArm('sub', `v.ref_block_id != '${TYPED}'`)), GARDEN))).toEqual(sorted([GARDEN, ROW, SHARED]))
      expect(sorted(all(db, down(everyFieldBelowArm('sub', `v.ref_block_id != '${PICKED}'`)), GARDEN))).toEqual(own)
      expect(
        sorted(all(db, `WITH RECURSIVE sub(id) AS (SELECT ? UNION ${rowsBelowArm('sub', `p.block_id != '${UNDER_PICKED}'`)}) SELECT id FROM sub`, PEOPLE)),
      ).toEqual(sorted([PEOPLE, PICKED]))
    }) })

  it('reads no large table whole, walking up or down', () =>
    { withDb(db => {
      const partial = partialIndexes(db)
      for (const sql of [up(), down(ownFieldsBelowArm('sub')), down(everyFieldBelowArm('sub')), FIELD_HOLDERS_SQL]) {
        const plan = planOf(db, sql, [GARDEN])
        expect(plan.length).toBeGreaterThan(0)
        expect(wholeScans(sql, plan, partial)).toEqual([])
      }
    }) })
})
