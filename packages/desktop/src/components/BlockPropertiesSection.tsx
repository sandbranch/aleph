import { TagName } from './TagName.js'
import { HiddenRows, useRowList } from '../contexts/RowsModelContext.js'
import { RANK } from '../lib/visible-rows.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BlockProperty } from '@aleph/shared'
import { formatPropertyName, PROPERTIES_BLOCK_ID, displayTagName, fieldMayBeOffered } from '@aleph/shared'
import { focusRowEdge, rowFocusable, useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useBlockProperties } from '../hooks/useBlockProperties.js'
import { useBlockCollapse } from '../hooks/useBlockCollapse.js'
import { useBlock } from '../hooks/useBlock.js'
import { useChildren, WHOLE_LIST } from '../hooks/useChildren.js'
import { useTags } from '../hooks/useTags.js'
import { useTagSchemas } from '../hooks/useTagSchemas.js'
import { DisclosureToggle } from './DisclosureToggle.js'
import { CollapsibleBody } from './CollapsibleBody.js'
import { OutlineItem } from './OutlineItem.js'
import { PropertyField } from './PropertyField.js'
import { DashedAddButton } from './buttons/DashedAddButton.js'
import { AdhocKeyCell } from './AdhocKeyCell.js'
import { AddFieldPicker } from './picker/AddFieldPicker.js'
import { dropAddedFields, useAddFieldTo } from '../hooks/useAddedFields.js'
import { recordAddToTagFields } from '../services/history/index.js'
import { listingRow } from '../lib/decoration.js'
import { useTagColors } from '../hooks/useTagColors.js'
import { useCanTick } from '../hooks/useCanTick.js'
import { tagTintVar } from '../lib/tag-tint.js'
import { fieldHasValue, fieldPlace } from '../lib/property-tray.js'
import { fieldFocusKey, fieldSettingsCollapseKey, propertiesCollapseKey } from '../lib/property-keys.js'
import { Icon } from './Icon.js'
import { FieldOfferMark } from './FieldOfferMark.js'
import { useFieldOffers } from '../hooks/useFieldOffers.js'
import { offeredLeft } from '../lib/offered-first.js'

export interface BlockPropertiesSectionProps {
  blockId: string
  // When the same block appears more than once in a tree (cloned blocks
  // in the main outliner, repeated entries in the references panel),
  // the collapse state must be per-occurrence, not per-block. Pass the
  // surrounding placement id for that. Omitted for views with at most
  // one occurrence (e.g. the hoisted-block header).
  placementId?: string | undefined
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  ancestorIds: string[]
}

