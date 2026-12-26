import { useEffect, useRef, useState } from 'react'
import { LIBRARY_BLOCK_ID, NO_VIEW, PROPERTIES_BLOCK_ID, isRestingView, restingView, viewChangeTravels, viewLayout, type BlockView, type ViewLayout, type ViewSortKey } from '@aleph/shared'
import { useChildren, WHOLE_LIST } from '../hooks/useChildren.js'
import { useFieldName } from '../hooks/useFieldName.js'
import { contentToPlainText } from '../lib/render-links.js'
import { useBlock } from '../hooks/useBlock.js'
import { numbersOffered } from '../lib/row-number.js'
import { useDataVersion, useTopicVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { ViewPanel } from './ViewPanel.js'
import { useLibraryFilter } from './LibraryFilter.js'
import { Button } from './buttons/Button.js'

// A list's view, named under its row while the list is open and under its
// page's title (V1, docs/plans/views.md), so a list out of your order says
// why, in few words ("Created ↓ · By status · Done hidden"), the sentence in
// its tooltip. A click opens View…; "Clear" beside it takes the view off at
// once, one undo step (review, 2026-10-09). The Library's says "Orphans"
// while it lists them alone, and its Clear lists all of it again; its own
// view, Created, newest first, it doesn't name, and Clear brings it back
// (2026-11-13). Fields the
// rows show besides the sort's, and a search node's paths, are named too
// (`:SHOW:`, 2026-10-14). A filter says how many rows it matches of how
// many the list holds, "Filtered: 3 of 12" (docs/plans/view-filter.md);
// the Library's, how many of its nodes, or of its orphans with Orphans on,
// "Orphans · Filtered: 2 of 12" (docs/plans/library-filter.md).

const SORT_WORDS = { text: 'Text', created: 'Created', edited: 'Edited' } as const

/** What the chip says of a layout (docs/plans/document-view.md, docs/plans/page-layouts.md); nothing of the outline. */
const LAYOUT_SAID: Record<ViewLayout, { part: string; said: string } | null> = {
  outline: null,
  document: { part: 'Document', said: 'The rows read as a document: headings and paragraphs.' },
  tabs: { part: 'Tabs', said: 'Each child shows as a tab, with one tab open below the strip.' },
  cards: { part: 'Cards', said: 'Each child shows as a card in a grid.' },
}

/** The chip's words for a numbered list, where its rows show a number: the outline and a document (docs/plans/numbered-rows.md). */
function sayNumbers(view: BlockView, isSearch: boolean, parts: string[], said: string[]): void {
  if (view.numbered !== true || !numbersOffered(view, isSearch)) return
  parts.push('Numbered')
  said.push('Each node shows its number.')
}

export function ViewChip({
  blockId,
  view: own,
  onToggle,
  expanded,
  controls,
}: {
  blockId: string
  view: BlockView
  /** A page's chip: the press opens or closes the page's options in line; a row's chip leaves it out and opens the floating View…. */
  onToggle?: ((byKey: boolean) => void) | undefined
  expanded?: boolean | undefined
  controls?: string | undefined
}) {
  // The list's resting view names nothing.
  const view = isRestingView(blockId, own) ? NO_VIEW : own
  const ref = useRef<HTMLButtonElement>(null)
  const isSearch = useBlock(blockId).block?.kind === 'search'
  const [open, setOpen] = useState(false)
  const { bump } = useDataVersion()
  const libraryFilter = useLibraryFilter(blockId)
  const orphansOnly = libraryFilter?.value === 'orphans'
  const clear = async () => {
    libraryFilter?.set('all')
    if (isRestingView(blockId, own)) return
    await localDataService.setBlockView(blockId, restingView(blockId))
    bump(undefined, undefined, { travel: viewChangeTravels(own, restingView(blockId)) })
  }
  const sortField = useFieldName(view.sort?.by === 'field' ? view.sort.propertyId : null)
  const groupField = useFieldName(view.groupPropertyId)
  const isLibrary = blockId === LIBRARY_BLOCK_ID
  const counts = useFilterCounts(blockId, view.where != null, orphansOnly)
  // The layout first: it changes the whole list (docs/plans/document-view.md).
  const layout = LAYOUT_SAID[viewLayout(view)]
  const parts: string[] = layout === null ? [] : [layout.part]
  const said: string[] = layout === null ? [] : [layout.said]
  if (orphansOnly) {
    parts.push('Orphans')
    said.push('Only the nodes that nothing links to and that appear nowhere outside the Library.')
  }
  // The Library's own sort, under a filter, it doesn't name either.
  const restingSort = isLibrary && view.sort?.by === 'created' && view.sort.desc
  if (view.sort !== null && !restingSort) {
    const by = view.sort.by === 'field' ? sortField : SORT_WORDS[view.sort.by]
    parts.push(`${by} ${view.sort.desc ? '↓' : '↑'}`)
    said.push(sortSentence(view.sort.by, sortField, view.sort.desc))
  }
  if (view.groupPropertyId !== null) {
    parts.push(`By ${groupField}`)
    said.push(`Grouped by ${groupField}.`)
  }
  if (view.hideDone) {
    parts.push('Done hidden')
    said.push('Done tasks are hidden.')
  }
  sayNumbers(view, isSearch, parts, said)
  if (view.where != null) {
    parts.push(counts === null ? 'Filtered' : `Filtered: ${counts.matched.toLocaleString('en')} of ${counts.total.toLocaleString('en')}`)
    said.push(isLibrary ? libraryFilterSentence(counts, orphansOnly) : filterSentence(counts))
  }
  if (view.showPath) {
    parts.push('Paths')
    said.push('Each result shows its path above it.')
  }
  const shown = view.showFields !== null && view.showFields.length > 0 ? view.showFields : null
  if (parts.length === 0 && shown === null) return null
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="view-chip chip chip--muted row-inline-chip"
        title={said.join(' ')}
        onMouseDown={(e) => { e.preventDefault() }}
        aria-expanded={onToggle ? expanded : undefined}
        aria-controls={onToggle ? controls : undefined}
        onClick={(e) => {
          if (onToggle) onToggle(e.detail === 0)
          else setOpen((o) => !o)
        }}
      >
        {parts.join(' · ')}
        {shown !== null && <ShownNames ids={shown} lead={parts.length > 0} />}
      </button>
      <Button
        variant="text"
        className="view-chip-clear"
        title="Take the view off"
        onMouseDown={(e) => { e.preventDefault() }}
        onClick={() => void clear()}
      >
        Clear
      </Button>
      {open && onToggle === undefined && (
        <ViewPanel blockId={blockId} onClose={() => { setOpen(false) }} anchorEl={ref.current} trigger={ref.current} />
      )}
    </>
  )
}

