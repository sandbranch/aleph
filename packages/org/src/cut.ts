// A file's text cut by heading (EA15b, docs/plans/ea15-the-budgets.md, part 1).
//
// Each heading's subtree, its own lines and every heading under it, is a range
// of the text, keyed by its block and the parent it is written under, as the
// serializer's walk keys a placement: a level-1 heading's parent is the node
// the file is named for (the Library, for a Library month). A save renders
// the headings its writes reached and takes every other subtree from the text
// the last save wrote (`serializeFiles`' `subtrees`): a subtree is the same
// text wherever it sits, its stars aside.
//
// Only the writer's own text is cut. There, every line that reads as a
// heading is one: a note's, a code block's and a quote's lines take Org's
// comma escape. A heading the cut can't key (no `:ID:`, no link) keys nothing,
// and neither do the headings under it; two headings with one key are
// neither taken.
//
// A text is cut by a scan once, when the writer starts a file from the copy
// its last save wrote. Each save's text after that is cut from what its
// render wrote (`CutTrace`) and the cut before it: the headings it rendered,
// and the subtrees it took whole, their headings moved. No line of the text
// is read again, and the map from blocks to headings keeps its ids, whose
// hashes V8 keeps: at 106 MB, 5 ms where a scan takes 90.

import { datedIdOfHeading, present } from '@aleph/shared'
import type { HeldRun, SubtreeCache, WriteTrace } from './serialize-types.js'

const STAR = 42
const SPACE = 32
const NEWLINE = 10
const WHITE = /\s/u

const C = 67
const S = 83
const D = 68
const COLON = 58
const SPACE_BRACKET = ' [['

/** A text's headings, in its order: where each starts, its level, its block, and whether it writes the block in full. */
export interface Headings {
  starts: number[]
  levels: number[]
  ids: Array<string | null>
  full: boolean[]
}

/** The stars of every heading moved down `delta` levels, made once per depth. */
const DEEPER = /^(?=\*+(?: |[^\S\n]*$))/gmu
const shallower = new Map<number, RegExp>()

/** `text`'s headings moved `delta` levels: down when positive, up when negative. */
export function restar(text: string, delta: number): string {
  if (delta === 0) return text
  if (delta > 0) return text.replace(DEEPER, '*'.repeat(delta))
  let up = shallower.get(-delta)
  if (up === undefined) shallower.set(-delta, (up = new RegExp(`^\\*{${-delta}}(?=\\*+(?: |[^\\S\\n]*$))`, 'gmu')))
  return text.replace(up, '')
}

/**
 * Whether the line at `at` is a heading, as the parser reads one: stars, then
 * a space, or nothing but space to the line's end. Returns its stars, or 0.
 */
function starsAt(text: string, at: number): number {
  let n = 0
  while (text.charCodeAt(at + n) === STAR) n++
  if (n === 0) return 0
  if (text.charCodeAt(at + n) === SPACE) return n
  for (let i = at + n; i < text.length; i++) {
    if (text.charCodeAt(i) === NEWLINE) return n
    if (!WHITE.test(present(text[i]))) return 0
  }
  return n
}

/** Where the line holding `at` ends: its newline, or the text's end. */
function endOfLine(text: string, at: number): number {
  const end = text.indexOf('\n', at)
  return end === -1 ? text.length : end
}

/** The first line of the drawer of a Properties node as the writer writes one: its marker, with no `:ID:` before it. */
const PROPERTIES_MARKER = ':KIND: properties\n'

/**
 * Every heading of `text`, read in place, character by character: a scan
 * makes no string but the ids. A heading's block is its drawer's `:ID:`
 * (after a planning line, when it has one), or a placement line's link,
 * whose label may hold a `]`.
 *
 * A Properties outline (docs/plans/fields-as-rows.md) keys no block but the
 * values it writes in full: its node, the property headings under it and a
 * value's line under those are no blocks and no placements, so a link line
 * there keys nothing. Keyed, every holder's line would be dropped with the
 * node it names, and every holder with it. A value written in full keys its
 * node, and the rows under it are rows.
 */
