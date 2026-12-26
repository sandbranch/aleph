// A node's rows read by window (EA10, docs/plans/ea10-long-lists-by-window.md, §2).
//
// A long list is read as its length and a window of its rows, in the order
// it shows them, where `getChildren` reads every row. A list in your order
// reads its window from the index on (parent, position): a step past a row
// the caller holds seeks to it, and a jump counts its way in. A list a view
// sorts or groups is cut from its order, which the main process keeps for a
// long one (`list-kept.ts`) and sorts for a short one at each read
// (`placeInView`). Each window's rows are finished as a whole list's are:
// their counts and clone marks, their facts, their own views, the Library's
// orphan mark.
//
// `list-window.test.ts` holds every window to the same slice of the whole
// read, over the writer's random walk.

import { LIBRARY_BLOCK_ID, formatViewWhere, type BlockView, type BlockWithPlacement, type ChildrenWindowRead, type ListAt, type ListWindow, present } from '@aleph/shared'
import type { Ctx, KeptOrder } from './context.js'
import { statement } from '../db/statements.js'
import { libraryOrphans, libraryOrphansAmong } from './library-filing.js'
import { childRowsIn, countChildRows, countChildRowsUpTo, type ChildRowsWindow } from './child-rows.js'
import { blocksAhead, countsHeadings, placeHeadings } from './list-headings.js'
import { finishRows } from './complete-rows.js'
import { attachRowFacts } from './row-facts.js'
import { attachViews, getBlockView, placeInView, placeWindowInView, viewExtras } from './views.js'

/**
 * Several lists' windows in one call, in the order asked, as a window reads
 * them (`read_children_windows`): every long sorted list they name sorted
 * and kept first, off the main process; then every window cut at once, so
 * a landing reads its lists as one state.
 */
export async function readListWindows(ctx: Ctx, reads: readonly ChildrenWindowRead[]): Promise<ListWindow[]> {
  // A context that keeps neither filters nor orders (a past version's)
  // reads its windows at once.
  if (ctx.filters === undefined && ctx.lists === undefined) return readChildrenWindows(ctx, reads)
  // Each list's view, read once here: the filter its read takes is decided
  // from it, and the keeper's first pass sorts by it, so a list that names
  // itself runs no statement more than one that names none (U4, drift 5).
  const first = viewsOf(ctx, reads)
  // A filtered list's rows are worked out before its windows are cut
  // (`list-filter.ts`): its query compiles off the reads' tick.
  const filtered = filteredLists(ctx, reads, first)
  if (ctx.filters !== undefined) await Promise.all(filtered.map((list) => present(ctx.filters).ready(ctx, list)))
  const keeper = ctx.lists
  if (keeper !== undefined) {
    for (let tries = 0; tries < 3; tries++) {
      const views = viewsFor(ctx, reads, first, tries > 0 || filtered.length > 0)
      const sorted = reads.flatMap((read, i) => {
        const ordered = orderedOf(views[i])
        return ordered === null ? [] : [{ read, view: ordered, kept: keeper.ready(ctx, present(read.parentId), ordered, orphansOnly(read)) }]
      })
      if (sorted.length === 0) break
      const kept = await Promise.all(sorted.map((s) => s.kept))
      // A write between the sort and now that let an order go: it's sorted again.
      if (sorted.every((s, i) => !kept[i] || keeper.kept(ctx, present(s.read.parentId), s.view, orphansOnly(s.read)) !== null)) break
    }
  }
  return readChildrenWindows(ctx, reads)
}

/** Several lists' windows, cut from the index as it is now: an order not kept is sorted here. */
export function readChildrenWindows(ctx: Ctx, reads: readonly ChildrenWindowRead[]): ListWindow[] {
  return reads.map((read) => readChildrenWindow(ctx, read))
}

