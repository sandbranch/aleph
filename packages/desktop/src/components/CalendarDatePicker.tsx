import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDismiss } from '../hooks/useDismiss.js'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import { MONTH_NAMES } from '../lib/calendar.js'
import { POPUP_GAP, float } from '../lib/floating.js'
import { localDataService } from '../services/local-data-service.js'
import { Icon } from './Icon.js'
import { Button } from './buttons/Button.js'
import { nowDate } from '@aleph/shared/clock'

interface CalendarDatePickerProps {
  // Anchor rectangle in viewport coords; the popover opens under its left
  // edge, above it when there's no room below.
  anchorRect: DOMRect
  // Date to land on / highlight as "viewing now". Defaults to today.
  selected?: Date | null
  onPick: (year: number, month: number, day: number) => void
  onClose: () => void
  // Element that opens this picker. A press on it closes the picker, and its
  // click doesn't open it again (`useDismiss`).
  triggerRef?: React.RefObject<HTMLElement | null>
  // A range's end: the days from `selected` to it are marked, and it is
  // selected too (docs/plans/datetime.md, DT1).
  rangeEnd?: Date | null
  // What Escape does, when it differs from a press outside.
  onEscape?: () => void
  // What Enter does when no control of the picker's own takes it: a Date
  // value's picker writes its draft, whatever has focus.
  onEnter?: () => void
  // Above the month: a Date value's typed field (DT2).
  header?: ReactNode
  // Under the grid: a Date value's start, end and times.
  footer?: ReactNode
  // Stays open while the view scrolls: its anchor holds still there (the
  // continuous calendar's controls, on the sticky trail, VZ2), and the
  // list's own settling scrolls, which closed it as it opened.
  keepOnScroll?: boolean
  // Which days can be picked; the rest are greyed out (a past version's
  // days, 2026-10-18). Every day when absent.
  isDayOpen?: (year: number, month: number, day: number) => boolean
  // Opened from the keyboard: its selected day takes the focus (else today,
  // else the month's first open day), so the keys the press began carry on.
  focusOnOpen?: boolean
  // The month and its days; off for a field that shows only a time
  // (docs/plans/date-display.md), where the picker is its header and footer.
  grid?: boolean
}

const WEEKDAY_INITIALS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

