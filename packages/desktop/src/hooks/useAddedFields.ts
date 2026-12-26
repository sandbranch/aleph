// The fields given to a node by hand that hold no value yet (Add property…,
// docs/plans/ad-hoc-keys.md, backlog #3).
//
// Nothing is stored for such a field: its first value makes its row in the
// main process (`ensureFieldRow`), and left empty it goes (the user's answer
// of 2026-12-20), as an empty optional field opened from the tray does. So the
// window holds it, per node, until the node's Properties section unmounts or
// the node's own read brings the field.

import { useCallback, useSyncExternalStore } from 'react'
import type { BlockProperty, PropertyDefinition } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { useCollapseContext } from '../contexts/CollapseContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useEndWritingMode } from '../contexts/WritingModeContext.js'
import { fieldFocusKey, propertiesCollapseKey } from '../lib/property-keys.js'
import type { PromptRendering } from './useRequiredFieldPrompt.js'

const added = new Map<string, readonly BlockProperty[]>()
const listeners = new Set<() => void>()
const NONE: readonly BlockProperty[] = []

function changed(): void {
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Give `blockId` the field of `propertyId`, empty, until a value is written.
 * Returns the field, or null when its definition is gone.
 */
export async function addFieldToNode(blockId: string, propertyId: string): Promise<BlockProperty | null> {
  const field = await localDataService.getEmptyField(blockId, propertyId)
  if (field === null) return null
  const list = added.get(blockId) ?? NONE
  if (!list.some((f) => f.propertyId === propertyId)) {
    added.set(blockId, [...list, field])
    changed()
  }
  return field
}

/** What Add property… lists for `blockId`: every property, and the ids it already shows. */
export async function loadAddableFields(blockId: string): Promise<{ defs: PropertyDefinition[]; exclude: Set<string> }> {
  const [defs, held] = await Promise.all([localDataService.getPropertyDefinitions(), localDataService.getBlockProperties(blockId)])
  const exclude = new Set([...held, ...addedFieldsOf(blockId)].flatMap((p) => (p.propertyId === null ? [] : [p.propertyId])))
  return { defs, exclude }
}

/** Add property…'s Create: a Text property of `name` holding several values; resolves to its id. */
export async function createFieldProperty(name: string): Promise<string> {
  return (await localDataService.createPropertyDefinition(name, 'free', true)).id
}

/** The node's fields given by hand are done with: its Properties unmounted. */
export function dropAddedFields(blockId: string): void {
  if (added.delete(blockId)) changed()
}

/** A field given by hand that the user removed: gone from the list, so the table stops drawing it. */
export function forgetAddedField(blockId: string, propertyId: string): void {
  const list = added.get(blockId)
  if (!list?.some((f) => f.propertyId === propertyId)) return
  added.set(
    blockId,
    list.filter((f) => f.propertyId !== propertyId),
  )
  changed()
}

/** The fields given to `blockId` by hand that wait for a value, now. */
export function addedFieldsOf(blockId: string): readonly BlockProperty[] {
  return added.get(blockId) ?? NONE
}

/** The fields given to `blockId` by hand that wait for a value. */
export function useAddedFields(blockId: string): readonly BlockProperty[] {
  return useSyncExternalStore(subscribe, () => added.get(blockId) ?? NONE)
}

/**
 * The node's fields as read, then those given by hand that the read doesn't
 * hold yet. A field whose first value was written comes in the read, and its
 * empty copy here is passed over.
 */
export function withAddedFields(read: BlockProperty[], extra: readonly BlockProperty[]): BlockProperty[] {
  if (extra.length === 0) return read
  const held = new Set(read.map((p) => p.propertyId))
  const waiting = extra.filter((f) => !held.has(f.propertyId))
  return waiting.length === 0 ? read : [...read, ...waiting]
}

/**
 * Add property…'s pick: the field joins the node, the rendering the menu or the
 * table opened on opens onto its Properties, and the caret goes to the field's
 * + row, where typing starts its value, as a tag's required field asks.
 * Writing mode draws no fields, so the pick ends it as the field appears
 * (backlog #2071): the field was asked for, and has to show.
 */
export function useAddFieldTo(): (blockId: string, propertyId: string, rendering: PromptRendering) => Promise<void> {
  const { ensureExpanded } = useCollapseContext()
  const { requestFocus } = useOutlinerContext()
  const endWriting = useEndWritingMode()
  return useCallback(
    async (blockId, propertyId, rendering) => {
      if ((await addFieldToNode(blockId, propertyId)) === null) return
      endWriting()
      if (rendering.collapseKey !== null) ensureExpanded(rendering.collapseKey)
      ensureExpanded(propertiesCollapseKey(blockId, rendering.placementId))
      requestFocus(fieldFocusKey(blockId, rendering.placementId, propertyId))
    },
    [endWriting, ensureExpanded, requestFocus],
  )
}