/** A window of a node's rows, in the order its list shows them, with the list's length. */
export function readChildrenWindow(ctx: Ctx, read: ChildrenWindowRead): ListWindow {
  const { db } = ctx
  const { parentId } = read
  const count = Math.max(0, Math.floor(read.count))
  const view = parentId === null ? null : getBlockView(db, parentId)
  const ordered = view !== null && (view.sort !== null || view.groupPropertyId !== null)
  const filtered = filterListOf(ctx, read, view)
  const library = libraryScope(ctx, read, filtered)
  const filter = filterScope(ctx, filtered)
  const shows = library === null ? undefined : (block: string) => library.shows(block)
  const kept = ordered && filter === null ? (ctx.lists?.kept(ctx, present(parentId), view, orphansOnly(read), shows) ?? null) : null
  if (kept !== null) {
    const window = fromKept(ctx, present(parentId), present(view), kept, { at: read.at, count })
    finishWindow(ctx, parentId, window.rows)
    if (countsHeadings(view)) placeHeadings(ctx, window.rows, () => kept.blocks(groupStartOf(kept, view, window.start), window.start))
    return window
  }
  const base = onlyIds(ctx, read, library, shows)
  if (filter !== null) base.shown = parentId === null ? [] : (filter.shownIn.get(parentId) ?? [])
  const cut = { at: read.at, count }
  const window = ordered ? inViewOrder(ctx, present(parentId), view, base, cut) : inYourOrder(ctx, parentId, view, base, cut)
  finishWindow(ctx, parentId, window.rows)
  if (filter !== null) countShown(window.rows, filter)
  if (countsHeadings(view)) placeHeadings(ctx, window.rows, window.before, filter?.shownIn ?? null)
  return { length: window.length, start: window.start, rows: window.rows, ...(window.hidden === undefined ? {} : { hidden: window.hidden }) }
}

/** A window cut here, with the blocks of the rows ahead of it, in its group, for a numbered document to count. */
type CutWindow = ListWindow & { before: () => readonly string[] }

/** Where the group of a kept order's row at `start` begins: the list's start where it groups none. */
function groupStartOf(kept: KeptOrder, view: BlockView | null, start: number): number {
  return view?.groupPropertyId == null ? 0 : kept.groupStart(start)
}

/** A row's count is of its rows the filter shows: its bullet says what opening it shows. */
function countShown(rows: BlockWithPlacement[], filter: NonNullable<ReturnType<typeof filterScope>>): void {
  for (const row of rows) if (row.facts !== undefined) row.facts = { ...row.facts, children: filter.shownIn.get(row.block.id)?.length ?? 0 }
}

/**
 * The filtered list a read's rows show under. A read that names a list
 * (`within`: a list on screen, its own or the one above it) takes its own
 * list's filter wherever the list shows, as it takes its sort, else the
 * named list's; a read that names none takes no filter (a count, a day's
 * rows, an embed). A search node lists by its query and takes no filter of
 * its own. So a filter set or cleared changes no read, and the landing that
 * names the list brings its rows in the commit of the view (U4, drift 5).
 * `view` is the list's view as its read holds it already: the rule reads
 * no view of its own, and the list's kind only where the view filters.
 */
function filterListOf(ctx: Ctx, read: ChildrenWindowRead, view: BlockView | null | undefined): string | null {
  if (read.within === undefined) return null
  const own = read.parentId
  if (own !== null && formatViewWhere(view?.where) !== null) {
    const kind = (statement(ctx.db, 'SELECT kind FROM blocks WHERE id = ?').get(own) as { kind: string | null } | undefined)?.kind
    if (kind !== 'search') return own
  }
  return read.within === own ? null : read.within
}

/** The filtered lists the reads' rows show under, each named once. */
function filteredLists(ctx: Ctx, reads: readonly ChildrenWindowRead[], views: ReadonlyArray<BlockView | null>): string[] {
  const lists = reads.map((read, i) => filterListOf(ctx, read, views[i]))
  return [...new Set(lists.filter((list): list is string => list !== null))]
}

/** Under the Library's filter, its own nodes it shows alone (D1, `library-filter.ts`); a read under the Library at any other depth reads whole. */
function libraryScope(ctx: Ctx, read: ChildrenWindowRead, filtered: string | null) {
  return read.parentId === LIBRARY_BLOCK_ID && filtered === LIBRARY_BLOCK_ID && ctx.filters?.library.get() != null ? ctx.filters.library : null
}

/** Under a filtered list, the rows it shows here alone; a sorted one's few rows are sorted at the read. */
function filterScope(ctx: Ctx, filtered: string | null) {
  return filtered === null || filtered === LIBRARY_BLOCK_ID ? null : (ctx.filters?.get(filtered) ?? null)
}

