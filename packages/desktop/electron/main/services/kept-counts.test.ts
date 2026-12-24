// EA8's kept counts (docs/plans/ea8-search-kept-current.md, §7): after each
// write of the writer's cases and of its random walk, settled, `tag_carriers`
// equals a count of each tag's live, placed carriers through its lineage,
// and `block_places` the clone rule's count of every block placed or named by
// a value, made from the tables (`recountPlaces`); and a load of the file the
// walk leaves fills them as the walk kept them. Since EA15b part 9 the clone
// rule reads `block_places` (`batchPlaceCounts`), and a node many values name
// is counted again from its values' index.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { DIRECTOR, FILM, NOTE_TAG, PERSON, PROJECT, SOURCE, STATUS, STEP, TASK, WRITE, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { changedOutside, reloadInSlices, rowsToChange } from '../../../test-support/outside-reload.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { addTag, deleteTag, renameTag } from './tag-edits.js'
import { updateBlock } from './block-edits.js'
import { addPropertyValue } from './block-properties.js'
import { hideBlockField } from './value-removal.js'
import { promoteAdhocKey, unpromoteAdhocKey } from './adhoc-properties.js'
import type { Ctx } from './context.js'
import { settleCounts } from './kept-counts.js'
import { batchPlaceCounts, linkOnlyRow } from './clone-rule.js'
import { counted, flatBetween } from '../../../test-support/counted.js'
import { partialIndexes, planOf, wholeScans } from '../db/whole-scans.js'
import { ESTADO, HOLDERS, LOOSE, NAMED, holder, namedSource } from '../../../test-support/named-node.js'
import { fieldRowId } from './tag-fields.js'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, present } from '@aleph/shared'
import { setTagExtends } from './tag-extends.js'
import { restoreBlock, trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-kept-counts-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The index as a session holds it: the writer's triggers and the trash's watch. */
function session(): Ctx {
  const writer = new OrgWriter(db)
  writer.install()
  writer.render()
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  return { db, requestOrgSync: () => { trashHeld.settle() } }
}

/** Each tag's live, placed carriers, through its lineage, counted from the tables. */
function carriersCounted(on: Database): string[] {
  const ancestors = new Map<string, string[]>()
  for (const { tag, ancestor } of on.prepare('SELECT tag, ancestor FROM tag_lineage').all() as Array<{ tag: string; ancestor: string }>) {
    ancestors.set(tag, [...(ancestors.get(tag) ?? []), ancestor])
  }
  const live = new Set(
    on
      .prepare('SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND EXISTS (SELECT 1 FROM placements WHERE block_id = blocks.id)')
      .pluck()
      .all() as string[],
  )
  const carriers = new Map<string, Set<string>>()
  for (const { block_id, tag } of on.prepare('SELECT block_id, tag FROM block_tags').all() as Array<{ block_id: string; tag: string }>) {
    if (!live.has(block_id)) continue
    for (const a of ancestors.get(tag) ?? [tag]) carriers.set(a, (carriers.get(a) ?? new Set()).add(block_id))
  }
  return [...carriers].map(([tag, ids]) => `${tag} ${ids.size}`).sort()
}

function carriersKept(on: Database): string[] {
  settleCounts(on)
  return (on.prepare('SELECT tag, count FROM tag_carriers').all() as Array<{ tag: string; count: number }>).map(r => `${r.tag} ${r.count}`).sort()
}

/**
 * Each id's places and whether the Library files it, counted from the tables
 * as the clone rule counted them before it read `block_places` (EA15b part
 * 9): its placements under a live parent, its stand-ins', and the values
 * naming it on a holder out of the Trash.
 */
function recountPlaces(on: Database, ids: readonly string[]): Map<string, { places: number; filed: boolean }> {
  const out = new Map<string, { places: number; filed: boolean }>()
  for (const id of ids) out.set(id, { places: 0, filed: false })
  const list = JSON.stringify([...new Set(ids)])
  for (const [id, places, filed] of on
    .prepare(
      `SELECT block_id,
              SUM(CASE WHEN parent_id IS NOT ? AND parent_id IS NOT ? AND parent_id NOT IN (SELECT block_id FROM trash) THEN 1 ELSE 0 END),
              MAX(CASE WHEN parent_id = ? THEN 1 ELSE 0 END)
         FROM placements WHERE block_id IN (SELECT value FROM json_each(?)) GROUP BY block_id`,
    )
    .raw()
    .all(LIBRARY_BLOCK_ID, FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, list) as Array<[string, number | null, number | null]>) {
    out.set(id, { places: places ?? 0, filed: filed === 1 })
  }
  for (const [target, places] of on
    .prepare(
      `SELECT l.target,
              SUM(CASE WHEN p.parent_id IS NOT ? AND p.parent_id IS NOT ? AND p.parent_id NOT IN (SELECT block_id FROM trash) THEN 1 ELSE 0 END)
         FROM block_links l JOIN blocks b ON b.id = l.source_id JOIN placements p ON p.block_id = b.id
        WHERE l.target IN (SELECT value FROM json_each(?)) AND l.kind IN ('id', 'ref') AND l.source_kind = 'block' AND l.sole = 1
          AND b.id != l.target AND ${linkOnlyRow('b')}
        GROUP BY l.target, b.id`,
    )
    .raw()
    .all(LIBRARY_BLOCK_ID, FAVORITES_BLOCK_ID, list) as Array<[string, number | null]>) {
    present(out.get(target)).places += places ?? 0
  }
  for (const [id, n] of on
    .prepare(
      `SELECT v.ref_block_id, COUNT(*) FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
        WHERE v.ref_block_id IN (SELECT value FROM json_each(?)) AND bp.block_id NOT IN (SELECT block_id FROM trash)
        GROUP BY v.ref_block_id`,
    )
    .raw()
    .all(list) as Array<[string, number]>) {
    present(out.get(id)).places += n
  }
  return out
}

/** The places and filing of every block placed or named by a value, counted from the tables. */
function placesCounted(on: Database): string[] {
  const ids = on
    .prepare('SELECT block_id FROM placements UNION SELECT ref_block_id FROM block_property_values WHERE ref_block_id IS NOT NULL')
    .pluck()
    .all() as string[]
  return [...recountPlaces(on, ids)].map(([id, c]) => `${id} ${c.places} ${c.filed ? 1 : 0}`).sort()
}

function placesKept(on: Database): string[] {
  settleCounts(on)
  return (on.prepare('SELECT block_id, places, filed FROM block_places').all() as Array<{ block_id: string; places: number; filed: number }>)
    .map(r => `${r.block_id} ${r.places} ${r.filed}`)
    .sort()
}

/** Each node a value names, by the definition of the field holding the value, counted from the tables. */
function valueFieldsCounted(on: Database): string[] {
  return (
    on
      .prepare(
        `SELECT v.ref_block_id AS node, coalesce(bp.property_id, '') AS definition, COUNT(*) AS count FROM block_property_values v
           JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id IS NOT NULL GROUP BY 1, 2`,
      )
      .all() as Array<{ node: string; definition: string; count: number }>
  )
    .map(r => `${r.node} ${r.definition} ${r.count}`)
    .sort()
}

function valueFieldsKept(on: Database): string[] {
  return (on.prepare('SELECT node, definition, count FROM value_fields').all() as Array<{ node: string; definition: string; count: number }>)
    .map(r => `${r.node} ${r.definition} ${r.count}`)
    .sort()
}

/** What differs between a kept count and its recount, spelled out; empty when they agree. */
function differences(label: string): string {
  const out: string[] = []
  for (const [what, kept, counted] of [
    ['tag carriers', carriersKept(db), carriersCounted(db)],
    ['places', placesKept(db), placesCounted(db)],
    ['value fields', valueFieldsKept(db), valueFieldsCounted(db)],
  ] as const) {
    const onlyKept = kept.filter(x => !counted.includes(x))
    const onlyCounted = counted.filter(x => !kept.includes(x))
    if (onlyKept.length > 0 || onlyCounted.length > 0) out.push(`${label}, ${what}: kept ${onlyKept.join(', ')}; counted ${onlyCounted.join(', ')}`)
  }
  return out.join('\n')
}

describe('the kept counts', () => {
  it('a load fills', () => {
    expect(carriersKept(db)).toEqual(carriersCounted(db))
    expect(placesKept(db)).toEqual(placesCounted(db))
    expect(valueFieldsKept(db)).toEqual(valueFieldsCounted(db))
    expect(carriersKept(db).length).toBeGreaterThan(0)
    expect(valueFieldsKept(db).length).toBeGreaterThan(0)
  })

  // v47's triggers (EA15b part 9): a field row deleted counts its values off
  // before it goes, so those its foreign key deletes after it change
  // nothing; a field row bound to another definition moves its values'
  // counts with it.
  it('a field row deleted with its values, and one bound to another definition, move value_fields as a count does', () => {
    const ctx = session()
    const statusRow = db.prepare('SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?').pluck().get(WRITE, STATUS) as string
    expect(db.prepare('SELECT COUNT(*) FROM block_property_values WHERE property_id = ? AND ref_block_id IS NOT NULL').pluck().get(statusRow)).toBeGreaterThan(0)
    db.prepare('DELETE FROM block_properties WHERE id = ?').run(statusRow)
    expect(differences('a field row deleted, its values by the foreign key')).toBe('')
    hideBlockField(ctx, FILM, DIRECTOR)
    expect(differences('a field hidden, its values and then its row deleted')).toBe('')
    const now = Date.now()
    db.prepare(
      "INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES ('kc-mood', ?, 'mood', '', 'adhoc', NULL, ?, ?)",
    ).run(STEP, now, now)
    db.prepare(
      "INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES ('kc-mood-1', 'kc-mood', '', ?, 0, ?, ?)",
    ).run(PERSON, now, now)
    expect(differences('a key typed by hand, naming a node')).toBe('')
    expect(valueFieldsKept(db)).toContain(`${PERSON}  1`)
    const receipt = promoteAdhocKey(ctx, 'mood')
    expect(differences('the key bound to a definition')).toBe('')
    expect(valueFieldsKept(db)).toContain(`${PERSON} ${receipt.definitionId} 1`)
    unpromoteAdhocKey(ctx, receipt)
    expect(differences('and let go again')).toBe('')
    expect(valueFieldsKept(db)).toContain(`${PERSON}  1`)
  })

  for (const [name, run] of SCENARIOS) {
    it(`follow the writes: ${name}`, () => {
      const ctx = session()
      run(ctx, label => { expect(differences(label)).toBe('') })
      expect(differences('at the end')).toBe('')
    })
  }

  // A reload of many headings lands in slices (EA15b part 4, step 7): the
  // counts are settled with each slice's change set, on an index where a
  // heading whose rows were dropped is not yet written again.
  it('follow a change of many headings made outside Aleph, landed in slices', async () => {
    const ctx = session()
    const rows = rowsToChange(ctx)
    expect(differences('rows made')).toBe('')
    const { size, slices } = await reloadInSlices(db, text => changedOutside(text, rows), () => { settleCounts(db) })
    ctx.requestOrgSync()
    expect(size).toBeGreaterThanOrEqual(50)
    expect(slices).toBeGreaterThan(50)
    expect(differences('reloaded in slices')).toBe('')
  }, 60_000)

  it('follow a tag that extends another, renamed, deleted, and its rows trashed and restored', () => {
    const ctx = session()
    addTag(ctx, STEP, 'idea')
    addTag(ctx, STEP, 'note')
    setTagExtends(ctx, NOTE_TAG, ['task'])
    expect(differences('extends')).toBe('')
    renameTag(ctx, 'idea', 'thought')
    expect(differences('a rename')).toBe('')
    trashBlock(ctx, TASK)
    expect(differences('the tag trashed')).toBe('')
    restoreBlock(ctx, TASK)
    expect(differences('restored')).toBe('')
    setTagExtends(ctx, NOTE_TAG, [])
    deleteTag(ctx, 'thought')
    expect(differences('deleted')).toBe('')
  })

  // The tag on the most rows deleted, or its delete undone, settles the
  // counts of its lineage alone (E95): its tags are found by id, never by a
  // read of `blocks` whole (#1868).
  it('settle a tag trashed in a lineage reading no large table whole', () => {
    const ctx = session()
    addTag(ctx, STEP, 'note')
    setTagExtends(ctx, NOTE_TAG, ['task'])
    settleCounts(db)
    trashBlock(ctx, TASK)
    const { sources } = counted(db, () => {
      settleCounts(db)
    })
    expect(sources.some((sql) => sql.includes('WITH RECURSIVE joined'))).toBe(true)
    const partial = partialIndexes(db)
    const whole = sources.flatMap((sql) => wholeScans(sql, planOf(db, sql, [...sql.matchAll(/\?/g)].map(() => '[]')), partial))
    expect(whole).toEqual([])
    expect(differences('the tag trashed')).toBe('')
  })

  // A rename on a tag's row reaches its block as it is typed (`updateBlock`),
  // and its rows when the row is left (`renameTag`, `commitTagName` in the
  // window): the count kept under the old name follows the first step too,
  // its rows alone counted once no tag block names it (#1314).
  it('follow a tag that another extends, its block named first and its rows after, as a rename on its row makes them', () => {
    const ctx = session()
    addTag(ctx, STEP, 'note')
    setTagExtends(ctx, NOTE_TAG, ['task'])
    expect(differences('extends')).toBe('')
    updateBlock(ctx, TASK, 'chore', null)
    expect(differences('the tag’s block named')).toBe('')
    renameTag(ctx, 'task', 'chore')
    expect(differences('its rows renamed')).toBe('')
  })

  // A write that replaces a row (INSERT OR REPLACE) deletes the old one
  // first: the counts hear that delete too (recursive triggers, EA10).
  it('follow a tag given again to a row that carries it, and a row trashed again where the trash holds it', () => {
    const ctx = session()
    addTag(ctx, STEP, 'task')
    expect(differences('tagged')).toBe('')
    addTag(ctx, STEP, 'task')
    expect(differences('tagged again')).toBe('')
    trashBlock(ctx, PROJECT)
    expect(differences('its parent trashed')).toBe('')
    trashBlock(ctx, STEP)
    expect(differences('trashed again, where the trash holds it')).toBe('')
    restoreBlock(ctx, STEP)
    restoreBlock(ctx, PROJECT)
    expect(differences('restored')).toBe('')
  })

  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 400)
  it(`follow a random walk of ${STEPS} steps, and a load of its file fills the same`, async () => {
    const ctx = session()
    const random = seeded(0xc0de)
    const { ops, at, pick } = walkOps(ctx, random)
    const live = () =>
      db
        .prepare("SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND id NOT LIKE '00000000-0000-0000-0000-%' ORDER BY rowid")
        .pluck()
        .all() as string[]
    ops.push(
      () => { trashBlock(ctx, pick(live())) },
      () => setTagExtends(ctx, NOTE_TAG, random() < 0.5 ? [] : ['task']),
      () => { renameTag(ctx, pick(['idea', 'thought']), pick(['idea', 'thought'])) },
    )
    for (at.n = 0; at.n < STEPS; at.n++) {
      if (at.n % 100 === 0) await new Promise(resolve => setImmediate(resolve))
      const write = () => {
        try {
          pick(ops)()
        } catch {
          // A refused operation changes nothing, or rolls back what it began.
        }
      }
      // One step in ten is a large write of three (EA15b part 3): in slices,
      // inside one transaction, the counts settled with each slice's change set.
      if (throughLineAt(at.n)) await throughLine(db, [write, write, write], () => { settleCounts(db) })
      else write()
      // Settled every few steps, as a change set settles a call's writes.
      if (at.n % 3 === 2) {
        const diff = differences(`step ${at.n}`)
        expect(diff).toBe('')
      }
    }
    expect(differences('at the end')).toBe('')

    const fresh = openDatabase(join(dir, 'fresh'))
    try {
      loadWorkspace(fresh, renderWorkspace(db).text)
      expect(carriersKept(fresh)).toEqual(carriersCounted(fresh))
      expect(placesKept(fresh)).toEqual(placesCounted(fresh))
      expect(valueFieldsKept(fresh)).toEqual(valueFieldsCounted(fresh))
    } finally {
      fresh.close()
    }
  }, 300_000)
})

