import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  compareDateTimes,
  dateValueLabel,
  formatRepeater,
  formatTimeOfDay,
  maskTimeOfDay,
  normalizeDateValue,
  readTypedTime,
  repeaterOf,
  repeaterWords,
  type DateShow,
  type DateTime,
  type DateValue,
  type Repeater,
  type RepeatUnit,
  nowDate,
} from '@aleph/shared'
import { CalendarDatePicker } from './CalendarDatePicker.js'
import { Icon } from './Icon.js'
import { Select } from './buttons/Select.js'
import { parseNaturalDate, parseNaturalRepeat } from '../lib/natural-dates.js'
import { TextInput } from './buttons/TextInput.js'
import { Button } from './buttons/Button.js'

// A Date value's picker (docs/plans/datetime.md, DT1): the month grid, and
// under it the value's start and, for a range, its end, each a day and a
// time of day beside it, empty for a day with no time (your third look,
// 2026-10-09: the time was behind "+ Time" on a day-only field). The time
// field is masked: digits, the colon placed as the hour completes, and the
// words (`2pm`, `14h30`) still read on leaving it.
//
// The picker holds a draft (your fourth look, 2026-10-11: a day's click
// used to pick and close at once on a day-only field, so the time field
// was never seen, and the definition's "with time" setting, whose one job
// that was, is gone). A click on the grid sets whichever end is active and
// puts the caret in that end's time field, so a time is the next thing
// typed. Done, Enter anywhere, and a press outside write the draft, one
// undo step; Escape closes without writing.
//
// Above the month, a field takes a date in words, in English or Portuguese
// ("amanhã 15h", "next friday 2pm-3pm", DT2): what it reads shows under it
// and becomes the draft, and Enter writes it.
//
// On a task's Date value (DT4, docs/plans/datetime.md), "+ Repeat" adds a
// row under Start and End: every N days, weeks, months or years, Org's `+`
// sense, written into the stamp as Emacs keeps it (`+2w`). The words do it
// too ("every 2 weeks", "todas as semanas"). A `++` or `.+` repeater, or one
// in hours, set in Emacs, shows as its Org form with its × alone. Where no
// tick can happen (a value that isn't a task's), the words keep the date
// and say a repeat needs a task.
//
// A search clause's date opens it too (2026-10-12), one point and no end
// (`single`), a time only where the clause compares with one (`withTime`),
// and the live values it can take (`live`): "Today" and "Now" buttons, and
// the bare words typed ("today", "hoje", "now", "agora"), give the day or
// the moment that moves with the clock; a day picked on the grid stays put.
// A search node's clause also takes "This day" (#1587): the date of the
// Calendar day the search sits on.

type End = 'start' | 'end'
export type LiveDate = 'today' | 'now' | 'this-day'

const LIVE_WORDS: Record<LiveDate, RegExp> = { today: /^(today|hoje)$/i, now: /^(now|agora)$/i, 'this-day': /^(this day|este dia)$/i }
const LIVE_LABELS: Record<LiveDate, string> = { today: 'Today', now: 'Now', 'this-day': 'This day' }
const LIVE_GUESSES: Record<LiveDate, string> = {
  today: 'Today, whichever day it is',
  now: 'Now, whenever the search runs',
  'this-day': 'This day, where the search sits',
}

const REPEAT_UNITS: ReadonlyArray<[RepeatUnit, string, string]> = [
  ['d', 'day', 'days'],
  ['w', 'week', 'weeks'],
  ['m', 'month', 'months'],
  ['y', 'year', 'years'],
]

/** What Aleph's Repeat row sets: Org's `+`, in days, weeks, months or years. */
function settable(r: Repeater): boolean {
  return r.kind === '+' && r.unit !== 'h'
}

