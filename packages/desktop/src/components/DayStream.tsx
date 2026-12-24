import { memo, useCallback, useId, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import type { VirtualItem } from '@tanstack/react-virtual'
import { DAYS_BLOCK_ID, MONTH_NAMES, calendarLabel, formatDayLabel, generateKeyBetween, type CalendarDay, present, nowDate } from '@aleph/shared'
import { listEnd, useChildren } from '../hooks/useChildren.js'
import { useCalendarDays } from '../hooks/useCalendarDays.js'
import { useDayPreload } from '../hooks/useDayPreload.js'
import { useDataVersion } from '../contexts/DataVersion.js'
import { VIEW_AGAIN_EVENT, isCalendarDayView, useNavigationContext, type AppView } from '../contexts/NavigationContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useRowList, useRowStop } from '../contexts/RowsModelContext.js'
import { localDataService } from '../services/local-data-service.js'
import { trailLine } from '../hooks/useStickyTrail.js'
import { typeHeldKeysInto } from '../lib/held-keys.js'
import { outlineScroller } from '../lib/edge-scroll.js'
import { MOTION } from '../lib/motion.js'
import { RANK } from '../lib/visible-rows.js'
import {
  FUTURE_DAYS,
  addDays,
  aheadLabel,
  dateParts,
  dayIndex,
  dayList,
  entryDate,
  entryHolding,
  foldLabel,
  isoOf,
  isoOfParts,
  type DayFold,
  type DayList,
} from '../lib/day-stream.js'
import { CalendarDatePicker } from './CalendarDatePicker.js'
import { Icon } from './Icon.js'
import { AddBlockRow } from './AddBlockRow.js'
import { TodayMarker } from './TodayMarker.js'
import { OutlineItem } from './OutlineItem.js'
import { ReferencesSection } from './ReferencesSection.js'
import { RowWindow, type RowWindowHandle } from './outliner/RowWindow.js'
import { Button } from './buttons/Button.js'

// The continuous calendar (VZ2, docs/plans/virtualization.md): the days in
// one list, newest first, today's heading under the trail when it opens.
// Each day is its own row, the one the month's page lists (rule §10),
// dressed as a heading (`dayHeading`) and open, with its + row and its
// References after its rows. A date with no day in the file shows
// as its heading and a + row; writing there makes the day. The list holds
// every date a week either side of today, and past that the days that exist
// and the empty dates between them, a run of three or more as one fold; it
// ends at its oldest day (`lib/day-stream.ts`,
// docs/plans/continuous-calendar-reach.md). The list is windowed
// (`RowWindow`): a day mounts, and loads its rows, as it nears the screen.

/** A day's height before it is measured: its heading and its + row. */
const DAY_ESTIMATE_PX = 120

/** A fold's, and the end's, before they are measured: a line and the room around it. */
const EDGE_ESTIMATE_PX = 48

/**
 * How far past each edge of the view days mount, in pixels: about a screen.
 * In days, it held screens of rows mounted when days are tall (several
 * levels open, 2026-10-16); in pixels, small days mount several at a time
 * and tall ones one or two.
 */
const DAY_OVERSCAN_PX = 1000

/**
 * Days that mounted stay mounted until the view is this far past them,
 * about two screens, so a scroll back and forth doesn't mount them again.
 */
const DAY_KEEP_PX = 2000

/** The least a day stands at: its heading and its + row, with no rows. */
const DAY_LEAST_PX = 84

/**
 * Days past each edge of the mounted ones whose rows, fields and References
 * are read before they mount (`useDayPreload`): as many as could mount over
 * the overscan's distance, were they all without rows. At four, one step of
 * a scroll through small days mounted a fifth no read had asked for, at its
 * name alone (backlog #1972).
 */
const DAY_READ_AHEAD = Math.ceil(DAY_OVERSCAN_PX / DAY_LEAST_PX)

/** Today (Cmd+Shift+1, the palette) asked while the list shows. */
export const CALENDAR_TODAY_EVENT = 'aleph:calendar-today'

/** What the day controls ask of the list. */
export interface DayStreamHandle {
  /** The date of the day at the trail's line. */
  current: () => string
  /**
   * Bring a date's heading under the trail. A date the list shows glides
   * when it is near and fades when it is far. A date it doesn't show (past
   * the week ahead, inside a fold, before its end) is revealed: it joins the
   * list for the session as a day never made, and nothing is written.
   * `step`, a press of Previous or Next day, never fades.
   */
  goTo: (iso: string, opts?: { step?: boolean }) => void
  /** A day's path from Calendar, its year and month, for a walk from a row in it. */
  pathTo: (dayId: string) => string[] | null
}

/** Where the view stood: the day at the trail's line, and how far into it. */
interface Anchor {
  iso: string
  /** Pixels from the day's top to the line. */
  offset: number
}

/**
 * The dates revealed, the heights measured and the day the view stood on,
 * kept for the next mount: Back and Forward come back to that day, at that
 * depth.
 */
let kept: { shown: ReadonlySet<string>; measurements: VirtualItem[]; anchor: Anchor | null } | null = null

/** How long a glide to a near day runs: the motion language's slow step. */
const GLIDE_MS = MOTION.flow * 1000

/** Fast at the start, settling slowly, as `--ease-out` does. */
const easeOut = (t: number) => 1 - (1 - t) ** 4

const reducedMotion =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

function scrollPadding(scroller: HTMLElement): number {
  return parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
}

/**
 * The line a day lands on: the sticky trail's bottom edge where it holds,
 * where the trail reads which day the view is in. Read from the trail's own
 * place, before it holds too: its mark comes a frame after the scroll that
 * makes it hold, and a day placed in between landed a row high for that frame
 * (backlog #36).
 */
function headingLine(scroller: HTMLElement): number {
  const trail = scroller.querySelector<HTMLElement>('.sticky-trail')
  return trail === null ? scroller.getBoundingClientRect().top + scrollPadding(scroller) : trailLine(trail, scroller).line
}

/** A heading's line: the day's name, and on today the marker beside it. */
function DayHeadingLine({ today, children }: { today: boolean; children: ReactNode }) {
  if (!today) return <>{children}</>
  return (
    <span className="day-heading-line">
      {children}
      <TodayMarker />
    </span>
  )
}

/** A day's name as its heading shows it, "Friday, 16 October"; today's takes a marker beside it (`DayHeadingLine`). */
function dayName(iso: string, content: string | null): string {
  const [y, m, d] = dateParts(iso)
  return (content === null ? null : calendarLabel('day', content)) ?? formatDayLabel(d, present(MONTH_NAMES[m - 1]), y)
}

interface DayStreamProps {
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
  handle: Ref<DayStreamHandle>
  /**
   * The day the view names: every way to a day lands here in the continuous
   * mode (your word, 2026-10-16: "every path to a day node should display
   * it within the rolling calendar"). Null for the Calendar's own view.
   */
  landingDayId: string | null
}

export function DayStream({ onHoist, onNavigateAbsolute, handle, landingDayId }: DayStreamProps) {
  const { days, refresh } = useCalendarDays()
  const { view, lastMove, crossFade } = useNavigationContext()
  const { containerRef } = useOutlinerContext()
  const windowRef = useRef<RowWindowHandle>(null)
  const today = useMemo(() => isoOf(nowDate()), [])

  // The first day of each date: the one a date opens (`getOrCreateDate`).
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarDay>()
    for (const day of days ?? []) if (!map.has(day.iso)) map.set(day.iso, day)
    return map
  }, [days])

  // Each day's date by its block, every copy of a date included.
  const dateOfDay = useMemo(() => new Map((days ?? []).map((d) => [d.blockId, d.iso])), [days])

  // The dates revealed this session: a date the list didn't show, picked or
  // stepped to, shown as a day never made.
  const [shown, setShown] = useState<ReadonlySet<string>>(() => kept?.shown ?? new Set())
  const shownRef = useRef(shown)
  shownRef.current = shown

  // Every date a week either side of today, the days that exist and the
  // dates between them past it, the days ahead of the week above (your
  // answer, 2026-10-16), and the end.
  const top = useMemo(() => addDays(today, FUTURE_DAYS), [today])
  const list = useMemo<DayList | null>(
    () => (days === null ? null : dayList(today, days.map((d) => d.iso), shown)),
    [days, shown, today],
  )
  const ready = list !== null
  const keys = useMemo(() => {
    if (list === null) return []
    return list.entries.map((entry) => {
      if (entry.kind === 'fold') return foldKey(entry)
      if (entry.kind === 'end') return END_KEY
      return byDate.get(entry.iso)?.placementId ?? emptyDayKey(entry.iso)
    })
  }, [list, byDate])
  const blockIds = useMemo(
    () => (list === null ? [] : list.entries.map((entry) => (entry.kind === 'date' ? byDate.get(entry.iso)?.blockId ?? null : null))),
    [list, byDate],
  )
  // The days are the page's top-level rows in the visible-rows model.
  useRowList([RANK.children], keys)

  const scroller = useCallback(
    () => (containerRef.current === null ? null : outlineScroller(containerRef.current)),
    [containerRef],
  )

  const listRef = useRef(list)
  listRef.current = list
  const byDateRef = useRef(byDate)
  byDateRef.current = byDate

  // The days a few past the mounted ones are read ahead, as the span moves
  // and as the view scrolls, so each is fresh when it mounts.
  const preload = useDayPreload()
  const spanRef = useRef<{ first: number; last: number } | null>(null)
  const mountedRef = useRef(new Set<string>())
  const readAhead = useCallback(() => {
    const span = spanRef.current
    const l = listRef.current
    if (span === null || l === null) return
    const ahead: CalendarDay[] = []
    const mounted = new Set<string>()
    for (let i = span.first - DAY_READ_AHEAD; i <= span.last + DAY_READ_AHEAD; i++) {
      const entry = l.entries[i]
      if (entry?.kind !== 'date') continue
      const day = byDateRef.current.get(entry.iso)
      if (day === undefined) continue
      if (i >= span.first && i <= span.last) mounted.add(day.blockId)
      else ahead.push(day)
    }
    const unmounted = [...mountedRef.current].filter((id) => !mounted.has(id))
    mountedRef.current = mounted
    if (ahead.length > 0 || unmounted.length > 0) preload(ahead, unmounted)
  }, [preload])

  /** The entry holding a date as the list is now: its own, or the fold it is in; null past the list's end. */
  const indexOf = useCallback((iso: string): number | null => {
    const l = listRef.current
    return l === null ? null : entryHolding(l, iso)
  }, [])

  /** The mounted entry at an index, if it is mounted. */
  const entryOf = useCallback((index: number): HTMLElement | null => {
    return containerRef.current?.querySelector<HTMLElement>(`.day-stream .outline-window-item[data-index="${index}"]`) ?? null
  }, [containerRef])

  // Where the view stands, read as it scrolls, so a remount can come back.
  const anchorRef = useRef<Anchor | null>(null)
  /** Where a jump under way lands, and until when it counts as under way. */
  const aimRef = useRef<{ iso: string; until: number } | null>(null)
  const readAnchor = useCallback((): Anchor | null => {
    const s = scroller()
    const l = listRef.current
    if (s === null || l === null) return null
    const line = headingLine(s)
    const items = containerRef.current?.querySelectorAll<HTMLElement>('.day-stream .outline-window-item:not(.is-pinned-away)') ?? []
    for (const el of items) {
      const box = el.getBoundingClientRect()
      if (box.bottom <= line + 1) continue
      const index = Number(el.dataset.index)
      return Number.isFinite(index) ? { iso: entryDate(l, index), offset: Math.max(0, Math.round(line - box.top)) } : null
    }
    return null
  }, [scroller, containerRef])

  // The room under the end, so the furthest scroll puts the oldest day's
  // heading at the trail's line, where every jump lands a day: Previous and
  // Next count from the day at the line, and the trail names it.
  const [endRoom, setEndRoom] = useState(0)
  const streamRef = useRef<HTMLDivElement>(null)
  const measureEnd = useCallback(() => {
    const s = scroller()
    const l = listRef.current
    const w = windowRef.current
    if (s === null || l === null || w === null) return
    const last = l.entries.length - 1
    const line = headingLine(s) - s.getBoundingClientRect().top
    const room = Math.max(0, s.clientHeight - line - w.sizeOf(last - 1) - w.sizeOf(last))
    setEndRoom((prev) => (Math.abs(prev - room) > 0.5 ? room : prev))
  }, [scroller])
  /** The span reaches the list's last two entries: the room's measure is current. */
  const nearEnd = useCallback((last: number): boolean => {
    const l = listRef.current
    return l !== null && last >= l.entries.length - 2
  }, [])
  useEffect(() => {
    const s = scroller()
    const stream = streamRef.current
    if (s === null) return
    const observer = new ResizeObserver(measureEnd)
    observer.observe(s)
    if (stream !== null) observer.observe(stream)
    return () => { observer.disconnect() }
  }, [scroller, measureEnd, ready])
  useEffect(() => { measureEnd() }, [list, measureEnd])

  useEffect(() => {
    const s = scroller()
    if (s === null) return
    let frame = 0
    const onScroll = () => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        anchorRef.current = readAnchor() ?? anchorRef.current
        readAhead()
        if (spanRef.current !== null && nearEnd(spanRef.current.last)) measureEnd()
      })
    }
    s.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      s.removeEventListener('scroll', onScroll)
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [scroller, readAnchor, readAhead, measureEnd, nearEnd])

  // Kept for the next mount, as the list unmounts.
  useEffect(() => () => {
    if (listRef.current !== null) kept = { shown: shownRef.current, measurements: windowRef.current?.snapshot() ?? [], anchor: anchorRef.current }
  }, [])
  const initialMeasurements = useMemo(() => kept?.measurements, [])

  // One movement at a time: a new jump ends the one under way, and so does
  // anything the user does to the view meanwhile (the wheel, a press, a key).
  const motion = useRef(0)
  // The entry the movement holds, and how far above the line, set at each of
  // its frames. While it holds one, the window leaves the view to it.
  const held = useRef<{ run: number; iso: string; offset: number } | null>(null)
  const holdsView = useCallback(() => held.current?.run === motion.current, [])
  useEffect(() => {
    const s = scroller()
    if (s === null) return
    const stop = () => { motion.current += 1 }
    // A key pressed in a dialog over the list does nothing to the view: the
    // Escape that closed Settings left the list between two days.
    const onKey = (e: KeyboardEvent) => {
      if (e.target === document.body || (e.target instanceof Node && s.contains(e.target))) stop()
    }
    s.addEventListener('wheel', stop, { passive: true })
    s.addEventListener('pointerdown', stop)
    window.addEventListener('keydown', onKey, true)
    return () => {
      s.removeEventListener('wheel', stop)
      s.removeEventListener('pointerdown', stop)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [scroller, ready])

  /** Puts the held entry in its place, by its own box when it is mounted, else by the window's sums. */
  const putHeld = useCallback(() => {
    const s = scroller()
    if (s === null || held.current === null || !holdsView()) return
    // The date's entry looked up at each frame: days arriving ahead of the
    // week move every index below them.
    const { iso, offset } = held.current
    const index = indexOf(iso)
    if (index === null) return
    const el = entryOf(index)
    if (el !== null) {
      const delta = el.getBoundingClientRect().top - (headingLine(s) - offset)
      if (Math.abs(delta) > 0.5) s.scrollTop += delta
      return
    }
    // Not mounted yet: the window's sums again. A list opened with no
    // fade (from the Graph) placed itself before the window could answer,
    // and stayed at the top of the list (your steps, 2026-10-16).
    const at = windowRef.current?.offsetOf(index)
    if (at != null) s.scrollTop = at - (headingLine(s) - s.getBoundingClientRect().top) + offset
  }, [scroller, holdsView, indexOf, entryOf])
  // Rows that land after a frame's own placement are laid out in that same
  // frame: the list's new height puts the entry back before the frame is
  // painted, where the next frame's placement showed the list a row off for
  // one (backlog #36).
  useEffect(() => {
    const stream = streamRef.current
    if (stream === null) return
    const observer = new ResizeObserver(putHeld)
    observer.observe(stream)
    return () => { observer.disconnect() }
  }, [putHeld, ready])

  /**
   * Holds the entry `offset` pixels above the line, frame after frame while
   * it mounts and its neighbours are measured: each measurement moves the
   * entries around it, so one placement doesn't land.
   */
  const settle = useCallback((iso: string, offset: number, frames: number, run = motion.current) => {
    held.current = { run, iso, offset }
    // As many frames as asked, and as long as they take at 60 a second: at
    // 120 the same count ended before the days' rows had come.
    const until = performance.now() + (frames * 1000) / 60
    const step = (left: number) => {
      if (run !== motion.current) return
      putHeld()
      if (left > 0 || performance.now() < until) requestAnimationFrame(() => { step(left - 1) })
      else held.current = null
    }
    requestAnimationFrame(() => { step(frames) })
  }, [putHeld])

  /** An entry's place at once: by its own box when mounted, else by the window's sums. */
  const place = useCallback((iso: string, offset: number) => {
    if (scroller() === null || indexOf(iso) === null) return
    held.current = { run: ++motion.current, iso, offset }
    putHeld()
    settle(iso, offset, 12)
  }, [scroller, putHeld, settle, indexOf])

  /**
   * A glide to a mounted entry, aimed again at each frame from the entry's
   * own box, so a height measured on the way moves the aim with it.
   */
  const glide = useCallback((iso: string) => {
    const s = scroller()
    const startIndex = indexOf(iso)
    const first = startIndex === null ? null : entryOf(startIndex)
    if (s === null || first === null) return
    const distance = first.getBoundingClientRect().top - headingLine(s)
    const started = performance.now()
    const run = ++motion.current
    const frame = (now: number) => {
      if (run !== motion.current) return
      const index = indexOf(iso)
      const el = index === null ? null : entryOf(index)
      if (el === null) {
        place(iso, 0)
        return
      }
      const t = Math.min(1, (now - started) / GLIDE_MS)
      held.current = { run, iso, offset: -distance * (1 - easeOut(t)) }
      putHeld()
      if (t < 1) requestAnimationFrame(frame)
      else settle(iso, 0, 2, run)
    }
    requestAnimationFrame(frame)
  }, [scroller, entryOf, place, putHeld, settle, indexOf])

  /**
   * To an entry the list shows: a glide when it is mounted; else at once for
   * a step, and under a fade for a pick, which may be far, its days loading
   * as it shows.
   */
  const jump = useCallback((index: number, iso: string, step: boolean) => {
    aimRef.current = { iso, until: performance.now() + GLIDE_MS + 200 }
    if (entryOf(index) !== null) {
      if (reducedMotion?.matches === true) place(iso, 0)
      else glide(iso)
      return
    }
    if (step) place(iso, 0)
    else crossFade(() => { place(iso, 0) })
  }, [entryOf, place, glide, crossFade])

  // A date revealed lands once the list holding it renders: by the glide when
  // a step's entry is drawn in the same commit, else at once.
  const pending = useRef<{ iso: string; how: 'step' | 'pick' } | null>(null)
  useLayoutEffect(() => {
    const want = pending.current
    if (want === null || list === null) return
    pending.current = null
    const index = dayIndex(list, want.iso)
    if (want.how === 'step' && index !== null && entryOf(index) !== null && reducedMotion?.matches !== true) glide(want.iso)
    else place(want.iso, 0)
  }, [list, place, glide, entryOf])

  /**
   * A date the list doesn't show joins it, as a day never made, and the list
   * lands on it: a pick under one fade, a step with none. Nothing is written,
   * and the next date revealed replaces it.
   */
  const reveal = useCallback((iso: string, how: 'step' | 'pick') => {
    aimRef.current = { iso, until: performance.now() + GLIDE_MS + 200 }
    const apply = () => {
      pending.current = { iso, how }
      // Only the latest revealed date stays: an earlier one nobody wrote in
      // goes, and a day with writing in it is in the days already.
      setShown((s) => (s.size === 1 && s.has(iso) ? s : new Set([iso])))
    }
    if (how === 'pick') crossFade(apply)
    else apply()
  }, [crossFade])

  // Opened anew, the list shows today's heading under the trail; arrived by
  // Back or Forward, the day the view stood on, as deep in it as it was.
  const placed = useRef(false)
  // The view whose day the list landed on, and the day the days were read
  // again for.
  const handledView = useRef<AppView | null>(null)
  const refreshedFor = useRef<string | null>(null)
  useLayoutEffect(() => {
    // Placed once the days are read: the days ahead of the week come
    // with them, and move every index below them.
    if (list === null || days === null || placed.current) return
    // A day just made (a date picked far ahead) is read again before landing.
    if (landingDayId !== null && !dateOfDay.has(landingDayId) && refreshedFor.current !== landingDayId) {
      refreshedFor.current = landingDayId
      void refresh()
      return
    }
    placed.current = true
    handledView.current = view
    const anchor = lastMove !== 'push' ? kept?.anchor ?? null : null
    const land = landingDayId !== null && (lastMove === 'push' || anchor === null) ? dateOfDay.get(landingDayId) ?? null : null
    const wanted = land !== null ? { iso: land, offset: 0 } : anchor ?? { iso: today, offset: 0 }
    // A date the list doesn't hold (ahead, past its end) lands on today.
    const at = entryHolding(list, wanted.iso) !== null ? wanted : { iso: today, offset: 0 }
    // Once the commit is done: the outline's container, which finds the
    // scroller, takes its ref after the effects of the rows inside it. Not a
    // frame on, which painted the list at its top first (backlog #36). The
    // room under the end comes before it, or a short list can't scroll so far.
    queueMicrotask(() => {
      flushSync(measureEnd)
      place(at.iso, at.offset)
    })
  }, [list, days, dateOfDay, landingDayId, lastMove, today, place, measureEnd, refresh, view])

  /**
   * The date of the day at the trail's line; while a jump is under way, the
   * day it lands on, so a second press counts on from there.
   */
  const current = useCallback((): string => {
    const aim = aimRef.current
    if (aim !== null && performance.now() < aim.until) return aim.iso
    return readAnchor()?.iso ?? today
  }, [readAnchor, today])

  /** A date's heading under the trail: gliding to a mounted one, a fade to a far pick, a date not shown revealed. */
  const goTo = useCallback((iso: string, opts?: { step?: boolean }) => {
    const l = listRef.current
    if (l === null) return
    const step = opts?.step === true
    const index = dayIndex(l, iso)
    if (index !== null) jump(index, iso, step)
    else reveal(iso, step ? 'step' : 'pick')
  }, [jump, reveal])

  // A new view while the list shows: a way to a day (a link, a crumb, the
  // graph) lands on it, and the Calendar's own (the sidebar, Today) on
  // today. Back and Forward keep the offset they give back.
  useEffect(() => {
    if (!placed.current || handledView.current === view) return
    if (lastMove !== 'push') {
      handledView.current = view
      return
    }
    const iso = landingDayId === null ? isoOf(nowDate()) : dateOfDay.get(landingDayId)
    if (iso === undefined) {
      if (refreshedFor.current !== landingDayId) {
        refreshedFor.current = landingDayId
        void refresh()
      }
      return
    }
    handledView.current = view
    goTo(iso)
  }, [view, landingDayId, lastMove, dateOfDay, goTo, refresh])


  const daysRef = useRef(days)
  daysRef.current = days
  const pathTo = useCallback((dayId: string): string[] | null => {
    const day = daysRef.current?.find((d) => d.blockId === dayId)
    return day === undefined ? null : [DAYS_BLOCK_ID, day.yearId, day.monthId]
  }, [])

  useImperativeHandle(handle, () => ({ current, goTo, pathTo }), [current, goTo, pathTo])

  // Today, asked from the keyboard or the palette while the list shows.
  useEffect(() => {
    const onToday = () => { goTo(isoOf(nowDate())) }
    window.addEventListener(CALENDAR_TODAY_EVENT, onToday)
    return () => { window.removeEventListener(CALENDAR_TODAY_EVENT, onToday) }
  }, [goTo])

  // The day the view names, asked for again after the list moved off it (a
  // link, a pin, a search): the list goes back to it.
  const dateOfDayRef = useRef(dateOfDay)
  dateOfDayRef.current = dateOfDay
  useEffect(() => {
    const onAgain = (e: Event) => {
      const again = (e as CustomEvent<AppView>).detail
      if (again.type !== 'block' || !isCalendarDayView(again)) return
      const iso = dateOfDayRef.current.get(again.blockId)
      if (iso !== undefined) goTo(iso)
    }
    window.addEventListener(VIEW_AGAIN_EVENT, onAgain)
    return () => { window.removeEventListener(VIEW_AGAIN_EVENT, onAgain) }
  }, [goTo])

  const onShown = useCallback((first: number, last: number) => {
    spanRef.current = { first, last }
    readAhead()
    if (nearEnd(last)) measureEnd()
  }, [readAhead, nearEnd, measureEnd])

  const estimateAt = useCallback(
    (i: number) => (list?.entries[i]?.kind === 'date' ? DAY_ESTIMATE_PX : EDGE_ESTIMATE_PX),
    [list],
  )

  const render = useCallback((index: number) => {
    const entry = list?.entries[index]
    if (list === null || entry === undefined) return null
    if (entry.kind === 'fold') return <FoldLine fold={entry} onPick={goTo} />
    if (entry.kind === 'end') return <EndOfDays oldest={entryDate(list, index)} onPick={goTo} />
    const day = byDate.get(entry.iso)
    const shownDay = day === undefined ? (
      <EmptyDay iso={entry.iso} today={entry.iso === today} refresh={refresh} />
    ) : (
      <StreamDay day={day} today={entry.iso === today} onHoist={onHoist} onNavigateAbsolute={onNavigateAbsolute} onOpen={goTo} />
    )
    // A day past the week says how far ahead it is, over its heading.
    return entry.ahead ? (
      <>
        <div className="day-stream-ahead">{aheadLabel(today, entry.iso)}</div>
        {shownDay}
      </>
    ) : shownDay
  }, [list, byDate, today, refresh, onHoist, onNavigateAbsolute, goTo])

  if (list === null) return null
  return (
    // A day stands at the estimate (`--day-estimate`, outliner.css) only if
    // it is skipped before any layout recorded its height.
    <div ref={streamRef} className="day-stream" style={{ '--day-estimate': `${DAY_ESTIMATE_PX}px` } as CSSProperties}>
      <div className="day-stream-later">
        <PickDayButton className="day-stream-later-btn" label="Pick a later day…" selected={addDays(top, 1)} onPick={goTo} />
      </div>
      <RowWindow
        keys={keys}
        blockIds={blockIds}
        render={render}
        estimate={estimateAt}
        overscanPx={DAY_OVERSCAN_PX}
        keepPx={DAY_KEEP_PX}
        skipOffscreen
        holdsView={holdsView}
        initialMeasurements={initialMeasurements}
        onShown={onShown}
        handle={windowRef}
      />
      <div className="day-stream-end-room" style={{ height: endRoom }} aria-hidden="true" />
    </div>
  )
}

interface PickDayButtonProps {
  label: string
  className: string
  /** The date the picker opens on. */
  selected: string
  onPick: (iso: string) => void
  /** Makes the button a stop the arrows reach, under this key in the list's model. */
  stopKey?: string
  describedBy?: string
  title?: string
}

/**
 * The text button that opens a date picker, at the list's top, in a fold and
 * at its end (rule §10: one button). A date picked goes to `onPick`; a picker
 * opened from the keyboard focuses its day, and Escape gives the focus back.
 */
function PickDayButton({ label, className, selected, onPick, stopKey, describedBy, title }: PickDayButtonProps) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [fromKeys, setFromKeys] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const ctx = useOutlinerContext()
  useRowStop(stopKey, buttonRef)
  const [y, m, d] = dateParts(selected)
  return (
    <>
      <Button
        variant="text"
        ref={buttonRef}
        className={`day-stream-pick ${className}`}
        data-row-stop={stopKey === undefined ? undefined : ''}
        aria-describedby={describedBy}
        title={title}
        // A stop for the arrows: they leave it as they leave an empty day's + row.
        onKeyDown={(e) => {
          if (stopKey === undefined || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          if (e.key === 'ArrowUp') ctx.focusPrev()
          else ctx.focusNext()
        }}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          setFromKeys(e.detail === 0)
          setAnchor((prev) => (prev ? null : rect))
        }}
      >
        <Icon name="calendar_ltr" size={16} />
        {label}
      </Button>
      {anchor && (
        <CalendarDatePicker
          anchorRect={anchor}
          selected={new Date(y, m - 1, d)}
          focusOnOpen={fromKeys}
          onPick={(py, pm, pd) => {
            setAnchor(null)
            onPick(isoOfParts(py, pm, pd))
          }}
          onClose={() => { setAnchor(null) }}
          onEscape={() => {
            setAnchor(null)
            buttonRef.current?.focus({ preventScroll: true })
          }}
          triggerRef={buttonRef}
        />
      )}
    </>
  )
}