// EA15b part 9 (E38): the clone rule's count of a node's places is read from
// `block_places`, and a node many values name is counted again from its
// values' index, its trashed holders' values taken off, where the join read
// every holder.
describe('the places of a node many values name', () => {
  /** A workspace of `count` holders of the named node, its session's ctx, and a way to drop it. */
  function named(count: number): { db: Database; ctx: Ctx; close: () => void } {
    const at = mkdtempSync(join(tmpdir(), 'aleph-kept-counts-named-'))
    const on = openDatabase(at)
    loadWorkspace(on, namedSource(count))
    const trashHeld = new TrashHeldWatch(on)
    trashHeld.install()
    return {
      db: on,
      ctx: { db: on, requestOrgSync: () => { trashHeld.settle() } },
      close: () => {
        on.close()
        rmSync(at, { recursive: true, force: true })
      },
    }
  }
  const keptOf = (on: Database, id: string) => {
    settleCounts(on)
    const row = on.prepare('SELECT places, filed FROM block_places WHERE block_id = ?').get(id) as { places: number; filed: number } | undefined
    return row === undefined ? undefined : { places: row.places, filed: row.filed === 1 }
  }

  it('a node 3,000 values name is counted again from its values’ index, its trashed holders’ values taken off', () => {
    const { db: on, ctx, close } = named(3_000)
    try {
      for (let n = 0; n < 10; n++) trashBlock(ctx, holder(n * 7))
      expect(keptOf(on, NAMED)).toEqual(recountPlaces(on, [NAMED]).get(NAMED))
      expect(present(keptOf(on, NAMED)).places).toBe(1 + 3_000 - 10)
      addPropertyValue(ctx, { id: fieldRowId(LOOSE, ESTADO), blockId: LOOSE, propertyId: ESTADO }, 'done', NAMED)
      expect(keptOf(on, NAMED)).toEqual(recountPlaces(on, [NAMED]).get(NAMED))
      trashBlock(ctx, holder(100))
      expect(keptOf(on, NAMED)).toEqual(recountPlaces(on, [NAMED]).get(NAMED))
      restoreBlock(ctx, holder(100))
      expect(keptOf(on, NAMED)).toEqual(recountPlaces(on, [NAMED]).get(NAMED))
      trashBlock(ctx, HOLDERS)
      expect(keptOf(on, NAMED)).toEqual(recountPlaces(on, [NAMED]).get(NAMED))
      expect(present(keptOf(on, NAMED)).places).toBe(2)
      restoreBlock(ctx, HOLDERS)
      expect(keptOf(on, NAMED)).toEqual(recountPlaces(on, [NAMED]).get(NAMED))
      expect(present(keptOf(on, NAMED)).places).toBe(1 + 3_000 - 10 + 1)
    } finally {
      close()
    }
  }, 60_000)

  it('batchPlaceCounts reads the kept places', () => {
    const { db: on, ctx, close } = named(50)
    try {
      settleCounts(on)
      const read = counted(on, () => batchPlaceCounts(ctx, [NAMED, LOOSE]))
      expect(present(read.result.get(NAMED)).places).toBe(51)
      expect(read.sources.filter(src => src.includes('block_property_values'))).toEqual([])
    } finally {
      close()
    }
  })

  it('a settle after a value names a node costs at 20,000 values what it costs at 1,000', () => {
    const small = named(1_000)
    const large = named(20_000)
    try {
      const act = (on: { db: Database; ctx: Ctx }) => {
        let n = 0
        return () => {
          const row = holder(n++)
          const field = on.db.prepare('SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?').pluck().get(row, ESTADO) as string
          addPropertyValue(on.ctx, { id: field, blockId: row, propertyId: ESTADO }, 'done', NAMED)
          settleCounts(on.db)
        }
      }
      const flat = flatBetween(act(small), act(large))
      expect(flat.message).toBe('')
    } finally {
      small.close()
      large.close()
    }
  }, 120_000)
})