function today(): DateValue {
  const now = nowDate()
  return { start: { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate(), time: null }, end: null }
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function shortDay(p: DateTime): string {
  return `${String(SHORT_DAYS[new Date(p.y, p.m - 1, p.d).getDay()])} ${p.d} ${String(SHORT_MONTHS[p.m - 1])}`
}

/** What the picker draws for a field's Show: the time row, the month, and the word its typed field asks for. */
function layoutFor(show: DateShow, withTime: boolean): { timeShown: boolean; grid: boolean; typedWord: string } {
  return { timeShown: withTime && show !== 'day', grid: show !== 'time', typedWord: show === 'time' ? 'time' : 'date' }
}

/** A Time field opens on today, so its time row is there to fill. */
function initialDraft(value: DateValue | null, show: DateShow): DateValue | null {
  return value ?? (show === 'time' ? today() : null)
}

function withoutTimes(v: DateValue): DateValue {
  return { start: { ...v.start, time: null }, end: v.end === null ? null : { ...v.end, time: null } }
}

function withTimeAt(d: DateValue, which: End, t: DateTime['time']): DateValue {
  if (which === 'start') return { ...d, start: { ...d.start, time: t } }
  return d.end === null ? d : { ...d, end: { ...d.end, time: t } }
}

/** A Time field's end earlier than its start on one day is after midnight: it moves to the next day. */
function afterTimeChange(v: DateValue, show: DateShow): DateValue {
  const { start, end } = v
  if (show !== 'time' || end?.time == null || start.time === null) return v
  const sameDay = start.y === end.y && start.m === end.m && start.d === end.d
  if (!sameDay || compareDateTimes(end, start) >= 0) return v
  const next = new Date(end.y, end.m - 1, end.d + 1)
  return { start, end: { y: next.getFullYear(), m: next.getMonth() + 1, d: next.getDate(), time: end.time } }
}

/**
 * What a pick writes: null for a Time field's pick with no time on a value that held none, and for a Day field
 * the day alone unless the value already held a time, which it keeps.
 */
function valueToWrite(d: DateValue, { show, single, held }: { show: DateShow; single: boolean; held: DateValue | null }): DateValue | null {
  if (show === 'time' && d.start.time === null && held === null) return null
  const kept = show === 'day' && held?.start.time == null ? withoutTimes(d) : d
  return normalizeDateValue(single ? { start: kept.start, end: null } : kept)
}

function asDate(p: DateTime): Date {
  return new Date(p.y, p.m - 1, p.d)
}

export function DateValuePicker({
  anchorRect,
  value,
  onWrite,
  onClose,
  triggerRef,
  initialText = '',
  single = false,
  withTime = true,
  show = 'both',
  live = [],
  onLive,
  repeatable = false,
  repeat = null,
}: {
  anchorRect: DOMRect
  /** The value the cell holds, or null when it holds none. */
  value: DateValue | null
  /**
   * Write the value; the picker has closed. `repeat` is the repeater to
   * write (`+2w`, '' to drop it) when the pick changed it.
   */
  onWrite: (next: DateValue, repeat?: string) => void
  onClose: () => void
  triggerRef?: React.RefObject<HTMLElement | null>
  /** What "Type a date" starts with: the key that made the value (an empty field typed into). */
  initialText?: string | undefined
  /** One point, no end: a search clause's date. */
  single?: boolean
  /** The time beside the day; off where only a day means something (a clause's "on"). */
  withTime?: boolean
  /**
   * What the field shows (docs/plans/date-display.md). Day offers no time row and adds no time; Time offers
   * no month, only the times, on today's day when none is set.
   */
  show?: DateShow
  /** The live values offered, a button each. */
  live?: readonly LiveDate[]
  /** Take a live value; the picker has closed. */
  onLive?: (which: LiveDate) => void
  /** A tick can happen on the value's holder: "+ Repeat" is offered (DT4). */
  repeatable?: boolean
  /** The value's repeater as its stamp holds it, `+1w`, or null. */
  repeat?: string | null
}) {
  const { timeShown, grid, typedWord } = layoutFor(show, withTime)
  const [draft, setDraftState] = useState<DateValue | null>(initialDraft(value, show))
  const [active, setActive] = useState<End>('start')
  // The draft as the closing handlers read it, written with the state, so
  // a time typed and Enter pressed in one keystroke reach the write.
  const draftRef = useRef(draft)
  const setDraft = (next: DateValue | null) => {
    draftRef.current = next
    setDraftState(next)
  }
  // The repeater the pick will write, read off the stamp as it opens, kept
  // beside the draft in the same way.
  const initialRepeat = repeat === null ? null : repeaterOf(repeat)
  const [repeatDraft, setRepeatState] = useState<Repeater | null>(initialRepeat)
  const repeatRef = useRef(repeatDraft)
  const setRepeat = (next: Repeater | null) => {
    repeatRef.current = next
    setRepeatState(next)
  }
  // A live word typed ("today", "now"), which Done and Enter take as the
  // live value.
  const liveTypedRef = useRef<LiveDate | null>(null)
  const finish = useCallback(() => {
    const d = draftRef.current
    const typedLive = liveTypedRef.current
    onClose()
    if (typedLive !== null && onLive) { onLive(typedLive); return }
    if (d === null) return
    const before = initialRepeat === null ? '' : formatRepeater(initialRepeat)
    const after = repeatRef.current === null ? '' : formatRepeater(repeatRef.current)
    const next = valueToWrite(d, { show, single, held: value })
    if (next === null) return
    if (after !== before) onWrite(next, after)
    else onWrite(next)
  }, [onClose, onWrite, onLive, single, initialRepeat, show, value])
  const takeLive = (which: LiveDate) => {
    onClose()
    onLive?.(which)
  }

  // The end whose time field takes the caret once the render that shows
  // it has committed: after a day's click, and after "+ End".
  const startTimeRef = useRef<HTMLInputElement>(null)
  const endTimeRef = useRef<HTMLInputElement>(null)
  const focusTime = useRef<End | null>(null)
  useLayoutEffect(() => {
    const which = focusTime.current
    if (which === null) return
    focusTime.current = null
    const input = (which === 'start' ? startTimeRef : endTimeRef).current
    if (!input) return
    input.focus()
    input.select()
  })

  const pick = (y: number, m: number, d: number) => {
    const cur = draftRef.current
    const at = (old: DateTime | null): DateTime => ({ y, m, d, time: old?.time ?? null })
    if (cur === null || active === 'start') {
      setDraft({ start: at(cur?.start ?? null), end: cur?.end ?? null })
      if (timeShown) focusTime.current = 'start'
      return
    }
    const end = at(cur.end)
    // An end before the start swaps with it, the end staying active.
    if (compareDateTimes(end, cur.start) < 0) setDraft({ start: end, end: cur.start })
    else setDraft({ start: cur.start, end })
    focusTime.current = 'end'
  }

  const setTime = (which: End, t: DateTime['time']) => {
    const d = draftRef.current
    if (d === null) return
    setDraft(afterTimeChange(withTimeAt(d, which, t), show))
  }

  const addEnd = () => {
    const today = nowDate()
    const start: DateTime = draft?.start ?? { y: today.getFullYear(), m: today.getMonth() + 1, d: today.getDate(), time: null }
    setDraft({ start, end: { ...start } })
    setActive('end')
    focusTime.current = 'end'
  }

  const dropEnd = () => {
    const d = draftRef.current
    if (d !== null) setDraft({ start: d.start, end: null })
    setActive('start')
    focusTime.current = 'start'
  }

  const addRepeat = () => {
    setRepeat({ kind: '+', n: 1, unit: 'w' })
    if (draftRef.current === null) setDraft(today())
  }

  // The typed words, a repeat taken out of them (DT4), the rest a date: an
  // empty rest is today, so "every week" alone is a weekly task from today.
  const read = (text: string): { date: DateValue | null; repeat: Repeater | null } => {
    if (text.trim() === '') return { date: null, repeat: null }
    const words = parseNaturalRepeat(text)
    const date = words.rest === '' ? (words.repeat === null ? null : today()) : parseNaturalDate(words.rest)
    return { date, repeat: words.repeat }
  }
  const [typed, setTyped] = useState(initialText)
  const liveTyped = live.find((which) => LIVE_WORDS[which].test(typed.trim())) ?? null
  liveTypedRef.current = liveTyped
  const typedRead = typed.trim() === '' || liveTyped !== null ? { date: null, repeat: null } : read(typed)
  const guess = typedRead.date
  const guessRepeat = typedRead.repeat === null ? '' : ` · ${repeaterWords(typedRead.repeat).toLowerCase()}${repeatable ? '' : ': tasks only'}`
  const header = (
    <div className="date-value-picker-typed">
      <TextInput
        autoFocus
        value={typed}
        placeholder={`Type a ${typedWord}…`}
        aria-label={`Type a ${typedWord}`}
        onChange={(e) => {
          setTyped(e.target.value)
          const next = read(e.target.value)
          if (next.date !== null) setDraft(next.date)
          if (next.repeat !== null && repeatable) setRepeat(next.repeat)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          finish()
        }}
      />
      {typed.trim() !== '' && (
        <div className={`date-value-picker-guess${guess === null && liveTyped === null ? ' is-none' : ''}`}>
          {liveTyped !== null ? LIVE_GUESSES[liveTyped] : guess === null ? 'No date in that.' : `${dateValueLabel(guess, show)}${guessRepeat}`}
        </div>
      )}
    </div>
  )

  const footer = (
    <div className="date-value-picker-footer">
      <EndRow
        label={single ? 'Date' : 'Start'}
        point={draft?.start ?? null}
        active={active === 'start'}
        timeRef={startTimeRef}
        withTime={timeShown}
        showDay={grid}
        onActivate={() => { setActive('start') }}
        onTime={(t) => { setTime('start', t) }}
        onEnter={finish}
      />
      {draft?.end && !single && (
        <EndRow
          label="End"
          point={draft.end}
          active={active === 'end'}
          timeRef={endTimeRef}
          withTime={timeShown}
          showDay={grid}
          onActivate={() => { setActive('end') }}
          onTime={(t) => { setTime('end', t) }}
          onEnter={finish}
          onRemove={dropEnd}
        />
      )}
      {repeatDraft !== null && (
        <RepeatRow repeat={repeatDraft} onChange={setRepeat} onRemove={() => { setRepeat(null) }} onEnter={finish} />
      )}
      <div className={`date-value-picker-actions${single ? ' is-single' : ''}`}>
        {!draft?.end && !single && (
          <Button variant="text" className="date-value-picker-add-end" onClick={addEnd}>
            + End
          </Button>
        )}
        {repeatable && repeatDraft === null && !single && (
          <Button variant="text" className="date-value-picker-add-end" onClick={addRepeat}>
            + Repeat
          </Button>
        )}
        {live.map((which) => (
          <Button variant="text" key={which} className="date-value-picker-live" onClick={() => { takeLive(which) }}>
            {LIVE_LABELS[which]}
          </Button>
        ))}
        <Button variant="primary" className="date-value-picker-done" onClick={finish}>
          Done
        </Button>
      </div>
    </div>
  )

  return (
    <CalendarDatePicker
      anchorRect={anchorRect}
      selected={draft ? asDate(draft.start) : null}
      rangeEnd={draft?.end ? asDate(draft.end) : null}
      onPick={pick}
      onClose={finish}
      onEscape={onClose}
      onEnter={finish}
      {...(triggerRef ? { triggerRef } : {})}
      header={header}
      footer={footer}
      grid={grid}
    />
  )
}

function EndRow({
  label,
  point,
  active,
  timeRef,
  withTime,
  showDay,
  onActivate,
  onTime,
  onEnter,
  onRemove,
}: {
  label: string
  point: DateTime | null
  active: boolean
  timeRef: React.RefObject<HTMLInputElement>
  withTime: boolean
  /** The day beside the label; a field that shows only a time leaves it out. */
  showDay: boolean
  onActivate: () => void
  onTime: (t: DateTime['time']) => void
  onEnter: () => void
  onRemove?: () => void
}) {
  const shown = point?.time ? formatTimeOfDay(point.time) : ''
  const [text, setText] = useState(shown)
  const [lastShown, setLastShown] = useState(shown)
  // A time set from outside the field (a swap of the ends) shows at once.
  if (shown !== lastShown) {
    setLastShown(shown)
    setText(shown)
  }
  // On leaving the field: what it reads is written and shown whole
  // (`13` → `13:00`); what it can't read goes back to the time it had.
  const apply = (): void => {
    if (text.trim() === '') { onTime(null); return }
    const t = readTypedTime(text)
    if (t === null) setText(shown)
    else {
      onTime(t)
      setText(formatTimeOfDay(t))
    }
  }
  return (
    <div className={`date-value-picker-row${active ? ' is-active' : ''}`}>
      <button type="button" className="date-value-picker-end" onClick={onActivate}>
        <span className="date-value-picker-label">{label}</span>
        {showDay && <span className="date-value-picker-day">{point ? shortDay(point) : 'Pick a day'}</span>}
      </button>
      {point && withTime ? (
        <TextInput
          ref={timeRef}
          className="date-value-picker-time"
          value={text}
          placeholder="Time…"
          aria-label={`${label} time`}
          autoComplete="off"
          spellCheck={false}
          onFocus={onActivate}
          onChange={(e) => { setText(maskTimeOfDay(text, e.target.value)) }}
          onBlur={apply}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            apply()
            onEnter()
          }}
        />
      ) : (
        <span />
      )}
      {onRemove ? (
        <Button variant="ghost" size="small" iconOnly round className="date-value-picker-remove" onClick={onRemove} aria-label="Remove the end" title="Remove the end">
          <Icon name="dismiss" size={12} />
        </Button>
      ) : (
        <span />
      )}
    </div>
  )
}