/** The rows a window is limited to by the Library's Show or filter, as the base of its read. */
function onlyIds(ctx: Ctx, read: ChildrenWindowRead, library: ReturnType<typeof libraryScope>, shows: ((block: string) => boolean) | undefined): ChildRowsWindow {
  const base: ChildRowsWindow = {}
  if (orphansOnly(read)) {
    const orphans = [...(ctx.lists?.orphans(ctx) ?? libraryOrphans(ctx.db))]
    base.only = shows === undefined ? orphans : orphans.filter(shows)
  } else if (library !== null) {
    base.only = library.shownIds()
  }
  return base
}

/** The Library's Show: its orphans alone. */
function orphansOnly(read: ChildrenWindowRead): boolean {
  return read.orphansOnly === true && read.parentId === LIBRARY_BLOCK_ID
}

/** Each read's list's view, in the reads' order; none for the roots. */
function viewsOf(ctx: Ctx, reads: readonly ChildrenWindowRead[]): Array<BlockView | null> {
  return reads.map((read) => (read.parentId === null ? null : getBlockView(ctx.db, read.parentId)))
}

/**
 * The views a pass of the keeper sorts by: those read at the start while
 * no time has passed since, and read again once a filter's work or a sort
 * let a write land.
 */
function viewsFor(ctx: Ctx, reads: readonly ChildrenWindowRead[], first: ReadonlyArray<BlockView | null>, waited: boolean): ReadonlyArray<BlockView | null> {
  return waited ? viewsOf(ctx, reads) : first
}

/** The view when it sorts or groups. */
function orderedOf(view: BlockView | null | undefined): BlockView | null {
  return view != null && (view.sort !== null || view.groupPropertyId !== null) ? view : null
}

/** The row a window starts from, or null for a jump. */
function anchorOf(at: ListAt): string | null {
  return 'after' in at ? at.after : 'before' in at ? at.before : 'from' in at ? at.from : 'around' in at ? at.around : null
}

/** A place in a list's index: a placement's position and rowid, under `parentId`. */
function placeOf(ctx: Ctx, parentId: string | null, at: ListAt): readonly [string, number] | null {
  const id = anchorOf(at)
  if (id !== null) {
    const byBlock = 'around' in at && at.block === true
    const row = statement(
      ctx.db,
      `SELECT position, rowid FROM placements WHERE parent_id IS ? AND ${byBlock ? 'block_id' : 'id'} = ? ORDER BY position, rowid LIMIT 1`,
      { raw: true },
    ).get(parentId, id) as [string, number] | undefined
    return row ?? null
  }
  return null
}

/** Where a window sits in its list, and how many rows it takes. */
interface Cut {
  at: ListAt
  count: number
}

/** The window in your order, read by the list's index. */
function inYourOrder(ctx: Ctx, parentId: string | null, view: BlockView | null, w: ChildRowsWindow, cut: Cut): CutWindow {
  const { at, count } = cut
  const base: ChildRowsWindow = view?.hideDone === true ? { ...w, hideDone: true } : w
  const length = countChildRows(ctx, parentId, base)
  const place = placeOf(ctx, parentId, at)
  const span = { at, count, length }
  const { start, rows } = (place === null ? null : anchoredRows(ctx, parentId, base, span, place)) ?? jumpRows(ctx, parentId, base, span)
  placeWindowInView(ctx, view, rows, start)
  const before = (): string[] => blocksAhead(ctx, parentId, base, start)
  if (view?.hideDone !== true && w.shown === undefined) return { length, start, rows, before }
  return { length, start, rows, before, ...hiddenIn(ctx, parentId, rows, { start, length }, { hideDone: view?.hideDone === true, shown: w.shown }) }
}

/** A window's cut and its list's length. */
type Span = Cut & { length: number }

