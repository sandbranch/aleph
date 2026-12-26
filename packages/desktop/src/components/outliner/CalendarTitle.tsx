import React, { useCallback, useMemo, useRef, useState } from 'react'
import { calendarLabel, MONTH_NAMES, nowDate, readMonthHeading, type CalendarPath } from '@aleph/shared'
import { useBlock } from '../../hooks/useBlock.js'
import { useAddFirstChild } from '../../hooks/useAddFirstChild.js'
import { useCalendarDayNav } from '../../hooks/useCalendarDayNav.js'
import { dayHeadingDate, pageDepth } from '../../lib/calendar.js'
import { isoOf } from '../../lib/day-stream.js'
import { BlockMenu } from '../BlockMenu.js'
import { BlockNote } from '../BlockNote.js'
import { Button } from '../buttons/Button.js'
import { CalendarDatePicker } from '../CalendarDatePicker.js'
import { Icon } from '../Icon.js'
import { PageViewButton } from '../PageViewButton.js'
import { usePageViewOptions } from '../../contexts/PageViewOptions.js'
import { useWritingMode } from '../../contexts/WritingModeContext.js'
import { TodayMarker } from '../TodayMarker.js'
import { WeekReviewButton } from '../WeekReviewButton.js'

/** The date a day's page is for, from its heading; null off a day. */
function useDayDate(dayId: string | null): Date | null {
  const { block: day } = useBlock(dayId ?? '')
  const heading = dayId !== null && day ? day.content : null
  return useMemo(() => (heading === null ? null : dayHeadingDate(heading)), [heading])
}

interface CalendarTitleProps {
  hoistedBlockId: string
  hoistStack: string[]
  rootId: string
  onNavigateToDate?: (path: CalendarPath, opts?: { step?: boolean }) => void
}