/** A run of dates never made, as one line and the button that picks one of them. */
const FoldLine = memo(function FoldLine({ fold, onPick }: { fold: DayFold; onPick: (iso: string) => void }) {
  const id = useId()
  return (
    <div className="day-stream-fold">
      <span id={id} className="day-stream-fold-text">
        {foldLabel(fold, nowDate().getFullYear())}
      </span>
      <PickDayButton
        className="day-stream-fold-btn"
        label="Pick a day…"
        title="Pick one of these days"
        describedBy={id}
        selected={fold.newest}
        onPick={onPick}
        stopKey={foldKey(fold)}
      />
    </div>
  )
})

/** The list's end, under the oldest day: the picker for the days before it. */
function EndOfDays({ oldest, onPick }: { oldest: string; onPick: (iso: string) => void }) {
  return (
    <div className="day-stream-end">
      <PickDayButton className="day-stream-earlier-btn" label="Pick an earlier day…" selected={addDays(oldest, -1)} onPick={onPick} stopKey={END_KEY} />
    </div>
  )
}

/** A fold's key in the list and the model. */
function foldKey(fold: DayFold): string {
  return `stop:fold:${fold.oldest}`
}

/** The end's key in the list and the model. */
const END_KEY = 'stop:days-end'

/** A date with no day in the file: its key in the list and the model. */
function emptyDayKey(iso: string): string {
  return `stop:day:${iso}`
}

