// A parent's rows as a save by runs writes them (#1977, docs/plans/save-long-lists.md).
//
// When a save renders a heading again, its rows come from the cut of the
// text the last save wrote: each stretch of rows no write named is taken
// whole as one run, and only the rows the writes named are placed, each
// after the live row the index orders before it. The plan trusts one fact:
// a row whose placement and trash entry no write touched keeps its place
// among its siblings, since the writer's triggers name a block on every
// change to either.

import { present } from '@aleph/shared'
import type { HeadingCut } from './cut.js'
import type { HeldRows, HeldRun } from './serialize-types.js'

/** A live row of the parent that the writes named, with the live row the index orders before it (null for the first). */
export interface NamedRow {
  id: string
  before: string | null
}

/** `rows`: what the serializer writes. `list`: the parent's whole list, in order. `open`: the rows to write, which the walk goes into. */
export interface RowPlan {
  rows: HeldRows
  list: string[]
  open: string[]
}

/** Where `heading` stands in `rows` from `from` on (ascending heading numbers); -1 when it is absent there. */
function indexFrom(rows: readonly number[], from: number, heading: number): number {
  let lo = from
  let hi = rows.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const at = present(rows[mid])
    if (at === heading) return mid
    if (at < heading) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

/**
 * `parentId`'s rows planned from `cut`: null when the text doesn't hold its
 * rows as a list, when it stands above `minLevel`, or when a named row's
 * place can't be found among them. `changed` holds the blocks the writes
 * named, and `named()`, asked only once the list is found, the parent's live
 * rows among them, in the index's order.
 */
export function planRows(cut: HeadingCut, parentId: string, changed: ReadonlySet<string>, minLevel: number, named: () => readonly NamedRow[]): RowPlan | null {
  const under = cut.rowsUnder(parentId)
  if (under === null || under.level < minLevel) return null
  const headings = under.rows
  const rows: Array<HeldRun | string> = []
  const list: string[] = []
  const open: string[] = []
  let j = 0
  let last: string | null = null
  let start = -1
  const closeRun = (at: number): void => {
    if (start === -1) return
    rows.push(cut.runOf(present(headings[start]), headings[at] ?? under.end))
    start = -1
  }
  const copy = (upTo: number): void => {
    for (; j <= upTo; j++) {
      const heading = present(headings[j])
      const id = present(cut.idAt(heading))
      if (changed.has(id)) {
        closeRun(j)
        continue
      }
      list.push(id)
      last = id
      if (cut.standing(heading)) {
        if (start === -1) start = j
      } else {
        closeRun(j)
        rows.push(id)
        open.push(id)
      }
    }
  }
  for (const row of named()) {
    if (row.before !== last) {
      if (row.before === null || changed.has(row.before)) return null
      const heading = cut.rowOf(row.before, parentId)
      const at = heading === -1 ? -1 : indexFrom(headings, j, heading)
      if (at === -1) return null
      copy(at)
    }
    closeRun(j)
    rows.push(row.id)
    open.push(row.id)
    list.push(row.id)
    last = row.id
  }
  copy(headings.length - 1)
  closeRun(headings.length)
  return { rows, list, open }
}
