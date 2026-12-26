// The pages the activity log says were open, day by day, and for how long
// (docs/plans/weekly-review.md): a page is open from its view to the next,
// while the window has focus and the screen is unlocked, idle stretches out.
// A view of a section (the Graph, the Map, the Trash) is no page. Pure:
// `activity-log.ts` reads the events.

import { wallTime, zonedInstant } from '@aleph/shared'
import type { PageVisits } from './context.js'

/** An event as the log keeps it. */
export interface LoggedEvent {
  at: number
  kind: string
  block: string | null
  /** The detail's JSON; null for none. */
  detail: string | null
}

interface Detail {
  section?: unknown
  focused?: unknown
  what?: unknown
  ms?: unknown
  last?: unknown
}

function read(detail: string | null): Detail {
  if (detail === null) return {}
  try {
    return (JSON.parse(detail) as Detail | null) ?? {}
  } catch {
    // why: an event whose detail doesn't parse counts by its kind and time alone.
    return {}
  }
}

/** How far the event reaches past its start: a repeated write's last one, a row's span. */
function reach(at: number, d: Detail): number {
  if (typeof d.last === 'number') return Math.max(at, d.last)
  return typeof d.ms === 'number' ? at + d.ms : at
}

/** Where the window stands as the events go by, and the time each page was open. */
class Walk {
  private page: string | null = null
  private focused = true
  private locked = false
  private asleep = false
  /** When the stretch now counting began; null while none counts. */
  private since: number | null = null
  private idleUntil = 0
  private lastAt = 0
  private readonly pages = new Map<string, Map<string, number>>()

  constructor(
    private readonly from: number,
    private readonly to: number,
    private readonly zone: string,
  ) {}

  private stop(at: number): void {
    if (this.since !== null && this.page !== null) this.add(this.page, Math.max(this.since, this.from), Math.min(at, this.to))
    this.since = null
  }

  private start(at: number): void {
    const counts = this.page !== null && this.focused && !this.locked && !this.asleep
    this.since = counts ? Math.max(at, this.idleUntil) : null
  }

  /** The stretch from `a` to `b`, cut at each midnight of the zone. */
  private add(page: string, a: number, b: number): void {
    let at = a
    while (at < b) {
      const day = wallTime(at, this.zone)
      const end = Math.min(b, zonedInstant(day.y, day.m, day.d + 1, 0, 0, this.zone))
      const key = `${day.y}-${String(day.m).padStart(2, '0')}-${String(day.d).padStart(2, '0')}`
      let days = this.pages.get(page)
      if (days === undefined) this.pages.set(page, (days = new Map<string, number>()))
      days.set(key, (days.get(key) ?? 0) + (end - at))
      at = end
    }
  }

  event(e: LoggedEvent): void {
    const d = read(e.detail)
    switch (e.kind) {
      case 'open':
        // A launch after a quit that recorded no close counts up to the last event before it.
        this.stop(this.lastAt)
        this.page = null
        this.focused = true
        this.locked = this.asleep = false
        this.idleUntil = 0
        break
      case 'view':
        this.stop(e.at)
        this.page = d.section === undefined ? e.block : null
        this.start(e.at)
        break
      case 'window':
        this.stop(e.at)
        this.focused = d.focused === true
        this.start(e.at)
        break
      case 'system':
        this.stop(e.at)
        this.system(d.what)
        this.start(e.at)
        break
      case 'close':
      case 'gone':
        this.stop(e.at)
        this.page = null
        break
      case 'idle':
        // Written as it ends, with its start as its time.
        this.stop(e.at)
        this.idleUntil = reach(e.at, d)
        this.start(e.at)
        break
    }
    this.lastAt = Math.max(this.lastAt, reach(e.at, d))
  }

  private system(what: unknown): void {
    if (what === 'lock') this.locked = true
    else if (what === 'unlock') this.locked = false
    else if (what === 'suspend') this.asleep = true
    else if (what === 'resume') this.asleep = false
    // Nothing is written while recording is off, so the page on screen is unknown until the next view.
    else if (what === 'recording-off') this.page = null
  }

  /** Ends the stretch still open at `now`, and gives each page's days, the earliest first. */
  end(now: number): PageVisits[] {
    this.stop(now)
    return [...this.pages].map(([page, days]) => ({
      page,
      days: [...days].map(([day, ms]) => ({ day, ms })).sort((a, b) => a.day.localeCompare(b.day)),
    }))
  }
}

/**
 * Each page open between `from` and `to`, with the days of `zone` it was open
 * and for how long. `events` are in order of time, from a day before `from`,
 * so a page open over midnight is counted.
 */
export function visitsOf(events: Iterable<LoggedEvent>, from: number, to: number, now: number, zone: string): PageVisits[] {
  const walk = new Walk(from, to, zone)
  for (const e of events) walk.event(e)
  return walk.end(now)
}
