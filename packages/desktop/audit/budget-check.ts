// The budgets' rules (EA15c, docs/plans/ea15-the-budgets.md, decisions 4 to
// 13): what a gesture counts, the ceilings in `budgets.json` it is held to
// at each size, and the file `--set` writes from two runs. Pure: the runner
// (`budgets.ts`) reads the runs and prints; `test-support/audit-budgets.test.ts`
// holds each rule on runs made up for it.
//
// The types here are the part of a run the rules read, so `pnpm typecheck`
// reads this file without the probe's (`harness.ts`), which runs in
// Playwright beside the window's code.

import { present, type AuditMain, type AuditRenderer } from '@aleph/shared'
import { WALK_BY_CHANGE } from '../electron/main/db/whole-scans.js'

/** A gesture's six counts (decision 4). */
export const COUNTS = ['calls', 'trips', 'statements', 'files', 'bytes', 'renders'] as const
export type Count = (typeof COUNTS)[number]
export type Counts = Record<Count, number>

/**
 * The room a count gets past its ceiling, the larger of a floor and a share
 * of the ceiling (decision 7): what two runs of the same build moved, with a
 * little room. Files never moved, and get none.
 */
export const SLACK: Record<Count, { floor: number; share: number }> = {
  calls: { floor: 2, share: 0.05 },
  trips: { floor: 2, share: 0.05 },
  statements: { floor: 30, share: 0.01 },
  files: { floor: 0, share: 0 },
  bytes: { floor: 512, share: 0.01 },
  renders: { floor: 20, share: 0.08 },
}

export function slack(count: Count, ceiling: number): number {
  const s = SLACK[count]
  return Math.max(s.floor, s.share * ceiling)
}

/**
 * A count apart between the sizes by more than this share of the smaller
 * grows with the workspace (decision 9): one in a straight line with the
 * blocks moves 188% between the two copies, a view showing a few rows more
 * 2 to 9%.
 */
export const GROWS_SHARE = 0.25

/** The answer and the hold fail past this, ms (decision 10). */
export const TARGET_MS = 250

/** The jobs that tick with nothing pressed, whose statements follow the clock (decision 4; `TICKS` in `electron/main/audit.ts`). */
export const TICKS: ReadonlySet<string> = new Set(['watch-poll', 'captures-poll', 'activity-sample'])

/** The phone's snapshot, M6's, out of the counts: its job's scope and its file (decision 6). */
export const SNAPSHOT = { scope: 'snapshot', file: '.aleph/snapshot.json' } as const

/** The part of a measured gesture the rules read (`Measured` in `harness.ts`). */
export interface MeasuredRun {
  gesture: string
  main: AuditMain
  window: AuditRenderer
  memory?: { live?: { main: number; window: number } } & Record<string, unknown>
  timedOut?: boolean
}

/** The part of a run the rules read (`Run` in `harness.ts`). */
export interface RunOf {
  label: string
  blocks: number
  started: string
  results: MeasuredRun[]
}

/** The workspace folder's part of a path, from the probe's raw path or a report's `<workspace>` one; null outside it. */
export function inFolder(path: string): string | null {
  const m = /^(?:.*\/aleph-audit-[^/]+\/workspace|<workspace>)\/(.+)$/.exec(path)
  return m === null ? null : present(m[1])
}

/** Runs of a statement outside the ticks and the snapshot. */
function counted(scopes: Record<string, number>): number {
  let n = 0
  for (const [scope, runs] of Object.entries(scopes)) if (!TICKS.has(scope) && scope !== SNAPSHOT.scope) n += runs
  return n
}

/**
 * A gesture's six counts. A file is counted where it lands in the folder
 * (decision 5): a path's bytes are what landed there and the most one layer
 * of `node:fs` wrote at it directly (an append counts by the append and by
 * the write under it). A path renamed away was a temporary name.
 */