/** Format the calendar title for the hoisted block. */
export function CalendarTitle({ hoistedBlockId, hoistStack, rootId, onNavigateToDate }: CalendarTitleProps) {
  const { block: hoistedBlock } = useBlock(hoistedBlockId)
  const addFirstChild = useAddFirstChild(hoistedBlockId)
  const calendarDepth = pageDepth(hoistedBlockId, hoistStack, rootId)

  const isDay = calendarDepth === 3
  const viewOptions = usePageViewOptions()
  const currentDate = useDayDate(isDay ? hoistedBlockId : null)

  const { step, navigateToToday, navigateToDate, inPast, pastDays, pastPrev, pastNext, pastToday, goToPastDay } = useCalendarDayNav(
    currentDate,
    onNavigateToDate,
  )

  // Anchor + open-state for the date-picker popover. We capture the button's
  // bounding rect at click-time so the picker can position itself relative
  // to it without taking a ref through to the popover.
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null)
  const pickerButtonRef = useRef<HTMLButtonElement>(null)
  const handleTogglePicker = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    // Read the rect now — React nulls `currentTarget` once the handler
    // returns, and the functional updater below may run after that.
    const rect = e.currentTarget.getBoundingClientRect()
    setPickerAnchor((prev) => (prev ? null : rect))
  }, [])
  const closePicker = useCallback(() => {
    setPickerAnchor(null)
  }, [])

  // A year's, a month's or a day's title has the row's menu (Miguel's
  // answer of 2026-10-08: a day is a block), with what its row in the
  // calendar offers and no more: no move, no kind, no name of its own, no
  // delete. The Calendar's own title is an anchor's and has none.
  const titleRef = useRef<HTMLDivElement>(null)
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const closeMenu = useCallback(() => {
    setMenuPos(null)
  }, [])
  const hasMenu = calendarDepth >= 1
  const handleTitleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!hasMenu) return
      e.preventDefault()
      e.stopPropagation()
      setMenuPos({ x: e.clientX, y: e.clientY })
    },
    [hasMenu],
  )

  // The header takes its full height from the first frame: its line and the
  // day's buttons need only the depth, and the words land when the blocks
  // do. Left out until then, it mounted a commit after the rows the hoist
  // had primed and pushed them down 86 px (measured 2026-09-29).
  const now = nowDate()
  const isViewingToday =
    calendarDepth === 3 &&
    !!currentDate &&
    currentDate.getFullYear() === now.getFullYear() &&
    currentDate.getMonth() === now.getMonth() &&
    currentDate.getDate() === now.getDate()

  let titleText: string
  if (calendarDepth === 0) {
    titleText = 'Calendar'
  } else if (!hoistedBlock) {
    titleText = ''
  } else if (calendarDepth === 1) {
    titleText = hoistedBlock.content
  } else if (calendarDepth === 2) {
    // "September 2026", from the month's heading.
    const month = readMonthHeading(hoistedBlock.content)
    titleText = month === null ? hoistedBlock.content : `${String(MONTH_NAMES[month.m - 1])} ${month.y}`
  } else if (calendarDepth === 3) {
    const formatted = calendarLabel('day', hoistedBlock.content) ?? hoistedBlock.content
    // The date alone; a marker beside it says it is today (`TodayMarker`).
    titleText = formatted
  } else {
    titleText = 'Calendar'
  }

  // Writing mode leaves the title its words alone, as a node's (docs/plans/writing-mode.md).
  const writing = useWritingMode().on
  // Show navigation at every calendar level. Day view gets prev/next day
  // around the Today button; higher levels (root/year/month) just get Today.
  const showNav = !writing && onNavigateToDate && calendarDepth >= 0 && calendarDepth <= 3

  return (
    <div>
      {/* A no-break space holds the line while the blocks load. A day's
          page shows its list: the View button, and the view's chip above
          the list (PageViewLine), as a hoisted page has them (V1; TASKS.md,
          2026-10-11). */}
      <div className={`section-title-wrapper${isViewingToday ? ' is-today' : ''}`}>
        <div ref={titleRef} className="section-title" onContextMenu={handleTitleContextMenu}>
          {titleText || '\u00a0'}
        </div>
        {isViewingToday && <TodayMarker />}
        {isDay && !writing && <PageViewButton blockId={hoistedBlockId} view={hoistedBlock?.view} />}
      </div>
      {hasMenu && (
        <BlockMenu
          at={menuPos}
          onClose={closeMenu}
          anchorRef={titleRef}
          blockId={hoistedBlockId}
          blockKind={null}
          movablePlacement={null}
          protectedBlock={false}
          kindFixed
          namesFixed
          // A day's page shows its list: "View…" sets how (V1).
          listView={isDay}
          openView={isDay ? viewOptions.show : undefined}
          canDelete={false}
          onDelete={() => {}}
          editorRef={titleRef}
        />
      )}
      {/* A day's note (O6), added from its row's menu in the month. */}
      {hoistedBlock?.note && (
        <BlockNote
          blockId={hoistedBlockId}
          note={hoistedBlock.note}
          focusRequest={0}
          onEmptied={() => {}}
          // Only a day holds rows of its own; a year or a month holds the calendar.
          onEnter={
            isDay
              ? () => {
                  void addFirstChild()
                }
              : undefined
          }
          variant="title"
        />
      )}
      {showNav && (
        <div className="calendar-nav">
          {isDay && (
            <Button
              className="calendar-nav-btn"
              disabled={inPast && pastPrev === undefined}
              onClick={() => {
                void step(-1)
              }}
            >
              Previous day
            </Button>
          )}
          <Button
            className="calendar-nav-btn calendar-nav-today"
            onClick={() => {
              if (inPast) void goToPastDay(isoOf(nowDate()))
              else void navigateToToday()
            }}
            disabled={isViewingToday || (inPast && !pastToday)}
          >
            Today
          </Button>
          {isDay && (
            <Button
              className="calendar-nav-btn"
              disabled={inPast && pastNext === undefined}
              onClick={() => {
                void step(1)
              }}
            >
              Next day
            </Button>
          )}
          <Button
            ref={pickerButtonRef}
            className="calendar-nav-btn calendar-nav-icon calendar-nav-pick"
            onClick={handleTogglePicker}
            aria-label="Pick a date"
            title="Pick a date"
          >
            <Icon name="calendar_ltr" size={16} />
          </Button>
          {/* The week of the day shown; a past version's Calendar has none. */}
          {!inPast && <WeekReviewButton day={() => (currentDate === null ? null : isoOf(currentDate))} />}
        </div>
      )}
      {pickerAnchor && (
        <CalendarDatePicker
          anchorRect={pickerAnchor}
          selected={currentDate}
          {...(inPast ? { isDayOpen: (y: number, m: number, d: number) => pastDays?.has(isoOf(new Date(y, m - 1, d))) === true } : {})}
          onPick={(y, m, d) => {
            closePicker()
            if (inPast) void goToPastDay(isoOf(new Date(y, m - 1, d)))
            else void navigateToDate(y, m, d)
          }}
          onClose={closePicker}
          triggerRef={pickerButtonRef}
        />
      )}
    </div>
  )
}
