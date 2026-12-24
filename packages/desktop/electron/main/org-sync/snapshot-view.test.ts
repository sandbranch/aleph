// A list's view in the phone's snapshot (./snapshot-view.ts): the sort, the
// group, done tasks hidden, the fields each row shows and a search result's
// path, on a search node (backlog #1778) and on a plain list (#1803). With the
// rows that hold each result and the values each row's node carries, the
// phone's rules over them (`ListInView.swift`) show the path, the fields and
// the group headings the Mac shows.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  hostTimeZone,
  LIBRARY_RESTING_VIEW,
  NO_VIEW,
  present,
  snapshotProblems,
  type BlockView,
  type BlockWithPlacement,
  type GraphSnapshot,
  type SearchQuery,
} from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import { createBlock } from '../services/block-edits.js'
import { getChildren } from '../services/child-rows.js'
import { pinBlock } from '../services/favorites.js'
import type { Ctx } from '../services/context.js'
import { executeSearchQuery, setBlockKind } from '../services/search.js'
import { setSearchQuery } from '../services/search-queries.js'
import { setBlockView } from '../services/views.js'
import { loadWorkspace } from './load.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot, withResults } from './snapshot.js'
import { snapshotView } from './snapshot-view.js'
import { writeFolderText } from './test-support.js'

const STAMP = '[2026-09-30 Wed 12:00]'
const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const FAVORITES = '00000000-0000-0000-0000-000000000006'
const HOME = '00000000-0000-0000-0000-000000000008'
const GARDEN = 'f8000000-0000-4000-a000-000000000001'
const BEDS = 'f8000000-0000-4000-a000-000000000002'
const BEANS = 'f8000000-0000-4000-a000-000000000003'
const ROSES = 'f8000000-0000-4000-a000-000000000004'
const HEDGE = 'f8000000-0000-4000-a000-000000000005'
const SHED = 'f8000000-0000-4000-a000-000000000006'
const JOB = 'f8000000-0000-4000-a000-000000000011'
const STAGE = 'f8000000-0000-4000-a000-000000000021'
const DUE = 'f8000000-0000-4000-a000-000000000022'
const DOING = 'f8000000-0000-4000-a000-000000000031'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`

// A garden of #job rows: two in a bed, one done, with a stage and a due date;
// a hedge the Library holds alone; a shed in the Library, pinned once
// opened. #job
// gives stage and due.
const SOURCE =
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'Garden', GARDEN) +
  h(4, 'Beds', BEDS) +
  h(5, 'TODO Plant the beans  :job:', BEANS, `:stage: [[id:${DOING}][Doing]]\n:due: <2026-10-08 Thu>\n`) +
  h(5, 'DONE Water the roses  :job:', ROSES, ':due: <2026-10-01 Thu>\n') +
  h(2, 'Library', LIBRARY) +
  h(3, 'Trim the hedge  :job:', HEDGE, ':due: <2026-10-20 Tue>\n') +
  h(3, 'Fix the shed  :job:', SHED) +
  h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'job', JOB) +
  h(4, 'Fields', 'f8000000-0000-4000-a000-000000000041', ':KIND: fields\n') +
  `***** [[ref:${STAGE}][stage]]\n` +
  `***** [[ref:${DUE}][due]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'stage', STAGE, ':TYPE: free\n:MULTI: false\n') +
  h(4, 'Options', 'f8000000-0000-4000-a000-000000000042', ':KIND: options\n') +
  h(5, 'Doing', DOING) +
  h(3, 'due', DUE, ':TYPE: date\n:MULTI: false\n') +
  h(2, 'Favorites', FAVORITES)

const JOBS: SearchQuery = { filter: { kind: 'tag', op: 'has-any', tags: ['job'] } }

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The workspace opened from its folder, with a search node for the jobs under Home, set to `view`. */
function workspace(view: BlockView | null): { db: Database; ctx: Ctx; search: string } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-view-'))
  dirs.push(root)
  const folder = join(root, 'w')
  writeFolderText(folder, SOURCE)
  const load = (db: Database, content: string, trash: string) => {
    loadWorkspace(db, content, { trash })
  }
  const opened = openWorkspaceIndex(join(root, 'index'), folder, { load, loadVersion: 'b', zone: hostTimeZone() })
  if (!opened.ok) throw opened.error
  const ctx: Ctx = { db: opened.db, requestOrgSync: () => {} }
  const search = createBlock(ctx, 'Jobs', null, HOME, 'zz').block.id
  setBlockKind(ctx, search, 'search')
  setSearchQuery(ctx, search, JOBS)
  if (view !== null) setBlockView(ctx, search, view)
  pinBlock(ctx, SHED)
  return { db: opened.db, ctx, search }
}