export function scanHeadings(text: string): Headings {
  const out: Headings = { starts: [], levels: [], ids: [], full: [] }
  /** The levels of the Properties nodes the scan stands in, innermost last. */
  const outlines: number[] = []
  let at = starsAt(text, 0) > 0 ? 0 : nextHeading(text, 0)
  while (at !== -1) {
    const n = starsAt(text, at)
    while (outlines.length > 0 && present(outlines[outlines.length - 1]) >= n) outlines.pop()
    const inOutline = inOutlineAt(outlines, n)
    const eol = endOfLine(text, at)
    const line = afterPlanning(text, Math.min(eol + 1, text.length))
    let id: string | null = null
    let full = false
    if (text.charCodeAt(line) === COLON && text.startsWith(':PROPERTIES:\n', line)) {
      full = true
      id = drawerId(text, line + 13)
      if (id === null && !inOutline && text.startsWith(PROPERTIES_MARKER, line + 13)) outlines.push(n)
    } else if (!inOutline && text.startsWith(SPACE_BRACKET, at + n)) {
      id = placementId(text, at + n, eol)
    } else if (!inOutline) {
      // A month or a day of the Calendar written bare (docs/plans/leaner-files.md): keyed by the id its date gives it.
      id = datedIdOfHeading(text.slice(at + n, eol))
      full = id !== null
    }
    out.starts.push(at)
    out.levels.push(n)
    out.ids.push(id)
    out.full.push(full)
    at = nextHeading(text, Math.min(eol + 1, text.length))
  }
  return out
}

/** Whether a heading of level `n` is a property heading, or a value's: its outline's own, which keys no line. */
function inOutlineAt(outlines: readonly number[], n: number): boolean {
  return outlines.length > 0 && n <= present(outlines[outlines.length - 1]) + 2
}

/** `line`, or the line after it when it is a planning line (`CLOSED:`, `SCHEDULED:`, `DEADLINE:`). */
function afterPlanning(text: string, line: number): number {
  const c = text.charCodeAt(line)
  if (
    (c === C && text.startsWith('CLOSED: ', line)) ||
    (c === S && text.startsWith('SCHEDULED: ', line)) ||
    (c === D && text.startsWith('DEADLINE: ', line))
  ) {
    return Math.min(endOfLine(text, line) + 1, text.length)
  }
  return line
}

/** The `:ID:` a drawer opens with (`drawer` is where its first key stands); null when it opens with another key. */
function drawerId(text: string, drawer: number): string | null {
  return text.startsWith(':ID: ', drawer) ? text.slice(drawer + 5, endOfLine(text, drawer)) : null
}

/** A placement line's id: the heading's text is its link, ` [[id:` or ` [[ref:` (`afterStars` is where its space stands); null when no `]` closes it on the line. */
function placementId(text: string, afterStars: number, eol: number): string | null {
  const scheme = afterStars + 3
  const from = text.startsWith('id:', scheme) ? scheme + 3 : text.startsWith('ref:', scheme) ? scheme + 4 : -1
  const close = from === -1 ? -1 : text.indexOf(']', from)
  return close !== -1 && close < eol ? text.slice(from, close) : null
}

/** The node a file's top names: its drawer's `:ID:`, or a month written bare, by its `#+title:` (docs/plans/leaner-files.md). */
export function fileTopNode(top: string): string | null {
  const id = /^:ID: (\S+)$/mu.exec(top)
  if (id !== null) return present(id[1])
  const title = /^#\+title:(.*)$/imu.exec(top)
  return title === null ? null : datedIdOfHeading(present(title[1]))
}

/** The next line from `from` on that is a heading; -1 with none. */
function nextHeading(text: string, from: number): number {
  let at = from === 0 ? -1 : from - 1
  for (;;) {
    at = text.indexOf('\n*', at)
    if (at === -1) return -1
    at++
    if (starsAt(text, at) > 0) return at
  }
}

/** Where a render took its subtrees from, for the cut of its text: one cut, or several (`CutSet`). */
export interface CutSource {
  /** `HeadingCut.copyInto`: false when the subtree of `blockId` under `parentId` doesn't stand. */
  copyInto(into: Headings, blockId: string, parentId: string, start: number, level: number): boolean
  /** `HeadingCut.copyRange`: the headings of a run (#1977); a source without runs has none. */
  copyRange?(into: Headings, run: HeldRun, start: number, level: number): boolean
}

/**
 * What a render wrote into one file, heading by heading (`WriteTrace`): the
 * next cut is made from it and the cut the render took subtrees from.
 */
export class CutTrace implements WriteTrace {
  /** Each heading rendered or subtree taken, by the part it starts: -1 - index for a subtree taken. */
  private readonly at: number[] = []
  private readonly ids: Array<string | null> = []
  /** A subtree's parent, or a heading's: '' marks a heading rendered in full, null a placement line. */
  private readonly under: Array<string | null> = []
  private readonly levels: number[] = []
  /** The runs taken whole, by their entry's place in the lists above. */
  private readonly runs = new Map<number, HeldRun>()
  private written: readonly string[] | null = null

