// The trash file's text (EA4, docs/plans/ea4-trash-from-the-index.md): each
// entry written as the org file writes the block where it stood, closed by
// when it went and the places it held; and a load of the two files gives it
// back. `kept-index.test.ts` holds the kept index equal to that load.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { NO_VIEW, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { addTag, deleteTag } from '../services/tag-edits.js'
import { createBlock } from '../services/block-edits.js'
import { addPropertyValue, getBlockProperties } from '../services/block-properties.js'
import type { Ctx } from '../services/context.js'
import { deleteRendering } from '../services/delete-rendering.js'
import { convertToClone, reifyPlacementToWrapper } from '../services/clones.js'
import { restoreRemovedRow } from '../services/removed-rows.js'
import { createPlacement, removePlacement } from '../services/placement-edits.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import { setBlockView } from '../services/views.js'
import { dissolveLibraryNode } from '../services/library-dissolve.js'
import { createPropertyDefinition } from '../services/property-definitions.js'
import { keepValueFrom, removeValue } from '../services/value-removal.js'
import { CANONICAL_ORDER } from '../services/node-places.js'
import { loadWorkspace } from './load.js'
import { renderWorkspace } from './sync.js'
import { renderTrash } from './trash-render.js'
import { reloadByHeading } from './reload-plan.js'
import { writtenValues } from '../../../test-support/org-text.js'

