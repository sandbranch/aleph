import { useEffect, useRef, useState } from 'react'
import { now as clockNow } from '@aleph/shared/clock'

// The opening card's clock (EA15d, docs/plans/ea15d-waiting-screens.md,
// §4.1): how long the card has waited, from the first `opening` status this
// window heard, and how long its line has stood still. The card's states
// follow from the two: the count from 1 s, the bar from 5 s, the seconds so
// far once the line has stood 15 s, a second sentence once it has stood 60 s.

/** The count joins the line. */
export const OPENING_COUNT_MS = 1_000
/** The bar shows under the line, with a count. */
export const OPENING_BAR_MS = 5_000
/** The line has stood still this long: the seconds so far end it. */
export const OPENING_SLOW_MS = 15_000
/** The line has stood still this long: a second sentence says quitting is safe. */
export const OPENING_LONG_MS = 60_000

/** Every threshold is a whole second, and so is the count of seconds. */
const TICK_MS = 1_000

export interface OpeningClock {
  /** Since the card's first status, ms. */
  ran: number
  /** Since `line` last changed, ms. */
  still: number
}

/**
 * The clock for a card whose line is `line`: the phase and its count, as a
 * key. A new phase's first report changes it only when its words or its
 * count do.
 */
export function useOpeningClock(line: string): OpeningClock {
  const since = useRef<{ line: string; at: number } | null>(null)
  const [clock, setClock] = useState<{ line: string | null; ran: number; still: number }>({ line: null, ran: 0, still: 0 })

  useEffect(() => {
    since.current = { line, at: clockNow() }
  }, [line])

  useEffect(() => {
    const start = clockNow()
    const timer = window.setInterval(() => {
      const now = clockNow()
      const from = since.current ?? { line: null, at: start }
      setClock({ line: from.line, ran: now - start, still: now - from.at })
    }, TICK_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [])

  // A line that changed since the last tick has stood still no time at all.
  return { ran: clock.ran, still: clock.line === line ? clock.still : 0 }
}
