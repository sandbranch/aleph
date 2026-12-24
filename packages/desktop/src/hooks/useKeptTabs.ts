import { useCallback, useState } from 'react'
import type { AppView } from '../contexts/NavigationContext.js'
import { keepTabs, moveKeptTabs, readKeptTabs, type KeptTabs } from '../lib/kept-tabs.js'
import { moveRecentSearches } from '../lib/recent-searches.js'

/**
 * The window's tabs kept for the next launch (backlog #141): the tabs the
 * last launch left, read once as the window opens, and the keeper the
 * navigation tells of each change. `keepAs` is the workspace the side pane
 * keeps its tabs for. A second window keeps them only while it is open, for
 * its own reloads (`lib/kept-tabs.ts`). `movedFrom` is the path a move of the
 * workspace's folder opened it from (#1694): what was kept for that path, tabs,
 * the side pane's and the recent searches, moves to `workspace` before they are
 * read, unless `workspace` has its own.
 */
export function useKeptTabs(
  workspace: string | null,
  movedFrom: string | null = null,
): {
  keepAs: string | null
  initialTabs: KeptTabs | null
  onTabsChange: (views: AppView[], active: number) => void
} {
  const keepAs = workspace
  const [initialTabs] = useState(() => {
    if (keepAs === null) return null
    if (movedFrom !== null && movedFrom !== keepAs) {
      moveKeptTabs(movedFrom, keepAs)
      moveRecentSearches(movedFrom, keepAs)
    }
    return readKeptTabs(keepAs)
  })
  const onTabsChange = useCallback(
    (views: AppView[], active: number) => {
      if (keepAs !== null) keepTabs(keepAs, { views, active })
    },
    [keepAs],
  )
  return { keepAs, initialTabs, onTabsChange }
}
