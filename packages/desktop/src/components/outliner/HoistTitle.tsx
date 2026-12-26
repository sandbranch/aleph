import React, { Fragment, useCallback, useRef, useState } from 'react'
import { useRowList, useRowStop } from '../../contexts/RowsModelContext.js'
import { RANK } from '../../lib/visible-rows.js'
import { motion } from 'motion/react'
import { FORMULA_KIND, isSchemaContainerKind, noterPage, QUOTE_KIND, dateBlockLabel, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, takesLookFacts } from '@aleph/shared'
import { tween } from '../../lib/motion.js'
import { fieldChipKeyDown } from '../../lib/formula-field-edit.js'
import { fieldChipOpenKeyDown } from '../../lib/formula-field-open.js'
import { morphOrigin } from '../../lib/hoist-morph.js'
import { useBlock } from '../../hooks/useBlock.js'
import { useWritingMode } from '../../contexts/WritingModeContext.js'
import { useBlockDecoration } from '../../hooks/useBlockDecoration.js'
import { useDataVersion } from '../../contexts/DataVersion.js'
import { useHistoryInView } from '../../contexts/HistoryContext.js'
import { useAutoLinkClick } from '../../hooks/useAutoLinkClick.js'
import { useTitleChips } from '../../hooks/useTitleChips.js'
import { KeepPagePanel, WebLinkOverlays, webLinkOverlaysOpen } from '../WebLinkPillSlots.js'
import { soleWebLink } from '../WebEmbed.js'
import { useLinkClickHoist } from '../../hooks/useLinkClickHoist.js'
import { useNavigationContext } from '../../contexts/NavigationContext.js'
import { useIsTagBlock } from '../../hooks/useTagColors.js'
import { BlockTitleText } from '../BlockTitleText.js'
import { BlockNote } from '../BlockNote.js'
import { OtherNamesEditor } from '../OtherNamesEditor.js'
import { TaskCheckbox } from '../TaskCheckbox.js'
import { TagChip } from '../TagChip.js'
import { pasteLines, startsRow } from '../../lib/paste-lines.js'
import { useNoteSlot } from '../../hooks/useBlockNote.js'
import { useAddFirstChild } from '../../hooks/useAddFirstChild.js'
import { useAttachFiles } from '../../hooks/useAttachFiles.js'
import { PageViewButton } from '../PageViewButton.js'
import { AddIconButton, TitleIcon } from './TitleIcon.js'
import { AddCoverButton } from './PageCover.js'
import { usePageViewOptions } from '../../contexts/PageViewOptions.js'
import { getCursorOffset, linkifyAfterInput, selectAllContents, setCursorAtEnd } from '../../lib/editor-dom.js'
import { ringRowBell } from '../../lib/row-bell.js'
import { useTags } from '../../hooks/useTags.js'
import { useRequiredFieldPrompt } from '../../hooks/useRequiredFieldPrompt.js'
import { TagAutocomplete } from '../AutocompletePopups.js'
import { BlockMenu } from '../BlockMenu.js'
import { BlockTagInput } from '../BlockTagInput.js'
import { CodeBlockTools } from '../CodeBlockTools.js'
import { FileNodeBody, FileNodeTitle } from '../FileNodePage.js'
import { QuoteBlockTools } from '../QuoteBlockTools.js'
import { AttachmentLightbox } from '../AttachmentLightbox.js'
import { parseSoleFileLink, untitledLabel } from '../../lib/render-links.js'
import { useCodeBlock } from '../../hooks/useCodeBlock.js'
import { useSpellcheck } from '../../lib/spellcheck.js'
import { useTitleTagMenu } from '../../hooks/useTitleTagMenu.js'
import { useTitleEditor } from '../../hooks/useTitleEditor.js'
import { useTitleKeys } from '../../hooks/useTitleKeys.js'
import { useTitleRowMenu } from '../../hooks/useTitleRowMenu.js'
import { useWrapEntries } from '../../hooks/useWrapRows.js'
import { TitleSettingsRows, TitleTagSettingsRows } from './TitleSettingsRows.js'
import { useRowBuilt } from '../outline-item/useRowBuilt.js'
import { useRowFormula } from '../outline-item/useRowFormula.js'
import type { OnHoist } from './types.js'

