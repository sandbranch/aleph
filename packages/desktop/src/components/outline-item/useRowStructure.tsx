// The row's children and settings rows, its fold and its counts.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { useDataVersion, useTopicVersion } from '../../contexts/DataVersion.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseSoleLink } from '../../lib/render-links.js'
import { useCollapseContext } from '../../contexts/CollapseContext.js'
import { LIBRARY_BLOCK_ID, FIELDS_KIND, FORMULA_KIND } from '@aleph/shared'
import { useFieldNamePicker, type FieldChoice } from '../../hooks/useFieldNamePicker.js'
import { serializeEditorDOM } from '../../lib/editor-dom.js'
import { localDataService, rawLocalDataService } from '../../services/local-data-service.js'
import { historyStore, recordConvertToClone, recordPromoteAdhocKey, flushTextEdit } from '../../services/history/index.js'
import type { BoundFieldRow } from '@aleph/shared'
import { usePortalContext } from '../../contexts/PortalContext.js'
import { useExpansionDepth, MAX_EXPANSION_DEPTH } from '../../contexts/ExpansionDepthContext.js'
import { useReferencesContext } from '../../contexts/ReferencesContext.js'
import { useNavigationContext } from '../../contexts/NavigationContext.js'
import { isDrawnTemplate, tagSlotKind, withTagSlots } from '../../lib/tag-slots.js'
import { withDrawnRows } from '../../lib/drawn-rows.js'
import { madeBeforeSave, useDrawnRowsAbove, useDrawnTemplate } from '../../hooks/useDrawnTemplate.js'
import { useListFilter } from '../../contexts/ListFilterContext.js'
import { useChildren } from '../../hooks/useChildren.js'
import { useSearchQuery } from '../../hooks/useSearchQuery.js'
import type { SearchQuery } from '@aleph/shared'
import { useSearchResults } from '../../hooks/useSearchResults.js'
import { useKeptList, useOpensFirstList } from '../../hooks/useFormulaList.js'
import { useNewResultsLook } from '../../hooks/useNewResultsLook.js'
import { useOwnRows } from '../../hooks/useOwnRows.js'
import { useAddTagSlotRow } from '../../hooks/useAddTagSlotRow.js'
import { useInheritedTagFieldsLoaded } from '../../hooks/useTagExtends.js'
import { useBlockProperties } from '../../hooks/useBlockProperties.js'
import { useAddedFields } from '../../hooks/useAddedFields.js'
import { useHeldLinkTags } from '../../lib/link-tags.js'
import { useShownCheck } from '../../lib/shown-check.js'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import type { OutlineItemProps } from './row-shared'
import type { useRowShape } from './useRowShape'
import { COUNTS_IDLE_TOPIC, NO_ROWS, PROTECTED_IDS, addFieldKey } from './row-shared'

/** What a row asks the main process for its counts: renderings, references, whether its placement is a clone, places. */
function readCounts(blockId: string, placementId: string | null): Promise<[number, number, boolean, number]> {
  return Promise.all([
    localDataService.getRenderingCount(blockId),
    localDataService.getReferenceCount(blockId),
    placementId === null ? Promise.resolve(false) : localDataService.isClonePlacement(placementId),
    localDataService.getPlaceCount(blockId),
  ])
}

