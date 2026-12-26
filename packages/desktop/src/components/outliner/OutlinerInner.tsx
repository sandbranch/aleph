import React, { Fragment, memo, useContext, useMemo } from 'react'
import { LayoutGroupContext } from 'motion/react'
import { FIELDS_KIND, type BlockWithPlacement, numberRule, present } from '@aleph/shared'
import { ListFilterContext } from '../../contexts/ListFilterContext.js'
import { DocumentLayoutContext, rowDocument, type DocumentLayout } from '../../contexts/DocumentLayoutContext.js'
import { ListLayoutContext, type ListLayout } from '../../contexts/ListLayoutContext.js'
import { useNodeTabs, type TabsOfNode } from '../../hooks/useNodeTabs.js'
import { LaidOutChildren } from '../LaidOutChildren.js'
import { CardWindow } from './CardWindow.js'
import { ReadOnlyRows } from '../../contexts/OutlinerContext.js'
import { HiddenRows, RowList } from '../../contexts/RowsModelContext.js'
import { DrawnRowsProvider } from '../../hooks/useDrawnTemplate.js'
import { RANK } from '../../lib/visible-rows.js'
import { useHeldWindow } from '../../hooks/useHeldWindow.js'
import { usePageAdd } from '../../hooks/usePageAdd.js'
import { usePageRows } from '../../hooks/usePageRows.js'
import { runAt } from '../../lib/held-list.js'
import { resultLayoutScope } from '../../lib/row-layout-group.js'
import { isDrawnTemplate } from '../../lib/tag-slots.js'
import type { ViewEntry } from '../../lib/view-rows.js'
import { AddBlockRow } from '../AddBlockRow.js'
import { EmptyState } from '../EmptyState.js'
import { GroupHead } from '../GroupHead.js'
import { InheritedFieldRows } from '../InheritedFieldRows.js'
import { useOrphansOnly } from '../LibraryFilter.js'
import { OutlineItem } from '../OutlineItem.js'
import { RowWindow } from './RowWindow.js'
import { numbered, useListNumbers } from '../../contexts/RowNumberContext.js'
import { listNumbers, plainEntries } from '../../lib/row-number.js'
import { useWritingMode } from '../../contexts/WritingModeContext.js'
import type { OnHoist } from './types.js'

interface OutlinerInnerProps {
  hoistedBlockId: string
  // Full ancestor chain above the hoisted block, root → parent order. Used
  // to derive each top-level child's `ancestorIds` so `getBlockRole` can
  // detect calendar / anchor roles by ancestor membership — without this,
  // hoisting to e.g. a month leaves DAYS_BLOCK_ID off the children's
  // ancestor chain and day blocks render with their raw `"1"` content
  // instead of the formatted `"Friday, 1 June"` label.
  hoistStack: string[]
  onHoist: OnHoist
  /** The page is Calendar's, a year's or a month's: its rows are the calendar's own. */
  listsCalendar: boolean
}

/** A search page's result: its row and the rows under it take layout ids of their own (`resultLayoutScope`). */
function ResultLayout({ resultKey, children }: { resultKey: string; children: React.ReactNode }) {
  const outer = useContext(LayoutGroupContext)
  const scope = useMemo(() => resultLayoutScope(outer, resultKey), [outer, resultKey])
  return <LayoutGroupContext.Provider value={scope}>{children}</LayoutGroupContext.Provider>
}

