import { describe, expect, it } from 'vitest'
import {
  formatRepeater,
  repeaterOf,
  repeaterWords,
  setRepeater,
  dateValueDayList,
  dateValueDays,
  dateBlockLabel,
  fieldValueLabel,
  dateValueLabel,
  formatDateValue,
  formatOrgDate,
  parseDateValue,
  parseOrgDate,
  maskTimeOfDay,
  parseTimeOfDay,
  readTypedTime,
  repeatOrgDates,
} from './date-value.js'
import { present } from './present.js'

// docs/plans/datetime.md, DT1: the plan's table, row by row.
const TABLE: Array<[string, string]> = [
  ['2026-10-01', '<2026-10-01 Thu>'],
  ['2026-10-08T14:00', '<2026-10-08 Thu 14:00>'],
  ['2026-10-08T14:00/2026-10-08T15:30', '<2026-10-08 Thu 14:00-15:30>'],
  ['2026-10-08T22:00/2026-10-09T01:00', '<2026-10-08 Thu 22:00>--<2026-10-09 Fri 01:00>'],
  ['2026-10-08/2026-10-10', '<2026-10-08 Thu>--<2026-10-10 Sat>'],
]

describe('a Date value', () => {
  it.each(TABLE)('%s is %s in the file, both ways', (value, org) => {
    const v = present(parseDateValue(value))
    expect(v).not.toBeNull()
    expect(formatDateValue(v)).toBe(value)
    expect(formatOrgDate(v)).toBe(org)
    expect(formatDateValue(present(parseOrgDate(org)).value)).toBe(value)
  })

  it('reads a stamp as Emacs varies it', () => {
    // A localised day name, none at all, an hour of one digit.
    expect(formatDateValue(present(parseOrgDate('<2026-10-08 qui. 9:05>')).value)).toBe('2026-10-08T09:05')
    expect(formatDateValue(present(parseOrgDate('<2026-10-08>')).value)).toBe('2026-10-08')
    // A span written as two stamps on one day.
    expect(formatDateValue(present(parseOrgDate('<2026-10-08 Thu 14:00>--<2026-10-08 Thu 15:30>')).value)).toBe(
      '2026-10-08T14:00/2026-10-08T15:30',
    )
  })

  it('keeps a repeater and a warning apart from the value', () => {
    const r = present(parseOrgDate('<2026-10-09 Fri 09:00 .+1w -2d>'))
    expect(formatDateValue(r.value)).toBe('2026-10-09T09:00')
    expect(r.cookies).toBe('.+1w -2d')
    expect(formatOrgDate(r.value, r.cookies)).toBe('<2026-10-09 Fri 09:00 .+1w -2d>')
    expect(present(parseOrgDate('<2026-10-09 Fri ++2d/4d>')).cookies).toBe('++2d/4d')
  })

  it('reads anything else as no date', () => {
    for (const text of [
      '[2026-10-08 Thu]',
      '2026-10-08',
      'see <2026-10-08 Thu>',
      '<2026-02-30 Mon>',
      '<2026-10-08 Thu 25:00>',
      '<2026-10-08 Thu 14:00-15:00>--<2026-10-09 Fri>',
      '<2026-10-08 Thu> and <2026-10-09 Fri>',
    ]) {
      expect(parseOrgDate(text), text).toBeNull()
    }
    expect(parseDateValue('2026-13-01')).toBeNull()
    expect(parseDateValue('24')).toBeNull()
    expect(parseDateValue('a/b/c')).toBeNull()
  })

  it('puts an end before its start first, and drops an end equal to it', () => {
    expect(formatDateValue(present(parseDateValue('2026-10-10/2026-10-08')))).toBe('2026-10-08/2026-10-10')
    expect(formatDateValue(present(parseDateValue('2026-10-08T14:00/2026-10-08T14:00')))).toBe('2026-10-08T14:00')
  })

  it('names its days', () => {
    const v = present(parseDateValue('2026-10-30T22:00/2026-11-02T01:00'))
    expect(dateValueDays(v)).toEqual(['2026-10-30', '2026-11-02'])
    expect(dateValueDayList(v)).toEqual(['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02'])
  })

  it('reads as the cell shows it', () => {
    const label = (s: string) => dateValueLabel(present(parseDateValue(s)))
    expect(label('2026-10-08')).toBe('Thursday, 8 October')
    expect(label('2026-10-08T14:00')).toBe('Thursday, 8 October, 14:00')
    expect(label('2026-10-08T14:00/2026-10-08T15:30')).toBe('Thursday, 8 October, 14:00–15:30')
    expect(label('2026-10-08T22:00/2026-10-09T01:00')).toBe(
      'Thursday, 8 October, 22:00 – Friday, 9 October, 01:00',
    )
    expect(label('2026-10-08/2026-10-10')).toBe('Thursday, 8 October – Saturday, 10 October')
  })

  it("reads as the field's Show setting chooses, and keeps the value as it was", () => {
    const label = (s: string, show: 'day' | 'time' | 'both') => dateValueLabel(present(parseDateValue(s)), show)
    expect(label('2026-10-08T14:00/2026-10-08T15:30', 'day')).toBe('Thursday, 8 October')
    expect(label('2026-10-08T14:00', 'day')).toBe('Thursday, 8 October')
    expect(label('2026-10-08/2026-10-10', 'day')).toBe('Thursday, 8 October – Saturday, 10 October')
    expect(label('2026-10-08T22:00/2026-10-09T01:00', 'day')).toBe('Thursday, 8 October – Friday, 9 October')
    expect(label('2026-10-08T14:00', 'time')).toBe('14:00')
    expect(label('2026-10-08T14:00/2026-10-08T15:30', 'time')).toBe('14:00–15:30')
    expect(label('2026-10-08T22:00/2026-10-09T01:00', 'time')).toBe('22:00 – 01:00')
    // A value with no time reads as its day in a Time field, so the cell is never empty.
    expect(label('2026-10-08', 'time')).toBe('Thursday, 8 October')
    expect(label('2026-10-08T14:00', 'both')).toBe('Thursday, 8 October, 14:00')
  })

  it("names a Date value's block as the cell shows it", () => {
    expect(dateBlockLabel('<2026-10-08 Thu>')).toBe('Thursday, 8 October')
    expect(dateBlockLabel(' <2026-10-08 Thu 14:00-15:30> ')).toBe('Thursday, 8 October, 14:00–15:30')
    expect(dateBlockLabel('<2026-10-08 Thu>--<2026-10-10 Sat>')).toBe('Thursday, 8 October – Saturday, 10 October')
    // A repeater stays off the name, as it stays off the cell.
    expect(dateBlockLabel('<2026-10-15 Thu 09:00 +1w>')).toBe('Thursday, 15 October, 09:00')
    // Text around a stamp, an inactive stamp, a day heading: not a date block.
    expect(dateBlockLabel('Meeting <2026-10-08 Thu>')).toBeNull()
    expect(dateBlockLabel('[2026-10-08 Thu]')).toBeNull()
    expect(dateBlockLabel('2026-10-08 Thursday')).toBeNull()
  })

  it('reads a time as people type it', () => {
    const t = (s: string) => {
      const r = parseTimeOfDay(s)
      return r === null ? null : `${r.h}:${String(r.min).padStart(2, '0')}`
    }
    expect(t('14:00')).toBe('14:00')
    expect(t('14.30')).toBe('14:30')
    expect(t('9')).toBe('9:00')
    expect(t('1430')).toBe('14:30')
    expect(t('15h')).toBe('15:00')
    expect(t('14h30')).toBe('14:30')
    expect(t('2pm')).toBe('14:00')
    expect(t('2:30 PM')).toBe('14:30')
    expect(t('12am')).toBe('0:00')
    expect(t('12pm')).toBe('12:00')
    for (const bad of ['', '25:00', '14:61', '13pm', 'noon', '1:2']) expect(t(bad), bad).toBeNull()
  })

  it('masks the time field as it is typed', () => {
    const m = maskTimeOfDay
    expect(m('', '1')).toBe('1')
    expect(m('1', '13')).toBe('13:')
    expect(m('13:', '13:3')).toBe('13:3')
    expect(m('13:3', '13:30')).toBe('13:30')
    expect(m('', '1330')).toBe('13:30')
    expect(m('', '930')).toBe('9:30')
    expect(m('9', '93')).toBe('9:3')
    expect(m('', '13300')).toBe('13:30')
    // A backspace takes the colon away, and keeps it away until the hour
    // is typed again.
    expect(m('13:', '13')).toBe('13')
    expect(m('13', '1')).toBe('1')
    expect(m('1', '13')).toBe('13:')
    // h and . read as the colon; am/pm stay as typed; the rest is dropped.
    expect(m('', '14h')).toBe('14:')
    expect(m('14:', '14:3')).toBe('14:3')
    expect(m('', '14.30')).toBe('14:30')
    expect(m('', '2p')).toBe('2p')
    expect(m('2p', '2pm')).toBe('2pm')
    expect(m('', '2:30 PM')).toBe('2:30pm')
    expect(m('', 'x')).toBe('')
    expect(m('', '2xpm')).toBe('2pm')
  })

  it('reads the time field on leaving it', () => {
    const t = (s: string) => {
      const r = readTypedTime(s)
      return r === null ? null : `${r.h}:${String(r.min).padStart(2, '0')}`
    }
    expect(t('13:')).toBe('13:00')
    expect(t('13:3')).toBe('13:30')
    expect(t('9:3pm')).toBe('21:30')
    expect(t('13:30')).toBe('13:30')
    expect(t('2pm')).toBe('14:00')
    expect(t('1')).toBe('1:00')
    expect(t(':30')).toBeNull()
    expect(t('25:')).toBeNull()
  })
})

