// Statements counted while an act runs, and an act held to the same work at
// two sizes (EA15b part 9). Every prepared statement of better-sqlite3 shares
// one prototype, whatever its database: wrapping its four ways to run counts
// every statement run, on every connection, until the act returns.

import Database, { type Statement } from 'better-sqlite3'
import { present } from '@aleph/shared'

const METHODS = ['run', 'get', 'all', 'iterate'] as const

/**
 * Every statement run from now until `stop`: how many, each run's SQL in order, each run's time, and the rows
 * the runs gave back (an `all`'s rows and a `get`'s one; an `iterate`'s are not counted).
 */
function startCounting(db: Database.Database): { sources: string[]; times: number[]; rows: { n: number }; stop: () => void } {
  const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as Record<string, (...args: unknown[]) => unknown>
  const originals = new Map<string, (...args: unknown[]) => unknown>()
  const sources: string[] = []
  const times: number[] = []
  const rows = { n: 0 }
  for (const method of METHODS) {
    const original = present(proto[method])
    originals.set(method, original)
    proto[method] = function (this: Statement, ...args: unknown[]) {
      sources.push(this.source)
      const at = times.length
      times.push(0)
      const t0 = performance.now()
      try {
        const result = original.apply(this, args)
        if (method === 'all' && Array.isArray(result)) rows.n += result.length
        else if (method === 'get' && result !== undefined) rows.n++
        return result
      } finally {
        times[at] = performance.now() - t0
      }
    }
  }
  const stop = () => {
    for (const [method, original] of originals) proto[method] = original
  }
  return { sources, times, rows, stop }
}

/** What `counted` gives: the act's result, the statements it ran, their SQL and times in order, and the rows they gave back. */
interface Counted<T> {
  result: T
  runs: number
  sources: string[]
  times: number[]
  rows: number
}

/**
 * Every statement run while `fn` runs: how many, each run's SQL in order,
 * each run's time (an `iterate`'s is its start alone), and the rows the runs
 * gave back.
 */
export function counted<T>(db: Database.Database, fn: () => T): Counted<T> {
  const { sources, times, rows, stop } = startCounting(db)
  try {
    const result = fn()
    return { result, runs: sources.length, sources, times, rows: rows.n }
  } finally {
    stop()
  }
}

/** `counted` for an act that awaits: every statement run until its promise settles, other work in that time included. */
export async function countedAsync<T>(db: Database.Database, fn: () => Promise<T>): Promise<Counted<T>> {
  const { sources, times, rows, stop } = startCounting(db)
  try {
    const result = await fn()
    return { result, runs: sources.length, sources, times, rows: rows.n }
  } finally {
    stop()
  }
}

/** An act's statements and its fastest time of five, at one size. */
export interface Measured {
  runs: number
  ms: number
  sources: string[]
  /** Each statement's time in the fastest run, by its SQL. */
  bySource: Map<string, number>
}

/**
 * The same act at a small size and a large one: run once to warm, then five
 * times, the minimum time kept. Flat when both run as many statements and the
 * large one takes at most four times the small one's time plus 3 ms. The
 * message names both, and the statements whose count differs.
 */
export function flatBetween(small: () => void, large: () => void): { small: Measured; large: Measured; flat: boolean; message: string } {
  const probe = new Database(':memory:')
  try {
    const at = (act: () => void): Measured => {
      act()
      let ms = Infinity
      let best: { runs: number; sources: string[]; times: number[] } = { runs: 0, sources: [], times: [] }
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now()
        const run = counted(probe, act)
        const took = performance.now() - t0
        if (took < ms) {
          ms = took
          best = run
        }
      }
      const bySource = new Map<string, number>()
      best.sources.forEach((src, i) => bySource.set(src, (bySource.get(src) ?? 0) + present(best.times[i])))
      return { runs: best.runs, ms, sources: best.sources, bySource }
    }
    const s = at(small)
    const l = at(large)
    const flat = s.runs === l.runs && l.ms <= 4 * s.ms + 3
    return { small: s, large: l, flat, message: flat ? '' : describe(s, l) }
  } finally {
    probe.close()
  }
}

function describe(s: Measured, l: Measured): string {
  const tally = (sources: string[]) => {
    const out = new Map<string, number>()
    for (const src of sources) out.set(src, (out.get(src) ?? 0) + 1)
    return out
  }
  const a = tally(s.sources)
  const b = tally(l.sources)
  const differ: string[] = []
  for (const src of new Set([...a.keys(), ...b.keys()])) {
    if ((a.get(src) ?? 0) !== (b.get(src) ?? 0)) differ.push(`  ${a.get(src) ?? 0} → ${b.get(src) ?? 0}: ${src.replace(/\s+/g, ' ').slice(0, 300)}`)
  }
  const slower = [...l.bySource]
    .map(([src, ms]) => [src, ms - (s.bySource.get(src) ?? 0)] as const)
    .filter(([, d]) => d > 0.5)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 8)
    .map(([src, d]) => `  +${d.toFixed(2)} ms: ${src.replace(/\s+/g, ' ').slice(0, 300)}`)
  return (
    `small: ${s.runs} statements, ${s.ms.toFixed(2)} ms; large: ${l.runs} statements, ${l.ms.toFixed(2)} ms` +
    (differ.length > 0 ? `\nstatements whose count differs:\n${differ.join('\n')}` : '') +
    (slower.length > 0 ? `\nstatements slower at the large size:\n${slower.join('\n')}` : '')
  )
}