  heading(index: number, blockId: string | null, level: number, full: boolean): void {
    this.at.push(index)
    this.ids.push(blockId)
    this.under.push(full ? '' : null)
    this.levels.push(level)
  }

  held(index: number, blockId: string, parentId: string, level: number): void {
    this.at.push(-1 - index)
    this.ids.push(blockId)
    this.under.push(parentId)
    this.levels.push(level)
  }

  run(index: number, run: HeldRun, level: number): void {
    this.runs.set(this.at.length, run)
    this.at.push(-1 - index)
    this.ids.push(null)
    this.under.push(null)
    this.levels.push(level)
  }

  parts(parts: readonly string[]): void {
    this.written = parts
  }

  /** The headings of entry `e`, a subtree or a run taken whole at `start`, copied from `last`; false when it doesn't hold them. */
  private copyTaken(e: number, out: Headings, start: number, last: CutSource | null): boolean {
    if (last === null) return false
    const level = present(this.levels[e])
    const run = this.runs.get(e)
    if (run !== undefined) return last.copyRange?.(out, run, start, level) === true
    const blockId = this.ids[e]
    const parentId = this.under[e]
    return typeof blockId === 'string' && typeof parentId === 'string' && last.copyInto(out, blockId, parentId, start, level)
  }

  /**
   * The headings of `text`, the file the render wrote, from what it wrote
   * and `last`, the cut it took subtrees from; null when they don't add up
   * to it, for a scan to cut it.
   */
  headings(text: string, last: CutSource | null): Headings | null {
    const parts = this.written
    if (parts === null) return null
    const offsets = new Array<number>(parts.length)
    let length = 0
    for (let i = 0; i < parts.length; i++) {
      offsets[i] = length
      length += present(parts[i]).length
    }
    if (length !== text.length) return null
    const out: Headings = { starts: [], levels: [], ids: [], full: [] }
    for (let e = 0; e < this.at.length; e++) {
      const index = present(this.at[e])
      if (index >= 0) {
        out.starts.push(present(offsets[index]))
        out.levels.push(present(this.levels[e]))
        out.ids.push(this.ids[e] ?? null)
        out.full.push(this.under[e] === '')
      } else if (!this.copyTaken(e, out, present(offsets[-1 - index]), last)) {
        return null
      }
    }
    // Each heading where it says: its stars, and a space after them.
    for (let i = 0; i < out.starts.length; i++) {
      const at = present(out.starts[i])
      if (text.charCodeAt(at + present(out.levels[i]) - 1) !== STAR || text.charCodeAt(at + present(out.levels[i])) !== SPACE || (at > 0 && text.charCodeAt(at - 1) !== NEWLINE)) return null
    }
    return out
  }
}

export class HeadingCut implements SubtreeCache, CutSource {
  /** Each heading's first character, in the text's order. */
  private readonly starts: number[]
  /** Where each heading's subtree ends: the next heading at its level or above, or the text's end. */
  private readonly ends: number[]
  private readonly levels: number[]
  /** The heading each sits under, by its place in these lists; -1 at the file's top. */
  private readonly ups: number[]
  /** Each heading's block; null for one the cut can't key. */
  private readonly ids: Array<string | null>
  /** Whether each heading writes its block in full: a drawer, where a placement line has none. */
  private readonly full: boolean[]
  /** The headings of each block. */
  private readonly byBlock: Map<string, number | number[]>
  /** The headings whose subtrees a write changed. */
  private readonly dropped: Uint8Array
  /** The node the file's top names, before its first heading (`fileTopNode`); null with none. */
  private readonly top: string | null
  /** The block the file's level-1 headings sit under. */
  private readonly node: string | null

  /**
   * The text a render wrote, cut from what it wrote (`trace`) and `last`,
   * the cut it took subtrees from; scanned when they don't add up to it.
   */
  static after(text: string, node: string | null, last: CutSource | null, trace: CutTrace): HeadingCut {
    return new HeadingCut(text, node, trace.headings(text, last) ?? undefined)
  }

