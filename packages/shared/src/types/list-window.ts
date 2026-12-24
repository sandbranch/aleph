// A list read by window (EA10, docs/plans/ea10-long-lists-by-window.md, §2).
//
// A long list (the Library, a page of thousands of rows) is read as its
// length and the rows of a window, in the order it shows them: your order,
// or its view's. A list whose length fits the first window comes whole in
// one read, as every list did before.

import type { BlockWithPlacement } from './block.js'

/**
 * How many rows a list's first read brings: more than a window draws, and
 * the facts of that many cost 1.7 ms at 100,000 blocks (EA6, Question 4).
 * A list up to it comes whole.
 */
export const LIST_FIRST_WINDOW = 500

/**
 * How many entries a References or Relations group under a row shows at a
 * time, "Show more…" under it reading as many again. Under a row nothing
 * windows a list, so every entry mounts as a row: Relations' 500 at once
 * held the window 340 ms opening Phase 1's row (2026-11-19). A group at a
 * page's foot scrolls through every entry by window (EA10) instead.
 */
export const ENTRIES_PAGE = 20

/**
 * Where a window starts. A row is named by its placement id; `index` is
 * where the caller last saw it, which the read takes when the row has left
 * the list.
 *
 * - `index`: a jump, `count` rows from there.
 * - `after` / `before`: a step past a row the caller holds, by its place
 *   in the list's index, so a jump's cost to walk the rows before it is
 *   never paid twice.
 * - `from`: the rows from a row on, that row first: a window read again
 *   where it stood, so rows written above it shift nothing in it.
 * - `around`: the rows around a row, centred on it, for a reveal; the row
 *   may be named by its block (`block`), the list's row of that block.
 */
export type ListAt =
  | { index: number }
  | { after: string; index: number }
  | { before: string; index: number }
  | { from: string; index: number }
  | { around: string; index: number; block?: boolean }

/** A window of a list: its length, where the window starts, and its rows, in the order shown. */
export interface ListWindow<T = BlockWithPlacement> {
  length: number
  start: number
  rows: T[]
  /**
   * In a list whose view hides done tasks, in your order: the positions of
   * those it hides within the window's span (from the list's start when the
   * window starts it, to its end when the window ends it), so a row the
   * window makes or moves there takes a position none of them holds
   * (2026-11-14). Absent elsewhere.
   */
  hidden?: string[]
}

/** A node's rows, read by window: the roots for `parentId` null; the Library's orphans alone with `orphansOnly`. */
export interface ChildrenWindowRead {
  parentId: string | null
  at: ListAt
  count: number
  orphansOnly?: boolean
  /**
   * The list the rows show under on screen (docs/plans/view-filter.md): the
   * list's own, or the filtered list above it. The read takes the list's own
   * filter where it has one, else this list's: only the rows the filter
   * matches and their parents up to it, the rest left out as `hidden`. A
   * read that names none takes no filter (a count, a day's rows, an embed).
   * The main process decides from the views, so a filter set or cleared
   * changes no read (U4, drift 5).
   */
  within?: string
}

/**
 * A list of entries a page shows, as a window read names it (§2): a tag's
 * rows, a References section (Mentioned in, Appears as a field by its name,
 * Unlinked mentions), a named section pointing at a block. Each in the
 * order its section lists it.
 */
export type EntriesList =
  | { kind: 'tagged'; tag: string }
  | { kind: 'mentions'; blockId: string }
  | { kind: 'field'; blockId: string; name: string }
  | { kind: 'named'; blockId: string; name: string }
  | { kind: 'unlinked'; blockId: string }
  /** A place's Made here: the notes made there, newest first (docs/plans/map-section.md, part 2). */
  | { kind: 'made'; blockId: string }

/** `count` entries of a list from `start`, with its length. */
export interface EntriesWindowRead {
  list: EntriesList
  start: number
  count: number
}
