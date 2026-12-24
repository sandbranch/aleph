import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { BlockProperty, SavedAsset, SystemVariableId } from '@aleph/shared'
import { formatPropertyName, dateValueLabel, formatOrgFileLink, formulaCellKey, formulaOptionsOfNumbers, formulaShown, generateKeyBetween, hasFigure, resolveSystemVariable, nowDate } from '@aleph/shared'
import { useFormulaValue } from '../hooks/useFormulaValue.js'
import { useWorkspaceSetting } from '../lib/workspace-settings.js'
import { useBlock } from '../hooks/useBlock.js'
import { useEditedAt } from '../hooks/useEditedAt.js'
import { useShownCheck } from '../lib/shown-check.js'
import { localDataService } from '../services/local-data-service.js'
import { useDataVersion } from '../contexts/DataVersion.js'
import { focusRowEdge, rowFocusable, useOutlinerContext } from '../contexts/OutlinerContext.js'
import { PropertyValueOutlineItem, type PropertyValueOutlineItemProps } from './PropertyValueOutlineItem.js'
import { AddBlockRow } from './AddBlockRow.js'
import { BlockRowShell } from './BlockRowShell.js'
import { BlockBullet } from './BlockBullet.js'
import { typeHeldKeysInto } from '../lib/held-keys.js'
import { contentToPlainText } from '../lib/render-links.js'
import { fieldFocusKey } from '../lib/property-keys.js'
import { DatePickerTrigger } from './buttons/DatePickerTrigger.js'
import { useCollapseContext } from '../contexts/CollapseContext.js'

/** The handlers and the path the field hands on to each value's row as they are. */
type PassedToValues = 'onAddValue' | 'onRemoveValue' | 'onReorderValues' | 'onHoist' | 'ancestorIds'

interface PropertyFieldProps extends Pick<PropertyValueOutlineItemProps, PassedToValues> {
  property: BlockProperty
  /** The rendering this field sits in, for its + row's focus key. */
  placementId?: string | undefined
  /** The property definition's note, shown in the empty cell as help text. */
  helpText?: string | undefined
  /** Back along the table row to the field's name: ← at a value's start, and ← or Shift+Tab on the + row. */
  onToName?: (() => void) | undefined
  /** The field mounts with the caret on its + row: a tray chip opened it. */
  focusAddRowOnMount?: boolean | undefined
  /** A tick can happen on the holder: its Date values offer a repeat (DT4). */
  repeatable?: boolean | undefined
  /** At the empty row's end: the mark of the nodes the node's text links that it accepts (backlog #1784). */
  offerMark?: ReactNode
  /** Those nodes still linked that it doesn't hold: first in a value's list while nothing is typed. */
  offered?: readonly string[] | undefined
}

/** A note's first non-blank line, or nothing. */
function firstLine(note: string | undefined): string | undefined {
  const line = note?.split('\n').map(l => l.trim()).find(l => l !== '')
  return line === undefined || line === '' ? undefined : line
}

/** A time as a Date value with its hour, for its label. */
/**
 * A field set by a system variable (docs/plans/system-variables.md): the
 * variable's value for this block, read only, from its drawer's times. No
 * value is written.
 */
const noop = () => {}

function SystemFieldValue({ property, variable }: { property: BlockProperty; variable: SystemVariableId }) {
  const { block } = useBlock(property.blockId)
  // A write that moves only the holder's edited time raises no topic of its row, so Last edited reads the time from the store (#1910).
  const editedAt = useEditedAt(property.blockId, block?.updatedAt ?? 0)
  const labelOf = (times: { createdAt: number; updatedAt: number; closedAt?: number | null | undefined }) => {
    const value = resolveSystemVariable(variable, { createdAt: times.createdAt, updatedAt: times.updatedAt, closedAt: times.closedAt ?? null, now: nowDate() })
    // An open task's Task done has no value: the cell stays empty.
    return value === null ? '' : dateValueLabel(value, property.propertyDateShow)
  }
  const label = block === null ? '' : labelOf({ createdAt: block.createdAt, updatedAt: editedAt, closedAt: block.closedAt })
  // The time is left out of the row's own check (`stable()` in shown-check.ts), so the label is checked here.
  useShownCheck(block === null ? null : `the ${variable} field of ${property.blockId}`, async () => {
    const fresh = await localDataService.getBlock(property.blockId)
    return labelOf(fresh)
  }, label)
  return (
    <div className="property-field-values property-field-system" data-field-property-id={property.propertyId ?? undefined}>
      {/* The row every value is, with a bullet that does nothing: the time
          is Aleph's to set, so its row is drawn and not touched. */}
      <BlockRowShell
        bullet={
          <BlockBullet
            hasHiddenContent={false}
            collapsed={false}
            glyph="dot"
            onToggleCollapse={noop}
            onHoist={noop}
            inert
          />
        }
        content={<span className="property-field-system-time">{label}</span>}
      />
    </div>
  )
}