  /**
   * `text`, which is `base`'s text with some of its level-1 headings' subtrees
   * rendered again (E107, docs/plans/e107-catch-up-memory.md): each of
   * `pages`, ordered by `at`, a level-1 heading of `base` whose subtree is
   * now the text `cut` was cut from. Every other heading is `base`'s, moved
   * by what the pages before it gained. When every page keeps its headings
   * (as many, each with the same block, level and fullness), each heading
   * keeps its place in the lists, and the new cut takes `base`'s block index
   * as it is: at 1.28 M headings, building it takes 194 ms, and moving the
   * starts 5.
   */
  static spliced(base: HeadingCut, text: string, pages: ReadonlyArray<{ at: number; cut: HeadingCut }>): HeadingCut {
    const out: Headings = { starts: [], levels: [], ids: [], full: [] }
    const count = base.starts.length
    let delta = 0
    let same = true
    let p = 0
    for (let i = 0; i < count; ) {
      const page = pages[p]
      if (page?.at !== i) {
        out.starts.push(present(base.starts[i]) + delta)
        out.levels.push(present(base.levels[i]))
        out.ids.push(base.ids[i] ?? null)
        out.full.push(present(base.full[i]))
        i++
        continue
      }
      const [start, end] = base.range(i)
      const size = base.subtreeSize(i)
      const cut = page.cut
      const n = cut.starts.length
      if (n !== size) same = false
      for (let k = 0; k < n; k++) {
        out.starts.push(start + delta + present(cut.starts[k]))
        out.levels.push(present(cut.levels[k]))
        out.ids.push(cut.ids[k] ?? null)
        out.full.push(present(cut.full[k]))
        if (same && (cut.ids[k] !== base.ids[i + k] || cut.levels[k] !== base.levels[i + k] || cut.full[k] !== base.full[i + k])) same = false
      }
      i += size
      delta += cut.text.length - (end - start)
      p++
    }
    return new HeadingCut(text, base.node, out, same ? base.byBlock : undefined)
  }

  /**
   * `text` as the writer wrote it, its level-1 headings under `node`: the
   * Library for a Library month, which has no top; for any other file, the
   * node whose drawer its top holds, unless named. `headings`, when given,
   * are the text's, and it isn't scanned. `byBlock`, when given, is the
   * block index of those headings, and isn't built (`spliced`).
   */
  constructor(
    readonly text: string,
    node: string | null = null,
    headings: Headings = scanHeadings(text),
    byBlock?: Map<string, number | number[]>,
  ) {
    const { starts, levels, ids, full } = headings
    this.starts = starts
    this.levels = levels
    this.ids = ids
    this.full = full
    const count = starts.length
    this.ends = new Array<number>(count)
    this.ups = new Array<number>(count)
    const index = byBlock === undefined
    this.byBlock = byBlock ?? new Map<string, number | number[]>()
    const open: number[] = []
    for (let i = 0; i < count; i++) {
      while (open.length > 0 && present(levels[present(open[open.length - 1])]) >= present(levels[i])) this.ends[present(open.pop())] = present(starts[i])
      this.ups[i] = open.length === 0 ? -1 : present(open[open.length - 1])
      open.push(i)
      if (!index) continue
      const id = ids[i]
      if (id !== null && id !== undefined) this.indexBlock(id, i)
    }
    for (const i of open) this.ends[i] = text.length
    this.top = fileTopNode(text.slice(0, count === 0 ? text.length : starts[0]))
    this.node = node ?? this.top
    this.dropped = new Uint8Array(count)
  }

  /** Notes heading `i` as one of `id`'s: the index holds a number for one heading and a list for several. */
  private indexBlock(id: string, i: number): void {
    const known = this.byBlock.get(id)
    if (known === undefined) this.byBlock.set(id, i)
    else if (typeof known === 'number') this.byBlock.set(id, [known, i])
    else known.push(i)
  }

  /** How many headings the text holds. */
  get headings(): number {
    return this.starts.length
  }

  /** The blocks of its level-1 headings, in order; null when one has none. */
  topLevel(): string[] | null {
    const out: string[] = []
    for (let i = 0; i < this.ids.length; i++) {
      if (this.ups[i] !== -1) continue
      const id = this.ids[i]
      if (id === null || id === undefined) return null
      out.push(id)
    }
    return out
  }

  /** Whether a heading of the text is `id`'s, in full or as a placement line. */
  has(id: string): boolean {
    return this.byBlock.has(id)
  }

  /** The blocks the text's headings key. */
  blocks(): IterableIterator<string> {
    return this.byBlock.keys()
  }

  /** Heading `i`'s block; null for one the cut can't key. */
  idAt(i: number): string | null {
    return this.ids[i] ?? null
  }

