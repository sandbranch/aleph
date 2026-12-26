import { BlockRowShell } from './BlockRowShell.js'
import { BlockBulletSmart } from './BlockBulletSmart.js'
import { HiddenRows, RowList } from '../contexts/RowsModelContext.js'
import { RANK } from '../lib/visible-rows.js'
import { BlockMenu } from './BlockMenu.js'
import { BlockTagInput } from './BlockTagInput.js'
import type { BlockWithPlacement } from '@aleph/shared'
import type { CSSProperties, ReactNode } from 'react'
import { isDrawnTemplate } from '../lib/tag-slots.js'
import { ReadOnlyRows } from '../contexts/OutlinerContext.js'
import { ListFilterContext } from '../contexts/ListFilterContext.js'
import { DrawnRowsProvider } from '../hooks/useDrawnTemplate.js'
import { LaidOutChildren, NoLayouts, openFromCard } from './LaidOutChildren.js'
import { RowNumber } from './outline-item/RowNumber.js'
import { NumberedRows } from '../contexts/RowNumberContext.js'
import { calendarListNumbers } from '../lib/row-number.js'
import { TaskCheckbox } from './TaskCheckbox.js'
import { nodeIconMark } from './NodeIcon.js'
import { useNodeIcon } from '../contexts/NodeIconsContext.js'
import { BlockTitleText } from './BlockTitleText.js'
import { PillWidget } from './PillWidget.js'
import { WebLinkOverlays, webLinkOverlaysOpen } from './WebLinkPillSlots.js'
import { untitledLabel } from '../lib/render-links.js'
import { CodeBlockTools } from './CodeBlockTools.js'
import { CLONE_WARNING_HOLD_MS } from '../lib/motion.js'
import { TagChip } from './TagChip.js'
import { ActionAutocomplete, FieldCandidateAutocomplete, MentionAutocomplete, SelectionMentionAutocomplete, TagAutocomplete } from './AutocompletePopups.js'
import { BlockReferenceBadge } from './BlockReferenceBadge.js'
import { FIELDS_KIND, now } from '@aleph/shared'
import { BindingRequiredWord } from './BindingRequiredWord.js'
import { entryKey } from '../hooks/useFieldNamePicker.js'
import { PropertySettingsRows } from './PropertySettingsRows.js'
import { TagSettingsRows } from './TagSettingsRows.js'
import { PortalView } from './PortalView.js'
import { BlockPropertiesSection } from './BlockPropertiesSection.js'
import { InverseRelationsSection } from './InverseRelationsSection.js'
import { seenPathFrom } from '../contexts/NavigationContext.js'
import { ReferencesSection } from './ReferencesSection.js'
import { InheritedFieldRows } from './InheritedFieldRows.js'
import { SearchSetupPanel } from './SearchSetupPanel.js'
import { GroupHead } from './GroupHead.js'
import { ChildEntries } from './outline-item/ChildEntries.js'
import { memo } from 'react'
import { useWritingMode } from '../contexts/WritingModeContext.js'
import { AttachmentLightbox } from './AttachmentLightbox.js'
import { samePlaces } from '../lib/keep-rows.js'
import { useRowShape } from './outline-item/useRowShape'
import { useRowStructure } from './outline-item/useRowStructure'
import { useRowEnter } from './outline-item/useRowEnter'
import { useRowGestures } from './outline-item/useRowGestures'
import { useRowEditor } from './outline-item/useRowEditor'
import { useRowContent } from './outline-item/useRowContent'
import { useRowPointer } from './outline-item/useRowPointer'
import { useRowMenu } from './outline-item/useRowMenu'
import { useRowChildren } from './outline-item/useRowChildren'
import { type OutlineItemProps, SEARCH_RESULT, runAddTagKeys } from './outline-item/row-shared'

