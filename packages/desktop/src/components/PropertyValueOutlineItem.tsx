import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { parseDateValue, rankByWords, searchWords, startsWithWords, type Block, type DateShow, type PrimitiveType, type PropertyValue, type ValuesMode, present } from '@aleph/shared'
import {
  ANCHOR_BLOCK_IDS,
  PROPERTIES_BLOCK_ID,
  TAGS_BLOCK_ID,
  generateKeyBetween,
  keepsOnlyAPick,
  takesFormula,
  picksNodes,
  suggestionsApply,
  displayTagName,
  formatOrgLink,
} from '@aleph/shared'
import { useBlock } from '../hooks/useBlock.js'
import { usePropertyValueSuggestions } from '../hooks/usePropertyValueSuggestions.js'
import { useResolvedOptions } from '../hooks/useResolvedOptions.js'
import { useSearchBlocks, useSearchBlocksRead } from '../hooks/useSearchBlocks.js'
import { useDataVersion } from '../contexts/DataVersion.js'
import { bridgeBump } from '../services/data-version-bridge.js'
import { focusRowEdge, rowFocusable, useOutlinerContext } from '../contexts/OutlinerContext.js'
import { localDataService } from '../services/local-data-service.js'
import { ringRowBell } from '../lib/row-bell.js'
import {
  flushTextEdit,
  historyStore,
  recordRebindPropertyValueRef,
  untrackTextEdits,
} from '../services/history/index.js'
import { contentToPlainText, parseSoleLink, reifiedPillContent } from '../lib/render-links.js'
import { getCursorOffset, insertContentAtCursor } from '../lib/editor-dom.js'
import { propertyValueRow } from '../lib/decoration.js'
import { typeMismatchLabel } from '../lib/value-mismatch.js'
import { offeredFirst } from '../lib/offered-first.js'
import { enteredOn, rebindTypedLink, type EnteredCell } from '../lib/typed-link-rebind.js'
import type { RowContext, RowGestures } from '../lib/row-gestures.js'
import {
  addOptionAndPick,
  createNodeAndPick,
  createTaggedAndPick,
  draftOverPick,
  isMadeEmpty,
  isOptionName,
  optionNamedBy,
  pickValue,
  restoreValue,
  tagAndPick,
  type ValueRef,
} from '../services/property-picks.js'
import { PropertyValueSuggestAutocomplete } from './AutocompletePopups.js'
import { OutlineItem } from './OutlineItem.js'
import { TaskCheckbox } from './TaskCheckbox.js'
import { DatePropertyValue } from './DatePropertyValue.js'
import { useCollapseContext } from '../contexts/CollapseContext.js'

// A property value IS a block row. This file says only how it differs.
//
// It used to be 1,220 lines: a second row renderer, with its own editor, its
// own pill mode, its own mention and tag popups, its own tag chips, its own
// context menu and its own child outline. Every rule the app grew — role from
// block identity, the decoration contract, the settings rows, the shared
// menu, the overlay floor — routed around it, because it never entered any of
// them. That is CLAUDE.md §10 exactly: "whenever you reach for a parallel
// component, that's a refactor signal."
//
// What is left is the difference, and the difference is small:
//
//   - Enter adds a VALUE, Backspace removes one, move up/down reorders within
//     the field. A value is one entry in a property, not a position in the
//     tree — its block is orphan by design, so the tree readings of those
//     keystrokes have nothing to act on.
//   - A `date` value renders a picker and a `boolean` a checkbox, through the
//     decoration's content-cell slot.
//   - Saved values and a fixed Options list are offered as you type, and a
//     fixed property keeps only a pick (docs/plans/select-property-picker.md).
//     There the list is the one picker: `@` opens no mention list, and a
//     field whose values are nodes also lists the nodes outside its source,
//     which a pick gives the source's tag.
//   - A mismatch chip when the text does not parse as the declared type.
//   - The bullet hoists by the block's canonical path, because this row's
//     view ancestors run through whatever block holds the property.
//
// Everything else — the bullet, the pill, the clone diamond, the tags, the
// mention and tag popups, the reference badge, the references panel, the
// context menu, the child outline — comes from `OutlineItem`, and arrives
// here the day it is added there.

// The pick each value held when typing on it began, by value id. Typing on
// a pick rebinds the value onto a fresh draft, which remounts the row, so
// this outlives the row that started it. Read when the edit ends.
const replacing = new Map<string, ValueRef>()

/** The focus keeper's turn to bring the caret back is 60 ms; a cell it has not reached by now is not getting it. */
const LEAVE_AFTER_MS = 250

export interface PropertyValueOutlineItemProps {
  value: PropertyValue
  propertyId: string
  /** The block whose field this value is in. */
  holderId: string
  /** Null for an ad-hoc key, which has no definition to suggest from. */
  propertyDefId: string | null
  propertyType?: PrimitiveType
  propertyMulti: boolean
  /** What the definition accepts as a value. Absent means freeform. */
  propertyValuesMode?: ValuesMode
  /** Whether to offer values already used for this property. Absent means yes. */
  propertySuggestSaved?: boolean
  /** For Values · nodes: the tag a new node gets, from the source search. */
  propertySourceTag?: string | null
  /** For Values · nodes: whether the definition has a source search. Without one, any node. */
  propertyHasSource?: boolean
  /** What a Date cell shows of a value (docs/plans/date-display.md). Absent means both. */
  propertyDateShow?: DateShow
  siblingValues: PropertyValue[]
  selfIndex: number
  onAddValue: (propertyId: string, value: string, refBlockId: string | null) => Promise<PropertyValue>
  onRemoveValue: (valueId: string, propertyId: string) => Promise<void>
  onReorderValues: (propertyId: string, valueIds: string[]) => Promise<void>
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  ancestorIds: string[]
  /** This row removed the field's last value; the field decides where the caret goes. */
  onLastValueRemoved?: () => void
  /** A pick swapped the value's block, and the row with it: the field puts the caret back on the new row. */
  onPicked?: (() => void) | undefined
  /** A Date value the user just made: its picker opens as the cell mounts. */
  openPickerOnMount?: boolean
  /** What was typed on the empty row, for that picker's "Type a date". */
  pickerSeed?: string
  /** Back along the table row to the field's name: ← at the start. */
  onToName?: (() => void) | undefined
  /** A tick can happen on the holder: a Date value's picker offers a repeat (DT4). */
  repeatable?: boolean | undefined
  /** The nodes the node's text links that the property is offered and doesn't hold: first in the list while nothing is typed (backlog #1784). */
  offered?: readonly string[] | undefined
}

