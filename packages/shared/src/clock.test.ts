import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOCK_OFFSET_ARG,
  clockOffset,
  clockOffsetArg,
  envWithClockOffset,
  now,
  nowDate,
  offsetFromArgv,
  offsetFromEnv,
  offsetFromThreadData,
  setClockOffset,
  withClockOffset,
} from './clock.js'

const DAY = 86_400_000

afterEach(() => {
  setClockOffset(0)
  vi.useRealTimers()
})

describe('the app clock', () => {
  it('is the real clock while no offset is set', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 6, 14, 9, 30) })
    expect(clockOffset()).toBe(0)
    expect(now()).toBe(Date.now())
    expect(nowDate().getTime()).toBe(Date.now())
  })

  it('applies the offset to now() and nowDate() alike, and keeps running', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 6, 14, 9, 30) })
    setClockOffset(-3 * DAY)
    expect(now()).toBe(Date.UTC(2026, 6, 11, 9, 30))
    expect(nowDate().getTime()).toBe(now())
    vi.advanceTimersByTime(5_000)
    expect(now()).toBe(Date.UTC(2026, 6, 11, 9, 30, 5))
  })
})

describe('the offset from the environment', () => {
  const REAL = Date.UTC(2026, 6, 14, 9, 30)

  it('is 0 with neither variable, so every read is the real clock', () => {
    expect(offsetFromEnv({}, REAL)).toBe(0)
    expect(offsetFromEnv({ ALEPH_NOW: '', ALEPH_CLOCK_OFFSET: '' }, REAL)).toBe(0)
  })

  it('is the distance from the real clock to ALEPH_NOW', () => {
    expect(offsetFromEnv({ ALEPH_NOW: '2026-07-11T09:30:00Z' }, REAL)).toBe(-3 * DAY)
    // With no zone, the time is local, as a test that pins "10:00" means it.
    expect(offsetFromEnv({ ALEPH_NOW: '2026-03-02T10:00:00' }, REAL)).toBe(new Date(2026, 2, 2, 10).getTime() - REAL)
  })

  it('takes the offset a parent handed over ALEPH_NOW, which a child inherits too', () => {
    expect(offsetFromEnv({ ALEPH_NOW: '2026-07-11T09:30:00Z', ALEPH_CLOCK_OFFSET: '-1234' }, REAL)).toBe(-1234)
  })

  it('throws on a value that names no time', () => {
    expect(() => offsetFromEnv({ ALEPH_NOW: 'next tuesday' }, REAL)).toThrow(/ALEPH_NOW/)
    expect(() => offsetFromEnv({ ALEPH_CLOCK_OFFSET: '12.5' }, REAL)).toThrow(/ALEPH_CLOCK_OFFSET/)
  })

  it('hands a child the offset of this process, beside the rest of the environment', () => {
    setClockOffset(-42)
    const env = envWithClockOffset({ HOME: '/home/test', GONE: undefined })
    expect(env).toEqual({ HOME: '/home/test', ALEPH_CLOCK_OFFSET: '-42' })
    expect(offsetFromEnv(env)).toBe(-42)
  })
})

describe("the offset from a window's argv", () => {
  it('is 0 with no switch', () => {
    expect(offsetFromArgv(['/Applications/Aleph.app', '--type=renderer'])).toBe(0)
  })

  it('reads the switch the main process gave the window', () => {
    setClockOffset(-7 * DAY)
    const arg = clockOffsetArg()
    expect(arg).toBe(`${CLOCK_OFFSET_ARG}${-7 * DAY}`)
    setClockOffset(0)
    expect(offsetFromArgv(['--type=renderer', arg])).toBe(-7 * DAY)
  })

  it('throws on a switch with no number', () => {
    expect(() => offsetFromArgv([`${CLOCK_OFFSET_ARG}soon`])).toThrow(/no number of milliseconds/)
  })
})

describe("the offset in a thread's data", () => {
  it('rides beside what the thread reads', () => {
    setClockOffset(9_000)
    const data = withClockOffset({ indexPath: '/tmp/index.db' })
    expect(data.indexPath).toBe('/tmp/index.db')
    expect(offsetFromThreadData(data)).toBe(9_000)
  })

  it('is 0 for data that carries none', () => {
    expect(offsetFromThreadData(undefined)).toBe(0)
    expect(offsetFromThreadData({ indexPath: '/tmp/index.db' })).toBe(0)
  })
})
