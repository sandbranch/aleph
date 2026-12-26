import { DAYS_BLOCK_ID } from '@aleph/shared'
import type { AppView } from '../contexts/NavigationContext.js'

// Which pages take writing mode (docs/plans/writing-mode.md): a node, a day and
// the Notebook. The Calendar's section shows today's page, or the days in one
// list, so it takes the mode as any day does. Any other section, the weekly review, a search node and a past
// version of a page are off, since each needs the chrome the mode hides.

/** What is known of the page's node: its id and kind, or nothing while it reads. */
export interface PageNode {
  id: string
  kind: string | null
}

/**
 * Whether the page in view takes the mode. A node still being read counts as
 * taking it when `unread` says so: a window already in the mode follows a link
 * without leaving it while the next node loads, and a window out of it waits
 * for the read before going in.
 */
export function pageTakesWritingMode(view: AppView, node: PageNode | null, opts: { pastVersion: boolean; unread: boolean }): boolean {
  if (opts.pastVersion) return false
  if (view.type === 'section') return view.section === 'home' || view.section === 'calendar'
  if (view.type === 'review') return false
  if (view.blockId === DAYS_BLOCK_ID) return false
  if (node?.id !== view.blockId) return opts.unread
  return node.kind !== 'search'
}
