import type { BlockWithPlacement, ChildrenWindowRead, ListAt, ListWindow } from '@aleph/shared'
import { present } from '@aleph/shared'
import { keepUnchangedRows } from './keep-rows.js'

// A list as the window holds it (EA10, docs/plans/ea10-long-lists-by-window.md,
// §3): its length, and the rows of the windows read, each run of them with
// the index of its first row in the list. A list that fits its first read is
// held whole, one run from 0, as every list was before; a long one holds the
// rows around the view and around the focused row, and reads more as the
// view moves. The functions here are pure: `DataVersion` keeps the lists,
// `held-list.test.ts` holds the arithmetic.

/** A run of rows: the index of its first row in the list, and how many it holds. */
type Run = readonly [start: number, count: number]

export interface HeldList {
  /** The rows read, run after run, each run in the list's order. */
  rows: readonly BlockWithPlacement[]
  runs: readonly Run[]
  /** How many rows the list has, read or not. */
  length: number
}

export const NO_HELD: HeldList = { rows: [], runs: [], length: 0 }

/** A whole list: every row, one run from 0. */
export function heldWhole(rows: readonly BlockWithPlacement[]): HeldList {
  return { rows, runs: rows.length === 0 ? [] : [[0, rows.length]], length: rows.length }
}

/** A list held as one window read. */
export function heldOf(window: ListWindow): HeldList {
  return { rows: window.rows, runs: window.rows.length === 0 ? [] : [[window.start, window.rows.length]], length: window.length }
}

/** Every row of the list is held. */
export function isWhole(h: HeldList): boolean {
  return h.rows.length === h.length
}

/** The row at `index` in the list, if a window holds it. */
export function rowAt(h: HeldList, index: number): BlockWithPlacement | undefined {
  let offset = 0
  for (const [start, count] of h.runs) {
    if (index >= start && index < start + count) return h.rows[offset + index - start]
    offset += count
  }
  return undefined
}

/** A row's index in the list, by its placement, or -1 when no window holds it. */
export function indexOf(h: HeldList, placementId: string): number {
  let offset = 0
  for (const [start, count] of h.runs) {
    for (let i = 0; i < count; i++) if (present(h.rows[offset + i]).placement.id === placementId) return start + i
    offset += count
  }
  return -1
}

/**
 * How many rows open a list held as its first rows and a run further on,
 * with `ahead` rows drawn before them; null when it is held any other way.
 */
export function firstRunOf(h: HeldList, ahead = 0): number | null {
  const first = h.runs[0]
  return h.runs.length > 1 && first?.[0] === 0 ? first[1] + ahead : null
}

/** The run that holds `index`: its first index, its rows, and whether it reaches the list's start and end. */
export interface HeldRun {
  start: number
  rows: readonly BlockWithPlacement[]
  reachesStart: boolean
  reachesEnd: boolean
}

export function runAt(h: HeldList, index: number): HeldRun | undefined {
  let offset = 0
  for (const [start, count] of h.runs) {
    if (index >= start && index < start + count) {
      return { start, rows: h.rows.slice(offset, offset + count), reachesStart: start === 0, reachesEnd: start + count === h.length }
    }
    offset += count
  }
  return undefined
}

/** Each held row with its index in the list, in order. */
export function indexed(h: HeldList): Array<[index: number, row: BlockWithPlacement]> {
  const out: Array<[number, BlockWithPlacement]> = []
  let offset = 0
  for (const [start, count] of h.runs) {
    for (let i = 0; i < count; i++) out.push([start + i, present(h.rows[offset + i])])
    offset += count
  }
  return out
}

/** A list from rows by their indexes: runs where the indexes follow each other. */
function fromIndexed(entries: ReadonlyArray<readonly [number, BlockWithPlacement]>, length: number): HeldList {
  const sorted = [...entries].sort((a, b) => a[0] - b[0])
  const rows: BlockWithPlacement[] = []
  const runs: Array<[number, number]> = []
  for (const [index, row] of sorted) {
    const last = runs[runs.length - 1]
    if (last !== undefined && last[0] + last[1] === index) last[1]++
    else runs.push([index, 1])
    rows.push(row)
  }
  return { rows, runs, length }
}