interface StreamDayProps {
  day: CalendarDay
  today: boolean
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
  /** The day's name pressed: its heading under the trail. */
  onOpen: (iso: string) => void
}

/** A day in the list: its row, from its month's children, open as a heading. */
const StreamDay = memo(function StreamDay({ day, today, onHoist, onNavigateAbsolute, onOpen }: StreamDayProps) {
  const { items } = useChildren(day.monthId)
  const index = items.findIndex((i) => i.block.id === day.blockId)
  const item = index < 0 ? undefined : items[index]
  const ancestorIds = useMemo(() => [DAYS_BLOCK_ID, day.yearId, day.monthId], [day.yearId, day.monthId])
  const name = dayName(day.iso, item?.block.content ?? null)
  // A click on the day's name brings its heading under the trail: a day is
  // shown in the list, wherever it is reached from.
  const overrides = useMemo(() => ({
    dayHeading: true,
    structural: false,
    draggable: false,
    pillable: false,
    mentions: false,
    task: false,
    referenceCount: false,
    contentCell: (
      <DayHeadingLine today={today}>
        <button type="button" className="day-heading-label" onClick={() => { onOpen(day.iso) }}>
          {name}
        </button>
      </DayHeadingLine>
    ),
  }), [name, onOpen, day.iso, today])
  const foot = useMemo(
    () => <DayFoot day={day} onHoist={onHoist} onNavigateAbsolute={onNavigateAbsolute} />,
    [day, onHoist, onNavigateAbsolute],
  )
  // Until its month's rows arrive, its name holds its place.
  if (item === undefined) {
    return (
      <div className="day-stream-day is-loading">
        <DayHeadingLine today={today}><div className="day-heading-label">{name}</div></DayHeadingLine>
      </div>
    )
  }
  return (
    <OutlineItem
      item={item}
      parentBlockId={day.monthId}
      grandparentBlockId={day.yearId}
      siblings={items}
      selfIndex={index}
      ancestorIds={ancestorIds}
      onHoist={onHoist}
      parentIsCalendarBlock
      decorationOverrides={overrides}
      belowSlotAppend={foot}
    />
  )
})