function OutlinerInnerBody({ hoistedBlockId, hoistStack, onHoist, listsCalendar }: OutlinerInnerProps) {
  const orphansOnly = useOrphansOnly(hoistedBlockId)
  const writing = useWritingMode().on
  const {
    hoistedBlock,
    isSearchKind,
    filtered,
    storedLoading,
    held,
    want,
    readAround,
    pageItems,
    items,
    drawnRows: { drawn: drawnRows, above: drawnAbove },
    drawnElsewhere,
    loading,
    partial,
    heldRef,
    tagContext,
    inheritedFields,
    showAddRow,
    isTagPage,
  } = usePageRows({
    hoistedBlockId,
    hoistStack,
    listsCalendar,
    orphansOnly,
  })
  const { handleAppendChild, handleAttachFiles, typeFirstChild, lastPosition, readAhead } = usePageAdd({
    hoistedBlockId,
    hoistedBlock,
    hoistStack,
    tagContext,
    partial,
    pageItems,
    heldRef,
    showAddRow,
    isTagPage,
  })
  // The page laid out as tabs or cards (docs/plans/page-layouts.md). As
  // tabs, the strip lists every row and only the chosen one is drawn, and
  // held by the visible-rows model; each row keeps the whole list as its
  // siblings, as a definition's page's rows do.
  const { layout: pageLayout, chosen, tabs } = useNodeTabs(hoistedBlock, hoistedBlockId, items, lastPosition, !isSearchKind && showAddRow)
  const tabbed = tabs !== null
  const drawnItems = useMemo(() => (tabbed ? (chosen === null ? [] : [chosen]) : items), [tabbed, chosen, items])
  const { entries, windowed, addStopKey, windowKeys, windowBlockIds, lookups, onShown } = useHeldWindow({
    items: drawnItems,
    hoistedBlockId,
    hoistStack,
    hoistedBlock,
    partial: partial && !tabbed,
    isTagPage,
    showAddRow: showAddRow && !tabbed,
    held,
    want,
    readAround,
    heldRef,
  })
  // Hoisted into a tag's Fields, the + takes typing whatever the list holds:
  // a field's pick sends the caret there (2026-11-13). With rows above it,
  // it is no stop for the arrows passing by.
  const fieldsPage = hoistedBlock?.kind === FIELDS_KIND
  // The page laid out as a document (docs/plans/document-view.md): its rows
  // take the document's dress, each still its own row.
  const pageDocument = hoistedBlock == null ? null : rowDocument(hoistedBlock, isSearchKind, null)
  // Its rows' numbers (docs/plans/numbered-rows.md), a long day's drawn rows counted first.
  const pageNumbers = listNumbers(
    numberRule(hoistedBlock, pageDocument),
    null,
    [...plainEntries(drawnAbove), ...entries],
    partial && !tabbed ? held : null,
    drawnAbove.length,
  )
  const { counts: pageCounts, of: numberOf } = useListNumbers(pageNumbers)

  // After every hook: a list still loading shows nothing yet.
  if (loading && items.length === 0) return null
  const renderRow = (
    row: BlockWithPlacement,
    index: number,
    prev: BlockWithPlacement | null | undefined,
    siblings: readonly BlockWithPlacement[] = items,
    drawn?: BlockWithPlacement[],
  ) => {
    const shown = (
      <OutlineItem
        item={row}
        parentBlockId={hoistedBlockId}
        parentKind={hoistedBlock?.kind ?? null}
        tagContext={tagContext}
        grandparentBlockId={null}
        siblings={siblings as BlockWithPlacement[]}
        selfIndex={index}
        viewPrev={prev}
        {...(drawn !== undefined ? { drawnSiblings: drawn } : {})}
        ancestorIds={[...hoistStack, hoistedBlockId]}
        onHoist={onHoist}
        numbered={pageCounts}
      />
    )
    // A result shows its block where the block stands, which the rows
    // under another result can show too.
    return numbered(numberOf(row.placement.id), isSearchKind ? <ResultLayout resultKey={row.block.id}>{shown}</ResultLayout> : shown)
  }
  // A held row of a long list, by its index: its run as its siblings, in your
  // order, where its gestures find the rows beside it; the run's rows held
  // in a view's order give the row shown above it.
  const renderHeld = (index: number) => {
    const run = runAt(held, index)
    const row = run?.rows[index - run.start]
    if (run === undefined || row === undefined) return <div className="outline-window-gap" />
    if (drawnElsewhere?.has(row.block.id) === true) return null
    const yours =
      row.view === undefined
        ? run.rows
        : [...run.rows].sort((a, b) => (a.placement.position < b.placement.position ? -1 : a.placement.position > b.placement.position ? 1 : 0))
    const shownAbove =
      row.view === undefined || row.view.headed === true ? (row.view === undefined ? undefined : null) : (run.rows[index - run.start - 1] ?? undefined)
    return (
      <Fragment key={row.block.id}>
        {row.view?.headed === true && row.view.group !== null && (
          <GroupHead group={row.view.group} parentBlockId={hoistedBlockId} ancestorIds={[...hoistStack, hoistedBlockId]} onHoist={onHoist} />
        )}
        {renderRow(row, yours.indexOf(row), shownAbove, yours)}
      </Fragment>
    )
  }
  // One rendering of an entry, windowed or not (rule §10).
  const renderEntry = (entry: ViewEntry) =>
    entry.kind === 'group' ? (
      // A list with a view shows in its order, a group's head before its
      // first row (V1, docs/plans/views.md).
      <GroupHead
        key={`group:${entry.group.key}`}
        group={entry.group}
        parentBlockId={hoistedBlockId}
        ancestorIds={[...hoistStack, hoistedBlockId]}
        onHoist={onHoist}
      />
    ) : isDrawnTemplate(entry.item.block.id) ? (
      // A tag's Template drawn from no block reads read-only, and is no row
      // to select: only its + row acts (docs/plans/tag-page-config-only.md).
      <ReadOnlyRows key={entry.item.block.id}>
        <HiddenRows>{renderRow(entry.item, entry.index, entry.prev)}</HiddenRows>
      </ReadOnlyRows>
    ) : drawnItems !== pageItems ? (
      // A definition's page draws some of its rows under its settings: each
      // row keeps the whole list as its siblings, the row drawn above it
      // its row above.
      <Fragment key={entry.item.block.id}>
        {renderRow(
          entry.item,
          pageItems.indexOf(entry.item),
          entry.prev !== undefined ? entry.prev : (drawnItems[entry.index - 1] ?? null),
          pageItems,
          drawnItems,
        )}
      </Fragment>
    ) : (
      <Fragment key={entry.item.block.id}>{renderRow(entry.item, entry.index, entry.prev)}</Fragment>
    )

  return (
    <DrawnRowsProvider value={drawnRows}>
      <ListFilterContext.Provider value={filtered}>
        <DocumentLayoutContext.Provider value={pageDocument}>
          {orphansOnly && filtered === null && items.length === 0 && (
            <EmptyState className="outliner-empty">No orphans. Every node in the Library appears outside it, or something links to it.</EmptyState>
          )}
          {orphansOnly && filtered !== null && !storedLoading && items.length === 0 && (
            <EmptyState className="outliner-empty">No orphans match the filter. Clear it to see them all.</EmptyState>
          )}
          {!orphansOnly && filtered !== null && !storedLoading && items.length === 0 && (
            <EmptyState className="outliner-empty">No nodes match the filter. Clear it to see them all.</EmptyState>
          )}
          {hoistedBlock?.kind === FIELDS_KIND && (
            // Hoisted into a tag's Fields: the fields it inherits come first
            // here too (T7).
            <InheritedFieldRows fields={inheritedFields} ancestorIds={[...hoistStack, hoistedBlockId]} onHoist={onHoist} />
          )}
          {drawnAbove.length > 0 && (
            // A long day's drawn Template rows, above its window: each row's siblings the drawn rows.
            <>
              <RowList rank={[RANK.drawn]} keys={drawnAbove.map((row) => row.placement.id)} />
              {drawnAbove.map((row, at) => (
                <Fragment key={row.placement.id}>{renderRow(row, at, drawnAbove[at - 1] ?? null, drawnAbove)}</Fragment>
              ))}
            </>
          )}
          <LaidOutPage
            nodeId={hoistedBlockId}
            document={pageDocument}
            layout={pageLayout}
            tabs={tabs}
            partial={partial}
            windowed={windowed}
            entries={entries}
            lookups={lookups}
            windowKeys={windowKeys}
            windowBlockIds={windowBlockIds}
            renderEntry={renderEntry}
            renderHeld={renderHeld}
            onShown={onShown}
          />
          {showAddRow &&
            !tabbed &&
            // Writing mode leaves the add row out once there is a row to type in (docs/plans/writing-mode.md).
            !(writing && items.length > 0) &&
            !isTagPage &&
            // With no rows, the + is where the caret goes from the title: an
            // arrow stop that takes the first keystroke.
            (items.length === 0 ? (
              <AddBlockRow
                onAdd={handleAppendChild}
                onType={typeFirstChild}
                arrowStop
                stopKey={addStopKey}
                {...(fieldsPage ? { focusKey: addStopKey } : {})}
                onAttachFiles={handleAttachFiles}
                makesRow
                onNear={readAhead}
              />
            ) : fieldsPage ? (
              <AddBlockRow onAdd={handleAppendChild} onType={typeFirstChild} focusKey={addStopKey} onAttachFiles={handleAttachFiles} makesRow />
            ) : (
              <AddBlockRow onAdd={handleAppendChild} onAttachFiles={handleAttachFiles} makesRow onNear={readAhead} />
            ))}
        </DocumentLayoutContext.Provider>
      </ListFilterContext.Provider>
    </DrawnRowsProvider>
  )
}