/**
 * `h` with `windows` read into it, read together in one call. A window
 * replaces what `h` held in its range. Read at another length, the list
 * changed since `h` was read, and only the windows are held: the rows `h`
 * held elsewhere may have moved.
 */
export function withWindows(h: HeldList, windows: readonly ListWindow[]): HeldList {
  if (windows.length === 0) return h
  const length = present(windows[windows.length - 1]).length
  const kept: Array<readonly [number, BlockWithPlacement]> = length === h.length ? indexed(h) : []
  const covered = (index: number) => windows.some((w) => index >= w.start && index < w.start + w.rows.length)
  const entries = kept.filter(([index]) => !covered(index))
  for (const w of windows) w.rows.forEach((row, i) => entries.push([w.start + i, row]))
  return fromIndexed(entries, length)
}

/** `h` holding only the rows inside `ranges`, each `[lo, hi]` inclusive. */
export function keepWithin(h: HeldList, ranges: ReadonlyArray<readonly [number, number]>): HeldList {
  const inside = (index: number) => ranges.some(([lo, hi]) => index >= lo && index <= hi)
  const all = indexed(h)
  const entries = all.filter(([index]) => inside(index))
  return entries.length === all.length ? h : fromIndexed(entries, h.length)
}

/** The ranges inside `[lo, hi]` (inclusive, within the list) that no window holds. */
export function missing(h: HeldList, lo: number, hi: number): Array<[number, number]> {
  const from = Math.max(0, lo)
  const to = Math.min(h.length - 1, hi)
  const out: Array<[number, number]> = []
  let at = from
  for (const [start, count] of h.runs) {
    const end = start + count - 1
    if (end < at) continue
    if (start > to) break
    if (start > at) out.push([at, start - 1])
    at = Math.max(at, end + 1)
  }
  if (at <= to) out.push([at, to])
  return out
}

/** A read of a window, as `read_children_windows` takes it. */
export interface WindowRead {
  at: ListAt
  count: number
}

/** The placement a read is anchored on: the one it goes after, before, from or around; null for a read by index alone. */
function anchorOf(at: ListAt): string | null {
  if ('after' in at) return at.after
  if ('before' in at) return at.before
  if ('from' in at) return at.from
  return 'around' in at ? at.around : null
}

/**
 * The window `read` asks of a list held whole, as the main process cuts it
 * (`services/list-window.ts`): for a caller that reads whole lists, a test.
 */
export function windowOfWhole(whole: readonly BlockWithPlacement[], read: WindowRead): ListWindow {
  const { at, count } = read
  const n = whole.length
  const id = anchorOf(at)
  const byBlock = 'around' in at && at.block === true
  const found = id === null ? -1 : whole.findIndex((row) => (byBlock ? row.block.id : row.placement.id) === id)
  let start: number
  let end: number
  if (found === -1) {
    start = Math.max(0, Math.min(at.index, n))
    end = start + count
  } else if ('after' in at) {
    start = found + 1
    end = start + count
  } else if ('before' in at) {
    start = Math.max(0, found - count)
    end = found
  } else if ('from' in at) {
    start = found
    end = start + count
  } else {
    start = Math.max(0, found - Math.floor(count / 2))
    end = start + count
  }
  return { length: n, start, rows: whole.slice(start, Math.max(start, Math.min(n, end))) }
}

/**
 * The reads that bring each run of `h` up to date: each from its first row,
 * so rows written above it shift nothing in it; a run from 0 from the
 * list's start. A list held whole is read from its start, at least `first`
 * rows, as a list's first read takes them, so it stays whole as it grows to
 * that; a run of a list held in part is read as long as it is.
 */
export function readsOf(h: HeldList, first: number): WindowRead[] {
  if (h.runs.length === 0) return [{ at: { index: 0 }, count: first }]
  if (isWhole(h)) return [{ at: { index: 0 }, count: Math.max(h.length, first) }]
  const out: WindowRead[] = []
  let offset = 0
  for (const [start, count] of h.runs) {
    const row = present(h.rows[offset])
    out.push(start === 0 ? { at: { index: 0 }, count } : { at: { from: row.placement.id, index: start }, count })
    offset += count
  }
  return out
}

/**
 * The reads that bring the rows of `[lo, hi]` no window holds: past a run
 * that ends right before a gap, before one that starts right after it, else
 * by index.
 */
