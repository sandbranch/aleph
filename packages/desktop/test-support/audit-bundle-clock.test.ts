// The efficiency harness keeps History's half-hourly bundle out of every
// gesture's window (backlog #1911): when a gesture must wait for it, and the
// line that tells the harness when the timer started.
import { describe, expect, it } from 'vitest'
import { BUNDLE_EVERY_MS, SERVICES_LINE, bundleWait } from '../audit/bundle-clock.js'

const MINUTE = 60_000
const opened = 1_000_000

describe('bundleWait, the next bundle against a gesture about to start', () => {
  const clock = { from: opened, to: opened }

  it('lets a gesture start when the next bundle is further off than its window', () => {
    expect(bundleWait(clock, opened + 10 * MINUTE, 3 * MINUTE)).toBeNull()
    expect(bundleWait(clock, opened + 26 * MINUTE, 3 * MINUTE)).toBeNull()
  })

  it('waits for the bundle that could start inside the window', () => {
    expect(bundleWait(clock, opened + 28 * MINUTE, 3 * MINUTE)).toBe(opened + BUNDLE_EVERY_MS)
  })

  it('finds the bundle of a later half hour', () => {
    expect(bundleWait(clock, opened + 89 * MINUTE, 3 * MINUTE)).toBe(opened + 3 * BUNDLE_EVERY_MS)
    expect(bundleWait(clock, opened + 31 * MINUTE, 3 * MINUTE)).toBeNull()
  })

  it('waits to the latest start when only the launch brackets the timer', () => {
    const bracket = { from: opened, to: opened + 20_000 }
    // Inside the span the bundle can start in.
    expect(bundleWait(bracket, opened + BUNDLE_EVERY_MS + 5_000, MINUTE)).toBe(opened + 20_000 + BUNDLE_EVERY_MS)
    expect(bundleWait(bracket, opened + BUNDLE_EVERY_MS - 30_000, 10_000)).toBeNull()
  })
})

describe('SERVICES_LINE, the open just before History starts its timers', () => {
  it('matches the line the open prints, and no other startup line', () => {
    expect(SERVICES_LINE.test('[startup] /tmp/aleph-audit-x/workspace: index kept in 11 ms')).toBe(true)
    expect(SERVICES_LINE.test('[startup] /tmp/w: index rebuilt in 4090 ms')).toBe(true)
    expect(SERVICES_LINE.test('[startup] the jobs process built the index in 1415 ms (rebuilt)')).toBe(false)
  })
})
