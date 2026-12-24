// The row's content: reify on type, note, link chips, attachments, the slots under and beside the text, and its pill.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import {
  previewSiteOf,
  previewsAuto,
  hasFigure,
  isRestingView,
  LIBRARY_BLOCK_ID,
  OPTIONS_KIND,
  generateKeyBetween,
  displayTagName,
  noterPage,
  type NoterPlace,
  present,
  now as clockNow,
} from '@aleph/shared'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  hasLinks,
  parseSoleFileLink,
  parseSoleLink,
  reifiedPillContent,
  removeAttachmentLink,
  rowPreviewItems,
  withFileNodes,
  fileLinksIn,
} from '../../lib/render-links.js'
import { historyStore, recordSetTaskState, recordReifyPlacementToWrapper } from '../../services/history/index.js'
import { localDataService } from '../../services/local-data-service.js'
import { typeHeldKeysInto } from '../../lib/held-keys.js'
import { useNoteSlot } from '../../hooks/useBlockNote.js'
import { BlockNote } from '../BlockNote.js'
import { useCollapsedKeys } from '../../contexts/CollapseContext.js'
import { forgetCardPage, previewsNow } from '../../lib/preview-sites.js'
import { measureSoleLinkRoom, removeFileChipFromEditor, serializeEditorDOM } from '../../lib/editor-dom.js'
import { useWebLinkPill } from '../../hooks/useWebLinkPill.js'
import { beginChipRename, type ChipRenameResult } from '../../lib/chip-rename.js'
import { useAttachFiles } from '../../hooks/useAttachFiles.js'
import { soleWebLink } from '../WebEmbed.js'
import { KeepPagePanel } from '../WebLinkPillSlots.js'
import { AttachmentPreviews } from '../AttachmentPreviews.js'
import { ViewChip } from '../ViewChip.js'
import { RowDetails } from '../RowDetails.js'
import { CardPicture } from './CardPicture.js'
import { QuoteBlockTools } from '../QuoteBlockTools.js'
import { EntryPath } from '../Crumbs.js'
import { seenPathFrom } from '../../contexts/NavigationContext.js'
import { useIsCalendarBlock } from '../../hooks/useIsCalendarBlock.js'
import { useLinkRowCloneOf } from '../../hooks/useLinkRowCloneOf.js'
import { linkTagsSnapshot, subscribeLinkTags } from '../../lib/link-tags.js'
import { blendTagTints, tagTintVar } from '../../lib/tag-tint.js'
import { usePropertyDefinitionTypes } from '../../contexts/PropertyDefinitionsContext.js'
import { bulletGlyphFor } from '../../lib/bullet-glyph.js'
import { useTags } from '../../hooks/useTags.js'
import { bulletTitle, usePlaceLine } from '../../lib/place-lines.js'
import { originWords } from '@aleph/shared'
import { blockTimesTitle } from '../../lib/block-times.js'
import { useEditedAt } from '../../hooks/useEditedAt.js'
import { usePillModeEditor } from '../../hooks/usePillModeEditor.js'
import { RowTagChips } from './RowTagChips.js'
import { propertiesCollapseKey } from '../../lib/property-keys.js'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { PILL_ENTER } from '../PillWidget.js'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import type { OutlineItemProps } from './row-shared'
import type { useRowShape } from './useRowShape'
import type { useRowStructure } from './useRowStructure'
import type { useRowGestures } from './useRowGestures'
import type { useRowEditor } from './useRowEditor'
import { useRowFormula } from './useRowFormula'
import { useRowBuilt } from './useRowBuilt.js'
import { editorTextOf } from '../../lib/built-row.js'
import { shownFormula } from '../../lib/formula-text.js'
import { pressCardBlank } from '../LaidOutChildren.js'

