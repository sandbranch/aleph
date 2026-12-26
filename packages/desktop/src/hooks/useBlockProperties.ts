import { useCallback, useEffect, useRef, useState } from 'react'
import type { BlockProperty, FieldAddress, PropertyValue } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import {
  recordRemovePropertyValue,
  recordReorderPropertyValues,
} from '../services/history/index.js'
import { useTopicVersion } from '../contexts/DataVersion.js'
import { useTravelLanding } from '../contexts/RowTravel.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { bridgeBump } from '../services/data-version-bridge.js'
import { historyScope } from '../lib/history-scope.js'
import { useShownCheck } from '../lib/shown-check.js'
import { forgetAddedField, useAddedFields, withAddedFields } from './useAddedFields.js'

// Properties read ahead of a page switch (a hoist, a crumb, a jump), so a
// page's Properties section lands in the same frame as its outline, whose
// children are primed the same way (`primeChildren`). Read by the next
// mount; dropped once a fresh read arrives, or after a moment unread.
const PRIME_TTL_MS = 2000
/** A read ahead lasts longer, its version its guard (`preloadBlockProperties`). */
const AHEAD_TTL_MS = 30_000
// Each with the version of a node's history it was read from (H2): read in
// another, it is another version's (as `DataVersion`'s lists).
const primed = new Map<string, { properties: BlockProperty[]; at: number; version?: number; scope: string | null }>()

export function primeBlockProperties(blockId: string, properties: BlockProperty[]): void {
  primed.set(blockId, { properties, at: performance.now(), scope: historyScope() })
}

/**
 * A block's properties read ahead of its row's mount (the continuous
 * calendar's days, `useDayPreload`), primed if no edit moved them while
 * they were read. Returns them, for what their table shows to be read too.
 */
export async function preloadBlockProperties(blockId: string, versionOf: (topic: string) => number): Promise<BlockProperty[]> {
  const topic = `properties:${blockId}`
  const at = versionOf(topic)
  const scope = historyScope()
  const properties = await localDataService.getBlockProperties(blockId)
  if (versionOf(topic) === at && historyScope() === scope) primed.set(blockId, { properties, at: performance.now(), version: at, scope })
  return properties
}

/** The properties primed for a block, if still good at this version. */
function primedFor(blockId: string, version: number): BlockProperty[] | null {
  const p = primed.get(blockId)
  if (p === undefined) return null
  if (performance.now() - p.at > (p.version === undefined ? PRIME_TTL_MS : AHEAD_TTL_MS) || (p.version !== undefined && p.version !== version) || p.scope !== historyScope()) {
    primed.delete(blockId)
    return null
  }
  return p.properties
}

const NONE: BlockProperty[] = []

/** Notified by nothing: a hook reading nothing listens to nothing. */
const IDLE_TOPIC = 'properties-idle'

/**
 * A block's fields, read and kept current. `enabled: false` reads nothing:
 * a row whose list brought its facts draws its bullet from them (EA6), and
 * its open table reads for itself.
 */
