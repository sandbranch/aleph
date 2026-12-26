import { DAYS_BLOCK_ID, FAVORITES_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID } from '@aleph/shared'
import type { AppView } from '../contexts/NavigationContext.js'
import { calendarLevelAt } from './calendar.js'

// Which tabs take a drag of rows, and where the rows go
// (docs/plans/drag-to-a-tab.md). A tab's page is a node, or the day a Today
// tab stands for when you let go. A page whose rows are found (a search node,
// a tag's page), a calendar level above a day, and the Library, Tags,
// Properties, Graph, Map and Trash take none. The strip marks each tab with
// what these say (`dropAttributes`), and the drag reads it back
// (`lib/tab-drag.ts`).

/** The page of a Today tab: the day is found, or made, as the rows are let go. */
export const TODAY_PAGE = 'today'

export interface DropPage {
  /** The node the rows go under, or `TODAY_PAGE`. */
  page: string
  /** The page and the nodes above it: dragging one of them onto it would put it inside itself. */
  path: readonly string[]
}

/** Anchors with no rows of their own to drop into. */
const NO_DROP = new Set<string>([DAYS_BLOCK_ID, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, PROPERTIES_BLOCK_ID, FAVORITES_BLOCK_ID])

/** The page a view shows, when rows can go there; `kind` is its node's. */
export function dropPageOfView(view: AppView, kind: string | null | undefined): DropPage | null {
  if (view.type === 'section') {
    if (view.section === 'home') return { page: HOME_BLOCK_ID, path: [HOME_BLOCK_ID] }
    return view.section === 'calendar' ? { page: TODAY_PAGE, path: [] } : null
  }
  if (view.type !== 'block' || kind === 'search' || NO_DROP.has(view.blockId)) return null
  // A tag's page, and a year or a month: the stack holds the nodes above the page.
  if (view.hoistStack[view.hoistStack.length - 1] === TAGS_BLOCK_ID) return null
  const level = view.rootId === DAYS_BLOCK_ID ? calendarLevelAt(view.hoistStack.length) : null
  if (level === 'year' || level === 'month') return null
  return { page: view.blockId, path: [...view.hoistStack, view.blockId] }
}

/** A child shown as a tab of its parent's page (a node laid out as Tabs). */
export function childDropPage(parentId: string, childId: string, kind: string | null | undefined): DropPage | null {
  return kind === 'search' ? null : { page: childId, path: [parentId, childId] }
}

/** Whether a tab's page takes these rows: none of them is the page or holds it. */
export function takesDrop(page: DropPage, dragged: readonly string[]): boolean {
  return !dragged.some((id) => page.path.includes(id))
}

/** What a tab's element says of itself to a drag: nothing for the tab in front. */
export function dropAttributes(tabId: string, page: DropPage | null, inFront: boolean): Record<string, string | undefined> {
  const takes = !inFront && page !== null
  return { 'data-tab-id': tabId, 'data-drop-page': takes ? page.page : undefined, 'data-drop-path': takes ? page.path.join(' ') : undefined }
}
