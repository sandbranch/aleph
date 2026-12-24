// A value's answers held to a row's (docs/plans/values-as-places.md): every
// reader that asks where a node stands, what holds it or what is under a
// node gives a node in a field the answer it gives a node in a row. One
// workspace, where each node in a field has a twin in a row; a group of
// cases a reader.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, type FieldAddress } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { getRenderingCount } from './block-reads.js'
import { addPropertyValue } from './block-properties.js'
import { subtreeIds } from '../history/restore.js'
import { fileUnplacedRows, liveAmong } from './library-filing.js'
import { getBlockReferences } from './references.js'
import { getBlockAncestors, getBlockBreadcrumbs } from './breadcrumbs.js'
import { buildAncestorPaths } from './ancestor-paths.js'
import { readEntriesWindows } from './entries-window.js'
import { ancestorsOf, tiedTo } from './related.js'
import { fieldRowId } from './tag-fields.js'
import { documentText, listSemanticDocuments, semanticDocuments } from './semantic-documents.js'
import { restoreBlock, trashBlock } from './trash.js'
import { settleTrashHeld, TrashHeldWatch } from './trash-held.js'
import { deleteForGood, emptyTrash } from './trash-view.js'
import { removeValue } from './value-removal.js'
import { executeSearchQuery } from './search.js'

const STAMP = '[2026-11-25 Wed 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
/** A node's Properties heading: its marker alone. */
const outline = (lvl: number) => `${'*'.repeat(lvl)} Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n`
/** A property heading, naming its definition, as the writer writes one. */
const property = (lvl: number, name: string, def: string) => `${'*'.repeat(lvl)} [[id:${def}][${name}]]\n`
/** A link line: a value whose node is written elsewhere. */
const line = (lvl: number, id: string, label: string) => `${'*'.repeat(lvl)} [[id:${id}][${label}]]\n`
const id = (n: number) => `0c000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`

const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const HOME = '00000000-0000-0000-0000-000000000008'
const DEFINITIONS = '00000000-0000-0000-0000-000000000005'
/** A film. */
const F = id(1)
/** The typed value of its `summary`, a node with no row of its own. */
const V = id(2)
/** The row under that value. */
const VR = id(3)
/** A row of the film, V's twin. */
const R = id(4)
/** The row under it, VR's twin. */
const RR = id(5)
/** A play. */
const G = id(6)
/** The node made in the play's `motto`, which the film's `motto` holds too. */
const W = id(7)
/**
 * A node with a row of its own, picked as the film's `director`. Its row is
 * its Library entry: a row elsewhere beside the field would make it a clone,
 * which the Library files, and it would have two rows.
 */
const P = id(9)
/** The row under it. */
const PR = id(10)
/** The node the rows under V and under R both mention. */
const M = id(11)
const S = id(12)
const D = id(13)
const T = id(14)

const SOURCE =
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'A film', F) +
  outline(4) +
  property(5, 'summary', S) +
  h(6, 'A slow first act', V) +
  h(7, `the kitchen scene with [[id:${M}][Mona Reis]]`, VR) +
  property(5, 'director', D) +
  line(6, P, 'Lena Varga') +
  property(5, 'motto', T) +
  line(6, W, 'Keep it short') +
  h(4, 'A row of notes', R) +
  h(5, `the garden scene with [[id:${M}][Mona Reis]]`, RR) +
  h(3, 'A play', G) +
  outline(4) +
  property(5, 'motto', T) +
  h(6, 'Keep it short', W) +
  h(3, 'Mona Reis', M) +
  h(2, 'Library', LIBRARY) +
  h(3, 'Lena Varga', P) +
  h(4, 'born in Faro', PR) +
  h(2, 'Properties', DEFINITIONS) +
  h(3, 'summary', S, ':TYPE: free\n') +
  h(3, 'director', D, ':TYPE: free\n') +
  h(3, 'motto', T, ':TYPE: free\n')

/** The workspace loaded in a folder of its own, and its closing. */
function opened(source: string): { ctx: Ctx; db: Database; close: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-value-parity-'))
  const db = openDatabase(dir)
  const close = () => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    loadWorkspace(db, source)
  } catch (err) {
    close()
    throw err
  }
  return { ctx: { db, requestOrgSync: () => {} }, db, close }
}