export function countsOf(m: MeasuredRun): Counts {
  const sum = (r: Record<string, { count: number }>) => Object.values(r).reduce((n, c) => n + c.count, 0)
  const renamedAway = new Set(m.main.files.filter(f => f.op === 'rename').map(f => f.path))
  const byPath = new Map<string, { land: number; write: number; append: number }>()
  for (const f of m.main.files) {
    if (f.op !== 'land' && f.op !== 'write' && f.op !== 'append') continue
    const rel = inFolder(f.path)
    if (rel === null || rel === SNAPSHOT.file || renamedAway.has(f.path)) continue
    const at = byPath.get(f.path) ?? { land: 0, write: 0, append: 0 }
    at[f.op] += f.bytes
    byPath.set(f.path, at)
  }
  let bytes = 0
  for (const at of byPath.values()) bytes += at.land + Math.max(at.write, at.append)
  return {
    calls: sum(m.main.calls),
    trips: sum(m.main.trips),
    statements: m.main.sql.reduce((n, s) => n + counted(s.scopes), 0),
    files: byPath.size,
    bytes,
    renders: m.window.commits.rendered,
  }
}

/** A statement's text on one line, as `reads` names it. */
const oneLine = (sql: string) => sql.replace(/\s+/g, ' ').trim()

/** A statement that reads a large table whole, outside the walk by change and the reads the file names. */
export interface WholeRead {
  sql: string
  whole: string[]
  count: number
}

/**
 * The statements a gesture ran that read a large table whole (decision 8,
 * `db/whole-scans.ts`): the walk by change passes, and so does a read
 * `reads` names by the start of its text. The ticks' and the snapshot's
 * runs are no gesture's.
 */
export function wholeReadsOf(m: MeasuredRun, reads: Record<string, string> = {}): WholeRead[] {
  const named = Object.keys(reads).map(oneLine)
  const out: WholeRead[] = []
  for (const s of m.main.sql) {
    const whole = (s.whole ?? []).filter(w => !WALK_BY_CHANGE.test(w))
    if (whole.length === 0) continue
    const count = counted(s.scopes)
    if (count === 0) continue
    const text = oneLine(s.sql)
    if (named.some(n => text.startsWith(n))) continue
    out.push({ sql: text, whole, count })
  }
  return out
}

/** The reads `reads` names that a gesture ran. */
function namedReadsRun(m: MeasuredRun, reads: Record<string, string>): Set<string> {
  const run = new Set<string>()
  for (const s of m.main.sql) {
    if ((s.whole ?? []).length === 0) continue
    const text = oneLine(s.sql)
    for (const key of Object.keys(reads)) if (text.startsWith(oneLine(key))) run.add(key)
  }
  return run
}

/** A gesture's times, ms (decision 10): the answer and the hold fail, the felt time is printed. */
export interface Times {
  answer: number | null
  hold: number | null
  felt: number
}

/** The two times that fail past `TARGET_MS`, each of which a reason under `waits` can leave untimed. */
export const TIMED = ['answer', 'hold'] as const
export type Timed = (typeof TIMED)[number]

export function timesOf(m: MeasuredRun): Times {
  return { answer: m.window.firstChange ?? null, hold: m.main.held ?? null, felt: m.window.felt }
}

/** The two workspaces (decision 2). */
export const SIZES = ['small', 'grown'] as const
export type Size = (typeof SIZES)[number]

/** A gesture's budget in `budgets.json`. */
export interface Budget {
  /** Each count's ceiling, as the setting run measured it on the small workspace. */
  ceiling: Counts
  /** A count's ceiling on the grown workspace, where it differs from the small one's by more than its slack. */
  grown?: Partial<Counts>
  /** Why a count grows with the workspace; an empty reason fails until a person writes it. */
  grows?: Partial<Record<Count, string>>
  /** Reads of a large table whole the code makes today, by the start of their text, each with its reason and finding. */
  reads?: Record<string, string>
  /**
   * Why the gesture's answer, its hold or both are not timed, each with its
   * own reason: a time with none stays held to `TARGET_MS`, and an empty
   * reason leaves it timed.
   */
  waits?: Partial<Record<Timed, string>>
  /**
   * Scopes held to a time of their own on the main process, ms: what the
   * scope's code ran over the gesture, its waits left out (`syncMs`, backlog
   * #173). Held where the file names it, a gesture that `waits` included.
   */
  holds?: Record<string, number>
}