// The row's one rendering primitive. Its hooks are in outline-item/, one per concern, in the order they run.
function OutlineItemRow(props: OutlineItemProps) {
  const {
    ancestorIds,
    asClonePill,
    belowSlotAppend,
    item,
    onDetachOverride,
    onHoist,
    parentBlockId,
    parentKind,
    propertyId,
    propertyValueId,
    rowExtrasAppend,
    rowGestures,
    tagContext,
  } = props
  const shape = useRowShape(props)
  const structure = useRowStructure(props, shape)
  const enter = useRowEnter(props, shape, structure)
  const gestures = useRowGestures(props, shape, structure, enter)
  const editor = useRowEditor(props, shape, structure, enter, gestures)
  const content = useRowContent(props, shape, structure, gestures, editor)
  const pointer = useRowPointer(props, { shape, structure, enter, gestures, editor, content })
  const menu = useRowMenu(props, shape, structure, gestures, content)
  const childRows = useRowChildren(props, shape, structure, OutlineItem)
  // The node's icon, read by id: the row renders again when its own icon changes, and for no other.
  const nodeIcon = useNodeIcon(props.item.block.id)
  const {
    atKeyRow,
    atLibraryTop,
    bulletTint,
    bulletTints,
    childTagContext,
    closeTagInput,
    codeHeader,
    decoration,
    divRef,
    editingFrom,
    effectiveCollapseKey,
    hasSettingsRows,
    isCodeKind,
    isLibraryEntry,
    isLiveTag,
    isPropertyDefinition,
    isQuoteKind,
    isTagBlock,
    languagePickerOpen,
    listDress,
    menuPill,
    navigateToTag,
    ownTint,
    pillSlotRef,
    readOnly,
    role,
    rowKey,
    selectionActionsRef,
    setEditingFrom,
    setLanguagePickerOpen,
    setTagInputInline,
    setTagInputOpen,
    setTagInputTargetIds,
    spellcheck,
    tagInputInline,
    tagInputOpen,
    tagInputTargetIds,
    tags,
    taskActions,
    taskState,
  } = shape

  const {
    bulletFold,
    children,
    closePortal,
    collapsed,
    ensureExpanded,
    fieldPicker,
    fieldPickerEnabled,
    filterHere,
    foldShows,
    hasChildren,
    hasInheritedFields,
    hasProperties,
    inheritedFields,
    isCalendarBlock,
    isInNonCollapsibleHost,
    isSearchKind,
    livePlaceCount,
    navigateToBlock,
    openWhatever,
    ownRows,
    portalLinkId,
    referencesOpen,
    searchPanel,
    searchRegionRef,
  } = structure

  const { handleDuplicate } = enter
  // Writing mode leaves a row's fields and references out (docs/plans/writing-mode.md); its tags stay.
  const writing = useWritingMode().on

  const { handleShiftTab, handleTab, listingOnly, onDeleteRow, onEnterRow, onMoveDownRow, onMoveUpRow, onPillShiftEnter, rowContextRef, tagDeleteDialog } =
    gestures

  const {
    applyTagAndAdd,
    applyTagInputResult,
    closeSelectionMention,
    codeLanguage,
    createAndMentionBlock,
    createAndSelectionMention,
    createTagFromQuery,
    giveCaretBackFromTagInput,
    handleBeforeInput,
    handleCopy,
    handleCut,
    handleFilePaste,
    handleKeyDownWithMention,
    handlePaste,
    ignoreMention,
    linkSelectionToAddress,
    mentionAnchor,
    mentionQuery,
    mentionResults,
    nameTaken,
    onSelectSelectionMention,
    pickMention,
    pickSlash,
    selectedMentionIndex,
    selectedSelectionMentionIndex,
    selectedSlashIndex,
    selectedTagIndex,
    selectionAddress,
    selectionMention,
    selectionMentionResults,
    selectionSearchQuery,
    setSelectedSelectionMentionIndex,
    setSelectionSearchQuery,
    slashAnchor,
    slashQuery,
    slashResults,
    tagAnchor,
    tagQuery,
    tagResults,
    unlinkSelectionMention,
  } = editor

  const {
    addPreviewsOnLeave,
    badgeCount,
    bulletGlyph,
    bulletTimesTitle,
    clearChipSelection,
    clickCloneChip,
    cloneChipOpen,
    detailsSlot,
    handleChipClipboard,
    handleChipKeyDown,
    handlePillDoubleClick,
    handlePillKeyDown,
    initialEditorHtml,
    inlineTagChips,
    inlineTags,
    isEditingPill,
    isPill,
    isVirtualPill,
    lightbox,
    liveBlockContent,
    noteSlot,
    onReifyOnTypeRow,
    onTextCellMouseDown,
    openNote,
    openTagInputOnPillTarget,
    pastedAt,
    pathSlot,
    pillModeActive,
    quoteTools,
    removeShownTag,
    renameChip,
    setLightbox,
    showCloneEditWarning,
    shownTags,
    soleLinkTint,
    underRowSlot,
    viewSlot,
    webPill,
  } = content

  const {
    handleBlur,
    handleDivMouseDown,
    handleFocusWithCloneWarning,
    handleInputWithCloneWarning,
    handleLinkHoist,
    handleRowClick,
    openElsewhere,
    openPillElsewhere,
  } = pointer

  const { handleRowContextMenu, hoistFromBullet, menuBase, menuBatch, menuMultiTagIds, movablePlacement, previewSwitchOf, switchPreviewOf } = menu

  const {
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
    afterRows,
    taskCountLabel,
    valuesArrive,
    valuesKeys,
  } = childRows

  // Calendar blocks render read only, labelled by the decoration's `contentLabel`:
  // a day as "Friday, 8 May", a year or a month as its content.
  if (isCalendarBlock) {
    const displayLabel = decoration.contentLabel ?? item.block.content
    const calendarNumbers = calendarListNumbers(item, children, structure, childDocument)
    return (
      <>
        <BlockRowShell
          blockId={item.block.id}
          placementId={item.placement?.id}
          collapseKey={effectiveCollapseKey}
          foldable={!openWhatever}
          foldShows={foldShows}
          holds={bulletFold.hasHiddenContent}
          propertyValueId={propertyValueId}
          propertyId={propertyId}
          libraryEntry={isLibraryEntry}
          atKey={atKeyRow}
          parentBlockId={parentBlockId}
          dndDisabled={!decoration.draggable}
          notTreePosition={!decoration.structural}
          task={taskState}
          text={item.block.content}
          calendar
          placeFixed={decoration.placeFixed === true}
          frame={decoration.frame === true}
          onRowContextMenu={handleRowContextMenu}
          layoutId={decoration.motion ? `row:${rowKey}` : undefined}
          bullet={
            <BlockBulletSmart
              blockId={item.block.id}
              title={bulletTimesTitle}
              ancestorIds={ancestorIds}
              {...bulletFold}
              glyph="dot"
              onHoist={onHoist}
              onOpenElsewhere={openElsewhere}
              tinted={tags.length > 0}
              templated={!!item.block.templateTag}
              tint={bulletTint}
              tints={bulletTints}
              collapseKey={effectiveCollapseKey}
              passive={isInNonCollapsibleHost}
            />
          }
          content={
            <>
              {props.numbered === true && <RowNumber placementId={item.placement?.id} />}
              <div className="block-editor-input calendar-label" data-task-count={taskCountLabel}>
                {displayLabel}
              </div>
            </>
          }
          note={noteSlot}
          collapsed={collapsed}
          below={
            hasChildren ? (
              <>
                <RowList rank={[RANK.children]} keys={childKeys} fill={fillChildren} />
                <NumberedRows
                  list={calendarNumbers}
                  rows={children.map((child, index) => ({
                    key: child.block.id,
                    placementId: child.placement.id,
                    row: (counts: boolean) => (
                      <OutlineItem
                        key={child.block.id}
                        item={child}
                        parentBlockId={item.block.id}
                        parentKind={item.block.kind}
                        tagContext={childTagContext}
                        parentPlacementId={item.placement?.id}
                        grandparentBlockId={parentBlockId}
                        siblings={children}
                        selfIndex={index}
                        ancestorIds={[...ancestorIds, item.block.id]}
                        onHoist={onHoist}
                        parentIsCalendarBlock
                        disableMorph={!decoration.motion}
                        numbered={counts}
                      />
                    ),
                  }))}
                />
                {showMore}
              </>
            ) : null
          }
        />
        <BlockMenu
          {...menuBase}
          movablePlacement={null}
          // A calendar day is generated from the calendar, so it is the one
          // row that cannot become a search node. Stated here, by name.
          kindFixed
        />
      </>
    )
  }

  // The tag input: boxed beside the tags when opened from the menu, inline
  // after the pill as `#query` when opened by typing `#` on a pill row.
  const tagInputField = (
    <BlockTagInput
      inline={tagInputInline}
      targetCount={tagInputTargetIds?.length}
      onApply={applyTagInputResult}
      onClose={(by) => {
        if (by === 'key') giveCaretBackFromTagInput()
        closeTagInput()
      }}
    />
  )

  // One child's row, under the children or under the setting it belongs
  // to: the same `OutlineItem` either way (rule §10). Its siblings are the
  // list as the file holds it, so what a gesture writes keeps its place
  // among them all; the row above it is the one drawn there.
  const drawChild = (
    child: BlockWithPlacement,
    index: number,
    prev: BlockWithPlacement | null | undefined,
    drawn?: BlockWithPlacement[],
    numbers = false,
  ): ReactNode => {
    // Cycle guard: a block already up the ancestor chain would
    // otherwise recurse forever. Render it with a per-occurrence
    // collapse key (cycle:…) that defaults to collapsed. The user
    // can click to drill in, one level at a time.
    const isCycle = child.block.id === item.block.id || ancestorIds.includes(child.block.id)
    const childCollapseKey = isCycle ? `cycle:${child.placement.id}` : undefined
    // Children of a search node share placement.ids with the same
    // blocks rendered elsewhere in the tree. Disable the morph for
    // the result rows so motion doesn't bridge them with their
    // canonical-position renderings (which would visually teleport
    // those rows into the search node when it expands).
    //
    // The same holds under any row that is itself off motion: a
    // value cell or a listing entry is a copy, so its subtree is too.
    // A date value is the day, and expanding it rendered the day's
    // rows a second time inside the properties table. Those copies
    // mounted last, motion made them the lead of each `row:` id, and
    // the real rows flew into the value cell and faded out, leaving
    // their space empty on every visit to the day.
    const childDisableMorph = !decoration.motion || isSearchKind
    const childRow = (
      <OutlineItem
        key={child.block.id}
        item={child}
        // A result is the node, shown by the query: its place in the
        // tree is elsewhere, so it takes no tree gesture here.
        decorationOverrides={isSearchKind ? SEARCH_RESULT : undefined}
        parentBlockId={item.block.id}
        parentKind={item.block.kind}
        tagContext={childTagContext}
        parentPlacementId={item.placement?.id}
        grandparentBlockId={parentBlockId}
        siblings={children}
        selfIndex={index}
        viewPrev={prev}
        drawnSiblings={drawn}
        ancestorIds={[...ancestorIds, item.block.id]}
        onHoist={onHoist}
        // A day's rows in the continuous calendar (VZ2) stay the day's.
        parentIsCalendarBlock={role.role === 'calendar'}
        collapseKey={childCollapseKey}
        disableMorph={childDisableMorph}
        numbered={numbers}
      />
    )
    // A tag's Template drawn from no block reads read-only, and is
    // no row to select: only its + row acts.
    return isDrawnTemplate(child.block.id) ? (
      <ReadOnlyRows key={child.block.id}>
        <HiddenRows>{childRow}</HiddenRows>
      </ReadOnlyRows>
    ) : (
      childRow
    )
  }
  const valuesRows =
    valuesKeys.length === 0
      ? undefined
      : {
          keys: valuesKeys,
          rows: ownRows.values.map((child, at) => drawChild(child, children.indexOf(child), ownRows.values[at - 1] ?? null, ownRows.values)),
          arrives: valuesArrive,
        }

  const row = (
    <ListFilterContext.Provider value={filterHere}>
      <BlockRowShell
        {...(isSearchKind ? { itemRef: searchRegionRef } : {})}
        blockId={item.block.id}
        placementId={item.placement?.id}
        collapseKey={effectiveCollapseKey}
        propertyValueId={propertyValueId}
        propertyId={propertyId}
        libraryEntry={isLibraryEntry}
        atKey={atKeyRow}
        parentBlockId={parentBlockId}
        dndDisabled={!decoration.draggable}
        notTreePosition={!decoration.structural}
        placeFixed={decoration.placeFixed === true}
        frame={decoration.frame === true}
        task={taskState}
        text={item.block.content}
        // A day heading (VZ2) is the day, in the main render for its slots.
        calendar={isCalendarBlock || decoration.dayHeading === true}
        stayOpen={decoration.dayHeading === true}
        foldable={!openWhatever && listDress === null}
        foldShows={foldShows}
        holds={bulletFold.hasHiddenContent}
        pillMode={isPill || isVirtualPill}
        {...(itemClass !== undefined ? { itemClassName: itemClass } : {})}
        onItemClick={openFromCard(listDress, hoistFromBullet, item.block.id, ancestorIds)}
        {...((isPill && isEditingPill) ||
        isVirtualPill ||
        taskState !== null ||
        isCodeKind ||
        isQuoteKind ||
        decoration.header === true ||
        decoration.dayHeading === true
          ? {
              rowClassName: [
                decoration.header === true ? 'is-group-header' : null,
                decoration.dayHeading === true ? 'is-day-heading' : null,
                isPill && isEditingPill ? 'is-pill-editing' : null,
                isVirtualPill ? 'is-virtual-pill' : null,
                taskState !== null ? 'has-task' : null,
                taskState === 'done' ? 'is-task-done' : null,
                isCodeKind ? 'is-code-block' : null,
                isQuoteKind ? 'is-quote-block' : null,
              ]
                .filter(Boolean)
                .join(' '),
            }
          : {})}
        onRowContextMenu={handleRowContextMenu}
        onRowClick={handleRowClick}
        layoutId={decoration.motion ? `row:${rowKey}` : undefined}
        bullet={
          <BlockBulletSmart
            blockId={item.block.id}
            title={bulletTimesTitle}
            ancestorIds={ancestorIds}
            {...bulletFold}
            glyph={bulletGlyph}
            onHoist={hoistFromBullet}
            onOpenElsewhere={openElsewhere}
            tinted={tags.length > 0 || isLiveTag || decoration.bulletTint !== undefined}
            templated={!!item.block.templateTag}
            tint={bulletTint}
            tints={bulletTints}
            collapseKey={effectiveCollapseKey}
            passive={isInNonCollapsibleHost}
          />
        }
        content={
          <>
            {props.numbered === true && <RowNumber placementId={item.placement?.id} />}
            {/* A task's box (O8) and the node's icon (docs/plans/page-icons-and-covers.md), each mounted only when the row has one. */}
            {taskState !== null && <TaskCheckbox blockId={item.block.id} state={taskState} onToggle={taskActions.click} />}
            {nodeIconMark(nodeIcon, 'node-icon--row')}
            <BlockTitleText
              morphKey={decoration.motion ? `row:${rowKey}` : null}
              {...content.cellProps}
              taskCount={taskCountLabel}
              onMouseDown={onTextCellMouseDown}
              tint={isPill ? ownTint : isVirtualPill ? soleLinkTint : undefined}
            >
              {decoration.contentCell !== null ? (
                // A typed cell — a date picker, a number field. The hidden
                // editable beside it is load-bearing, not vestigial:
                // `useBlockEditor` owns this block's content, its autosave and
                // its blur write-back, and `divRef` is how it reaches the DOM.
                // A typed editor writes through the same service; it does not
                // get a second data path.
                <>
                  {decoration.contentCell}
                  {/* A sidebar row's carries no id: the window finds a block's
                  editor by it (an undo's text and caret), and the sidebar,
                  always on screen and first, would answer for the page. */}
                  <div ref={divRef} data-block-id={decoration.sidebar === true ? undefined : item.block.id} style={{ display: 'none' }} />
                </>
              ) : isPill && !isEditingPill ? (
                asClonePill ? (
                  // Read-only-at-rest clone pill: single-key typing
                  // (reify-on-type) and Enter-sibling/indent are
                  // suppressed so the rendering can't be mutated by
                  // accident. Double-click still drops into canonical
                  // edit mode — same gesture as every other clone in
                  // the app — so the property def's name remains
                  // editable from its property-table renderings. Detach
                  // removes the rendering via the host's override.
                  <PillWidget
                    content={liveBlockContent}
                    blockId={item.block.id}
                    onEditCanonical={handlePillDoubleClick}
                    onDetach={onDetachOverride ?? onDeleteRow}
                    onNextCell={rowGestures?.onNextCell}
                    onLinkMouseDown={handleLinkHoist}
                    onOpenElsewhere={openPillElsewhere}
                    tint={ownTint}
                    onChipClick={clickCloneChip}
                    onChipRename={renameChip}
                    chipOpen={cloneChipOpen}
                    row
                  />
                ) : (
                  // Keyed so React never recycles the editor div into this one.
                  <div key="pill-slot" ref={pillSlotRef} className={tagInputOpen && tagInputInline ? 'pill-with-tag-query' : 'pill-row-slot'}>
                    <PillWidget
                      content={liveBlockContent}
                      blockId={item.block.id}
                      onAddText={(char: string, side: 'left' | 'right') => {
                        // A space typed first is the one the first letter brings
                        // with it anyway (\`reifiedPillContent\`): taken as the
                        // row's first character it went in with that one, and
                        // both were lost (TASKS.md, Outliner, 2026-10-18).
                        if (char.trim() === '') return
                        if (char === '#') openTagInputOnPillTarget()
                        else void onReifyOnTypeRow(char, side)
                      }}
                      onEditCanonical={handlePillDoubleClick}
                      onDetach={onDeleteRow}
                      onEnterSibling={(side) => (side === 'left' ? onEnterRow('', liveBlockContent) : onEnterRow(liveBlockContent, ''))}
                      onIndent={(outdent) => (outdent ? handleShiftTab() : handleTab())}
                      onPrevCell={rowGestures?.onPrevCell}
                      onMove={(direction) => (direction === 'up' ? onMoveUpRow() : onMoveDownRow())}
                      onAltEnter={openNote}
                      onShiftEnter={onPillShiftEnter}
                      onToggleTask={taskActions.cmdEnter}
                      onLinkMouseDown={handleLinkHoist}
                      onOpenElsewhere={openPillElsewhere}
                      tint={ownTint}
                      onChipClick={clickCloneChip}
                      onChipRename={renameChip}
                      chipOpen={cloneChipOpen}
                      after={quoteTools ?? undefined}
                      row
                      yieldsBlank={listDress === 'card'}
                      onPress={rowGestures?.onPillPress}
                      onKeyDownFirst={rowGestures?.onPillKeyDown}
                    />
                    {tagInputOpen && tagInputInline && tagInputField}
                  </div>
                )
              ) : (
                <div
                  ref={divRef}
                  data-block-id={item.block.id}
                  className="block-editor-input"
                  data-placeholder={untitledLabel(item.block.kind)}
                  data-code={isCodeKind ? '' : undefined}
                  contentEditable={!readOnly}
                  suppressContentEditableWarning
                  spellCheck={spellcheck && !isCodeKind}
                  autoCorrect="off"
                  autoCapitalize="off"
                  onKeyDown={(e) => {
                    if (runAddTagKeys(e)) return
                    if (!pillModeActive && handleChipKeyDown(e)) return
                    ;(pillModeActive ? handlePillKeyDown : handleKeyDownWithMention)(e)
                  }}
                  onBeforeInput={handleBeforeInput}
                  onInput={handleInputWithCloneWarning}
                  onFocus={() => {
                    setEditingFrom(liveBlockContent)
                    handleFocusWithCloneWarning()
                  }}
                  onBlur={() => {
                    addPreviewsOnLeave(editingFrom)
                    setEditingFrom(null)
                    clearChipSelection()
                    void handleBlur()
                  }}
                  onMouseDown={handleDivMouseDown}
                  onDoubleClick={(e) => {
                    const chip = e.target instanceof Element ? e.target.closest<HTMLElement>('.file-chip[data-file-path]') : null
                    if (chip) {
                      renameChip(chip)
                      return
                    }
                    // A web link's double press opened Edit link on its mousedown.
                    if (e.target instanceof Element && e.target.closest('.web-link, .auto-link') !== null) return
                    handlePillDoubleClick()
                  }}
                  onCopy={(e) => {
                    if (!handleChipClipboard(e)) handleCopy(e)
                  }}
                  onCut={(e) => {
                    if (!handleChipClipboard(e)) handleCut(e)
                  }}
                  onPaste={(e) => {
                    // A link pasted amid the text opens its card (above).
                    pastedAt.current = now()
                    // Files land as attachments on every surface; a gesture's
                    // own paste (a value cell's single line) takes the rest.
                    if (handleFilePaste(e)) return
                    ;(rowGestures?.onPaste ?? handlePaste)(e)
                  }}
                  // Seed the editable's DOM during render so text + pills paint
                  // in the first frame. useBlockEditor's mount effect skips its
                  // own write when the DOM is already populated.
                  dangerouslySetInnerHTML={initialEditorHtml}
                />
              )}
              {content.formulaCell}
              {inlineTags && inlineTagChips}
              {isCodeKind && decoration.contentCell === null && (
                <CodeBlockTools
                  blockId={item.block.id}
                  header={codeHeader}
                  language={codeLanguage}
                  editorRef={divRef}
                  pickerOpen={languagePickerOpen}
                  onPickerOpenChange={setLanguagePickerOpen}
                />
              )}
            </BlockTitleText>
          </>
        }
        note={underRowSlot}
        above={pathSlot}
        rowExtras={
          <>
            {decoration.editors && decoration.trailingChips.length > 0 && <div className="block-decoration-chips">{decoration.trailingChips}</div>}
            {showCloneEditWarning && livePlaceCount > 1 && (
              <div className="clone-edit-warning" style={{ '--clone-warning-hold': `${CLONE_WARNING_HOLD_MS}ms` } as CSSProperties} aria-hidden>
                Editing in {livePlaceCount.toLocaleString('en')} places
              </div>
            )}
            {/* The sidebar shows a row's name alone, its bullet in its
              tags' colour (your answer, 2026-11-16). */}
            {shownTags.length > 0 && !inlineTags && decoration.sidebar !== true && (
              <div className="block-tags">
                {shownTags.map((tag) => (
                  <TagChip
                    key={tag}
                    tag={tag}
                    onOpen={() => navigateToTag(tag)}
                    onRemove={() => {
                      void removeShownTag(tag)
                    }}
                  />
                ))}
                {detailsSlot}
              </div>
            )}
            {tagInputOpen && !tagInputInline && tagInputField}
            {tagQuery !== null && (
              <TagAutocomplete
                results={tagResults}
                selectedIndex={selectedTagIndex}
                query={tagQuery}
                onSelect={applyTagAndAdd}
                onCreate={createTagFromQuery}
                anchorOffset={tagAnchor}
              />
            )}
            {slashQuery !== null && slashResults.length > 0 && (
              <ActionAutocomplete results={slashResults} selectedIndex={selectedSlashIndex} onPick={pickSlash} anchorOffset={slashAnchor} />
            )}
            {mentionQuery !== null && (
              <MentionAutocomplete
                results={mentionResults}
                selectedIndex={selectedMentionIndex}
                query={mentionQuery}
                onPick={(row) => {
                  void pickMention(row)
                }}
                onCreateBlock={createAndMentionBlock}
                onIgnore={ignoreMention}
                anchorOffset={mentionAnchor}
              />
            )}
            {selectionMention !== null && (
              <SelectionMentionAutocomplete
                label={selectionMention.label}
                address={selectionAddress}
                linkedHref={selectionMention.href ?? null}
                onLinkAddress={linkSelectionToAddress}
                onRemoveLink={unlinkSelectionMention}
                searchQuery={selectionSearchQuery}
                setSearchQuery={setSelectionSearchQuery}
                results={selectionMentionResults}
                selectedIndex={selectedSelectionMentionIndex}
                setSelectedIndex={setSelectedSelectionMentionIndex}
                onSelect={onSelectSelectionMention}
                onCreate={createAndSelectionMention}
                onClose={closeSelectionMention}
              />
            )}
            {decoration.referenceCount && badgeCount > 1 && item.placement && (
              <BlockReferenceBadge placementId={item.placement.id} blockId={item.block.id} referenceCount={badgeCount} />
            )}
            {(shownTags.length === 0 || inlineTags) && detailsSlot}
            {nameTaken !== null && (
              // The name is kept in the editor, unsaved, so the user can
              // change it; this says why it did not stick.
              <span className="chip chip--warning" role="status">
                {nameTaken === 'tag' ? 'Another tag has this name' : 'Another property has this name'}
              </span>
            )}
            {parentKind === FIELDS_KIND && tagContext && role.role === 'property-definition' && (
              // A binding inside a tag's `Fields` container carries the one
              // thing the definition itself cannot: whether this tag requires
              // it. A word, in the row, never a glyph on the right.
              <BindingRequiredWord tag={tagContext} propertyId={item.block.id} />
            )}
            {typeof rowExtrasAppend === 'function' ? rowExtrasAppend(rowContextRef.current) : rowExtrasAppend}
            {fieldPickerEnabled && fieldPicker.isOpen(rowContextRef.current) && (
              <FieldCandidateAutocomplete
                entries={fieldPicker.entries}
                query={fieldPicker.query}
                selected={(() => {
                  const entry = fieldPicker.selectable[fieldPicker.selectedIndex]
                  return entry === undefined ? null : entryKey(entry)
                })()}
                tag={tagContext ?? ''}
                onPick={fieldPicker.pick}
              />
            )}
          </>
        }
        // Portal view (or any caller appending an extra slot) forces the row
        // to render its `below` slot even when there's nothing else under it
        // (no children, no properties). Without this, a portal opened on a
        // leaf row would be invisible — the shell hides `below` while
        // collapsed, and leaf rows default to collapsed.
        collapsed={portalLinkId !== null || referencesOpen || belowSlotAppend != null ? false : collapsed}
        // Async-resizing inner content (a portal's target, the references panel's fetch) skips the
        // height entrance, which locked at the loading height and then snapped.
        asyncBelow={portalLinkId !== null || referencesOpen || inDocument}
        belowWaiting={structure.belowLoading}
        below={
          portalLinkId !== null ||
          referencesOpen ||
          hasProperties ||
          hasChildren ||
          hasInheritedFields ||
          searchPanel ||
          hasSettingsRows ||
          afterRows !== null ||
          belowSlotAppend != null ? (
            <NoLayouts>
              {hasSettingsRows &&
                !collapsed &&
                (isPropertyDefinition ? (
                  <PropertySettingsRows propertyId={item.block.id} valuesRows={valuesRows} />
                ) : (
                  <TagSettingsRows tagId={item.block.id} textRows={valuesRows} />
                ))}
              {portalLinkId !== null && (
                <PortalView
                  hostPlacementId={rowKey}
                  linkId={portalLinkId}
                  hostAncestorIds={[...ancestorIds, item.block.id]}
                  onHoist={onHoist}
                  onClose={() => closePortal(rowKey)}
                />
              )}
              {hasProperties && !collapsed && !writing && (
                <BlockPropertiesSection
                  blockId={item.block.id}
                  placementId={item.placement?.id}
                  onHoist={onHoist}
                  ancestorIds={[...ancestorIds, item.block.id]}
                />
              )}
              {!writing && !isSearchKind && (referencesOpen || (!collapsed && decoration.belowSlots.includes('references'))) && (
                // What points at the row's node, by name, under its Properties; the badge counts it, so the open panel shows it.
                <InverseRelationsSection
                  blockId={item.block.id}
                  onHoist={onHoist}
                  onNavigateAbsolute={(targetId, fullPath) => navigateToBlock(targetId, fullPath, seenPathFrom(fullPath), 'reference')}
                />
              )}
              {referencesOpen && !writing && (
                <ReferencesSection
                  blockId={item.block.id}
                  currentParentId={parentBlockId || null}
                  onHoist={onHoist}
                  onNavigateAbsolute={(targetId, fullPath) => navigateToBlock(targetId, fullPath, seenPathFrom(fullPath), 'reference')}
                />
              )}
              {hasInheritedFields && !collapsed && !writing && (
                // The fields the tag inherits (T7), before its own.
                <InheritedFieldRows fields={inheritedFields} ancestorIds={[...ancestorIds, item.block.id]} onHoist={onHoist} />
              )}
              {searchPanel && (
                // What the results are, then how they show (the view's line),
                // then the results: under the node's own Properties.
                <SearchSetupPanel blockId={item.block.id} placementId={item.placement?.id} />
              )}
              {viewSlot}
              <RowList rank={[RANK.children]} keys={childKeys} fill={fillChildren} />
              {hasChildren && !collapsed && (
                <LaidOutChildren nodeId={item.block.id} document={childDocument} layout={childListLayout} tabs={tabs}>
                  <ChildEntries
                    entries={entries}
                    children={children}
                    listedChildren={listedChildren}
                    firstRun={firstRun}
                    showMore={showMore}
                    numbers={childNumbers}
                    drawGroup={(group) => (
                      <GroupHead group={group} parentBlockId={item.block.id} ancestorIds={[...ancestorIds, item.block.id]} onHoist={onHoist} />
                    )}
                    drawChild={drawChild}
                  />
                  {firstRun === null && showMore}
                </LaidOutChildren>
              )}
              {afterRows}
              {belowSlotAppend}
            </NoLayouts>
          ) : null
        }
      />
      {tagDeleteDialog}
      {lightbox !== null && (
        <AttachmentLightbox
          path={lightbox.path}
          label={lightbox.label}
          hostId={lightbox.hostId}
          place={lightbox.place}
          passage={lightbox.passage}
          // A clipping under this row shows at once, as a child made by
          // Shift+Enter does; under an ancestor, that row is open already.
          onClipped={lightbox.hostId === item.block.id ? () => ensureExpanded(effectiveCollapseKey) : undefined}
          onClose={() => setLightbox(null)}
        />
      )}
      {webLinkOverlaysOpen(webPill) && <WebLinkOverlays pill={webPill} preview={{ of: previewSwitchOf, switchOf: switchPreviewOf }} />}
      <BlockMenu
        {...menuBase}
        movablePlacement={movablePlacement}
        onAddTag={() => {
          setTagInputInline(false)
          setTagInputOpen(true)
          setTagInputTargetIds(menuMultiTagIds)
        }}
        addTagMultiCount={menuMultiTagIds?.length}
        batch={
          menuBatch
            ? {
                blockIds: menuBatch,
                moveTo: (destinationId) => selectionActionsRef.current?.moveSelectedTo(destinationId) ?? Promise.resolve(),
                delete: () => {
                  void selectionActionsRef.current?.deleteSelected()
                },
                duplicate: () => {
                  void selectionActionsRef.current?.duplicateSelected()
                },
              }
            : null
        }
        // Duplicate where Cmd+D works: a row of the tree, not schema, not a calendar label.
        onDuplicate={
          atLibraryTop || listingOnly || !decoration.structural || isTagBlock || isPropertyDefinition || isCalendarBlock
            ? undefined
            : () => {
                const end = (divRef.current?.textContent ?? '').length
                void handleDuplicate(end)
              }
        }
        pill={menuPill}
      />
    </ListFilterContext.Provider>
  )
  // A day's rows take the Template rows it draws from no block (docs/plans/calendar-tags.md, part 3).
  return structure.drawsOwn ? <DrawnRowsProvider value={structure.drawnRows}>{row}</DrawnRowsProvider> : row
}