function withDb(fn: (ctx: Ctx, db: Database) => void, source = SOURCE): void {
  const { ctx, db, close } = opened(source)
  try {
    fn(ctx, db)
  } finally {
    close()
  }
}

const rowsOf = (db: Database, block: string) => db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?').pluck().get(block) as number
const valuesOf = (db: Database, block: string) =>
  db.prepare('SELECT COUNT(*) FROM block_property_values WHERE ref_block_id = ?').pluck().get(block) as number
const parentsOf = (db: Database, block: string) => db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(block) as string[]

describe('the workspace of the parity cases', () => {
  it('is what it says', () =>
    { withDb((_ctx, db) => {
      expect([rowsOf(db, V), valuesOf(db, V)]).toEqual([0, 1])
      expect([rowsOf(db, W), valuesOf(db, W)]).toEqual([0, 2])
      expect([rowsOf(db, P), valuesOf(db, P)]).toEqual([1, 1])
      expect(parentsOf(db, P)).toEqual([LIBRARY])
      expect(parentsOf(db, PR)).toEqual([P])
      expect(parentsOf(db, VR)).toEqual([V])
      expect(parentsOf(db, RR)).toEqual([R])
    }) })
})

describe('the filing of a row a merge left standing nowhere (#1875)', () => {
  it('leaves a value that lives in its field, as it leaves a row with a place, and files that row once its place is gone', () =>
    { withDb((_ctx, db) => {
      const nodes = [V, VR, W, R, RR]
      const before = nodes.map(block => parentsOf(db, block))
      fileUnplacedRows(db, nodes)
      expect(nodes.map(block => parentsOf(db, block))).toEqual(before)
      db.prepare('DELETE FROM placements WHERE block_id = ?').run(R)
      fileUnplacedRows(db, nodes)
      expect([parentsOf(db, R), parentsOf(db, V)]).toEqual([[LIBRARY], []])
    }) })
})

describe('what held before the stage', () => {
  it('a value’s page opens under its holder', () =>
    { withDb(ctx => {
      expect(getBlockBreadcrumbs(ctx, V).ancestors.at(-1)).toBe(F)
    }) })

  it('a value, the row under it and a picked node are live', () =>
    { withDb((_ctx, db) => {
      expect([...liveAmong(db, [V, VR, W, P])].sort()).toEqual([V, VR, W, P].sort())
    }) })

  it('a node counts each field that holds it as a place', () =>
    { withDb(ctx => {
      expect(getRenderingCount(ctx, P)).toBe(2)
      expect(getRenderingCount(ctx, W)).toBe(2)
    }) })
})

