// A list's filter (docs/plans/view-filter.md): the rows under a list that
// its view's query matches, each shown under its parents up to the list.
//
// The keeper holds, for each filtered list a window reads, every row under
// it (placement, block, parent placements), the blocks its query matches,
// and the rows it shows. A change set re-tests the rows it names under the
// list (EA8's re-test, `retestBlocks`), or walks the list again when a row
// moved in or out of it, and names the lists whose shown rows changed in
// its `lists`, which a window reads again as it reads any list it names.
// A row you are typing in stays shown until you leave it (`hold`), and so
// does a row new to the list, until the row you're in changes: Enter makes
// a row the filter may not match, and it holds while you write it.
//
// The Library's filter is kept apart (`library-filter.ts`, `library`): it
// tests the Library's own nodes alone, and is read through it.
//
// `list-filter.test.ts` holds the shown rows to a whole run of the query
// over the list's rows, after each write of a walk.

import { LIBRARY_BLOCK_ID, formatViewWhere, parseViewWhere, type ChangeSet, type SnapshotFilter, editedIds, present } from '@aleph/shared'
import type { Ctx, FiltersPort } from './context.js'
import { statement } from '../db/statements.js'
import { LibraryFilter } from './library-filter.js'
import { libraryOrphans } from './library-filing.js'
import { countChildRows } from './child-rows.js'
import { compileQuery, retestBlocks, type CompiledQuery } from './search.js'
import type { WholeRuns } from './search-kept.js'
import { getBlockView } from './views.js'

/** A row under a filtered list. */
interface Row {
  block: string
  /** The block whose list holds it. */
  parentBlock: string
  /** Its parents' rows under the list; null for a row of the list's own. */
  parents: Set<string | null>
}

/** A filtered list as the keeper holds it. */
export interface KeptFilter {
  readonly list: string
  /** The `:FILTER_QUERY:` it was built for. */
  readonly query: string
  readonly compiled: CompiledQuery | null
  rows: Map<string, Row>
  /** Every block under the list. */
  blocks: Set<string>
  matched: Set<string>
  shown: Set<string>
  /** Each list's shown rows, by its block. */
  shownIn: Map<string, string[]>
  /** The rows the query matches. */
  matchedRows: number
}

/** How deep a walk goes: a placement cycle, which no gesture makes, ends there. */
const DEEPEST = 64

/** At most this many filtered lists are kept; the oldest read goes first. */
const KEPT_MOST = 32

/** Every row under `list`, out of the Trash, with its parents' rows. */
function rowsUnder(ctx: Ctx, list: string): Map<string, Row> {
  const found = statement(
    ctx.db,
    `WITH RECURSIVE under(id, block_id, parent_placement, parent_id, depth) AS (
       SELECT p.id, p.block_id, NULL, p.parent_id, 1 FROM placements p
        WHERE p.parent_id = ? AND p.block_id NOT IN (SELECT block_id FROM trash)
       UNION
       SELECT p.id, p.block_id, u.id, p.parent_id, u.depth + 1 FROM placements p JOIN under u ON p.parent_id = u.block_id
        WHERE u.depth < ${DEEPEST} AND p.block_id NOT IN (SELECT block_id FROM trash)
     )
     SELECT id, block_id, parent_placement, parent_id FROM under`,
    { raw: true },
  ).all(list) as Array<[string, string, string | null, string]>
  const rows = new Map<string, Row>()
  for (const [id, block, parent, parentBlock] of found) {
    const row = rows.get(id)
    if (row === undefined) rows.set(id, { block, parentBlock, parents: new Set([parent]) })
    else row.parents.add(parent)
  }
  return rows
}