export interface Budgets {
  /** The runs the ceilings came from. */
  measured: Record<Size, { blocks: number; started: string }>
  /** Each process's live heap carried to a million blocks fails past `million`, MB, which `why` explains (decision 11). */
  memory: { million: number; why: string }
  gestures: Record<string, Budget>
}

/** The two processes whose live heaps the probe reads. */
export const HEAPS = ['main', 'window'] as const
export type Heap = (typeof HEAPS)[number]

/** The size the memory line is carried to, in blocks. */
export const MILLION = 1_000_000

/**
 * A process's live heap at a million blocks fails past this, MB, until a
 * million opens and sets its own (decision 11).
 */
export const MILLION_CEILING = 1024

const MILLION_WHY =
  "A quarter of the 4 GB cage each process's heaps share (E28): what a gesture holds alive at its end leaves the rest to the gesture's own peak and to the threads. Set by EA15c, until a run at a million sets its own."

/** A run's highest live heap of `heap`, MB, and the gesture it came at; null when the run read none. */
export function highestLive(run: RunOf, heap: Heap): { mb: number; gesture: string } | null {
  let best: { mb: number; gesture: string } | null = null
  for (const m of run.results) {
    const mb = m.memory?.live?.[heap]
    if (mb === undefined) continue
    if (best === null || mb > best.mb) best = { mb, gesture: m.gesture }
  }
  return best
}

/** The line through two sizes' heaps, carried to a million blocks, MB. */
export function projected(small: { blocks: number; mb: number }, grown: { blocks: number; mb: number }): number {
  if (grown.blocks === small.blocks) return Math.max(small.mb, grown.mb)
  return small.mb + ((grown.mb - small.mb) / (grown.blocks - small.blocks)) * (MILLION - small.blocks)
}

export type Rule = 'count' | 'whole' | 'grows' | 'time' | 'memory' | 'catalogue'

export interface Failure {
  rule: Rule
  /** None for the memory line. */
  gesture?: string
  message: string
}

export interface Checked {
  failures: Failure[]
  /** A count under its ceiling by more than its slack, an exception that no longer holds. */
  notes: string[]
}

const ceilingAt = (b: Budget, count: Count, size: Size): number => (size === 'grown' ? (b.grown?.[count] ?? b.ceiling[count]) : b.ceiling[count])

/** Whether two sizes' values of `count` are apart by more than its slack, and whether by more than a quarter as well. */
function apart(count: Count, small: number, grown: number): { apart: boolean; grows: boolean } {
  const low = Math.min(small, grown)
  const d = Math.abs(grown - small)
  const isApart = d > slack(count, low)
  return { apart: isApart, grows: isApart && d > GROWS_SHARE * low }
}

const ms = (n: number | null) => (n === null ? '–' : `${Math.round(n)} ms`)

/** The scopes `holds` names, each held at both sizes to its ceiling. */
function checkHolds(gesture: string, holds: Record<string, number>, at: Record<Size, MeasuredRun | undefined>, { failures, notes }: Checked): void {
  for (const [scope, ceiling] of Object.entries(holds)) {
    let ran = false
    for (const size of SIZES) {
      const tally = at[size]?.main.scopes[scope]
      if (tally === undefined) continue
      ran = true
      if (tally.syncMs === undefined) {
        failures.push({ rule: 'time', gesture, message: `the ${size} run read no synchronous time of ${scope}: run the budgets again` })
      } else if (tally.syncMs > ceiling) {
        failures.push({ rule: 'time', gesture, message: `${scope} held the main process ${ms(tally.syncMs)} at the ${size} size, past ${ceiling} ms` })
      }
    }
    if (!ran) notes.push(`${gesture}: no run ran ${scope}; its entry under holds can go`)
  }
}