describe('paths', () => {
  /** `path` with the value standing where its twin row stands. */
  const asRow = (path: readonly string[]) => path.map(block => (block === V ? R : block))

  it('the path above the row under a value runs through the value’s holder, as its twin’s runs through the row’s parent', () =>
    { withDb(ctx => {
      const twin = getBlockAncestors(ctx, RR)
      expect(twin.slice(-2)).toEqual([F, R])
      expect(asRow(getBlockAncestors(ctx, VR))).toEqual(twin)
    }) })

  it('the crumbs of the row under a value do too', () =>
    { withDb(ctx => {
      const twin = getBlockBreadcrumbs(ctx, RR)
      expect(twin.ancestors.slice(-2)).toEqual([F, R])
      const crumbs = getBlockBreadcrumbs(ctx, VR)
      expect(asRow(crumbs.ancestors)).toEqual(twin.ancestors)
      expect(asRow(crumbs.ancestorEntries.map(entry => entry.blockId))).toEqual(twin.ancestorEntries.map(entry => entry.blockId))
      expect(crumbs.ancestorEntries.map(entry => entry.content).slice(-2)).toEqual(['A film', 'A slow first act'])
      expect(asRow(crumbs.solePlace ?? [])).toEqual(twin.solePlace)
    }) })

  it('a listed entry’s path names the holder before the value, as it names the parent before the row', () =>
    { withDb(ctx => {
      const paths = buildAncestorPaths(ctx, [V, R])
      const twin = present(paths.get(R)).map(entry => entry.blockId)
      expect(twin.slice(-2)).toEqual([F, R])
      expect(asRow(present(paths.get(V)).map(entry => entry.blockId))).toEqual(twin)
      expect(present(paths.get(V)).map(entry => entry.content).slice(-2)).toEqual(['A film', 'A slow first act'])
    }) })

  it('a node two fields hold takes its path through its first holder', () =>
    { withDb(ctx => {
      expect(getBlockAncestors(ctx, W).at(-1)).toBe(F)
      expect(getBlockAncestors(ctx, W)).toEqual([...getBlockAncestors(ctx, F), F])
    }) })

  it('a mention in the row under a value is listed as one in a row’s row is', () =>
    { withDb(ctx => {
      const references = JSON.stringify(getBlockReferences(ctx, M, 50, 0, 50, 0, 50, 0, null))
      expect(references).toContain(RR)
      expect(references).toContain(VR)
      // Each entry's path: the film, then the value or the row.
      const mentions = getBlockReferences(ctx, M, 50, 0, 50, 0, 50, 0, null).mentionedIn
      const pathOf = (block: string) => present(mentions.find(entry => entry.block.id === block)).ancestors.map(entry => entry.blockId)
      expect(pathOf(RR).slice(-2)).toEqual([F, R])
      expect(asRow(pathOf(VR))).toEqual(pathOf(RR))
    }) })

  // EA15b part 9: References' "Appears as" lists read by window take each
  // window's holders from one sorted read of the node's holders, and place
  // them for the window alone. A node with no row of its own, held in two
  // nodes' fields, lists as a node with a row does.
  it('the References of a node held in fields list each holder once a value, by window as whole, as for a node with a row', () =>
    { withDb(ctx => {
      const entryOf = (e: { block: { id: string }; placement: { id: string } }) => `${e.block.id} ${e.placement.id}`
      for (const [node, holders] of [
        [W, [F, G]],
        [P, [F]],
      ] as const) {
        const groups = getBlockReferences(ctx, node, 50, 0, 50, 0, 1_000, 0, null).appearsAsProperty
        expect(groups.length).toBeGreaterThan(0)
        for (const group of groups) {
          const whole = group.entries.map(entryOf)
          expect(whole).toHaveLength(group.total)
          // Each holder once a value: the node's holders here hold one value each.
          expect(new Set(group.entries.map(e => e.block.id)).size).toBe(whole.length)
          const list = { kind: 'field' as const, blockId: node, name: group.propertyName }
          const windows = readEntriesWindows(ctx, [
            { list, start: 0, count: group.total },
            { list, start: 0, count: 1 },
            { list, start: 1, count: 5 },
            { list, start: group.total, count: 5 },
          ])
          expect(windows.map(w => w.length)).toEqual([group.total, group.total, group.total, group.total])
          expect(present(windows[0]).rows.map(entryOf)).toEqual(whole)
          expect(present(windows[1]).rows.map(entryOf)).toEqual(whole.slice(0, 1))
          expect(present(windows[2]).rows.map(entryOf)).toEqual(whole.slice(1, 6))
          expect(present(windows[3]).rows).toEqual([])
        }
        expect(groups.flatMap(g => g.entries.map(e => e.block.id)).sort()).toEqual([...holders].sort())
      }
    }) })
})

/**
 * A second workspace: a shelf, which holds the only row of a node the film's
 * `director` comes to name once the shelf is in the Trash. Loaded with that
 * value, the node would be a clone and the Library would give it a second row.
 */
const X = id(15)
const SHELF =
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'A film', F) +
  h(3, 'A shelf', X) +
  h(4, 'Lena Varga', P) +
  h(5, 'born in Faro', PR) +
  h(2, 'Properties', DEFINITIONS) +
  h(3, 'director', D, ':TYPE: free\n')

/** The entry `block` went to the Trash with: null for an entry of its own, undefined out of the Trash. */
const heldWith = (db: Database, block: string) =>
  db.prepare('SELECT root_id FROM trash WHERE block_id = ?').pluck().get(block) as string | null | undefined