export function readsFor(h: HeldList, lo: number, hi: number): WindowRead[] {
  return missing(h, lo, hi).map(([from, to]) => {
    const count = to - from + 1
    const before = rowAt(h, from - 1)
    if (before !== undefined) return { at: { after: before.placement.id, index: from - 1 }, count }
    const after = rowAt(h, to + 1)
    if (after !== undefined) return { at: { before: after.placement.id, index: to + 1 }, count }
    return { at: { index: from }, count }
  })
}

/**
 * `before` with an edit made at the key (P4) applied, `after` being its rows
 * as `applyOutlineOps` leaves them, run after run. A whole list takes them
 * as they are. A list held in part takes a row the edit brings only between
 * two rows of one run, or at a run's end where it is the list's: anywhere
 * else the row falls among rows no window holds, and the edit is the main
 * process's to make (null). A row the edit takes away leaves its run, and
 * the runs after it start one earlier.
 */
export function fitEdit(before: HeldList, after: readonly BlockWithPlacement[]): HeldList | null {
  if (isWhole(before)) return heldWhole(after)
  const runOfRow = new Map<string, number>()
  let offset = 0
  before.runs.forEach(([, count], r) => {
    for (let i = 0; i < count; i++) runOfRow.set(present(before.rows[offset + i]).placement.id, r)
    offset += count
  })
  // Each row of `after` given its run: a held row its own, a new one its
  // neighbours'; the runs never go back.
  const runs: number[] = new Array<number>(after.length)
  let current = -1
  for (let i = 0; i < after.length; i++) {
    const r = runOfRow.get(present(after[i]).placement.id)
    if (r === undefined) continue
    if (r < current) return null
    current = r
    runs[i] = r
  }
  for (let i = 0; i < after.length; i++) {
    if (runs[i] !== undefined) continue
    let p = i - 1
    while (p >= 0 && !runOfRow.has(present(after[p]).placement.id)) p--
    let n = i + 1
    while (n < after.length && !runOfRow.has(present(after[n]).placement.id)) n++
    const prev = p >= 0 ? present(runs[p]) : undefined
    const next = n < after.length ? present(runs[n]) : undefined
    if (prev !== undefined && next !== undefined) {
      if (prev !== next) return null
      runs[i] = prev
    } else if (prev !== undefined) {
      // After the last row held: the run must end the list.
      const [start, count] = present(before.runs[prev])
      if (start + count !== before.length) return null
      runs[i] = prev
    } else if (next !== undefined) {
      // Before the first row held: the run must start it.
      if (present(before.runs[next])[0] !== 0) return null
      runs[i] = next
    } else {
      return null
    }
  }
  const counts = before.runs.map(() => 0)
  for (const r of runs) counts[r] = (counts[r] ?? 0) + 1
  const out: Array<[number, number]> = []
  let shift = 0
  before.runs.forEach(([start, count], r) => {
    if (present(counts[r]) > 0) out.push([start + shift, present(counts[r])])
    shift += present(counts[r]) - count
  })
  return { rows: after, runs: out, length: before.length + shift }
}

/** A list read back as it is held: the same rows, as they were, in the same runs, at the same length. */
export function sameHeld(was: HeldList, now: HeldList): boolean {
  return (
    was.length === now.length &&
    was.runs.length === now.runs.length &&
    was.runs.every(([start, count], i) => present(now.runs[i])[0] === start && present(now.runs[i])[1] === count) &&
    keepUnchangedRows(was.rows, now.rows) === was.rows
  )
}

/** The windows one call answered, as the lists they are of: each list's share is how many reads it asked for. */
export function heldFrom(windows: readonly ListWindow[], shares: readonly number[]): HeldList[] {
  let from = 0
  return shares.map((share) => {
    const own = windows.slice(from, from + share)
    from += share
    return own.length === 1 ? heldOf(present(own[0])) : withWindows({ rows: [], runs: [], length: own[0]?.length ?? 0 }, own)
  })
}

