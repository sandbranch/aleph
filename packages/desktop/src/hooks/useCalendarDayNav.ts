import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarDay, CalendarPath } from '@aleph/shared'
import { useHistoryInView } from '../contexts/HistoryContext.js'
import { addDays, dateParts, isoOf, isoOfParts } from '../lib/day-stream.js'
import { localDataService } from '../services/local-data-service.js'
import { usePrefetchPage } from './usePrefetchPage.js'
import { nowDate } from '@aleph/shared/clock'

/** Where a day's buttons and picker take the page: a day's ids, from the top. A step's page is read ahead and fades with no wait. */
type OnNavigateToDate = (path: CalendarPath, opts?: { step?: boolean }) => void

/**
 * While a fade runs, the main column takes no pointer: a column named for a
 * view transition is left out of hit testing (measured 2026-12-14 with
 * `elementFromPoint` at a button's centre: the layout beneath answers from
 * the fade's start to its end, whatever `pointer-events` the column or the
 * pictures carry). A press on a day's button then lands on the layout, and
 * is lost. It is handed to the button under it, so the next step can cut
 * the fade, and only a press the layout itself took (docs/plans/day-page-steps.md, #1502).
 * It is read at the press, not at the click: with a side pane open the layout
 * got the press and no click followed (measured 2026-12-15, #1618), so a
 * chain of presses lost its second and third.
 */
function useFadeHandOver(on: boolean): void {
  useEffect(() => {
    if (!on) return
    const handOver = (e: PointerEvent) => {
      if (!document.documentElement.classList.contains('view-fading')) return
      // Only a press that fell through the column to a layout above it: one
      // on an overlay (the Settings window, a menu) is that overlay's own.
      const main = document.querySelector('.app-main:not(.app-main--side)')
      if (main === null || !(e.target instanceof Node) || e.target === main || !e.target.contains(main)) return
      for (const button of main.querySelectorAll<HTMLButtonElement>('.calendar-nav-btn')) {
        const box = button.getBoundingClientRect()
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) continue
        button.click()
        return
      }
    }
    window.addEventListener('pointerdown', handOver, true)
    return () => {
      window.removeEventListener('pointerdown', handOver, true)
    }
  }, [on])
}

/**
 * In a past version the buttons and the picker reach only the days it
 * holds, read from it, so nothing is made: getting a day made one in the
 * version's copy, a page that exists nowhere, its history one version long
 * (your answer, 2026-10-18). The days it lacks are greyed out.
 */
function usePastDays(inPast: boolean) {
  const [pastDays, setPastDays] = useState<Map<string, CalendarDay> | null>(null)
  useEffect(() => {
    if (!inPast) return
    let cancelled = false
    void localDataService
      .listCalendarDays()
      .then((days) => {
        if (!cancelled) setPastDays(new Map(days.map((d) => [d.iso, d])))
      })
      .catch((e: unknown) => {
        console.error('[calendar] reading the days of the version in view failed', e)
      })
    return () => {
      cancelled = true
    }
  }, [inPast])
  const pastIsos = useMemo(() => (pastDays === null ? [] : [...pastDays.keys()].sort()), [pastDays])
  return { pastDays, pastIsos }
}

/**
 * A Calendar page's buttons and picker: the day before and after the one
 * shown, today, a date picked, and in a past version the days it holds.
 *
 * The buttons count from the day the last press asked for (the aim), not from
 * the day the page shows, so three quick presses take you three days back
 * whatever the main process and the fades are doing. Every press and jump
 * takes the next sequence number, and an answer a later one overtook never
 * lands (docs/plans/day-page-steps.md, #1502). A step reads its page ahead
 * before it lands.
 */
export function useCalendarDayNav(currentDate: Date | null, onNavigateToDate: OnNavigateToDate | undefined) {
  const prefetchPage = usePrefetchPage()
  const currentIso = currentDate ? isoOf(currentDate) : null
  const aim = useRef<{ iso: string; seq: number } | null>(null)
  const seq = useRef(0)
  const inFlight = useRef(0)

  // The aim ends when the page shows it, or when the shown day changes with
  // nothing in flight (Back, a link).
  useEffect(() => {
    if (aim.current !== null && (currentIso === aim.current.iso || inFlight.current === 0)) aim.current = null
  }, [currentIso])

  useFadeHandOver(onNavigateToDate !== undefined)

  const go = useCallback(
    async (iso: string, step: boolean, resolve: () => Promise<CalendarPath>) => {
      if (!onNavigateToDate) return
      const mine = ++seq.current
      aim.current = { iso, seq: mine }
      inFlight.current++
      try {
        const path = await resolve()
        if (step) await prefetchPage(path.dayId)
        if (seq.current !== mine) return
        onNavigateToDate(path, step ? { step: true } : undefined)
      } catch (e) {
        if (seq.current === mine) aim.current = null
        console.error('[calendar] a day could not be opened', e)
      } finally {
        inFlight.current--
      }
    },
    [onNavigateToDate, prefetchPage],
  )

  const navigateToToday = useCallback(() => go(isoOf(nowDate()), false, () => localDataService.getOrCreateToday()), [go])

  const navigateToDate = useCallback(
    (year: number, month: number, day: number) => go(isoOfParts(year, month, day), false, () => localDataService.getOrCreateDate(year, month, day)),
    [go],
  )

  const inPast = useHistoryInView()
  const { pastDays, pastIsos } = usePastDays(inPast)
  const pastPrev = currentIso === null ? undefined : pastIsos.filter((iso) => iso < currentIso).at(-1)
  const pastNext = currentIso === null ? undefined : pastIsos.find((iso) => iso > currentIso)
  const pastToday = pastDays?.has(isoOf(nowDate())) === true
  const pathOfPast = useCallback(
    (iso: string): Promise<CalendarPath> => {
      const day = pastDays?.get(iso)
      return day === undefined
        ? Promise.reject(new Error(`the version holds no day ${iso}`))
        : Promise.resolve({ dayId: day.blockId, monthId: day.monthId, yearId: day.yearId })
    },
    [pastDays],
  )
  const goToPastDay = useCallback(
    (iso: string | undefined) => {
      if (iso === undefined || pastDays?.has(iso) !== true) return Promise.resolve()
      return go(iso, false, () => pathOfPast(iso))
    },
    [pastDays, go, pathOfPast],
  )

  // The day before or after the aim, or the shown day when there is none. In a
  // past version, the nearest day it holds on that side, which reads its own
  // days with no IPC.
  const step = useCallback(
    async (offset: number) => {
      const from = aim.current?.iso ?? currentIso
      if (from === null) return
      if (!inPast) {
        const target = addDays(from, offset)
        const [year, month, day] = dateParts(target)
        await go(target, true, () => localDataService.getOrCreateDate(year, month, day))
        return
      }
      const target = offset < 0 ? pastIsos.filter((iso) => iso < from).at(-1) : pastIsos.find((iso) => iso > from)
      if (target === undefined) return
      await go(target, true, () => pathOfPast(target))
    },
    [currentIso, inPast, pastIsos, go, pathOfPast],
  )

  return { step, navigateToToday, navigateToDate, inPast, pastDays, pastPrev, pastNext, pastToday, goToPastDay }
}
