import { useEffect, useRef, useState } from 'react'
import { NO_VIEW, viewChangeTravels, type BlockView } from '@aleph/shared'
import { useDataVersion, useTopicVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import type { QuerySource } from '../lib/search-draft.js'

/**
 * What the View options need to show and change a block's view (V1,
 * docs/plans/views.md), for both containers of them: the floating panel and
 * the page's in-line card (docs/plans/view-options-in-line.md). The view and
 * the fields that apply to the list's rows are read again on each change to
 * the block, its list or its search; a change is saved at once, one undo step.
 * `view` and `applicable` are null until the first read.
 */
export function useBlockViewSettings(blockId: string): {
  view: BlockView | null
  applicable: ReadonlySet<string> | null
  save: (next: BlockView) => Promise<void>
  filterSource: QuerySource
} {
  const { bump } = useDataVersion()
  const [view, setView] = useState<BlockView | null>(null)
  const [applicable, setApplicable] = useState<ReadonlySet<string> | null>(null)
  const blockVersion = useTopicVersion(`block:${blockId}`)
  const childrenVersion = useTopicVersion(`children:${blockId}`)
  const searchVersion = useTopicVersion(`search:${blockId}`)
  // The filter is kept in the view, read fresh at each save: the other rows
  // may have changed the view since the options opened.
  const filterSource = useRef<QuerySource>({
    load: async () => (await localDataService.getBlockView(blockId))?.where ?? null,
    save: async (where) => {
      const now = (await localDataService.getBlockView(blockId)) ?? NO_VIEW
      await localDataService.setBlockView(blockId, { ...now, where })
    },
  })

  useEffect(() => {
    let cancelled = false
    void Promise.all([localDataService.getBlockView(blockId), localDataService.viewFieldIds(blockId)]).then(([v, ids]) => {
      if (cancelled) return
      setView(v ?? NO_VIEW)
      setApplicable(new Set(ids))
    })
    return () => {
      cancelled = true
    }
  }, [blockId, blockVersion, childrenVersion, searchVersion])

  const save = async (next: BlockView) => {
    const before = view
    setView(next)
    await localDataService.setBlockView(blockId, next)
    bump(undefined, undefined, { travel: viewChangeTravels(before, next) })
  }

  return { view, applicable, save, filterSource: filterSource.current }
}