/** The rows shown: each matched row and its parents' rows up to the list, and the row held. */
function shownOf(rows: Map<string, Row>, matched: ReadonlySet<string>, held: ReadonlySet<string>): { shown: Set<string>; shownIn: Map<string, string[]>; matchedRows: number } {
  const shown = new Set<string>()
  const add = (id: string) => {
    if (shown.has(id)) return
    const row = rows.get(id)
    if (row === undefined) return
    shown.add(id)
    for (const parent of row.parents) if (parent !== null) add(parent)
  }
  let matchedRows = 0
  for (const [id, row] of rows) {
    if (!matched.has(row.block)) continue
    matchedRows += 1
    add(id)
  }
  for (const id of held) add(id)
  const shownIn = new Map<string, string[]>()
  for (const id of shown) {
    const parent = present(rows.get(id)).parentBlock
    const list = shownIn.get(parent)
    if (list === undefined) shownIn.set(parent, [id])
    else list.push(id)
  }
  return { shown, shownIn, matchedRows }
}

export class ListFilters implements FiltersPort {
  /**
   * `notify` tells the windows of lists whose shown rows changed with no
   * write. `runs`: where the Library's whole run goes, the search thread;
   * without it, here.
   */
  constructor(
    private readonly notify: (lists: ReadonlyArray<string | null>) => void = () => {},
    { runs = null }: { runs?: WholeRuns | null } = {},
  ) {
    this.library = new LibraryFilter(runs, notify)
  }

  /** The Library's filter: its own nodes alone (`library-filter.ts`). */
  readonly library: LibraryFilter

  private readonly kept = new Map<string, KeptFilter>()
  private readonly building = new Map<string, Promise<KeptFilter | null>>()
  /** The row held shown while it's typed in, by list. */
  private readonly holds = new Map<string, string>()
  /** The rows new to each list since the row held last changed. */
  private readonly fresh = new Map<string, Set<string>>()

  /** The rows a list shows whatever its filter says: the one held and the new ones. */
  heldIn(list: string): Set<string> {
    const held = new Set(this.fresh.get(list) ?? [])
    const row = this.holds.get(list)
    if (row !== undefined) held.add(row)
    return held
  }

  /** The list's filter as kept, or null when it has none or isn't built. */
  get(list: string): KeptFilter | null {
    return this.kept.get(list) ?? null
  }

  /** The list's filter, built when it isn't kept or its query changed: null for a list with none. */
  async ready(ctx: Ctx, list: string): Promise<KeptFilter | null> {
    // The Library's filter is read through `library`.
    if (list === LIBRARY_BLOCK_ID) {
      await this.library.ready(ctx)
      return null
    }
    const query = formatViewWhere(getBlockView(ctx.db, list)?.where)
    if (query === null) {
      this.kept.delete(list)
      return null
    }
    const kept = this.kept.get(list)
    if (kept?.query === query) return kept
    const pending = this.building.get(list)
    if (pending !== undefined) return pending
    const build = (async () => {
      const where = present(parseViewWhere(query))
      const compiled = await compileQuery(ctx, where.filter)
      // The view may have changed while it compiled: the newer one wins.
      if (formatViewWhere(getBlockView(ctx.db, list)?.where) !== query) return this.kept.get(list) ?? null
      const filter = this.build(ctx, list, query, compiled)
      this.keep(filter)
      return filter
    })().finally(() => this.building.delete(list))
    this.building.set(list, build)
    return build
  }

  private build(ctx: Ctx, list: string, query: string, compiled: CompiledQuery | null, rows = rowsUnder(ctx, list)): KeptFilter {
    const blocks = new Set([...rows.values()].map((r) => r.block))
    const matched = new Set(compiled === null ? [] : retestBlocks(ctx, compiled, [...blocks]).map((m) => m.id))
    return { list, query, compiled, rows, blocks, matched, ...shownOf(rows, matched, this.heldIn(list)) }
  }

  private keep(filter: KeptFilter): void {
    this.kept.delete(filter.list)
    this.kept.set(filter.list, filter)
    while (this.kept.size > KEPT_MOST) this.kept.delete(present(this.kept.keys().next().value))
  }