// The tooltip's sentences, each whole for its case (docs/plans/copy-rewrite.md:
// a translator needs whole sentences).

/** What the list is sorted by, and which way, in a sentence. */
function sortSentence(by: ViewSortKey, field: string, desc: boolean): string {
  switch (by) {
    case 'text':
      return desc ? 'Sorted by text, Z to A.' : 'Sorted by text, A to Z.'
    case 'created':
      return desc ? 'Sorted by date created, newest first.' : 'Sorted by date created, oldest first.'
    case 'edited':
      return desc ? 'Sorted by date edited, newest first.' : 'Sorted by date edited, oldest first.'
    case 'field':
      return desc ? `Sorted by ${field}, high to low.` : `Sorted by ${field}, low to high.`
  }
}

/** What the filter keeps, with its counts once they are read. */
function filterSentence(counts: { matched: number; total: number } | null): string {
  if (counts === null) return 'Only the nodes the filter matches, each shown under its parents.'
  const { matched, total } = counts
  if (total === 1) return matched === 1 ? 'The node under it matches the filter.' : 'The node under it doesn’t match the filter.'
  const of = `of the ${total.toLocaleString('en')} nodes under it`
  if (matched === 0) return `None ${of} match the filter.`
  return matched === 1
    ? `1 ${of} matches the filter, shown under its parents.`
    : `${matched.toLocaleString('en')} ${of} match the filter, each shown under its parents.`
}

/**
 * What the Library's filter keeps, with its counts once they are read: of
 * its own nodes, or of its orphans with Orphans on.
 */
function libraryFilterSentence(counts: { matched: number; total: number } | null, orphansOnly: boolean): string {
  if (orphansOnly) {
    if (counts === null) return 'Only the orphans that the filter matches.'
    const { matched, total } = counts
    if (total === 0) return 'The Library has no orphans.'
    if (total === 1) return matched === 1 ? 'The one orphan matches the filter.' : 'The one orphan doesn’t match the filter.'
    const of = `of the ${total.toLocaleString('en')} orphans`
    if (matched === 0) return `None ${of} match the filter.`
    return matched === 1 ? `1 ${of} matches the filter.` : `${matched.toLocaleString('en')} ${of} match the filter.`
  }
  if (counts === null) return 'Only the Library’s nodes that the filter matches.'
  const { matched, total } = counts
  if (total === 0) return 'The Library holds no nodes.'
  if (total === 1) return matched === 1 ? 'The Library’s one node matches the filter.' : 'The Library’s one node doesn’t match the filter.'
  const of = `of the Library’s ${total.toLocaleString('en')} nodes`
  if (matched === 0) return `None ${of} match the filter.`
  return matched === 1 ? `1 ${of} matches the filter.` : `${matched.toLocaleString('en')} ${of} match the filter.`
}

/**
 * A filtered list's count of the rows its filter matches, read again as its
 * rows change; the Library's of its orphans alone with `orphansOnly`.
 */
function useFilterCounts(blockId: string, filtered: boolean, orphansOnly: boolean): { matched: number; total: number } | null {
  const [counts, setCounts] = useState<{ matched: number; total: number } | null>(null)
  const version = useTopicVersion(`children:${blockId}`)
  useEffect(() => {
    if (!filtered) { setCounts(null); return }
    let live = true
    void localDataService.getListFilterCounts(blockId, orphansOnly).then((c) => { if (live) setCounts(c) })
    return () => {
      live = false
    }
  }, [blockId, filtered, orphansOnly, version])
  return counts
}

/** The properties the view lists for its rows to show, by name, with their own tooltip. */
function ShownNames({ ids, lead }: { ids: readonly string[]; lead: boolean }) {
  const { items: definitions } = useChildren(PROPERTIES_BLOCK_ID, true, WHOLE_LIST)
  const names = ids.map((id) => {
    const def = definitions.find((d) => d.block.id === id)
    return (def === undefined ? '' : contentToPlainText(def.block.content).trim()) || 'a property'
  })
  const listed = names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${String(names[names.length - 1])}`
  return (
    <span title={`Each node shows ${listed} at the end of its line.`}>
      {lead ? ' · ' : ''}Shows {names.join(', ')}
    </span>
  )
}