/** The rows of a window anchored at `place`, and where they start; null for a jump by index. */
function anchoredRows(ctx: Ctx, parentId: string | null, base: ChildRowsWindow, span: Span, place: readonly [string, number]): { start: number; rows: BlockWithPlacement[] } | null {
  const { at, count, length } = span
  const rowsBefore = (before: readonly [string, number]): number => rowsBeforePlace(ctx, parentId, base, before, { length, index: at.index })
  if ('after' in at) {
    // The rows before and at the anchor: where the window after it starts.
    const start = rowsBefore([place[0], place[1] + 1])
    return { start, rows: childRowsIn(ctx, parentId, { ...base, after: place, limit: count }).rows }
  }
  if ('from' in at) {
    const start = rowsBefore(place)
    return { start, rows: childRowsIn(ctx, parentId, { ...base, after: [place[0], place[1] - 1], limit: count }).rows }
  }
  if ('before' in at) {
    const rows = childRowsIn(ctx, parentId, { ...base, before: place, limit: count }).rows
    return { start: rowsBefore(place) - rows.length, rows }
  }
  if ('around' in at) {
    // A reveal seeks both ways from its row, where a jump to its index
    // would walk every row before it.
    const ahead = count === 0 ? [] : childRowsIn(ctx, parentId, { ...base, before: place, limit: Math.floor(count / 2) }).rows
    const from = count === 0 ? [] : childRowsIn(ctx, parentId, { ...base, after: [place[0], place[1] - 1], limit: count - ahead.length }).rows
    return { start: rowsBefore(place) - ahead.length, rows: [...ahead, ...from] }
  }
  return null
}

/** A jump, or an anchor no longer in the list: by index, walked from the list's nearer end. */
function jumpRows(ctx: Ctx, parentId: string | null, base: ChildRowsWindow, span: Span): { start: number; rows: BlockWithPlacement[] } {
  const { at, count, length } = span
  const start = Math.max(0, Math.min(at.index, length))
  const take = Math.min(count, length - start)
  if (take <= 0) return { start, rows: [] }
  if (start * 2 <= length) return { start, rows: childRowsIn(ctx, parentId, { ...base, limit: take, offset: start }).rows }
  return { start, rows: childRowsIn(ctx, parentId, { ...base, last: true, limit: take, offset: length - start - take }).rows }
}

/** The rows a count walks from a list's end before it tries the other end (`rowsBeforePlace`); a test sets it low. */
export const countStretch = { rows: 1024 }

/**
 * How many of the list's rows come before `before`, a place in its index
 * (EA15b part 5b). The list's length is kept, so the rows before a place and
 * the rows from it on add up to it, and either count answers. Each is
 * stopped at a stretch of rows: from the end the caller's `index` says is
 * nearer first, as far as that index says the place is, then from the
 * other, then both again four times as far. The first count to end inside
 * its stretch is exact, so a window at a long list's start or end walks a
 * stretch of it, whatever index its caller held.
 */
function rowsBeforePlace(ctx: Ctx, parentId: string | null, base: ChildRowsWindow, before: readonly [string, number], list: { length: number; index: number }): number {
  const { length, index } = list
  const nearStart = index * 2 <= length
  const near = Math.max(0, Math.min(index, length - index))
  for (let stretch = Math.max(countStretch.rows, 2 * near); ; stretch *= 4) {
    for (const fromStart of [nearStart, !nearStart]) {
      const n = countChildRowsUpTo(ctx, parentId, fromStart ? { ...base, before } : { ...base, after: [before[0], before[1] - 1] }, stretch)
      if (n < stretch) return fromStart ? n : length - n
    }
  }
}

/**
 * The positions of the rows a list leaves out, within the window's span:
 * the done tasks its view hides, and under a filtered list the rows its
 * filter doesn't show (`shown`). From the list's start when the window
 * starts it, else its first row; to the list's end when the window ends it,
 * else its last row. None for an empty window of a list with rows (a read
 * of its length alone).
 */
function hiddenIn(
  ctx: Ctx,
  parentId: string | null,
  rows: BlockWithPlacement[],
  { start, length }: { start: number; length: number },
  { hideDone, shown }: { hideDone: boolean; shown: readonly string[] | undefined },
): { hidden?: string[] } {
  if (rows.length === 0 && length > 0) return {}
  const lo = start === 0 ? null : present(rows[0]).placement.position
  const hi = start + rows.length >= length ? null : present(rows[rows.length - 1]).placement.position
  const hidden = statement(
    ctx.db,
    `SELECT p.position FROM placements p JOIN blocks b ON b.id = p.block_id
      WHERE p.parent_id IS ? AND p.block_id NOT IN (SELECT block_id FROM trash)
        AND ((? = 1 AND b.task_state = 'done') OR (? IS NOT NULL AND p.id NOT IN (SELECT value FROM json_each(?))))
        AND (? IS NULL OR p.position >= ?) AND (? IS NULL OR p.position <= ?)
      ORDER BY p.position`,
    { pluck: true },
  ).all(parentId, hideDone ? 1 : 0, shown === undefined ? null : 1, JSON.stringify(shown ?? []), lo, lo, hi, hi) as string[]
  return { hidden }
}