  /** Where heading `i`'s subtree starts and ends in the text. */
  range(i: number): readonly [start: number, end: number] {
    return [present(this.starts[i]), present(this.ends[i])]
  }

  /** The headings of `i`'s subtree, itself included. */
  subtreeSize(i: number): number {
    const end = present(this.ends[i])
    let k = i + 1
    while (k < this.starts.length && present(this.starts[k]) < end) k++
    return k - i
  }

  /** The level-1 headings whose subtrees hold a heading of `id`, each once, in the text's order; none when the text holds no heading of it. */
  topsOf(id: string): number[] {
    const at = this.byBlock.get(id)
    if (at === undefined) return []
    const tops = new Set<number>()
    for (const start of typeof at === 'number' ? [at] : at) {
      let i = start
      while (this.ups[i] !== -1) i = present(this.ups[i])
      tops.add(i)
    }
    return [...tops].sort((a, b) => a - b)
  }

  /** The one level-1 heading of `id`; -1 with none, or with two or more. */
  topIndex(id: string): number {
    return this.only(id, i => this.ups[i] === -1)
  }

  /** The one heading of `id` that `test` takes; -1 with none, or with two or more. */
  private only(id: string, test: (i: number) => boolean): number {
    const at = this.byBlock.get(id)
    if (at === undefined) return -1
    let found = -1
    for (const i of typeof at === 'number' ? [at] : at) {
      if (!test(i)) continue
      if (found !== -1) return -1
      found = i
    }
    return found
  }

  /** Drop heading `i` and every heading of its subtree: none of them stands. */
  dropSubtree(i: number): void {
    this.dropped.fill(1, i, i + this.subtreeSize(i))
  }

  /**
   * Whether the text writes `id` in full: a heading with its drawer, where a
   * placement line writes its link, or the node whose drawer the file's top holds.
   */
  carries(id: string): boolean {
    if (id === this.top) return true
    const at = this.byBlock.get(id)
    if (at === undefined) return false
    return typeof at === 'number' ? present(this.full[at]) : at.some(i => this.full[i])
  }

  /**
   * `carries`, from the headings outside the level-1 subtrees `replaced`
   * names alone (E107): a month held with pages rendered since stands for
   * them, and asks each page's cut about its own.
   */
  carriesBeside(id: string, replaced: (top: number) => boolean): boolean {
    if (id === this.top) return true
    const at = this.byBlock.get(id)
    if (at === undefined) return false
    for (const i of typeof at === 'number' ? [at] : at) {
      if (this.full[i] !== true) continue
      let top = i
      for (let up = this.ups[top] ?? -1; up !== -1; up = this.ups[top] ?? -1) top = up
      if (!replaced(top)) return true
    }
    return false
  }

  /**
   * Drop every subtree of `id`, and every subtree holding one: the headings
   * above it, whose text holds its. The walk renders them again from the
   * index and takes what lies under them that stands.
   */
  drop(id: string): void {
    const at = this.byBlock.get(id)
    if (at === undefined) return
    for (const start of typeof at === 'number' ? [at] : at) {
      for (let i = start; i !== -1 && this.dropped[i] === 0; i = present(this.ups[i])) this.dropped[i] = 1
    }
  }

  /** Drop every subtree: the file renders whole. */
  dropAll(): void {
    this.dropped.fill(1)
  }

  /** Whether the subtree of `blockId` under `parentId` stands. */
  holds(blockId: string, parentId: string): boolean {
    return this.find(blockId, parentId) !== -1
  }

  get(blockId: string, parentId: string, level: number): string | undefined {
    const i = this.find(blockId, parentId)
    if (i === -1) return undefined
    return restar(this.text.slice(this.starts[i], this.ends[i]), level - present(this.levels[i]))
  }

  /**
   * The headings of the subtree of `blockId` under `parentId` added to
   * `into`, as a render wrote it whole at `start` with its first heading at
   * `level`: each moved as `restar` moves it. False when it doesn't stand.
   */
  copyInto(into: Headings, blockId: string, parentId: string, start: number, level: number): boolean {
    const i = this.find(blockId, parentId)
    if (i === -1) return false
    this.pushRange(into, i, i + this.subtreeSize(i), start, level)
    return true
  }

