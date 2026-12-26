import { useEffect, useId, useState } from 'react'
import { ANCHOR_BLOCK_IDS, CONTAINER_KINDS, type Placement, type StoppedBuild } from '@aleph/shared'
import { BlockContextMenu, blockMenuEntries, type MenuExtra } from './BlockContextMenu.js'
import { useProvideActions } from '../lib/action-registry.js'
import { LinkLabelEditor } from './LinkLabelEditor.js'
import { OtherNamesEditor } from './OtherNamesEditor.js'
import { NodeIconPicker } from './NodeIconPicker.js'
import { ViewPanel } from './ViewPanel.js'
import { MoveToPicker } from './picker/MoveToPicker.js'
import { AddFieldPicker } from './picker/AddFieldPicker.js'
import { useAddFieldTo } from '../hooks/useAddedFields.js'
import type { PromptRendering } from '../hooks/useRequiredFieldPrompt.js'
import { CalendarDatePicker } from './CalendarDatePicker.js'
import { useBlockMenuActions } from '../hooks/useBlockMenuActions.js'
import { refreshGraphMembership } from '../hooks/useGraphMembership.js'
import { useEditLinkLabel } from '../hooks/useEditLinkLabel.js'
import { useMoveTo, useBringBackOn, fromToday } from '../hooks/useMoveTo.js'
import { useFieldMentionEntries } from '../hooks/useFieldMention.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { useInSidePane, useSidePane } from '../contexts/SidePaneContext.js'
import { useFeatures } from '../lib/features.js'

/** A multi-selection the menu was opened on: the top-most selected rows. */
export interface MenuBatch {
  blockIds: string[]
  moveTo: (destinationId: string) => Promise<void>
  delete: () => void
  /** Copies of the selection's rows (docs/plans/rows-on-the-clipboard.md). */
  duplicate: () => void
}

interface BlockMenuProps {
  /** Where the menu opened; null while it is closed. */
  at: { x: number; y: number } | null
  onClose: () => void
  /** What the pickers open under, once the menu itself has closed. */
  anchorRef: React.RefObject<HTMLElement | null>
  blockId: string
  /** The row's ancestors on its page: Open in new tab walks them, as a hoist does. */
  ancestorIds?: readonly string[] | undefined
  blockKind: string | null
  /**
   * The placement this rendering stands for. Move to… moves it; null hides
   * the entry (a property value has none, a protected block stays put).
   */
  movablePlacement: Placement | null
  /** After Move to… has moved it. */
  /** After Move to…, with where the block went. */
  onMoved?: ((destinationId: string) => void) | undefined
  protectedBlock: boolean
  /** The block's kind is not the user's to change here (a calendar day). */
  kindFixed?: boolean | undefined
  /** After a kind change, so the surface can reveal what appeared. */
  onKindChanged?: (() => void) | undefined
  onAddTag?: (() => void) | undefined
  addTagMultiCount?: number | undefined
  /**
   * The rendering Add property… opens onto (docs/plans/ad-hoc-keys.md); omitted
   * where the node takes no fields of its own (a tag, a definition, the Calendar).
   */
  fieldRendering?: PromptRendering | undefined
  /** Opens this rendering's note (O6); omitted where the surface shows none. */
  onEditNote?: (() => void) | undefined
  /** A row whose building an edit outside Aleph stopped (backlog #31, D6): its menu builds it again. */
  buildStopped?: StoppedBuild | undefined
  onAttachFile?: (() => void) | undefined
  hasNote?: boolean | undefined
  /** Adds or takes off the block's checkbox (O8); omitted where it can't be a task. */
  onToggleCheckbox?: (() => void) | undefined
  hasCheckbox?: boolean | undefined
  canDelete: boolean
  onDelete: () => void
  deleteLabel?: string | undefined
  batch?: MenuBatch | null | undefined
  /** Put under a new row (backlog #143): this row, or the selection's when `batch` says so. */
  onWrap?: (() => void) | undefined
  /** Unwrap (backlog #150): the row's own rows into its place, the row deleted. */
  onUnwrap?: (() => void) | undefined
  /** A copy of the row right after it, as Cmd+D makes. Absent where a row can't be copied. */
  onDuplicate?: (() => void) | undefined
  /** A link pill in the rendering's own text that the menu was opened on. */
  pill?: HTMLElement | null | undefined
  /** The editor holding the rendering's text, where that pill lives. */
  editorRef: React.RefObject<HTMLElement | null>
  extraItems?: MenuExtra[] | undefined
  /** A web link's row: its link's own group, first in the menu. */
  linkItems?: MenuExtra[] | undefined
  /** Opens a code block's language picker (C3), where the surface draws one. */
  onPickLanguage?: (() => void) | undefined
  /** The block's name is not the user's to give others here: a day's is its date. */
  namesFixed?: boolean | undefined
  /** The rendering shows the block's list: "View…" sets how (V1). */
  listView?: boolean | undefined
  /** A page title's menu: View… opens the page's options in line. */
  openView?: (() => void) | undefined
  /** Which entries the surface offers, by id; unset offers every one (`RowGestures.menuOffers`). */
  offers?: ((id: string) => boolean) | undefined
}