export function PropertyValueOutlineItem(props: PropertyValueOutlineItemProps) {
  const blockId = present(props.value.refBlockId)
  const { block } = useBlock(blockId)

  // Don't render the row until the block is loaded — the editor seeds its
  // content on mount only. But returning null collapses the value cell to its
  // min-height for one frame, which reads as a visible jerk in the property
  // table when a value is added or its refBlockId is retargeted (suggestion
  // pick, sole-link → clone). Render an empty placeholder row instead so the
  // cell keeps its height.
  if (!block) return <div className="outline-item" aria-hidden="true"><div className="outline-item-row" /></div>

  return <PropertyValueRow {...props} block={block} />
}

function PropertyValueRow({
  value,
  propertyId,
  holderId,
  propertyDefId,
  propertyType,
  propertyMulti,
  propertyValuesMode,
  propertySuggestSaved,
  openPickerOnMount = false,
  pickerSeed = '',
  propertySourceTag = null,
  propertyHasSource = false,
  propertyDateShow = 'both',
  siblingValues,
  selfIndex,
  onAddValue,
  onRemoveValue,
  onReorderValues,
  onHoist,
  ancestorIds,
  onLastValueRemoved,
  onPicked,
  onToName,
  repeatable = false,
  offered,
  block,
}: PropertyValueOutlineItemProps & { block: Block }) {
  const blockId = block.id
  const ctx = useOutlinerContext()
  const { bump } = useDataVersion()
  const isProcessing = useRef(false)

  // `date` gets a picker, `boolean` a checkbox. Every other primitive type
  // falls through to the ordinary editable so the user can type freely or
  // @-mention a block, and a mismatch is reported as a chip. A gating input
  // fought rule §10's intent that a value field behaves like block content.
  const isDate = propertyType === 'date'
  const isBoolean = propertyType === 'boolean'
  const typedCell = isDate || isBoolean

  // Both constraints are DECLARED, and both are then gated on the TYPE. A
  // declaration that does not bind is still stored — retyping a fixed
  // property to `date` keeps `:VALUES: fixed` and its Options container — it
  // simply stops being enforced, and comes back the moment the type does.
  //
  // They arrive as props rather than from `usePropertyDefinitions`, which
  // would fetch every definition in the workspace once per value row and
  // again on every data-version bump.
  // Fixed options and a field whose values are nodes both keep only a pick;
  // they differ in where the choices come from and what a new name becomes.
  const optionsConstrained = keepsOnlyAPick(propertyType, propertyValuesMode)
  const nodes = picksNodes(propertyType, propertyValuesMode)
  // A field whose values are nodes, with no source search, takes any node, found as you type.
  const anyNode = nodes && !propertyHasSource
  const suggestSaved = (propertySuggestSaved ?? true) && suggestionsApply(propertyType, propertyValuesMode)
  // Typed into since the cell took focus. A fixed property checks only an
  // edit, so a value saved before it was fixed stays until it is changed.
  const edited = useRef(false)
  // What the cell held when it was entered, with the node it held: a pick
  // that replaces that node lists it in the Trash with this text, the
  // letters typed to find the pick left out (2026-11-20).
  const entered = useRef<EnteredCell | null>(null)
  // A value that is its node's only place is the node (exact-clones.md,
  // decision 8): the cell's editor was entered holding its name, and no draft
  // stands over a pick. Typing renames it, and leaving keeps it, as in a
  // Freeform cell (docs/plans/one-field-type-for-writing.md, step 10).
  const renaming = useCallback(
    () => nodes && entered.current !== null && entered.current.blockId === blockId && entered.current.content.trim() !== '' && !replacing.has(value.id),
    [nodes, blockId, value.id],
  )

  // ---- gestures the field owns ------------------------------------------

  // Remove the value and hand the caret to its neighbour in the same field:
  // the value before it, else the one after. A field left empty hands it to
  // its own + row (see PropertyField).
  //
  // Every removal routes here — Enter or Backspace on an empty cell,
  // Cmd/Ctrl+Backspace, the pill's second Backspace and the context menu's
  // Delete. Cmd/Ctrl+Backspace has to: the browser's native line-delete
  // would clear the BACKING block's content, and for a ref-valued property
  // pointing at a block with other renderings (`Album.artist → [[Bowie]]`)
  // that erasure propagates everywhere Bowie appears.
  const removeValue = useCallback(() => {
    if (isProcessing.current) return
    isProcessing.current = true
    try {
      const prev = siblingValues[selfIndex - 1]
      const neighbour = prev ?? siblingValues[selfIndex + 1]
      const target = neighbour ? siblingValueFocusable(value.id, neighbour.id) : null
      if (!neighbour) onLastValueRemoved?.()
      void onRemoveValue(value.id, propertyId)
      bump()
      if (target) requestAnimationFrame(() => { focusRowEdge(target, prev ? 'right' : 'left') })
    } finally {
      requestAnimationFrame(() => { isProcessing.current = false })
    }
  }, [siblingValues, selfIndex, value.id, propertyId, onRemoveValue, onLastValueRemoved, bump])

  // Enter, read against the property instead of the tree.
  //  • caret at start        → empty sibling value above (multi only); a
  //    selection from the start is cut out, the value keeps what followed it
  //  • visible children      → save head; tail becomes the first child
  //  • no visible children   → sibling value after (multi), else nothing
  const handleEnter = useCallback(
    async (head: string, tail: string, row: RowContext) => {
      if (isProcessing.current) return
      isProcessing.current = true
      try {
        if (head === '') {
          if (!propertyMulti) return
          // One undo step: the empty value above and the value's own text.
          await historyStore.batch('enter-split', async () => {
            // Orphan block — see PropertyField for the rationale.
            const newBlock = await localDataService.createBlock(
              '',
              null,
              null,
              generateKeyBetween(null, null),
            )
            const newVal = await onAddValue(propertyId, '', newBlock.block.id)
            const newOrder = [...siblingValues.map(v => v.id)]
            newOrder.splice(selfIndex, 0, newVal.id)
            await onReorderValues(propertyId, newOrder)
            // A selection from the start was cut out, as in a plain row: the
            // value keeps what followed it (`cutsStart` in OutlineItem).
            if (tail !== row.content) await localDataService.updateBlock(blockId, tail, null)
          }, value.id)
          bump()
          // Cursor stays in the current value; don't refocus.
          return
        }

        if (row.hasChildren && !row.collapsed) {
          if (head !== row.content) {
            await localDataService.updateBlock(blockId, head, null)
          }
          const firstChildPos = row.children[0]?.placement.position ?? null
          const newItem = await localDataService.createBlock(
            tail,
            null,
            blockId,
            generateKeyBetween(null, firstChildPos),
          )
          ctx.requestFocus(newItem.block.id)
          bump()
          return
        }

        // Non-multi with no visible children → nothing sensible to do. A
        // child would surprise; a sibling value is not permitted.
        if (!propertyMulti) return

        if (head !== row.content) {
          await localDataService.updateBlock(blockId, head, null)
        }
        const newBlock = await localDataService.createBlock(
          tail,
          null,
          null,
          generateKeyBetween(null, null),
        )
        const newVal = await onAddValue(propertyId, tail, newBlock.block.id)
        const newOrder = [...siblingValues.map(v => v.id)]
        newOrder.splice(selfIndex + 1, 0, newVal.id)
        void onReorderValues(propertyId, newOrder)
        ctx.requestFocus(newBlock.block.id)
        bump()
      } finally {
        isProcessing.current = false
      }
    },
    [blockId, propertyId, propertyMulti, siblingValues, selfIndex, onAddValue, onReorderValues, ctx, bump, value.id],
  )

  const { ensureExpanded } = useCollapseContext()
  const handleShiftEnter = useCallback(async (row: RowContext) => {
    if (isProcessing.current) return
    isProcessing.current = true
    try {
      // A value keeps children (FD5, docs/plans/fields.md): one that is no
      // node of its own is written as a heading under its holder, its
      // children under it; one that points at a node adds to that node,
      // written where it lives. A Date's block holds its stamp, and its
      // bullet opens its day: it keeps none.
      if (propertyType === 'date') {
        ringRowBell(document.activeElement)
        return
      }
      const firstChildPos = row.children[0]?.placement.position ?? null
      const newItem = await localDataService.createBlock(
        '',
        null,
        blockId,
        generateKeyBetween(null, firstChildPos),
      )
      // A value's children start folded (`propvalue:` keys), so the row
      // opens on the child it just got, as a tree row does; closed, the
      // child never showed and never took the caret (review, 2026-10-09).
      ensureExpanded(`propvalue:${value.id}`)
      ctx.requestFocus(newItem.block.id)
      bump()
    } finally {
      isProcessing.current = false
    }
  }, [blockId, propertyType, ctx, bump, ensureExpanded, value.id])

  // Cmd+Shift+↑/↓ among the field's values; at either end, the bell (every
  // no-op move rings, your third look of 2026-10-09).
  const handleMoveUp = useCallback(() => {
    if (selfIndex <= 0) { ringRowBell(document.activeElement); return }
    const ids = siblingValues.map(v => v.id)
    ;[ids[selfIndex - 1], ids[selfIndex]] = [present(ids[selfIndex]), present(ids[selfIndex - 1])]
    void onReorderValues(propertyId, ids)
  }, [selfIndex, siblingValues, propertyId, onReorderValues])

  const handleMoveDown = useCallback(() => {
    if (selfIndex >= siblingValues.length - 1) { ringRowBell(document.activeElement); return }
    const ids = siblingValues.map(v => v.id)
    ;[ids[selfIndex], ids[selfIndex + 1]] = [present(ids[selfIndex + 1]), present(ids[selfIndex])]
    void onReorderValues(propertyId, ids)
  }, [selfIndex, siblingValues, propertyId, onReorderValues])

  // Blur policy. The tree auto-trashes an empty block and converts a sole link into a clone; a field
  // removes the empty VALUE and rebinds the sole link, the same two intentions against a property. The rebind is a
  // pick's, the node it leaves in the Trash as entered, with its rows (#70), and one step with the typing (#1928).
  const handleBlur = useCallback(async (content: string, row: RowContext) => {
    setIsFocused(false)
    if (isProcessing.current) return
    if (row.hasChildren) return
    // A fixed property keeps only a pick. An edit that ends on an option's
    // name, or on a link to one, picks it; anything else is dropped, and the
    // value goes back to what it held before the edit.
    const from = replacing.get(value.id)
    if (optionsConstrained && !renaming() && propertyDefId !== null && (edited.current || from)) {
      edited.current = false
      replacing.delete(value.id)
      isProcessing.current = true
      try {
        const option = await optionNamedBy(propertyDefId, propertyType, propertyValuesMode, content)
        if (option) await pickValue(value.id, from, option)
        else if (from) await restoreValue(value.id, from)
        else if (row.tags.length === 0) void onRemoveValue(value.id, propertyId)
        bump()
      } finally {
        requestAnimationFrame(() => { isProcessing.current = false })
      }
      return
    }
    // A tagged value is not auto-removed: a tag is meaningful state worth
    // keeping even with no text.
    if (content.length === 0 && row.tags.length === 0) {
      isProcessing.current = true
      try {
        void onRemoveValue(value.id, propertyId)
        bump()
      } finally {
        requestAnimationFrame(() => { isProcessing.current = false })
      }
      return
    }
    const soleLink = parseSoleLink(content)
    if (soleLink && soleLink.id !== blockId) {
      try {
        await rebindTypedLink(value.id, blockId, soleLink, entered.current)
        bump()
      } catch {
        // why: target may be missing or trashed — leave the value as-is.
      }
    }
  }, [blockId, value.id, propertyId, propertyDefId, optionsConstrained, renaming, onRemoveValue, bump, propertyType, propertyValuesMode])

  // An undo of a first pick lands the value on an empty block, which leaving
  // the cell removes (the blur above). A click that comes before the caret is
  // back in the cell leaves nothing to blur: the value stayed, and was written
  // as an empty heading (01a20ee7-adb5). So a cell that mounts on one removes
  // its value as soon as the caret is known to be elsewhere: at once when it
  // is on another row, and when it is on none, after the focus keeper's turn
  // to bring it here (`useFocusKeeper`, 60 ms), unless it came.
  const leaveRef = useRef({ remove: onRemoveValue, propertyId, bump })
  leaveRef.current = { remove: onRemoveValue, propertyId, bump }
  const valueId = value.id
  const leavePending = useRef<(() => void) | null>(null)
  const emptyOnMount = optionsConstrained && block.content === '' && isMadeEmpty(blockId)
  useEffect(() => {
    if (!emptyOnMount) return
    const inCell = () =>
      document.querySelector(`[data-property-value-id="${CSS.escape(valueId)}"]`)?.contains(document.activeElement) ?? false
    const leave = () => {
      if (inCell()) return
      const { remove, propertyId: pid, bump: bumpNow } = leaveRef.current
      void remove(valueId, pid)
      bumpNow()
    }
    const a = document.activeElement
    if (a !== null && a !== document.body && a !== document.documentElement) {
      leave()
      return
    }
    leavePending.current = leave
    // The caret coming back hands the cell to its blur, which removes the value.
    const came = () => { if (inCell()) leavePending.current = null }
    document.addEventListener('focusin', came)
    const timer = window.setTimeout(() => {
      leavePending.current = null
      leave()
    }, LEAVE_AFTER_MS)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('focusin', came)
    }
  }, [emptyOnMount, valueId])
  // A cell that goes (the page changes) inside that window never reaches its
  // timer: the empty value would stay and be written (01a2170f-8288). Its
  // unmount runs the leave, unless the caret came into the cell or the value
  // is no longer empty, which clear it.
  useEffect(() => {
    if (!emptyOnMount) leavePending.current = null
  }, [emptyOnMount])
  useEffect(() => () => {
    const pending = leavePending.current
    leavePending.current = null
    pending?.()
  }, [])

  // Typing against a pill. The tree reifies by retargeting the placement onto
  // a new wrapper block; a field rebinds the VALUE at one. The wrapper is an
  // orphan, like every value block: the pill came from the bound block having
  // two renderings, and a wrapper placed in Library would have two as well —
  // it came back as a pill, so each further key reified again and left one
  // more wrapper in Library. A single history batch, so Cmd+Z reverses the
  // create and the rebind as one operation.
  const handleReifyOnType = useCallback(
    async (char: string, side: 'left' | 'right', row: RowContext) => {
      // On a fixed property a pick is replaced, never written beside: the
      // character starts a draft with the list open, and the pick comes back
      // if the edit ends without another.
      if (optionsConstrained) {
        if (!replacing.has(value.id)) {
          replacing.set(value.id, { id: blockId, label: contentToPlainText(row.content) })
        }
        const draft = await draftOverPick(value.id, char)
        bump()
        ctx.requestFocus(draft.id, 1)
        return
      }
      await historyStore.batch('reify-property-value-on-type', async () => {
        const label = contentToPlainText(row.content)
        const link = formatOrgLink(blockId, label)
        const wrapperContent = reifiedPillContent(char, link, side)
        const wrapper = await localDataService.createBlock(
          wrapperContent,
          null,
          null,
          generateKeyBetween(null, null),
        )
        await recordRebindPropertyValueRef(
          value.id,
          blockId,
          label,
          wrapper.block.id,
          contentToPlainText(wrapperContent),
        )
        // Global, like every other rebind here. The field refetches on its
        // holder's `properties:` topic, which this row cannot name; the
        // `block-property-values:` topic it used to bump has no subscriber,
        // so the rebind landed and the cell kept showing the old pill.
        bump()
        // Prepend puts the caret at offset 1, right after the typed char;
        // append leaves it at the end. Folded into the registered focusFn at
        // mount time, so the caret lands atomically with focus.
        ctx.requestFocus(wrapper.block.id, side === 'left' ? 1 : undefined)
      }, value.id)
    },
    [value.id, blockId, optionsConstrained, bump, ctx],
  )

  // The bullet opens the value as a link does: a jump, with no path
  // (docs/plans/library-out-of-paths.md, §1). The holder isn't the value's
  // parent, so a path through it would make "up" and the title's menu act on
  // a place the value isn't in.
  const handleBulletHoist = useCallback((id: string) => {
    onHoist(id, [])
  }, [onHoist])

  // A Date value's bullet opens the day it starts on, as its link does
  // (docs/plans/datetime.md, DT1): its own block holds only the stamp.
  const openDateDay = useCallback(() => {
    const v = parseDateValue(value.value)
    if (v === null) return
    void localDataService.getOrCreateDate(v.start.y, v.start.m, v.start.d).then(path => { onHoist(path.dayId, []) })
  }, [value.value, onHoist])

  // ---- saved values and fixed options -----------------------------------

  const [isFocused, setIsFocused] = useState(false)
  const [currentText, setCurrentText] = useState(block.content)

  // The list is open while the editor holds the caret, and the row's blur is
  // not enough to say when it stops. A pick mounts this row with the caret in
  // its editor, which then gives way to the picked node's pill inside a React
  // commit, where React drops the blur: the list stayed open on the typed
  // name, offering the other nodes it finds, and no click elsewhere closed
  // it. So after any focus change the row asks where the caret went.
  const focusedEditor = useRef<Element | null>(null)
  useEffect(() => {
    if (!isFocused) return
    let frame = 0
    const check = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== focusedEditor.current) setIsFocused(false)
      })
    }
    document.addEventListener('focusout', check, true)
    return () => {
      document.removeEventListener('focusout', check, true)
      cancelAnimationFrame(frame)
    }
  }, [isFocused])

  const wantSuggestions = isFocused && parseSoleLink(currentText) === null
  const { options: resolvedOptions, answered: optionsAnswered } = useResolvedOptions(
    wantSuggestions && optionsConstrained && !anyNode ? propertyDefId : null,
    propertyType,
    propertyValuesMode,
  )
  // A cell that keeps only a pick opens no mention list, so an `@` typed
  // there out of habit is no part of the name.
  const typedName = contentToPlainText(currentText).trim().replace(/^@+\s*/, '')
  const typedWords = useMemo(() => searchWords(typedName), [typedName])
  // Any node: the search an @-mention runs, on what has been typed.
  // A field's suggestions take what the words find alone: Enter can pick the
  // first one unasked, so no row a typo found comes in (S5).
  const anyNodeAnswered = useRef(false)
  const { results: anyNodeFound, answeredFor: anyNodeAnsweredFor } = useSearchBlocksRead(
    wantSuggestions && anyNode ? typedName : null,
    // The block whose field this is is never its own value (spec §5.5): left
    // out of the nodes edited last, and of what a typed name finds.
    holderId,
    true,
  )
  const anyNodeResults = useMemo(() => anyNodeFound.filter((r) => r.near === undefined), [anyNodeFound])
  const choices = useMemo(
    () => (anyNode ? anyNodeResults.map(r => r.block) : resolvedOptions.map(ro => ro.block.block)),
    [anyNode, anyNodeResults, resolvedOptions],
  )
  const ambientQuery = wantSuggestions && suggestSaved ? (optionsConstrained ? typedName : currentText) : ''
  const ambientRead = usePropertyValueSuggestions(
    propertyDefId ?? '',
    ambientQuery,
    blockId,
    wantSuggestions && suggestSaved && propertyDefId !== null,
  )
  const ambientSuggestResults = ambientRead.results
  const suggestResults = useMemo(() => {
    if (!optionsConstrained) return ambientSuggestResults
    // The search has matched them on what was typed already. The options by
    // the search rule's match alone (S5): Enter can pick the first unasked.
    // While nothing is typed, the nodes the node's text links come first.
    const options = offeredFirst(anyNode
      ? choices.filter(b => b.id !== blockId)
      : rankByWords(choices.filter(b => b.id !== blockId), typedName, b => contentToPlainText(b.content ?? ''), 0).map(r => r.item), typedName === '' ? (offered ?? []) : [], b => b.id)
    if (!suggestSaved) return options
    // Options first, then saved values not already among them. Picking one of
    // those does NOT append it to Options: a "fixed" property that grows its
    // own option list is the inference trap coming back through the editor.
    const seen = new Set(options.map(b => b.id))
    return [...options, ...ambientSuggestResults.filter(b => !seen.has(b.id))]
  }, [optionsConstrained, suggestSaved, ambientSuggestResults, choices, anyNode, typedName, blockId, offered])

  // A field whose values are nodes, whose source asks for a tag, also lists the other nodes
  // whose text starts with the typed name, after its own: "Porto" offers
  // Porto or Porto Alegre, never Piloto no Porto (your answer of
  // 2026-11-13; any row holding the word came before). A pick gives one the tag, which
  // puts it among the source's results. Without them a node made inline and
  // never tagged was offered only as a new node of the same name, and the
  // @-mention that found it was dropped when the cell was left.
  const offersOutside = nodes && propertySourceTag !== null
  const outsideFound = useSearchBlocks(wantSuggestions && offersOutside && typedName !== '' ? typedName : null)
  const outsideResults = useMemo(() => {
    if (!offersOutside) return []
    const listed = new Set([...choices, ...suggestResults].map(b => b.id))
    return outsideFound
      .filter(r =>
        // What the words find alone, as the field's own suggestions (S5),
        // its text starting with them, by the search rule's own test.
        r.near === undefined &&
        startsWithWords(searchWords(contentToPlainText(r.block.content)), typedWords) &&
        r.block.id !== blockId &&
        // The block whose field this is: "1:1 Joana" finds itself by name,
        // and is updated last, so it came first, where Enter picks.
        r.block.id !== holderId &&
        !listed.has(r.block.id) &&
        // A node, with a place: a value's own block has none.
        r.placementCount > 0 &&
        !ANCHOR_BLOCK_IDS.has(r.block.id) &&
        // Nothing under Tags or Properties: a template's row or an option
        // takes no tag.
        !(r.ancestors ?? []).some(a => a.blockId === TAGS_BLOCK_ID || a.blockId === PROPERTIES_BLOCK_ID))
      .map(r => r.block)
  }, [offersOutside, outsideFound, choices, suggestResults, blockId, holderId, typedWords])

  // A name that is none of the choices is offered as a new one, last in the
  // list. A fixed property adds it to Options. A field whose values are nodes makes a node:
  // with its source's tag when the source asks for one, plain when there is
  // no source (any node), and none for a source that asks for no tag, since
  // the node would never be among its results.
  const offersNew = !nodes || anyNode || propertySourceTag !== null
  // "New" is offered once the read of the choices has answered for this
  // focus. Before it, the choices are empty because nothing was read, and a
  // name that is already a node showed as new for a frame or two (01a1f9f8).
  // An any-node field with nothing typed lists the nodes edited last, and
  // "New" needs a typed name, so it has no wait.
  // The options and the nodes paths read once per focus.
  // Any-node: the first answer since this focus, for any query. After it,
  // typing shows "New" at once, as before.
  if (!isFocused) anyNodeAnswered.current = false
  else if (anyNodeAnsweredFor !== null && anyNodeAnsweredFor !== '') anyNodeAnswered.current = true
  const choicesAnswered = anyNode ? typedName === '' || anyNodeAnswered.current : optionsAnswered
  const newOptionName =
    optionsConstrained &&
    choicesAnswered &&
    propertyDefId !== null &&
    offersNew &&
    typedName !== '' &&
    parseSoleLink(currentText) === null &&
    !isOptionName(choices, typedName)
      ? typedName
      : null
  // The rows the arrows walk: the new option first (-1), as the @ menu's
  // Create row, then the field's own matches, then the nodes outside, which
  // the arrows alone reach, so Enter never tags one unasked (your answer of
  // 2026-11-13). The highlight starts on the first own match, or on the
  // new option when there is none.
  const outsideStart = suggestResults.length
  const lastIndex = outsideStart + outsideResults.length - 1
  const firstIndex = newOptionName !== null ? -1 : 0
  // An any-node field with nothing typed lists the nodes edited last with
  // none highlighted: Enter picks none the person never moved to.
  const startIndex = anyNode && typedName === '' ? -1 : suggestResults.length > 0 || newOptionName === null ? 0 : -1
  const suggestRowCount = outsideStart + outsideResults.length + (newOptionName !== null ? 1 : 0)

  // The highlight an arrow key moved, held with the lists it moved in. The
  // popup captures Enter only once the user has moved into the list with
  // an arrow key. Without the gate, focusing an already-bound value — where
  // the popup shows the value's own block as a match, the resting state for
  // anything filled in — would let Enter rebind instead of falling through to
  // `handleEnter`, which on a multi-value property is the only way to grow a
  // sibling. A fresh result set starts over, read in the render itself: reset
  // by an effect, which runs after the frame is painted, an Enter between the
  // two took the last list's highlight, a row the new list doesn't have, and
  // did nothing (fixed-options-picker.spec.ts, about one run in three).
  const [moved, setMoved] = useState<{ index: number; results: Block[]; outside: Block[]; start: number } | null>(null)
  const suggestNavigated =
    moved !== null && moved.results === suggestResults && moved.outside === outsideResults && moved.start === startIndex
  const selectedSuggestIndex = suggestNavigated ? moved.index : startIndex
  const moveTo = (index: number) => { setMoved({ index, results: suggestResults, outside: outsideResults, start: startIndex }) }

  // A single field of fixed options opens its list at a press on its pick
  // (your Inbox, 2026-11-18), so another option replaces it with one more
  // click. The list is what the cell's editor lists with nothing typed: the
  // options but the pick, then the saved values. The pill keeps the focus
  // and its keys: a character starts a draft over the pick with the list
  // filtered, and Backspace clears the field, as before. ↑, ↓, Enter and
  // Escape are the list's while it shows (`handlePillKeyDown`).
  const opensOnPress = optionsConstrained && !nodes && !propertyMulti && propertyDefId !== null
  const openedOnPill = useRef(false)
  const pressPill = useCallback((widget: HTMLElement) => {
    // A second press on the pill closes the list it opened.
    if (isFocused && openedOnPill.current) {
      openedOnPill.current = false
      setIsFocused(false)
      return
    }
    openedOnPill.current = true
    focusedEditor.current = widget
    edited.current = false
    setMoved(null)
    setCurrentText('')
    setIsFocused(true)
  }, [isFocused])

  // A pick ends the edit, and closes the list at once: while the pick saved,
  // it offered the typed name as a new node.
  const applySuggestion = useCallback(async (b: Block) => {
    setIsFocused(false)
    isProcessing.current = true
    const constrained = optionsConstrained && !renaming()
    try {
      // Undo goes back to the pick this replaced: the one typing replaced,
      // or the pill's own when its list was opened by a press. With none, a
      // freeform value gets its typed text back; a fixed one keeps no text.
      const prior =
        replacing.get(value.id) ??
        (openedOnPill.current
          ? { id: blockId, label: contentToPlainText(block.content) }
          : constrained ? undefined : { id: blockId, label: currentText })
      openedOnPill.current = false
      // A freeform draft's typing is a step of its own, before the pick.
      if (!constrained) flushTextEdit()
      replacing.delete(value.id)
      edited.current = false
      // Only while the cell holds the node it was entered with: typing on a
      // pick made a draft of its own, which goes with no entry.
      await pickValue(value.id, prior, b, enteredOn(entered.current, blockId))
      onPicked?.()
      bump()
    } finally {
      requestAnimationFrame(() => { isProcessing.current = false })
    }
  }, [value.id, blockId, block.content, currentText, optionsConstrained, renaming, bump, onPicked])

  const pickOutside = useCallback(async (b: Block) => {
    if (propertySourceTag === null) return
    setIsFocused(false)
    isProcessing.current = true
    try {
      await tagAndPick(value.id, propertySourceTag, b, replacing.get(value.id))
      replacing.delete(value.id)
      edited.current = false
      onPicked?.()
      bump()
    } finally {
      requestAnimationFrame(() => { isProcessing.current = false })
    }
  }, [propertySourceTag, value.id, bump, onPicked])

  const addOption = useCallback(async (name: string) => {
    if (propertyDefId === null) return
    setIsFocused(false)
    isProcessing.current = true
    try {
      const prior = replacing.get(value.id)
      if (nodes && propertySourceTag !== null) {
        await createTaggedAndPick(value.id, propertySourceTag, name, prior)
        replacing.delete(value.id)
        edited.current = false
      } else if (anyNode) {
        await createNodeAndPick(value.id, name, prior)
        replacing.delete(value.id)
        edited.current = false
      } else if (await addOptionAndPick(value.id, propertyDefId, name, prior)) {
        replacing.delete(value.id)
        edited.current = false
      }
      onPicked?.()
      bump()
    } finally {
      requestAnimationFrame(() => { isProcessing.current = false })
    }
  }, [propertyDefId, value.id, nodes, anyNode, propertySourceTag, bump, onPicked])

  const suggestOpen = useCallback(
    (row: RowContext) =>
      isFocused && !row.mentionActive && !row.tagActive && suggestRowCount > 0,
    [isFocused, suggestRowCount],
  )

  // A fixed property has nothing to keep but a pick, so once a name is typed
  // Enter picks the highlighted row, with no arrow key first.
  const enterPicks = optionsConstrained && typedName !== '' && !renaming()

  // Every list the Enter reads has answered for the text now typed. The
  // lists fill a beat after the last key (150 ms for a node search, 100 ms
  // for saved values), and one still holding the answer to older text must
  // pick nothing. An Enter in that beat waits for the answer (`enterWaits`).
  const listsAnswered =
    (anyNode ? anyNodeAnsweredFor === typedName : optionsAnswered) &&
    (!(wantSuggestions && suggestSaved && propertyDefId !== null) || ambientRead.answeredFor === ambientQuery)
  const [enterWaits, setEnterWaits] = useState(false)

  // What Enter does with the list in front of it: the highlighted row (the
  // first one unless an arrow moved), a node outside the field's own, or the
  // new name. False when it has nothing to pick.
  const pickWithEnter = useCallback((): boolean => {
    const b = suggestResults[selectedSuggestIndex]
    if (b) {
      void applySuggestion(b)
      return true
    }
    const outside = outsideResults[selectedSuggestIndex - outsideStart]
    if (outside) {
      void pickOutside(outside)
      return true
    }
    if (newOptionName !== null && selectedSuggestIndex === -1) {
      void addOption(newOptionName)
      return true
    }
    return false
  }, [suggestResults, selectedSuggestIndex, outsideResults, outsideStart, newOptionName, applySuggestion, pickOutside, addOption])

  // The Enter that waited runs once the lists answer for the text then typed.
  // Typing after it keeps it waiting: a key's input can reach the cell after
  // the Enter's own keydown (the pill hands its first character to an editor
  // that mounts a frame later), so the Enter is the last key either way. It
  // is dropped when the caret leaves or on Escape.
  useEffect(() => {
    if (!enterWaits) return
    if (!isFocused) { setEnterWaits(false); return }
    if (!listsAnswered) return
    setEnterWaits(false)
    pickWithEnter()
  }, [enterWaits, isFocused, listsAnswered, pickWithEnter])

  const handleEditorKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, row: RowContext): boolean => {
      // Back along the table row to the field's name, the way → came here:
      // ← with the caret at the very start. Shift+Tab is the outline's
      // outdent, which rings on a value (your answer, 2026-10-13).
      if (onToName && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'ArrowLeft' && !e.shiftKey && caretAtStart(e.currentTarget)) {
          e.preventDefault()
          onToName()
          return true
        }
      }
      // An Enter before the lists have answered for the typed text waits for
      // the answer, then picks as it would have with the list there.
      if (
        e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
        isFocused && enterPicks && !listsAnswered && !row.mentionActive && !row.tagActive
      ) {
        e.preventDefault()
        setEnterWaits(true)
        return true
      }
      if (!suggestOpen(row)) return false
      const to = arrowIndex(e.key, selectedSuggestIndex, firstIndex, lastIndex, true)
      if (to !== null) {
        e.preventDefault()
        moveTo(to)
        return true
      }
      if (e.key === 'Enter' && (suggestNavigated || enterPicks)) {
        if (pickWithEnter()) {
          e.preventDefault()
          return true
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setEnterWaits(false)
        setIsFocused(false)
        return true
      }
      return false
    },
    [
      suggestOpen, selectedSuggestIndex, suggestNavigated, firstIndex, lastIndex,
      enterPicks, listsAnswered, isFocused, pickWithEnter,
    ],
  )

  // The keys of the list a press on the pill opened. The highlight shows on
  // the first row, and with no name typed and no sibling to add, Enter picks
  // it. Modified keys stay the pill's: Cmd+Shift+↑/↓ move the value.
  const handlePillKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>): boolean => {
    if (!isFocused || !openedOnPill.current || suggestRowCount === 0) return false
    if (e.metaKey || e.ctrlKey || e.altKey) return false
    const to = arrowIndex(e.key, selectedSuggestIndex, firstIndex, lastIndex, false)
    if (to !== null) {
      e.preventDefault()
      moveTo(to)
      return true
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const b = suggestResults[selectedSuggestIndex]
      if (!b) return false
      e.preventDefault()
      void applySuggestion(b)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      openedOnPill.current = false
      setIsFocused(false)
      return true
    }
    return false
  }, [isFocused, suggestRowCount, firstIndex, lastIndex, selectedSuggestIndex, suggestResults, applySuggestion])

  // ---- the row ----------------------------------------------------------

  const gestures: RowGestures = useMemo(() => ({
    onEnter: handleEnter,
    onEnterEmpty: removeValue,
    onShiftEnter: handleShiftEnter,
    onBackspaceEmpty: removeValue,
    onMoveUp: handleMoveUp,
    onMoveDown: handleMoveDown,
    onDelete: removeValue,
    onBlur: handleBlur,
    onReifyOnType: handleReifyOnType,
    onBulletHoist: isDate ? openDateDay : handleBulletHoist,
    onEditorKeyDown: handleEditorKeyDown,
    ...(opensOnPress ? { onPillPress: pressPill, onPillKeyDown: handlePillKeyDown } : {}),
    ...(onToName ? { onPrevCell: onToName } : {}),
    // The saved values and Options filter on what is typed. The fold into
    // OutlineItem dropped this, so the list kept filtering on the text the
    // value had when the row mounted.
    onEditorFocus: (content) => {
      focusedEditor.current = document.activeElement
      entered.current = { blockId, content }
      openedOnPill.current = false
      setIsFocused(true)
      setCurrentText(content)
      edited.current = false
      // What a fixed cell's editor holds is a draft, thrown away when the
      // edit ends; the pick that ends it is the undo step.
      if (optionsConstrained && !renaming()) untrackTextEdits(blockId)
    },
    onEditorInput: (content) => {
      focusedEditor.current = document.activeElement
      setIsFocused(true)
      setCurrentText(content)
      edited.current = true
    },
    // A value is one cell: strip formatting AND collapse newlines so a
    // multi-line paste lands as a single value. Canonical link syntax —
    // what a copy of a pill or a chip holds — lands live (A3), persisted
    // through the editor's own input path.
    onPaste: (e) => {
      const text = e.clipboardData.getData('text/plain')
      if (text == null) return
      e.preventDefault()
      const line = text.replace(/[\r\n]+/g, ' ')
      if (line.includes('[[id:') || line.includes('[[file:')) {
        const editor = (e.target as HTMLElement).closest<HTMLElement>('.block-editor-input')
        if (editor) {
          insertContentAtCursor(editor, line)
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }))
          return
        }
      }
      document.execCommand('insertText', false, line)
    },
  }), [
    handleEnter, removeValue, handleShiftEnter, handleMoveUp, handleMoveDown,
    handleBlur, handleReifyOnType, handleBulletHoist, handleEditorKeyDown, isDate, openDateDay,
    optionsConstrained, blockId, onToName, opensOnPress, pressPill, handlePillKeyDown, renaming,
  ])

  const mismatchLabel = typeMismatchLabel(propertyType, block.content, block.kind)
  const decorationOverrides = {
    ...propertyValueRow({ pillable: !typedCell, mentions: !optionsConstrained, formula: takesFormula(propertyType, propertyValuesMode) }),
    // A date value stands for its day: a pill, the diamond, and a double
    // press on it opens the day; the row has nothing to expand
    // (docs/plans/datetime.md, the fifth look, which took decision 6 of
    // clones-pills-links.md, a plain link, back for value cells).
    ...(isDate ? { belowSlots: ['references' as const], cloneGlyph: parseDateValue(value.value) !== null } : {}),
    contentCell: isDate ? (
      <DatePropertyValue
        valueId={value.id}
        blockId={blockId}
        value={value.value}
        openOnMount={openPickerOnMount}
        seed={pickerSeed}
        onRemove={removeValue}
        onPrevCell={onToName}
        onMove={(direction) => { if (direction === 'up') handleMoveUp(); else handleMoveDown() }}
        repeatable={repeatable}
        repeat={value.repeat}
        show={propertyDateShow}
      />
    ) : isBoolean ? (
      <BooleanValueEditor blockId={blockId} initialValue={block.content} />
    ) : null,
    trailingChips: mismatchLabel
      ? [
          <span
            key="mismatch"
            className="property-value-type-mismatch row-inline-chip"
            title={propertyType === 'number'
              ? 'This property holds numbers, and this value isn’t one.'
              : 'This property holds true or false, and this value is neither.'}
          >
            {mismatchLabel}
          </span>,
        ]
      : [],
  }

  return (
    <OutlineItem
      item={{
        block,
        placement: null,
        placementCount: 0,
        propValueRefCount: 0,
        referenceCount: 0,
      }}
      propertyValueId={value.id}
      propertyId={propertyId}
      fieldHolderId={holderId}
      // No tree parent: a value block is orphan. `OutlineItem` reads this only
      // through `parentBlockId || null`, and every path that would move a row
      // within a parent is already guarded on the absent placement.
      parentBlockId=""
      grandparentBlockId={null}
      siblings={[]}
      selfIndex={0}
      ancestorIds={ancestorIds}
      onHoist={onHoist}
      // Scope collapse to THIS value rendering, so expanding Lardo inside
      // Rafael's `company` field doesn't also expand Lardo everywhere else.
      // The `propvalue:` prefix flips CollapseContext's default, so a
      // referenced subtree starts collapsed by convention.
      collapseKey={`propvalue:${value.id}`}
      decorationOverrides={decorationOverrides}
      rowGestures={gestures}
      rowExtrasAppend={(row) =>
        suggestOpen(row) ? (
          <PropertyValueSuggestAutocomplete
            results={suggestResults}
            selectedIndex={selectedSuggestIndex}
            onSelect={applySuggestion}
            outside={outsideResults.length === 0 || propertySourceTag === null ? null : {
              blocks: outsideResults,
              tag: displayTagName(propertySourceTag),
              onPick: (b) => { void pickOutside(b) },
            }}
            create={newOptionName === null ? null : {
              label: !nodes ? `Add "${newOptionName}" to options` : `New "${newOptionName}"`,
              ...(nodes && propertySourceTag !== null ? { tag: displayTagName(propertySourceTag) } : {}),
              onCreate: () => { void addOption(newOptionName) },
            }}
          />
        ) : null
      }
    />
  )
}