function startOfMonth(year: number, month: number): Date {
  return new Date(year, month, 1)
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** The widest a day's bar draws, under a 28px cell. */
const BAR_MAX = 20
/** The least a day with a row draws, so one row still shows. */
const BAR_MIN = 2

/**
 * How wide a day's bar is (your answers of 2026-11-13): on a log curve to
 * the calendar's busiest day, so a day of two rows keeps a visible bar
 * (about 7px of 20 against a busiest day of 35) and the busiest days still
 * differ; none for a day with no rows.
 */
function dayBarWidth(rows: number, busiest: number): number {
  if (rows <= 0) return 0
  const top = Math.max(busiest, rows)
  return BAR_MIN + (BAR_MAX - BAR_MIN) * (Math.log1p(rows) / Math.log1p(top))
}

export function CalendarDatePicker({
  anchorRect,
  selected,
  onPick,
  onClose,
  triggerRef,
  rangeEnd = null,
  onEscape,
  onEnter,
  header,
  footer,
  keepOnScroll = false,
  isDayOpen,
  focusOnOpen = false,
  grid = true,
}: CalendarDatePickerProps) {
  const today = nowDate()
  const initial = selected ?? today
  const [viewYear, setViewYear] = useState(initial.getFullYear())
  const [viewMonth, setViewMonth] = useState(initial.getMonth())

  const ref = useRef<HTMLDivElement>(null)
  useOverlayLeave(ref)
  // Placed by `float`, the one placement every overlay takes: under the
  // anchor, above it when there's no room below, and scrolling when it
  // fits neither (a Date value's picker with a time and an end is tall).
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Under the anchor until placed. It never starts hidden: its field
    // takes the keys typed as it opens, which a hidden field can't.
    el.style.left = `${anchorRect.left}px`
    el.style.top = `${anchorRect.bottom + POPUP_GAP}px`
    return float({ getBoundingClientRect: () => anchorRect }, el).stop
  }, [anchorRect])

  useLayoutEffect(() => {
    if (!focusOnOpen) return
    const cell =
      ref.current?.querySelector<HTMLElement>('.calendar-date-picker-cell.is-selected:not(:disabled)') ??
      ref.current?.querySelector<HTMLElement>('.calendar-date-picker-cell.is-today:not(:disabled)') ??
      ref.current?.querySelector<HTMLElement>('.calendar-date-picker-cell:not(.is-empty):not(:disabled)')
    cell?.focus({ preventScroll: true })
  }, [focusOnOpen])

  useDismiss(ref, onClose, { trigger: triggerRef, closeOnScroll: !keepOnScroll, ...(onEscape ? { onEscape } : {}) })

  // Enter with the focus outside the picker (on nothing, after a press on
  // its blank surface) is heard as Escape is, before the page's own key
  // handlers. Inside it, the fields and buttons take their own Enter.
  useEffect(() => {
    if (!onEnter) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Enter' || e.isComposing) return
      if (e.target instanceof Node && ref.current?.contains(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      onEnter?.()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [onEnter])

  const stepMonth = (delta: number) => {
    const next = startOfMonth(viewYear, viewMonth + delta)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
  }

  // How full each day of the month on screen is: the rows under it, every
  // level down, and the busiest day of the whole calendar, read for the
  // month in view (the index keeps them, v27). A day with no rows, or none
  // made yet, draws no bar.
  const [dayRows, setDayRows] = useState<{ days: Map<number, number>; busiest: number }>({ days: new Map(), busiest: 0 })
  useEffect(() => {
    let cancelled = false
    localDataService
      .getDayRows(viewYear, viewMonth + 1)
      .then(({ days, busiest }) => {
        if (!cancelled) setDayRows({ days: new Map(days), busiest })
      })
      .catch(() => {
        if (!cancelled) setDayRows({ days: new Map(), busiest: 0 })
      })
    return () => {
      cancelled = true
    }
  }, [viewYear, viewMonth])

  // Build a 6×7 grid: leading blanks + days of month + trailing blanks.
  // A week starts on Monday, as the weekly review counts it.
  const firstWeekday = (startOfMonth(viewYear, viewMonth).getDay() + 6) % 7
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
  const cells: Array<{ day: number } | null> = []
  for (let i = 0; i < firstWeekday; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push({ day: d })
  while (cells.length % 7 !== 0) cells.push(null)

  return createPortal(
    <div
      ref={ref}
      className="overlay-surface calendar-date-picker"
      style={{ position: 'fixed' }}
      onContextMenu={(e) => { e.preventDefault() }}
    >
      {header}
      {grid && (<>
      <div className="calendar-date-picker-header">
        <Button
          variant="ghost"
          size="small"
          iconOnly
          className="calendar-date-picker-step"
          onClick={() => { stepMonth(-1) }}
          aria-label="Previous month"
        >
          <Icon name="chevron_left" size={16} />
        </Button>
        <span className="calendar-date-picker-title">
          {MONTH_NAMES[viewMonth]} {viewYear}
        </span>
        <Button
          variant="ghost"
          size="small"
          iconOnly
          className="calendar-date-picker-step"
          onClick={() => { stepMonth(1) }}
          aria-label="Next month"
        >
          <Icon name="chevron_right" size={16} />
        </Button>
      </div>
      <div className="calendar-date-picker-weekdays">
        {WEEKDAY_INITIALS.map((w, i) => (
          <span key={i} className="calendar-date-picker-weekday">{w}</span>
        ))}
      </div>
      <div className="calendar-date-picker-grid">
        {cells.map((cell, i) => {
          if (cell === null) {
            return <span key={i} className="calendar-date-picker-cell is-empty" />
          }
          const cellDate = new Date(viewYear, viewMonth, cell.day)
          const isToday = isSameDay(cellDate, today)
          const isSelected =
            (!!selected && isSameDay(cellDate, selected)) || (!!rangeEnd && isSameDay(cellDate, rangeEnd))
          const inRange = !!selected && !!rangeEnd && cellDate > selected && cellDate < rangeEnd
          const open = isDayOpen?.(viewYear, viewMonth + 1, cell.day) ?? true
          const states = [
            isToday ? 'is-today' : '',
            isSelected ? 'is-selected' : '',
            inRange ? 'is-in-range' : '',
            open ? '' : 'is-absent',
          ].filter(Boolean).map((s) => ` ${s}`).join('')
          const count = dayRows.days.get(cell.day) ?? 0
          const bar = dayBarWidth(count, dayRows.busiest)
          return (
            <button
              key={i}
              type="button"
              className={`calendar-date-picker-cell${states}`}
              disabled={!open}
              onClick={() => { onPick(viewYear, viewMonth + 1, cell.day) }}
            >
              <span className="calendar-date-picker-cell-num">{cell.day}</span>
              {/* Every day holds the bar's room, so the numbers line up. */}
              <span
                className="calendar-date-picker-cell-bar"
                style={{ width: `${bar}px` }}
                aria-label={count > 0 ? `${count} ${count === 1 ? 'row' : 'rows'}` : undefined}
              />
            </button>
          )
        })}
      </div>
      </>)}
      {footer}
    </div>,
    document.body,
  )
}
