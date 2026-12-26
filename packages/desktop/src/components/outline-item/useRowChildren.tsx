// The rows under this one: listing, windowing, settings rows and drawing a child.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { countTasks } from '../../lib/task.js'
import { firstRunOf } from '../../lib/held-list.js'
import { entryRowKeys, viewEntries } from '../../lib/view-rows.js'
import { useOwnRowsArrive } from '../../lib/definition-rows.js'
import { useCallback, useMemo, type ComponentType } from 'react'
import { ShowMoreRows } from '../ShowMoreRows.js'
import { FormulaListRows } from '../FormulaListRows.js'
import { LIST_FIRST_WINDOW, FIELDS_KIND, type Block, type BlockWithPlacement, numberRule, type TagContainerKind } from '@aleph/shared'
import { isDrawnTemplate } from '../../lib/tag-slots.js'
import { AddBlockRow } from '../AddBlockRow.js'
import { typeHeldKeysInto } from '../../lib/held-keys.js'
import type { OutlineItemProps } from './row-shared'
import type { useRowShape } from './useRowShape'
import type { useRowStructure } from './useRowStructure'
import { NO_KEYS, addFieldKey } from './row-shared'
import { documentRowClasses, rowDocument } from '../../contexts/DocumentLayoutContext.js'
import { useNodeTabs } from '../../hooks/useNodeTabs.js'
import type { ListDress } from '../../contexts/ListLayoutContext.js'
import { listEnd } from '../../hooks/useChildren.js'
import { listNumbers } from '../../lib/row-number.js'

/** `Row`: the row primitive itself, for the rows a formula's list draws under this one; imported here, it would close a cycle of imports. */
export function useRowChildren(
  props: OutlineItemProps,
  fromShape: ReturnType<typeof useRowShape>,
  fromStructure: ReturnType<typeof useRowStructure>,
  Row: ComponentType<OutlineItemProps>,
) {
  const { item } = props
  const { decoration, hasSettingsRows, readOnly } = fromShape
  const {
    children,
    childrenHeld,
    childrenLoading,
    collapsed,
    definitionMode,
    hasChildren,
    isSearchKind,
    moreChildren,
    ownRows,
    readsChildren,
    rowFacts,
    storedChildren,
    wantChildren,
  } = fromStructure

  // How many of the tasks directly under this row are done (O8): "2/5", right after the text. A closed row, or a list held in part, counts from its facts.
  const taskCount = isSearchKind || (readsChildren && !childrenLoading && moreChildren === 0) ? countTasks(children) : (rowFacts?.tasks ?? countTasks(children))
  const taskCountLabel = taskCount.total > 0 ? `${taskCount.done}/${taskCount.total}` : undefined

  // The children as the view lays them out (V1), and their keys in that order for the visible-rows model.
  const listedChildren = ownRows.listed
  // As tabs (docs/plans/page-layouts.md) only the chosen child is drawn and held; its siblings stay the whole list.
  const { layout: childListLayout, entries, tabs } = useRowTabs(item.block, listedChildren, fromStructure, !isSearchKind && !readOnly)
  const moreKey = `stop:more:${item.block.id}`
  // A list held as its first rows and a run at its end (a Tab into it,
  // EA10, §4): the press for the rows between stands between them. Counted
  // among the rows drawn here, less a field's own drawn under its settings, with the rows a day draws ahead of them (`lib/drawn-rows.ts`).
  const heldFirstRun = tabs === null && moreChildren > 0 ? firstRunOf(childrenHeld, fromStructure.drawnHere) : null
  const firstRun =
    heldFirstRun === null || listedChildren === children ? heldFirstRun : children.slice(0, heldFirstRun).filter((c) => listedChildren.includes(c)).length
  // The setting a field's own rows are drawn under, while they are drawn (`under` is null with none).
  const valuesUnder = collapsed || !hasSettingsRows ? null : ownRows.under
  const valuesKeys = valuesUnder === null ? NO_KEYS : ownRows.values.map((c) => c.placement.id)
  const valuesArrive = useOwnRowsArrive(valuesUnder, !collapsed && hasSettingsRows && (definitionMode !== null || fromShape.isLiveTag) && !childrenLoading)
  const rowKeys = entryRowKeys(entries, item.block.id)
  const childKeys =
    hasChildren && !collapsed
      ? firstRun === null
        ? [...rowKeys, ...(moreChildren > 0 ? [moreKey] : [])]
        : [...rowKeys.slice(0, firstRun), moreKey, ...rowKeys.slice(firstRun)]
      : []
  // Select All reads the rest first (EA10, §4): its rows all show then.
  const childrenLength = childrenHeld.length
  const fillChildren = useMemo(
    () => (moreChildren > 0 ? () => wantChildren(0, childrenLength - 1, [[0, Number.MAX_SAFE_INTEGER]]) : null),
    [moreChildren, childrenLength, wantChildren],
  )
  const showMore =
    moreChildren > 0 ? (
      <ShowMoreRows
        stopKey={moreKey}
        count={Math.min(moreChildren, LIST_FIRST_WINDOW)}
        onShow={() => {
          const from = firstRun === null ? storedChildren.length : firstRun - fromStructure.drawnHere
          void wantChildren(from, from + LIST_FIRST_WINDOW - 1, [[0, Number.MAX_SAFE_INTEGER]])
        }}
      />
    ) : null
  // The document's dress (docs/plans/document-view.md), and a card's or the open tab's (docs/plans/page-layouts.md).
  const { itemClass, inDocument, childDocument } = rowDress(item.block, isSearchKind, decoration.dayHeading === true, fromShape, fromStructure.hasChildren)
  // The numbers of the rows under it (docs/plans/numbered-rows.md): carried on from its own, or its view's.
  const childNumbers = listNumbers(
    numberRule(item.block, childDocument),
    item.placement?.id ?? null,
    entries,
    moreChildren > 0 ? childrenHeld : null,
    fromStructure.drawnHere,
  )
  return {
    childDocument,
    childListLayout,
    childNumbers,
    childKeys,
    entries,
    fillChildren,
    firstRun,
    inDocument,
    itemClass,
    listedChildren,
    showMore,
    tabs,
    afterRows: rowsAfter(props, fromShape, fromStructure, Row),
    taskCountLabel,
    valuesArrive,
    valuesKeys,
  }
}

