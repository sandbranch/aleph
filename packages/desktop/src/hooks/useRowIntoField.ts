// `name::` typed in a row (docs/plans/ad-hoc-keys.md, step 2): the row
// becomes a field of the row above it, its parent.

import { useCallback } from 'react'
import { localDataService, rawLocalDataService } from '../services/local-data-service.js'
import { recordDeleteRendering, recordRowIntoField } from '../services/history/index.js'
import { useCollapseContext } from '../contexts/CollapseContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useWritingMode } from '../contexts/WritingModeContext.js'
import { definitionNamed, rowCanBeValue, type TypedField } from '../lib/field-prefix.js'
import { propertiesCollapseKey } from '../lib/property-keys.js'
import { ringRowBell } from '../lib/row-bell.js'
import { useAddFieldTo } from './useAddedFields.js'

/** The row `name::` is typed in, and the rendering of its parent. */
export interface FieldRowPlace {
  blockId: string
  placementId: string
  position: string
  parentId: string
  /** The parent's own placement; none for a page's title. */
  parentPlacementId: string | undefined
  hasNote: boolean
}

/**
 * The row's answer to `name::`. A row holding only `name::` goes, and its
 * parent gains the field, empty, the caret on its + row. A row with text after
 * `::`, rows or a note becomes the field's first value itself, the caret at
 * its end, when the property takes text or nodes; otherwise `::` stays text.
 * It stays text in writing mode too, which draws no fields: the row would
 * leave the screen (backlog #1979).
 */
export function useRowIntoField(place: FieldRowPlace | null): ((typed: TypedField) => void) | undefined {
  const { ensureExpanded } = useCollapseContext()
  const { forcePendingFocus } = useOutlinerContext()
  const addFieldTo = useAddFieldTo()
  const writing = useWritingMode().on
  const into = useCallback(
    async (row: FieldRowPlace, typed: TypedField) => {
      // The typing's step closed on the text as typed; the store holds it too.
      await rawLocalDataService.updateBlock(row.blockId, typed.typed, null)
      const named = definitionNamed(await localDataService.getPropertyDefinitions(), typed.name)
      const def = named ?? (await localDataService.createPropertyDefinition(typed.name, 'free', true))
      const parent = { collapseKey: null, placementId: row.parentPlacementId }
      const bare = typed.rest === '' && !row.hasNote && (await localDataService.getChildren(row.blockId)).length === 0
      if (bare) {
        await recordDeleteRendering(row.placementId, row.blockId, row.parentId, row.position)
        await addFieldTo(row.parentId, def.id, parent)
        return
      }
      const field = rowCanBeValue(def) ? await localDataService.getEmptyField(row.parentId, def.id) : null
      if (field === null) return
      // The row's editor takes the caret again where the row lands: in the field.
      forcePendingFocus(row.blockId)
      await recordRowIntoField(row, { id: field.id, blockId: row.parentId, propertyId: def.id }, typed)
      ensureExpanded(propertiesCollapseKey(row.parentId, row.parentPlacementId))
    },
    [addFieldTo, ensureExpanded, forcePendingFocus],
  )
  const handle = useCallback(
    (typed: TypedField) => {
      if (place === null) return
      into(place, typed).catch(() => {
        // A field of the name the parent already holds as a bare key refuses it.
        ringRowBell(document.activeElement)
      })
    },
    [into, place],
  )
  return place === null || writing ? undefined : handle
}
