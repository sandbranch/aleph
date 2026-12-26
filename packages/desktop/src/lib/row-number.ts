import { numberRule, viewLayout, type Block, type BlockView, type BlockWithPlacement, type NumberRule } from '@aleph/shared'
import { indexed, type HeldList } from './held-list.js'
import type { ViewEntry } from './view-rows.js'

// A numbered list's numbers (docs/plans/numbered-rows.md): the view's
// Numbers shows each row's place in what its list shows, and the rows under
// those carry on from it, 2.1. Worked out here, in the window: nothing holds
// a number. The functions are pure; `RowNumberContext` hands a row's number
// to the list under it.

/**
 * Whether a node's rows show numbers when its view asks, so View… offers the
 * switch and the chip says it: in the outline and in a document. Tabs and
 * cards show none, nor do a search's results read as a document.
 */
export function numbersOffered(view: BlockView, isSearch: boolean): boolean {
  const layout = viewLayout(view)
  return layout === 'outline' || (layout === 'document' && !isSearch)
}

/** A document's heading: a row with rows under it. */
const isHeading = (row: BlockWithPlacement): boolean => (row.facts?.children ?? 0) > 0

/**
 * Each row's place in a list held whole, by its placement: in the order shown,
 * again from 1 under each group's head. With `headings`, a document's, the
 * headings alone have one, counted among themselves.
 */
export function placesOf(entries: readonly ViewEntry[], headings = false): Map<string, number> {
  const places = new Map<string, number>()
  let at = 0
  for (const entry of entries) {
    if (entry.kind === 'group') at = 0
    else if (!headings || isHeading(entry.item)) places.set(entry.item.placement.id, ++at)
  }
  return places
}

/**
 * A long numbered document's headings, by placement: the drawn rows' first,
 * then each held run's, counted on from the headings before it, which the
 * window's read brings (`headingAt`). Within a run the rows are counted as
 * they stand now, so a row made or a heading gained in it counts at once.
 */
function headingPlacesOfPart(held: HeldList, entries: readonly ViewEntry[]): Map<string, number> {
  const inHeld = new Set(held.rows.map((row) => row.placement.id))
  const places = new Map<string, number>()
  let drawn = 0
  for (const entry of entries) {
    if (entry.kind === 'row' && !inHeld.has(entry.item.placement.id) && isHeading(entry.item)) places.set(entry.item.placement.id, ++drawn)
  }
  let first = 0
  for (const [start, count] of held.runs) {
    const run = held.rows.slice(first, first + count)
    first += count
    let above = drawn + (start === 0 ? 0 : headingsBeforeRun(run))
    for (const row of run) {
      if (row.view?.headed === true) above = 0
      if (isHeading(row)) places.set(row.placement.id, ++above)
    }
  }
  return places
}

/** The headings before a run's first row: from the first of its rows that says, less the headings it has held above it since. */
function headingsBeforeRun(run: readonly BlockWithPlacement[]): number {
  let since = 0
  for (const row of run) {
    if (row.headingAt !== undefined) return Math.max(0, row.headingAt - since)
    if (isHeading(row)) since++
  }
  return 0
}

/**
 * Each held row's place in a long list held in part (EA10): its index in the
 * list, past the `ahead` rows drawn before it, or its place in its group
 * where the list groups. `entries` are the rows the list draws: those no
 * window holds are the drawn ones, counted first.
 */
export function placesOfPart(held: HeldList, entries: readonly ViewEntry[], ahead: number): Map<string, number> {
  const places = new Map<string, number>()
  let grouped = 0
  for (const [index, row] of indexed(held)) {
    grouped = placeInGroup(row, grouped)
    places.set(row.placement.id, grouped > 0 ? grouped : ahead + index + 1)
  }
  let drawn = 0
  for (const entry of entries) {
    if (entry.kind === 'row' && !places.has(entry.item.placement.id)) places.set(entry.item.placement.id, ++drawn)
  }
  return places
}

/**
 * A held row's place in its group, from 1, or 0 where the list groups none:
 * `above` is the row before's. A row an edit made in a group, not read again
 * yet, follows the one above it.
 */
function placeInGroup(row: BlockWithPlacement, above: number): number {
  if (row.view?.groupAt !== undefined) return row.view.groupAt + 1
  if (row.view?.headed === true) return 1
  return above === 0 ? 0 : above + 1
}

/** How many rows a list's numbers count up to: the width of the widest, so 9 and 10 line up. */
export function placesDigits(entries: readonly ViewEntry[], held: HeldList | null, ahead: number): number {
  const length = held === null ? entries.reduce((n, e) => (e.kind === 'row' ? n + 1 : n), 0) : ahead + held.length
  return String(Math.max(1, length)).length
}

/** A row's place with `under`, the number it carries on from. */
export function numberText(under: string | null, place: number): string {
  return under === null ? String(place) : `${under}.${place}`
}

/** A list's numbers, as its rows are drawn (`useListNumbers`). */
export interface ListNumbers {
  rule: NumberRule
  /** The placement of the row the list is under; null for a page's own list, which carries nothing on. */
  under: string | null
  places: () => ReadonlyMap<string, number>
  digits: number
}

/** `placesOf` or `placesOfPart`, worked out once and only if a number is drawn. */
export function listNumbers(
  rule: NumberRule | null,
  under: string | null,
  entries: readonly ViewEntry[],
  held: HeldList | null,
  ahead: number,
): ListNumbers | null {
  if (rule === null) return null
  let places: Map<string, number> | null = null
  const part = rule.headings ? headingPlacesOfPart : placesOfPart
  return {
    rule,
    under,
    places: () => (places ??= held === null ? placesOf(entries, rule.headings) : part(held, entries, ahead)),
    digits: placesDigits(entries, held, ahead),
  }
}

/** The rows a list holds in its own order, as entries: for the lists drawn without a view (a calendar row's). */
export function plainEntries(rows: readonly BlockWithPlacement[]): ViewEntry[] {
  return rows.map((item, index) => ({ kind: 'row', item, index }))
}

/** The list under a calendar's row, drawn in its own order (a day's rows, a month's days). */
export function calendarListNumbers(
  item: { block: Pick<Block, 'kind' | 'view'>; placement: { id: string } | null },
  children: readonly BlockWithPlacement[],
  { moreChildren, childrenHeld, drawnHere }: { moreChildren: number; childrenHeld: HeldList; drawnHere: number },
  document: { search: boolean } | null,
): ListNumbers | null {
  return listNumbers(numberRule(item.block, document), item.placement?.id ?? null, plainEntries(children), moreChildren > 0 ? childrenHeld : null, drawnHere)
}