/** The two runs held to the budgets (decisions 7 to 13). */
export function check(budgets: Budgets, small: RunOf, grown: RunOf): Checked {
  const failures: Failure[] = []
  const notes: string[] = []
  const runs: Record<Size, RunOf> = { small, grown }
  const find = (size: Size, g: string) => runs[size].results.find(m => m.gesture === g)
  const gestures = [...new Set([...small.results, ...grown.results].map(m => m.gesture))]
  for (const g of Object.keys(budgets.gestures)) if (!gestures.includes(g)) gestures.push(g)

  for (const g of gestures) {
    const b = budgets.gestures[g]
    const at: Record<Size, MeasuredRun | undefined> = { small: find('small', g), grown: find('grown', g) }
    if (b === undefined) {
      failures.push({ rule: 'catalogue', gesture: g, message: 'measured with no budget: run `pnpm test:budgets --set` and write its reasons' })
      continue
    }
    for (const size of SIZES) {
      const m = at[size]
      if (m === undefined) failures.push({ rule: 'catalogue', gesture: g, message: `has a budget, and the ${size} run did not measure it` })
      else if (m.timedOut === true) failures.push({ rule: 'catalogue', gesture: g, message: `never went quiet on the ${size} workspace: its counts are cut short` })
    }

    // The ceilings, at each size.
    const counts: Partial<Record<Size, Counts>> = {}
    for (const size of SIZES) {
      const m = at[size]
      if (m === undefined) continue
      const c = (counts[size] = countsOf(m))
      for (const count of COUNTS) {
        const ceiling = ceilingAt(b, count, size)
        const room = slack(count, ceiling)
        if (c[count] > ceiling + room) {
          failures.push({ rule: 'count', gesture: g, message: `${count} ${c[count]} at the ${size} size, past its ceiling ${ceiling} and its slack ${Math.round(room)}` })
        } else if (c[count] < ceiling - room) {
          notes.push(`${g}: ${count} ${c[count]} at the ${size} size, under its ceiling ${ceiling} by more than its slack`)
        }
      }
    }

    // What grows with the workspace.
    if (counts.small !== undefined && counts.grown !== undefined) {
      for (const count of COUNTS) {
        const { grows } = apart(count, counts.small[count], counts.grown[count])
        const reason = b.grows?.[count]
        if (grows && (reason === undefined || reason.trim() === '')) {
          failures.push({ rule: 'grows', gesture: g, message: `${count} grows with the workspace, ${counts.small[count]} then ${counts.grown[count]}, and the file names no reason under grows` })
        } else if (!grows && reason !== undefined) {
          notes.push(`${g}: ${count} no longer grows with the workspace (${counts.small[count]} then ${counts.grown[count]}); its reason can go`)
        }
      }
    }

    // A large table read whole.
    const reads = b.reads ?? {}
    const readsRun = new Set<string>()
    for (const size of SIZES) {
      const m = at[size]
      if (m === undefined) continue
      for (const w of wholeReadsOf(m, reads)) {
        failures.push({ rule: 'whole', gesture: g, message: `reads a large table whole at the ${size} size, ${w.count} times: ${w.whole.join('; ')}: ${w.sql.slice(0, 220)}` })
      }
      for (const key of namedReadsRun(m, reads)) readsRun.add(key)
    }
    for (const key of Object.keys(reads)) if (!readsRun.has(key)) notes.push(`${g}: no run read whole by "${key}"; its entry under reads can go`)

    checkHolds(g, b.holds ?? {}, at, { failures, notes })

    // The answer and the hold, each timed unless `waits` gives it a reason.
    for (const time of TIMED) {
      const waits = (b.waits?.[time]?.trim() ?? '') !== ''
      let within = true
      for (const size of SIZES) {
        const m = at[size]
        if (m === undefined) {
          within = false
          continue
        }
        const value = timesOf(m)[time]
        if (value === null || value <= TARGET_MS) continue
        within = false
        if (!waits) failures.push({ rule: 'time', gesture: g, message: `${time} ${ms(value)} at the ${size} size, past ${TARGET_MS} ms` })
      }
      if (waits && within) notes.push(`${g}: its ${time} is within ${TARGET_MS} ms at both sizes; its wait can go`)
    }
  }

  // The memory line.
  for (const heap of HEAPS) {
    const s = highestLive(small, heap)
    const gr = highestLive(grown, heap)
    for (const [size, h] of [['small', s], ['grown', gr]] as const) {
      if (h === null) failures.push({ rule: 'memory', message: `the ${size} run read no live heap of the ${heap} process` })
    }
    if (s === null || gr === null) continue
    const mb = projected({ blocks: small.blocks, mb: s.mb }, { blocks: grown.blocks, mb: gr.mb })
    if (mb > budgets.memory.million) {
      failures.push({ rule: 'memory', message: `the ${heap} process's live heap, ${Math.round(s.mb)} MB at ${small.blocks} blocks (${s.gesture}) and ${Math.round(gr.mb)} MB at ${grown.blocks} (${gr.gesture}), carries to ${Math.round(mb)} MB at a million, past ${budgets.memory.million}` })
    }
  }
  return { failures, notes }
}

