import { useCallback } from 'react'
import { localDataService } from '../services/local-data-service.js'
import { useCollapseContext } from '../contexts/CollapseContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useWritingMode } from '../contexts/WritingModeContext.js'
import { fieldFocusKey, propertiesCollapseKey } from '../lib/property-keys.js'

/** One rendering of a block: an outline row, or a hoisted title. */
export interface PromptRendering {
  /** The row's collapse key; null for a hoisted title, which does not fold. */
  collapseKey: string | null
  /** The placement the row stands for; undefined for a hoisted title. */
  placementId: string | undefined
}

/** Whether `tag` gives the blocks it lands on fields, its inherited ones counted (T7). */
async function bringsFields(tag: string): Promise<boolean> {
  return (await localDataService.getTagFieldIds(tag)).length > 0
}

/**
 * What a row does as a tag lands on it: the prompt for the required fields
 * the tag leaves empty (Stage 6, `docs/plans/required-fields-prompt.md`),
 * and the opening onto the fields it brings (#1521).
 *
 * The block's Properties are the prompt. The rendering the tag was applied
 * on opens, and the caret goes to the first missing field's + row, where
 * typing starts the value and Escape hands the caret back to the row. A tag
 * that leaves nothing required empty but brings fields opens the rendering
 * onto them, the caret staying in the row's text, so they can be filled at
 * once. A tag with no fields changes nothing. Writing mode draws no fields,
 * so there the caret stays in the text too, and the field reads Required once
 * the mode ends (backlog #1979).
 */
export function useRequiredFieldPrompt() {
  const { ensureExpanded } = useCollapseContext()
  const { requestFocus } = useOutlinerContext()
  const writing = useWritingMode().on

  /** A tag just landed on `blockId` through `rendering`. */
  const promptAfterTag = useCallback(
    async (blockId: string, tag: string, rendering: PromptRendering) => {
      const missing = await localDataService.getMissingRequiredProps(blockId, tag)
      const first = missing[0]
      if (first === undefined && !(await bringsFields(tag))) return
      if (rendering.collapseKey !== null) ensureExpanded(rendering.collapseKey)
      ensureExpanded(propertiesCollapseKey(blockId, rendering.placementId))
      if (first !== undefined && !writing) requestFocus(fieldFocusKey(blockId, rendering.placementId, first.propertyId))
    },
    [ensureExpanded, requestFocus, writing],
  )

  /**
   * A tag just landed on a selection: each row opens onto the fields it
   * brings, and the caret stays where it is.
   */
  const openAfterTag = useCallback(
    async (rows: ReadonlyArray<{ blockId: string; placementId: string }>, tag: string) => {
      if (!(await bringsFields(tag))) return
      for (const row of rows) {
        ensureExpanded(row.placementId)
        ensureExpanded(propertiesCollapseKey(row.blockId, row.placementId))
      }
    },
    [ensureExpanded],
  )

  return { promptAfterTag, openAfterTag }
}