  /**
   * Hold `row` shown under `list` while it's typed in, or let the held row
   * go (`row` null): the lists whose shown rows that changes.
   */
  hold(ctx: Ctx, list: string, row: string | null): Array<string | null> {
    if (list === LIBRARY_BLOCK_ID) return this.library.hold(ctx, row)
    const before = this.holds.get(list) ?? null
    if (before === row) return []
    if (row === null) this.holds.delete(list)
    else this.holds.set(list, row)
    this.fresh.delete(list)
    const kept = this.kept.get(list)
    if (kept === undefined) return []
    const lists = this.reshow(kept)
    this.notify(lists)
    return lists
  }

  /** The kept filter's shown rows worked out again: the lists whose rows that changed. */
  private reshow(kept: KeptFilter): Array<string | null> {
    const before = kept.shown
    const beforeRows = kept.rows
    Object.assign(kept, shownOf(kept.rows, kept.matched, this.heldIn(kept.list)))
    return changedLists(kept, before, beforeRows)
  }

  /**
   * Keep every filter current with a change set: the rows it names under a
   * list re-tested, a list whose rows moved walked again, a list whose
   * filter changed let go. The lists whose shown rows changed join its
   * `lists`, which every window reads again.
   */
  take(ctx: Ctx, body: Omit<ChangeSet, 'seq' | 'from'>): void {
    const named = new Set<string | null>(body.lists)
    const names = (id: string | null) => {
      if (!named.has(id)) {
        named.add(id)
        body.lists.push(id)
      }
    }
    this.library.take(ctx, body, names)
    if (this.kept.size === 0) return
    if (body.all === true) {
      this.kept.clear()
      return
    }
    // A clause reads tags' lineage, definitions and meaning: those changed,
    // every filter is built again at its next read.
    const unsure = body.globals.some((g) => g === 'definitions' || g === 'tag-settings' || g === 'meaning')
    for (const kept of [...this.kept.values()]) {
      const query = formatViewWhere(getBlockView(ctx.db, kept.list)?.where)
      if (unsure || query !== kept.query) {
        // Let go: its next read builds it, and every list under it reads again.
        this.kept.delete(kept.list)
        names(kept.list)
        for (const row of kept.rows.values()) names(row.block)
        continue
      }
      const moved =
        body.lists.some((id) => id === kept.list || (id !== null && kept.blocks.has(id))) ||
        body.places.some((id) => kept.blocks.has(id)) ||
        body.globals.includes('trash')
      const touched = [...new Set([...body.blocks, ...editedIds(body), ...body.tags, ...body.fields, ...body.refs])].filter((id) => kept.blocks.has(id))
      if (!moved && touched.length === 0) continue
      const before = kept.shown
      const beforeRows = kept.rows
      const beforeMatched = kept.matchedRows
      const beforeCount = kept.rows.size
      if (moved) {
        const rows = rowsUnder(ctx, kept.list)
        let fresh = this.fresh.get(kept.list)
        for (const id of rows.keys()) {
          if (kept.rows.has(id)) continue
          if (fresh === undefined) this.fresh.set(kept.list, (fresh = new Set()))
          fresh.add(id)
        }
        Object.assign(kept, this.build(ctx, kept.list, kept.query, kept.compiled, rows))
      } else {
        for (const id of touched) kept.matched.delete(id)
        if (kept.compiled !== null) for (const m of retestBlocks(ctx, kept.compiled, touched)) kept.matched.add(m.id)
        Object.assign(kept, shownOf(kept.rows, kept.matched, this.heldIn(kept.list)))
      }
      for (const id of changedLists(kept, before, beforeRows)) names(id)
      // The list's own line counts its rows: "3 of 12".
      if (kept.matchedRows !== beforeMatched || kept.rows.size !== beforeCount) names(kept.list)
    }
  }

  clear(): void {
    this.kept.clear()
    this.holds.clear()
    this.fresh.clear()
    this.library.clear()
  }