/**
 * A block's right-click menu, and everything the menu opens: the Move to…
 * picker (for one placement or a selection), Connect…'s picker and the
 * link-label editor.
 *
 * One component for every rendering of a block that has a menu — an outline
 * row, a calendar row, a hoisted title — so an entry added here reaches all
 * of them. The entries that come from the block itself are
 * `useBlockMenuActions`; a surface passes only what it alone knows: where
 * the rendering sits, whether it can be tagged, what Delete removes.
 *
 * Mount it for as long as the surface is mounted, not only while the menu is
 * open: the pickers outlive the menu.
 */
export function BlockMenu({
  at,
  onClose,
  anchorRef,
  blockId,
  ancestorIds,
  blockKind,
  movablePlacement,
  onMoved,
  protectedBlock,
  kindFixed,
  onKindChanged,
  onAddTag,
  addTagMultiCount,
  fieldRendering,
  onEditNote,
  onAttachFile,
  hasNote,
  onToggleCheckbox,
  hasCheckbox,
  canDelete,
  onDelete,
  deleteLabel,
  batch,
  onDuplicate,
  onWrap,
  onUnwrap,
  pill,
  editorRef,
  extraItems,
  linkItems,
  onPickLanguage,
  namesFixed,
  listView,
  openView,
  offers,
  buildStopped,
}: BlockMenuProps) {
  // The right-click menu comes from the BLOCK, through the same hook every
  // surface uses. Deriving it per surface is what left a property value
  // cell offering three of the seven entries.
  const { otherNamesAllowed, iconAllowed, showInGraph, ...menuActions } = useBlockMenuActions(blockId, blockKind, {
    protectedBlock,
    kindFixed: kindFixed ?? false,
    onKindChanged,
    editorRef,
    placement: movablePlacement,
    onPickLanguage,
    namesFixed: namesFixed ?? false,
    buildStopped,
  })
  const moveTo = useMoveTo()
  const bringBackOn = useBringBackOn()
  // Bring back on…'s picker, under the rendering (backlog #128).
  const [bringBackAt, setBringBackAt] = useState<DOMRect | null>(null)
  const editLinkLabel = useEditLinkLabel(editorRef, blockId)
  const [moveToAnchor, setMoveToAnchor] = useState<HTMLElement | null>(null)
  // The selection the batch picker moves, kept past the menu's close.
  const [batchMove, setBatchMove] = useState<{ anchor: HTMLElement | null; batch: MenuBatch } | null>(null)
  const [labelPill, setLabelPill] = useState<HTMLElement | null>(null)
  // The names editor (docs/plans/other-names.md), under the rendering.
  const [namesAnchor, setNamesAnchor] = useState<HTMLElement | null>(null)
  // The emoji panel for the node's icon, at the rendering.
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null)
  // Add property…'s picker, under the rendering (docs/plans/ad-hoc-keys.md).
  const [addFieldAnchor, setAddFieldAnchor] = useState<HTMLElement | null>(null)
  const addFieldTo = useAddFieldTo()
  // The list's view (V1), under the rendering.
  const [viewAnchor, setViewAnchor] = useState<HTMLElement | null>(null)

  // The menu opens once its block's graph membership is read, so "Show in
  // graph" is there or not from its first frame (a read of its own links).
  const [readFor, setReadFor] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (at === null) return
    let live = true
    void refreshGraphMembership([blockId]).then(() => {
      if (live) setReadFor(at)
    })
    return () => { live = false }
  }, [at, blockId])
  const menuAt = at !== null && readFor === at ? at : null

  // What a picker opens under: where the menu was opened, or, for an entry
  // run from Cmd+K or `/` with no right-click before it, the row holding the
  // editor (backlog #1518: Move to… from the palette opened nothing).
  const pickerAnchor = (): HTMLElement | null => {
    const opened = anchorRef.current
    if (opened?.isConnected === true) return opened
    const editor = editorRef.current
    return editor?.closest<HTMLElement>('[data-row-block-id]') ?? editor
  }
  const openMoveTo = movablePlacement ? () => { setMoveToAnchor(pickerAnchor()) } : undefined
  // A pill's node, into one of the row's fields (FD1).
  const setFieldEntries = useFieldMentionEntries(blockId, pill, at !== null && !batch)
  const { openInNewTab } = useNavigationContext()
  const sidePane = useSidePane()
  // Inside the side pane: a new tab opens in the window's tabs, and Open to
  // the side has nothing to add (your Inbox of 2026-11-17).
  const inSidePane = useInSidePane()
  const features = useFeatures()

  // What the menu offers: drawn by the menu, and read by the palette and `/`
  // while this rendering's text holds the caret (K1).
  const takesFields =
    fieldRendering !== undefined && !protectedBlock && !(CONTAINER_KINDS as ReadonlyArray<string | null>).includes(blockKind)
  const entryProps = {
    onAddTag,
    addTagMultiCount,
    // One node's fields: not offered on a multi-selection.
    onAddField: batch || !takesFields ? undefined : () => { setAddFieldAnchor(pickerAnchor()) },
    // A note belongs to one block: not offered on a multi-selection.
    onEditNote: batch ? undefined : onEditNote,
    onAttachFile: batch ? undefined : onAttachFile,
    hasNote,
    // One block's checkbox: a selection takes Cmd+Enter instead.
    onToggleCheckbox: batch ? undefined : onToggleCheckbox,
    // A node's names belong to one block too.
    onOtherNames: batch || !otherNamesAllowed ? undefined : () => { setNamesAnchor(pickerAnchor()) },
    onPickIcon: batch || !iconAllowed ? undefined : () => { setIconAnchor(pickerAnchor()) },
    onView: batch || listView !== true ? undefined : (openView ?? (() => { setViewAnchor(pickerAnchor()) })),
    onOpenInNewTab: batch ? undefined : () => void (inSidePane ? sidePane.openInMainTab : openInNewTab)(blockId, ancestorIds),
    onOpenToSide: batch || !sidePane.available || inSidePane ? undefined : () => void sidePane.openToSide(blockId),
    // Inside the side pane, the other pane: the main view (your answer, 2026-11-18).
    onOpenInMainView: batch || !inSidePane ? undefined : () => void sidePane.openInMainView(blockId),
    hasCheckbox,
    canDelete,
    // On a row of a multi-selection, Delete takes the whole selection.
    onDelete: batch ? batch.delete : onDelete,
    deleteLabel: batch ? `Delete ${batch.blockIds.length} blocks` : deleteLabel,
    ...menuActions,
    // None while the Graph is off on this computer (Settings › Features).
    onShowInGraph: features.graph ? showInGraph() : undefined,
    // An anchor joins nothing as an end (TQ1): offered on any other block, a
    // title's included, in its tab of the side pane (TQ5).
    onConnect: batch || ANCHOR_BLOCK_IDS.has(blockId) || !sidePane.available
      ? undefined
      : () => { sidePane.showTool({ kind: 'connect', from: blockId }) },
    extraItems,
    linkItems,
    onMoveTo: batch ? () => { setBatchMove({ anchor: pickerAnchor(), batch }) } : openMoveTo,
    onBringBack: batch || !movablePlacement ? undefined : () => { setBringBackAt(pickerAnchor()?.getBoundingClientRect() ?? null) },
    batchCount: batch?.blockIds.length,
    onDuplicate: batch ? batch.duplicate : onDuplicate,
    onWrap,
    onUnwrap: batch ? undefined : onUnwrap,
    onEditLinkLabel: pill ? () => { setLabelPill(pill) } : undefined,
    setFieldEntries,
    offers,
  }
  const offer = useId()
  useProvideActions(`row-menu:${offer}`, () => {
    const editor = editorRef.current
    const active = document.activeElement
    if (editor === null || active === null || !(editor === active || editor.contains(active))) return []
    return blockMenuEntries({ ...entryProps, onShowInGraph: features.graph ? showInGraph() : undefined, onEditLinkLabel: undefined }).flatMap((e) =>
      e === 'divider' || e.disabled ? [] : [{ id: `row.${e.id}`, name: e.label, group: 'Row' as const, keys: e.keys, run: e.run }],
    )
  })

  return (
    <>
      {menuAt && <BlockContextMenu x={menuAt.x} y={menuAt.y} onClose={onClose} {...entryProps} />}
      {batchMove && (
        <MoveToPicker
          anchorEl={batchMove.anchor}
          blockIds={batchMove.batch.blockIds}
          parentId={null}
          onClose={() => { setBatchMove(null) }}
          onMove={(destinationId) => {
            batchMove.batch.moveTo(destinationId).catch((err: unknown) => {
              console.error('move to… refused', err)
            })
          }}
        />
      )}
      {namesAnchor && (
        <OtherNamesEditor blockId={blockId} anchorEl={namesAnchor} onClose={() => { setNamesAnchor(null) }} />
      )}
      {iconAnchor && (
        <NodeIconPicker blockId={blockId} anchorEl={iconAnchor} trigger={null} onClose={() => { setIconAnchor(null) }} />
      )}
      {viewAnchor && (
        <ViewPanel blockId={blockId} anchorEl={viewAnchor} onClose={() => { setViewAnchor(null) }} />
      )}
      {labelPill && (
        <LinkLabelEditor
          pill={labelPill}
          onSave={(label, opts) => { void editLinkLabel(labelPill, label, opts) }}
          onClose={() => { setLabelPill(null) }}
        />
      )}
      {bringBackAt && (
        <CalendarDatePicker
          anchorRect={bringBackAt}
          isDayOpen={fromToday}
          onPick={(year, month, day) => {
            setBringBackAt(null)
            bringBackOn(blockId, year, month, day).catch((err: unknown) => {
              console.error('bring back on… refused', err)
            })
          }}
          onClose={() => { setBringBackAt(null) }}
        />
      )}
      {addFieldAnchor && fieldRendering && (
        <AddFieldPicker
          anchorEl={addFieldAnchor}
          blockId={blockId}
          onClose={() => { setAddFieldAnchor(null) }}
          onAdd={(propertyId) => { void addFieldTo(blockId, propertyId, fieldRendering) }}
        />
      )}
      {moveToAnchor && movablePlacement && (
        <MoveToPicker
          anchorEl={moveToAnchor}
          blockIds={[blockId]}
          parentId={movablePlacement.parentId}
          onClose={() => { setMoveToAnchor(null) }}
          onMove={(destinationId) => {
            moveTo(movablePlacement, destinationId).then(() => onMoved?.(destinationId), (err: unknown) => {
              // The main process refuses a destination inside the block
              // itself, reachable through a clone the picker's ancestor
              // check can't see. Nothing moved.
              console.error('move to… refused', err)
            })
          }}
        />
      )}
    </>
  )
}
