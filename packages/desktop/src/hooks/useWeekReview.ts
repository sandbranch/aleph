import { useCallback, useEffect, useState } from 'react'
import { DAYS_BLOCK_ID, type ReferenceEntry, type WeekList, type WeekReview, type WeekTagGroup } from '@aleph/shared'
import { useDataVersion, useTopicVersion } from '../contexts/DataVersion.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { GRAPH_SETTLED_TOPIC } from '../services/data-version-bridge.js'
import { keepUnchanged } from '../lib/keep-rows.js'
import { getWeekReview, getWeekReviewGroup } from '../lib/week-review-ipc.js'
import { localDataService } from '../services/local-data-service.js'

// The weekly review's lists, read when the page opens and again once writing
// pauses, as the panels read theirs (docs/plans/weekly-review.md). An entry
// that didn't change keeps its object, so its row doesn't render again.

const entryKey = (entry: ReferenceEntry) => entry.placement.id

function keptGroups(prev: readonly WeekTagGroup[], next: readonly WeekTagGroup[]): WeekTagGroup[] {
  return next.map((group) => {
    const before = prev.find((g) => g.tag === group.tag)
    return before === undefined ? group : { ...group, entries: keepUnchanged(before.entries, group.entries, entryKey) }
  })
}

function kept(prev: WeekReview, next: WeekReview): WeekReview {
  return {
    ...next,
    finished: { ...next.finished, groups: keptGroups(prev.finished.groups, next.finished.groups) },
    made: { ...next.made, groups: keptGroups(prev.made.groups, next.made.groups) },
  }
}

/** Moves once writing pauses, and on a refresh of everything. */
function useSettled(): string {
  const settled = useTopicVersion(GRAPH_SETTLED_TOPIC)
  const { version } = useDataVersion()
  return `${settled}:${version}`
}

/** The review of the week of `week`, this week for null; null until it is read. */
export function useWeekReview(week: string | null): WeekReview | null {
  const settled = useSettled()
  const [review, setReview] = useState<WeekReview | null>(null)
  useEffect(() => {
    let live = true
    void getWeekReview(week).then(
      (next) => {
        if (live) setReview((prev) => (prev?.week === next.week ? kept(prev, next) : next))
      },
      (err: unknown) => {
        console.error('the weekly review failed to read:', err)
      },
    )
    return () => {
      live = false
    }
  }, [week, settled])
  return review
}

/** Every row of a tag's group, read while `open`; null until it is read. */
export function useWeekReviewGroup(week: string, list: WeekList, tag: string | null, open: boolean): ReferenceEntry[] | null {
  const settled = useSettled()
  const [entries, setEntries] = useState<ReferenceEntry[] | null>(null)
  useEffect(() => {
    if (!open) return
    let live = true
    void getWeekReviewGroup(week, list, tag).then(
      (next) => {
        if (live) setEntries((prev) => (prev === null ? next : keepUnchanged(prev, next, entryKey)))
      },
      (err: unknown) => {
        console.error('a group of the weekly review failed to read:', err)
      },
    )
    return () => {
      live = false
    }
  }, [week, list, tag, open, settled])
  return entries
}

/** Opens the page of the day `date`, `YYYY-MM-DD`, made if the Calendar has none, as the date picker does. */
export function useOpenDay(): (date: string) => void {
  const { navigateToBlock } = useNavigationContext()
  return useCallback(
    (date: string) => {
      const [y, m, d] = date.split('-').map(Number) as [number, number, number]
      void localDataService.getOrCreateDate(y, m, d).then((path) => {
        navigateToBlock(path.dayId, [DAYS_BLOCK_ID, path.yearId, path.monthId], 0, 'day')
      })
    },
    [navigateToBlock],
  )
}