/**
 * The file `--set` writes from two runs (decision 12): every ceiling as
 * measured, a count apart between the sizes under `grown`, an empty reason
 * for one that grows, and every reason, read, wait and hold a person wrote
 * kept, with the memory ceiling.
 */
export function budgetsFrom(small: RunOf, grown: RunOf, before?: Budgets): Budgets {
  const gestures: Record<string, Budget> = {}
  const names = [...new Set([...small.results, ...grown.results].map(m => m.gesture))]
  for (const g of names) {
    const s = small.results.find(m => m.gesture === g)
    const gr = grown.results.find(m => m.gesture === g)
    const cs = countsOf(present(s ?? gr))
    const cg = countsOf(present(gr ?? s))
    const old = before?.gestures[g]
    const b: Budget = { ceiling: cs }
    const apartAt: Partial<Counts> = {}
    const grows: Partial<Record<Count, string>> = { ...(old?.grows ?? {}) }
    for (const count of COUNTS) {
      const a = apart(count, cs[count], cg[count])
      if (a.apart) apartAt[count] = cg[count]
      if (a.grows) grows[count] ??= ''
    }
    if (Object.keys(apartAt).length > 0) b.grown = apartAt
    if (Object.keys(grows).length > 0) b.grows = grows
    if (old?.reads !== undefined) b.reads = old.reads
    if (old?.waits !== undefined) b.waits = old.waits
    if (old?.holds !== undefined) b.holds = old.holds
    gestures[g] = b
  }
  return {
    measured: { small: { blocks: small.blocks, started: small.started }, grown: { blocks: grown.blocks, started: grown.started } },
    memory: before?.memory ?? { million: MILLION_CEILING, why: MILLION_WHY },
    gestures,
  }
}

/**
 * The file `--set --only` writes: the gestures named, each as `budgetsFrom`
 * writes it from the two runs, and every other entry, the runs it came from
 * and the memory ceiling as `before` holds them. A gesture new to the file
 * goes after the one before it in the runs' order. A name neither run
 * measured is refused.
 */
export function budgetsOnly(small: RunOf, grown: RunOf, before: Budgets, names: readonly string[]): Budgets {
  const all = budgetsFrom(small, grown, before)
  const unknown = names.filter(n => all.gestures[n] === undefined)
  if (unknown.length > 0) throw new Error(`neither run measured ${unknown.map(n => `"${n}"`).join(', ')}`)
  const chosen = new Set(names)
  const order = Object.keys(before.gestures)
  const runOrder = Object.keys(all.gestures)
  for (const name of names) {
    if (order.includes(name)) continue
    const earlier = runOrder.slice(0, runOrder.indexOf(name)).reverse().find(g => order.includes(g))
    order.splice(earlier === undefined ? 0 : order.indexOf(earlier) + 1, 0, name)
  }
  const gestures: Record<string, Budget> = {}
  for (const g of order) gestures[g] = present(chosen.has(g) ? all.gestures[g] : before.gestures[g])
  return { measured: before.measured, memory: before.memory, gestures }
}