/** What a value still being worked out says (docs/voice-and-words.md, Formula error). */
const CALCULATING = 'Calculating…'
/** The hover of a value a formula sets. */
const SET_BY_FORMULA = 'Set by a formula'

/**
 * A property set by a formula (FX4, docs/plans/fx4-formulas-in-fields.md
 * 2.6): the value its formula works out for this node, read only, from the
 * keeper's cell under the node and the definition (`formulaCellKey`). No
 * value is written. On the row a time Aleph sets is drawn on, in its ink;
 * `…` while it is worked out, an error's token with its words on hover and
 * read aloud. Every change is at once (motion rules 1 and 6).
 */
function ComputedFieldValue({ property, definition }: { property: BlockProperty; definition: string }) {
  const kept = useFormulaValue(formulaCellKey(property.blockId, definition), undefined)
  const options = formulaOptionsOfNumbers(useWorkspaceSetting('numbers'))
  const shown = kept === undefined || 'pending' in kept ? null : formulaShown(kept.value, options)
  const name = formatPropertyName(property.key)
  const said = shown === null ? CALCULATING : shown.error === undefined ? shown.text : `${shown.error.code}. ${shown.error.words}`
  return (
    <div className="property-field-values property-field-system property-field-computed" data-field-property-id={definition}>
      <BlockRowShell
        bullet={<BlockBullet hasHiddenContent={false} collapsed={false} glyph="dot" onToggleCollapse={noop} onHoist={noop} inert />}
        content={
          <span
            className="property-field-system-time property-field-computed-value"
            data-formula-state={shown === null ? 'pending' : shown.error === undefined ? 'value' : 'error'}
            role="textbox"
            aria-readonly="true"
            aria-label={`${name}: ${said}${/[.…]$/u.test(said) ? '' : '.'} ${SET_BY_FORMULA}.`}
            title={shown?.error?.words ?? SET_BY_FORMULA}
          >
            {shown === null ? '…' : shown.text}
          </span>
        }
      />
    </div>
  )
}

export function PropertyField(props: PropertyFieldProps) {
  const setBy = props.property.propertySetBy
  if (setBy === null) return <ValuesField {...props} />
  // A formula's value is a cell of its own; the values stored before stay hidden.
  if (setBy === 'formula') return props.property.propertyId === null ? null : <ComputedFieldValue property={props.property} definition={props.property.propertyId} />
  return <SystemFieldValue property={props.property} variable={setBy} />
}

