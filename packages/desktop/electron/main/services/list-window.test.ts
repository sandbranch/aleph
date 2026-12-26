// Every window of a list is the same slice of its whole read (EA10,
// docs/plans/ea10-long-lists-by-window.md, §2): a list read by window gives
// the rows `getChildren` gives, in the order the list shows them, each as
// finished (counts, clone marks, facts, views, the Library's orphan mark),
// and the list's length. Held over the writer's random walk, views set on
// random rows as it goes, at every kind of window: a jump, a step past a
// row, the rows before one, and a reveal. So is every list of entries: a
// tag's rows, each References section, each named section, the Trash. And
// the Library under its filter (docs/plans/library-filter.md): its nodes the
// filter shows, with Orphans and without.
//
// A tag's rows and the Trash are held to a slice of the same read
// (`readTaggedWindow`, `readTrashWindows`), so a change to what the read
// gives, made alike on both sides, passes the walk (test audit MA8). What
// each gives is held by fixed cases with their answers written out. For a
// tag's rows: "lists a tag's rows newest edit first, and leaves out a row in
// the Trash and a row with no place" here; library-home.test.ts's listing of
// a node in two places as a clone, at its Library entry; tag-inheritance's
// rows of a tag another extends; row-facts.test.ts's facts on each row,
// held to the reads they replace. For the Trash: trash-view.test.ts's
// "forgets a block deleted for good, and empties" (its entries in order, one
// gone) and "leaves out a block with nothing to show", and the entries
// workspace-trash.test.ts reads from the folder's trash file.
//
// A list in its view is read whole and by window through the same order
// (`viewOrder`): with its descending sort turned around (Table 2.1, row 18
// of docs/test-audit.md), the walks here pass, and the first three cases of
// list-kept's "a long list's kept order" and views.test.ts's "sorts by text,
// either way" fail (ME5, run again in step 12).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { generateKeyBetween, LIBRARY_BLOCK_ID, LIBRARY_RESTING_VIEW, present, type BlockView, type BlockWithPlacement, type EntriesList, type ListAt, type ReferenceEntry } from '@aleph/shared'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { DONE, HOME, PERSON, SOURCE, STATUS, DIRECTOR, TODO, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { addTag, removeTag } from './tag-edits.js'
import { createBlock, setTaskState, updateBlock } from './block-edits.js'
import { addPropertyValue } from './block-properties.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { readTaggedWindow } from './tagged-window.js'
import { planning } from './candidates.js'
import type { Ctx } from './context.js'
import { deleteRendering } from './delete-rendering.js'
import { readEntriesWindows } from './entries-window.js'
import { ListFilters } from './list-filter.js'
import { countStretch, readChildrenWindow } from './list-window.js'
import { getUnlinkedMentions } from './unlinked-mentions.js'
import { getBlockReferences, getInverseRelations } from './references.js'
import { getChildren } from './child-rows.js'
import { trashBlock } from './trash.js'
import { readTrashWindows } from './trash-view.js'
import { setBlockView } from './views.js'

let dir: string
let db: Database