// --- the row, memoized ----------------------------------------------------------
//
// A list fetched again after an edit hands every row new props, and a row
// rendered again costs about 40 µs: 209 ms for a 5,000-row page at every
// save of the row being typed in (VZ1, stage 1, docs/plans/virtualization.md).
// A row whose props are as they were renders nothing again. `item` and
// `viewPrev` are told apart by identity (`useChildren` keeps an unchanged
// row's object, `lib/keep-rows.ts`); `siblings` by what the row reads of
// them, each one's block, placement and position, so the row above being
// typed in changes nothing here; `ancestorIds` by its ids; the decoration
// overrides by their values, since a surface writes them anew each render.

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((s, i) => s === b[i]))
}

function sameShallow(a: object | undefined, b: object | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k])
}

function sameRowProps(prev: OutlineItemProps, next: OutlineItemProps): boolean {
  const keys = Object.keys(next) as Array<keyof OutlineItemProps>
  if (keys.length !== Object.keys(prev).length) return false
  for (const key of keys) {
    switch (key) {
      case 'siblings':
        if (!samePlaces(prev.siblings, next.siblings)) return false
        break
      case 'ancestorIds':
        if (!sameStrings(prev.ancestorIds, next.ancestorIds)) return false
        break
      case 'decorationOverrides':
        if (!sameShallow(prev.decorationOverrides, next.decorationOverrides)) return false
        break
      default:
        if (prev[key] !== next[key]) return false
    }
  }
  return true
}

export const OutlineItem = memo(OutlineItemRow, sameRowProps)