  /** Headings `from` up to `to` added to `into`, as a render wrote them whole at `start` with the first at `level`: each moved as `restar` moves it. */
  private pushRange(into: Headings, from: number, to: number, start: number, level: number): void {
    const delta = level - present(this.levels[from])
    const first = present(this.starts[from])
    for (let k = from; k < to; k++) {
      into.starts.push(start + (present(this.starts[k]) - first) + delta * (k - from))
      into.levels.push(present(this.levels[k]) + delta)
      into.ids.push(this.ids[k] ?? null)
      into.full.push(present(this.full[k]))
    }
  }

  /** Whether heading `i` stands: no write dropped its subtree. */
  standing(i: number): boolean {
    return this.dropped[i] === 0
  }

  /**
   * The headings of `parentId`'s rows, in order (#1977), its level (0 for the
   * file's node) and the heading past its subtree; null when the text doesn't
   * write it once in full, or holds under it a heading that is no row. A
   * Properties outline first, which keys no block, is passed with its subtree.
   */
  rowsUnder(parentId: string): { level: number; rows: number[]; end: number } | null {
    let level = 0
    let first = 0
    let end = this.starts.length
    if (parentId !== this.node) {
      const p = this.only(parentId, i => this.full[i] === true)
      if (p === -1) return null
      level = present(this.levels[p])
      first = p + 1
      end = p + this.subtreeSize(p)
    }
    const rows = this.childrenOf(first, end, level)
    return rows === null ? null : { level, rows, end }
  }

  /** The rows from heading `first` to `end`, each at `level + 1`, a Properties outline first passed; null with a heading that is no row. */
  private childrenOf(first: number, end: number, level: number): number[] | null {
    const rows: number[] = []
    for (let i = first; i < end; ) {
      if (this.levels[i] !== level + 1) return null
      const close = present(this.ends[i])
      if (this.ids[i] === null || this.ids[i] === undefined) {
        if (i !== first || this.full[i] !== true) return null
      } else {
        rows.push(i)
      }
      i++
      while (i < end && present(this.starts[i]) < close) i++
    }
    return rows
  }

  /** The one heading of `blockId` whose parent is `parentId`, standing or dropped; -1 with none, or with two. */
  rowOf(blockId: string, parentId: string): number {
    return this.only(blockId, i => this.parentOf(i) === parentId)
  }


  /** The run of sibling subtrees from heading `from` up to heading `to` (the count of headings for the text's end). */
  runOf(from: number, to: number): HeldRun {
    const text = this.text
    const starts = this.starts
    const first = present(starts[from])
    const last = to < starts.length ? present(starts[to]) : text.length
    const top = present(this.levels[from])
    return { from, to, text: (level) => restar(text.slice(first, last), level - top) }
  }

  /** `copyInto` over a run: its headings added to `into`, as a render wrote it whole at `start` with its first heading at `level`. */
  copyRange(into: Headings, run: HeldRun, start: number, level: number): boolean {
    this.pushRange(into, run.from, run.to, start, level)
    return true
  }

  /** The one standing heading of `blockId` under `parentId`; -1 with none, or with two. */
  private find(blockId: string, parentId: string): number {
    const at = this.byBlock.get(blockId)
    if (at === undefined) return -1
    if (typeof at === 'number') return this.dropped[at] === 0 && this.parentOf(at) === parentId ? at : -1
    let found = -1
    for (const i of at) {
      if (this.dropped[i] !== 0 || this.parentOf(i) !== parentId) continue
      if (found !== -1) return -1
      found = i
    }
    return found
  }

  private parentOf(i: number): string | null {
    const up = present(this.ups[i])
    return up === -1 ? this.node : (this.ids[up] ?? null)
  }
}

/**
 * Several cuts a render takes subtrees from, as one (E107,
 * docs/plans/e107-catch-up-memory.md): a Library month's text and the pages
 * rendered since beside it. `of` names the cut that holds the subtree of a
 * block under a parent, or null; the walk asks the same, so a render takes
 * a subtree from the cut the walk found it in, whichever page it lies in.
 */
export class CutSet implements SubtreeCache, CutSource {
  constructor(private readonly of: (blockId: string, parentId: string) => HeadingCut | null) {}

  holds(blockId: string, parentId: string): boolean {
    return this.of(blockId, parentId) !== null
  }

  get(blockId: string, parentId: string, level: number): string | undefined {
    return this.of(blockId, parentId)?.get(blockId, parentId, level)
  }

  copyInto(into: Headings, blockId: string, parentId: string, start: number, level: number): boolean {
    return this.of(blockId, parentId)?.copyInto(into, blockId, parentId, start, level) ?? false
  }
}