/**
 * The value's repeat: every N days, weeks, months or years, and its ×. One
 * Aleph can't set (`++`, `.+`, hours, from Emacs) shows as its Org form.
 */
function RepeatRow({
  repeat,
  onChange,
  onRemove,
  onEnter,
}: {
  repeat: Repeater
  onChange: (next: Repeater) => void
  onRemove: () => void
  onEnter: () => void
}) {
  const [count, setCount] = useState(String(repeat.n))
  return (
    <div className="date-value-picker-row date-value-picker-repeat-row">
      <span className="date-value-picker-repeat">
        <span className="date-value-picker-label">Repeat</span>
        {settable(repeat) ? (
          <>
            <span>every</span>
            <TextInput
              className="date-value-picker-repeat-count"
              value={count}
              inputMode="numeric"
              aria-label="Repeat every"
              onChange={(e) => {
                const text = e.target.value.replace(/\D/g, '').slice(0, 2)
                setCount(text)
                const n = Number(text)
                if (n >= 1) onChange({ ...repeat, n })
              }}
              onBlur={() => { setCount(String(repeat.n)) }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                onEnter()
              }}
            />
            <Select
              aria-label="Repeat unit"
              value={repeat.unit}
              onChange={(e) => { onChange({ ...repeat, unit: e.target.value as RepeatUnit }) }}
            >
              {REPEAT_UNITS.map(([unit, one, many]) => (
                <option key={unit} value={unit}>
                  {repeat.n === 1 ? one : many}
                </option>
              ))}
            </Select>
          </>
        ) : (
          <span className="date-value-picker-day" title={`Set in Emacs to repeat ${repeaterWords(repeat).toLowerCase()}.`}>
            {formatRepeater(repeat)}
          </span>
        )}
      </span>
      <Button variant="ghost" size="small" iconOnly round className="date-value-picker-remove" onClick={onRemove} aria-label="Remove the repeat" title="Remove the repeat">
        <Icon name="dismiss" size={12} />
      </Button>
    </div>
  )
}