export function BlockPropertiesSection({ blockId, placementId, onHoist, ancestorIds }: BlockPropertiesSectionProps) {
  const { properties, addValue, removeValue, reorderValues, removeProperty, removeKey, addProperty } = useBlockProperties(blockId)
  const { collapsed, toggle } = useBlockCollapse(propertiesCollapseKey(blockId, placementId))
  // Property defs as real blocks under the Properties anchor — used to
  // render each property *name* as a read-only clone pill in the key
  // cell that points at the def. Falls back to a plain label if the
  // def block can't be resolved (e.g. trashed-but-not-yet-filtered
  // orphan).
  const { items: propertyDefBlocks } = useChildren(PROPERTIES_BLOCK_ID, true, WHOLE_LIST)
  const defBlocksById = useMemo(
    () => new Map(propertyDefBlocks.map(b => [b.block.id, b])),
    [propertyDefBlocks],
  )

  const { tags } = useTags(blockId)
  // A task's Date values offer a repeat (DT4).
  const canTick = useCanTick(blockId, tags)
  const tagColors = useTagColors()
  const fieldTint = (tag: string | null): { bulletTint?: string } => {
    const color = tag === null ? undefined : tagColors.byName.get(tag)
    return color === undefined ? {} : { bulletTint: tagTintVar(color) }
  }
  const { schemas: tagSchemas } = useTagSchemas(tags)

  // A tag's optional field the block leaves empty waits in the tray above
  // the table, as a chip; a required one stays in the table, where it says
  // "Required". A field Aleph sets shows once it has a value: Task done
  // once the task is ticked (backlog #1558). A chip opens its
  // field in the table with the caret on its + row, and a field that had a
  // value keeps its row when the value goes, however it went, so the caret
  // has its + row to land on and a selection deleted over the table leaves
  // the names. Both last while the section is mounted (`lib/property-tray.ts`).
  // The node's times are read only for a field whose variable may yield
  // nothing (Task done): Block created and Last edited always have a value.
  const readsTimes = properties.some(p => p.propertySetBy !== null && !fieldHasValue(p, null))
  // And its text, for the nodes it links, while an empty property may be
  // offered them (backlog #1784): their marks are on the chips and rows.
  const offerable = !collapsed && properties.some(fieldMayBeOffered)
  const { block } = useBlock(blockId, readsTimes || offerable)
  const fieldOffers = useFieldOffers(blockId, offerable ? (block?.content ?? null) : null, properties, !collapsed)
  const markFor = (p: BlockProperty, on: 'chip' | 'row') => {
    const offer = p.propertyId === null || !fieldMayBeOffered(p) ? undefined : fieldOffers.offers.get(p.propertyId)
    if (offer === undefined) return undefined
    return (
      <FieldOfferMark
        offer={offer}
        propertyName={formatPropertyName(p.key)}
        multi={p.propertyMulti}
        recheck={fieldOffers.recheck}
        onFill={(nodes) => fieldOffers.fill(p, nodes)}
        size={on === 'chip' ? 12 : 16}
        className={`field-offer-mark--${on}`}
      />
    )
  }
  const holder = block === null ? null : { createdAt: block.createdAt, updatedAt: block.updatedAt, closedAt: block.closedAt ?? null }
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const open = useCallback((id: string) => {
    setOpened(prev => (prev.has(id) ? prev : new Set(prev).add(id)))
  }, [])
  const newlyFilled = properties.filter(p => fieldHasValue(p, holder) && !opened.has(p.id))
  if (newlyFilled.length > 0) setOpened(new Set([...opened, ...newlyFilled.map(p => p.id)]))
  const placeOf = (p: BlockProperty) => fieldPlace(p, fieldHasValue(p, holder), opened.has(p.id))

  // The tray also holds the tag fields × took off this block (P3). The read
  // hands them out marked `hidden`, inherited ones included, and their chip
  // shows one again, empty.
  const trayFields = properties
    .filter(p => placeOf(p) === 'tray')
    .sort((a, b) => a.key.localeCompare(b.key))

  // A tag's field leaves the table when the user detaches its key pill
  // (`removeProperty`). A field no tag binds any more (`trashed`) leaves
  // once empty, since no tag gives it.
  const visible = properties.filter(p => placeOf(p) === 'table')

  // The table's rows for the visible-rows model (`lib/visible-rows.ts`):
  // each field's key cell (a hidden row), its values, and its add row while
  // it is empty. A field set by a variable draws its value, no rows.
  useRowList([RANK.properties], visible.flatMap(p => {
    const def = p.propertyId === null ? undefined : defBlocksById.get(p.propertyId)
    const system = p.propertySetBy !== null
    return [
      ...(def ? [def.placement.id] : []),
      ...(system ? [] : p.values.map(v => `value:${v.id}`)),
      ...(!system && p.values.length === 0 ? [`stop:add:${p.id}`] : []),
    ]
  }))

  // From a field's name to its value, as → or Tab moves along a table row:
  // the caret lands at the start of the first value, or on the + row of an
  // empty field, where typing starts one. Found by value id within this
  // row, since a value's block can render elsewhere too.
  const ctx = useOutlinerContext()
  const valueCells = useRef(new Map<string, HTMLDivElement>())
  const nameCells = useRef(new Map<string, HTMLDivElement>())
  const toValue = useCallback((p: BlockProperty) => {
    const first = p.values[0]
    const row = first ? valueCells.current.get(p.id)?.querySelector(`[data-property-value-id="${first.id}"]`) : null
    const target = row ? rowFocusable(row) : null
    if (target) focusRowEdge(target, 'left')
    else if (p.propertyId !== null) ctx.requestFocus(fieldFocusKey(p.blockId, placementId, p.propertyId))
  }, [ctx, placementId])
  // And back: ← at the start of a value, or ← and Shift+Tab on the field's
  // + row, selects the name. Shift+Tab on a value rings (your answer,
  // 2026-10-13).
  const toName = useCallback((p: BlockProperty) => {
    nameCells.current.get(p.id)?.querySelector<HTMLDivElement>('[data-pill-widget]')?.focus()
  }, [])
  // A chip: a field × took off shows again, and the field opens in the
  // table with the caret on its + row, where typing starts its value.
  // A field the chip opens mounts with its + row focused, in the commit
  // that takes the chip away: a request for focus lands only after paint,
  // and a key typed sooner found nothing focused and started a row at the
  // page's end (TASKS.md, Tests & tooling, 2026-10-11). The request stays
  // for a field that shows only once the main process has it back.
  const [chipOpened, setChipOpened] = useState<string | null>(null)
  useEffect(() => {
    if (chipOpened !== null) setChipOpened(null)
  }, [chipOpened])
  const openFromTray = useCallback((p: BlockProperty) => {
    if (p.propertyId === null) return
    if (p.hidden === true) void addProperty(p.propertyId)
    setChipOpened(p.id)
    open(p.id)
    ctx.requestFocus(fieldFocusKey(p.blockId, placementId, p.propertyId))
  }, [addProperty, open, ctx, placementId])

  // + Add property (docs/plans/ad-hoc-keys.md): any field on this node, its
  // picker under the button. A field given here and left empty goes when the
  // section unmounts (the user's answer of 2026-12-20).
  const [addFieldButton, setAddFieldButton] = useState<HTMLElement | null>(null)
  const addFieldTo = useAddFieldTo()
  useEffect(() => () => { dropAddedFields(blockId) }, [blockId])

  if (visible.length === 0 && trayFields.length === 0) return null
  return (
    <div className="outline-item block-properties-item">
      <DisclosureToggle expanded={!collapsed} onToggle={toggle} label="Properties" />
      <CollapsibleBody open={!collapsed} className="outline-item-children outline-item-children--fade" waiting={fieldOffers.waiting}>
          {/* The tray: the fields a tag gives that wait empty, as chips, then + Add property. */}
          <div className="property-tray dashed-add-row">
              {trayFields.map((f) => (
                <DashedAddButton
                  key={f.id}
                  onClick={() => { openFromTray(f) }}
                  end={markFor(f, 'chip')}
                  title={f.hidden === true
                    ? `Add ${formatPropertyName(f.key)} back to this node`
                    : `Add ${formatPropertyName(f.key)} to this node`}
                >
                  + {formatPropertyName(f.key)}
                </DashedAddButton>
              ))}
              <DashedAddButton
                onClick={(e) => { setAddFieldButton(addFieldButton === null ? e.currentTarget : null) }}
                title="Add a property to this node"
              >
                + Add property
              </DashedAddButton>
          </div>
          {addFieldButton && (
            <AddFieldPicker
              anchorEl={addFieldButton}
              trigger={addFieldButton}
              blockId={blockId}
              onClose={() => { setAddFieldButton(null) }}
              onAdd={(propertyId) => { void addFieldTo(blockId, propertyId, { collapseKey: null, placementId }) }}
            />
          )}
          {/* With every field in the tray, no empty table draws its frame under the chips. */}
          {visible.length > 0 && <div className="property-table">
            {visible.map((p) => {
              const propertyId = p.propertyId
              const defBlock = propertyId === null ? undefined : defBlocksById.get(propertyId)
              // F6: the block's tags that do not bind this property yet.
              const unbindingTags =
                propertyId === null ? [] : tags.filter(t => !(tagSchemas.get(t)?.has(propertyId) ?? false))
              return (
                <div key={p.id} className="property-table-row">
                  <div
                    className="property-table-key"
                    ref={(el) => { if (el) nameCells.current.set(p.id, el); else nameCells.current.delete(p.id) }}
                  >
                    {defBlock ? (
                      // Property name renders as the property-def block in
                      // read-only clone-pill mode — same bullet + chip + row
                      // chrome as any other clone elsewhere in the app
                      // (rule §10). `asClonePill` forces the pill visual
                      // regardless of the def's actual rendering count, and
                      // routes Backspace/Delete-on-selected to remove the
                      // property from this block. For tag-bound props the
                      // detached def re-surfaces in the dashed-pill tray
                      // above. The listing capabilities keep the row from
                      // dragging or indenting.
                      //
                      // `editors: true` is the exception, and it was wrong
                      // before: this pane renders the definition's real
                      // children (its `Options` container shows here), so
                      // suppressing only the SYNTHESISED rows meant a
                      // definition expanded to show some of its subtree and
                      // not the rest. The original reasoning — "the user is
                      // entering a value, not configuring the field" — was
                      // aimed at right-aligned chips, which were always
                      // visible. Settings are rows behind a collapse now, so
                      // they cost nothing until the user opens the row, and
                      // then they are what the user opened it for.
                      <HiddenRows><OutlineItem
                        item={defBlock}
                        parentBlockId={PROPERTIES_BLOCK_ID}
                        grandparentBlockId={null}
                        siblings={propertyDefBlocks}
                        selfIndex={propertyDefBlocks.findIndex(b => b.block.id === defBlock.block.id)}
                        ancestorIds={[PROPERTIES_BLOCK_ID]}
                        onHoist={onHoist}
                        // A key cell names the property; its note would crowd
                        // the table. The definition's note shows on its page.
                        // Its bullet takes the colour of the tag that brings
                        // the field, so a row with several tags shows which
                        // fields come from which (your answers, 2026-10-13).
                        decorationOverrides={{
                          ...listingRow({ editors: true }),
                          notes: false,
                          referenceCount: false,
                          ...fieldTint(p.fromTag),
                        }}
                        asClonePill
                        // Its settings open in this table alone (#1560).
                        collapseKey={fieldSettingsCollapseKey(blockId, placementId, defBlock.block.id)}
                        onDetachOverride={() => { void removeProperty(defBlock.block.id) }}
                        // Cmd+Shift+Backspace and the menu's Delete mean the same as
                        // the pill's Backspace here: take the property off this
                        // block. They used to fall through to the tree default
                        // and delete the definition itself.
                        rowGestures={{
                          onDelete: () => { void removeProperty(defBlock.block.id) },
                          deleteLabel: 'Remove from this block',
                          onNextCell: () => { toValue(p) },
                        }}
                        menuExtras={unbindingTags.map(tag => ({
                          label: `Add to ${displayTagName(tag)} properties`,
                          content: <>Add to <TagName tag={tag} /> properties</>,
                          onSelect: () => { void recordAddToTagFields(tag, { propertyId: defBlock.block.id }) },
                        }))}
                        // After the name, so the bullets and names keep their
                        // columns (your answer, 2026-10-28).
                        rowExtrasAppend={p.source === 'trashed' ? <TrashedFieldMark /> : undefined}
                      /></HiddenRows>
                    ) : propertyId === null ? (
                      <AdhocKeyCell keyName={p.key} tags={tags} onRemove={() => { void removeKey(p.key) }} settingsKey={(defId) => fieldSettingsCollapseKey(blockId, placementId, defId)} />
                    ) : (
                      <span className="property-table-key-name">
                        {formatPropertyName(p.key)}
                        {p.source === 'trashed' && <TrashedFieldMark />}
                      </span>
                    )}
                  </div>
                  <div
                    className="property-table-values"
                    ref={(el) => { if (el) valueCells.current.set(p.id, el); else valueCells.current.delete(p.id) }}
                  >
                    <PropertyField
                      property={p}
                      placementId={placementId}
                      // The definition's note: help text in an empty cell.
                      helpText={defBlock?.block.note}
                      onAddValue={addValue}
                      onRemoveValue={removeValue}
                      onReorderValues={reorderValues}
                      onHoist={onHoist}
                      ancestorIds={ancestorIds}
                      onToName={defBlock ? () => { toName(p) } : undefined}
                      focusAddRowOnMount={chipOpened === p.id}
                      offerMark={markFor(p, 'row')}
                      offered={offeredLeft(fieldOffers.offers.get(p.propertyId ?? ''), fieldOffers.linked, p.values.map(v => v.refBlockId))}
                      repeatable={p.propertyType === 'date' && canTick}
                    />
                  </div>
                </div>
              )
            })}
          </div>}
      </CollapsibleBody>
    </div>
  )
}

/** A field no tag of its row gives any more: a mark after its name. */
function TrashedFieldMark() {
  return (
    <span
      className="property-table-key-trashed"
      role="img"
      aria-label="None of this node’s tags gives it this property any more."
      title="None of this node’s tags gives it this property any more."
    >
      <Icon name="delete" size={16} />
    </span>
  )
}
