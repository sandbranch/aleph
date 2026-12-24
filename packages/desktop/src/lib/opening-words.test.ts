import { describe, expect, it } from 'vitest'
import { BASE_WAIT_HELP, BASE_WAIT_SKIP, OPENING_LONG, counted, lineKey, openingLine, stoppedWhile } from './opening-words.js'

// The opening card's strings (EA15d, docs/plans/ea15d-waiting-screens.md, §4.1).

const plain = { count: false, soFar: null }
const withCount = { count: true, soFar: null }

describe('the opening card’s line (EA15d)', () => {
  it('names each phase, and gets the workspace ready before any phase is heard', () => {
    expect(openingLine(undefined, plain)).toBe('Getting the workspace ready…')
    expect(openingLine({ phase: 'history' }, plain)).toBe('Reading your notes’ earlier versions…')
    expect(openingLine({ phase: 'load' }, plain)).toBe('Reading your notes…')
    expect(openingLine({ phase: 'folder' }, plain)).toBe('Waiting for the workspace’s folder to open…')
    expect(openingLine({ phase: 'join' }, plain)).toBe('Reading your other devices’ changes…')
    expect(openingLine({ phase: 'write' }, plain)).toBe('Writing your other devices’ changes into the files…')
    expect(openingLine({ phase: 'settle' }, plain)).toBe('Finishing your last changes…')
    // A phase the card has no words for reads as getting ready.
    expect(openingLine({ phase: 'read' }, plain)).toBe('Getting the workspace ready…')
  })

  it('carries the count in its unit once asked, and only where the phase has one', () => {
    const settle = { phase: 'settle', done: 12_000, total: 45_901, unit: 'nodes' as const }
    expect(openingLine(settle, plain)).toBe('Finishing your last changes…')
    expect(openingLine(settle, withCount)).toBe('Finishing your last changes: 12,000 of 45,901 nodes…')
    expect(openingLine({ phase: 'load', done: 312, total: 843, unit: 'files' }, withCount)).toBe('Reading your notes: 312 of 843 files…')
    expect(openingLine({ phase: 'join', done: 3_100, total: 18_400, unit: 'changes' }, withCount)).toBe(
      'Reading your other devices’ changes: 3,100 of 18,400 changes…',
    )
    expect(openingLine({ phase: 'settle', done: 1, total: 1, unit: 'nodes' }, withCount)).toBe('Finishing your last changes: 1 of 1 node…')
    // No unit, or nothing to count: the words alone.
    expect(openingLine({ phase: 'load', done: 3, total: 9 }, withCount)).toBe('Reading your notes…')
    expect(openingLine({ phase: 'settle', done: 0, total: 0, unit: 'nodes' }, withCount)).toBe('Finishing your last changes…')
  })

  it('ends with how long the wait has run, after the count', () => {
    expect(openingLine({ phase: 'join' }, { count: true, soFar: 20_000 })).toBe('Reading your other devices’ changes… 20 s')
    expect(openingLine({ phase: 'join' }, { count: true, soFar: 80_000 })).toBe('Reading your other devices’ changes… 1 min 20 s')
    expect(openingLine({ phase: 'settle', done: 12_000, total: 45_901, unit: 'nodes' }, { count: true, soFar: 16_400 })).toBe(
      'Finishing your last changes: 12,000 of 45,901 nodes… 16 s',
    )
  })

  it('waits for the other devices’ changes, alone, with the base’s files counted, and with the seconds (#1378)', () => {
    expect(openingLine({ phase: 'base' }, withCount)).toBe('Waiting for your other devices’ changes to sync…')
    expect(openingLine({ phase: 'base', done: 12, total: 64, unit: 'files' }, withCount)).toBe(
      'Waiting for your other devices’ changes to sync: 12 of 64 files…',
    )
    expect(openingLine({ phase: 'base', done: 63, total: 64, unit: 'files' }, { count: true, soFar: 20_000 })).toBe(
      'Waiting for your other devices’ changes to sync: 63 of 64 files… 20 s',
    )
    expect(openingLine({ phase: 'base' }, { count: true, soFar: 15_000 })).toBe('Waiting for your other devices’ changes to sync… 15 s')
  })

  it('offers to open now while it waits for the base, and says what happens then (#1378)', () => {
    expect(BASE_WAIT_SKIP).toBe('Open now')
    expect(BASE_WAIT_HELP).toBe('Aleph adds your other devices’ changes when they arrive, and keeps what you write here.')
  })

  it('says quitting is safe, once nothing has changed for a minute', () => {
    expect(OPENING_LONG).toBe('This is taking longer than usual. Quitting is safe: Aleph picks up where it stopped at the next open.')
  })

  it('knows a count by its numbers and its unit', () => {
    expect(counted(undefined)).toBe(false)
    expect(counted({ phase: 'load' })).toBe(false)
    expect(counted({ phase: 'load', done: 1, total: 2 })).toBe(false)
    expect(counted({ phase: 'settle', done: 0, total: 0, unit: 'nodes' })).toBe(false)
    expect(counted({ phase: 'settle', done: 0, total: 5, unit: 'nodes' })).toBe(true)
  })

  it('keys the line by its phase and its count, and nothing else', () => {
    expect(lineKey(undefined)).not.toBe(lineKey({ phase: 'load' }))
    expect(lineKey({ phase: 'load' })).toBe(lineKey({ phase: 'load' }))
    expect(lineKey({ phase: 'load' })).not.toBe(lineKey({ phase: 'join' }))
    expect(lineKey({ phase: 'settle', done: 1_000, total: 5_000, unit: 'nodes' })).not.toBe(
      lineKey({ phase: 'settle', done: 2_000, total: 5_000, unit: 'nodes' }),
    )
  })
})

describe('where a failed open stopped (EA15d)', () => {
  it('names the phase in words, and says nothing when no phase was heard', () => {
    expect(stoppedWhile('history')).toBe('It stopped while reading your notes’ earlier versions.')
    expect(stoppedWhile('load')).toBe('It stopped while reading your notes.')
    expect(stoppedWhile('join')).toBe('It stopped while reading your other devices’ changes.')
    expect(stoppedWhile('write')).toBe('It stopped while writing the files.')
    expect(stoppedWhile('settle')).toBe('It stopped while finishing your last changes.')
    expect(stoppedWhile(undefined)).toBeNull()
    expect(stoppedWhile('read')).toBeNull()
  })
})
