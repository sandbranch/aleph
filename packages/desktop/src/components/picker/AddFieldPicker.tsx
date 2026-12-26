import type { PropertyDefinition } from '@aleph/shared'
import { formatPropertyName } from '@aleph/shared'
import { createFieldProperty, loadAddableFields } from '../../hooks/useAddedFields.js'
import { PickerPopover, type PickerItem } from './PickerPopover.js'

/** The entry that makes a property of the typed name. */
const CREATE = 'add-field:create'

/**
 * Add property… (docs/plans/ad-hoc-keys.md, backlog #3): the shared
 * `PickerPopover` over every property, by name, less the fields the node
 * already has (shown, in its tray, or given by hand and still empty), then "Create property "…"" for a name no property has.
 * A new name makes a Text property, as naming a new field in a tag's Fields
 * does (the user's answer of 2026-12-20). `onAdd` gets the property's id.
 */
export function AddFieldPicker({
  anchorEl,
  trigger,
  blockId,
  onAdd,
  onClose,
}: {
  anchorEl: HTMLElement | null
  trigger?: HTMLElement | null
  /** The node the field goes on. */
  blockId: string
  onAdd: (propertyId: string) => void
  onClose: () => void
}) {
  const load = async (query: string): Promise<PickerItem[]> => {
    const q = query.trim()
    const { defs, exclude } = await loadAddableFields(blockId)
    return fieldItems(defs, q, exclude)
  }
  return (
    <PickerPopover
      anchorEl={anchorEl}
      trigger={trigger ?? null}
      load={load}
      placeholder="Add property…"
      emptyText="No properties match."
      onPick={(item) => {
        onClose()
        if (!item.id.startsWith(CREATE)) {
          onAdd(item.id)
          return
        }
        const name = item.id.slice(CREATE.length + 1)
        void createFieldProperty(name).then(onAdd)
      }}
      onClose={onClose}
    />
  )
}

/**
 * The picker's list for `query`: the properties whose name holds it, those
 * starting with it first, less `exclude`; then Create when no property has
 * the name, letter case aside.
 */
export function fieldItems(defs: readonly PropertyDefinition[], query: string, exclude: ReadonlySet<string>): PickerItem[] {
  const q = query.toLocaleLowerCase()
  const matching = defs
    .filter((d) => !exclude.has(d.id) && d.name.toLocaleLowerCase().includes(q))
    .sort((a, b) => {
      const starts = Number(b.name.toLocaleLowerCase().startsWith(q)) - Number(a.name.toLocaleLowerCase().startsWith(q))
      return starts !== 0 ? starts : a.name.localeCompare(b.name)
    })
  const items: PickerItem[] = matching.map((d) => ({ id: d.id, label: formatPropertyName(d.name) }))
  const taken = defs.some((d) => d.name.toLocaleLowerCase() === q)
  if (query !== '' && !taken) items.push({ id: `${CREATE}:${query}`, label: `+ Create property “${query}”` })
  return items
}