type HeldWindow = ReturnType<typeof useHeldWindow>

interface LaidOutPageProps {
  nodeId: string
  document: DocumentLayout | null
  layout: ListLayout | null
  tabs: TabsOfNode | null
  partial: boolean
  windowed: boolean
  entries: ViewEntry[]
  lookups: HeldWindow['lookups']
  windowKeys: HeldWindow['windowKeys']
  windowBlockIds: HeldWindow['windowBlockIds']
  renderEntry: (entry: ViewEntry) => React.ReactNode
  renderHeld: (index: number) => React.ReactNode
  onShown: HeldWindow['onShown']
}

/**
 * The page's rows as its view lays them out (docs/plans/page-layouts.md):
 * the outline's, a grid of cards, or the tabs' strip over the chosen row; a
 * long list through the window, its cards by lines.
 */
function LaidOutPage({
  nodeId,
  document,
  layout,
  tabs,
  partial,
  windowed,
  entries,
  lookups,
  windowKeys,
  windowBlockIds,
  renderEntry,
  renderHeld,
  onShown,
}: LaidOutPageProps) {
  if (layout?.layout === 'cards' && (partial || windowed)) {
    return (
      <ListLayoutContext.Provider value={layout}>
        <CardWindow
          entries={partial ? null : entries}
          held={partial ? { count: lookups.count, indexOfKey: lookups.indexOfKey, indexOfBlock: lookups.indexOfBlock, renderHeld, onShown } : null}
          renderEntry={renderEntry}
        />
      </ListLayoutContext.Provider>
    )
  }
  return (
    <LaidOutChildren nodeId={nodeId} document={document} layout={layout} tabs={tabs}>
      {partial ? (
        <RowWindow {...lookups} render={renderHeld} onShown={onShown} />
      ) : windowed ? (
        <RowWindow keys={windowKeys} blockIds={windowBlockIds} render={(i) => renderEntry(present(entries[i]))} />
      ) : (
        entries.map(renderEntry)
      )}
    </LaidOutChildren>
  )
}

// The list under the title renders again only when its own props change,
// so a re-render of the page around it (the graph's settle) doesn't run
// through every row (VZ1, stage 1, docs/plans/virtualization.md).
export const OutlinerInner = memo(OutlinerInnerBody)