/** A collapsed caret at offset 0 of `el`. */
/** The suggestion ↓ or ↑ highlights from `at`, null for another key. ↑ from none stays at none with `upStays` (the typed value's list), else takes the first (the pill's). */
function arrowIndex(key: string, at: number, first: number, last: number, upStays: boolean): number | null {
  if (key === 'ArrowDown') return Math.max(first, Math.min(at + 1, last))
  if (key !== 'ArrowUp') return null
  const up = Math.max(at - 1, first)
  return upStays ? Math.min(at, up) : up
}

function caretAtStart(el: HTMLElement): boolean {
  const sel = window.getSelection()
  return sel !== null && sel.isCollapsed && getCursorOffset(el) === 0
}

// The editor or pill of another value in this value's field. Found by VALUE
// id, since a block id cannot say which rendering to land on: an Option is
// also a row in its property's Options list, and a shared value renders in
// every field that holds it. Starts from the focused rendering, so a holder
// shown in two panels hands the caret along inside the one being edited.
function siblingValueFocusable(valueId: string, siblingId: string): HTMLDivElement | null {
  const byValue = (id: string) => `[data-property-value-id="${id}"]`
  const self = document.activeElement?.closest(byValue(valueId)) ?? document.querySelector(byValue(valueId))
  const row = self?.closest('.property-field-values')?.querySelector(byValue(siblingId))
  return row ? rowFocusable(row) : null
}

// `boolean` is the one type with a genuinely different input: two states, no
// text to type. Everything else falls through to the ordinary editable.
function BooleanValueEditor({ blockId, initialValue }: { blockId: string; initialValue: string }) {
  const [value, setValue] = useState(initialValue)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleChange = useCallback((v: string) => {
    setValue(v)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    // Global once saved: a Boolean a tag maps the box onto ticks or unticks
    // it (T9), on a holder this cell cannot name.
    saveTimer.current = setTimeout(() => {
      void localDataService.updateBlock(blockId, v, null).then(() => { bridgeBump() })
    }, 300)
  }, [blockId])

  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current) }, [])

  return (
    <label className="typed-editor typed-editor-boolean">
      <TaskCheckbox className="typed-editor-boolean-check" state={value === 'true' ? 'done' : 'todo'} label="Value"
        onToggle={() => { handleChange(value === 'true' ? 'false' : 'true') }} />
    </label>
  )
}
