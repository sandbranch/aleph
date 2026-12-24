import { useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarDay } from '@aleph/shared'
import { useTopicVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { dayYearCss } from '../lib/day-years.js'
import { DAYS_TOPIC } from '../lib/land-changes.js'
import { nowDate } from '@aleph/shared/clock'

/** How long a run of writes settles before the days are read again. */
const REFRESH_MS = 400

/**
 * The stylesheet that draws a year after each link to a day outside this
 * year (lib/day-years.ts). The days are read again once a run of writes
 * under the Calendar settles (EA6), as the link tints are, since a mention
 * of a new date makes its day.
 */
export function useDayYearCss(): string {
  const graphVersion = useTopicVersion(DAYS_TOPIC)
  const [days, setDays] = useState<readonly CalendarDay[] | null>(null)
  const first = useRef(true)
  useEffect(() => {
    let cancelled = false
    const read = () => {
      localDataService
        .listCalendarDays()
        .then((list) => { if (!cancelled) setDays(list) })
        .catch(() => {
          // why: the links keep the years they show.
        })
    }
    if (first.current) {
      first.current = false
      read()
      return () => { cancelled = true }
    }
    const timer = setTimeout(read, REFRESH_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [graphVersion])
  // This year, read when the days are: a year that turns while Aleph runs
  // takes the next write to show.
  return useMemo(() => dayYearCss(days ?? [], nowDate().getFullYear()), [days])
}