// A forwardRef, so `AnimatePresence mode="popLayout"` can reach the outgoing
// title and lift it out of the flow: with a plain function component the ref
// was dropped, the outgoing title kept its space for its whole exit, and the
// incoming one sat a line lower, then jumped.
export const HoistTitle = React.forwardRef(function HoistTitle(
  {
    blockId,
    ancestorIds,
    onHoist,
    onDeleted,
    onRelocated,
  }: {
    blockId: string
    // Hoist-stack ancestors of this block, root → parent order. Used to
    // compute the block's role for trailing-chip decoration (e.g. a
    // hoisted property def gets the TypeChip + MultiFlag here, matching
    // how it appears as a row in the Properties anchor outline).
    ancestorIds: string[]
    onHoist: OnHoist
    // The title's block was deleted from its menu: leave for the parent view.
    onDeleted: () => void
    // The title's block was moved from its menu: its breadcrumbs changed.
    onRelocated: (destinationId: string) => void
  },
  forwardedRef: React.ForwardedRef<HTMLDivElement>,
) {
  const { block } = useBlock(blockId)
  const spellcheck = useSpellcheck()
  // A file node (an image row, a file row) titles its page with the file's name.
  const fileTitle = block && (block.kind ?? null) === null ? parseSoleFileLink(block.content) : null
  // A Date value's own block (DT1) titles its page as the cell shows it.
  const dateTitle = block && (block.kind ?? null) === null ? dateBlockLabel(block.content) : null
  const ref = useRef<HTMLDivElement>(null)
  // The row above the first one, in the visible-rows model: a stop the
  // arrows reach, and no row (`lib/visible-rows.ts`).
  useRowStop('stop:title', ref)
  useRowList([RANK.title], ['stop:title'])
  const { bump } = useDataVersion()

  // Decoration for the hoisted block — surfaces trailing chips (e.g.
  // TypeChip + MultiFlag for a hoisted property def) in the title row,
  // matching how the same block presents as an OutlineItem elsewhere.
  // Synthetic placement: parentId derived from the hoist stack so role
  // detection (property-definition / calendar-day / anchor) matches
  // the canonical placement's behavior.
  const syntheticPlacement = ancestorIds.length > 0 ? { parentId: ancestorIds[ancestorIds.length - 1] ?? null } : { parentId: null }
  const { role, decoration } = useBlockDecoration({
    block: block ?? { id: blockId, kind: null, content: '' },
    placement: syntheticPlacement,
    ancestorIds,
  })

  const { tags, addTag, removeTag } = useTags(blockId)
  const writing = useWritingMode().on
  const { navigateToTag } = useNavigationContext()
  // A tag that leaves a required field empty sends the caret to the field in
  // the Properties under the title (Stage 6). A search node has none.
  const { promptAfterTag } = useRequiredFieldPrompt()
  const promptRequired = useCallback(
    (tag: string | null) => {
      if (tag === null || block?.kind === 'search') return
      void promptAfterTag(blockId, tag, { collapseKey: null, placementId: undefined })
    },
    [promptAfterTag, blockId, block?.kind],
  )

  // The block's note (O6), under the title: the same component and the same
  // rules as a row's.
  const note = block?.note ?? ''
  const noteSlot = useNoteSlot(note, true)
  const openNote = noteSlot.openNote
  const addFirstChild = useAddFirstChild(blockId)
  // "Attach file…" in the title's menu, as in the row's (`useAttachFiles`).
  const attachFiles = useAttachFiles(ref, blockId, block?.content ?? '')
  // Cmd+Enter on the title (O8), set once the row under the parent is known.
  const taskCmdEnterRef = useRef<() => void>(() => {})
  // "[] " or "TODO " typed first in the title makes a task, as on a row;
  // null while the block can't become one here.
  const taskPrefixRef = useRef<(() => void) | null>(null)

  const tagMenu = useTitleTagMenu()
  const { tagQuery, tagResults, selectedTagIndex } = tagMenu

  // A tag's page: its title is the tag's name, shown with spaces
  // (`displayTagName`) and stored in the Org form when the title is left
  // (`commitTagName`), as in the Tags outline.
  const isTagTitle = ancestorIds[ancestorIds.length - 1] === TAGS_BLOCK_ID
  // The block is a named, live tag, whatever the hoist stack says; what
  // gives the title its Colour row (docs/plans/tag-colours.md).
  const isTagBlock = useIsTagBlock(blockId)
  // The node's other names, the "Also" line under the title, and its editor
  // (docs/plans/other-names.md).
  const otherNames = block?.aliases ?? []
  const alsoRef = useRef<HTMLButtonElement>(null)
  const [namesOpen, setNamesOpen] = useState(false)
  // A hoisted code block (C3) shows its code, coloured and read-only: it is
  // edited as its row, where Enter, Tab and the rest are the code's.
  const isCode = block?.kind === 'code'
  // A clipping's page (MD2b): the arrow to its place in the PDF takes the
  // title's top-right corner, as a code block's tools take it (TASKS.md,
  // 2026-10-18), and opens the viewer there with its passage.
  const clipping = block?.kind === QUOTE_KIND && noterPage(block.clipPlace) !== null
  const [clipPdf, setClipPdf] = useState<{ path: string; label: string; hostId: string } | null>(null)
  const codeLanguage = useCodeBlock(ref, isCode, block?.codeHeader ?? null, block?.content ?? '')
  // A tag, a field's definition and the containers under them list in the
  // schema's order: no View button, no "View…" (2026-10-11).
  const viewOptions = usePageViewOptions()
  const takesView = !isTagBlock && role.role !== 'property-definition' && !isSchemaContainerKind(block?.kind)
  // An icon (docs/plans/page-icons-and-covers.md): none on a tag, a field, a Calendar node, an image or a video.
  const takesIcon = takesLookFacts({ id: blockId, tag: isTagBlock, definition: role.role === 'property-definition', file: fileTitle?.path ?? null })
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false)

  const { formatStep, handleInput, handleFocus, handleBlur, applyTagAndAdd, createTagFromQuery, onInlineFormulaKeyDown } = useTitleEditor({
    ref,
    blockId,
    block,
    isTagTitle,
    tagMenu,
    taskPrefixRef,
    addTag,
    promptRequired,
  })

  const handleKeyDown = useTitleKeys({
    ref,
    isTagTitle,
    formatStep,
    taskCmdEnterRef,
    openNote,
    addFirstChild,
    isTagBlock,
    blockKind: block?.kind,
    role: role.role,
    menuKey: tagMenu.menuKey,
    applyTagAndAdd,
    createTagFromQuery,
  })

  const handleMouseDown = useLinkClickHoist(
    useCallback(
      (id: string) => {
        onHoist(id, [])
      },
      [onHoist],
    ),
  )
  // Cmd+click on a web link in the title opens it in the browser, as it does
  // in a row (`useAutoLinkClick`).
  const handleAutoLinkClick = useAutoLinkClick()
  // A plain press on a web link or a file's chip selects it, as in a row
  // (`useTitleChips`, backlog #75 and #1794). A title has no place under it for
  // a page or an image, so an image opens large over the window.
  const chips = useTitleChips({ divRef: ref, blockId, readOnly: isCode })
  const webPill = chips.pill

  const {
    parentId,
    row,
    rowsClipboard,
    hasMenu,
    wrapperRef,
    setWrapper,
    menuPos,
    menuPill,
    linkItems,
    tagInputOpen,
    setTagInputOpen,
    closeMenu,
    closeTagInput,
    giveCaretBackFromTagInput,
    tagDeleteDialog,
    taskable,
    taskState,
    taskActions,
    taskCount,
    handleContextMenu,
    handleDelete,
  } = useTitleRowMenu({
    ref,
    blockId,
    block,
    ancestorIds,
    forwardedRef,
    takesTask: decoration.task,
    onDeleted,
    webPill,
    soleLink: isCode ? null : soleWebLink(block?.content ?? ''),
    taskCmdEnterRef,
    taskPrefixRef,
  })
  const taskCountShown = taskCount.total > 0 ? `${taskCount.done}/${taskCount.total}` : undefined
  // A built row's page (backlog #31, D11): its editor holds the typed text, drawn as the row draws it (`useRowBuilt`).
  const [titleEditing, setTitleEditing] = useState(false)
  // A formula's page (FX2 2.6, backlog #1493): its name and value at rest, its formula while edited, as its row (`useRowFormula`).
  const isFormula = (block?.kind ?? null) === FORMULA_KIND
  const formula = useRowFormula({
    item: { block: { id: blockId } },
    isFormula,
    editing: titleEditing,
    readOnly: isCode || !decoration.editors,
    content: block?.content ?? '',
    divRef: ref,
    assist: null,
  })
  const builtTitle = useRowBuilt({
    block: block ?? { content: '' },
    editing: titleEditing,
    readOnly: isCode || !decoration.editors,
    divRef: ref,
    className: 'hoist-title-rest',
    taskCount: taskCountShown,
    after: formula.cell,
  })
  // Where the page's icon and cover are the user's to add and change.
  // A past version in view takes no change to its icon or cover (#1904).
  const inPast = useHistoryInView()
  const coverable = hasMenu && !isCode && takesIcon && decoration.editors && !inPast
  // Where the row offers Duplicate and Unwrap: not on a
  // Library entry, a tag, a definition or a calendar label.
  const copyable =
    row !== null && parentId !== LIBRARY_BLOCK_ID && parentId !== TAGS_BLOCK_ID && role.role !== 'calendar' && role.role !== 'property-definition'
  // The row's Unwrap, on the row the title stands for: the block is gone, and
  // the page goes to its parent, as after Delete, where its rows now stand. The
  // title's menu has no Put under a new row (backlog #1577, the user's answer
  // of 2026-12-12: a page has no use for it).
  const { onUnwrap } = useWrapEntries({
    row: copyable && parentId !== null ? { placementId: row.placement.id, blockId, parentId } : null,
    selection: null,
    hasRows: (row?.facts?.children ?? 0) > 0,
    places: row?.facts?.places ?? 0,
    tags: tags.length,
    bellFrom: () => wrapperRef.current,
    onUnwrapped: onDeleted,
  })
  // A title a hoist brought (lib/hoist-morph.ts) flies in from its row
  // (`BlockTitleText`), so it shows from the first frame, with no fade.
  const [flying] = useState(() => morphOrigin(`title:${blockId}`) !== null)

  return (
    <motion.div
      ref={setWrapper}
      className="hoist-title-wrapper"
      // An image dropped on the title sets the page's cover (`useFileDrop`).
      data-cover-drop={coverable ? blockId : undefined}
      initial={flying ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={tween()}
      onContextMenu={handleContextMenu}
      onMouseDown={(e) => {
        // The title is as wide as its text (the morph measures it), so a
        // click on its line past the end lands here, on the wrapper. Put the
        // caret at the end, as a click past the end of a row does. The press
        // is the title's: the marquee, a document listener, would otherwise
        // take it for a press on whitespace and blur the title again.
        // A clipping's title flows inline before its arrow, so a press right
        // of one of its lines lands on the morph: the caret goes to the
        // place nearest the press, as on the line itself.
        const onMorph = clipping && e.target instanceof HTMLElement && e.target.classList.contains('hoist-title-morph')
        // A formula's title is one run of lines, its result after the editor: a press beside them is the title's too.
        const besideFormula = isFormula && e.target instanceof HTMLElement && e.target.matches('.hoist-title-morph, .hoist-title-run, .formula-result')
        if (e.target !== e.currentTarget && !onMorph && !besideFormula) return
        const el = ref.current
        if (!el) return
        // A formula at rest keeps its editor out of sight: the line is the run's.
        const box = ((formula.rest ? el.closest('.hoist-title-morph') : null) ?? el).getBoundingClientRect()
        if (e.clientY < box.top || e.clientY > box.bottom) return
        e.preventDefault()
        e.stopPropagation()
        el.focus()
        // A press past the end of the line never blurs the title, so it clears the pill itself.
        webPill.clearChipSelection()
        const at = onMorph ? document.caretRangeFromPoint(e.clientX, e.clientY) : null
        const selection = window.getSelection()
        if (at !== null && selection !== null && el.contains(at.startContainer)) {
          selection.removeAllRanges()
          selection.addRange(at)
        } else setCursorAtEnd(el)
      }}
    >
      <BlockTitleText
        morphKey={`title:${blockId}`}
        className={[
          'hoist-title-morph',
          taskState !== null && 'has-task',
          taskState === 'done' && 'is-task-done',
          isFormula && 'is-formula',
          formula.rest && 'is-formula-rest',
          builtTitle.cellClass,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {taskState !== null && <TaskCheckbox blockId={blockId} state={taskState} onToggle={taskActions.click} />}
        {takesIcon && <TitleIcon blockId={blockId} editable={coverable} />}
        {fileTitle !== null ? (
          // A file node's page: the file's name as its title
          // (docs/plans/clones-pills-links.md). Its own element, carrying no
          // block id, so nothing that writes the block's text into its
          // editors reaches it, and the title's editor effects find no ref.
          <FileNodeTitle path={fileTitle.path} />
        ) : dateTitle !== null ? (
          // A Date value's block: its stamp as the cell shows it, read-only,
          // the value changed through the picker on its holder. Its own
          // element with no block id, as a file node's title is.
          <div className="hoist-title hoist-title--date">{dateTitle}</div>
        ) : (
          // One run of lines: a built title's parts, its text and an error's token wrap together, beside a task's box or an icon too.
          <div className="hoist-title-run">
            {builtTitle.before}
            <div
              ref={ref}
              className="hoist-title"
              // A row focusable (`OutlinerContext`'s FOCUSABLE), so the arrows
              // reach it. `data-title-row` keeps it out of text merges.
              data-block-id={blockId}
              data-title-row=""
              data-task-count={taskCountShown}
              data-placeholder={untitledLabel(block?.kind)}
              data-code={isCode ? '' : undefined}
              contentEditable={!isCode}
              suppressContentEditableWarning
              spellCheck={spellcheck && !isCode}
              onKeyDown={(e) => {
                // A formula in the title takes its keys first (FX5 2.21).
                // A selected chip takes its keys first, as in a row.
                if (webPill.handleChipKeyDown(e)) return
                if (!fieldChipOpenKeyDown(e.currentTarget, e) && !onInlineFormulaKeyDown(e) && !fieldChipKeyDown(e.currentTarget, e)) handleKeyDown(e)
              }}
              onInput={handleInput}
              onFocus={() => {
                setTitleEditing(true)
                handleFocus()
              }}
              onBlur={() => {
                setTitleEditing(false)
                webPill.clearChipSelection()
                handleBlur()
              }}
              onMouseDown={(e) => {
                // A triple-click selects the whole title, pills included, as on
                // a row (`handleDivMouseDown` in OutlineItem).
                if (e.detail >= 3 && e.button === 0) {
                  e.preventDefault()
                  selectAllContents(e.currentTarget)
                  return
                }
                handleAutoLinkClick(e)
                if (e.defaultPrevented) return
                if (chips.press(e)) return
                void handleMouseDown(e)
              }}
              onDoubleClick={chips.doublePress}
              onCopy={webPill.handleChipClipboard}
              onCut={webPill.handleChipClipboard}
              onPaste={(e) => {
                // Titles are single-line. Strip formatting AND collapse newlines
                // so a multi-line clipboard doesn't sneak past the Enter guard
                // above and inject visible \n into the title.
                // A title starts its heading, so it keeps no leading spaces
                // either (`pasteLines`).
                const text = e.clipboardData.getData('text/plain')
                if (text == null) return
                e.preventDefault()
                const el = e.currentTarget
                const before = el.textContent.slice(0, getCursorOffset(el))
                document.execCommand('insertText', false, pasteLines(text, startsRow(before)).join(' '))
                linkifyAfterInput(e.currentTarget, { wrapAll: true })
              }}
            />
            {builtTitle.cell}
            {/* At rest the editor's count is out of sight: it follows the value. */}
            {formula.rest && <span className="built-end" data-task-count={taskCountShown} aria-hidden />}
          </div>
        )}
        {isCode && (
          <CodeBlockTools
            blockId={blockId}
            header={block?.codeHeader ?? null}
            language={codeLanguage}
            editorRef={ref}
            pickerOpen={languagePickerOpen}
            onPickerOpenChange={setLanguagePickerOpen}
          />
        )}
        {clipping && (
          // After the passage's last word, as the row has it after the
          // passage; the corner keeps View, as on every page.
          <QuoteBlockTools
            title
            blockId={blockId}
            clipPlace={block?.clipPlace}
            clipDocument={block?.clipDocument}
            ancestorIds={ancestorIds}
            onOpen={(hostId, path, label) => {
              setClipPdf({ hostId, path, label })
            }}
          />
        )}
      </BlockTitleText>
      {chips.image !== null && <AttachmentLightbox path={chips.image.path} label={chips.image.label} hostId={blockId} onClose={chips.closeImage} />}
      {clipPdf !== null && (
        <AttachmentLightbox
          path={clipPdf.path}
          label={clipPdf.label}
          hostId={clipPdf.hostId}
          place={noterPage(block?.clipPlace) ?? undefined}
          passage={block?.content}
          onClose={() => {
            setClipPdf(null)
          }}
        />
      )}
      {/* Writing mode leaves out the buttons under the pointer, View, Add icon and
          Add cover, as it leaves the page's tags (docs/plans/writing-mode.md). */}
      {hasMenu && !isCode && takesView && !writing && (
        // View… one click away (V1 review); a code block's page keeps this
        // corner for its tools.
        <PageViewButton blockId={blockId} view={block?.view} />
      )}
      {coverable && !writing && (
        // Add icon and Add cover, beside View while the page has neither.
        <div className="page-title-adds">
          <AddIconButton blockId={blockId} />
          <AddCoverButton blockId={blockId} cover={block?.cover != null} />
        </div>
      )}
      {fileTitle !== null && <FileNodeBody blockId={blockId} path={fileTitle.path} label={fileTitle.label} />}
      <KeepPagePanel pill={webPill} />
      {otherNames.length > 0 && (
        // The node's other names (docs/plans/other-names.md); a click opens
        // the editor under the line.
        <button
          type="button"
          ref={alsoRef}
          className="hoist-title-also"
          onClick={() => {
            setNamesOpen(true)
          }}
        >
          <span className="hoist-title-also-word">Also</span>
          {otherNames.map((name, i) => (
            <Fragment key={name}>
              {i > 0 && (
                <span className="hoist-title-also-sep" aria-hidden="true">
                  ·
                </span>
              )}
              <span className="hoist-title-also-name">{name}</span>
            </Fragment>
          ))}
        </button>
      )}
      {namesOpen && (
        <OtherNamesEditor
          blockId={blockId}
          anchorEl={alsoRef.current}
          trigger={alsoRef.current}
          onClose={() => {
            setNamesOpen(false)
          }}
        />
      )}
      {noteSlot.show && (
        <BlockNote
          blockId={blockId}
          note={note}
          focusRequest={noteSlot.focusRequest}
          onEmptied={noteSlot.onEmptied}
          // A search node's rows are its results: nothing to add above them.
          // A tag's are its Fields and Template, and the note's Enter rings.
          onEnter={
            block?.kind === 'search'
              ? undefined
              : isTagTitle || isTagBlock
                ? () => {
                    ringRowBell(ref.current)
                  }
                : () => {
                    void addFirstChild()
                  }
          }
          onFocusChange={noteSlot.onFocusChange}
          variant="title"
        />
      )}
      {decoration.editors && decoration.trailingChips.length > 0 && <div className="block-decoration-chips hoist-title-chips">{decoration.trailingChips}</div>}
      {role.role === 'property-definition' && decoration.editors && (
        // The hoisted title is its own renderer — it has no `below` slot,
        // so a definition hoisted into its own page showed none of the
        // settings rows it shows as a row anywhere else. Same block, same
        // affordances: the rule the program exists to enforce.
        <TitleSettingsRows blockId={blockId} ancestorIds={ancestorIds} onHoist={onHoist} />
      )}
      {isTagBlock && decoration.editors && (
        // A tag's settings, under its title as under its row, its text formula under Text.
        <TitleTagSettingsRows blockId={blockId} ancestorIds={ancestorIds} onHoist={onHoist} />
      )}
      {((tags.length > 0 && !writing) || tagInputOpen) && (
        <div className="hoist-title-tags">
          {/* Writing mode leaves the page's own tags out, and the box a # opens stays (docs/plans/writing-mode.md). */}
          {!writing &&
            tags.map((tag) => (
              <TagChip
                key={tag}
                tag={tag}
                onOpen={() => {
                  navigateToTag(tag)
                }}
                onRemove={() => {
                  void removeTag(tag)
                }}
              />
            ))}
          {tagInputOpen && (
            <BlockTagInput
              onApply={(tag) => {
                void addTag(tag).then(promptRequired)
                closeTagInput()
                giveCaretBackFromTagInput()
              }}
              onClose={(by) => {
                closeTagInput()
                if (by === 'key') giveCaretBackFromTagInput()
              }}
            />
          )}
        </div>
      )}
      {tagQuery !== null && (
        <TagAutocomplete results={tagResults} selectedIndex={selectedTagIndex} query={tagQuery} onSelect={applyTagAndAdd} onCreate={createTagFromQuery} />
      )}
      {hasMenu && (
        <BlockMenu
          at={menuPos}
          onClose={closeMenu}
          anchorRef={wrapperRef}
          blockId={blockId}
          blockKind={block?.kind ?? null}
          movablePlacement={row?.placement ?? null}
          onMoved={onRelocated}
          protectedBlock={false}
          // The page shows the title's list: "View…" sets how (V1).
          listView={takesView}
          openView={takesView ? viewOptions.show : undefined}
          onKindChanged={() => {
            bump()
          }}
          onAddTag={() => {
            setTagInputOpen(true)
          }}
          // The page's own Properties, under its title (docs/plans/ad-hoc-keys.md).
          fieldRendering={takesView ? { collapseKey: null, placementId: undefined } : undefined}
          onEditNote={openNote}
          hasNote={note !== ''}
          buildStopped={block?.buildStopped}
          onAttachFile={decoration.editors && decoration.contentCell === null ? () => void attachFiles() : undefined}
          onToggleCheckbox={taskable ? taskActions.toggleCheckbox : undefined}
          hasCheckbox={taskState !== null}
          canDelete={row !== null}
          onDelete={() => {
            void handleDelete()
          }}
          // A copy of the block right after it, where its row is; the page
          // stays on the original.
          onDuplicate={
            copyable
              ? () => {
                  void rowsClipboard.duplicate([{ placementId: row.placement.id, blockId }])
                }
              : undefined
          }
          onUnwrap={onUnwrap}
          pill={menuPill}
          linkItems={linkItems}
          editorRef={ref}
          // A day's name is its date.
          namesFixed={role.role === 'calendar'}
        />
      )}
      {tagDeleteDialog}
      {webLinkOverlaysOpen(webPill) && <WebLinkOverlays pill={webPill} />}
    </motion.div>
  )
})
