// Dates typed in words (docs/plans/datetime.md, DT2): "next friday",
// "tomorrow 3pm", "amanhã 15h", "sexta 14h-15h30", in English and
// Portuguese, through chrono-node.
//
// chrono reads the day first in English here (`en.GB`: 3/11 is 3 November),
// as Portugal writes it; a month written first ("october 12", "oct 12 1pm")
// is read last by chrono's own English, since `en.GB` leaves its month-first
// parser out and reads "october 12" as October 2012 (review, 2026-10-09).
// Its Portuguese misses some common phrases, which
// the parsers below add: an hour written `15h` or `15h30`, with a span
// (`14h-15h30`) and an optional "às"; "depois de amanhã"; "próxima sexta"
// and "sexta que vem"; "daqui a 3 dias", "em 2 semanas"; "semana que vem".
// "next friday" is the coming Friday in both, never today: chrono's English
// read it as next week's from Monday on, which a refiner corrects.
//
// The text has to be a date and nothing else: "next friday" is one, "march
// planning" is not, so a date row in the @ menu never stands in for a name.

import * as chrono from 'chrono-node'
import type { DateTime, DateValue, Repeater, RepeatUnit } from '@aleph/shared'
import { present, nowDate } from '@aleph/shared'

type Context = Parameters<chrono.Parser['extract']>[0]

const PT_WEEKDAYS: Record<string, number> = {
  domingo: 0, segunda: 1, terça: 2, terca: 2, quarta: 3, quinta: 4, sexta: 5, sábado: 6, sabado: 6,
}

const UNIT_DAYS: Record<string, number> = { dia: 1, dias: 1, semana: 7, semanas: 7 }

const EN_WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
}

/** Days from `ref` to the coming `weekday`, never 0: on the day itself, a week on. */
function daysToComing(ref: Date, weekday: number): number {
  return ((weekday - ref.getDay() + 7) % 7) || 7
}

/** `context.refDate` moved by `days`, as day components. */
function daysOn(context: Context, days: number): { year: number; month: number; day: number } {
  const d = new Date(context.refDate)
  d.setDate(d.getDate() + days)
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }
}

/** An hour as `15h` or `15h30`, a span of two, and an "às" before it. */
const HOURS: chrono.Parser = {
  pattern: () => /(?:(?:às|as|at)\s+)?(\d{1,2})h(\d{2})?(?:\s*[-–]\s*(\d{1,2})h(\d{2})?)?(?=\s|$)/i,
  extract: (context, m) => {
    const time = (h: string, min: string | undefined) => {
      const hour = Number(h), minute = min === undefined ? 0 : Number(min)
      return hour > 23 || minute > 59 ? null : { hour, minute }
    }
    const start = time(present(m[1]), m[2])
    if (start === null) return null
    if (m[3] === undefined) return start
    const end = time(m[3], m[4])
    return end === null ? null : context.createParsingResult(present(m.index), m[0], start, end)
  },
}

const PT_EXTRA: chrono.Parser[] = [
  {
    pattern: () => /depois\s+de\s+amanh[ãa]/i,
    extract: context => daysOn(context, 2),
  },
  {
    // The coming one, never today: "próxima sexta" on a Friday is next week's.
    pattern: () => /(?:pr[óo]xim[ao]\s+(domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado)(?:-feira)?|(domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado)(?:-feira)?\s+que\s+vem)/i,
    extract: (context, m) => {
      const want = Number(PT_WEEKDAYS[present((m[1] ?? m[2])).toLowerCase()])
      return daysOn(context, daysToComing(context.refDate, want))
    },
  },
  {
    pattern: () => /(?:daqui\s+a|em|dentro\s+de)\s+(\d+)\s+(dias?|semanas?)/i,
    extract: (context, m) => daysOn(context, Number(m[1]) * Number(UNIT_DAYS[present(m[2]).toLowerCase()])),
  },
  {
    pattern: () => /(?:semana\s+que\s+vem|pr[óo]xima\s+semana)/i,
    extract: context => daysOn(context, 7),
  },
]

/**
 * "next friday", the coming Friday, never today, as "próxima sexta" is
 * (2026-10-12: chrono's English said next week's from Monday on, the 23rd on
 * Monday 12 October). After chrono's own refiners, so a time or a span read
 * with it ("next friday 2pm-3pm") moves with the day.
 */
const NEXT_WEEKDAY: chrono.Refiner = {
  refine: (context, results) => {
    for (const r of results) {
      const m = /^next\s+([a-z]+)\b/i.exec(r.text)
      const want = m ? EN_WEEKDAYS[present(m[1]).toLowerCase()] : undefined
      if (want === undefined) continue
      const ref = context.refDate
      const target = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + daysToComing(ref, want))
      const read = new Date(present(r.start.get('year')), present(r.start.get('month')) - 1, present(r.start.get('day')))
      // Whole days, so a DST change's 23 or 25 hours round to one.
      const shift = Math.round((target.getTime() - read.getTime()) / 86_400_000)
      if (shift === 0) continue
      for (const c of [r.start, r.end]) {
        if (!c) continue
        const d = new Date(present(c.get('year')), present(c.get('month')) - 1, present(c.get('day')) + shift)
        c.assign('year', d.getFullYear())
        c.assign('month', d.getMonth() + 1)
        c.assign('day', d.getDate())
      }
    }
    return results
  },
}