/** A list read whole by `fetchLists`, cut into the windows asked: how a test's fetcher answers. */
export function windowsOfWhole(
  fetchLists: (parentIds: Array<string | null>) => Promise<BlockWithPlacement[][]>,
): (reads: ChildrenWindowRead[]) => Promise<ListWindow[]> {
  return async (reads) => {
    const lists = await fetchLists(reads.map((r) => r.parentId))
    return reads.map((r, i) => {
      const whole = r.orphansOnly === true ? present(lists[i]).filter((row) => row.orphan === true) : present(lists[i])
      return windowOfWhole(whole, { at: r.at, count: r.count })
    })
  }
}

/** Rows a list held and let go: the index of the first, and the placement at each index from there. */
export interface LetGo {
  start: number
  ids: readonly string[]
}

/**
 * Which placement stands at each index no window of `now` holds, as far as
 * the list held it before: `before`, and `known` of what `before` had let go
 * itself. A row window keeps a row's measured height by its placement, so a
 * row let go above the view keeps the room it took; named by its index it
 * fell back to the estimate, and the view moved by the difference (#2021).
 * Each gap follows the held row next to it, so a row made or taken away
 * between the two lists moves what comes after it along. A row held now is in
 * no gap.
 */
export function letGoAfter(before: HeldList, known: readonly LetGo[], now: HeldList): readonly LetGo[] {
  if (now === before) return known
  if (isWhole(now)) return []
  const heldBefore = new Map(indexed(before).map(([index, row]) => [row.placement.id, index]))
  const heldNow = new Set(now.rows.map((row) => row.placement.id))
  // Of the rows let go earlier, which grow with the scroll, only one new to the held rows can have come back.
  const arrived = new Set([...heldNow].filter((id) => !heldBefore.has(id)))
  const was: Array<LetGo & { held: ReadonlySet<string> }> = known.map((stretch) => ({ ...stretch, held: arrived }))
  let offset = 0
  for (const [start, count] of before.runs) {
    was.push({ start, ids: before.rows.slice(offset, offset + count).map((row) => row.placement.id), held: heldNow })
    offset += count
  }
  const out: LetGo[] = []
  for (const [lo, hi] of missing(now, 0, now.length - 1)) {
    const shift = shiftBeside(heldBefore, now, lo, hi)
    if (shift === null) continue
    for (const { start, ids, held } of was) {
      const from = Math.max(lo - shift, start)
      const to = Math.min(hi - shift, start + ids.length - 1)
      if (from <= to) out.push(...without({ start: from + shift, ids: ids.slice(from - start, to - start + 1) }, held))
    }
  }
  return joined(out)
}

/** How far the rows beside the gap `[lo, hi]` moved: the nearest one held before, of the run it follows or, at the list's start, precedes. */
function shiftBeside(heldBefore: ReadonlyMap<string, number>, now: HeldList, lo: number, hi: number): number | null {
  const run = runAt(now, lo > 0 ? lo - 1 : hi + 1)
  if (run === undefined) return null
  const rows = run.rows.map((row, i) => ({ was: heldBefore.get(row.placement.id), is: run.start + i }))
  const nearest = (lo > 0 ? rows.reverse() : rows).find((row) => row.was !== undefined)
  return nearest?.was === undefined ? null : nearest.is - nearest.was
}

/** `stretch` without the placements in `held`, split where one stood. */
function without(stretch: LetGo, held: ReadonlySet<string>): LetGo[] {
  if (held.size === 0 || !stretch.ids.some((id) => held.has(id))) return [stretch]
  const out: LetGo[] = []
  let from = 0
  const cut = (to: number) => {
    if (to > from) out.push({ start: stretch.start + from, ids: stretch.ids.slice(from, to) })
    from = to + 1
  }
  stretch.ids.forEach((id, i) => {
    if (held.has(id)) cut(i)
  })
  cut(stretch.ids.length)
  return out
}

/** Stretches in order, those that follow each other as one. */
function joined(stretches: LetGo[]): readonly LetGo[] {
  const out: LetGo[] = []
  for (const s of stretches.sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1]
    if (last !== undefined && last.start + last.ids.length === s.start) out[out.length - 1] = { start: last.start, ids: [...last.ids, ...s.ids] }
    else out.push(s)
  }
  return out
}

/** The placement let go at `index`, if the list held it before. */
export function letGoAt(stretches: readonly LetGo[], index: number): string | undefined {
  for (const { start, ids } of stretches) if (index >= start && index < start + ids.length) return ids[index - start]
  return undefined
}