export function useRowContent(
  props: OutlineItemProps,
  fromShape: ReturnType<typeof useRowShape>,
  fromStructure: ReturnType<typeof useRowStructure>,
  fromGestures: ReturnType<typeof useRowGestures>,
  fromEditor: ReturnType<typeof useRowEditor>,
) {
  const { ancestorIds, asClonePill, item, parentBlockId, rowGestures, selfIndex, siblings } = props
  const {
    atLibraryTop,
    codeSource,
    decoration,
    divRef,
    editingFrom,
    effectiveCollapseKey,
    isCodeKind,
    isLiveTag,
    isPropertyDefinition,
    isQuoteKind,
    isTagBlock,
    listDress,
    liveBlock,
    navigateToTag,
    noteRef,
    openNoteRef,
    readOnly,
    removeTag,
    ringBell,
    rowKey,
    setTagInputInline,
    setTagInputOpen,
    setTagInputTargetIds,
    tagColors,
    tags,
    taskState,
  } = fromShape
  const ctx = useOutlinerContext()
  const {
    bump,
    childCount,
    children,
    collapsed,
    ensureExpanded,
    hasChildren,
    isCollapsedKey,
    isSearchKind,
    liveIsClone,
    livePlaceCount,
    liveReferenceCount,
    navigateToBlock,
    openPortal,
    portalLinkId,
    toggleCollapsedKey,
    togglePortal,
  } = fromStructure
  const { onDeleteRow, onEnterRow, rowContextRef } = fromGestures
  const { formulaAssist, handleKeyDownWithMention, isFormula, mentionQuery, tagQuery } = fromEditor

  // Empty block auto-trash on blur. Inline-link pills are already in the DOM
  // (useBlockEditor mounted them and they survive focus/blur), so there's no
  // re-rendering to do here.
  // Pill mode: blocks with multiple renderings (other placements or
  // Pill mode: blocks with multiple renderings (other placements or
  // property-value refs) render their content as a non-editable pill
  // instead of an editable text field. Edits to a clone's content
  // propagate to every rendering, so we require an explicit double-click
  // gesture to enter edit mode. Informational rows already render in a
  // decoration-cleared mode (e.g. references panel) — no extra chrome.
  // `asClonePill` forces pill rendering for contexts where the host
  // semantically treats this rendering as a clone (property-table key
  // cells), independent of the actual rendering count. Bullet shape
  // and detach routing are forced to match below.
  // A row draws as a clone (pill, diamond bullet) when the clone rule says
  // it is one, the rule its Tab and Shift+Enter follow
  // (docs/plans/library-home-clones.md, D4): a place outside the Library of
  // a node with two or more such places. A value cell has no placement and
  // keeps the count.
  // A value's cell has no placement: beside it the diamond marks a node held
  // elsewhere, two or more places counted with this one, its Library entry
  // and pins left out (docs/plans/exact-clones.md, your answer of
  // 2026-11-19). Antoine de Saint-Exupéry, named in one field, goes round.
  const isCloneRendering = item.placement ? liveIsClone : livePlaceCount > 1
  // A quote block is a pill too (MD2b), and works as a clone pill does
  // (TASKS.md, Outliner, your answers of 2026-10-18; spec §7.4): a click
  // beside it puts the caret there, Enter makes a sibling on the caret's
  // side, a double-click edits the passage, Shift+Enter makes its first
  // child, two Backspaces delete it, and typing beside it makes the row a
  // new block holding the link and the typed text, the clipping filed in
  // the Library with its rows and its PDF.
  const isPill = asClonePill || (isCloneRendering && decoration.pillable) || isQuoteKind
  // The badge shows every counted place but this one. A Library entry isn't
  // counted (library-home-clones.md, D3), so on a row in the Library every
  // counted place is another one.
  const badgeCount = item.placement?.parentId === LIBRARY_BLOCK_ID ? liveReferenceCount + 1 : liveReferenceCount

  // `#` on a row that is nothing but a pill tags the block the pill stands
  // for: a clone row's block IS the original, a link-only row points at it.
  // Reifying first would tag a fresh wrapper instead, and the row would stop
  // being a clone — the opposite of what the user asked for.
  const openTagInputOnPillTarget = useCallback(() => {
    const target = isPill ? item.block.id : parseSoleLink(item.block.content)?.id
    if (!target) return
    setTagInputTargetIds([target])
    setTagInputInline(true)
    setTagInputOpen(true)
  }, [isPill, item.block.id, item.block.content, setTagInputInline, setTagInputOpen, setTagInputTargetIds])

  // Reify-on-type: outline-row-specific implementation of the gesture the
  // pill hook delegates to us. Creates a wrapper block via
  // `reify_placement_to_wrapper`, seeds it with the typed character at
  // the correct side, then bumps the data version so the new wrapper row
  // mounts in this slot. Single history batch so undo reverses both the
  // reify and the character write in one step.
  const handleReifyOnType = useCallback(
    async (char: string, side: 'left' | 'right') => {
      const insertBeforePill = side === 'left'
      await historyStore.batch(
        'reify-on-type',
        async () => {
          const wrapper = await recordReifyPlacementToWrapper(rowKey, item.block.id)
          // Write the wrapper's canonical content with the typed char in
          // its correct position BEFORE the bump so the new row mounts
          // with the character already there. Two reasons we don't try
          // to execCommand into the post-mount editor:
          //   (a) the timing is brittle — the editor's seed effect runs
          //       after React's commit, but execCommand wants focus + a
          //       valid selection, which may not yet exist.
          //   (b) without the character, the wrapper's content is just
          //       `[[id:UUID][label]]` (a sole link), and handleBlur's
          //       auto-convert-to-clone would collapse the wrapper back
          //       into a placement of the original block on the very
          //       next blur.
          // localDataService (recorded) so the typed-char write enters
          // the same history batch as the reify — single undo step for
          // the whole "I typed a character on a clone" gesture.
          //
          // A separating space detaches the typed char from the pill —
          // matching the property-value reify and the user's spec ("typed
          // text keeps that space"). Prepend: `x [link]` (caret after the
          // char, offset 1). Append: `[link] x` (caret at end).
          const wrapperContent = reifiedPillContent(char, wrapper.block.content, side)
          await localDataService.updateBlock(wrapper.block.id, wrapperContent, null)
          bump()
          // Append: caret at end (after the typed char). Prepend: caret at
          // offset 1, right after the typed char and before the space.
          // Passing col through requestFocus folds the caret placement into
          // the registered focusFn that fires at mount time — eliminates the
          // race where typing the next character lands at end because the
          // editor isn't queryable yet via the old double-rAF + querySelector.
          ctx.requestFocus(wrapper.block.id, insertBeforePill ? 1 : undefined)
        },
        item.block.id,
      )
    },
    [rowKey, item.block.id, bump, ctx],
  )
  // A value reifies by rebinding the VALUE; the tree version above retargets
  // a placement, which a value row does not have.
  //
  // Either way the pill that took the first key is on its way out, so the
  // keys that follow are held for the wrapper's editor (see held-keys.ts). It
  // must be a different block's editor: while the swap settles, the row can
  // briefly render the original block as plain text, and typing there would
  // rename it everywhere it shows.
  const reifyInFlight = useRef(false)
  const onReifyOnTypeRow = useCallback(
    async (char: string, side: 'left' | 'right') => {
      if (reifyInFlight.current) return
      reifyInFlight.current = true
      try {
        await typeHeldKeysInto(
          (editor) => editor.dataset.blockId !== undefined && editor.dataset.blockId !== item.block.id,
          async () => {
            await (rowGestures?.onReifyOnType ? rowGestures.onReifyOnType(char, side, rowContextRef.current) : handleReifyOnType(char, side))
          },
        )
      } finally {
        reifyInFlight.current = false
      }
    },
    [rowGestures, handleReifyOnType, item.block.id, rowContextRef],
  )

  // A built row's is its typed text, which its editor holds (backlog #31); its built text shows at rest (`useRowBuilt`).
  const liveBlockContent = editorTextOf(liveBlock ?? item.block)

  // The block's note (O6), under the row's text. Alt+Enter or the menu opens
  // an empty one; it stays shown while it holds text, and goes when focus
  // leaves it empty.
  // Once the block has been fetched it is the answer, and a block with no
  // note carries no `note` field. Falling back to the list's copy then kept a
  // note that was loaded with the list and later emptied: the editor stayed,
  // blank, until the parent refetched its children.
  const blockNote = liveBlock !== null ? (liveBlock.note ?? '') : (item.block.note ?? '')
  noteRef.current = blockNote
  const note = useNoteSlot(blockNote, decoration.notes)
  const openNote = note.openNote
  openNoteRef.current = openNote
  // Enter in the note: a new row where Enter at the end of the row's text
  // puts one. An empty row's text can't say "at the end" (Enter at offset 0
  // makes the row above), so that one gets its sibling below directly.
  const handleNoteEnter = useCallback(async () => {
    if (atLibraryTop) {
      ringBell()
      return
    }
    if (liveBlockContent !== '') {
      await onEnterRow(liveBlockContent, '')
      return
    }
    // A field's own row under Values makes no sibling (see handleEnter).
    if ((item.block.kind === 'search' || item.block.kind === OPTIONS_KIND) && divRef.current?.closest('.settings-row-children') != null) {
      ringBell()
      return
    }
    const placement = item.placement
    if (placement === null) return
    const next = siblings[selfIndex + 1]
    const created = await historyStore.batch('note-enter', async () => {
      const row = await localDataService.createBlock('', null, parentBlockId, generateKeyBetween(placement.position, next?.placement.position ?? null))
      // Enter on a task makes another task, from its note too (O8).
      if (taskState !== null) await recordSetTaskState(row.block.id, null, 'todo')
      return row
    })
    bump()
    ctx.requestFocus(created.block.id)
  }, [liveBlockContent, onEnterRow, item.placement, siblings, selfIndex, parentBlockId, bump, ctx, taskState, ringBell, divRef, atLibraryTop, item.block.kind])
  const noteSlot = note.show ? (
    <BlockNote
      blockId={item.block.id}
      note={blockNote}
      focusRequest={note.focusRequest}
      onEmptied={note.onEmptied}
      onEnter={() => {
        void handleNoteEnter()
      }}
      onFocusChange={note.onFocusChange}
    />
  ) : undefined
  // Attachments (A2, docs/plans/attachments.md). Every image link is a
  // chip in the text, a sole one included — the chip stays on top, so any
  // image row collapses down to it — and its figure draws below, toggled by
  // clicking the chip. A figure starts closed, opens as its file lands (a
  // paste, a drop, Attach; below, and at the sites that make a new row),
  // and each placement remembers what you set, in the collapse store, per
  // view and out of the file (review, 2026-10-09; before, a sole image's
  // opened by default and the state lived per mount, "ephemeral like a
  // portal peek"). A figure's menu opens the lightbox or removes the link.
  const figureKey = useCallback((path: string) => `figure:${rowKey}:${path}`, [rowKey])
  // The figures follow the EDITOR, the row's authority while mounted: a
  // chip landed by a drop or Attach writes the DOM and the store, and
  // nothing bumps `block:` topics for the editor's own saves — so a row
  // that holds links keeps the editor's serialization here, and lets the
  // store's copy reclaim it when it catches up. Null means "read the
  // store"; rows with no links never set it, so typing pays nothing.
  const [editorLiveContent, setEditorLiveContent] = useState<string | null>(null)
  useEffect(() => {
    setEditorLiveContent(null)
  }, [liveBlockContent])
  // A mention of a file node reads as its file, so its figure shows as
  // every other place of the file does (docs/plans/clones-pills-links.md).
  const attachmentsContent = withFileNodes(editorLiveContent ?? liveBlockContent)
  // A web link's card stands among the row's figures, the link alone on the
  // row or amid its text: closed until its toolbar shows it, or opened as
  // the link lands while Settings › Previews adds previews automatically;
  // kept per view by its row and address, as a figure's open is, so it stays
  // as text is typed around the link (docs/plans/web-link-pill.md, your
  // answers of 2026-11-17).
  const linkCardKey = useCallback((href: string) => `linkcard:${rowKey}:${href}`, [rowKey])
  const rowLinks = useMemo(() => rowPreviewItems(attachmentsContent).flatMap((i) => (i.kind === 'link' ? [i.href] : [])), [attachmentsContent])
  // Its figures' and cards' keys, read as it renders: one toggled renders this row (EA6).
  const figuresShown = useCollapsedKeys([
    ...fileLinksIn(attachmentsContent)
      .filter((f) => hasFigure(f.path))
      .map((f) => figureKey(f.path)),
    ...rowLinks.map(linkCardKey),
  ])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- figuresShown stands for the collapsed keys these callbacks read
  const figureOpen = useCallback((path: string) => !isCollapsedKey(figureKey(path)), [isCollapsedKey, figureKey, figuresShown])
  const soleFile = parseSoleFileLink(attachmentsContent)
  const soleImage = soleFile !== null && hasFigure(soleFile.path) ? soleFile : null // an image, a PDF, audio or video (MD1)
  const toggleChip = useCallback(
    (path: string) => {
      toggleCollapsedKey(figureKey(path))
    },
    [toggleCollapsedKey, figureKey],
  )
  // eslint-disable-next-line react-hooks/exhaustive-deps -- figuresShown stands for the collapsed keys these callbacks read
  const linkCardOpen = useCallback((href: string) => !isCollapsedKey(linkCardKey(href)), [isCollapsedKey, linkCardKey, figuresShown])
  const toggleLinkCard = useCallback(
    (href: string) => {
      // A card taken off its row leaves the phone's snapshot too: its page, kept for the phone, is forgotten (backlog #1772).
      if (linkCardOpen(href)) forgetCardPage(href)
      toggleCollapsedKey(linkCardKey(href))
    },
    [toggleCollapsedKey, linkCardKey, linkCardOpen],
  )
  // Previews added automatically (Settings › Previews, off until turned on,
  // and each site's switch): a link that lands in the row opens its card.
  // A pasted one at once, as a pasted file opens its figure: the addresses
  // the row holds against the ones it held, within a moment of a paste into
  // it. A typed one once the row is left (`addPreviewsOnLeave`), never while
  // it is typed. A card that is open stays whatever the setting says.
  const openAutomatically = useCallback(
    (href: string) => {
      if (previewsAuto(previewsNow(), previewSiteOf(href))) ensureExpanded(linkCardKey(href))
    },
    [ensureExpanded, linkCardKey],
  )
  const pastedAt = useRef(0)
  const heldLinksRef = useRef<Set<string> | null>(null)
  useEffect(() => {
    const now = new Set(rowLinks)
    const before = heldLinksRef.current
    heldLinksRef.current = now
    if (before === null || clockNow() - pastedAt.current > 2000) return
    for (const href of now) if (!before.has(href)) openAutomatically(href)
  }, [rowLinks, openAutomatically])
  /** The addresses the row gained since it took the focus, as it is left. */
  const addPreviewsOnLeave = (from: string | null) => {
    const el = divRef.current
    if (from === null || el === null) return
    const before = new Set(rowPreviewItems(from).flatMap((i) => (i.kind === 'link' ? [i.href] : [])))
    for (const item of rowPreviewItems(serializeEditorDOM(el))) if (item.kind === 'link' && !before.has(item.href)) openAutomatically(item.href)
  }
  // A figure opens as its file lands here while the row is mounted (a
  // paste, a drop, Attach, an image or a PDF alike): the figure paths the
  // row holds against the ones it held. A rename keeps the count, so it
  // opens nothing (its state follows the file below).
  const heldFiguresRef = useRef<Set<string> | null>(null)
  useEffect(() => {
    const now = new Set(
      fileLinksIn(attachmentsContent)
        .filter((f) => hasFigure(f.path))
        .map((f) => f.path),
    )
    const before = heldFiguresRef.current
    heldFiguresRef.current = now
    if (before === null || now.size <= before.size) return
    for (const path of now) if (!before.has(path)) ensureExpanded(figureKey(path))
  }, [attachmentsContent, ensureExpanded, figureKey])
  // The lightbox, or the PDF viewer (MD2): opened from a figure on this row,
  // or from a clipping's page mark, at its place with its passage.
  const [lightbox, setLightbox] = useState<{
    path: string
    label: string
    hostId: string
    place?: NoterPlace | undefined
    passage?: string | undefined
  } | null>(null)
  // A chip selects the way a pill does: arrows against it, two-step
  // delete, and the expanding click (the user's notes, 2026-10-04).
  // `removeLink` is defined below with the other figure actions; the ref
  // bridges the declaration order.
  const removeLinkRef = useRef<(path: string) => void>(() => {})
  const activateChipRef = useRef<(chip: HTMLElement) => void>(() => {})
  // A web link's pill selects as a chip does, its toolbar showing while it
  // is selected (docs/plans/web-link-pill.md): the gesture is one hook, the
  // page's title calls it too (docs/plans/web-link-pill-in-title.md). The
  // row's file chips share its one selection.
  const webPill = useWebLinkPill({
    divRef,
    blockId: item.block.id,
    readOnly,
    otherChips: {
      onRemove: (chip) => {
        if (chip.dataset['filePath']) removeLinkRef.current(chip.dataset['filePath'])
      },
      onActivate: (chip) => {
        activateChipRef.current(chip)
      },
    },
    inPlace: {
      shownPage: portalLinkId,
      toggle: (id) => {
        togglePortal(rowKey, id)
      },
      open: (id) => {
        openPortal(rowKey, id)
      },
    },
  })
  const { handleChipKeyDown, handleChipClipboard, selectChip, clearChipSelection } = webPill
  // A chip's single click waits out the double-click window (the collapse
  // gesture's own grace), so a rename never flickers the figure. The wait
  // belongs to ONE chip: a click on another flushes it at once, so two
  // quick clicks open two figures.
  const chipClickPending = useRef<{ path: string; timer: ReturnType<typeof setTimeout>; fire: () => void } | null>(null)
  const settleChipClick = useCallback((forPath: string | null) => {
    const pending = chipClickPending.current
    if (!pending) return
    clearTimeout(pending.timer)
    chipClickPending.current = null
    if (pending.path !== forPath) pending.fire()
  }, [])
  // Enter on the selected chip is the click (useChipSelection): an image
  // toggles its figure — collapsed means deselected, the click's own rule —
  // and any other file opens in its OS app. A pending click on the same
  // chip clears without firing first, so click-then-Enter toggles once.
  activateChipRef.current = (chip: HTMLElement) => {
    const path = chip.dataset['filePath']
    if (!path || chip.dataset['renaming'] === 'true') return
    settleChipClick(path)
    if (hasFigure(path)) {
      const wasOpen = figureOpen(path)
      toggleChip(path)
      if (wasOpen) clearChipSelection()
    } else {
      void localDataService.openAsset(path)
    }
  }
  // A renamed file: the main process moved its links, this row's among them
  // (docs/plans/clones-pills-links.md); carry the per-path toggle to the new
  // path.
  const onChipRenamed = useCallback(
    (renamed: ChipRenameResult | null) => {
      if (renamed === null) return
      // The figure's state follows the file to its new path.
      if (figureOpen(renamed.from)) {
        toggleCollapsedKey(figureKey(renamed.from))
        ensureExpanded(figureKey(renamed.to))
      }
    },
    [figureOpen, figureKey, toggleCollapsedKey, ensureExpanded],
  )
  const renameChip = useCallback(
    (chip: HTMLElement) => {
      settleChipClick(chip.dataset['filePath'] ?? null)
      clearChipSelection()
      beginChipRename(chip, onChipRenamed)
    },
    [onChipRenamed, clearChipSelection, settleChipClick],
  )

  // A clone of a file node is its chip (PillWidget): a click on it toggles
  // the image's figure under the row, or opens any other file, as the
  // chip's click does in a row's text (docs/plans/clones-pills-links.md).
  const cloneChipOpen = soleImage !== null && figureOpen(soleImage.path)
  const clickCloneChip = useCallback(
    (path: string) => {
      if (hasFigure(path)) toggleChip(path)
      else void localDataService.openAsset(path)
    },
    [toggleChip],
  )

  // The row menu's "Attach file…" (`useAttachFiles`, shared with the title).
  const attachFiles = useAttachFiles(divRef, item.block.id, liveBlockContent)

  // The figure's Delete: the link goes from the text, the bytes stay. A
  // row that holds nothing else — the image its whole text, no children,
  // no note — goes with it, one undoable step; a row with children stays
  // as their parent, and a note keeps its row too.
  const removeLink = useCallback(
    (path: string) => {
      if (soleImage?.path === path && childCount === 0 && blockNote === '') {
        onDeleteRow()
        return
      }
      if (figureOpen(path)) toggleCollapsedKey(figureKey(path))
      const el = divRef.current
      if (el && removeFileChipFromEditor(el, path)) {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContent' }))
        return
      }
      void (async () => {
        await localDataService.updateBlock(item.block.id, removeAttachmentLink(editorLiveContent ?? liveBlockContent, path), null)
        bump()
      })()
    },
    [
      divRef,
      editorLiveContent,
      liveBlockContent,
      item.block.id,
      bump,
      soleImage?.path,
      childCount,
      blockNote,
      onDeleteRow,
      figureOpen,
      figureKey,
      toggleCollapsedKey,
    ],
  )
  removeLinkRef.current = removeLink

  // A chip whose figure is open is tinted (design-system D40), every open
  // one at once, until the figure collapses. The chips live in the
  // editor's DOM, so the open set is mirrored onto them as `data-open`,
  // the way selection is; this pairs with AttachmentPreviews' own open
  // computation.
  // One string the effect can key on: the figures open now.
  const openFigures = fileLinksIn(attachmentsContent)
    .filter((f) => hasFigure(f.path) && figureOpen(f.path))
    .map((f) => f.path)
    .join('\n')
  useEffect(() => {
    const el = divRef.current
    if (!el) return
    const open = new Set(openFigures === '' ? [] : openFigures.split('\n'))
    for (const chip of el.querySelectorAll<HTMLElement>('.file-chip[data-file-path]')) {
      if (open.has(present(chip.dataset['filePath']))) chip.dataset['open'] = 'true'
      else delete chip.dataset['open']
    }
  }, [divRef, openFigures, attachmentsContent])

  // The figures draw under the text, above the note, live off the editor
  // so a pasted image shows on the same tick its chip lands.
  // A row of the outline whose whole text is a bare address takes its page's
  // title as its label once its card has it; a field's value keeps its address.
  const bareSole = decoration.structural && !attachmentsContent.trim().startsWith('[[') ? soleWebLink(attachmentsContent) : null
  const attachmentSlot =
    decoration.contentCell === null && (hasLinks(attachmentsContent) || rowLinks.length > 0) ? (
      <AttachmentPreviews
        blockId={item.block.id}
        content={attachmentsContent}
        isOpen={figureOpen}
        onOpenFullScreen={(path, label) => {
          setLightbox({ path, label, hostId: item.block.id })
        }}
        onRemoveLink={removeLink}
        links={rowLinks.length > 0 ? { isOpen: linkCardOpen, onClose: toggleLinkCard, bare: bareSole } : undefined}
      />
    ) : undefined
  // The row's text as of when it was last left: its one link, for the menu.
  const committedContent = editingFrom ?? liveBlockContent
  // How its list shows (V1), on a line of its own right above the list, under
  // the row's Properties, while the list is open: on the row's line, at the
  // right, it read as the page's and pushed the row's tags down; above the
  // Properties, it read as theirs (2026-10-11).
  const viewSlot =
    item.block.view !== undefined &&
    !isRestingView(item.block.id, item.block.view) &&
    !collapsed &&
    decoration.editors &&
    decoration.belowSlots.includes('children') &&
    decoration.header !== true ? (
      <div className="row-view">
        <ViewChip blockId={item.block.id} view={item.block.view} />
      </div>
    ) : undefined
  // The fields its list shows (`:SHOW:`), at the row's end: after its tags,
  // inside their group, so the two wrap together and stay pushed right.
  // A card's fields stand one a line under its text (docs/plans/page-layouts.md).
  const detailsSlot = item.view?.details !== undefined ? <RowDetails details={item.view.details} stacked={fromShape.listDress === 'card'} /> : null
  // A clipping's mark (MD2b): after its passage, carried by the pill, so it
  // follows the passage's last word, as on the clipping's page (TASKS.md,
  // Outliner, 2026-10-18). A quote made by hand has no place to open.
  const quoteTools =
    isQuoteKind && decoration.editors && noterPage(codeSource.clipPlace) !== null ? (
      <QuoteBlockTools
        blockId={item.block.id}
        clipPlace={codeSource.clipPlace}
        clipDocument={codeSource.clipDocument}
        ancestorIds={ancestorIds}
        onOpen={(hostId, path, label) => {
          setLightbox({ path, label, hostId, place: noterPage(codeSource.clipPlace) ?? undefined, passage: liveBlockContent })
        }}
      />
    ) : null
  // A search result's path, above it, when its search node shows paths
  // (docs/plans/views.md, `:SHOW:`): where the node lives, a crumb opening
  // that place, as a References entry's path does.
  const resultPath = item.view?.path
  const pathLine =
    resultPath !== undefined && resultPath.length > 0 ? (
      <div className="row-path">
        <EntryPath
          ancestors={resultPath}
          onNavigate={(index) => {
            const target = resultPath[index]
            if (target === undefined) return
            const path = resultPath.slice(0, index).map((a) => a.blockId)
            navigateToBlock(target.blockId, path, seenPathFrom(path), 'reference')
          }}
        />
      </div>
    ) : undefined
  // A card's picture, across its top above the path (docs/plans/page-icons-and-covers.md, part 4).
  const picture = fromShape.listDress === 'card' ? item.view?.picture : undefined
  const pathSlot =
    picture === undefined ? (
      pathLine
    ) : (
      <>
        {<CardPicture key={picture} path={picture} />}
        {pathLine}
      </>
    )
  const underRowSlot =
    attachmentSlot !== undefined || noteSlot !== undefined || webPill.keeping !== null ? (
      <>
        {attachmentSlot}
        {webPill.keeping !== null && <KeepPagePanel pill={webPill} />}
        {noteSlot}
      </>
    ) : undefined
  rowContextRef.current = {
    children,
    hasChildren,
    collapsed,
    tags,
    content: liveBlockContent,
    mentionActive: mentionQuery !== null,
    tagActive: tagQuery !== null,
  }

  // Virtual pill: the row's content is a sole link to ANOTHER block
  // (e.g. `[[id:X][label]]` only, nothing else) whose node shows whole
  // somewhere else too. Data-wise this row is a singleton wrapper
  // (placementCount=1, so `isPill` is false), but VISUALLY it represents the
  // link target — same shape as a clone pill — as the blur-time
  // `convert_to_clone` will make it. A link to a node in no other place is
  // no pill: the conversion leaves it a link, and the row draws and clicks
  // as one (docs/plans/exact-clones.md, decision 9). The `useState`
  // initializer captures the mount-time value from `item.block.content`;
  // later content changes flow through the effect below (external
  // updates) and `refreshVirtualPill` (live DOM updates during typing).
  //
  // A link to a calendar date is the exception. A date stays a link
  // (`convertToClone` refuses to clone it), so the row stays a plain link that
  // navigates on click. It dresses as a pill only once its target is known
  // NOT to be a date, which costs a regular sole link one round trip.
  const [soleLinkTarget, setSoleLinkTarget] = useState<string | null>(() => {
    if (!decoration.pillable) return null
    const link = parseSoleLink(item.block.content)
    return link != null && link.id !== item.block.id ? link.id : null
  })
  useEffect(() => {
    if (!decoration.pillable || hasChildren) {
      setSoleLinkTarget(null)
      return
    }
    const link = parseSoleLink(liveBlockContent)
    setSoleLinkTarget(link != null && link.id !== item.block.id ? link.id : null)
  }, [liveBlockContent, decoration.pillable, hasChildren, item.block.id])
  const refreshVirtualPill = useCallback(() => {
    if (!decoration.pillable || hasChildren) {
      setSoleLinkTarget(null)
      return
    }
    const el = divRef.current
    if (!el) return
    const live = serializeEditorDOM(el)
    const link = parseSoleLink(live)
    const sole = link != null && link.id !== item.block.id
    // A space typed or deleted beside the link takes no room (D133).
    measureSoleLinkRoom(el, sole ? el.querySelector('.inline-link') : null)
    setSoleLinkTarget(sole ? link.id : null)
  }, [decoration.pillable, hasChildren, item.block.id, divRef])
  const soleLinkIsDate = useIsCalendarBlock(soleLinkTarget)
  const soleNodeLink = soleLinkTarget !== null && soleLinkIsDate === false
  // A row typed as one link to a node that shows whole somewhere else too is
  // that node, as leaving it makes it a placement: a pill with the diamond.
  // A link to a node in no other place is a link, and stays one: a row of
  // its own holding it, drawn and clicked as a link (docs/plans/exact-clones.md,
  // decision 9, your words of 2026-11-19: "i want it to *be* a link!").
  const virtualCloneOf = useLinkRowCloneOf(item.block.id, soleNodeLink ? soleLinkTarget : null, soleNodeLink)
  const isVirtualPill = soleNodeLink && virtualCloneOf !== null
  // The node a link alone on a row stands for, typed or left so, a pill or a
  // link: `#` typed after it tags the node (`applyTagAndAdd`), so its chips
  // are the node's.
  const standsFor = soleNodeLink ? soleLinkTarget : null
  useLayoutEffect(() => {
    const el = divRef.current
    if (el) measureSoleLinkRoom(el, isVirtualPill ? el.querySelector('.inline-link') : null)
  }, [isVirtualPill, divRef])
  // A row whose text is one link, still being typed in, takes the colour the
  // pill row it becomes will take: its node's tag's, the blend for several
  // (D133), from the tags its links bring (`lib/link-tags.ts`).
  const soleLinkTags = useSyncExternalStore(subscribeLinkTags, () => (standsFor === null ? null : (linkTagsSnapshot().get(standsFor) ?? null)))
  const soleLinkTint = useMemo((): string | undefined => {
    if (standsFor === null) return undefined
    const ownName = tagColors.byId.get(standsFor)
    const ownColor = ownName === undefined ? undefined : tagColors.byName.get(ownName)
    if (ownColor !== undefined) return tagTintVar(ownColor)
    const tints: string[] = []
    for (const tag of soleLinkTags ?? []) {
      const color = tagColors.byName.get(tag)
      if (color !== undefined) tints.push(tagTintVar(color))
    }
    return blendTagTints(tints) ?? undefined
  }, [tagColors, standsFor, soleLinkTags])
  // The bullet's shape says what the block is (lib/bullet-glyph.ts); a
  // field's comes from its definition's type.
  const definitionTypes = usePropertyDefinitionTypes()
  const bulletGlyph = bulletGlyphFor({
    isSearch: isSearchKind,
    // The fact wins over the placement: a tag block drawn anywhere takes
    // the tag glyph.
    isTag: isTagBlock || isLiveTag,
    isFormula,
    fieldType: isPropertyDefinition ? (definitionTypes?.get(item.block.id) ?? null) : null,
    isClone: isCloneRendering || isVirtualPill || !!asClonePill || decoration.cloneGlyph === true,
  })
  // A row that is only a link stands for its target (a mention just made,
  // before leaving the row makes it a clone): it shows the target's tags,
  // the ones `#` puts there, and a chip's × takes one off the target.
  const linkTargetTags = useTags(standsFor)
  const shownTags = standsFor !== null ? linkTargetTags.tags : tags
  // The bullet's tooltip: its times, under them where it was made, and
  // where it came from when it wasn't typed here, or the app that changed
  // it since your last edit (F6). No mark on the row says so (your answer,
  // 2026-11-18): the Origin criterion finds such rows.
  const madeAtLine = usePlaceLine(item.facts?.madeAt)
  const originSaid = originWords(item.facts?.origin, item.facts?.changedBy) ?? undefined
  // The edited time comes from the store a change set naming only that time lands in, so a keystroke in a value renders this row alone (#1910).
  const editedAt = useEditedAt(item.block.id, item.block.updatedAt)
  const bulletTimesTitle = bulletTitle(blockTimesTitle(item.block.createdAt, editedAt), madeAtLine, originSaid)
  const removeShownTag = standsFor !== null ? linkTargetTags.removeTag : removeTag

  // The pill hook owns the editor's pill-mode state and all the keyboard
  // gestures that flow through it. We give it the data-derived `isPill`,
  // the live-driven `isVirtualPill`, the canonical content (for seed +
  // sync), and the per-surface implementations of detach / reify /
  // Enter / non-pill key delegation.
  const {
    pillModeActive,
    isEditingPill,
    initialEditorHtml,
    handlePillKeyDown,
    handlePillDoubleClick,
    armCloneWarning,
    tickCloneWarning,
    showCloneEditWarning,
    resetOnBlur: resetPillOnBlur,
  } = usePillModeEditor({
    divRef,
    isPill,
    isVirtualPill,
    // A tag row shows its name with spaces (`displayTagName`); the block
    // keeps the Org form, and leaving the row stores it (`commitTagName`).
    // And a formula its text at the workspace's marks (FX2).
    blockContent: isTagBlock ? displayTagName(liveBlockContent) : isFormula ? shownFormula(liveBlockContent) : liveBlockContent,
    code: isCodeKind,
    formulas: !isFormula,
    warningCount: livePlaceCount,
    onDetach: onDeleteRow,
    onReifyOnType: onReifyOnTypeRow,
    onTagKey: openTagInputOnPillTarget,
    onEnter: onEnterRow,
    delegateKeyDown: handleKeyDownWithMention,
  })

  // The tags follow the text's last word and wrap with it, each on its own
  // (your answers of 2026-10-29 and 2026-11-13): the text cell lays out its
  // text and the chips in one run of lines, so the browser places them, at
  // every key, in the frame the text changes. A typed cell and a code block
  // keep theirs at the row's right edge, as a code block's text isn't a
  // line of words.
  const inlineTags = shownTags.length > 0 && decoration.contentCell === null && !isCodeKind
  // A pill row's widget stands in the text cell where the editor would, its
  // tags after it.
  const pillInCell = isPill && !isEditingPill
  // A formula's rest or its faint result, after the editor (FX2), and the cell's classes with it.
  const formula = useRowFormula({ item, isFormula, editing: editingFrom !== null, readOnly, content: liveBlockContent, divRef, assist: formulaAssist })
  // A built row (backlog #31, D11): its parts around the editor, or its built text at rest, and a press on a read-only one opens its fields (#1521).
  const openFields = useCallback(() => {
    ensureExpanded(effectiveCollapseKey)
    ensureExpanded(propertiesCollapseKey(item.block.id, item.placement?.id))
  }, [ensureExpanded, effectiveCollapseKey, item.block.id, item.placement?.id])
  const liveBuilt = (liveBlock ?? item.block).built
  const built = useRowBuilt({ block: liveBlock ?? item.block, editing: editingFrom !== null, readOnly, divRef, after: formula.cell, onOpenFields: openFields })
  const cellClass = ['block-title-cell', inlineTags && 'has-inline-tags', isFormula && 'is-formula', formula.rest && 'is-formula-rest', built.cellClass]
    .filter(Boolean)
    .join(' ')
  // Its tags after its text's last word; on hover, a tag whose formula doesn't build it names the tag that does (backlog #31).
  const inlineTagChips = inlineTags ? (
    <RowTagChips
      tags={shownTags}
      built={liveBuilt}
      pillCaret={pillInCell || isVirtualPill}
      onOpen={navigateToTag}
      onRemove={(tag) => void removeShownTag(tag)}
    />
  ) : null
  // A press on the cell outside the text and its chips (the blank after the
  // tags, or beside a line the tags pushed down) puts the caret in the text,
  // at the nearest place on that line, else at its end, or a pill row's
  // right of its pill; the caret never stands after a tag. A formula row's
  // cell is one run of lines too: a press right of its name and value, or of
  // the formula being edited, puts the caret at the formula's end, as a press
  // right of a text row's words does (backlog #1574). The marquee takes a
  // press there as one on the text (`canvasHooks.ts`).
  const cellTakesPress = inlineTags || isFormula
  const onTextCellMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (!cellTakesPress || readOnly || e.defaultPrevented || e.button !== 0 || !(e.target instanceof Element)) return
      if (e.target.closest('.block-tag') !== null) return
      if (pillInCell) {
        const widget = e.currentTarget.querySelector<HTMLElement>('[data-pill-widget]')
        if (widget === null || widget.contains(e.target)) return
        e.preventDefault()
        widget.dataset['enterSlot'] = 'right'
        // Focused already (the pill selected), it gets no focus event: told.
        if (document.activeElement === widget) widget.dispatchEvent(new Event(PILL_ENTER))
        else widget.focus({ preventScroll: true })
        return
      }
      const editor = divRef.current
      if (editor === null || !editor.isContentEditable || editor.contains(e.target)) return
      e.preventDefault()
      const at = document.caretRangeFromPoint(e.clientX, e.clientY)
      editor.focus({ preventScroll: true })
      const sel = window.getSelection()
      if (sel === null) return
      if (at !== null && editor.contains(at.startContainer)) sel.collapse(at.startContainer, at.startOffset)
      else {
        const end = document.createRange()
        end.selectNodeContents(editor)
        end.collapse(false)
        sel.removeAllRanges()
        sel.addRange(end)
      }
    },
    [cellTakesPress, pillInCell, readOnly, divRef],
  )

  // A card's cell takes no caret on a press: the press is the card's click (below, `pressCardBlank`).
  let cellPress = cellTakesPress ? onTextCellMouseDown : undefined
  if (listDress === 'card') cellPress = pressCardBlank

  return {
    addPreviewsOnLeave,
    armCloneWarning,
    attachFiles,
    badgeCount,
    blockNote,
    bulletGlyph,
    cellProps: { className: cellClass, before: built.before },
    bulletTimesTitle,
    chipClickPending,
    clearChipSelection,
    clickCloneChip,
    cloneChipOpen,
    committedContent,
    detailsSlot,
    figureOpen,
    formulaCell: built.cell,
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
    linkCardKey,
    linkCardOpen,
    liveBlockContent,
    noteSlot,
    onReifyOnTypeRow,
    onTextCellMouseDown: cellPress,
    openNote,
    openTagInputOnPillTarget,
    pastedAt,
    pathSlot,
    pillModeActive,
    quoteTools,
    refreshVirtualPill,
    removeShownTag,
    renameChip,
    resetPillOnBlur,
    rowLinks,
    selectChip,
    setEditorLiveContent,
    setLightbox,
    settleChipClick,
    showCloneEditWarning,
    shownTags,
    soleLinkTarget,
    soleLinkTint,
    tickCloneWarning,
    toggleChip,
    toggleLinkCard,
    underRowSlot,
    viewSlot,
    webPill,
    keepLink: webPill.keepLink,
    pressWebPill: webPill.press,
    setWebLabelAnchor: webPill.setWebLabelAnchor,
  }
}
