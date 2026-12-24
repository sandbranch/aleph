import { ROW_FOCUSABLE, type KnownRow, type RowsModel } from './visible-rows.js'
import { ringRowBell } from './row-bell.js'

// The reads selection needs, in one place (O3), from the visible-rows model
// (`lib/visible-rows.ts`, VZ1 stage 2): the rows on screen in order, each
// knowing the row it sits under, so the tree is read from what the outline
// renders. They read the DOM before this, `.outline-item-row` elements in
// document order and `.closest('.outline-item')` for a parent, which a row
// has to be mounted to answer. A selection reaches the rows a window leaves
// out too, through `known()` (docs/plans/select-all-windowed.md).

/** Keys of every visible row from `from` to `to`, inclusive, either way round. */
export function rangeKeys(rows: readonly KnownRow[], from: string, to: string): string[] {
  const keys = rows.map((r) => r.key)
  const a = keys.indexOf(from)
  const b = keys.indexOf(to)
  if (a === -1 || b === -1) return b === -1 ? [] : [to]
  const [lo, hi] = a <= b ? [a, b] : [b, a]
  return keys.slice(lo, hi + 1)
}

/**
 * The selected rows no selected row contains, in visible order. A child of
 * a selected row moves and deletes with it, so it is left out.
 */
export function topMostSelected(rows: RowsModel, keys: ReadonlySet<string>): KnownRow[] {
  return topMostOf(rows.known(), keys)
}

/**
 * A selection holding a row that can't leave its place, a year, a month or a
 * day of the Calendar, takes no tree gesture: Tab, Shift+Tab, a move and
 * Move to… do nothing for any of its rows, and the bell rings on the row
 * that stays, the first on screen (#1334). True when it refused.
 */
export function ringsFixed(rows: RowsModel, keys: ReadonlySet<string>): boolean {
  const fixed = rows.known().filter((r) => keys.has(r.key) && r.placeFixed)
  if (fixed.length === 0) return false
  ringRowBell(fixed.find((r) => r.el !== null)?.el)
  return true
}

/**
 * A selection holding a year or a month of the Calendar takes no Delete and
 * no cut: each holds its days, and the main process refuses it too (#1871).
 * The bell rings on the first such row on screen. True when it refused.
 */
export function ringsFrame(rows: RowsModel, keys: ReadonlySet<string>): boolean {
  const frame = rows.known().filter((r) => keys.has(r.key) && r.frame)
  if (frame.length === 0) return false
  ringRowBell(frame.find((r) => r.el !== null)?.el)
  return true
}

/** `topMostSelected` over rows already read from the model. */
function topMostOf<R extends KnownRow>(rows: readonly R[], keys: ReadonlySet<string>): R[] {
  return rows.filter((row) => {
    if (!keys.has(row.key)) return false
    for (let up = row.parent; up !== null; up = up.parent) {
      if (keys.has(up.key)) return false
    }
    return true
  })
}

/** The rows of the page itself: References and the Properties tables left out. */
export function pageRows<R extends KnownRow>(rows: readonly R[]): R[] {
  return rows.filter((row) => !row.inReferences && !row.inProperties)
}

/**
 * The seeds and their branches: every row under a seed in the seed's own
 * section, so a selected row paints with its open children, as a range
 * does, and a tree row's table and References stay out.
 */
function withBranches(rows: readonly KnownRow[], seeds: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  for (const row of rows) {
    if (seeds.has(row.key)) {
      out.add(row.key)
      continue
    }
    for (let up = row.parent; up !== null; up = up.parent) {
      if (!seeds.has(up.key)) continue
      if (up.inReferences === row.inReferences && up.inProperties === row.inProperties) out.add(row.key)
      break
    }
  }
  return out
}

/**
 * Select All's next step (docs/spec.md, Cmd+A), a ladder the press climbs:
 * a row's siblings, their parent, the parent's siblings, and so on up to
 * every row of the page. The step starts from `from`, the row whose text
 * (or pill) the first press selected, or else from the top-most rows of
 * `selected`. Each start row's list (the rows beside it, mounted or not)
 * joins the selection; once every one of those lists is selected already,
 * each start row's parent joins instead; a selected list at the page's own
 * level means every row of the page. What was selected stays, and every
 * selected row paints with its branch. Returns the keys to select.
 */
export function widenedSelection(
  rows: readonly KnownRow[],
  selected: ReadonlySet<string>,
  from: KnownRow | null = null,
): Set<string> {
  const start = from !== null ? [from] : topMostOf(rows, selected)
  const seeds = new Set(selected)
  // The siblings: the rows of the list each start row came from.
  let grew = false
  for (const row of start) {
    for (const sibling of rows) {
      if (sibling.listKeys !== row.listKeys || seeds.has(sibling.key)) continue
      seeds.add(sibling.key)
      grew = true
    }
  }
  if (grew) return withBranches(rows, seeds)
  // Every list selected already: the parents.
  for (const row of start) {
    if (row.parent === null) {
      // A day of the continuous calendar is the page's top and no row.
      if (row.stayOpen) continue
      for (const r of pageRows(rows)) seeds.add(r.key)
      return withBranches(rows, seeds)
    }
    // A day of the continuous calendar stays open and is no row to select:
    // the ladder's top is every row of the day the caret is in, and goes no
    // further (your answer, 2026-10-18).
    if (row.parent.stayOpen) {
      for (const r of pageRows(rows)) if (under(r, row.parent.key)) seeds.add(r.key)
      continue
    }
    seeds.add(row.parent.key)
  }
  return withBranches(rows, seeds)
}

/** Whether `row` sits under the row keyed `key`, at any depth. */
function under(row: KnownRow, key: string): boolean {
  for (let up = row.parent; up !== null; up = up.parent) if (up.key === key) return true
  return false
}

/** The key of the row whose editor has focus, if any. */
export function focusedRowKey(rows: RowsModel): string | null {
  return rows.rowAt(document.activeElement)?.key ?? null
}

/**
 * Where the caret goes when a plain ↑ or ↓ ends a selection the mouse made:
 * the end of the top selected row on ↑, of the bottom one on ↓ (#1767). Null
 * when that row has no editor or pill to land in.
 */
export function landingEditor(rows: RowsModel, keys: ReadonlySet<string>, key: string): HTMLElement | null {
  const picked = rows.visible().filter((r) => keys.has(r.key))
  const row = key === 'ArrowUp' ? picked[0] : picked[picked.length - 1]
  return row?.el.querySelector<HTMLElement>(ROW_FOCUSABLE) ?? null
}

/** Puts the caret at the end of a row's text, or a pill at its right slot. */
export function focusRowAtEnd(target: HTMLElement): void {
  if (target.isContentEditable) {
    target.focus()
    const sel = window.getSelection()
    if (sel) {
      const range = document.createRange()
      range.selectNodeContents(target)
      range.collapse(false)
      sel.removeAllRanges()
      sel.addRange(range)
    }
  } else {
    // Pill widgets read the slot to land in on focus (see OutlinerContext).
    target.dataset.enterSlot = 'right'
    target.focus()
  }
}