/** The snapshot as a run writes it: built, then the search's results. */
async function snapshotOf(ctx: Ctx, search: string): Promise<GraphSnapshot> {
  const results = (await executeSearchQuery(ctx, search, JOBS)).map((r) => r.block.id)
  return withResults(present(buildSnapshot(ctx, loadSerializeData(ctx.db))), new Map([[search, results]]), 'sha')
}

/**
 * The path the phone draws above a result, from the snapshot alone
 * (`SearchIndex.crumbs`): up the rows that hold each node, a place outside
 * the Library first, then the Library, Favorites last; Root and Favorites
 * left out, and none when the path is the Library alone.
 */
function phonePath(s: GraphSnapshot, id: string): string[] {
  const parents = new Map<string, string[]>()
  for (const [holder, node] of Object.entries(s.nodes)) {
    if (node.kind === 'search') continue
    for (const row of node.rows ?? []) parents.set(row.id, [...(parents.get(row.id) ?? []), holder])
  }
  const rank = (p: string) => (p === FAVORITES ? 2 : p === LIBRARY ? 1 : 0)
  const out: string[] = []
  for (let at = id; ; ) {
    const next = (parents.get(at) ?? [])
      .filter((p) => p !== id && !out.includes(p))
      .sort((a, b) => rank(a) - rank(b) || present(s.nodes[a]).created - present(s.nodes[b]).created || (a < b ? -1 : 1))[0]
    if (next === undefined || next === ROOT) break
    out.unshift(next)
    at = next
  }
  const named = out.filter((p) => p !== FAVORITES)
  return named.length === 1 && named[0] === LIBRARY ? [] : named
}

/** The path the Mac draws above a result (`EntryPath`, `pathCrumbs`): Root and Favorites left out, none when it is the Library alone. */
function macPath(path: ReadonlyArray<{ blockId: string }> | undefined): string[] {
  const named = (path ?? []).map((a) => a.blockId).filter((id) => id !== ROOT && id !== FAVORITES)
  return named.length === 1 && named[0] === LIBRARY ? [] : named
}

/**
 * The values the phone shows at a row's end, from the snapshot alone: its
 * list's view's fields, or the sort's, each value a node's date or title, or
 * its text.
 */
function phoneDetails(s: GraphSnapshot, list: string, id: string): Array<{ field: string; values: string[] }> {
  const view = present(s.nodes[list]).view
  const shown = view?.show ?? (view?.sort?.by === 'field' && view.sort.field !== undefined ? [view.sort.field] : [])
  const fields = present(s.nodes[id]).fields ?? []
  return shown.flatMap((field) => {
    const values = fields
      .filter((f) => f.field === field)
      .flatMap((f) => f.values)
      .map((v) => s.nodes[v]?.date ?? s.nodes[v]?.title ?? v)
    return values.length === 0 ? [] : [{ field, values }]
  })
}