export function useBlockProperties(blockId: string, enabled = true) {
  const version = useTopicVersion(enabled ? `properties:${blockId}` : IDLE_TOPIC)
  // The last read, with the block it was for: a section that moves to
  // another block (a hoist from one page to the next) shows nothing of the
  // last block's while it reads the new one's, or the primed read at once.
  const [read, setRead] = useState<{ blockId: string; properties: BlockProperty[] } | null>(() => {
    const p = primedFor(blockId, version)
    return p === null ? null : { blockId, properties: p }
  })
  const current = read?.blockId === blockId ? read.properties : null
  // Asked for another block, it takes the primed read as its own, in the
  // render that asks: the primed copy goes when another reader's read answers
  // first (backlog #2077, as `useBlock`).
  const early = current === null ? primedFor(blockId, version) : null
  if (enabled && early !== null) setRead({ blockId, properties: early })
  // With the fields given by hand that wait for a value (Add property…).
  const added = useAddedFields(blockId)
  const properties = withAddedFields(current ?? early ?? NONE, added)

  // A table an edit changes lands with the rows' travel topic, so its rows
  // and those below slide as an outline's do; one that loads snaps.
  const land = useTravelLanding()
  const setProperties = useCallback((update: (prev: BlockProperty[]) => BlockProperty[]) => {
    land(() => { setRead(r => ({ blockId, properties: update(r?.blockId === blockId ? r.properties : primedFor(blockId, version) ?? []) })) })
  }, [blockId, land, version])

  /** The block and version of the last read, to tell an edit's read from a load. */
  const lastRead = useRef<{ blockId: string; version: number } | null>(null)
  const readRef = useRef(read)
  readRef.current = read
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void localDataService.getBlockProperties(blockId).then((fresh) => {
      if (cancelled) return
      primed.delete(blockId)
      const edited = lastRead.current?.blockId === blockId && lastRead.current.version !== version
      lastRead.current = { blockId, version }
      // A read that changed nothing changes nothing. A write anywhere bumps
      // every row's properties, and each row landing its read re-rendered
      // the whole outline at once: on the Tags page, half a second a
      // refresh (your report, 2026-10-21).
      const shown = readRef.current
      if (shown?.blockId === blockId && JSON.stringify(shown.properties) === JSON.stringify(fresh)) return
      const update = () => { setRead({ blockId, properties: fresh }) }
      if (edited) land(update)
      else update()
    })
    return () => { cancelled = true }
  }, [blockId, version, land, enabled])
  // A row opening around this one grows once its properties are here.
  useHoldReveal(enabled && current === null && early === null)
  useShownCheck(enabled && current !== null ? `the fields of ${blockId}` : null, () => localDataService.getBlockProperties(blockId), current)

  // A field is named by its address when a value is written: an empty tag
  // field has no row yet, and its first value creates it (P3). The cells
  // hold the field's id, so the address comes from the last read.
  const latest = useRef(properties)
  latest.current = properties
  const addressOf = useCallback((id: string): FieldAddress => {
    const p = latest.current.find(f => f.id === id)
    return p ? { id: p.id, blockId: p.blockId, propertyId: p.propertyId } : { id, blockId, propertyId: null }
  }, [blockId])

  const addValue = useCallback(async (
    propertyId: string,
    value: string,
    refBlockId: string | null,
  ): Promise<PropertyValue> => {
    const field = latest.current.find(p => p.id === propertyId)
    const newVal = await localDataService.addPropertyValue(addressOf(propertyId), value, refBlockId)
    // A field given by hand joins the read with its first value, its row now made.
    setProperties(prev => prev.some(p => p.id === propertyId)
      ? prev.map(p => p.id === propertyId ? { ...p, values: [...p.values, newVal] } : p)
      : field === undefined ? prev : [...prev, { ...field, values: [newVal] }])
    return newVal
  }, [addressOf, setProperties])

  // One undo step, the value as the main process held it, whatever this read
  // holds of it: one set a moment ago may not be here yet (backlog #2000).
  const removeValue = useCallback(async (valueId: string, propertyId: string) => {
    const removed = await recordRemovePropertyValue(valueId)
    setProperties(prev => prev.map(p =>
      p.id === propertyId
        ? { ...p, values: p.values.filter(v => v.id !== valueId) }
        : p
    ))
    // A field a tag maps the box onto, left empty, unticks it (T9): its
    // change set lands the row's box. A value gone already changed nothing,
    // so the fields are read again.
    bridgeBump(removed ? undefined : [`properties:${blockId}`])
  }, [blockId, setProperties])

  const reorderValues = useCallback(async (propertyId: string, valueIds: string[]) => {
    const prop = properties.find(p => p.id === propertyId)
    const before = prop ? prop.values.map(v => v.id) : valueIds
    await recordReorderPropertyValues(propertyId, before, valueIds)
    setProperties(prev => prev.map(p => {
      if (p.id !== propertyId) return p
      const ordered = valueIds
        .map((vid, i) => {
          const v = p.values.find(val => val.id === vid)
          return v ? { ...v, position: i } : null
        })
        .filter((v): v is PropertyValue => v !== null)
      return { ...p, values: ordered }
    }))
  }, [properties, setProperties])

  // × on a field: its values go, and a field a tag of the block binds is
  // hidden on this block (P3), so it moves to the section's tray. The
  // definition and the tag's other blocks are untouched. Every rendering of
  // the block reads it again, as its change set says.
  const removeProperty = useCallback(async (propertyDefId: string) => {
    await localDataService.hideBlockField(blockId, propertyDefId)
    forgetAddedField(blockId, propertyDefId)
    setProperties(prev => prev.filter(p => p.propertyId !== propertyDefId))
    bridgeBump()
  }, [blockId, setProperties])

  // "+ field" in the tray: the hidden field shows again, empty.
  const addProperty = useCallback(async (propertyDefId: string) => {
    await localDataService.showBlockField(blockId, propertyDefId)
    bridgeBump()
  }, [blockId])

  // A key no property defines: its row goes, found by its name.
  const removeKey = useCallback(async (key: string) => {
    await localDataService.hideBlockField(blockId, null, key)
    setProperties(prev => prev.filter(p => !(p.propertyId === null && p.key === key)))
    bridgeBump()
  }, [blockId, setProperties])

  return { properties, addValue, removeValue, reorderValues, removeProperty, removeKey, addProperty }
}