export function useRowStructure(props: OutlineItemProps, fromShape: ReturnType<typeof useRowShape>) {
  const {
    ancestorIds,
    belowSlotAppend,
    collapseKey,
    grandparentBlockId,
    item,
    parentBlockId,
    parentKind,
    parentPlacementId = null,
    rowGestures,
    tagContext,
  } = props
  const {
    decoration,
    divRef,
    effectiveCollapseKey,
    hasDefinitionRows,
    hasSettingsRows,
    isLiveTag,
    isProcessing,
    isPropertyDefinition,
    isUnnamedDefinition,
    role,
    rowKey,
    stateCollapsed,
  } = fromShape
  const ctx = useOutlinerContext()

  const { bump, shownList, heldList, hiddenIn, unwrapAhead, wrapperStays, viewAhead } = useDataVersion()
  // Whether this row's parent is a wrapper, one link with rows of its own: a
  // gesture that leaves it empty collapses it to a clone of its node. One
  // that stands elsewhere too stays as it is (`convertToClone`), and so does
  // one whose node has no other place, read ahead (`wrapperStays`): a link
  // to a node in no other place stays a link.
  const parentRowIsWrapper = useCallback(() => {
    const row = grandparentBlockId ? shownList(grandparentBlockId)?.find((r) => r.placement.id === parentPlacementId) : undefined
    return row !== undefined && parseSoleLink(row.block.content) !== null && row.placementCount <= 1 && !wrapperStays(row.placement.id)
  }, [grandparentBlockId, parentPlacementId, shownList, wrapperStays])
  const { ensureExpanded, isCollapsed: isCollapsedKey, toggleCollapsed: toggleCollapsedKey } = useCollapseContext()
  useEffect(() => {
    if (isUnnamedDefinition && collapseKey === undefined) ensureExpanded(effectiveCollapseKey)
  }, [isUnnamedDefinition, collapseKey, effectiveCollapseKey, ensureExpanded])

  // The property picker, on any row in a tag's Fields that is not bound
  // yet (docs/plans/fields-property-picker.md). A surface that brings its
  // own gestures keeps its own keys.
  const fieldPickerEnabled = parentKind === FIELDS_KIND && !isPropertyDefinition && Boolean(tagContext) && item.placement !== null && rowGestures === undefined
  // Bind what was picked (or create by the typed name), then open a new
  // empty row below it (P2). One undo step for both.
  const pickField = useCallback(
    async (choice: FieldChoice) => {
      const placement = item.placement
      if (placement === null || isProcessing.current) return
      isProcessing.current = true
      try {
        const text = divRef.current ? serializeEditorDOM(divRef.current) : ''
        // Create binds by the row's name, so the name has to be saved first;
        // the typing run is committed now so it undoes before the pick does.
        if (choice === null) {
          await madeBeforeSave(item.block.id)
          await rawLocalDataService.updateBlock(item.block.id, text, null)
        }
        flushTextEdit()
        let bound: BoundFieldRow | null = null
        await historyStore.batch(
          'pick-field',
          async () => {
            // An ad-hoc key becomes a property first, in the same undo step.
            const defId = choice === null ? null : 'defId' in choice ? choice.defId : (await recordPromoteAdhocKey(choice.adhocKey)).definitionId
            bound = await localDataService.bindTypedFieldRow(item.block.id, defId)
            if (bound === null) return
            historyStore.run({ kind: 'bindTypedFieldRow', bound }, bound.placeholderId)
          },
          item.block.id,
        )
        // What is undone is adding a field: the row, its name and the pick go
        // in one press (the user's answer, 2026-10-05).
        if (bound !== null) historyStore.absorbRow(item.block.id, placement.id)
        const done = bound as BoundFieldRow | null
        const replaced = done?.replacements[0]
        // A new property's first question is its type: open its settings once.
        if (done?.defWasCreated && replaced) ensureExpanded(`propdef:${replaced.createdPlacementId}`)
        bump()
        // The caret rests on + Add property, which takes typing: a letter starts
        // the next field, Enter an empty one; no empty row is left behind
        // (your answer of 2026-11-13; a pick opened an empty row below).
        if (done !== null) ctx.requestFocus(addFieldKey(parentBlockId))
      } finally {
        // Held through the focus move, so the typed row's blur — which fires
        // as focus leaves it — does not bind it a second time by name.
        requestAnimationFrame(() => {
          isProcessing.current = false
        })
      }
    },
    [item.placement, item.block.id, parentBlockId, ensureExpanded, bump, ctx, divRef, isProcessing],
  )
  const fieldPicker = useFieldNamePicker({
    enabled: fieldPickerEnabled,
    tag: tagContext ?? null,
    initialText: item.block.content,
    onPick: pickField,
    rowEl: () => divRef.current?.closest('.outline-item-row') ?? null,
  })
  const { portalLinkIdFor, openPortal, togglePortal, closePortal } = usePortalContext()
  // Portal + references state are keyed by placement id and shared
  // across every rendering of that placement. When the same block
  // appears inside an expansion (portal contents, references panel
  // entry), reading the same "open" state would re-render the
  // expansion → render the block again → render the same expansion
  // → infinite recursion. `useExpansionDepth` tracks how many
  // expansion boundaries (PortalView, ReferencesSection) we've
  // crossed; past `MAX_EXPANSION_DEPTH` we suppress both surfaces so
  // the chain terminates. The first expansion the user triggers
  // (alt-click portal, or references-badge click) still works — only
  // the recursion is cut.
  const expansionDepth = useExpansionDepth()
  const expansionAllowed = expansionDepth < MAX_EXPANSION_DEPTH
  // `belowSlots` is read here and for the children below — it shipped with
  // R0 declared and ignored. Every role names every slot, so this changes
  // nothing for a tree row; a property value asks for its children, its
  // fields and its references (fields since 2026-10-13), and a date value
  // for `['references']` alone.
  const portalLinkId = expansionAllowed && decoration.belowSlots.includes('portal') ? portalLinkIdFor(rowKey) : null
  const references = useReferencesContext()
  // References: ALLOWED on listing rows. The badge on a
  // references-panel entry should expand that entry's own references
  // panel inline — same gesture, same outcome, regardless of whether
  // the row sits in the main outliner or in another panel. Each click
  // is explicit; users opening a deep chain of nested panels is a
  // bounded interaction, not a render loop.
  const referencesOpen = expansionAllowed && references.isOpen(rowKey)
  const { navigateToBlock } = useNavigationContext()
  const isSearchKind = item.block.kind === 'search'
  // A search node's query panel is its editor: off where the surface shows
  // none (the sidebar lists its results alone, R4; the Trash).
  const searchPanel = isSearchKind && decoration.editors
  // A closed row its list brought draws its bullet and its task count from
  // its facts (EA6), and reads its rows as it opens. A tag, its Fields and
  // Template and its drawn Template read theirs as before: they draw what
  // they hold.
  const rowFacts = item.facts
  const readsChildren =
    rowFacts === undefined ||
    !stateCollapsed ||
    isLiveTag ||
    isSearchKind ||
    (tagContext != null && parentKind == null && tagSlotKind(item.block.kind) !== null) ||
    isDrawnTemplate(item.block.id)
  // The filtered list this row stands under, and the one its own rows show
  // under: its own when its view filters (docs/plans/view-filter.md).
  // The Library's filter picks its nodes alone; the rows under one show
  // whole (docs/plans/library-filter.md). Its own rows keep it above them,
  // so their hold still goes out.
  const filterAbove = useListFilter()
  const filterHere = item.block.view?.where != null && !isSearchKind ? item.block.id : filterAbove === LIBRARY_BLOCK_ID ? null : filterAbove
  // The list reads under the list above it that filters, or under its own:
  // the main process applies the list's own filter where it has one, so a
  // filter set or cleared changes no read, and its rows land with the view
  // (U4, drift 5).
  const readUnder = filterAbove === null || filterAbove === LIBRARY_BLOCK_ID ? item.block.id : filterAbove
  const {
    items: storedChildren,
    loading: childrenLoading,
    held: childrenHeld,
    want: wantChildren,
  } = useChildren(item.block.id, readsChildren, { within: readUnder })
  // A long list open here shows its first rows, and a press for the next
  // (EA10, docs/plans/ea10-long-lists-by-window.md, §5): the rows it holds
  // are the list's first, and these many more follow.
  const moreChildren = !isSearchKind && readsChildren && !childrenLoading ? childrenHeld.length - storedChildren.length : 0
  // Track whether this row has ever had children — gate for the reactive
  // wrapper-collapse effect below. Without it, the effect would fire on
  // initial mount (when children are briefly [] during the first fetch)
  // and try to collapse rows that never had local children to begin with.
  const hadChildrenRef = useRef(false)
  // Search nodes derive their visible children from the filter; we still
  // call useChildren above so hook order stays stable across renders.
  // The rows the day above draws from no block: a search among them is run for it and kept nowhere (part 4).
  const drawnAbove = useDrawnRowsAbove()
  const drawnSearch = isSearchKind && drawnAbove.some((r) => r.placement.id === item.placement?.id)
  const { query: searchQuery } = useSearchQuery(isSearchKind ? item.block.id : '')
  const safeQuery: SearchQuery | null = isSearchKind ? searchQuery : null
  // The row and everything under it: while the user works in there, a
  // result that stops matching stays until they move on.
  const searchRegionRef = useRef<HTMLDivElement>(null)
  const { items: searchChildren, loading: searchLoading } = useSearchResults(item.block.id, safeQuery, { holdWithin: searchRegionRef, unkept: drawnSearch })
  // A surface that leaves `children` out of its slots shows none, and the
  // row has nothing to open: a date value links to its day
  // (docs/plans/clones-pills-links.md, decision 6).
  // An open tag's rows end in its Template, drawn while it has none
  // (docs/plans/tag-page-config-only.md), once its rows have loaded.
  // A day draws the Template rows of its level's tag from no block
  // (docs/plans/calendar-tags.md, part 3), and its rows, drawn or copied,
  // draw theirs: each list takes the rows drawn under it, where their copies
  // would stand.
  const drawsOwn = role.role === 'calendar' && role.depth === 'day'
  const drawnOwn = useDrawnTemplate(drawsOwn ? item.block.id : null)
  const drawnRows = drawsOwn ? drawnOwn : drawnAbove
  const drawnHere = useMemo(
    () => (drawnRows.length === 0 ? 0 : drawnRows.filter((r) => r.placement.parentId === item.block.id).length),
    [drawnRows, item.block.id],
  )
  const tagRows = useMemo(
    () =>
      isLiveTag && decoration.editors && !childrenLoading
        ? withTagSlots(item.block.id, storedChildren)
        : drawnHere === 0 || childrenLoading || !readsChildren
          ? storedChildren
          : withDrawnRows(item.block.id, storedChildren, drawnRows),
    [isLiveTag, decoration.editors, childrenLoading, readsChildren, item.block.id, storedChildren, drawnRows, drawnHere],
  )
  const children = !decoration.belowSlots.includes('children') ? NO_ROWS : isSearchKind ? searchChildren : tagRows
  // The rows it opens on, still read: its body grows once they are in (#1523).
  const belowLoading = isSearchKind ? searchLoading : childrenLoading
  // A field's own rows sit under the setting they belong to, drawn there
  // and left out of the children drawn below: its search under Values ·
  // Nodes, its Options under Values · Fixed options, its search hidden
  // while Values is anything else (`lib/definition-rows.ts`). Everything
  // else reads the children as the file holds them.
  // A tag's formula that builds its rows' text sits under its Text the same way (backlog #31).
  const { mode: definitionMode, rows: ownRows } = useOwnRows(
    isPropertyDefinition ? item.block.id : null,
    isLiveTag ? item.block.id : null,
    children,
    isLiveTag ? hasSettingsRows : hasDefinitionRows,
  )
  const addTagSlotRow = useAddTagSlotRow()
  // A tag's Fields or Template: a list that ends in its + row
  // (docs/plans/tag-page-config-only.md).
  const slotKind = tagContext && parentKind == null ? tagSlotKind(item.block.kind) : null
  // While its list loads, or while it reads none, a listed row's facts count its rows.
  const childCount =
    !decoration.belowSlots.includes('children') || isSearchKind || (readsChildren && !childrenLoading)
      ? children.length
      : (rowFacts?.children ?? children.length) + drawnHere
  const hasChildren = childCount > 0
  // A tag's `Fields` lists the fields it inherits first (T7), so it has
  // something under it even with no bindings of its own.
  const { value: inheritedFields, loaded: inheritedLoaded } = useInheritedTagFieldsLoaded(item.block.kind === FIELDS_KIND ? (tagContext ?? null) : null)
  const hasInheritedFields = inheritedFields.length > 0
  // Open whatever its state, and so out of a fold's reach: a calendar day
  // in the continuous calendar, its rows the day; a tag's drawn Template;
  // and a tag's list that shows nothing, its own rows or inherited ones,
  // once both are read, its + row all it holds. Read too early, a list
  // with rows still loading looked empty, out of reach, and a quick
  // Cmd+Opt+→ passed it by. The row reports it (`foldable`), from this one
  // value, so the level keys never fold a row that can't close
  // (docs/plans/levels-never-stall.md).
  const openWhatever =
    decoration.dayHeading === true ||
    isDrawnTemplate(item.block.id) ||
    (slotKind !== null && !childrenLoading && inheritedLoaded && !hasChildren && !hasInheritedFields)
  const collapsed = openWhatever ? false : stateCollapsed
  // Its results on screen are a look at them (#132).
  useNewResultsLook(isSearchKind && !collapsed && decoration.belowSlots.includes('children') ? item.block.id : null, searchChildren, searchLoading)
  // The fields its list's read brought (EA6), or read here, for a row built
  // elsewhere: its open table reads its own.
  const { properties } = useBlockProperties(item.block.id, item.facts === undefined)
  // A field given by hand (Add property…) shows before its first value, on a row with none.
  const addedFields = useAddedFields(item.block.id)
  const read = item.facts?.fields ?? (properties.some((p) => p.values.length > 0) ? 'held' : properties.some((p) => p.source === 'tag') ? 'shown' : 'none')
  const fields = read === 'none' && addedFields.length > 0 ? 'shown' : read
  // A search node's too: its tags bind fields as any node's do (2026-10-11).
  // A value row's too (2026-10-13): the same node shows the same fields
  // wherever it is. A node already up the chain (a value whose fields name
  // the holder back) opens no second table, or the two would nest for ever,
  // as the children's cycle guard below stops a clone of an ancestor.
  const hasProperties = decoration.belowSlots.includes('properties') && !ancestorIds.includes(item.block.id) && fields !== 'none'
  // Search nodes always reveal a setup panel under the row, so the bullet's
  // expand/collapse glyph should appear even when the result list is empty.
  // A definition earns a disclosure triangle from its settings rows even
  // with no children of its own. Fields count, empty ones too: a tag's
  // fields are something the row shows, so its folded bullet draws the disc
  // (#1521, 2026-12-10; from 2026-10-13 it took a value held).
  // A formula whose value is a list shows its items under its rows (FX6, D24, D27): something its fold hides, and shows.
  const formulaList = useKeptList(item.block.kind === FORMULA_KIND && decoration.belowSlots.includes('children') ? item.block.id : null, item.facts?.formula)
  const listsItems = formulaList !== null && formulaList.length > 0
  const openOwnFold = useCallback(() => {
    ensureExpanded(effectiveCollapseKey)
  }, [ensureExpanded, effectiveCollapseKey])
  useOpensFirstList(listsItems, fromShape.editingFrom !== null, openOwnFold)
  const hasHiddenContent = hasChildren || hasInheritedFields || hasProperties || searchPanel || hasSettingsRows || listsItems
  // When this row is the primary row of a non-collapsible host (an in-place
  // portal panel via Alt+Click), `BlockRowShell` forces the body open
  // regardless of the row's own collapse state — so a togglable bullet there
  // would only swap glyphs without changing what's visible. Strip the
  // collapse affordance from the bullet in that case.
  const isInNonCollapsibleHost = belowSlotAppend != null
  const bulletHasHiddenContent = isInNonCollapsibleHost ? false : hasHiddenContent
  // A search node with no results folds its query panel alone, which stays
  // openable from the bullet but draws no disc (#1667).
  const bulletNoDisc = searchPanel && !hasChildren && !hasInheritedFields && !hasProperties && !hasSettingsRows && !listsItems
  // The row's open fold shows something besides rows: a search node's
  // query, or its Properties section. Cmd+Opt+← closes the row with its
  // level, rows under it or none; the query panel keeps its own state (your
  // answers of 2026-11-13).
  const foldShows = !collapsed && (searchPanel || hasProperties || hasInheritedFields || hasSettingsRows || listsItems)

  // Reactive wrapper-collapse: when this row's local children transition from
  // some-to-zero AND its content is a sole-link to a different block (i.e.
  // it's a wrapper), collapse it back into a placement of the canonical.
  // This is the catch-all that doesn't require every delete path (marquee,
  // drag-out, blur auto-trash, Backspace, context-menu Delete, etc.) to
  // explicitly invoke `maybeCollapseWrapper` — we just react to the children
  // list changing. The `hadChildrenRef` gate avoids firing on initial mount
  // when `children` is briefly `[]` during the first fetch.
  useEffect(() => {
    if (childCount > 0) {
      hadChildrenRef.current = true
      return
    }
    if (!hadChildrenRef.current) return
    if (isSearchKind) return // search results aren't real placements
    if (PROTECTED_IDS.has(item.block.id)) return
    const soleLink = parseSoleLink(item.block.content)
    if (!soleLink) return
    if (soleLink.id === item.block.id) return // self-link — not a wrapper
    // Reset before firing so a future re-mount with the same blockId
    // doesn't mis-flag the next "0 → ?" transition as collapse-eligible.
    hadChildrenRef.current = false
    let cancelled = false as boolean
    void (async () => {
      // Re-check children right before the call: a structural op (Tab indent
      // moving a child onto this row) may have re-populated it between the
      // render that emptied it and this microtask.
      const remaining = await localDataService.getChildren(item.block.id)
      if (cancelled || remaining.length > 0) return
      try {
        const newPlacementId = await recordConvertToClone(rowKey, item.block.id, soleLink.id)
        // Refresh the parent so the row swaps from "wrapper W" to "clone of
        // X", one row to the user: it neither leaves nor arrives.
        bump(undefined, undefined, { swapped: [[rowKey, newPlacementId]] })
      } catch {
        // why: canonical missing/trashed — leave the wrapper alone rather than
        // throwing in an effect.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [childCount, item.block.id, item.block.content, rowKey, parentBlockId, isSearchKind, bump])

  // A row with a content cell is that cell, whatever its block's role: a
  // Date value's own block takes the calendar's read-only render where it
  // is named as a row, and stays its holder's date cell in the table.
  const isCalendarBlock = decoration.bullet === 'calendar-readonly' && decoration.contentCell === null

  // Rendering + reference counts subscribed to `block:<id>` so the row
  // updates immediately when references/clones are added or removed
  // elsewhere (e.g. a clone deleted from the references panel). The
  // snapshot on `item` is only refreshed when this row's parent's
  // children-fetch reruns — which doesn't happen when an action
  // touches a placement under a DIFFERENT parent, leaving the row
  // stale (pill stays a pill, reference badge keeps the old count)
  // until something else triggers a refetch. Hoisted to this position
  // so the auto-trash branches in `handleBackspaceEmpty` and
  // `handleBlur` can read live values when they fire. Mirrors the
  // pattern used in PropertyValueOutlineItem.
  //
  // A row its list's read brought carries them (`item.facts`, EA6), and the
  // landing reads the list again when they change: it reads nothing.
  const listed = item.facts
  // And the tags of the nodes its links point at, which tint those links
  // while it shows (`lib/link-tags.ts`).
  useHeldLinkTags(listed?.links)
  const blockTopicVersion = useTopicVersion(listed === undefined ? `block:${item.block.id}` : COUNTS_IDLE_TOPIC)
  const [readRenderingCount, setLiveRenderingCount] = useState(item.placementCount + (item.propValueRefCount ?? 0))
  const [readReferenceCount, setLiveReferenceCount] = useState(item.referenceCount)
  const [readIsClone, setLiveIsClone] = useState(item.isClone ?? false)
  // The places an edit reaches, the Library entry left out (D3): what the
  // "editing in N places" warning counts. Zero until it arrives, so the
  // warning never shows off a count that includes the Library.
  const [readPlaceCount, setLivePlaceCount] = useState(0)
  const liveRenderingCount = listed === undefined ? readRenderingCount : item.placementCount + (item.propValueRefCount ?? 0)
  const liveReferenceCount = listed === undefined ? readReferenceCount : item.referenceCount
  const liveIsClone = listed === undefined ? readIsClone : (item.isClone ?? false)
  const livePlaceCount = listed === undefined ? readPlaceCount : listed.places
  const placementId = item.placement?.id ?? null
  // The row the counts were last read for: the window's check reads them
  // again once a landing settles (EA6).
  const countsReadFor = useRef<string | null>(null)
  useEffect(() => {
    if (listed !== undefined) return
    let cancelled = false
    readCounts(item.block.id, placementId)
      .then(([rendering, refs, clone, places]) => {
        if (cancelled) return
        setLiveRenderingCount(rendering)
        setLiveReferenceCount(refs)
        setLiveIsClone(clone)
        setLivePlaceCount(places)
        countsReadFor.current = `${item.block.id}/${placementId ?? ''}`
      })
      .catch(() => {
        // why: block missing — leave snapshots as-is; the row is on its way out.
      })
    return () => {
      cancelled = true
    }
  }, [item.block.id, placementId, blockTopicVersion, listed])
  useShownCheck(
    () =>
      listed === undefined && countsReadFor.current === `${item.block.id}/${placementId ?? ''}`
        ? `the counts of ${item.block.id} at ${placementId ?? 'its value'}`
        : null,
    () => readCounts(item.block.id, placementId),
    [liveRenderingCount, liveReferenceCount, liveIsClone, livePlaceCount],
  )

  return {
    addTagSlotRow,
    belowLoading,
    bulletFold: { hasHiddenContent: bulletHasHiddenContent, noDisc: bulletNoDisc },
    bump,
    childCount,
    children,
    childrenHeld,
    childrenLoading,
    closePortal,
    collapsed,
    definitionMode,
    drawnHere,
    drawnRows,
    drawsOwn,
    ensureExpanded,
    fieldPicker,
    fieldPickerEnabled,
    filterAbove,
    filterHere,
    foldShows,
    formulaList,
    hasChildren,
    hasInheritedFields,
    hasProperties,
    heldList,
    hiddenIn,
    inheritedFields,
    isCalendarBlock,
    isCollapsedKey,
    isInNonCollapsibleHost,
    isSearchKind,
    liveIsClone,
    livePlaceCount,
    liveReferenceCount,
    liveRenderingCount,
    moreChildren,
    navigateToBlock,
    openPortal,
    openWhatever,
    ownRows,
    parentRowIsWrapper,
    placementId,
    portalLinkId,
    readsChildren,
    referencesOpen,
    rowFacts,
    searchPanel,
    searchRegionRef,
    shownList,
    slotKind,
    storedChildren,
    toggleCollapsedKey,
    togglePortal,
    unwrapAhead,
    viewAhead,
    wantChildren,
    wrapperStays,
  }
}