/**
 * The window of a list a view sorts or groups: every row placed in the
 * view's order, the window cut from it.
 */
function inViewOrder(ctx: Ctx, parentId: string, view: BlockView, w: ChildRowsWindow, { at, count }: Cut): CutWindow {
  const all = childRowsIn(ctx, parentId, w).rows
  const shown = placeInView(ctx, view, all).sort((a, b) => present(a.view).rank - present(b.view).rank)
  const id = anchorOf(at)
  const byBlock = 'around' in at && at.block === true
  const found = id === null ? -1 : shown.findIndex((row) => (byBlock ? row.block.id : row.placement.id) === id)
  const [start, end] = windowRange(at, count, shown.length, found)
  const before = (): string[] => {
    const group = shown[start]?.view?.group?.key
    return shown.slice(0, start).filter((row) => row.view?.group?.key === group).map((row) => row.block.id)
  }
  return { length: shown.length, start, rows: shown.slice(start, end), before }
}

/** Where a window starts in a list of `length`, from the index of its anchor when it has one (`found`). */
function windowRange(at: ListAt, count: number, length: number, found: number): readonly [start: number, end: number] {
  let index = at.index
  if (found !== -1) index = 'after' in at ? found + 1 : 'before' in at ? found - count : 'from' in at ? found : found - Math.floor(count / 2)
  const start = Math.max(0, Math.min(index, length))
  const end = 'before' in at && index < 0 ? Math.max(0, index + count) : start + count
  return [start, Math.min(length, Math.max(start, end))]
}

/** The window of a list whose order the main process keeps: its rows read by their placements. */
function fromKept(ctx: Ctx, parentId: string, view: BlockView, kept: KeptOrder, { at, count }: Cut): ListWindow {
  const id = anchorOf(at)
  const found = id === null ? -1 : kept.indexOf(id, 'around' in at && at.block === true)
  const [start, end] = windowRange(at, count, kept.length, found)
  const shown = kept.window(start, end - start)
  const read = new Map(childRowsIn(ctx, parentId, { placements: shown.map((s) => s.placement) }).rows.map((row) => [row.placement.id, row]))
  const rows = shown.flatMap((s) => {
    const row = read.get(s.placement)
    return row === undefined ? [] : [{ row, s }]
  })
  const extras = viewExtras(ctx, view, rows.map(({ row }) => row))
  // A numbered list counts each group from 1 (docs/plans/numbered-rows.md).
  let groupStart = view.numbered === true && view.groupPropertyId !== null ? kept.groupStart(start) : null
  rows.forEach(({ row, s }, i) => {
    if (groupStart !== null && s.headed) groupStart = start + i
    row.view = {
      rank: start + i,
      group: s.group,
      sorted: view.sort !== null,
      ...(s.headed ? { headed: true as const } : {}),
      ...(groupStart === null ? {} : { groupAt: start + i - groupStart }),
      ...extras?.(row.block.id),
    }
  })
  return { length: kept.length, start, rows: rows.map(({ row }) => row) }
}

/** A window's rows finished as `getChildren` finishes a whole list's. */
function finishWindow(ctx: Ctx, parentId: string | null, rows: BlockWithPlacement[]): void {
  if (rows.length === 0) return
  // The Library's own rows say which are orphans (./library-filing.ts).
  if (parentId === LIBRARY_BLOCK_ID) {
    const orphans = libraryOrphansAmong(ctx.db, rows.map((row) => row.block.id))
    for (const row of rows) if (orphans.has(row.block.id)) row.orphan = true
  }
  const places = finishRows(ctx, rows, 'later')
  attachViews(ctx.db, rows.map((row) => row.block))
  // Every row of a window carries its facts: the window is what is drawn.
  attachRowFacts(ctx, rows, places, rows.length)
}
