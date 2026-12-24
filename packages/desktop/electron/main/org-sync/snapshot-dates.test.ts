import { describe, expect, it } from 'vitest'
import type { PropertyDef } from '@aleph/org'
import { snapshotProblems } from '@aleph/shared'
import { snapshotDate, snapshotField } from './snapshot-dates.js'

// What the snapshot says of a Date field and its values (docs/plans/date-display.md, part 3).
describe('a Date field in the snapshot', () => {
  const def = (dateShow: PropertyDef['dateShow']) => ({ name: 'when', multi: false, dateShow }) as PropertyDef

  it('carries its Show setting, and a field of another type none', () => {
    expect(snapshotField(def('time'), 'date')).toEqual({ name: 'when', label: 'When', type: 'date', multi: false, dateShow: 'time' })
    expect(snapshotField(def('both'), 'date')).toEqual({ name: 'when', label: 'When', type: 'date', multi: false, dateShow: 'both' })
    expect(snapshotField(def('day'), 'free')).toEqual({ name: 'when', label: 'When', type: 'free', multi: false })
  })

  it('gives a value that is one Org stamp its value string, and any other block none', () => {
    expect(snapshotDate(undefined, '<2026-10-08 Thu>')).toEqual({ date: '2026-10-08' })
    expect(snapshotDate(undefined, '<2026-10-08 Thu 14:00-15:30 +1w>')).toEqual({ date: '2026-10-08T14:00/2026-10-08T15:30' })
    expect(snapshotDate(undefined, '<2026-10-08 Thu 22:00>--<2026-10-09 Fri 01:00>')).toEqual({ date: '2026-10-08T22:00/2026-10-09T01:00' })
    expect(snapshotDate(undefined, 'Meet on <2026-10-08 Thu>')).toEqual({})
    expect(snapshotDate('quote', '<2026-10-08 Thu>')).toEqual({})
  })

  it('stands to the format’s validator', () => {
    const snapshot = {
      version: 1,
      writtenAt: 1,
      orgSha256: 'a'.repeat(64),
      resultsSha256: 'a'.repeat(64),
      roots: { home: 'h', library: 'h', calendar: 'h', tags: 'h', pinned: [] },
      days: {},
      tags: {},
      fields: { f: snapshotField(def('day'), 'date') },
      nodes: {
        h: { title: 'Home', created: 0, updated: 0, fields: [{ field: 'f', values: ['v'] }] },
        v: { title: 'Thursday, 8 October', created: 0, updated: 0, ...snapshotDate(undefined, '<2026-10-08 Thu>') },
      },
    }
    expect(snapshotProblems(snapshot)).toEqual([])
  })
})