// The cases Emacs (Org 9.8.7, batch) answered on Friday 9 October 2026 at
// 01:14: `org-todo 'done` on each repeating task.
describe('a repeating stamp, as Emacs moves it', () => {
  const NOW = new Date(2026, 9, 9, 1, 14)
  it.each([
    ['SCHEDULED: <2026-10-02 Fri 09:00 +1w> DEADLINE: <2026-10-03 Sat>', 'SCHEDULED: <2026-10-09 Fri 09:00 +1w> DEADLINE: <2026-10-03 Sat>'],
    ['SCHEDULED: <2026-09-01 Tue ++1w>', 'SCHEDULED: <2026-10-13 Tue ++1w>'],
    ['SCHEDULED: <2026-09-01 Tue 08:00-09:00 .+3d>', 'SCHEDULED: <2026-10-12 Mon 08:00-09:00 .+3d>'],
    ['DEADLINE: <2026-01-31 Sat +1m -3d>', 'DEADLINE: <2026-03-03 Tue +1m -3d>'],
    ['SCHEDULED: <2026-10-09 Fri 00:30 ++2h>', 'SCHEDULED: <2026-10-09 Fri 02:30 ++2h>'],
    ['Body stamp <2026-10-02 Fri +1d> here.', 'Body stamp <2026-10-03 Sat +1d> here.'],
    ['<2026-10-02 Fri 22:00 +1w>--<2026-10-03 Sat 01:00>', '<2026-10-09 Fri 22:00 +1w>--<2026-10-10 Sat 01:00>'],
  ])('%s', (before, after) => {
    expect(repeatOrgDates(before, NOW)).toBe(after)
  })

  it('leaves a text with no repeater alone', () => {
    expect(repeatOrgDates('DEADLINE: <2026-10-03 Sat -2d>', NOW)).toBeNull()
    expect(repeatOrgDates('no stamp', NOW)).toBeNull()
  })
})