const OUT = undefined
const mentionsOf = (ctx: Ctx, block: string) => JSON.stringify(getBlockReferences(ctx, block, 50, 0, 50, 0, 50, 0, null))
const trashText = (db: Database) => renderTrash(db, renderWorkspace(db).written).text
/** A node's field of a definition, as the cell addresses it: its row, or the one its first value makes. */
const fieldOf = (db: Database, holder: string, definition: string): FieldAddress => {
  const row = db.prepare('SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?').pluck().get(holder, definition) as string | undefined
  return { id: row ?? fieldRowId(holder, definition), blockId: holder, propertyId: definition }
}
const valueIdOf = (db: Database, holder: string, block: string) =>
  db
    .prepare(
      'SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND v.ref_block_id = ?',
    )
    .pluck()
    .get(holder, block) as string | undefined

describe('the Trash', () => {
  it('holds the value that lives in a trashed node’s field, and the row under it, as it holds the node’s row and the row under that', () =>
    { withDb((ctx, db) => {
      trashBlock(ctx, F)
      expect(heldWith(db, F)).toBeNull()
      // The twins: a row of the film, and the row under it.
      expect([R, RR].map(block => heldWith(db, block))).toEqual([F, F])
      expect([V, VR].map(block => heldWith(db, block))).toEqual([F, F])
      // A value a live node holds too, a picked node with its row, and the rest of the outline.
      expect([W, P, PR, M, G].map(block => heldWith(db, block))).toEqual([OUT, OUT, OUT, OUT, OUT])
    }) })

  it('a mention in the row under a trashed node’s value is listed no more, as one in the row under its row is not', () =>
    { withDb(ctx => {
      trashBlock(ctx, F)
      const references = mentionsOf(ctx, M)
      expect(references).not.toContain(RR)
      expect(references).not.toContain(VR)
    }) })

  it('the Trash’s file writes the value and the row under it', () =>
    { withDb((ctx, db) => {
      trashBlock(ctx, F)
      const text = trashText(db)
      expect(text).toContain('A slow first act')
      expect(text).toContain(`:ID: ${V}\n`)
      expect(text).toContain('the kitchen scene')
      expect(text).toContain(`:ID: ${VR}\n`)
      // And the film's row with its own, beside them.
      expect(text).toContain(`:ID: ${R}\n`)
      expect(text).toContain(`:ID: ${RR}\n`)
      // The org file writes none of them.
      const main = renderWorkspace(db).text
      for (const block of [F, V, VR, R, RR]) expect(main).not.toContain(`:ID: ${block}\n`)
    }) })

  it('the Trash’s file is the same text whether or not the held rows are settled', () =>
    { withDb((ctx, db) => {
      trashBlock(ctx, F)
      const settled = trashText(db)
      // As an index held before this stage: the film's rows held, its values not.
      db.prepare('DELETE FROM trash WHERE block_id IN (?, ?)').run(V, VR)
      expect(trashText(db)).toBe(settled)
    }) })

  it('a load of the two files holds what the session held', () =>
    { withDb((ctx, db) => {
      trashBlock(ctx, F)
      const main = renderWorkspace(db)
      const trash = renderTrash(db, main.written).text
      const held = (from: Database) => from.prepare('SELECT block_id, root_id FROM trash ORDER BY block_id').all()
      const dir = mkdtempSync(join(tmpdir(), 'aleph-value-parity-again-'))
      const again = openDatabase(dir)
      try {
        loadWorkspace(again, main.text, { trash })
        expect(held(again)).toEqual(held(db))
        expect(valuesOf(again, V)).toBe(1)
        expect(parentsOf(again, VR)).toEqual([V])
        const back = renderWorkspace(again)
        expect(back.text).toBe(main.text)
        expect(renderTrash(again, back.written).text).toBe(trash)
      } finally {
        again.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }) })

  it('a restore brings the value and the row under it back, and its path is the one it had', () =>
    { withDb((ctx, db) => {
      const before = getBlockAncestors(ctx, VR)
      trashBlock(ctx, F)
      restoreBlock(ctx, F)
      expect([F, V, VR, R, RR, W, P, PR, M, G].map(block => heldWith(db, block))).toEqual(Array.from({ length: 10 }, () => OUT))
      expect(getBlockAncestors(ctx, VR)).toEqual(before)
      expect(before.slice(-2)).toEqual([F, V])
      expect(mentionsOf(ctx, M)).toContain(VR)
    }) })

  describe('a node whose only row is under a trashed node, held by a live node’s field', () => {
    /** The shelf in the Trash, then the film's `director` naming the node on it. */
    const shelved = (fn: (ctx: Ctx, db: Database, watch: TrashHeldWatch) => void) =>
      { withDb((ctx, db) => {
        trashBlock(ctx, X)
        expect([P, PR].map(block => heldWith(db, block))).toEqual([X, X])
        const watch = new TrashHeldWatch(db)
        watch.install()
        try {
          fn(ctx, db, watch)
        } finally {
          watch.uninstall()
        }
      }, SHELF) }

    it('lives on while the field holds it, and goes to the Trash with its row when the value is removed', () =>
      { shelved((ctx, db, watch) => {
        addPropertyValue(ctx, fieldOf(db, F, D), 'Lena Varga', P)
        watch.settle()
        // The fixture is what it says: one row, under the trashed shelf, and the film's field.
        expect(parentsOf(db, P)).toEqual([X])
        expect(valuesOf(db, P)).toBe(1)
        expect([P, PR].map(block => heldWith(db, block))).toEqual([OUT, OUT])
        expect([...liveAmong(db, [P, PR])].sort()).toEqual([P, PR].sort())

        removeValue(ctx, present(valueIdOf(db, F, P)), true)
        watch.settle()
        expect([P, PR].map(block => heldWith(db, block))).toEqual([X, X])
        expect(liveAmong(db, [P, PR]).size).toBe(0)
      }) })

    it('follows a value bound to another node, out of the Trash and back in', () =>
      { shelved((ctx, db, watch) => {
        // A node of the film's own, typed in its field: it lives there.
        const typed = id(16)
        db.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 1, 1)').run(typed, 'Someone else')
        const value = addPropertyValue(ctx, fieldOf(db, F, D), 'Someone else', typed)
        watch.settle()
        expect([P, PR].map(block => heldWith(db, block))).toEqual([X, X])

        // Bound to the node on the shelf, as an undo binds a value back.
        db.prepare('UPDATE block_property_values SET ref_block_id = ? WHERE id = ?').run(P, value.id)
        watch.settle()
        expect([P, PR].map(block => heldWith(db, block))).toEqual([OUT, OUT])

        db.prepare('UPDATE block_property_values SET ref_block_id = ? WHERE id = ?').run(typed, value.id)
        watch.settle()
        expect([P, PR].map(block => heldWith(db, block))).toEqual([X, X])
      }) })

    it('a value written far from the Trash asks for no settle', () =>
      { shelved((ctx, db, watch) => {
        // A row held by hand, which a settle would let go.
        const stray = id(17)
        const node = db.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 1, 1)')
        node.run(stray, 'Held by hand')
        db.prepare('INSERT INTO trash (block_id, trashed_at, root_id) VALUES (?, 1, ?)').run(stray, X)
        watch.settle()
        expect(heldWith(db, stray)).toBe(X)

        const far = id(19)
        node.run(far, 'Far away')
        const value = addPropertyValue(ctx, fieldOf(db, F, D), 'Far away', far)
        watch.settle()
        expect(heldWith(db, stray)).toBe(X)
        removeValue(ctx, value.id, false)
        watch.settle()
        expect(heldWith(db, stray)).toBe(X)
      }) })
  })

  /** `fn` with the session's watch on the held rows, the film in the Trash. */
  const filmTrashed = (fn: (ctx: Ctx, db: Database, watch: TrashHeldWatch) => void) =>
    { withDb((ctx, db) => {
      const watch = new TrashHeldWatch(db)
      watch.install()
      try {
        trashBlock(ctx, F)
        fn(ctx, db, watch)
      } finally {
        watch.uninstall()
      }
    }) }

  it('a value two nodes hold goes with the trashed one once the live one lets go of it', () =>
    { filmTrashed((ctx, db, watch) => {
      expect(heldWith(db, W)).toBe(OUT)
      // The play's `motto` cleared: the film's field alone holds the node now.
      expect(removeValue(ctx, present(valueIdOf(db, G, W)), true)).toEqual({ trashed: null })
      watch.settle()
      expect(valuesOf(db, W)).toBe(1)
      expect(heldWith(db, W)).toBe(F)
      restoreBlock(ctx, F)
      expect(heldWith(db, W)).toBe(OUT)
      expect([...liveAmong(db, [W])]).toEqual([W])
    }) })

  it('a node whose last row a merge deletes, while only a trashed node’s field holds it, goes with that node at once (#98)', () =>
    { filmTrashed((_ctx, db, watch) => {
      // The film's `director` picked a node whose one row is its Library entry: it lives there.
      expect(parentsOf(db, P)).toEqual([LIBRARY])
      expect([P, PR].map(block => heldWith(db, block))).toEqual([OUT, OUT])
      // Its row deleted as a merge or a reload deletes it, with no gesture to file it in the Library.
      db.prepare('DELETE FROM placements WHERE block_id = ?').run(P)
      watch.settle()
      expect([P, PR].map(block => heldWith(db, block))).toEqual([F, F])
      expect(liveAmong(db, [P, PR]).size).toBe(0)
    }) })

  it('and once the live one’s value is bound to another node', () =>
    { filmTrashed((_ctx, db, watch) => {
      db.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 1, 1)').run(id(20), 'Say less')
      db.prepare('UPDATE block_property_values SET ref_block_id = ? WHERE id = ?').run(id(20), valueIdOf(db, G, W))
      watch.settle()
      expect(valuesOf(db, W)).toBe(1)
      expect(heldWith(db, W)).toBe(F)
    }) })

  it('a value of a trashed node that a live node’s field gains comes out of the Trash, with the row under it, and goes back once it is taken', () =>
    { filmTrashed((_ctx, db, watch) => {
      expect([V, VR].map(block => heldWith(db, block))).toEqual([F, F])
      // The play's `motto` gains the film's value, as a merge from another device writes it.
      const motto = fieldOf(db, G, T)
      db.prepare(
        'INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 2, 2)',
      ).run(id(18), motto.id, 'A slow first act', V)
      watch.settle()
      expect([V, VR].map(block => heldWith(db, block))).toEqual([OUT, OUT])
      expect([R, RR].map(block => heldWith(db, block))).toEqual([F, F])
      db.prepare('DELETE FROM block_property_values WHERE id = ?').run(id(18))
      watch.settle()
      expect([V, VR].map(block => heldWith(db, block))).toEqual([F, F])
    }) })

  it('a value taken from a node with a row of its own asks for no settle, whatever the Trash holds of its fields', () =>
    { filmTrashed((ctx, db, watch) => {
      // The picked node has its row in the Library, and the trashed film's `director` names it.
      expect([rowsOf(db, P), valuesOf(db, P)]).toEqual([1, 1])
      // A row held by hand, which a settle would let go.
      db.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 1, 1)').run(id(17), 'Held by hand')
      db.prepare('INSERT INTO trash (block_id, trashed_at, root_id) VALUES (?, 1, ?)').run(id(17), F)
      const value = addPropertyValue(ctx, fieldOf(db, G, D), 'Lena Varga', P)
      watch.settle()
      removeValue(ctx, value.id, false)
      watch.settle()
      expect(heldWith(db, id(17))).toBe(F)
      expect(heldWith(db, P)).toBe(OUT)
    }) })
})

