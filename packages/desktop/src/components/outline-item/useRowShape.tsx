// What the row is: its decoration, identity, kind, tags, task state and menu state.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { useBlockDecoration } from '../../hooks/useBlockDecoration.js'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import {
  LIBRARY_BLOCK_ID,
  TAGS_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  CODE_KIND,
  QUOTE_KIND,
  FIELDS_KIND,
  displayTagName,
  tickEdit,
  configRowOf,
  type TaskState,
  present,
  now,
} from '@aleph/shared'
import { listingRow, sidebarRow } from '../../lib/decoration.js'
import { rowKeyFor } from '../../lib/row-key.js'
import { useIsTagBlock, useTagColors } from '../../hooks/useTagColors.js'
import { useBlock } from '../../hooks/useBlock.js'
import { useOpenElsewhere } from '../../hooks/useOpenElsewhere.js'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { blockTitleText } from '../../lib/render-links.js'
import { useSpellcheck } from '../../lib/spellcheck.js'
import { editAtKey } from '../../services/outline-edit.js'
import { useTaskActions } from '../../hooks/useTaskActions.js'
import { useBlockCollapse } from '../../hooks/useBlockCollapse.js'
import { documentDepth, useDocumentLayout } from '../../contexts/DocumentLayoutContext.js'
import { listDress as dressOf, useListLayout } from '../../contexts/ListLayoutContext.js'
import { useSelectionContext } from '../../contexts/SelectionContext.js'
import { ringRowBell } from '../../lib/row-bell.js'
import { useTags } from '../../hooks/useTags.js'
import { useTagWave } from '../../hooks/useTagWave.js'
import { useNavigationContext } from '../../contexts/NavigationContext.js'
import { blendTagTints, tagTintVar } from '../../lib/tag-tint.js'
import type { OutlineItemProps } from './row-shared'
import { SidebarName } from './row-shared'