/** After a day's rows: its + row and its References, as on its page. */
function DayFoot({ day, onHoist, onNavigateAbsolute }: Omit<StreamDayProps, 'today' | 'onOpen'>) {
  const { items, held } = useChildren(day.blockId)
  const { bump } = useDataVersion()
  const ctx = useOutlinerContext()
  const append = useCallback(async () => {
    // A long day's last row may lie past the rows it shows (EA10).
    const last = await listEnd(day.blockId, held)
    const added = await localDataService.createBlock('', null, day.blockId, generateKeyBetween(last, null))
    bump()
    ctx.requestFocus(added.block.id)
  }, [held, day.blockId, bump, ctx])
  const type = useCallback((char: string) => {
    void typeHeldKeysInto((editor) => editor.dataset.blockId !== undefined && editor.dataset.titleRow === undefined, append, char)
  }, [append])
  // An empty day's + is a stop the arrows reach, as an empty page's is.
  const stopKey = `stop:add:${day.blockId}`
  useRowList([RANK.add], items.length === 0 ? [stopKey] : [])
  return (
    <>
      {items.length === 0
        ? <AddBlockRow onAdd={append} onType={type} arrowStop stopKey={stopKey} makesRow />
        : <AddBlockRow onAdd={append} makesRow />}
      <ReferencesSection
        blockId={day.blockId}
        rank={RANK.referencesAtRoot}
        currentParentId={day.monthId}
        onHoist={onHoist}
        onNavigateAbsolute={onNavigateAbsolute}
      />
    </>
  )
}