describe('Delete for good', () => {
  const inIndex = (db: Database, block: string) => db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(block) !== undefined
  const textOf = (db: Database, block: string) => db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(block) as string | undefined
  const YES = true
  const NO = false

  for (const [how, run] of [
    ['Delete for good', (ctx: Ctx) => { deleteForGood(ctx, [F]) }],
    ['Empty trash', (ctx: Ctx) => { emptyTrash(ctx) }],
  ] as const) {
    it(`${how} takes the value that lives in the node’s field and the row under it, as it takes the node’s row and the row under that`, () =>
      { withDb((ctx, db) => {
        trashBlock(ctx, F)
        run(ctx)
        // The twins first: a row of the film and the row under it.
        expect([F, R, RR].map(block => inIndex(db, block))).toEqual([NO, NO, NO])
        expect([V, VR].map(block => inIndex(db, block))).toEqual([NO, NO])
        expect(db.prepare('SELECT COUNT(*) FROM trash').pluck().get()).toBe(0)
        // What a live node holds stays whole: the node the play's `motto` holds too,
        // the picked node with its row, and the rest of the outline.
        expect([W, P, PR, M, G].map(block => inIndex(db, block))).toEqual([YES, YES, YES, YES, YES])
        expect([W, P, PR].map(block => textOf(db, block))).toEqual(['Keep it short', 'Lena Varga', 'born in Faro'])
        expect(valueIdOf(db, G, W)).toBeDefined()
        expect(valuesOf(db, W)).toBe(1)
        expect(parentsOf(db, P)).toEqual([LIBRARY])
        expect(parentsOf(db, PR)).toEqual([P])
        // And the files write it as before: the play holds its value in full.
        const main = renderWorkspace(db)
        expect(main.text).toContain(`:ID: ${W}\n`)
        expect(main.text).toContain(`:ID: ${PR}\n`)
        expect(renderTrash(db, main.written).text).toBe('')
      }) })
  }

  describe('a node a live node’s field holds, whose only row is under the trashed node', () => {
    for (const [how, run] of [
      ['Delete for good', (ctx: Ctx) => { deleteForGood(ctx, [X]) }],
      ['Empty trash', (ctx: Ctx) => { emptyTrash(ctx) }],
    ] as const) {
      it(`${how} leaves it, with the row under it`, () =>
        { withDb((ctx, db) => {
          trashBlock(ctx, X)
          addPropertyValue(ctx, fieldOf(db, F, D), 'Lena Varga', P)
          settleTrashHeld(db)
          expect(parentsOf(db, P)).toEqual([X])
          expect([...liveAmong(db, [P, PR])].sort()).toEqual([P, PR].sort())

          run(ctx)
          expect(inIndex(db, X)).toBe(NO)
          expect([P, PR].map(block => textOf(db, block))).toEqual(['Lena Varga', 'born in Faro'])
          expect(parentsOf(db, PR)).toEqual([P])
          expect(valueIdOf(db, F, P)).toBeDefined()
          expect([...liveAmong(db, [P, PR])].sort()).toEqual([P, PR].sort())
        }, SHELF) })
    }
  })

  for (const [name, row] of [
    ['the row under a trashed node’s row', RR],
    ['the row under a trashed node’s value', VR],
  ] as const) {
    it(`leaves ${name} that a live node’s field holds`, () =>
      { withDb((ctx, db) => {
        trashBlock(ctx, F)
        // The play's `motto` gains it, as an undo or a merge writes a value.
        addPropertyValue(ctx, fieldOf(db, G, T), 'a scene', row)
        settleTrashHeld(db)
        expect(heldWith(db, row)).toBe(OUT)
        expect([...liveAmong(db, [row])]).toEqual([row])
        const text = textOf(db, row)

        deleteForGood(ctx, [F])
        expect(inIndex(db, F)).toBe(NO)
        expect(textOf(db, row)).toBe(text)
        expect(valueIdOf(db, G, row)).toBeDefined()
        expect(db.prepare('SELECT COUNT(*) FROM block_links WHERE source_id = ? AND target = ?').pluck().get(row, M)).toBe(1)
      }) })
  }
})

