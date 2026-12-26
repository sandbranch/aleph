import { createContext, useContext, useRef, type ReactNode } from 'react'
import { numberText, type ListNumbers } from '../lib/row-number.js'

// A row's number (docs/plans/numbered-rows.md), handed to it from the list
// that draws it: the list puts each row in a provider of its number, read by
// the row's own `RowNumber` and by the lists under it, which carry on from
// it. A context, so a number that changes draws the number again, never the
// row's editor. It names its row, so a row drawn under another one outside
// its list (a portal, a reference) shows none.
//
// The list works out its rows' numbers once, with `useListNumbers`, and a
// list that numbers nothing draws no number at all: its rows mount no
// `RowNumber` (the `numbered` prop) and its providers hold nothing, so a
// list without numbers costs no component a row (#2028). Most lists carry a
// rule that numbers them only under a numbered row, so whether a list
// numbers is known only with the row above it.

export interface RowNumber {
  /** The row's placement. */
  placementId: string
  text: string
  /** The characters its column holds: the widest number of its list. */
  width: number
}

const RowNumberContext = createContext<RowNumber | null>(null)

/** The number of the row at `placementId`, or null. */
export function useRowNumber(placementId: string | null | undefined): RowNumber | null {
  const number = useContext(RowNumberContext)
  return number?.placementId === placementId ? number : null
}

/** A list's numbers, as its rows are drawn. */
export interface ListNumbering {
  /** Whether the list numbers its rows here: by its own rule, or carried on from a numbered row above it. */
  counts: boolean
  /** Each row's number, by its placement: the same object while its text and width stay. */
  of: (placementId: string) => RowNumber | null
}

/**
 * The numbers of a list's rows, worked out once for the list. The row above
 * it, whose number the list may carry on, is read from the provider the list
 * is drawn in. A number keeps its object while its text and width stay, so a
 * row's `RowNumber` draws again only when its own number changes.
 */
export function useListNumbers(list: ListNumbers | null): ListNumbering {
  const above = useRowNumber(list?.under)
  const kept = useRef(new Map<string, RowNumber>())
  // The numbers this drawing hands out, from the last one's where they stay: a row no longer drawn is let go.
  const last = kept.current
  const now = new Map<string, RowNumber>()
  kept.current = now
  const under = list?.rule.inherit === true ? (above?.text ?? null) : null
  const counts = list !== null && (under !== null || list.rule.own)
  const width = list === null ? 0 : (under === null ? 0 : under.length + 1) + list.digits
  const of = (placementId: string): RowNumber | null => {
    const place = counts ? list.places().get(placementId) : undefined
    if (place === undefined) return null
    const text = numberText(under, place)
    const before = now.get(placementId) ?? last.get(placementId)
    const number = before?.text === text && before.width === width ? before : { placementId, text, width }
    now.set(placementId, number)
    return number
  }
  return { counts, of }
}

/**
 * One row of a list in the provider of its number. A provider, never a
 * component of its own, so a list draws no component a row for its numbers;
 * a row without a number gets an empty one, so it never shows the number of
 * a row it is drawn under.
 */
export function numbered(number: RowNumber | null, row: ReactNode, key?: string): ReactNode {
  return (
    <RowNumberContext.Provider key={key} value={number}>
      {row}
    </RowNumberContext.Provider>
  )
}

/**
 * A list's rows, each in the provider of its number, for a list a row draws
 * in its own body (a calendar row's): a component of the list's own, so the
 * row that draws it never reads its own number and never draws again when
 * that number changes.
 */
export function NumberedRows({
  list,
  rows,
}: {
  list: ListNumbers | null
  /** Each row, drawn knowing whether the list numbers it. */
  rows: ReadonlyArray<{ key: string; placementId: string; row: (counts: boolean) => ReactNode }>
}) {
  const { counts, of } = useListNumbers(list)
  return rows.map(({ key, placementId, row }) => numbered(of(placementId), row(counts), key))
}