describe('a repeater set in Aleph (DT4)', () => {
  it('takes the place of the old one, a warning kept after it', () => {
    expect(setRepeater('', '+2w')).toBe('+2w')
    expect(setRepeater('+1w', '+2w')).toBe('+2w')
    expect(setRepeater('++1w -2d', '+1m')).toBe('+1m -2d')
    expect(setRepeater('-2d', '+1d')).toBe('+1d -2d')
    expect(setRepeater('+1w -2d', '')).toBe('-2d')
    expect(setRepeater('.+3d', '')).toBe('')
  })

  it('reads back in its Org form and in words', () => {
    expect(formatRepeater(present(repeaterOf('+2w -1d')))).toBe('+2w')
    expect(repeaterWords(present(repeaterOf('+1w')))).toBe('Every week')
    expect(repeaterWords(present(repeaterOf('+2w')))).toBe('Every 2 weeks')
    expect(repeaterWords(present(repeaterOf('++1d')))).toBe('Every day, skipping missed ones')
    expect(repeaterWords(present(repeaterOf('.+1m')))).toBe('Every month from when it’s done')
    expect(repeaterWords(present(repeaterOf('+3h')))).toBe('Every 3 hours')
    expect(repeaterOf('-2d')).toBeNull()
  })

  it('goes into the stamp as Org writes it', () => {
    const v = present(parseDateValue('2026-10-15T09:00'))
    expect(formatOrgDate(v, setRepeater('', '+1w'))).toBe('<2026-10-15 Thu 09:00 +1w>')
  })
})

describe('fieldValueLabel (#1793)', () => {
  it('writes a date as its field\'s Show setting reads it', () => {
    expect(fieldValueLabel('date', '2026-12-24')).toBe('Thursday, 24 December')
    expect(fieldValueLabel('date', '2026-12-24T14:00', 'day')).toBe('Thursday, 24 December')
    expect(fieldValueLabel('date', '2026-12-24T14:00', 'time')).toBe('14:00')
  })
  it('writes a yes/no as Yes or No, as the phone does', () => {
    expect(fieldValueLabel('boolean', 'true')).toBe('Yes')
    expect(fieldValueLabel('boolean', 'false')).toBe('No')
  })
  it('leaves any other value, and a date that does not parse, as stored', () => {
    expect(fieldValueLabel('text', ' Lisboa ')).toBe('Lisboa')
    expect(fieldValueLabel('date', 'someday')).toBe('someday')
  })
})