describe('History and Related', () => {
  it('a node’s versions count the value that lives in its field and the row under it, as they count its row and the row under that', () =>
    { withDb((_ctx, db) => {
      const under = subtreeIds(db, F)
      // The twins first.
      expect([R, RR].map(block => under.has(block))).toEqual([true, true])
      expect([V, VR].map(block => under.has(block))).toEqual([true, true])
      // A node two fields hold lives in each; a picked node has its row elsewhere.
      expect(under.has(W)).toBe(true)
      expect([P, PR, G, M].map(block => under.has(block))).toEqual([false, false, false, false])
    }) })

  it('and leave out a value in the Trash', () =>
    { withDb((ctx, db) => {
      trashBlock(ctx, V)
      trashBlock(ctx, R)
      const under = subtreeIds(db, F)
      expect([R, RR, V, VR].map(block => under.has(block))).toEqual([false, false, false, false])
    }) })

  it('what is above the row under a value is what is above its twin, the value standing for the row', () =>
    { withDb(ctx => {
      const twin = ancestorsOf(ctx, RR)
      expect([F, R].map(block => twin.has(block))).toEqual([true, true])
      const above = ancestorsOf(ctx, VR)
      expect([...above].map(block => (block === V ? R : block)).sort()).toEqual([...twin].sort())
    }) })

  it('and what is above the value itself is what is above its twin', () =>
    { withDb(ctx => {
      const twin = ancestorsOf(ctx, R)
      expect(twin.has(F)).toBe(true)
      expect([...ancestorsOf(ctx, V)].sort()).toEqual([...twin].sort())
      // A picked node has its row: nothing above it through the field.
      expect(ancestorsOf(ctx, P).has(F)).toBe(false)
    }) })

  it('a page is tied to the nodes that hold it in a field', () =>
    { withDb(ctx => {
      const tied = tiedTo(ctx, W)
      expect([F, G].map(block => tied.has(block))).toEqual([true, true])
      expect(tiedTo(ctx, P).has(F)).toBe(true)
    }) })
})