function extended(base: chrono.Chrono, extra: chrono.Parser[], refiners: chrono.Refiner[] = []): chrono.Chrono {
  const c = base.clone()
  ;(c.parsers).push(...extra)
  c.refiners.push(...refiners)
  return c
}

const PARSERS = [
  extended(chrono.en.GB, [HOURS], [NEXT_WEEKDAY]),
  extended(chrono.pt.casual, [HOURS, ...PT_EXTRA]),
  // Month first, as English writes it; after the day-first readings.
  extended(chrono.en.casual, [HOURS], [NEXT_WEEKDAY]),
]

function point(c: chrono.ParsedComponents): DateTime {
  const time = c.isCertain('hour') ? { h: c.get('hour') ?? 0, min: c.get('minute') ?? 0 } : null
  return { y: present(c.get('year')), m: present(c.get('month')), d: present(c.get('day')), time }
}

/**
 * The date `text` says, read from `ref` (now by default), or null when the
 * text is anything besides one date: a day, a moment, or a span between two.
 */
export function parseNaturalDate(text: string, ref: Date = nowDate()): DateValue | null {
  const wanted = text.trim().replace(/\s+/g, ' ')
  if (wanted === '' || /^\d{1,2}$/.test(wanted)) return null
  for (const parser of PARSERS) {
    const results = parser.parse(wanted, ref, { forwardDate: true })
    if (results.length !== 1) continue
    const r = present(results[0])
    if (r.index !== 0 || r.text.trim().toLowerCase() !== wanted.toLowerCase()) continue
    // A month and a year with no day ("october 2012", and `en.GB`'s reading
    // of "october 12") is no date for a cell: the next reading may be.
    if (r.start.isCertain('year') && !r.start.isCertain('day')) continue
    return { start: point(r.start), end: r.end ? point(r.end) : null }
  }
  return null
}

// --- a repeat in words (DT4, docs/plans/datetime.md) ---------------------------

const REPEAT_UNITS: Record<string, RepeatUnit> = {
  day: 'd', days: 'd', week: 'w', weeks: 'w', month: 'm', months: 'm', year: 'y', years: 'y',
  dia: 'd', dias: 'd', semana: 'w', semanas: 'w', mes: 'm', 'mês': 'm', meses: 'm', ano: 'y', anos: 'y',
}
const UNIT = '(days?|weeks?|months?|years?|dias?|semanas?|m[eê]s|meses|anos?)'

// "every week", "every 2 weeks"; "todos os dias", "todas as semanas"; "de 2
// em 2 semanas"; "a cada 3 dias", "cada semana".
const REPEAT_PHRASES: Array<{ re: RegExp; n: (m: RegExpExecArray) => number; unit: (m: RegExpExecArray) => string }> = [
  { re: new RegExp(`(?:^|\\s)every\\s+(?:(\\d{1,2})\\s+)?${UNIT}(?=\\s|$)`, 'i'), n: (m) => Number(m[1] ?? 1), unit: (m) => present(m[2]) },
  { re: new RegExp(`(?:^|\\s)tod[oa]s\\s+[oa]s\\s+${UNIT}(?=\\s|$)`, 'i'), n: () => 1, unit: (m) => present(m[1]) },
  { re: new RegExp(`(?:^|\\s)de\\s+(\\d{1,2})\\s+em\\s+\\1\\s+${UNIT}(?=\\s|$)`, 'i'), n: (m) => Number(m[1]), unit: (m) => present(m[2]) },
  { re: new RegExp(`(?:^|\\s)(?:a\\s+)?cada\\s+(?:(\\d{1,2})\\s+)?${UNIT}(?=\\s|$)`, 'i'), n: (m) => Number(m[1] ?? 1), unit: (m) => present(m[2]) },
]

/**
 * A repeat said in `text` ("every 2 weeks", "todas as semanas"), Org's `+`
 * sense, and the text left once it is taken out, to be read as a date.
 */
export function parseNaturalRepeat(text: string): { rest: string; repeat: Repeater | null } {
  for (const phrase of REPEAT_PHRASES) {
    const m = phrase.re.exec(text)
    if (!m) continue
    const unit = REPEAT_UNITS[phrase.unit(m).toLowerCase()]
    const n = phrase.n(m)
    if (unit === undefined || n < 1 || n > 99) continue
    const rest = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).trim().replace(/\s+/g, ' ')
    return { rest, repeat: { kind: '+', n, unit } }
  }
  return { rest: text.trim(), repeat: null }
}
