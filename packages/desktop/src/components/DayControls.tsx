import { useCallback, useRef, useState, type RefObject } from 'react'
import { addDays, dateParts, isoOf, isoOfParts } from '../lib/day-stream.js'
import { CalendarDatePicker } from './CalendarDatePicker.js'
import { Icon } from './Icon.js'
import type { DayStreamHandle } from './DayStream.js'
import { Button } from './buttons/Button.js'
import { WeekReviewButton } from './WeekReviewButton.js'
import { nowDate } from '@aleph/shared/clock'

// The continuous calendar's day controls (VZ2, docs/plans/virtualization.md),
// on the sticky trail's line: the day page's Previous day, Today, Next day
// and picker. They count from the day at the trail's line. The list runs
// newest first, so the day before is below and the day after above.
// Previous and Next show their chevrons alone, leaving the path the room
// (your answer, 2026-10-16); their words are the tooltip and the name.

export function DayControls({ stream }: { stream: RefObject<DayStreamHandle | null> }) {
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null)
  const [pickerSelected, setPickerSelected] = useState<Date | null>(null)
  const pickerButtonRef = useRef<HTMLButtonElement>(null)
  const step = useCallback((days: number) => {
    const s = stream.current
    if (s !== null) s.goTo(addDays(s.current(), days), { step: true })
  }, [stream])
  const togglePicker = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const current = stream.current?.current() ?? isoOf(nowDate())
    const [y, m, d] = dateParts(current)
    setPickerSelected(new Date(y, m - 1, d))
    setPickerAnchor((prev) => (prev ? null : rect))
  }, [stream])
  const closePicker = useCallback(() => { setPickerAnchor(null) }, [])
  return (
    // A press keeps focus where it was: a button that took it sat in the
    // scroller's top padding, and Chromium scrolled it out from under the
    // band, moving the day the press counts from.
    <div className="calendar-nav calendar-nav--trail" onMouseDown={(e) => { e.preventDefault() }}>
      <Button
        className="calendar-nav-btn calendar-nav-icon"
        onClick={() => { step(-1) }}
        aria-label="Previous day"
        title="Previous day"
      >
        <Icon name="chevron_left" size={16} />
      </Button>
      <Button
        className="calendar-nav-btn calendar-nav-today"
        onClick={() => stream.current?.goTo(isoOf(nowDate()))}
      >
        Today
      </Button>
      <Button
        className="calendar-nav-btn calendar-nav-icon"
        onClick={() => { step(1) }}
        aria-label="Next day"
        title="Next day"
      >
        <Icon name="chevron_right" size={16} />
      </Button>
      <Button
        ref={pickerButtonRef}
        className="calendar-nav-btn calendar-nav-icon calendar-nav-pick"
        onClick={togglePicker}
        aria-label="Pick a date"
        title="Pick a date"
      >
        <Icon name="calendar_ltr" size={16} />
      </Button>
      <WeekReviewButton day={() => stream.current?.current() ?? null} />
      {pickerAnchor && (
        <CalendarDatePicker
          anchorRect={pickerAnchor}
          selected={pickerSelected}
          onPick={(y, m, d) => {
            closePicker()
            stream.current?.goTo(isoOfParts(y, m, d))
          }}
          onClose={closePicker}
          triggerRef={pickerButtonRef}
          keepOnScroll
        />
      )}
    </div>
  )
}