/** A formula's list while its row is folded: nothing drawn, and not nothing. */
const FOLDED_LIST = <></>

/** What follows a row's own rows: a tag slot's + row while the row is open, or the list a formula gives. Null with neither. */
function rowsAfter(
  { item, parentBlockId, ancestorIds, onHoist }: OutlineItemProps,
  { effectiveCollapseKey, readOnly, childTagContext }: ReturnType<typeof useRowShape>,
  { addTagSlotRow, collapsed, formulaList, hasChildren, slotKind }: ReturnType<typeof useRowStructure>,
  Row: ComponentType<OutlineItemProps>,
) {
  // A tag's Fields and Template each end in their + row, open, on its page
  // and on the Tags page alike (docs/plans/tag-page-config-only.md). A
  // drawn Template's reads read-only and keeps it; a read-only outline's
  // written lists take none.
  if (slotKind !== null && !collapsed && (!readOnly || isDrawnTemplate(item.block.id))) {
    return (
      <TagSlotAddRow
        slotKind={slotKind}
        parentBlockId={parentBlockId}
        collapseKey={effectiveCollapseKey}
        blockId={item.block.id}
        addTagSlotRow={addTagSlotRow}
      />
    )
  }
  // The list a formula gives, after its typed rows (FX6, docs/plans/fx6-nodes-and-lists.md D24): each node the row primitive, as a search node's result is.
  if (formulaList === null || formulaList.length === 0) return null
  // Folded, the list is not drawn, and the row still has something under it: its body is its own to close and open (`BlockRowShell`'s `hasBelow`).
  if (collapsed) return FOLDED_LIST
  return (
    <FormulaListRows
      item={item}
      parentBlockId={parentBlockId}
      ancestorIds={ancestorIds}
      tagContext={childTagContext}
      onHoist={onHoist}
      list={formulaList}
      ruled={hasChildren}
      Row={Row}
    />
  )
}

/** A row's dress: the classes on its item, whether it stands in a document, and the document its own rows stand in. */
function rowDress(
  block: Block,
  isSearch: boolean,
  dayHeading: boolean,
  { docDepth, documentLayout, listDress }: ReturnType<typeof useRowShape>,
  hasChildren: boolean,
) {
  const doc = documentRowClasses(docDepth, hasChildren && documentLayout?.search !== true)
  return { itemClass: itemClassOf(dayHeading, doc, listDress), inDocument: doc !== null, childDocument: rowDocument(block, isSearch, documentLayout) }
}

/** The classes on a row's item: a day's heading, its document dress, a card or the open tab's heading (docs/plans/page-layouts.md). */
function itemClassOf(dayHeading: boolean, doc: string | null, dress: ListDress | null): string | undefined {
  const classes = [dayHeading ? 'is-day-heading' : null, doc, dress === 'card' ? 'card-row' : dress === 'tab' ? 'tab-panel-row' : null].filter(
    (c) => c !== null,
  )
  return classes.length === 0 ? undefined : classes.join(' ')
}

/** A row's tabs, when its view lays its children out so: + Add tab makes a row at its list's end, read when held in part. */
function useRowTabs(
  block: Block,
  listed: BlockWithPlacement[],
  { moreChildren, childrenHeld, storedChildren }: ReturnType<typeof useRowStructure>,
  canAdd: boolean,
) {
  const lastPosition = useCallback(
    () => (moreChildren > 0 ? listEnd(block.id, childrenHeld) : (storedChildren[storedChildren.length - 1]?.placement.position ?? null)),
    [moreChildren, block.id, childrenHeld, storedChildren],
  )
  const { layout, chosen, tabs } = useNodeTabs(block, block.id, listed, lastPosition, canAdd)
  const all = viewEntries(listed)
  return { layout, tabs, entries: tabs === null ? all : all.filter((e) => e.kind === 'row' && e.item === chosen) }
}

interface TagSlotAddRowProps {
  slotKind: TagContainerKind
  parentBlockId: string
  collapseKey: string | null
  blockId: string
  addTagSlotRow: (tagId: string, kind: TagContainerKind, openKey: string | null) => Promise<void>
}

function TagSlotAddRow({ slotKind, parentBlockId, collapseKey, blockId, addTagSlotRow }: TagSlotAddRowProps) {
  const add = () => addTagSlotRow(parentBlockId, slotKind, collapseKey)
  if (slotKind !== FIELDS_KIND) return <AddBlockRow label="Add template content" onAdd={add} />
  // Fields' + takes typing, the caret sent here after a field's pick: a
  // letter starts the next field with it, Enter adds an empty one, ↑/↓
  // and Escape leave (your answer of 2026-11-13). No stop for the
  // arrows passing by: a tag keeps its two, its row and its Fields.
  return (
    <AddBlockRow
      label="Add property"
      onAdd={add}
      onType={(char) => {
        void typeHeldKeysInto((editor) => editor.dataset.blockId !== undefined && editor.dataset.titleRow === undefined, add, char)
      }}
      focusKey={addFieldKey(blockId)}
    />
  )
}