beforeEach(() => {
  // A count's first stretch, two rows: the walk's short lists meet every round of it (EA15b part 5b).
  countStretch.rows = 2
  dir = mkdtempSync(join(tmpdir(), 'aleph-list-window-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  countStretch.rows = 1024
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ctxOf = (): Ctx => ({ db, requestOrgSync: () => {} })

/** The views the walk sets: sorted, grouped, done tasks hidden, fields shown, none. */
const VIEWS: Array<BlockView | null> = [
  null,
  { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
  { sort: { by: 'created', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
  { sort: { by: 'edited', propertyId: null, desc: false }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
  { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
  { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: DIRECTOR, hideDone: false, showFields: null, showPath: false, numbered: true },
  { sort: null, groupPropertyId: null, hideDone: false, showFields: [STATUS], showPath: false },
]

/** A whole list as `getChildren` reads it, in the order it shows it. */
function wholeShown(ctx: Ctx, parentId: string | null, orphansOnly: boolean): BlockWithPlacement[] {
  const rows = getChildren(ctx, parentId).filter((row) => !orphansOnly || row.orphan === true)
  if (!rows.some((row) => row.view !== undefined)) return rows
  const shown = [...rows].sort((a, b) => present(a.view).rank - present(b.view).rank)
  // The Library's orphans alone rank among themselves, as their window shows them.
  return orphansOnly ? shown.map((row, i) => ({ ...row, view: { ...present(row.view), rank: i } })) : shown
}

/** Every parent with a row, the roots among them. */
function parents(): Array<string | null> {
  const ids = db.prepare('SELECT parent_id FROM placements WHERE parent_id IS NOT NULL GROUP BY parent_id ORDER BY MIN(rowid)').pluck().all() as string[]
  return [null, ...ids]
}

/** The kinds of list the windows met, so a walk that met none of one fails. */
const seen = new Set<string>()

/**
 * The windows of one list `random` picks, each against its slice of the
 * whole read; what differs. With `within`, the Library under its filter:
 * the whole read cut to the nodes it shows, ranked among themselves.
 */
function wrongWindows(ctx: Ctx, parentId: string | null, orphansOnly: boolean, random: () => number, within = false): string[] {
  const library = within ? present(ctx.filters).library : null
  const whole =
    library === null
      ? wholeShown(ctx, parentId, orphansOnly)
      : wholeShown(ctx, parentId, orphansOnly)
          .filter((row) => library.shows(row.block.id))
          .map((row, i) => (row.view === undefined ? row : { ...row, view: { ...row.view, rank: i } }))
  const n = whole.length
  if (orphansOnly && n > 0) seen.add('orphans')
  if (n > 1) {
    if (whole.some((row) => row.view?.sorted === true)) seen.add('sorted')
    if (whole.some((row) => row.view?.group != null)) seen.add('grouped')
    // A view that shows fields and keeps your order ranks its rows.
    if (whole.some((row) => row.view !== undefined && !row.view.sorted && row.view.group === null)) seen.add('fields shown')
    const view = parentId === null ? null : (db.prepare('SELECT hide_done FROM block_views WHERE block_id = ?').pluck().get(parentId) as number | undefined)
    if (view === 1) seen.add('done hidden')
  }
  const out: string[] = []
  const expectWindow = (label: string, at: ListAt, count: number, start: number, end = start + count) => {
    const got = readChildrenWindow(ctx, { parentId, at, count, ...(orphansOnly ? { orphansOnly } : {}), ...(within && parentId !== null ? { within: parentId } : {}) })
    const from = Math.max(0, Math.min(start, n))
    const want = whole.slice(from, Math.max(from, Math.min(n, end)))
    try {
      expect(got.length).toBe(n)
      expect(got.start).toBe(from)
      // Every row of a window carries its facts; the whole read gives them
      // to its first 500 alone (`ROW_FACTS_CAP`), so past them they are held
      // to a window read at the top, where the whole read has them too.
      expect(got.rows.every((row) => row.facts !== undefined)).toBe(true)
      expect(got.rows.map((row, i) => (want[i]?.facts === undefined ? { ...row, facts: undefined } : row))).toEqual(want)
    } catch (e) {
      out.push(`${parentId ?? 'roots'}${orphansOnly ? ' (orphans)' : ''}${within ? ' (filtered)' : ''}, ${label}: ${(e as Error).message.split('\n').slice(0, 6).join(' ')}`)
    }
  }
  const pickIndex = () => Math.floor(random() * (n + 1))
  const count = 1 + Math.floor(random() * 4)
  expectWindow('whole', { index: 0 }, n + 1, 0)
  const k = pickIndex()
  expectWindow(`index ${k}`, { index: k }, count, k)
  if (n > 0) {
    const i = Math.floor(random() * n)
    const row = present(whole[i])
    expectWindow(`after ${i}`, { after: row.placement.id, index: i }, count, i + 1)
    expectWindow(`before ${i}`, { before: row.placement.id, index: i }, count, Math.max(0, i - count), i)
    expectWindow(`from ${i}`, { from: row.placement.id, index: i }, count, i)
    const around = Math.max(0, i - Math.floor(count / 2))
    expectWindow(`around ${i}`, { around: row.placement.id, index: i }, count, around)
    expectWindow(`around block ${i}`, { around: row.block.id, index: i, block: true }, count, around)
    // A caller that holds the row at another index, or at none: the rows before it are counted all the same.
    expectWindow(`from ${i}, held at no index`, { from: row.placement.id, index: 0 }, count, i)
    expectWindow(`after ${i}, held at another index`, { after: row.placement.id, index: n - i }, count, i + 1)
    expectWindow(`around block ${i}, held at no index`, { around: row.block.id, index: 0, block: true }, count, around)
  }
  // A row no longer in the list: read at the index the caller had.
  expectWindow('after a row gone', { after: 'gone', index: Math.min(2, n) }, count, Math.min(2, n))
  return out
}

/** `read` with its carriers walked in update order, never looked up first (`planning.lookupCap`, EA5). */
function walked<T>(read: () => T): T {
  const cap = vi.spyOn(planning, 'lookupCap').mockReturnValue(0)
  try {
    return read()
  } finally {
    cap.mockRestore()
  }
}

/** A tag's windows, each against its slice of the whole read, its length the rows' count, walked or looked up; what differs. */
function wrongTagWindows(ctx: Ctx, tag: string, random: () => number): string[] {
  const whole = readTaggedWindow(ctx, tag, 0, Number.MAX_SAFE_INTEGER)
  const out: string[] = []
  try {
    expect(whole.length).toBe(whole.rows.length)
    for (let i = 0; i < 3; i++) {
      const start = Math.floor(random() * (whole.length + 1))
      const count = 1 + Math.floor(random() * 4)
      const got = readTaggedWindow(ctx, tag, start, count)
      expect(got.length).toBe(whole.length)
      expect(got.rows).toEqual(whole.rows.slice(start, start + count))
      expect(walked(() => readTaggedWindow(ctx, tag, start, count))).toEqual(got)
    }
  } catch (e) {
    out.push(`#${tag}: ${(e as Error).message.split('\n').slice(0, 6).join(' ')}`)
  }
  return out
}

/** Each list of entries of `blockId`, by window, against its slice of the whole read, and its length the section's total; what differs. */
function wrongEntryWindows(ctx: Ctx, blockId: string, random: () => number): string[] {
  const all = Number.MAX_SAFE_INTEGER
  const refs = getBlockReferences(ctx, blockId, all, 0, all, 0, all, 0, null)
  const named = getInverseRelations(ctx, blockId, all)
  const lists: Array<[string, EntriesList, ReferenceEntry[], number]> = [
    ['Mentioned in', { kind: 'mentions', blockId }, refs.mentionedIn, refs.mentionedInTotal],
    ...refs.appearsAsProperty.map((g): [string, EntriesList, ReferenceEntry[], number] => [`Appears as ${g.propertyName}`, { kind: 'field', blockId, name: g.propertyName }, g.entries, g.total]),
    ...named.map((section): [string, EntriesList, ReferenceEntry[], number] => [section.name, { kind: 'named', blockId, name: section.name }, section.entries, section.total]),
    ['Unlinked mentions', { kind: 'unlinked', blockId }, ...((u) => [u.entries, u.total] as const)(getUnlinkedMentions(ctx, blockId, all, 0))],
  ]
  const out: string[] = []
  for (const [label, list, whole, total] of lists) {
    if (whole.length > 0) seen.add(list.kind)
    const n = whole.length
    const k = Math.floor(random() * (n + 1))
    for (const [start, count] of [[0, n + 1], [k, 1 + Math.floor(random() * 4)]] as const) {
      const [got] = readEntriesWindows(ctx, [{ list, start, count }])
      try {
        expect(total).toBe(n)
        expect(present(got).length).toBe(n)
        expect(present(got).start).toBe(Math.min(start, n))
        expect(present(got).rows).toEqual(whole.slice(start, start + count))
      } catch (e) {
        out.push(`${blockId}, ${label} from ${start}: ${(e as Error).message.split('\n').slice(0, 6).join(' ')}`)
      }
    }
  }
  return out
}

/** The Trash by window, against its slices; what differs. */
function wrongTrashWindows(ctx: Ctx, random: () => number): string[] {
  const whole = present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows
  if (whole.length > 0) seen.add('trash')
  const out: string[] = []
  for (let i = 0; i < 2; i++) {
    const start = Math.floor(random() * (whole.length + 1))
    const count = 1 + Math.floor(random() * 4)
    const got = present(readTrashWindows(ctx, [[start, count]])[0])
    try {
      expect(got.length).toBe(whole.length)
      expect(got.rows).toEqual(whole.slice(start, start + count))
    } catch (e) {
      out.push(`the Trash from ${start}: ${(e as Error).message.split('\n').slice(0, 6).join(' ')}`)
    }
  }
  return out
}

describe('a list read by window', () => {
  it("gives every window as the same slice of the whole read, over the writer's walk", async () => {
    const ctx = ctxOf()
    const random = seeded(Number(process.env['ALEPH_WALK_SEED'] ?? 0x11575))
    const { ops, at, pick } = walkOps(ctx, random)
    // A node named by rows that don't link to it, and by rows that do; and
    // the director field named the other way at times, so Ana's holders
    // move between References and a named section.
    const city = createBlock(ctx, 'Lisboa', null, HOME, 'lx').block.id
    const live = () => db.prepare("SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND kind IS NULL AND id NOT LIKE '00000000-0000-0000-0000-%' ORDER BY rowid").pluck().all() as string[]
    ops.push(
      () => createBlock(ctx, `Back in Lisboa ${at.n}`, null, pick([HOME, ...live()]), `lx${String(at.n).padStart(5, '0')}`),
      () => updateBlock(ctx, pick(live()), `Lisboa, again ${at.n}`, null),
      () => updateBlock(ctx, pick(live()), `Seen [[id:${city}][Lisboa]] ${at.n}`, null),
      () => updatePropertyDefinition(ctx, DIRECTOR, { inverseName: random() < 0.5 ? null : 'Directed' }),
    )
    // From the first step, whatever road the walk takes: a film Ana directed,
    // the director field named the other way, and a few orphans in the
    // Library, each kept there by a mention once its place on Home is gone,
    // then the mention deleted (a tag kept none: its row went to the Trash
    // with its place).
    const film = createBlock(ctx, 'A second film', null, HOME, 'f2').block.id
    addPropertyValue(ctx, { id: 'f2', blockId: film, propertyId: DIRECTOR }, 'Ana', PERSON)
    updatePropertyDefinition(ctx, DIRECTOR, { inverseName: 'Directed' })
    for (const name of ['Orphan A', 'Orphan B', 'Orphan C']) {
      const row = createBlock(ctx, name, null, HOME, `o-${name}`)
      const mention = createBlock(ctx, `See [[id:${row.block.id}][${name}]]`, null, HOME, `o-${name}-m`)
      deleteRendering(ctx, row.placement.id)
      deleteRendering(ctx, mention.placement.id)
    }
    for (at.n = 0; at.n < 300; at.n++) {
      if (at.n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
      try {
        pick(ops)()
      } catch {
        // A refused operation changes nothing, or rolls back what it began.
      }
      // Every tenth step, the next view on a list of two rows or more.
      if (at.n % 10 === 7) {
        const ids = db
          .prepare(
            'SELECT parent_id FROM placements WHERE parent_id IS NOT NULL AND parent_id NOT LIKE ? GROUP BY parent_id HAVING COUNT(*) > 1 ORDER BY MIN(rowid)',
          )
          .pluck()
          .all('00000000-0000-0000-0000-%') as string[]
        try {
          if (ids.length > 0) setBlockView(ctx, pick(ids), (VIEWS[Math.floor(at.n / 10) % VIEWS.length] ?? null))
        } catch {
          // A block that takes no view: the walk goes on.
        }
      }
      // Each step a few lists, and every list every fiftieth.
      const all = parents()
      const lists = at.n % 50 === 49 ? all : Array.from({ length: 6 }, () => pick(all))
      const wrong = lists.flatMap((parentId) => wrongWindows(ctx, parentId, false, random))
      wrong.push(...wrongWindows(ctx, LIBRARY_BLOCK_ID, true, random))
      // A tag's rows by window too (§2).
      const tags = db.prepare('SELECT DISTINCT tag FROM block_tags ORDER BY tag').pluck().all() as string[]
      for (const tag of tags) wrong.push(...wrongTagWindows(ctx, tag, random))
      // Every list of entries of a few nodes, and the Trash.
      for (const id of [PERSON, TODO, DONE, city, pick(live())]) wrong.push(...wrongEntryWindows(ctx, id, random))
      wrong.push(...wrongTrashWindows(ctx, random))
      expect(wrong, `step ${at.n}`).toEqual([])
    }
    expect([...seen].sort()).toEqual(['done hidden', 'field', 'fields shown', 'grouped', 'mentions', 'named', 'orphans', 'sorted', 'trash', 'unlinked'])
  }, 180_000)

  it("gives every window of the Library under its filter as the same slice of its whole read, over the writer's walk", async () => {
    const base = ctxOf()
    const random = seeded(Number(process.env['ALEPH_WALK_SEED'] ?? 0x11b7f))
    const { ops, at, pick } = walkOps(base, random, { restores: false })
    for (const name of ['Orphan A', 'Orphan B', 'Orphan C']) {
      const row = createBlock(base, name, null, HOME, `o-${name}`)
      addTag(base, row.block.id, 'note')
      deleteRendering(base, row.placement.id)
      removeTag(base, row.block.id, 'note')
    }
    // Orphan B and the Library's tasks.
    const where = { filter: { kind: 'any' as const, children: [{ kind: 'text' as const, text: 'orphan b' }, { kind: 'tag' as const, op: 'has-any' as const, tags: ['task'] }] } }
    setBlockView(base, LIBRARY_BLOCK_ID, { ...LIBRARY_RESTING_VIEW, where })
    let cut = 0
    for (at.n = 0; at.n < 300; at.n++) {
      if (at.n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
      try {
        pick(ops)()
      } catch {
        // A refused operation changes nothing, or rolls back what it began.
      }
      // The filter built fresh for the index as it is now; its upkeep is `list-filter.test.ts`'s.
      const filters = new ListFilters()
      const ctx: Ctx = { ...base, filters }
      await filters.ready(ctx, LIBRARY_BLOCK_ID)
      expect(filters.library.get(), `step ${at.n}`).not.toBeNull()
      const wrong = [...wrongWindows(ctx, LIBRARY_BLOCK_ID, false, random, true), ...wrongWindows(ctx, LIBRARY_BLOCK_ID, true, random, true)]
      expect(wrong, `step ${at.n}`).toEqual([])
      const shown = present(filters.library.get()).matched.size
      if (shown > 0 && shown < getChildren(ctx, LIBRARY_BLOCK_ID).length) cut++
    }
    // The filter left some of the Library's nodes out at most steps.
    expect(cut).toBeGreaterThan(150)
  }, 180_000)

  it('reads a long list by window in your order and in its view', () => {
    const ctx = ctxOf()
    const list = createBlock(ctx, 'A long list', null, HOME, 'zz').block.id
    let key: string | null = null
    for (let i = 0; i < 1_200; i++) {
      key = generateKeyBetween(key, null)
      const id = createBlock(ctx, `row ${String((i * 7919) % 1_200).padStart(4, '0')}`, null, list, key).block.id
      if (i % 5 === 0) setTaskState(ctx, id, 'done')
    }
    const random = seeded(0x10ad)
    for (const view of VIEWS) {
      if (view !== null) setBlockView(ctx, list, view)
      const wrong = Array.from({ length: 5 }, () => wrongWindows(ctx, list, false, random)).flat()
      expect(wrong, JSON.stringify(view)).toEqual([])
    }
  }, 60_000)

  // A numbered document's window says how many headings stand before each row (docs/plans/numbered-rows.md).
  it('counts the headings before a numbered document’s window as the whole list has them', () => {
    const ctx = ctxOf()
    const list = createBlock(ctx, 'A long document', null, HOME, 'zy').block.id
    let key: string | null = null
    // Kept here: a whole read brings facts for its first 500 rows alone.
    const headings = new Set<string>()
    for (let i = 0; i < 700; i++) {
      key = generateKeyBetween(key, null)
      const id = createBlock(ctx, `row ${String((i * 6007) % 700).padStart(4, '0')}`, null, list, key).block.id
      if (i % 4 === 0) {
        createBlock(ctx, 'under it', null, id, 'a0')
        headings.add(id)
      }
      if (i % 6 === 0) setTaskState(ctx, id, 'done')
    }
    const view = { groupPropertyId: null, showFields: null, showPath: false, hideDone: false, sort: null, layout: 'document' as const, numbered: true }
    for (const laid of [view, { ...view, hideDone: true }, { ...view, sort: { by: 'text' as const, propertyId: null, desc: false } }]) {
      setBlockView(ctx, list, laid)
      const whole = wholeShown(ctx, list, false)
      let above = 0
      const expected = whole.map((row) => {
        const at = above
        if (headings.has(row.block.id)) above++
        return [row.block.id, at]
      })
      for (const index of [0, 1, 317, whole.length - 40]) {
        const got = readChildrenWindow(ctx, { parentId: list, at: { index }, count: 40 })
        expect(got.rows.map((row) => [row.block.id, row.headingAt])).toEqual(expected.slice(index, index + 40))
      }
    }
    // Under an outline, numbered or not, nothing is counted.
    setBlockView(ctx, list, { ...view, layout: 'outline' })
    expect(readChildrenWindow(ctx, { parentId: list, at: { index: 317 }, count: 3 }).rows.map((row) => row.headingAt)).toEqual([undefined, undefined, undefined])
  }, 60_000)

  // The tagged window's order and what it leaves out, written out (test audit MA8): the walk holds each window to a
  // slice of the same read, which a change to the read passes.
  it("lists a tag's rows newest edit first, and leaves out a row in the Trash and a row with no place", () => {
    const ctx = ctxOf()
    const rows = ['Post the letter', 'Buy bread', 'Water the plants', 'Call the plumber', 'Return the book'].map((text, i) => {
      const id = createBlock(ctx, text, null, HOME, `er${String(i)}`).block.id
      addTag(ctx, id, 'errand')
      return id
    })
    // Each row's last edit, an hour apart, out of the order they were made in.
    const edited = db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?')
    for (const [i, hour] of [3, 5, 1, 4, 2].entries()) edited.run(Date.UTC(2026, 0, 10, hour), rows[i])
    trashBlock(ctx, present(rows[3]))
    db.prepare('DELETE FROM placements WHERE block_id = ?').run(rows[4])
    const window = readTaggedWindow(ctx, 'errand', 0, 10)
    expect(window.rows.map((r) => r.block.content)).toEqual(['Buy bread', 'Post the letter', 'Water the plants'])
    expect(window.length).toBe(3)
    // A window cut from the top, and one past the rows left out.
    expect(readTaggedWindow(ctx, 'errand', 0, 2).rows.map((r) => r.block.content)).toEqual(['Buy bread', 'Post the letter'])
    expect(readTaggedWindow(ctx, 'errand', 2, 1).rows.map((r) => r.block.content)).toEqual(['Water the plants'])
  })
})

// The writer's fixed cases (audit W17): after each step of each case, every window of every list, of each tag's
// rows, of a few nodes' entries and of the Trash is the same slice of its whole read.
describe("a list read by window, over the writer's cases", () => {
  it.each(SCENARIOS)('gives every window as the same slice of its whole read after %s', (_name, run) => {
    const ctx = ctxOf()
    const random = seeded(0x17)
    run(ctx, (label) => {
      const wrong = parents().flatMap((parentId) => wrongWindows(ctx, parentId, false, random))
      wrong.push(...wrongWindows(ctx, LIBRARY_BLOCK_ID, true, random))
      for (const tag of db.prepare('SELECT DISTINCT tag FROM block_tags ORDER BY tag').pluck().all() as string[]) wrong.push(...wrongTagWindows(ctx, tag, random))
      // A node deleted for good by a case has no entries to read.
      for (const id of [PERSON, TODO, DONE]) if (db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined) wrong.push(...wrongEntryWindows(ctx, id, random))
      wrong.push(...wrongTrashWindows(ctx, random))
      expect(wrong.length === 0 ? '' : `${label}:\n  ${wrong.join('\n  ')}`).toBe('')
    })
  })
})
