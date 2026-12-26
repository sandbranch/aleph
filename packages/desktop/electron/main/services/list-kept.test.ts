// The order of each long sorted list, and the Library's orphans, kept as the
// writes come (EA10, docs/plans/ea10-long-lists-by-window.md, Decide first
// 1). Over the writer's walk, views set on lists as it goes, every window
// cut from a kept order equals the same window of the list sorted whole at
// that moment, row for row, and the kept orphans equal `libraryOrphans`; so
// do they with each whole sort answered late, as the search thread answers,
// the walk's writes made while it was out. The Library read under its
// filter (docs/plans/library-filter.md), with Orphans and without, is cut
// from its kept order and equals the same read sorted whole.
//
// The keeper and the whole read sort by the same view (`getChildren` with
// its view, `viewOrder`), so a change to the order they give, made alike on
// both sides, passes the walk (test audit MA8). The order is held by fixed
// cases with their answers written out: the first two of "a long list's
// kept order" here (a row renamed to sort last, a new row first; the rows of
// a renamed node's value moved past the others), and views.test.ts's
// "places rows by group in its options order, then by the sort, the done
// task left out", "sorts by text, either way, and the rows with no text
// last" and "groups rows with no value last". With `viewOrder`'s descending
// sort turned around (Table 2.1, row 18 of docs/test-audit.md), the walks
// here pass, and the first three cases of "a long list's kept order" (the
// third written since, for ME2) and views' "sorts by text, either way" fail
// (ME5, run again in step 12).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  generateKeyBetween,
  LIBRARY_BLOCK_ID,
  OPTIONS_KIND,
  present,
  type BlockView,
  type ChildrenWindowRead,
  type FilterNode,
  type ListAt,
} from '@aleph/shared'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { DIRECTOR, DONE, HOME, PROJECT, SOURCE, STATUS, TODO, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { changedOutside, reloadInSlices, rowsToChange } from '../../../test-support/outside-reload.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { addTag, removeTag } from './tag-edits.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addPropertyValue } from './block-properties.js'
import { updatePropertyDefinition } from './property-definitions.js'
import type { Ctx } from './context.js'
import { deferredLabelsFrom, settleLabels } from './labels.js'
import { libraryOrphans } from './library-filing.js'
import { ListFilters } from './list-filter.js'
import { ListKeeper, sortWhole, type OrderColumns, type WholeOrders } from './list-kept.js'
import { readChildrenWindows, readListWindows } from './list-window.js'
import { createPlacement, movePlacement } from './placement-edits.js'
import { positionAfterLast } from './positions.js'
import { fieldRowId } from './tag-fields.js'
import { trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'
import { getBlockView, setBlockView } from './views.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-list-kept-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The views that order a list: by its text, its times, a field, grouped by one, done tasks hidden. */
const VIEWS: BlockView[] = [
  { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
  { sort: { by: 'created', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
  { sort: { by: 'edited', propertyId: null, desc: false }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
  { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: DIRECTOR, hideDone: false, showFields: [STATUS], showPath: false },
  { sort: { by: 'field', propertyId: STATUS, desc: true }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
  { sort: null, groupPropertyId: STATUS, hideDone: false, showFields: null, showPath: false, numbered: true },
  // Sorted by the words a value shows, which a rename of its node changes (EA15b part 2).
  { sort: { by: 'field', propertyId: DIRECTOR, desc: false }, groupPropertyId: STATUS, hideDone: false, showFields: null, showPath: false, numbered: true },
]

/**
 * The walk's index with a keeper beside it, each change set given to it
 * (`step`), as the session drains them. With `late`, a whole sort reads the
 * list when it is asked and answers once the writes made right after have
 * gone, as the search thread answers.
 */
function session(late = false) {
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  const changes = new ChangeSets(db)
  changes.install()
  const whole: Ctx = {
    db,
    requestOrgSync: () => {
      trashHeld.settle()
    },
  }
  let sorts = 0
  const orders: WholeOrders | null = late
    ? (parentId, view, only) => {
        sorts++
        const read = sortWhole(whole, parentId, view, only)
        return new Promise<OrderColumns | null>((resolve) =>
          setImmediate(() => {
            resolve(read)
          }),
        )
      }
    : null
  const lists = new ListKeeper({ from: 0, orders })
  const filters = new ListFilters()
  const ctx: Ctx = { ...whole, lists, filters }
  const step = () => {
    const body = changes.drain()
    if (body === null) return
    filters.take(ctx, body)
    lists.take(ctx, body)
  }
  return { ctx, whole, lists, step, sorts: () => sorts }
}

/** Every list a view orders, and the Library's orphans when its view orders it. */
function orderedLists(): Array<[parentId: string, orphansOnly: boolean]> {
  const ids = db.prepare('SELECT block_id FROM block_views WHERE sort_by IS NOT NULL OR group_property_id IS NOT NULL ORDER BY rowid').pluck().all() as string[]
  return ids.flatMap(
    (id): Array<[string, boolean]> =>
      id === LIBRARY_BLOCK_ID
        ? [
            [id, false],
            [id, true],
          ]
        : [[id, false]],
  )
}

/** The lists the walk reads: each ordered one, and the Library under its filter, with Orphans and without, while it has one. */
function walkedLists(): Array<[parentId: string, orphansOnly: boolean, within: boolean]> {
  const ordered = orderedLists().map(([id, orphansOnly]): [string, boolean, boolean] => [id, orphansOnly, false])
  if (getBlockView(db, LIBRARY_BLOCK_ID)?.where == null || !ordered.some(([id]) => id === LIBRARY_BLOCK_ID)) return ordered
  return [...ordered, [LIBRARY_BLOCK_ID, false, true], [LIBRARY_BLOCK_ID, true, true]]
}

/** The Library's filter the walk sets: its tagged nodes. */
const LIBRARY_FILTER: FilterNode = { kind: 'tag', op: 'has-any', tags: ['task'] }

/** The windows `random` picks of one list, read through its kept order, against the list sorted whole now; what differs. */
async function wrongWindows(ctx: Ctx, whole: Ctx, parentId: string, orphansOnly: boolean, random: () => number, within = false): Promise<string[]> {
  // Under the Library's filter, the whole read takes a filter built fresh.
  if (within) {
    const fresh = new ListFilters()
    whole = { ...whole, filters: fresh }
    await fresh.ready(whole, parentId)
  }
  const read = (at: ListAt, count: number): ChildrenWindowRead => ({
    parentId,
    at,
    count,
    ...(orphansOnly ? { orphansOnly } : {}),
    ...(within ? { within: parentId } : {}),
  })
  const all = present(readChildrenWindows(whole, [read({ index: 0 }, Number.MAX_SAFE_INTEGER)])[0])
  const n = all.length
  const reads: Array<[string, ChildrenWindowRead]> = [['whole', read({ index: 0 }, n + 1)]]
  const count = 1 + Math.floor(random() * 4)
  const k = Math.floor(random() * (n + 1))
  reads.push([`index ${k}`, read({ index: k }, count)])
  if (n > 0) {
    const i = Math.floor(random() * n)
    const row = present(all.rows[i])
    reads.push([`after ${i}`, read({ after: row.placement.id, index: i }, count)])
    reads.push([`before ${i}`, read({ before: row.placement.id, index: i }, count)])
    reads.push([`from ${i}`, read({ from: row.placement.id, index: i }, count)])
    reads.push([`around ${i}`, read({ around: row.placement.id, index: i }, count)])
    reads.push([`around block ${i}`, read({ around: row.block.id, index: i, block: true }, count)])
  }
  const got = await readListWindows(
    ctx,
    reads.map(([, r]) => r),
  )
  const want = readChildrenWindows(
    whole,
    reads.map(([, r]) => r),
  )
  const out: string[] = []
  reads.forEach(([label], i) => {
    try {
      expect(got[i]).toEqual(want[i])
    } catch (e) {
      out.push(
        `${parentId}${orphansOnly ? ' (orphans)' : ''}${within ? ' (filtered)' : ''}, ${label}: ${(e as Error).message.split('\n').slice(0, 8).join(' ')}`,
      )
    }
  })
  return out
}

/** A list of `n` rows under Home, its texts out of your order, every fifth a done task. */
function longList(ctx: Ctx, n: number): string {
  const list = createBlock(ctx, 'A long list', null, HOME, 'zz').block.id
  let key: string | null = null
  for (let i = 0; i < n; i++) {
    key = generateKeyBetween(key, null)
    createBlock(ctx, `row ${String((i * 7919) % n).padStart(4, '0')}`, null, list, key)
  }
  return list
}

/** Each kept order's rows, by its list, as the keeper holds them now. */
function keptNow(ctx: Ctx, lists: ListKeeper): Map<string, { parentId: string; orphansOnly: boolean; view: BlockView; rows: string }> {
  const out = new Map<string, { parentId: string; orphansOnly: boolean; view: BlockView; rows: string }>()
  for (const [parentId, orphansOnly] of orderedLists()) {
    const view = getBlockView(db, parentId)
    const order = view === null ? null : lists.kept(ctx, parentId, view, orphansOnly)
    if (order === null) continue
    const rows = order
      .window(0, order.length)
      .map((r) => r.placement)
      .join(' ')
    out.set(`${parentId}${orphansOnly ? ' orphans' : ''}`, { parentId, orphansOnly, view: present(view), rows })
  }
  return out
}

/** The option rows of STATUS, in their order. */
function statusOptions(): string[] {
  return db
    .prepare(
      'SELECT p.block_id FROM placements p WHERE p.parent_id = (SELECT c.id FROM placements cp JOIN blocks c ON c.id = cp.block_id WHERE cp.parent_id = ? AND c.kind = ?) ORDER BY p.position',
    )
    .pluck()
    .all(STATUS, OPTIONS_KIND) as string[]
}

describe("a long list's kept order", () => {
  it('moves a row whose text changed, and a row that joined, with no sort of the whole list', async () => {
    const { ctx, whole, step, sorts } = session(true)
    const list = longList(ctx, 300)
    setBlockView(ctx, list, present(VIEWS[0]))
    step()
    const read: ChildrenWindowRead = { parentId: list, at: { index: 0 }, count: 400 }
    const first = readListWindows(ctx, [read])
    expect(await first).toEqual(readChildrenWindows(whole, [read]))
    expect(sorts()).toBe(1)
    const rows = present((await first)[0]).rows
    updateBlock(ctx, present(rows[0]).block.id, 'zzz last now', null)
    step()
    createBlock(ctx, 'aaa first now', null, list, positionAfterLast(db, list))
    step()
    trashBlock(ctx, present(rows[10]).block.id)
    step()
    const after = await readListWindows(ctx, [read])
    expect(after).toEqual(readChildrenWindows(whole, [read]))
    expect(present(present(after[0]).rows[0]).block.content).toBe('aaa first now')
    expect(present(present(after[0]).rows.at(-1)).block.content).toBe('zzz last now')
    expect(sorts()).toBe(1)
  })

  it("moves the rows whose value follows a node once a rename's edit ends, and none while it is typed (EA15b part 2)", async () => {
    const { ctx, whole, lists, step } = session()
    const make = (text: string, parent: string) => createBlock(ctx, text, null, parent, positionAfterLast(db, parent)).block.id
    const ana = make('Ana', HOME)
    const rui = make('Rui', HOME)
    const list = make('Films', HOME)
    for (let i = 0; i < 8; i++) {
      const row = make(`Film ${i}`, list)
      const [label, node] = i % 2 === 0 ? ['Ana', ana] : ['Rui', rui]
      addPropertyValue(ctx, { id: fieldRowId(row, DIRECTOR), blockId: row, propertyId: DIRECTOR }, label, node)
    }
    setBlockView(ctx, list, present(VIEWS[6]))
    step()
    const read: ChildrenWindowRead = { parentId: list, at: { index: 0 }, count: 20 }
    const directors = async () =>
      present((await readListWindows(ctx, [read]))[0]).rows.map((r) =>
        db
          .prepare('SELECT ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?')
          .pluck()
          .get(r.block.id),
      )
    expect(await directors()).toEqual([ana, ana, ana, ana, rui, rui, rui, rui])
    const view = present(getBlockView(db, list))
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    // Typed: the files keep "Ana", and so does the list's order.
    updateBlock(ctx, ana, 'Sonia', null, { labels: 'later' })
    step()
    expect(await readListWindows(ctx, [read])).toEqual(readChildrenWindows(whole, [read]))
    expect(await directors()).toEqual([ana, ana, ana, ana, rui, rui, rui, rui])
    // The edit ended: its holders move past Rui's, the list still kept.
    settleLabels(ctx, ana)
    step()
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    expect(await readListWindows(ctx, [read])).toEqual(readChildrenWindows(whole, [read]))
    expect(await directors()).toEqual([rui, rui, rui, rui, ana, ana, ana, ana])
  })

  it('moves the rows whose value names a node that gains or loses a place, the change set naming the node alone (ME2)', async () => {
    const { ctx, whole, lists, step } = session()
    const make = (text: string, parent: string) => createBlock(ctx, text, null, parent, positionAfterLast(db, parent)).block.id
    const list = make('Directors', HOME)
    // A value's node with no place of its own: a node only while another value holds it too.
    const ana = make('Ana', list)
    db.prepare('DELETE FROM placements WHERE block_id = ?').run(ana)
    const bea = make('Bea', HOME)
    const [one, two, three, four] = ['one', 'two', 'three', 'four'].map((text) => make(text, list))
    const value = (row: string, field: string, label: string, node: string | null) =>
      addPropertyValue(ctx, { id: fieldRowId(row, field), blockId: row, propertyId: field }, label, node)
    // The same label held by a node and by plain text: one group while the node is no node, two once it is.
    value(present(one), DIRECTOR, 'Ana', ana)
    value(present(one), STATUS, 'z', null)
    value(present(two), DIRECTOR, 'Ana', null)
    value(present(two), STATUS, 'a', null)
    value(present(three), DIRECTOR, 'Bea', bea)
    value(present(three), STATUS, 'm', null)
    value(present(four), DIRECTOR, 'Ana', null)
    value(present(four), STATUS, 'q', null)
    setBlockView(ctx, list, present(VIEWS[3]))
    step()
    const read: ChildrenWindowRead = { parentId: list, at: { index: 0 }, count: 20 }
    const order = async () => present((await readListWindows(ctx, [read]))[0]).rows.map((r) => r.block.content)
    const view = present(getBlockView(db, list))
    const noNode = await order()
    expect(noNode).toEqual(present(readChildrenWindows(whole, [read])[0]).rows.map((r) => r.block.content))
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    // The node is given a row: the change set names it, and no value, and the rows holding it move.
    createPlacement(ctx, ana, HOME, positionAfterLast(db, HOME))
    step()
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    const placed = await order()
    expect(placed).toEqual(present(readChildrenWindows(whole, [read])[0]).rows.map((r) => r.block.content))
    expect(placed).not.toEqual(noNode)
    // And taken away again: they move back.
    db.prepare('DELETE FROM placements WHERE block_id = ?').run(ana)
    step()
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    expect(await order()).toEqual(noNode)
  })

  it('sorts again once the view changes, or the options its field sorts by', async () => {
    const { ctx, whole, lists, step } = session()
    const list = longList(ctx, 40)
    setBlockView(ctx, list, present(VIEWS[3]))
    step()
    const read: ChildrenWindowRead = { parentId: list, at: { index: 0 }, count: 100 }
    await readListWindows(ctx, [read])
    const view = present(getBlockView(db, list))
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    // The options swapped: every row with a status compares another way.
    const [todo] = statusOptions()
    movePlacement(
      ctx,
      db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(todo) as string,
      statusOptions().length > 0 ? (db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(todo) as string) : HOME,
      'zzzz',
    )
    step()
    expect(lists.kept(ctx, list, view, false)).toBeNull()
    expect(await readListWindows(ctx, [read])).toEqual(readChildrenWindows(whole, [read]))
    expect(lists.kept(ctx, list, view, false)).not.toBeNull()
    setBlockView(ctx, list, present(VIEWS[0]))
    step()
    expect(lists.kept(ctx, list, view, false)).toBeNull()
    expect(await readListWindows(ctx, [read])).toEqual(readChildrenWindows(whole, [read]))
  })

  // A reload of many headings lands in slices (EA15b part 4, step 7): the
  // keeper takes each slice's change set, on an index where a heading whose
  // rows were dropped is not yet written again.
  it('equals the list sorted whole after a change of many headings made outside Aleph, landed in slices', async () => {
    const { ctx, whole, lists, step } = session()
    const rows = rowsToChange(ctx)
    // Home by its text, Project by its times, the Library by its text: each read once, so its order is kept.
    setBlockView(ctx, HOME, present(VIEWS[0]))
    setBlockView(ctx, PROJECT, present(VIEWS[1]))
    setBlockView(ctx, LIBRARY_BLOCK_ID, present(VIEWS[0]))
    step()
    const ordered = orderedLists()
    expect(ordered).toHaveLength(4)
    await readListWindows(
      ctx,
      ordered.map(([parentId, orphansOnly]) => ({ parentId, at: { index: 0 }, count: 5, ...(orphansOnly ? { orphansOnly } : {}) })),
    )
    expect(keptNow(ctx, lists).size).toBe(4)
    const before = keptNow(ctx, lists)
    const { size, slices } = await reloadInSlices(db, (text) => changedOutside(text, rows), step)
    ctx.requestOrgSync()
    step()
    expect(size).toBeGreaterThanOrEqual(50)
    expect(slices).toBeGreaterThan(50)
    // Home's order was kept through it, and moved.
    const after = keptNow(ctx, lists)
    expect(after.get(HOME)?.rows).toBeDefined()
    expect(present(after.get(HOME)).rows).not.toBe(present(before.get(HOME)).rows)
    const random = seeded(0x51ce)
    const wrong: string[] = []
    for (let round = 0; round < 4; round++) {
      for (const [parentId, orphansOnly] of ordered) wrong.push(...(await wrongWindows(ctx, whole, parentId, orphansOnly, random)))
    }
    const orphans = [...lists.orphans(ctx)].sort()
    const fresh = [...libraryOrphans(db)].sort()
    if (JSON.stringify(orphans) !== JSON.stringify(fresh)) wrong.push(`orphans: kept ${orphans.join(' ')}, now ${fresh.join(' ')}`)
    expect(wrong.join('\n  ')).toBe('')
  }, 60_000)

  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
  for (const late of [false, true]) {
    it(`equals the list sorted whole after every write of a ${STEPS}-step walk${late ? ', each sort answered late' : ''}`, async () => {
      const { ctx, whole, lists, step } = session(late)
      // The late walk's seed 0x1a80 since 2026-12-09, when the walk gained formula rows (FX2 step 6) and 0x1a7e and
      // 0x1a7f fell short of the orphans shown.
      const random = seeded(late ? 0x1a80 : 0x0bde4)
      const { ops, at, pick } = walkOps(ctx, random, { restores: false })
      // A few orphans in the Library: made with no place, filed there by a tag, then untagged; and the Library sorted.
      // Deleting a tagged row at its one place puts it in the Trash, so a row on Home makes none.
      for (const name of ['Orphan A', 'Orphan B', 'Orphan C']) {
        const { id } = createBlock(ctx, name, null, null, '').block
        addTag(ctx, id, 'note')
        removeTag(ctx, id, 'note')
      }
      // And one tagged, which the Library's filter keeps, with Orphans on too.
      addTag(ctx, createBlock(ctx, 'Orphan D', null, null, '').block.id, 'task')
      expect(libraryOrphans(db).size, 'the orphans the walk starts from').toBe(4)
      setBlockView(ctx, LIBRARY_BLOCK_ID, { ...present(VIEWS[0]), where: { filter: LIBRARY_FILTER } })
      step()
      const live = () =>
        db
          .prepare(
            "SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND kind IS NULL AND id NOT LIKE '00000000-0000-0000-0000-%' ORDER BY rowid",
          )
          .pluck()
          .all() as string[]
      ops.push(
        () => {
          trashBlock(ctx, pick(live()))
        },
        // An option moved, renamed: the rows its field orders move with it.
        () => {
          const options = statusOptions()
          if (options.length < 2) return
          const moved = pick(options)
          const placement = db.prepare('SELECT id, parent_id FROM placements WHERE block_id = ?').get(moved) as { id: string; parent_id: string }
          movePlacement(ctx, placement.id, placement.parent_id, positionAfterLast(db, placement.parent_id))
        },
        () => updateBlock(ctx, pick([TODO, DONE]), pick(['Todo', 'To do', 'Done', 'Finished']), null),
        () => updatePropertyDefinition(ctx, STATUS, { name: pick(['status', 'state']) }),
        // A word typed in a node values name, its labels deferred to the
        // edit's end, and the edit ended (EA15b part 2): a list sorted or
        // grouped by its field moves its holders then.
        () => {
          const named = db
            .prepare('SELECT DISTINCT ref_block_id FROM block_property_values WHERE ref_block_id IS NOT NULL ORDER BY rowid')
            .pluck()
            .all() as string[]
          if (named.length > 0) updateBlock(ctx, pick(named), pick(['Ana', 'Zé', `Typed ${at.n}`, 'Done', 'Todo']), null, { labels: 'later' })
        },
        () => {
          for (const id of db.prepare('SELECT id FROM blocks ORDER BY rowid').pluck().all() as string[])
            if (deferredLabelsFrom(db, id) !== undefined) settleLabels(ctx, id)
        },
      )
      let moved = 0
      let dropped = 0
      // Steps whose Library, under its filter, showed nodes, and orphans among them.
      let filteredSteps = 0
      let orphansShown = 0
      let before = keptNow(ctx, lists)
      for (at.n = 0; at.n < STEPS; at.n++) {
        if (at.n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
        // A read sent before this step's write, answered after it.
        const lists0 = orderedLists()
        const reading = late && lists0.length > 0 ? readListWindows(ctx, [{ parentId: pick(lists0)[0], at: { index: 0 }, count: 5 }]) : null
        const write = () => {
          try {
            pick(ops)()
          } catch {
            // A refused operation changes nothing, or rolls back what it began.
          }
        }
        // One step in ten is a large write of three (EA15b part 3): in
        // slices, inside one transaction, the keeper taking each slice's
        // change set, and a sort asked before it answering between two.
        if (throughLineAt(at.n)) await throughLine(db, [write, write, write], step)
        else write()
        // Every tenth step, the next view on a list of two rows or more.
        if (at.n % 10 === 7) {
          const ids = db
            .prepare(
              'SELECT parent_id FROM placements WHERE parent_id IS NOT NULL AND parent_id NOT LIKE ? GROUP BY parent_id HAVING COUNT(*) > 1 ORDER BY MIN(rowid)',
            )
            .pluck()
            .all('00000000-0000-0000-0000-%') as string[]
          try {
            if (ids.length > 0) setBlockView(ctx, pick(ids), present(VIEWS[Math.floor(at.n / 10) % VIEWS.length]))
          } catch {
            // A block that takes no view: the walk goes on.
          }
        }
        step()
        // What the step did to the orders kept before it: moved rows, or let the order go.
        const after = keptNow(ctx, lists)
        for (const [key, was] of before) {
          const now = after.get(key)
          if (now === undefined) dropped++
          else if (now.rows !== was.rows) moved++
        }
        if (reading !== null) await reading
        const all = walkedLists()
        const checked = at.n % 25 === 24 ? all : Array.from({ length: Math.min(3, all.length) }, () => pick(all))
        // The Library under its filter, read every step while it has one.
        for (const list of all) if (list[2] && !checked.includes(list)) checked.push(list)
        if (all.some((list) => list[2])) {
          const [plain, orphans] = await readListWindows(
            ctx,
            [true, false].map((o) => ({
              parentId: LIBRARY_BLOCK_ID,
              at: { index: 0 },
              count: 0,
              within: LIBRARY_BLOCK_ID,
              ...(o ? {} : { orphansOnly: true }),
            })),
          )
          if (present(plain).length > 0) filteredSteps++
          if (present(orphans).length > 0) orphansShown++
        }
        const wrong: string[] = []
        for (const [parentId, orphansOnly, within] of checked) {
          wrong.push(...(await wrongWindows(ctx, whole, parentId, orphansOnly, random, within)))
        }
        const orphans = [...lists.orphans(ctx)].sort()
        const fresh = [...libraryOrphans(db)].sort()
        if (JSON.stringify(orphans) !== JSON.stringify(fresh)) wrong.push(`orphans: kept ${orphans.join(' ')}, now ${fresh.join(' ')}`)
        expect(wrong, `step ${at.n}`).toEqual([])
        before = keptNow(ctx, lists)
      }
      // The walk moved rows in kept orders, and let some go.
      expect(moved).toBeGreaterThan(20)
      expect(dropped).toBeGreaterThan(0)
      expect(filteredSteps).toBeGreaterThan(STEPS / 2)
      expect(orphansShown).toBeGreaterThan(STEPS / 10)
    }, 240_000)
  }
})

// The writer's fixed cases (audit W17): a view on three lists as each case starts, each read once so the keeper
// holds its order, the keeper taking each step's change set; at the end of a case every kept window equals the
// list sorted whole.
describe("a long list's kept order, over the writer's cases", () => {
  it.each(SCENARIOS)('equals the list sorted whole after %s', async (_name, run) => {
    const { ctx, whole, step } = session()
    setBlockView(ctx, HOME, present(VIEWS[0]))
    setBlockView(ctx, PROJECT, present(VIEWS[3]))
    setBlockView(ctx, LIBRARY_BLOCK_ID, present(VIEWS[0]))
    step()
    for (const [parentId, orphansOnly] of orderedLists()) {
      await readListWindows(ctx, [{ parentId, at: { index: 0 }, count: 50, ...(orphansOnly ? { orphansOnly } : {}) }])
    }
    run(ctx, () => {
      step()
    })
    step()
    const random = seeded(0x17)
    const wrong: string[] = []
    for (const [parentId, orphansOnly] of orderedLists()) wrong.push(...(await wrongWindows(ctx, whole, parentId, orphansOnly, random)))
    expect(wrong.join('\n  ')).toBe('')
  })
})
