// A list's view as the phone's snapshot carries it (docs/plans/views.md): its
// layout, and what its rows show and what its view chip names, on every node
// whose view the person set (backlog #1778, and #1803 for a plain list). The
// Mac has already sorted, grouped and filtered the list: a search node's
// `results` and a plain list's `rows` come in the view's order, done tasks left
// out where it hides them. So the phone takes the view for the chip's words
// and for what each row draws besides its text: the heading where a group
// starts and the fields the view shows, from the values each row's node
// carries, and a search result's path, from the rows that hold it.
//
// Read from the view the build already reads for each list's order: nothing
// more is read, a node at a time or otherwise.

import { restingView, type BlockView, type SnapshotNode, type SnapshotView } from '@aleph/shared'

/**
 * What a node's view gives its snapshot node: its layout when it is not the
 * outline, and the `view`, when the view sets any of it. The list's resting
 * view names nothing: the Library's own order, Created newest first, is
 * Aleph's, and its chip never names it. A field the snapshot doesn't list
 * (`fields`, the definitions it holds, one in the trash left out) is named
 * nowhere, as the Mac shows nothing for it.
 */
export function snapshotView(id: string, view: BlockView | null, fields: { has(id: string): boolean }): Pick<SnapshotNode, 'layout' | 'view'> {
  if (view === null) return {}
  const out: Pick<SnapshotNode, 'layout' | 'view'> = {}
  if (view.layout !== undefined && view.layout !== 'outline') out.layout = view.layout
  const listed = (id: string | null): id is string => id !== null && fields.has(id)
  const shown: SnapshotView = {}
  const sort = namedSort(id, view.sort, listed)
  if (sort !== null) shown.sort = sort
  if (listed(view.groupPropertyId)) shown.group = view.groupPropertyId
  if (view.hideDone) shown.hideDone = true
  if (view.showFields !== null) shown.show = view.showFields.filter(listed)
  if (view.showPath) shown.paths = true
  // Tabs and Cards draw no number, and keep the setting for a return (docs/plans/numbered-rows.md).
  if (view.numbered === true && view.layout !== 'tabs' && view.layout !== 'cards') shown.numbered = true
  if (Object.keys(shown).length > 0) out.view = shown
  return out
}

/** The sort as the snapshot names it, its field when the snapshot lists it; null with none, and for the list's resting sort. */
function namedSort(id: string, sort: BlockView['sort'], listed: (id: string | null) => id is string): NonNullable<SnapshotView['sort']> | null {
  const resting = restingView(id).sort
  if (sort === null || (resting !== null && sort.by === resting.by && sort.desc === resting.desc)) return null
  const field = sort.by === 'field' && listed(sort.propertyId) ? { field: sort.propertyId } : {}
  return { by: sort.by, ...field, ...(sort.desc ? { desc: true as const } : {}) }
}