interface EmptyDayProps {
  iso: string
  today: boolean
  refresh: () => Promise<void>
}

/**
 * A date the file holds no day for: its heading and a + row. Writing there
 * makes the day and its first row; scrolling past makes nothing.
 */
const EmptyDay = memo(function EmptyDay({ iso, today, refresh }: EmptyDayProps) {
  const { bump } = useDataVersion()
  const ctx = useOutlinerContext()
  const make = useCallback(async () => {
    const [y, m, d] = dateParts(iso)
    const path = await localDataService.getOrCreateDate(y, m, d)
    const added = await localDataService.createBlock('', null, path.dayId, generateKeyBetween(null, null))
    await refresh()
    // The day is new: its list, and its month's, mount in the commit.
    bump([`children:${path.monthId}`, `children:${path.dayId}`])
    ctx.requestFocus(added.block.id)
  }, [iso, refresh, bump, ctx])
  // Making the day takes a few round trips: keys typed meanwhile wait for
  // its first row, after a click as after a keystroke.
  const type = useCallback((char: string) => {
    void typeHeldKeysInto((editor) => editor.dataset.blockId !== undefined && editor.dataset.titleRow === undefined, make, char)
  }, [make])
  const add = useCallback(() => { type('') }, [type])
  return (
    <div className="day-stream-day is-empty">
      <DayHeadingLine today={today}><div className="day-heading-label">{dayName(iso, null)}</div></DayHeadingLine>
      {/* Its click holds the keys already (`add`): no `makesRow`. */}
      <AddBlockRow onAdd={add} onType={type} arrowStop stopKey={emptyDayKey(iso)} />
    </div>
  )
})
