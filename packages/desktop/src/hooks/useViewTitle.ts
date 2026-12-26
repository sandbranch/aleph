import { DAYS_BLOCK_ID, calendarLabel } from '@aleph/shared'
import { useBlock } from './useBlock.js'
import type { AppView } from '../contexts/NavigationContext.js'
import { blockTitleText } from '../lib/render-links.js'
import { useShownText } from './useShownText.js'
import { SECTION_LABELS } from '../lib/sections.js'
import { calendarLevelAt } from '../lib/calendar.js'

// A tab's name (W1) and the side pane's (W3, docs/plans/tabs-and-windows.md).

/** A view's name: its section's, or its page's title (a day as "Friday, 9 October"). */
export function useViewTitle(view: AppView): string {
  const { block } = useBlock(view.type === 'block' ? view.blockId : '')
  const shown = useShownText()
  if (view.type === 'review') return 'Weekly review'
  if (view.type === 'section') return view.section === 'calendar' ? 'Today' : SECTION_LABELS[view.section]
  const level = view.rootId === DAYS_BLOCK_ID ? calendarLevelAt(view.hoistStack.length) : null
  const calendar = level !== null && block ? calendarLabel(level, block.content) : null
  return calendar ?? ((block ? shown(block.id, blockTitleText(block), block.content) : '').trim() || 'Untitled')
}
