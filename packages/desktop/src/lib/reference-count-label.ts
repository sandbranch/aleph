// The words on a row's reference count (`BlockReferenceBadge`): what the
// number is made of, so a person can tell where it comes from. The count
// stands for everything that points at the node besides the row itself:
// other places it stands in, rows linking it, fields holding it, and, on a
// tag, the rows carrying it.

import type { ReferenceParts } from '@aleph/shared'

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

/**
 * "Appears in 1 other place, 2 properties and 1 link": the parts of a count of
 * `otherCount`, each named once and left out at none. The row's own place is
 * no part of it, so the places are what is left of the count after the
 * others: they add up to the number shown.
 */
export function referenceCountLabel(otherCount: number, parts: ReferenceParts | null): string {
  if (parts === null) return otherCount === 1 ? 'Appears in 1 other place' : `Appears in ${otherCount.toLocaleString('en')} other places`
  const places = Math.max(0, otherCount - parts.links - parts.fields - parts.tagged)
  const named = [
    places > 0 ? plural(places, 'other place', 'other places') : null,
    parts.fields > 0 ? plural(parts.fields, 'property', 'properties') : null,
    parts.links > 0 ? plural(parts.links, 'link', 'links') : null,
    parts.tagged > 0 ? `${parts.tagged.toLocaleString('en')} tagged` : null,
  ].filter((part): part is string => part !== null)
  if (named.length === 0) return 'Appears nowhere else'
  const last = named.pop() ?? ''
  return `Appears in ${named.length === 0 ? last : `${named.join(', ')} and ${last}`}`
}
