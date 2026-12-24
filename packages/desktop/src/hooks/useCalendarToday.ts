import { useCallback, useEffect, useState } from 'react'
import { DAYS_BLOCK_ID } from '@aleph/shared'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { useDataVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'

/** Whether the window is on today's day, and a way to go there (the sidebar's Today button). */
export function useCalendarToday(): { isOnToday: boolean; goToday: (e: React.MouseEvent) => Promise<void> } {
  const { view, navigateToBlock } = useNavigationContext()
  // Hide the shortcut while we're already on today's day node — the
  // button would be a no-op. `peekToday` is non-creating: if today's
  // day block doesn't exist yet we just leave the button visible
  // (clicking it will create the node, which is the desired behavior).
  const [todayDayId, setTodayDayId] = useState<string | null>(null)
  const { version } = useDataVersion()
  // Read again on each navigation too: today's day comes to exist when the
  // Calendar first opens it, which bumps no data version, and a read made
  // before that kept the button on today's page.
  useEffect(() => {
    let cancelled = false as boolean
    void (async () => {
      const path = await localDataService.peekToday()
      if (!cancelled) setTodayDayId(path?.dayId ?? null)
    })()
    return () => {
      cancelled = true
    }
  }, [version, view])
  // Two ways the user can be "on today":
  //   1. Default calendar landing → view.type === 'section', section === 'calendar'.
  //      The Outliner inside CalendarSection hoists to today's day node on mount.
  //   2. Explicit nav to today (e.g. via the Today button itself, or a
  //      breadcrumb) → view.type === 'block' with blockId matching today.
  // Inner hoist navigations within the calendar Outliner route through
  // navigateToBlock, so they transition into case (2) — the section-view
  // check only matches the unperturbed default landing.
  const isOnToday =
    (view.type === 'section' && view.section === 'calendar') ||
    (view.type === 'block' && view.rootId === DAYS_BLOCK_ID && todayDayId != null && view.blockId === todayDayId)

  const onClick = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      const path = await localDataService.getOrCreateToday()
      navigateToBlock(path.dayId, [DAYS_BLOCK_ID, path.yearId, path.monthId], 0, 'day')
    },
    [navigateToBlock],
  )
  return { isOnToday, goToday: onClick }
}