describe('a search node’s view, on the phone (backlog #1778)', () => {
  it('carries the sort, the group, done tasks hidden, the fields each result shows and its path', async () => {
    const view: BlockView = {
      ...NO_VIEW,
      sort: { by: 'field', propertyId: DUE, desc: true },
      groupPropertyId: STAGE,
      hideDone: true,
      showFields: [STAGE, DUE],
      showPath: true,
    }
    const { db, ctx, search } = workspace(view)
    try {
      const s = await snapshotOf(ctx, search)
      expect(present(s.nodes[search]).view).toEqual({
        sort: { by: 'field', field: DUE, desc: true },
        group: STAGE,
        hideDone: true,
        show: [STAGE, DUE],
        paths: true,
      })
      expect(snapshotProblems(s)).toEqual([])
      // A plain list's view is carried as a search's (backlog #1803), its layout beside it.
      setBlockView(ctx, GARDEN, { ...NO_VIEW, sort: { by: 'text', propertyId: null, desc: false }, showPath: true, layout: 'document' })
      expect(present(present(buildSnapshot(ctx, loadSerializeData(ctx.db))).nodes[GARDEN])).toMatchObject({
        layout: 'document',
        view: { sort: { by: 'text' }, paths: true },
      })
    } finally {
      db.close()
    }
  })

  it('shows each result the path and the fields the Mac shows, worked out from the snapshot', async () => {
    const view: BlockView = { ...NO_VIEW, sort: { by: 'field', propertyId: DUE, desc: false }, showPath: true }
    const { db, ctx, search } = workspace(view)
    try {
      const s = await snapshotOf(ctx, search)
      const mac = await executeSearchQuery(ctx, search, JOBS)
      // In the Mac's order, the sort's field shown: the Library's hedge has no path, and the pinned shed none either.
      expect(present(s.nodes[search]).results).toEqual(mac.map((r) => r.block.id))
      expect(mac.map((r) => r.block.id)).toEqual([ROSES, BEANS, HEDGE, SHED])
      for (const r of mac) {
        expect(phonePath(s, r.block.id), r.block.id).toEqual(macPath(r.view?.path))
        const macDetails = (r.view?.details ?? []).map((d) => ({ field: d.propertyId, values: d.values }))
        expect(phoneDetails(s, search, r.block.id), r.block.id).toEqual(macDetails)
      }
      expect(phonePath(s, BEANS)).toEqual([HOME, GARDEN, BEDS])
      expect(phonePath(s, HEDGE)).toEqual([])
      expect(phoneDetails(s, search, BEANS)).toEqual([{ field: DUE, values: ['2026-10-08'] }])
      expect(phoneDetails(s, search, SHED)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('names the fields the view shows itself, an empty list when it shows none, and none past the view’s own', async () => {
    const shown = workspace({ ...NO_VIEW, showFields: [STAGE] })
    try {
      const s = await snapshotOf(shown.ctx, shown.search)
      expect(present(s.nodes[shown.search]).view).toEqual({ show: [STAGE] })
      expect(phoneDetails(s, shown.search, BEANS)).toEqual([{ field: STAGE, values: ['Doing'] }])
    } finally {
      shown.db.close()
    }
    const none = workspace({ ...NO_VIEW, sort: { by: 'field', propertyId: STAGE, desc: false }, showFields: [] })
    try {
      const s = await snapshotOf(none.ctx, none.search)
      expect(present(s.nodes[none.search]).view).toEqual({ sort: { by: 'field', field: STAGE }, show: [] })
      expect(phoneDetails(s, none.search, BEANS)).toEqual([])
    } finally {
      none.db.close()
    }
    const plain = workspace(null)
    try {
      expect(present((await snapshotOf(plain.ctx, plain.search)).nodes[plain.search]).view).toBeUndefined()
    } finally {
      plain.db.close()
    }
  })

  it('names no field the snapshot leaves out', () => {
    const listed = new Set([STAGE])
    const view: BlockView = { ...NO_VIEW, sort: { by: 'field', propertyId: DUE, desc: true }, groupPropertyId: DUE, showFields: [DUE, STAGE] }
    expect(snapshotView(GARDEN, view, listed)).toEqual({ view: { sort: { by: 'field', desc: true }, show: [STAGE] } })
    expect(snapshotView(GARDEN, { ...NO_VIEW, layout: 'cards', sort: { by: 'created', propertyId: null, desc: true } }, listed)).toEqual({
      layout: 'cards',
      view: { sort: { by: 'created', desc: true } },
    })
    expect(snapshotView(GARDEN, null, listed)).toEqual({})
  })

  it('names nothing of the Library’s own order, Created newest first, and what the person set beside it', () => {
    const listed = new Set([STAGE])
    expect(snapshotView(LIBRARY, LIBRARY_RESTING_VIEW, listed)).toEqual({})
    expect(snapshotView(LIBRARY, { ...LIBRARY_RESTING_VIEW, groupPropertyId: STAGE, hideDone: true }, listed)).toEqual({
      view: { group: STAGE, hideDone: true },
    })
    // Another order on the Library is the person's, and the same order anywhere else is too.
    expect(snapshotView(LIBRARY, { ...NO_VIEW, sort: { by: 'created', propertyId: null, desc: false } }, listed)).toEqual({ view: { sort: { by: 'created' } } })
    expect(snapshotView(GARDEN, LIBRARY_RESTING_VIEW, listed)).toEqual({ view: { sort: { by: 'created', desc: true } } })
  })
})

// --- a plain list's view (backlog #1803) ------------------------------------------

const ERRANDS = 'f8000000-0000-4000-a000-000000000051'
const SEEDS = 'f8000000-0000-4000-a000-000000000052'
const PARCEL = 'f8000000-0000-4000-a000-000000000053'
const BOOKS = 'f8000000-0000-4000-a000-000000000054'
const PLUMBER = 'f8000000-0000-4000-a000-000000000055'
const VET = 'f8000000-0000-4000-a000-000000000056'
const CITY = 'f8000000-0000-4000-a000-000000000023'

// Errands under Home, each typed with its city as text: two in Lisboa, two in
// Porto (one of them done), one with none; the seeds' stage is an option.
const ERRANDS_SOURCE =
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'Errands', ERRANDS) +
  h(4, 'TODO Buy seeds', SEEDS, `:city: Lisboa\n:stage: [[id:${DOING}][Doing]]\n`) +
  h(4, 'TODO Post the parcel', PARCEL, ':city: Porto\n') +
  h(4, 'TODO Return the books', BOOKS, ':city: Lisboa\n') +
  h(4, 'DONE Pay the plumber', PLUMBER, ':city: Porto\n') +
  h(4, 'Call the vet', VET) +
  h(2, 'Library', LIBRARY) +
  h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'city', CITY, ':TYPE: free\n:MULTI: false\n') +
  h(3, 'stage', STAGE, ':TYPE: free\n:MULTI: false\n') +
  h(4, 'Options', 'f8000000-0000-4000-a000-000000000042', ':KIND: options\n') +
  h(5, 'Doing', DOING) +
  h(2, 'Favorites', FAVORITES)

/** The errands' workspace opened from its folder, the list set to `view`, and its snapshot as the build writes it. */
function errands(view: BlockView): { db: Database; ctx: Ctx; s: GraphSnapshot } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-list-view-'))
  dirs.push(root)
  const folder = join(root, 'w')
  writeFolderText(folder, ERRANDS_SOURCE)
  const load = (db: Database, content: string, trash: string) => {
    loadWorkspace(db, content, { trash })
  }
  const opened = openWorkspaceIndex(join(root, 'index'), folder, { load, loadVersion: 'b', zone: hostTimeZone() })
  if (!opened.ok) throw opened.error
  const ctx: Ctx = { db: opened.db, requestOrgSync: () => {} }
  setBlockView(ctx, ERRANDS, view)
  return { db: opened.db, ctx, s: present(buildSnapshot(ctx, loadSerializeData(ctx.db))) }
}

/** The list's rows as the Mac's window shows them (`getChildren`), in the view's order. */
function macRows(ctx: Ctx, list: string): BlockWithPlacement[] {
  return getChildren(ctx, list).sort((a, b) => (a.view?.rank ?? 0) - (b.view?.rank ?? 0))
}

/** The heads the Mac draws in the list (`viewEntries`): before each row that starts a group. */
function macHeads(ctx: Ctx, list: string): Array<{ at: string; label: string; node: string | null }> {
  return macRows(ctx, list).flatMap((r) =>
    r.view?.headed === true && r.view.group !== null ? [{ at: r.block.id, label: r.view.group.label, node: r.view.group.nodeId }] : [],
  )
}

/**
 * The heads the phone draws in the list from the snapshot alone (`GroupHeads`):
 * before the first row and each row whose first value in the group's field
 * differs from the row's before it. A value is the node it names, unless it
 * is a block of the row's own, which no row places and no other value names:
 * that one, a Date value's too, reads as its text. A row with none, "No"
 * and the field's name.
 */
function phoneHeads(s: GraphSnapshot, list: string): Array<{ at: string; label: string; node: string | null }> {
  const field = present(s.nodes[list]).view?.group
  if (field === undefined) return []
  const named = new Map<string, number>()
  const placed = new Set<string>()
  for (const n of Object.values(s.nodes)) {
    for (const r of n.rows ?? []) placed.add(r.id)
    for (const f of n.fields ?? []) for (const v of f.values) if (Object.hasOwn(s.nodes, v)) named.set(v, (named.get(v) ?? 0) + 1)
  }
  const out: Array<{ at: string; label: string; node: string | null }> = []
  let last: string | null = null
  for (const { id } of present(s.nodes[list]).rows ?? []) {
    const value = present(s.nodes[id]).fields?.find((f) => f.field === field && f.values.length > 0)?.values[0]
    const target = value === undefined ? undefined : s.nodes[value]
    const own = value !== undefined && named.get(value) === 1 && !placed.has(value)
    const label = value === undefined ? `No ${present(s.fields[field]).name.trim() || 'value'}` : (target?.title ?? value)
    const node = value !== undefined && target !== undefined && !own && target.date === undefined ? value : null
    const key = value === undefined ? '' : (node ?? `text:${label}`)
    if (key !== last) out.push({ at: id, label, node })
    last = key
  }
  return out
}

describe('a plain list’s view, on the phone (backlog #1803)', () => {
  it('heads each group where the Mac does, a city typed on each row as one group by its text', () => {
    const { db, ctx, s } = errands({ ...NO_VIEW, groupPropertyId: CITY })
    try {
      expect(present(s.nodes[ERRANDS]).view).toEqual({ group: CITY })
      expect(snapshotProblems(s)).toEqual([])
      // The rows in the Mac's order: Lisboa's two, then Porto's, then the one with none.
      const order = (present(s.nodes[ERRANDS]).rows ?? []).map((r) => r.id)
      expect(order).toEqual(macRows(ctx, ERRANDS).map((r) => r.block.id))
      expect(order).toEqual([SEEDS, BOOKS, PARCEL, PLUMBER, VET])
      expect(phoneHeads(s, ERRANDS)).toEqual(macHeads(ctx, ERRANDS))
      expect(phoneHeads(s, ERRANDS)).toEqual([
        { at: SEEDS, label: 'Lisboa', node: null },
        { at: PARCEL, label: 'Porto', node: null },
        { at: VET, label: 'No city', node: null },
      ])
    } finally {
      db.close()
    }
  })

  it('heads a group by an option as that node, and shows the fields the Mac shows at each row’s end', () => {
    const { db, ctx, s } = errands({ ...NO_VIEW, groupPropertyId: STAGE, showFields: [CITY] })
    try {
      expect(present(s.nodes[ERRANDS]).view).toEqual({ group: STAGE, show: [CITY] })
      expect(phoneHeads(s, ERRANDS)).toEqual(macHeads(ctx, ERRANDS))
      expect(phoneHeads(s, ERRANDS)).toEqual([
        { at: SEEDS, label: 'Doing', node: DOING },
        { at: PARCEL, label: 'No stage', node: null },
      ])
      for (const r of macRows(ctx, ERRANDS)) {
        const macDetails = (r.view?.details ?? []).map((d) => ({ field: d.propertyId, values: d.values }))
        expect(phoneDetails(s, ERRANDS, r.block.id), r.block.id).toEqual(macDetails)
      }
    } finally {
      db.close()
    }
  })

  it('carries a sort, and its rows in the sort’s order', () => {
    const { db, ctx, s } = errands({ ...NO_VIEW, sort: { by: 'text', propertyId: null, desc: true } })
    try {
      expect(present(s.nodes[ERRANDS]).view).toEqual({ sort: { by: 'text', desc: true } })
      const order = (present(s.nodes[ERRANDS]).rows ?? []).map((r) => r.id)
      expect(order).toEqual(macRows(ctx, ERRANDS).map((r) => r.block.id))
      expect(order).toEqual([BOOKS, PARCEL, PLUMBER, VET, SEEDS])
      expect(phoneHeads(s, ERRANDS)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('carries done tasks hidden, and leaves them out of the rows', () => {
    const { db, ctx, s } = errands({ ...NO_VIEW, hideDone: true, groupPropertyId: CITY })
    try {
      expect(present(s.nodes[ERRANDS]).view).toEqual({ group: CITY, hideDone: true })
      expect((present(s.nodes[ERRANDS]).rows ?? []).map((r) => r.id)).toEqual([SEEDS, BOOKS, PARCEL, VET])
      expect(phoneHeads(s, ERRANDS)).toEqual(macHeads(ctx, ERRANDS))
    } finally {
      db.close()
    }
  })

  it('carries the view under Cards and under Tabs, the layout beside it', () => {
    const cards = errands({ ...NO_VIEW, layout: 'cards', groupPropertyId: CITY, showFields: [STAGE] })
    try {
      expect(present(cards.s.nodes[ERRANDS])).toMatchObject({ layout: 'cards', view: { group: CITY, show: [STAGE] } })
      expect(phoneHeads(cards.s, ERRANDS)).toEqual(macHeads(cards.ctx, ERRANDS))
      expect(snapshotProblems(cards.s)).toEqual([])
    } finally {
      cards.db.close()
    }
    const tabs = errands({ ...NO_VIEW, layout: 'tabs', sort: { by: 'created', propertyId: null, desc: true } })
    try {
      expect(present(tabs.s.nodes[ERRANDS])).toMatchObject({ layout: 'tabs', view: { sort: { by: 'created', desc: true } } })
      expect(snapshotProblems(tabs.s)).toEqual([])
    } finally {
      tabs.db.close()
    }
    // A layout alone names nothing more.
    const laid = errands({ ...NO_VIEW, layout: 'cards' })
    try {
      expect(present(laid.s.nodes[ERRANDS]).layout).toBe('cards')
      expect(present(laid.s.nodes[ERRANDS]).view).toBeUndefined()
    } finally {
      laid.db.close()
    }
  })
})