  /** While a large write runs, the Library's whole runs wait (`LibraryFilter.holdRuns`). */
  holdRuns(): void {
    this.library.holdRuns()
  }

  unholdRuns(): void {
    this.library.unholdRuns()
  }
}

/**
 * The lists whose shown rows changed, and the lists holding those lists'
 * rows, whose counts of rows shown under them changed with them.
 */
function changedLists(kept: KeptFilter, before: ReadonlySet<string>, beforeRows: ReadonlyMap<string, Row>): Array<string | null> {
  const out = new Set<string | null>()
  const note = (id: string) => {
    const row = kept.rows.get(id) ?? beforeRows.get(id)
    if (row === undefined) return
    out.add(row.parentBlock)
    for (const parent of row.parents) {
      const above = parent === null ? null : (kept.rows.get(parent) ?? beforeRows.get(parent))
      if (above !== undefined && above !== null) out.add(above.parentBlock)
    }
  }
  for (const id of kept.shown) if (!before.has(id)) note(id)
  for (const id of before) if (!kept.shown.has(id)) note(id)
  return [...out]
}

/** Hold the row you're typing in shown under its filtered list, or let it go (`row` null). */
export function holdFilterRow(ctx: Ctx, list: string, row: string | null): void {
  ctx.filters?.hold(ctx, list, row)
}

/**
 * A filtered list's count of the rows its filter matches, of all its rows:
 * "3 of 12". The Library's counts its own nodes, or its orphans alone when
 * `orphansOnly`: "2 of 12".
 */
export async function listFilterCounts(ctx: Ctx, list: string, orphansOnly = false): Promise<{ matched: number; total: number } | null> {
  if (list === LIBRARY_BLOCK_ID) {
    const filters = ctx.filters ?? new ListFilters()
    await filters.ready(ctx, LIBRARY_BLOCK_ID)
    const kept = filters.library.get()
    if (kept === null) return null
    if (!orphansOnly) return { matched: kept.matched.size, total: countChildRows(ctx, LIBRARY_BLOCK_ID, {}) }
    const orphans = ctx.lists?.orphans(ctx) ?? libraryOrphans(ctx.db)
    // The smaller set walked, the larger asked.
    const [few, many] = orphans.size <= kept.matched.size ? [orphans, kept.matched] : [kept.matched, orphans]
    let matched = 0
    for (const id of few) if (many.has(id)) matched += 1
    return { matched, total: orphans.size }
  }
  const kept = (await ctx.filters?.ready(ctx, list)) ?? null
  return kept === null ? null : { matched: kept.matchedRows, total: kept.rows.size }
}

/**
 * A filtered list as the phone's snapshot carries it (`SnapshotFilter`): its
 * counts, and the nodes of the rows it shows under each node, by the
 * session's keeper, or built here for a context with none (the tests).
 * Null for a list with no filter.
 */
export async function listFilterShown(ctx: Ctx, list: string): Promise<SnapshotFilter | null> {
  const filters = ctx.filters ?? new ListFilters()
  if (list === LIBRARY_BLOCK_ID) {
    // The Library's own nodes alone; the rows under each show whole (D9).
    await filters.ready(ctx, LIBRARY_BLOCK_ID)
    const library = filters.library.get()
    if (library === null) return null
    const matched = [...library.matched]
    return { matched: matched.length, total: countChildRows(ctx, LIBRARY_BLOCK_ID, {}), shown: { [LIBRARY_BLOCK_ID]: matched }, ownRows: true }
  }
  const kept = await filters.ready(ctx, list)
  if (kept === null) return null
  const shown: Record<string, string[]> = {}
  for (const [parent, rows] of kept.shownIn) shown[parent] = [...new Set(rows.map((id) => present(kept.rows.get(id)).block))]
  return { matched: kept.matchedRows, total: kept.rows.size, shown }
}