function ValuesField({
  property,
  placementId,
  helpText,
  onAddValue,
  onRemoveValue,
  onReorderValues,
  onHoist,
  ancestorIds,
  onToName,
  focusAddRowOnMount = false,
  repeatable = false,
  offerMark,
  offered,
}: PropertyFieldProps) {
  const { bump } = useDataVersion()
  const ctx = useOutlinerContext()
  const { ensureExpanded } = useCollapseContext()
  const isCreating = useRef(false)

  // Show the "+" affordance only when the field is truly empty. Once a
  // value exists, multi-value fields can grow via Enter inside an existing
  // value (PropertyValueOutlineItem.handleEnter), and a trailing "+" under
  // an already-filled field is visual noise that varied awkwardly between
  // single- and multi-value props.
  const isEmpty = property.values.length === 0
  // Stage 6: when the property is marked required on one of the block's
  // tags AND no value exists yet, surface the constraint in-place on
  // the empty add-row instead of as an out-of-band prompt.
  const showRequiredHint = isEmpty && property.isRequired === true

  // Removing a field's last value hands the caret to the field's + row, so
  // the replacement can be typed straight away. The row above would be the
  // key pill, where one more Backspace takes the property off the block.
  // Consumed by the + row's mount, then cleared: a field that empties any
  // other way (an empty value blurred away) must not pull focus here. A
  // field a tray chip opened starts with it set.
  const [focusAddRow, setFocusAddRow] = useState(focusAddRowOnMount)
  useEffect(() => {
    if (isEmpty && focusAddRow) setFocusAddRow(false)
  }, [isEmpty, focusAddRow])
  const valuesRef = useRef<HTMLDivElement>(null)
  // A Date field's empty row reads "Pick a date" from the start, and the
  // click that makes its value opens the picker on it (review, 2026-10-09):
  // the value the click made, whose cell opens its picker as it mounts.
  const isDate = property.propertyType === 'date'
  const [pickFor, setPickFor] = useState<string | null>(null)
  // What was typed on the empty row, for the picker's "Type a date".
  const [pickSeed, setPickSeed] = useState('')
  // A pick swaps the value's block, and the row with it (its key holds the
  // ref): the caret comes back to the new row, right of its pill, in the
  // commit that mounts it. The focus keeper did this from its 60 ms
  // fallback, which a slow refetch outran: the caret landed on the row
  // above (CRITICAL, 2026-10-09, and its e2e under the whole suite's load).
  const [refocus, setRefocus] = useState<{ id: string; from: string | null } | null>(null)
  useLayoutEffect(() => {
    if (refocus === null) return
    const v = property.values.find((x) => x.id === refocus.id)
    if (v === undefined) { setRefocus(null); return }
    if (v.refBlockId === refocus.from) return
    const row = valuesRef.current?.querySelector<HTMLElement>(`[data-property-value-id="${CSS.escape(refocus.id)}"]`)
    const target = row ? rowFocusable(row) : null
    if (target) focusRowEdge(target, 'right')
    setRefocus(null)
  }, [refocus, property.values])

  const handleAddValue = useCallback(async () => {
    if (isCreating.current) return
    isCreating.current = true
    try {
      // Property-value blocks are orphan by design — no parent placement
      // means no Library outline entry and no clone bullet. The block
      // exists only as the prop@ reference in the holder's drawer.
      const newBlock = await localDataService.createBlock(
        '',
        null,
        null,
        generateKeyBetween(null, null),
      )
      await onAddValue(property.id, '', newBlock.block.id)
      if (isDate) setPickFor(newBlock.block.id)
      bump()
      // A Date cell has no editor to focus: its picker takes the keys.
      if (!isDate) ctx.requestFocus(newBlock.block.id)
    } finally {
      requestAnimationFrame(() => { isCreating.current = false })
    }
  }, [property.id, onAddValue, bump, ctx, isDate])

  // Files attached on the empty field's + row — right-click's "Attach
  // file…", or a drop (A2, docs/plans/attachments.md) — become one value
  // holding their chips, the shape a paste into a cell makes.
  const handleAttachFiles = useCallback(async (saved: SavedAsset[]) => {
    if (isCreating.current || saved.length === 0) return
    isCreating.current = true
    try {
      const links = saved.map(f => formatOrgFileLink(f.relPath, f.fileName)).join(' ')
      const newBlock = await localDataService.createBlock(
        links,
        null,
        null,
        generateKeyBetween(null, null),
      )
      const value = await onAddValue(property.id, contentToPlainText(links), newBlock.block.id)
      // Their figures open as they land (review, 2026-10-09); the value's
      // row key is `value:<id>` (lib/row-key.ts).
      for (const f of saved) if (hasFigure(f.relPath)) ensureExpanded(`figure:value:${value.id}:${f.relPath}`)
      bump()
    } finally {
      requestAnimationFrame(() => { isCreating.current = false })
    }
  }, [property.id, onAddValue, bump, ensureExpanded])

  // A key typed on the + row is the first character of the new value.
  const handleTypeOnAddRow = useCallback((char: string) => {
    // A key typed on an empty Date field goes to the picker's "Type a
    // date", which opens with the value (your second look, 2026-10-09).
    // The keys typed while the value is still being made land here too,
    // and join the seed: one that replaced it lost the first key once in
    // a while ("13:00" read "3:00"; TASKS.md, Tests & tooling, 2026-10-09).
    if (isDate) {
      const joining = isCreating.current
      setPickSeed((prev) => (joining ? prev + char : char))
      void handleAddValue()
      return
    }
    void typeHeldKeysInto(
      (editor) => valuesRef.current?.contains(editor) ?? false,
      handleAddValue,
      char,
    )
  }, [handleAddValue, isDate])

  return (
    <div
      className="property-field-values"
      ref={valuesRef}
      // The field's address, for a value dropped onto it (useOutlinerDnD).
      data-field-id={property.id}
      data-field-block-id={property.blockId}
      data-field-property-id={property.propertyId ?? undefined}
    >
      {property.values.map((v, i) => (
        // Key includes refBlockId so the row remounts when the value is
        // retargeted (e.g. sole-link → clone conversion via
        // rebindPropertyValueRef). useBlockEditor seeds editor content on
        // mount only, so without the remount the editor would keep showing
        // the old orphan's pill instead of the canonical block's content.
        <PropertyValueOutlineItem
          key={`${v.id}:${v.refBlockId ?? ''}`}
          value={v}
          propertyId={property.id}
          holderId={property.blockId}
          propertyDefId={property.propertyId}
          propertyType={property.propertyType}
          propertyMulti={property.propertyMulti}
          propertyValuesMode={property.propertyValuesMode}
          propertySuggestSaved={property.propertySuggestSaved}
          propertySourceTag={property.propertySourceTag}
          propertyHasSource={property.propertyHasSource}
          propertyDateShow={property.propertyDateShow}
          siblingValues={property.values}
          selfIndex={i}
          onAddValue={onAddValue}
          onRemoveValue={onRemoveValue}
          onReorderValues={onReorderValues}
          onHoist={onHoist}
          ancestorIds={ancestorIds}
          onLastValueRemoved={() => { setFocusAddRow(true) }}
          onPicked={() => { setRefocus({ id: v.id, from: v.refBlockId }) }}
          onToName={onToName}
          repeatable={repeatable}
          openPickerOnMount={isDate && v.refBlockId === pickFor}
          pickerSeed={pickSeed}
          offered={offered}
        />
      ))}
      {isEmpty && (
        <div className={`property-field-add-row${showRequiredHint ? ' property-field-add-row--required' : ''}`}>
          <AddBlockRow
            // Listed after the field's values by `BlockPropertiesSection`.
            stopKey={`stop:add:${property.id}`}
            onAdd={() => {
              setPickSeed('')
              return handleAddValue()
            }}
            onAttachFiles={handleAttachFiles}
            onType={handleTypeOnAddRow}
            focusOnMount={focusAddRow}
            // The required-field prompt sends the caret here when a tag
            // leaves this field empty, and Escape hands it back to the
            // block's own row (Stage 6).
            focusKey={property.propertyId === null ? undefined : fieldFocusKey(property.blockId, placementId, property.propertyId)}
            escapeTo={property.blockId}
            onPrevCell={onToName}
            end={offerMark}
            placeholder={
              isDate ? (
                // The empty Date field looks as its trigger will: the words
                // and the calendar (your second look, 2026-10-09). The click
                // is the row's, which makes the value and opens the picker.
                <DatePickerTrigger triggerRef={null} onClick={() => {}} emptyLabel={firstLine(helpText) || 'Pick a date'} title="Pick a date" />
              ) : (
                firstLine(helpText)
              )
            }
          />
          {showRequiredHint && (
            <span className="property-field-required-hint" title="One of this node’s tags requires this property.">
              Required
            </span>
          )}
        </div>
      )}
    </div>
  )
}