// Backlog #97 (docs/plans/descendant-through-fields.md): Search's walks pass
// through a field to a node with no row of its own, as every walk above does.
// A search lists rows, so the value itself is no result; the row under it is.
describe('Search', () => {
  /** What a search node under Mona Reis finds for the relation, by id, sorted. */
  const found = async (ctx: Ctx, relation: 'descendant-of' | 'ancestor-of', target: string): Promise<string[]> =>
    (await executeSearchQuery(ctx, M, { filter: { kind: 'relation', relation, target } })).map((r) => r.block.id).sort()
  const withOpen = async (fn: (ctx: Ctx) => Promise<void>): Promise<void> => {
    const { ctx, close } = opened(SOURCE)
    try {
      await fn(ctx)
    } finally {
      close()
    }
  }

  it('Descendant of a holder lists the row under its value, as it lists the row under its row', async () => {
    await withOpen(async (ctx) => {
      const below = await found(ctx, 'descendant-of', F)
      expect([R, RR, VR].every((block) => below.includes(block))).toBe(true)
      // A picked node has its row: no walk passes through the field to it.
      expect(below.includes(PR)).toBe(false)
    })
  })

  it('Ancestor of the row under a value lists the holder, as Ancestor of its twin does, the value standing for the row', async () => {
    await withOpen(async (ctx) => {
      const twin = await found(ctx, 'ancestor-of', RR)
      expect(twin).toContain(F)
      expect(await found(ctx, 'ancestor-of', VR)).toEqual(twin.filter((block) => block !== R))
    })
  })
})

describe('the semantic index pages above a row', () => {
  const whole = (ctx: Ctx, block: string) => present(listSemanticDocuments(ctx).find(d => d.blockId === block))

  it('the row under a value reads the value, then the holder, as its twin reads its row, then the holder', () =>
    { withDb(ctx => {
      expect(whole(ctx, RR).path).toEqual(['A row of notes', 'A film'])
      expect(whole(ctx, VR).path).toEqual(['A slow first act', 'A film'])
      expect(documentText(whole(ctx, VR), 'full')).toBe('A film › A slow first act\nthe kitchen scene with Mona Reis')
    }) })

  it('a read by id says what the whole read says', () =>
    { withDb(ctx => {
      for (const block of [VR, RR]) expect(semanticDocuments(ctx, [block])).toEqual([whole(ctx, block)])
    }) })

  it('the value is no document of its own, and a node with a row reads no path through its field', () =>
    { withDb(ctx => {
      expect(semanticDocuments(ctx, [V, W])).toEqual([])
      expect(whole(ctx, PR).path).toEqual(['Lena Varga'])
    }) })
})
