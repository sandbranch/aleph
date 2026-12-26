import { useCallback, useEffect, useState } from 'react'
import type { BlockWithPlacement, FieldSetBy, PropertyDefinition, ValuesMode, PropertyDefinitionPatch, TagFieldSettingPatch } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { historyStore } from '../services/history/index.js'
import { useDataVersion, useTopicVersion } from '../contexts/DataVersion.js'
import { PROPERTY_DEFINITIONS_TOPIC } from '../services/data-version-bridge.js'
import { useShownCheck } from '../lib/shown-check.js'

export function usePropertyDefinitions() {
  const [definitions, setDefinitions] = useState<PropertyDefinition[] | null>(null)
  // A change to a definition anywhere (TypeChip in another row, a
  // schema-panel rename, undo) lands this topic (EA6), so definitions in
  // different consumers never drift apart.
  const version = useTopicVersion(PROPERTY_DEFINITIONS_TOPIC)
  const { bump } = useDataVersion()

  const refresh = useCallback(() => {
    void localDataService.getPropertyDefinitions().then(setDefinitions)
  }, [])

  useEffect(() => { refresh() }, [refresh, version])
  useShownCheck(definitions === null ? null : 'the definitions', () => localDataService.getPropertyDefinitions(), definitions)

  const create = useCallback(async (name: string, propType = 'free', multi = true) => {
    const def = await localDataService.createPropertyDefinition(name, propType, multi)
    // Undo trashes the block, which takes its `property_definitions` row and
    // its Properties-anchor placement with it; redo restores all three.
    historyStore.run({ kind: 'createBlock', blockId: def.id, content: name }, def.id)
    setDefinitions(prev => [...(prev ?? []), def])
    bump()
    return def
  }, [bump])

  // A patch, so a chip that changes one field cannot reset the others —
  // the hazard that made every caller resend the whole definition.
  // A patch carries only what changed, so the inverse is the same keys read
  // off the definition as it stands — anything the patch does not name is
  // untouched by both directions.
  const update = useCallback(async (id: string, patch: PropertyDefinitionPatch) => {
    const prior = definitions?.find(d => d.id === id)
    const updated = await localDataService.updatePropertyDefinition(id, patch)
    if (prior) {
      const before = inversePatch(patch, prior)
      historyStore.run({ kind: 'updatePropertyDefinition', id, before, after: patch }, id)
    }
    setDefinitions(prev => (prev ?? []).map(d => d.id === id ? updated : d))
    bump()
    return updated
  }, [definitions, bump])

  // The Values choice, and for nodes its search: an empty search written under
  // the definition, whose panel opens to be filled. One undo step takes both
  // back (docs/plans/one-field-type-for-writing.md). Returns the search it
  // wrote, for the caller to open its row.
  const setValuesMode = useCallback(async (id: string, valuesMode: ValuesMode): Promise<BlockWithPlacement | null> => {
    return historyStore.batch(`property-values-${id}`, async () => {
      await update(id, { valuesMode })
      const made = valuesMode === 'nodes' ? await localDataService.createSourceSearch(id) : null
      if (made !== null) bump()
      return made
    }, id)
  }, [update, bump])

  // Who sets the property, and for Formula its formula: written as `=` last
  // under the definition when it has none, one undo step with the setting
  // (FX4, docs/plans/fx4-formulas-in-fields.md 2.5). Leaving Formula keeps the
  // formula, hidden, and coming back finds it. Returns the formula it wrote,
  // for the caller to put the caret in.
  const setSetBy = useCallback(async (id: string, setBy: FieldSetBy | null): Promise<BlockWithPlacement | null> => {
    return historyStore.batch(`property-set-by-${id}`, async () => {
      await update(id, { setBy })
      const made = setBy === 'formula' ? await localDataService.createFieldFormula(id) : null
      if (made !== null) bump()
      return made
    }, id)
  }, [update, bump])

  const remove = useCallback(async (id: string) => {
    // Deleting a definition is one row in `trash`, so `trashBlock` is the
    // command and `restoreBlock` the inverse — no new kind needed.
    await localDataService.deletePropertyDefinition(id)
    historyStore.run({ kind: 'trashBlock', blockId: id }, id)
    setDefinitions(prev => (prev ?? []).filter(d => d.id !== id))
    bump()
  }, [bump])

  // A field's heading and part-of switch for one tag (docs/plans/inverse-by-tag.md),
  // one undo step, as the field's own are.
  const setTagSetting = useCallback(async (propertyId: string, tag: string, patch: TagFieldSettingPatch) => {
    const before = await localDataService.setTagFieldSetting(propertyId, tag, patch)
    historyStore.run({ kind: 'setTagFieldSetting', propertyId, tag, before, after: patch }, propertyId)
    refresh()
    bump()
  }, [refresh, bump])

  return { definitions: definitions ?? NONE, loaded: definitions !== null, create, update, setValuesMode, setSetBy, remove, refresh, setTagSetting }
}

/** The patch that puts back what `patch` names, read off the definition as it stands. */
function inversePatch(patch: PropertyDefinitionPatch, prior: PropertyDefinition): PropertyDefinitionPatch {
  const before: PropertyDefinitionPatch = {}
  if (patch.name !== undefined) before.name = prior.name
  if (patch.type !== undefined) before.type = prior.type
  if (patch.multi !== undefined) before.multi = prior.multi
  if (patch.valuesMode !== undefined) before.valuesMode = prior.valuesMode
  if (patch.suggestSaved !== undefined) before.suggestSaved = prior.suggestSaved
  if (patch.defaultValue !== undefined) before.defaultValue = prior.defaultValue
  // Set by turns Multi off (the service's rule), so its undo puts Multi back too.
  if (patch.setBy !== undefined) {
    before.setBy = prior.setBy
    before.multi = prior.multi
  }
  if (patch.inverseName !== undefined) before.inverseName = prior.inverseName
  if (patch.partOf !== undefined) before.partOf = prior.partOf
  return before
}

const NONE: PropertyDefinition[] = []
