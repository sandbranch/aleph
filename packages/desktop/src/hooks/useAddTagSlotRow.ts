import { useCallback } from 'react'
import type { TagContainerKind } from '@aleph/shared'
import { useCollapseContext } from '../contexts/CollapseContext.js'
import { useDataVersion } from '../contexts/DataVersion.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { localDataService } from '../services/local-data-service.js'
import { historyStore } from '../services/history/index.js'

/**
 * A tag's `+ Add property` and `+ Add template content`, at the end of each
 * list (docs/plans/tag-page-config-only.md): an empty row at the end of the
 * container, and the container itself the first time, so a tag's Template
 * is in the org file only once you ask for it. One undo step. `openKey` is
 * the container row's collapse key, opened to show the row.
 */
export function useAddTagSlotRow(): (tagId: string, kind: TagContainerKind, openKey: string | null) => Promise<void> {
  const { ensureExpanded } = useCollapseContext()
  const { bump } = useDataVersion()
  const ctx = useOutlinerContext()
  return useCallback(async (tagId: string, kind: TagContainerKind, openKey: string | null) => {
    const added = await localDataService.addTagSlotRow(tagId, kind)
    // The row, and the container when this made it. Replay runs in reverse,
    // so undo trashes the row first, then the container.
    await historyStore.batch('add-tag-slot-row', async () => {
      if (added.containerCreated) {
        historyStore.run({ kind: 'createBlock', blockId: added.containerId }, added.containerId)
      }
      historyStore.run({
        kind: 'createBlock',
        blockId: added.row.block.id,
        placementId: added.row.placement.id,
        parentId: added.containerId,
        position: added.row.placement.position,
        content: '',
      }, added.row.block.id)
    }, added.row.block.id)
    if (openKey !== null) ensureExpanded(openKey)
    ensureExpanded(added.containerPlacementId)
    // The tag and its new container open: their lists mount in the commit.
    bump([`children:${tagId}`, `children:${added.containerId}`])
    ctx.requestFocus(added.row.block.id)
  }, [ensureExpanded, bump, ctx])
}