export function useRowShape(props: OutlineItemProps) {
  const {
    ancestorIds,
    collapseKey,
    decorationOverrides,
    disableMorph,
    grandparentBlockId,
    item,
    onHoist,
    parentBlockId,
    parentKind,
    propertyValueId,
    tagContext,
  } = props
  // The document this row stands in (docs/plans/document-view.md), read below.
  const documentLayout = useDocumentLayout()
  const listLayout = useListLayout()

  // Decoration — single source of truth for what affordances this row
  // exposes. Computed from the block's role + caller overrides. The
  // legacy props (`disableMorph`, `decorationOverrides`)
  // are merged here; downstream rendering reads from `decoration`
  // rather than the legacy props directly.
  const { role, decoration: roleDecoration } = useBlockDecoration({
    block: item.block,
    placement: item.placement,
    ancestorIds,
    parentKind,
  })
  const { readOnly, sidebar } = useOutlinerContext()
  const shapedDecoration = (() => {
    let d = roleDecoration
    if (disableMorph) d = { ...d, motion: false }
    // A field's name inside a tag's Fields is the tag's column heading: the
    // count beside it, the definition's own bindings, says nothing there.
    if (parentKind === FIELDS_KIND) d = { ...d, referenceCount: false }
    if (decorationOverrides) d = { ...d, ...decorationOverrides }
    // The sidebar's lists (R4): every row in their dress, whatever its
    // surface said; its name, a press that opens the node, comes below.
    if (sidebar) d = { ...d, ...sidebarRow() }
    // A read-only outline (the Trash): every row as a listing's, with no
    // editors, no hoist, no drag.
    if (readOnly) d = { ...d, ...listingRow({ editors: false }), hoistable: false }
    // A Library node nothing uses (O7): no place outside the Library,
    // nothing naming it, tagged or not (2026-11-14). The text stays at full
    // strength; the chip says why it is worth a decision.
    if (item.orphan === true) {
      d = {
        ...d,
        trailingChips: [
          ...d.trailingChips,
          <span
            key="orphan"
            className="library-orphan-chip chip chip--muted row-inline-chip"
            title="Nothing links to this node, and it appears nowhere outside the Library."
          >
            Orphan
          </span>,
        ],
      }
    }
    return d
  })()
  // The Library files itself (O7): a row at its top level takes no
  // siblings and doesn't leave by keyboard. Enter, a merge, Tab and
  // Shift+Tab do nothing there; hoist the node to add under it.
  const atLibraryTop = parentBlockId === LIBRARY_BLOCK_ID
  // This row shows the block through its Library entry: at the Library's top
  // level, or as a search result or reference that picked that placement.
  // Deleting it deletes the node.
  const isLibraryEntry = item.placement?.parentId === LIBRARY_BLOCK_ID
  // This row's identity. Every rendering of a block needs one, and it is
  // NOT the block id — the same block renders many times. `OutlineItem`
  // used to spell this `rowKey` in 45 places, which is what
  // tied it to placements and kept a property value (which has none) from
  // rendering through it. See `lib/row-key.ts`.
  const rowKey = present(rowKeyFor({ placementId: item.placement?.id, propertyValueId }))

  // A tag block names the subtree below it, so its children and everything
  // under them can tell which tag they configure.
  const isTagBlock = item.placement?.parentId === TAGS_BLOCK_ID
  const childTagContext = isTagBlock ? item.block.content : (tagContext ?? null)
  // The block is a named, live tag: a fact about the block, where
  // `isTagBlock` is about this placement. It gives a tag drawn in a
  // references panel or a portal the tag glyph and its Colour row too, and
  // it leaves out a blank row under Tags, which has no colour to set yet
  // (docs/plans/tag-colours.md).
  const isLiveTag = useIsTagBlock(item.block.id)

  // Subscribe to the canonical block's content directly so a clone-pill
  // row stays in sync with edits made via OTHER clone rows (or edits
  // made by anyone else). `useChildren` only refetches on
  // `children:<parent>` bumps, so a sibling-clone-elsewhere editing the
  // canonical bumps `block:X` but never re-triggers this row's children
  // fetch — without this subscription the pill label would stay stale
  // until the parent's children list happens to refetch for some other
  // reason. The cost is one extra `getBlock` per row on bumps; cheap.
  // Early, because the task state below reads it too (O8).
  // A row its list brought reads nothing: the list's copy is current, as
  // the landing reads the list again when the block changes (EA6).
  const { block: liveBlock } = useBlock(item.block.id, item.facts === undefined)
  // In the sidebar (R4) the row's name is a press that opens the node, as
  // a bullet's does, with Cmd in a new tab and Shift in the side pane; the
  // name reads as the node's title does: a day its date, a tag its name.
  const openElsewhereFromName = useOpenElsewhere()
  const openFromName = useCallback(
    (e: ReactMouseEvent) => {
      if (openElsewhereFromName(item.block.id, e, ancestorIds)) return
      onHoist(item.block.id, ancestorIds)
    },
    [openElsewhereFromName, item.block.id, ancestorIds, onHoist],
  )
  const decoration =
    shapedDecoration.sidebar === true
      ? {
          ...shapedDecoration,
          contentCell: (
            <SidebarName
              label={
                shapedDecoration.contentLabel ??
                (isLiveTag ? displayTagName(liveBlock?.content ?? item.block.content) : blockTitleText(liveBlock ?? item.block))
              }
              node={liveBlock ?? item.block}
              onOpen={openFromName}
            />
          ),
        }
      : shapedDecoration
  // The row's text when its editor took focus, held while it has it: a web
  // embed reads the text as of the row's last commit, so nothing shows or
  // is read while a link is typed (your answer, 2026-10-16).
  const [editingFrom, setEditingFrom] = useState<string | null>(null)
  // A code block (C3, docs/plans/code-and-type.md): its kind, header and
  // code from one source, the live block once it has loaded, else the
  // row's list. Taken from both, the kind could flip before the text did,
  // and the editor took the old text as code.
  const codeSource = liveBlock ?? item.block
  const isCodeKind = codeSource.kind === CODE_KIND
  // A quote block (MD2, docs/plans/media-figures.md): a clipping from a PDF
  // with its page mark, or a quote made by hand; the plain editor either way.
  const isQuoteKind = codeSource.kind === QUOTE_KIND
  // Spellcheck in what you write (Settings › Appearance, lib/spellcheck.ts); never on code.
  const spellcheck = useSpellcheck()
  const codeHeader = codeSource.codeHeader ?? null
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false)

  // A task's checkbox (O8). Content only, and only where the row has a
  // placement: a tag block and a container (`Fields`, `Template`, `Options`)
  // are schema, and a value cell's block has no heading for the keyword.
  const taskable = decoration.task && item.placement !== null && (item.block.kind ?? null) === null && !isTagBlock
  const liveLoaded = liveBlock !== null
  // A gesture this row makes at its key, from the lists the window shows
  // (P4, docs/plans/p4-instant-row-move.md): a row of the outline. A tag's
  // row on the Tags page, the rows of a tag's subtree there, and Properties'
  // definitions keep the main process's way (your answer of 2026-10-26).
  const atKeyRow =
    !readOnly &&
    !isTagBlock &&
    tagContext == null &&
    parentKind == null &&
    parentBlockId !== PROPERTIES_BLOCK_ID &&
    !ancestorIds.includes(PROPERTIES_BLOCK_ID) &&
    !ancestorIds.includes(TAGS_BLOCK_ID)
  // A configuration row (backlog, Performance, filed 2026-10-26): a tag's
  // row on the Tags page, a definition, a tag's Fields or Template and the
  // rows directly in them. Its Tab and Shift+Tab ring at the key where the
  // main process refuses them, and its Enter makes an empty row at the key
  // where the window holds all it needs (`@aleph/shared`'s outline-edits.ts).
  const parentIsTag = useIsTagBlock(parentBlockId ?? '')
  const grandparentIsTag = useIsTagBlock(grandparentBlockId ?? '')
  const configRow = readOnly ? null : configRowOf(item, { parentKind: parentKind ?? null, parentIsTag, grandparentIsTag })
  const taskState = taskable ? ((liveLoaded ? liveBlock.task : item.block.task) ?? null) : null
  // A tick at the key (P4), from the row its list brought: its box and its
  // parents' counts paint now, and a tag's mapped fields come with the
  // answer. A task a tick moves on (it repeats) goes the main process's way.
  const tickAtKey = useCallback(
    (next: TaskState | null) => {
      const placement = item.placement
      // A tag's row placed in the outline is schema, which takes no box: the
      // main process refuses it.
      if (!atKeyRow || placement === null || liveLoaded || isLiveTag) return false
      const made = tickEdit({ ...item, placement }, next, now())
      return made !== null && editAtKey({ label: 'setTaskState', ...made, primaryBlockId: item.block.id })
    },
    [item, atKeyRow, liveLoaded, isLiveTag],
  )
  const taskActions = useTaskActions(item.block.id, taskState, taskable, tickAtKey)
  const unboxTask = taskActions.unbox

  // A property definition opens into its settings rows, which are drawn from
  // the block itself — so the role has to be known before the collapse key
  // and the disclosure state, both of which depend on it.
  const isPropertyDefinition = role.role === 'property-definition'
  const hasDefinitionRows = isPropertyDefinition && decoration.editors
  // A tag opens into its Colour row the same way.
  const hasSettingsRows = hasDefinitionRows || (isLiveTag && decoration.editors)

  // Collapse state is keyed per placement, not per block — clones each keep
  // their own expanded/collapsed state so toggling one occurrence doesn't
  // ripple to the others. Cycle renderings override with a `cycle:…` key
  // (defaults to collapsed) to bound recursion; explicit overrides win.
  //
  // A definition takes a `propdef:` key so it starts collapsed: a tag's
  // fields should read as a list of names until you ask about one. A tag
  // keeps the plain key, so naming a blank row under Tags pops nothing open.
  const effectiveCollapseKey = collapseKey ?? (hasDefinitionRows ? `propdef:${rowKey}` : rowKey)
  const { collapsed: storedCollapsed } = useBlockCollapse(effectiveCollapseKey)
  // The row's depth in a document (docs/plans/document-view.md): a row of
  // the tree under a node laid out as one, never a value, a group's head, a
  // cycle's own rendering (its key is given) or a row of a read-only or side
  // surface. 0 for none.
  const docDepth =
    collapseKey === undefined && propertyValueId === undefined && decoration.header !== true && decoration.sidebar !== true && !readOnly
      ? documentDepth(documentLayout, ancestorIds)
      : 0
  // A document reads whole: every row open, whatever its fold says. A search
  // node's results are paragraphs of their own text, their rows left closed.
  const docFold = docDepth === 0 ? null : documentLayout?.search === true ? true : false
  // A child of a node laid out as tabs or cards (docs/plans/page-layouts.md),
  // on the same terms: a card stays closed, the open tab's heading open.
  const listDress =
    collapseKey === undefined && propertyValueId === undefined && decoration.header !== true && decoration.sidebar !== true && !readOnly
      ? dressOf(listLayout, ancestorIds)
      : null
  const dressFold = listDress === null ? null : listDress === 'card'
  // A day in the continuous calendar (VZ2) is always open: its rows are the day.
  const stateCollapsed = decoration.dayHeading === true ? false : (dressFold ?? docFold ?? storedCollapsed)
  // A definition with no name yet is one the user just created: it opens
  // onto its settings, so a new property shows at once what can be set.
  // Once it has a name it reads as a name, collapsed, like every other.
  const isUnnamedDefinition = hasDefinitionRows && item.block.content.trim() === ''
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  // The row the menu was opened on, so `move to…` can open its picker under
  // it once the menu has closed.
  const menuRowRef = useRef<HTMLElement | null>(null)
  // The link pill the menu was opened on, if any, for "Edit label".
  const [menuPill, setMenuPill] = useState<HTMLElement | null>(null)
  const [tagInputOpen, setTagInputOpen] = useState(false)
  // True when the input was opened by typing `#` on a pill-only row: it then
  // renders inline after the pill and reads as the `#query` the user typed,
  // the same as a first tag typed into text. The menu's "Add tag" keeps the
  // boxed field beside the tags.
  const [tagInputInline, setTagInputInline] = useState(false)
  // When the user opens the context menu on a row that is part of an active
  // marquee selection of >1 placement rows, capture those block IDs at
  // menu-open time so the "Add tag to N blocks" submit applies to the
  // selection even if it shifts before they hit Enter.
  const [tagInputTargetIds, setTagInputTargetIds] = useState<string[] | null>(null)
  const { selectedIds, actionsRef: selectionActionsRef } = useSelectionContext()
  // divRef is created here so merge handlers can reference it before useBlockEditor is called.
  const divRef = useRef<HTMLDivElement>(null)
  /** The pill a row resting as one draws in place of its editor: where a hoist's title flies from. */
  const pillSlotRef = useRef<HTMLDivElement>(null)
  /** The row's bell: from its editor, or from its pill when it rests as one (a pill row draws no editor). */
  const ringBell = useCallback(() => {
    ringRowBell(divRef.current ?? pillSlotRef.current)
  }, [])

  const { tags, tagsLoaded, addTag, removeTag } = useTags(item.block.id, item.tags)
  // A tag that lands sweeps its colour over the row's text (D41): the
  // editor, or the pill widget when the row rests as a pill and the editor
  // div is the hidden stand-in.
  useTagWave(item.block.id, () => {
    const editor = divRef.current
    if (!editor) return null
    if (editor.offsetParent !== null) return editor
    return editor.closest('.block-title-cell')?.querySelector<HTMLElement>('.pill-widget') ?? null
  })
  const { navigateToTag, jumpToBlock } = useNavigationContext()
  // The bullet's colour (docs/plans/tag-colours.md): a tag's own row takes
  // its colour; a tagged row blends its tags' colours in oklab, leaving out
  // a tag with none yet; a row with no tags that a template seeded takes the
  // template's tag colour. Undefined leaves the bullet on the accent.
  const tagColors = useTagColors()
  // The tints themselves, one a tag, in the order the tags stand on the row:
  // the halo draws them as a gradient (`haloGradient`), the glyph their blend.
  const ownTints = useMemo((): readonly string[] => {
    const ownName = tagColors.byId.get(item.block.id)
    const ownColor = ownName === undefined ? undefined : tagColors.byName.get(ownName)
    if (ownColor !== undefined) return [tagTintVar(ownColor)]
    if (tags.length > 0) {
      const tints: string[] = []
      for (const tag of tags) {
        const color = tagColors.byName.get(tag)
        if (color !== undefined) tints.push(tagTintVar(color))
      }
      return tints
    }
    const templateColor = item.block.templateTag ? tagColors.byName.get(item.block.templateTag) : undefined
    return templateColor === undefined ? [] : [tagTintVar(templateColor)]
  }, [tagColors, item.block.id, tags, item.block.templateTag])
  const ownTint = useMemo((): string | undefined => blendTagTints(ownTints) ?? undefined, [ownTints])
  // Where the row shows can colour its bullet alone (a field's name in a
  // Properties table, its tag's colour); a pill keeps the row's own.
  const bulletTint = decoration.bulletTint ?? ownTint
  const bulletTints = decoration.bulletTint === undefined ? ownTints : undefined

  const closeTagInput = useCallback(() => {
    setTagInputOpen(false)
    setTagInputTargetIds(null)
  }, [])
  // Prevents concurrent keyboard operations on the same block (e.g. rapid Enter
  // presses that would otherwise each call createBlock with the same position).
  const isProcessing = useRef(false)
  // The block's note (O6), for callbacks declared above `liveBlock`.
  const noteRef = useRef('')
  // Alt+Enter from the editor or the pill; set once the note's state exists.
  const openNoteRef = useRef<() => void>(() => {})
  // Re-reads the row as typing does, for callbacks declared above
  // `rereadRow`; set once it exists.
  const rereadRowRef = useRef<() => void>(() => {})

  return {
    addTag,
    atKeyRow,
    atLibraryTop,
    bulletTint,
    bulletTints,
    childTagContext,
    closeTagInput,
    codeHeader,
    codeSource,
    configRow,
    decoration,
    divRef,
    docDepth,
    documentLayout,
    listDress,
    editingFrom,
    effectiveCollapseKey,
    hasDefinitionRows,
    hasSettingsRows,
    isCodeKind,
    isLibraryEntry,
    isLiveTag,
    isProcessing,
    isPropertyDefinition,
    isQuoteKind,
    isTagBlock,
    isUnnamedDefinition,
    jumpToBlock,
    languagePickerOpen,
    liveBlock,
    menuPill,
    menuPos,
    menuRowRef,
    navigateToTag,
    noteRef,
    openNoteRef,
    ownTint,
    pillSlotRef,
    readOnly,
    removeTag,
    rereadRowRef,
    ringBell,
    role,
    rowKey,
    selectedIds,
    selectionActionsRef,
    setEditingFrom,
    setLanguagePickerOpen,
    setMenuPill,
    setMenuPos,
    setTagInputInline,
    setTagInputOpen,
    setTagInputTargetIds,
    spellcheck,
    stateCollapsed,
    tagColors,
    tagInputInline,
    tagInputOpen,
    tagInputTargetIds,
    tags,
    tagsLoaded,
    taskActions,
    taskState,
    taskable,
    unboxTask,
  }
}
