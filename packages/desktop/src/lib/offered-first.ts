// A value's cell lists the nodes its node's text links first (backlog
// #1784, docs/plans/fill-from-links.md): while nothing is typed, the nodes
// the property is offered that it doesn't hold yet come first, in the
// text's order, so Enter after a pick opens the next value with those left
// at the top. Typing filters the list as it always has.

import type { FieldOffer } from '@aleph/shared'

/** The nodes an offer names that the text still links and the property doesn't hold, in its order. */
export function offeredLeft(offer: FieldOffer | undefined, linked: readonly string[], held: ReadonlyArray<string | null>): string[] {
  if (offer === undefined) return []
  const now = new Set(linked)
  const taken = new Set(held)
  return offer.nodes.flatMap((n) => (now.has(n.id) && !taken.has(n.id) ? [n.id] : []))
}

/**
 * `items` with those whose id `first` names at the top, in `first`'s order,
 * then the rest as they were. An id no item has adds nothing.
 */
export function offeredFirst<T>(items: T[], first: readonly string[], idOf: (item: T) => string): T[] {
  if (first.length === 0) return items
  const rank = new Map(first.map((id, i) => [id, i]))
  const top = items.filter((item) => rank.has(idOf(item))).sort((a, b) => (rank.get(idOf(a)) ?? 0) - (rank.get(idOf(b)) ?? 0))
  if (top.length === 0) return items
  return [...top, ...items.filter((item) => !rank.has(idOf(item)))]
}