const STAMP = '[2026-10-22 Thu 12:00]'
const HOME = '00000000-0000-0000-0000-000000000008'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const FIRST = 'fa000000-0000-4000-a000-000000000001'
const SECOND = 'fa000000-0000-4000-a000-000000000002'
const THIRD = 'fa000000-0000-4000-a000-000000000003'
const UNDER = 'fa000000-0000-4000-a000-000000000004'
const TAG = 'fb000000-0000-4000-a000-000000000001'
const RATING = 'fc000000-0000-4000-a000-000000000001'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', HOME) +
  h(3, 'First', FIRST) +
  h(3, 'Second', SECOND) +
  h(4, 'Under the second', UNDER) +
  h(3, 'Third', THIRD) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'book', TAG, ':COLOR: teal\n') +
  h(4, 'Fields', 'fb000000-0000-4000-a000-000000000002', ':KIND: fields\n') +
  `***** [[ref:${RATING}][rating]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'rating', RATING, ':TYPE: number\n:MULTI: false\n')

function withIndex<T>(job: (ctx: Ctx, again: (trash: string, main: string) => Database) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'aleph-trash-render-'))
  const dbs: Database[] = []
  const fresh = (name: string) => {
    const db = openDatabase(join(root, name))
    dbs.push(db)
    return db
  }
  try {
    const db = fresh('first')
    loadWorkspace(db, SOURCE)
    let n = 0
    return job({ db, requestOrgSync: () => {} }, (trash, main) => {
      const again = fresh(`again-${n++}`)
      loadWorkspace(again, main, { trash })
      return again
    })
  } finally {
    for (const db of dbs) db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

/** The two files, and a load of them rendered again. */
function roundTrip(ctx: Ctx, again: (trash: string, main: string) => Database) {
  const main = renderWorkspace(ctx.db)
  const trash = renderTrash(ctx.db, main.written)
  const loaded = again(trash.text, main.text)
  const back = renderWorkspace(loaded)
  return { main: main.text, trash: trash.text, loaded, back: back.text, trashBack: renderTrash(loaded, back.written).text }
}

/** The parents of `id`'s places in the canonical order, the Library first, then the order they were made in. */
const placesOf = (db: Database, id: string) => db.prepare(`SELECT parent_id FROM placements WHERE block_id = ? ORDER BY ${CANONICAL_ORDER}`).pluck().all(id)

/**
 * Whether a load of `main` and `trash` writes them back unchanged: every
 * value is a node of its own, in the session as after a load (#1324), and
 * the files write it so.
 */
function stable(again: (trash: string, main: string) => Database, main: string, trash: string): boolean {
  const loaded = again(trash, main)
  const back = renderWorkspace(loaded)
  return back.text === main && renderTrash(loaded, back.written).text === trash
}

describe('the trash file', () => {
  it('writes a row with its rows, its tags and fields, closed by when it went and where it was', () => {
    withIndex((ctx, again) => {
      addTag(ctx, SECOND, 'book')
      const rating = present(getBlockProperties(ctx, SECOND).find(p => p.propertyId === RATING))
      const four = addPropertyValue(ctx, rating, '4', null)
      trashBlock(ctx, SECOND)
      const { main, trash, loaded, back, trashBack } = roundTrip(ctx, again)
      expect(main).not.toContain(`:ID: ${SECOND}`)
      expect(trash).toMatch(new RegExp(`^\\* Second  :book:\\n:PROPERTIES:\\n:ID: ${SECOND}\\n`))
      // The value given no node has one of its own (#1324), written in full in its holder's outline.
      expect(writtenValues(trash, SECOND)).toEqual([{ property: 'rating', definition: RATING, title: '4', id: present(four.refBlockId) }])
      expect(trash).toMatch(/:TRASHED: \[\d{4}-\d{2}-\d{2} \w{3} \d{2}:\d{2}\]\n/)
      // Its Library entry first, a tagged row's home, then where it stood.
      expect(trash).toContain(`:TRASHED_FROM: [[id:${LIBRARY}][Library]]`)
      expect(trash).toContain(`:TRASHED_FROM+: [[id:${HOME}][Home]] after [[id:${FIRST}][First]]\n`)
      expect(trash).toContain(`** Under the second\n:PROPERTIES:\n:ID: ${UNDER}\n`)
      // A load of the two gives them back, the value the same node (docs/plans/fields-as-rows.md).
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)
      expect(stable(again, back, trashBack)).toBe(true)
      expect(loaded.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(SECOND)).toBeDefined()
    })
  })

  // A row typed on a page and tagged there was placed on the page first and
  // in the Library after, and a load makes the Library's place first: in
  // the order they were made, the file's two lines swapped at its first load
  // (your test row, 2026-11-15), and `pnpm backlog` refused the workspace.
  it("keeps a tagged row's places through a load: the Library first, where the org file writes it", () => {
    withIndex((ctx, again) => {
      const typed = createBlock(ctx, 'Typed here', null, HOME, 'zz').block.id
      addTag(ctx, typed, 'book')
      trashBlock(ctx, typed)
      const { trash, back, main, trashBack } = roundTrip(ctx, again)
      expect(trash).toContain(`:TRASHED_FROM: [[id:${LIBRARY}][Library]]`)
      expect(trash).toContain(`:TRASHED_FROM+: [[id:${HOME}][Home]] after [[id:${THIRD}][Third]]\n`)
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)
    })
  })

  // A pill row (First, held by reference under Lunch) that a row was nested
  // under became a row of its own; deleting that row turned it back into
  // the pill, and the row it had become went to the trash with the deleted
  // row inside it, so the Trash listed a name that was never deleted.
  it('keeps only the row you deleted under a pill, which turns back leaving nothing of its own', () => {
    withIndex((ctx, again) => {
      const lunch = createBlock(ctx, 'Lunch', null, HOME, 'zz').block.id
      const pill = createPlacement(ctx, FIRST, lunch, 'a0', { isReference: true })
      const wrapper = reifyPlacementToWrapper(ctx, pill.id).block.id
      const nested = createBlock(ctx, 'Said at lunch', null, wrapper, 'a0')
      deleteRendering(ctx, nested.placement.id)
      const turned = convertToClone(ctx, pill.id, FIRST)
      // The row it became is gone for good; the deleted row, still in the
      // trash, stands where it stood.
      expect(turned.removed?.held).toEqual([{ placementId: nested.placement.id, position: 'a0' }])
      expect(ctx.db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(wrapper)).toBeUndefined()
      const { trash, back, main, trashBack } = roundTrip(ctx, again)
      expect(trash).not.toContain(wrapper)
      expect(trash).toMatch(new RegExp(`^\\* Said at lunch\\n:PROPERTIES:\\n:ID: ${nested.block.id}\\n`))
      expect(trash).toContain(`:TRASHED_FROM: [[id:${lunch}][Lunch]] after [[id:${FIRST}][First]]\n`)
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)

      // Its undo, as History runs it: the row it became, the deleted row
      // back under it, the pill's place peeled off, then the delete undone.
      restoreRemovedRow(ctx, present(turned.removed))
      removePlacement(ctx, turned.placement.id)
      restoreBlock(ctx, nested.block.id)
      const under = ctx.db.prepare('SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position').pluck().all(wrapper)
      expect(under).toEqual([nested.block.id])
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE id = ?').pluck().get(pill.id)).toBe(lunch)
    })
  })

  // A row whose only place is a reference (a pill row that held rows) has
  // its heading at that place, where a load gives it its own place.
  it('writes the first place of a row held only by reference with no mark, so a load writes it back', () => {
    withIndex((ctx, again) => {
      const lunch = createBlock(ctx, 'Lunch', null, HOME, 'zz').block.id
      const pill = createPlacement(ctx, FIRST, lunch, 'a0', { isReference: true })
      const wrapper = reifyPlacementToWrapper(ctx, pill.id).block.id
      createBlock(ctx, 'Said at lunch', null, wrapper, 'a0')
      trashBlock(ctx, wrapper)
      const { trash, back, main, trashBack } = roundTrip(ctx, again)
      expect(trash).toContain(`:TRASHED_FROM: [[id:${lunch}][Lunch]]\n`)
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)
    })
  })

  it('writes a row the org file holds as its placement line, by reference where it was one', () => {
    withIndex((ctx, again) => {
      const holder = createBlock(ctx, 'Holder', null, HOME, 'zz')
      createPlacement(ctx, FIRST, holder.block.id, 'a0', { isReference: true })
      createPlacement(ctx, THIRD, holder.block.id, 'a1')
      trashBlock(ctx, holder.block.id)
      const { trash, back, main, trashBack } = roundTrip(ctx, again)
      expect(trash).toContain(`** [[ref:${FIRST}][First]]\n`)
      expect(trash).toContain(`** [[id:${THIRD}][Third]]\n`)
      expect(trash).toContain(`:TRASHED_FROM: [[id:${HOME}][Home]] after [[id:${THIRD}][Third]]\n`)
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)
    })
  })

  // A node placed by reference under a trashed row, and trashed itself, kept
  // the reference in the index and lost it in the trash file, whose line read
  // `[[id:…]]`: a load made it a plain place (backlog #1815, found by #50's
  // load walk, seed 0, step 274).
  for (const order of ['the node first', 'the row first'] as const) {
    it(`writes a node placed by reference under a trashed row, trashed too, by reference (${order})`, () => {
      withIndex((ctx, again) => {
        const holder = createBlock(ctx, 'Holder', null, HOME, 'zz').block.id
        createPlacement(ctx, FIRST, holder, 'a0', { isReference: true })
        createBlock(ctx, 'after it', null, holder, 'a1')
        for (const id of order === 'the node first' ? [FIRST, holder] : [holder, FIRST]) trashBlock(ctx, id)
        const { trash, main, back, trashBack } = roundTrip(ctx, again)
        expect(trash).toContain(`[[ref:${FIRST}][First]]`)
        expect(trash).not.toContain(`[[id:${FIRST}][First]]\n`)
        expect(back).toBe(main)
        expect(trashBack).toBe(trash)
      })
    })
  }

  // A row whose text starts with a space (a split at a space leaves one) was
  // written to the trash file as `***  sad` and read back as `*** sad`, so
  // the files were not as Aleph writes them (#1690).
  it('writes a row under a trashed entry whose text starts with a space as a load reads it back', () => {
    withIndex((ctx, again) => {
      createBlock(ctx, ' sad', null, SECOND, 'zz')
      trashBlock(ctx, SECOND)
      const { trash, back, main, trashBack } = roundTrip(ctx, again)
      expect(trash).not.toContain('**  sad')
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)
    })
  })

  it('finds the row before an entry past the rows neither file writes', () => {
    withIndex((ctx, again) => {
      // Empty rows the trash keeps and never shows, more than one read back
      // takes. A delete no longer puts one there (2026-12-01): these are rows
      // a file written elsewhere trashed, so the entries are made as it makes them.
      const empty = Array.from({ length: 40 }, (_, i) => createBlock(ctx, '', null, HOME, `zy${String(i).padStart(2, '0')}`).block.id)
      const last = createBlock(ctx, 'Last', null, HOME, 'zz').block.id
      const entry = ctx.db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, ?)')
      for (const id of empty) entry.run(id, Date.now())
      trashBlock(ctx, last)
      const kept = 'SELECT COUNT(*) FROM placements p JOIN trash t ON t.block_id = p.block_id WHERE p.parent_id = ?'
      expect(ctx.db.prepare(kept).pluck().get(HOME)).toBe(41)
      const { trash, back, main, trashBack } = roundTrip(ctx, again)
      expect(trash).toContain(`:TRASHED_FROM: [[id:${HOME}][Home]] after [[id:${THIRD}][Third]]\n`)
      expect(back).toBe(main)
      expect(trashBack).toBe(trash)
    })
  })

  it('writes a block trashed inside another with its own time, and each entry newest first', () => {
    withIndex((ctx, again) => {
      trashBlock(ctx, UNDER)
      trashBlock(ctx, SECOND)
      trashBlock(ctx, FIRST)
      ctx.db.prepare('UPDATE trash SET trashed_at = trashed_at - 120000 WHERE block_id = ?').run(SECOND)
      const { trash, trashBack } = roundTrip(ctx, again)
      expect(trash.indexOf(`:ID: ${FIRST}`)).toBeLessThan(trash.indexOf(`:ID: ${SECOND}`))
      const under = trash.slice(trash.indexOf(`:ID: ${UNDER}`))
      expect(under.slice(0, under.indexOf(':END:'))).toContain(':TRASHED: ')
      // Second's place is after First, itself in the trash.
      expect(trash).toContain(`:TRASHED_FROM: [[id:${HOME}][Home]] after [[id:${FIRST}][First]]\n`)
      expect(trashBack).toBe(trash)
    })
  })

  // A row under a value node goes to the Trash, then the value's holder: the
  // holder's entry writes the node in its Properties with the row under it.
  // The walk up stopped at the node, which has no row of its own, and wrote
  // the row as an entry too, its heading twice (backlog #2010, seed 14).
  it('writes a row trashed under a value node once, inside its holder’s entry, when the holder goes too', () => {
    withIndex((ctx, again) => {
      const who = createPropertyDefinition(ctx, 'who', 'free', true).id
      const node = createBlock(ctx, 'A director', null, null, '').block.id
      addPropertyValue(ctx, { id: '', blockId: THIRD, propertyId: who }, 'A director', node)
      const under = createBlock(ctx, 'A row under the director', null, node, 'a0').block.id
      trashBlock(ctx, under)
      trashBlock(ctx, THIRD)
      const { trash, loaded, trashBack } = roundTrip(ctx, again)
      expect(trash.split(`:ID: ${under}\n`)).toHaveLength(2)
      expect(trash.indexOf(`:ID: ${THIRD}`)).toBeLessThan(trash.indexOf(`:ID: ${under}`))
      expect(loaded.prepare('SELECT COUNT(*) FROM blocks WHERE content = ?').pluck().get('A row under the director')).toBe(1)
      expect(trashBack).toBe(trash)
    })
  })

  /**
   * A node made under Third and placed under First, which the Library files,
   * then deleted while First was in the Trash, so its entry left the Library,
   * and First restored: two places and no Library entry, as the long walk's
   * seed 5 left one. Its entry's lines name Third first.
   */
  const deletedInTwoPlaces = (ctx: Ctx): string => {
    const node = createBlock(ctx, 'Made under the third', null, THIRD, 'a0').block.id
    createPlacement(ctx, node, FIRST, 'a0')
    trashBlock(ctx, FIRST)
    trashBlock(ctx, node)
    restoreBlock(ctx, FIRST)
    return node
  }
  const THIRD_FIRST = `:TRASHED_FROM: [[id:${THIRD}][Third]]\n:TRASHED_FROM+: [[id:${FIRST}][First]]\n`

  // A node in the Trash with two places keeps them in the order they were
  // made, which its entry's lines give, home first. A load made them in the
  // order the files hold them, so a place whose parent stands higher in the
  // files came first: the trash file put the node's heading there at the
  // next save, and the place a node's path runs through moved (backlog
  // #1841, the long walk's seed 5).
  it("keeps a deleted node's places through a load in the order its entry names them, before a Restore and after it", () => {
    withIndex((ctx, again) => {
      const node = deletedInTwoPlaces(ctx)
      const { trash, loaded, trashBack } = roundTrip(ctx, again)
      expect(placesOf(ctx.db, node)).toEqual([THIRD, FIRST])
      expect(trash).toContain(THIRD_FIRST)
      expect(placesOf(loaded, node)).toEqual(placesOf(ctx.db, node))
      expect(trashBack).toBe(trash)
      // Restored in both, the node's places read alike, and so do the files.
      restoreBlock(ctx, node)
      restoreBlock({ db: loaded, requestOrgSync: () => {} }, node)
      expect(placesOf(ctx.db, node)).toEqual([LIBRARY, THIRD, FIRST])
      expect(placesOf(loaded, node)).toEqual(placesOf(ctx.db, node))
      expect(renderWorkspace(loaded).text).toBe(renderWorkspace(ctx.db).text)
    })
  })

  // A reload places them again in the order its read names, which follows the entry's lines too: in the outline's
  // order it put First first, where a load of the same files puts Third first (#1841).
  it("gives a deleted node's places the order its entry names them in a reload that places them again, as a load does", () => {
    withIndex((ctx, again) => {
      const node = deletedInTwoPlaces(ctx)
      const { main, trash } = roundTrip(ctx, again)
      const swapped = trash.replace(THIRD_FIRST, `:TRASHED_FROM: [[id:${FIRST}][First]]\n:TRASHED_FROM+: [[id:${THIRD}][Third]]\n`)
      expect(swapped).not.toBe(trash)
      const reloaded = again(swapped, main)
      expect(reloadByHeading(reloaded, { text: main, trash: swapped }, { text: main, trash }).ok).toBe(true)
      expect(placesOf(again(trash, main), node)).toEqual([THIRD, FIRST])
      expect(placesOf(reloaded, node)).toEqual([THIRD, FIRST])
    })
  })

  it('writes a deleted tag as a tag, and loads it back under Tags, in the trash', () => {
    withIndex((ctx, again) => {
      deleteTag(ctx, 'book')
      const { trash, loaded, trashBack } = roundTrip(ctx, again)
      expect(trash).toMatch(new RegExp(`^\\* book\\n:PROPERTIES:\\n:ID: ${TAG}\\n:CREATED: \\S+ \\S+ \\S+\\n(?::UPDATED: \\S+ \\S+ \\S+\\n)?:COLOR: teal\\n:TRASHED: `, 'm'))
      // The field it bound stays under Properties: in the trash file a
      // placement line in the tag's Fields, a binding no load makes.
      expect(trash).not.toMatch(new RegExp(`^\\* rating\\n`, 'm'))
      expect(trash).toContain(`*** [[ref:${RATING}][rating]]\n`)
      expect(loaded.prepare('SELECT type FROM property_definitions WHERE id = ?').pluck().get(RATING)).toBe('number')
      expect(loaded.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(RATING)).toBeUndefined()
      expect(loaded.prepare('SELECT COUNT(*) FROM tag_properties WHERE property_id = ?').pluck().get(RATING)).toBe(0)
      expect(loaded.prepare('SELECT color FROM tag_colors WHERE tag_id = ?').pluck().get(TAG)).toBe('teal')
      expect(loaded.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(TAG)).toBeDefined()
      expect(trashBack).toBe(trash)
    })
  })

  // A trashed row whose list is sorted, grouped or shown by a field writes the
  // field's name in its drawer, so the trash file's entry is made again when
  // the field is renamed or goes (MC10): the entry's reads hold the field.
  it("writes the view of a deleted row by its field's name and reads the field's definition in", () => {
    withIndex((ctx, again) => {
      setBlockView(ctx, SECOND, {
        ...NO_VIEW,
        sort: { by: 'field', propertyId: RATING, desc: false },
      })
      trashBlock(ctx, SECOND)
      const main = renderWorkspace(ctx.db)
      const trash = renderTrash(ctx.db, main.written)
      expect(trash.text).toMatch(/^:SORT: field rating$/m)
      expect(trash.reads.has(RATING)).toBe(true)
      expect(trash.entries.map(e => e.id)).toContain(SECOND)
      const loaded = again(trash.text, main.text)
      expect(loaded.prepare('SELECT sort_property_id FROM block_views WHERE block_id = ?').pluck().get(SECOND)).toBe(RATING)
    })
  })
})

// What an entry's going changed, after its places (docs/plans/restore-puts-links-back.md).
describe('the trash file’s records', () => {
  const recordsOf = (db: Database, id: string) => db.prepare('SELECT unlinked, value_from FROM trash WHERE block_id = ? AND root_id IS NULL').get(id)

  it('an entry deleted everywhere writes what the delete changed after its places, loads back to the same record, and renders the same text', () => {
    withIndex((ctx, again) => {
      addTag(ctx, FIRST, 'book')
      // Its text ends at its last character (#1739), and so does the record of it.
      const mention = createBlock(ctx, `read [[id:${FIRST}][First]] soon  `, null, HOME, 'zz').block.id
      dissolveLibraryNode(ctx, FIRST)
      const { trash, loaded, trashBack } = roundTrip(ctx, again)
      const places = trash.lastIndexOf(':TRASHED_FROM')
      expect(trash.indexOf(`:TRASHED_MENTION: [[id:${mention}]] read [[id:${FIRST}][First]] soon\n`)).toBeGreaterThan(places)
      expect(recordsOf(loaded, FIRST)).toEqual(recordsOf(ctx.db, FIRST))
      expect(trashBack).toBe(trash)
    })
  })

  it('a value taken out of its field writes its row and field after its places, for a field and for a loose key, loads back to the same record, and renders the same text', () => {
    withIndex((ctx, again) => {
      const who = createPropertyDefinition(ctx, 'who', 'free', true).id
      const node = createBlock(ctx, 'Second thoughts', null, null, '').block.id
      const value = addPropertyValue(ctx, { id: '', blockId: THIRD, propertyId: who }, 'Second thoughts', node).id
      removeValue(ctx, value, true)
      // A loose key, as a field of its own names it.
      trashBlock(ctx, UNDER)
      keepValueFrom(ctx.db, UNDER, { holderId: SECOND, fieldId: null, key: 'mood' })
      const { trash, loaded, trashBack } = roundTrip(ctx, again)
      expect(trash).toContain(`:TRASHED_FIELD: [[id:${THIRD}]] [[id:${who}]]\n:END:`)
      expect(trash).toContain(`:TRASHED_FIELD: [[id:${SECOND}]] mood\n:END:`)
      for (const id of [node, UNDER]) expect(recordsOf(loaded, id)).toEqual(recordsOf(ctx.db, id))
      expect(trashBack).toBe(trash)
    })
  })
})
