import { dropPageOfView, type DropPage } from '../lib/drop-page.js'
import type { AppView } from '../contexts/NavigationContext.js'
import { useBlock } from './useBlock.js'

// What the side pane's strip reads of each of its tabs (App.tsx, `SidePaneBar`):
// the same functions for every tab, as `TabStrip` asks.

export const sideTabTitle = (tab: { id: string; title: string }): string => tab.title

export const sideTabNode = (tab: { page: string | null }): string | null => tab.page

/**
 * Where rows dragged onto a side pane tab go (docs/plans/drag-to-a-tab.md):
 * the Page tab's page. The Map tab and a tool's take none.
 */
export function useSideTabDropPage(tab: { id: string; view?: AppView | null }): DropPage | null {
  const view = tab.id === 'page' ? (tab.view ?? null) : null
  const { block } = useBlock(view?.type === 'block' ? view.blockId : '')
  return view === null ? null : dropPageOfView(view, block?.kind)
}
