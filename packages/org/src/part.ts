// A changed file read in part (EA15b part 4, docs/plans/ea15-the-budgets.md).
//
// A reload compares the text Aleph last wrote to a file with the text it
// finds there. Both are cut by heading (`scanHeadings`, the writer's cut) and
// walked together from the file's top: a heading that both hold under the
// same parent, with the same text below it, is left out of both, with
// everything under it. What stays is each heading on the way to something
// that differs, and under a heading whose children are no longer the same
// blocks in the same order, every child, by its own lines at least. The two
// shorter texts load as the whole ones do, heading for heading (the parser
// reads a heading from its own lines alone), so the reload reads them with
// the load's walks and writes what differs.
//
// A heading kept with children left out is `ajar`: the reload holds each to
// be one heading under one parent in both texts, and writes no list of
// theirs; where that fails it reads the file whole.
//
// With `window` (EA15b part 4c), a list whose children differ leaves out the
// alike children at its start and its end, but for the one nearest what
// differs on each side: its parent is `windowed`, and the list is written
// between those two neighbours. With `keep`, every heading of an id asked
// for is kept by its own lines with each heading above it, and one that
// falls in a window's left-out run widens the window to reach it. A file
// that didn't change, read for the headings asked of it, is cut once: its
// two parts are one.
//
// With `open` (EA15b part 4d), a heading asked for comes with its rows:
// every child of it stays, by its own lines at least, so its list is there
// in full, and it is neither ajar nor windowed.
//
// With `topSpans` (EA15b part 4d), the file's top list is part of a list
// that spans files (a Library month's pages): a heading kept in its
// window's left-out run stays alone, the window as it was, since such a
// list is written between two neighbours whatever the files hold between
// them.

import { fileTopNode, scanHeadings, type Headings } from './cut.js'
import { parse, propertiesHeadingAsWritten } from './parse.js'
import { isPropertiesNode } from './properties-outline.js'
import { present } from '@aleph/shared'

export interface PartRead {
  /** The text Aleph last wrote, and the text found, each cut down to what differs between them. */
  before: string
  after: string
  /** The headings kept with children left out, by block. */
  ajar: string[]
  /** The node the file's top names (`fileTopNode`), null with none, and whether the top's own headings are left out where alike. */
  top: string | null
  topAjar: boolean
  /** How many headings each text holds, and how many its part keeps. */
  headings: { before: number; after: number }
  kept: { before: number; after: number }
  /** The headings whose list is read by its window, by block, and whether the file's top list is: none unless `window` is asked for. */
  windowed: string[]
  topWindowed: boolean
}

export interface PartOptions {
  /** Read a list that differs by its window: its alike start and end left out, but for a neighbour on each side. */
  window?: boolean
  /** The ids to keep: each heading of one by its own lines, with the headings above it. */
  keep?: ReadonlySet<string>
  /** The ids to keep with their rows: each heading of one as `keep` keeps it, and every child of it by its own lines at least, so its list is there in full. The node the file's top names opens the file's top list. */
  open?: ReadonlySet<string>
  /** The file's top list is part of one that spans files (a Library month's pages): a heading kept in its window's left-out run stays alone, and the window as it was. */
  topSpans?: boolean
}

interface Cut {
  text: string
  h: Headings
  /** Where each heading's subtree ends, and the first heading at or after it. */
  ends: number[]
  next: number[]
  /** Each heading's children, and the file's top-level headings. */
  kids: number[][]
  top: number[]
  /** Each heading's Properties outlines, by where their lines stand: its own lines, wherever they are. */
  outlines: Map<number, Array<[number, number]>>
  /** The headings whose Properties outline holds a heading asked for: a value written in full, or a row under one. */
  asked: number[]
}

/**
 * The headings of `h` a load reads as Properties nodes (docs/plans/fields-as-rows.md),
 * by index. The parser reads a heading from its own lines alone, and a drawer
 * opens anywhere among them, so each heading whose lines hold a `:KIND:` key
 * is read by the parser itself, and none other can be one (backlog #1654: a
 * drawer that opens below a line typed outside, or below a `:END:` moved
 * there, is the load's outline still). One written as Aleph writes it is
 * known by its drawer alone (`propertiesHeadingAsWritten`, backlog #1974).
 */
function propertiesNodes(text: string, h: Headings): Set<number> {
  const found = new Set<number>()
  const n = h.starts.length
  if (n === 0) return found
  let k = 0
  let at = text.indexOf(KIND_KEY, present(h.starts[0]))
  while (at !== -1) {
    while (k + 1 < n && present(h.starts[k + 1]) <= at) k++
    const end = k + 1 < n ? present(h.starts[k + 1]) : text.length
    const own = text.slice(h.starts[k], end)
    // The shape Aleph writes is known by its drawer; any other the parser reads (backlog #1974).
    const known = propertiesHeadingAsWritten(own)
    const read = known === null ? parse(own, 'UTC')[0] : undefined
    if (known === true || (read !== undefined && isPropertiesNode(read))) found.add(k)
    at = text.indexOf(KIND_KEY, end)
  }
  return found
}

const KIND_KEY = ':KIND:'

/** Where each heading's subtree ends among all the headings, a Properties outline included: one after a child ends that child's subtree. */
function subtreeEnds(h: Headings, textLength: number): number[] {
  const n = h.starts.length
  const endOf = new Array<number>(n).fill(textLength)
  const open: number[] = []
  for (let k = 0; k < n; k++) {
    while (open.length > 0 && present(h.levels[present(open[open.length - 1])]) >= present(h.levels[k])) endOf[present(open.pop())] = present(h.starts[k])
    open.push(k)
  }
  return endOf
}

/** Past the outline heading at `i` and what is under it; `named` when a heading of it holds an id in `keep`. */
function skipOutline(h: Headings, from: number, level: number, keep: ReadonlySet<string> | null): { next: number; named: boolean } {
  const n = h.starts.length
  let i = from + 1
  let named = false
  while (i < n && present(h.levels[i]) > level) {
    const id = h.ids[i]
    if (keep !== null && !named && typeof id === 'string' && keep.has(id)) named = true
    i++
  }
  return { next: i, named }
}

function noteOutline(outlines: Map<number, Array<[number, number]>>, holder: number, from: number, to: number): void {
  const list = outlines.get(holder)
  if (list === undefined) outlines.set(holder, [[from, to]])
  else list.push([from, to])
}

/** The heading a Properties outline of `level` belongs to, the nearest above it at a lower level, as a load folds it; -1 with none. */
function holderOf(out: Headings, level: number): number {
  let holder = out.levels.length - 1
  while (holder >= 0 && present(out.levels[holder]) >= level) holder--
  return holder
}

/**
 * The headings of `text` with each Properties outline left out, its lines
 * its holder's own wherever they stand (`outlines`, by the holder's index):
 * a value is read with its holder's other values, and a part never holds
 * some of a node's values (docs/plans/fields-as-rows.md). One with no
 * heading above it stays a heading. A heading of an outline whose id is in
 * `keep` is its holder's to keep (`asked`).
 */
function headingsOf(
  text: string,
  keep: ReadonlySet<string> | null,
): { h: Headings; outlines: Map<number, Array<[number, number]>>; ends: number[] | null; asked: number[] } {
  const h = scanHeadings(text)
  const outlines = new Map<number, Array<[number, number]>>()
  const asked: number[] = []
  const n = h.starts.length
  const nodes = propertiesNodes(text, h)
  if (nodes.size === 0) return { h, outlines, ends: null, asked }
  const endOf = subtreeEnds(h, text.length)
  const ends: number[] = []
  const out: Headings = { starts: [], levels: [], ids: [], full: [] }
  let i = 0
  while (i < n) {
    const level = present(h.levels[i])
    const holder = nodes.has(i) ? holderOf(out, level) : -1
    if (holder >= 0) {
      const from = present(h.starts[i])
      const skipped = skipOutline(h, i, level, keep)
      i = skipped.next
      if (skipped.named && asked[asked.length - 1] !== holder) asked.push(holder)
      const to = i < n ? present(h.starts[i]) : text.length
      noteOutline(outlines, holder, from, to)
      continue
    }
    out.starts.push(present(h.starts[i]))
    ends.push(present(endOf[i]))
    out.levels.push(level)
    out.ids.push(h.ids[i] ?? null)
    out.full.push(present(h.full[i]))
    i++
  }
  return { h: out, outlines, ends, asked }
}

function cut(text: string, keep: ReadonlySet<string> | null): Cut {
  const { h, outlines, ends: subtreeEnds, asked } = headingsOf(text, keep)
  const n = h.starts.length
  const ends = new Array<number>(n)
  const next = new Array<number>(n)
  const kids: number[][] = new Array<number[]>(n)
  const top: number[] = []
  const open: number[] = []
  for (let i = 0; i < n; i++) {
    kids[i] = EMPTY
    while (open.length > 0 && present(h.levels[present(open[open.length - 1])]) >= present(h.levels[i])) {
      const j = present(open.pop())
      ends[j] = present(h.starts[i])
      next[j] = i
    }
    if (open.length === 0) top.push(i)
    else {
      const up = present(open[open.length - 1])
      if (kids[up] === EMPTY) kids[up] = [i]
      else present(kids[up]).push(i)
    }
    open.push(i)
  }
  for (const j of open) {
    ends[j] = text.length
    next[j] = n
  }
  // With Properties outlines left out, a subtree ends where the file's own
  // headings end it.
  if (subtreeEnds !== null) for (let j = 0; j < n; j++) ends[j] = present(subtreeEnds[j])
  return { text, h, ends, next, kids, top, outlines, asked }
}

const EMPTY: number[] = []
const SKIP = 0
const OWN = 1
const WHOLE = 2

/** The own lines of heading `i`, and its Properties outlines written after a child (its own lines too), onto `parts`. */
function pushOwn(c: Cut, i: number, parts: Array<[at: number, part: string]>): void {
  const { text, h, ends } = c
  const own = i + 1 < h.starts.length ? Math.min(present(h.starts[i + 1]), present(ends[i])) : present(ends[i])
  parts.push([present(h.starts[i]), text.slice(h.starts[i], own)])
  for (const [from, to] of c.outlines.get(i) ?? []) if (from >= own) parts.push([from, text.slice(from, to)])
}

/** `c` with the headings marked `SKIP` left out, each with what is under it; one marked `OWN` keeps its own lines. */
function emit(c: Cut, mark: Uint8Array): { text: string; kept: number } {
  const { text, h, ends, next } = c
  const n = h.starts.length
  // Each part kept, by where it stands in the text: a Properties outline
  // written after a child goes after that child, as written, so a child kept
  // whole that sits deeper than the outline reads as no value of it.
  const parts: Array<[at: number, part: string]> = [[0, text.slice(0, n === 0 ? text.length : h.starts[0])]]
  let kept = 0
  let i = 0
  while (i < n) {
    const m = mark[i]
    if (m === WHOLE) {
      parts.push([present(h.starts[i]), text.slice(h.starts[i], ends[i])])
      kept += present(next[i]) - i
      i = present(next[i])
    } else if (m === OWN) {
      pushOwn(c, i, parts)
      kept++
      i++
    } else i = present(next[i])
  }
  parts.sort((x, y) => x[0] - y[0])
  return { text: parts.map(p => p[1]).join(''), kept }
}

/** A list read by its window: each text's children, and how many of them both leave out at the start and at the end. */
interface Window {
  kb: number[]
  ka: number[]
  lo: number
  hi: number
  /** The file's top list. */
  top: boolean
}

/** The key a heading takes in its list: its block, in full or as a link line. Null with none. */
function key(c: Cut, i: number): string | null {
  const id = c.h.ids[i]
  return id === null || id === undefined ? null : (c.h.full[i] ? 'h' : 'l') + id
}

/** Where `list` holds each key: the heading's index, or -1 for a key it holds twice. */
function count(c: Cut, list: number[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const i of list) {
    const x = key(c, i)
    if (x !== null) out.set(x, out.has(x) ? -1 : i)
  }
  return out
}

/** Whether every heading of `list` has a key, and no two the same one. */
function keyedOnce(c: Cut, list: number[]): boolean {
  const seen = new Set<string>()
  for (const i of list) {
    const x = key(c, i)
    if (x === null || seen.has(x)) return false
    seen.add(x)
  }
  return true
}

/** Whether every heading of `list` names a block, and no two the same one, as a heading or as a link line. */
function placedOnce(c: Cut, list: number[]): boolean {
  const seen = new Set<string>()
  for (const i of list) {
    const id = c.h.ids[i]
    if (id === null || id === undefined || seen.has(id)) return false
    seen.add(id)
  }
  return true
}

/** The way up from `i` to a heading kept already, or to the top (-1), the headings passed on `chain`; the one it stops at. */
function climb(mark: Uint8Array, up: Int32Array, i: number, chain: number[]): number {
  chain.length = 0
  let j = i
  while (j !== -1 && mark[j] === SKIP) {
    chain.push(j)
    j = present(up[j])
  }
  return j
}

/** In a list where a key repeats or a child has none: each child not kept yet is kept by its own lines when it is the first of its key, else whole. */
function keepRepeated(c: Cut, mark: Uint8Array, list: number[], made: number[]): void {
  const keyed = count(c, list)
  for (const x of list) {
    if (mark[x] !== SKIP) continue
    const y = key(c, x)
    if (y !== null && c.h.full[x] && keyed.get(y) === x) {
      mark[x] = OWN
      made.push(x)
    } else mark[x] = WHOLE
  }
}

/**
 * Keeps every heading of `c` whose id is in `keep`, and each heading above
 * it, where the walk left it out: by its own lines, as the walk keeps a
 * heading both texts hold. What the walk never keeps so stays as the walk
 * keeps it: a link line whole, and in a list where a key repeats or a child
 * has none, every child, since a load reads such a list by all of it.
 * `plain` holds the lists known to key each child once, and `made` takes
 * each heading kept by its own lines.
 */
function keepAsked(c: Cut, mark: Uint8Array, keep: ReadonlySet<string>, plain: Set<number[]>, made: number[]): void {
  const n = c.h.starts.length
  const up = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) for (const k of present(c.kids[i])) up[k] = i
  const chain: number[] = []
  const reach = (i: number): void => {
    // The way up to a heading kept already, or to the top.
    const j = climb(mark, up, i, chain)
    // Under a heading kept whole, it is kept.
    if (j !== -1 && mark[j] === WHOLE) return
    for (let k = chain.length - 1; k >= 0; k--) {
      const at = present(chain[k])
      const list = up[at] === -1 ? c.top : present(c.kids[present(up[at])])
      if (plain.has(list) || keyedOnce(c, list)) {
        plain.add(list)
        if (c.h.full[at]) {
          mark[at] = OWN
          made.push(at)
        } else mark[at] = WHOLE
      } else keepRepeated(c, mark, list, made)
      if (mark[at] === WHOLE) return
    }
  }
  for (let i = 0; i < n; i++) {
    const id = c.h.ids[i]
    if (id !== null && id !== undefined && keep.has(id)) reach(i)
  }
  for (const i of c.asked) reach(i)
}

/** What `readInPart`'s walk, its keeps and its opens share: both cuts, their marks and what the read reports. */
interface Walk {
  readonly one: boolean
  readonly B: Cut
  readonly A: Cut
  readonly markB: Uint8Array
  readonly markA: Uint8Array
  readonly ajar: string[]
  topAjar: boolean
  readonly windowed: string[]
  topWindowed: boolean
  readonly windows: Window[]
  /** The lists the walk found to key each child once: one read alike, or by its window. */
  readonly plain: Set<number[]>
  readonly keep: ReadonlySet<string> | null
}

type Pending = Array<[kb: number[], ka: number[], parent: string | null]>

function sameSpan(w: Walk, b: number, a: number): boolean {
  const { B, A } = w
  if (w.one && b === a) return true
  const length = present(B.ends[b]) - present(B.h.starts[b])
  if (length !== present(A.ends[a]) - present(A.h.starts[a])) return false
  return B.text.slice(B.h.starts[b], B.ends[b]) === A.text.slice(A.h.starts[a], A.ends[a])
}

/** One child of each text, alike: one key, one level, the same text under it. */
function alikeAt(w: Walk, b: number, a: number): boolean {
  const { B, A } = w
  const id = B.h.ids[b]
  return id !== null && id !== undefined && id === A.h.ids[a] && B.h.full[b] === A.h.full[a] && B.h.levels[b] === A.h.levels[a] && sameSpan(w, b, a)
}

/** The same blocks in the same order, each keyed once. */
function listsAlike(w: Walk, kb: number[], ka: number[]): boolean {
  if (kb.length !== ka.length) return false
  const seen = new Set<string>()
  for (let k = 0; k < kb.length; k++) {
    const x = key(w.B, present(kb[k]))
    if (x === null || x !== key(w.A, present(ka[k])) || seen.has(x) || w.B.h.levels[present(kb[k])] !== w.A.h.levels[present(ka[k])]) return false
    seen.add(x)
  }
  return true
}

/** Two alike lists: only the children that differ stay. */
function markAlike(w: Walk, kb: number[], ka: number[], parent: string | null, walk: Pending): void {
  const { B, A, markB, markA } = w
  if (w.keep !== null) w.plain.add(kb).add(ka)
  if (parent !== null && kb.length > 0) w.ajar.push(parent)
  if (parent === null && kb.length > 0) w.topAjar = true
  for (let k = 0; k < kb.length; k++) {
    const b = present(kb[k])
    const a = present(ka[k])
    if (sameSpan(w, b, a)) continue
    if (!B.h.full[b]) {
      markB[b] = WHOLE
      markA[a] = WHOLE
      continue
    }
    markB[b] = OWN
    markA[a] = OWN
    walk.push([present(B.kids[b]), present(A.kids[a]), B.h.ids[b] ?? null])
  }
}

/**
 * The window: the alike children at the start and at the end are left
 * out, but for the nearest one on each side, the neighbours the list is
 * written between. None where a block is in the list twice, as a heading
 * or as a link line, or a child names none, in either text: a load keeps
 * a block's last place in a list, and a window could hold another.
 */
function windowLists(w: Walk, kb: number[], ka: number[], parent: string | null): [number[], number[]] {
  const most = Math.min(kb.length, ka.length)
  let p = 0
  while (p < most && alikeAt(w, present(kb[p]), present(ka[p]))) p++
  let q = 0
  while (q < most - p && alikeAt(w, present(kb[kb.length - 1 - q]), present(ka[ka.length - 1 - q]))) q++
  const lo = Math.max(0, p - 1)
  const hi = Math.max(0, q - 1)
  if (lo + hi === 0 || !placedOnce(w.B, kb) || !placedOnce(w.A, ka)) return [kb, ka]
  w.windows.push({ kb, ka, lo, hi, top: parent === null })
  if (w.keep !== null) w.plain.add(kb).add(ka)
  if (parent === null) w.topWindowed = true
  else w.windowed.push(parent)
  return [kb.slice(lo, kb.length - hi), ka.slice(lo, ka.length - hi)]
}

/** The child of the second text that pairs with `b` of the first: one both hold in full, once each, at one level; -1 when none. */
function pairOf(w: Walk, b: number, inB: Map<string, number>, inA: Map<string, number>): number {
  const x = key(w.B, b)
  const a = x !== null && w.B.h.full[b] && inB.get(x) === b ? (inA.get(x) ?? -1) : -1
  return a < 0 || w.B.h.levels[b] !== w.A.h.levels[a] ? -1 : a
}

/**
 * Every child stays: one both hold in full, once each, by its own lines, and
 * walked when what is under it differs; any other whole.
 */
function markPairs(w: Walk, kb: number[], ka: number[], walk: Pending): void {
  const { B, A, markB, markA } = w
  const inB = count(B, kb)
  const inA = count(A, ka)
  const paired = new Set<number>()
  for (const b of kb) {
    const a = pairOf(w, b, inB, inA)
    if (a < 0) {
      markB[b] = WHOLE
      continue
    }
    paired.add(a)
    markB[b] = OWN
    markA[a] = OWN
    if (sameSpan(w, b, a)) {
      const id = B.h.ids[b]
      if (typeof id === 'string' && present(B.kids[b]).length > 0) w.ajar.push(id)
    } else walk.push([present(B.kids[b]), present(A.kids[a]), B.h.ids[b] ?? null])
  }
  for (const a of ka) if (!paired.has(a)) markA[a] = WHOLE
}

/** The pairs still to walk: two headings of one block, or the two tops. */
function walkLists(w: Walk, opts: PartOptions): void {
  const walk: Pending = [[w.B.top, w.A.top, null]]
  while (walk.length > 0) {
    const [allB, allA, parent] = present(walk.pop())
    if (listsAlike(w, allB, allA)) {
      markAlike(w, allB, allA, parent, walk)
      continue
    }
    const [kb, ka] = opts.window === true ? windowLists(w, allB, allA, parent) : [allB, allA]
    markPairs(w, kb, ka, walk)
  }
}

function stay(c: Cut, mark: Uint8Array, made: number[], i: number): void {
  if (mark[i] !== SKIP) return
  if (c.h.full[i]) {
    mark[i] = OWN
    made.push(i)
  } else mark[i] = WHOLE
}

/**
 * A heading kept in a window's left-out run widens the window to it, in
 * both texts: the children between stay, each by its own lines, so the
 * window is one run and its neighbours are the list's.
 */
function widenWindows(w: Walk, madeB: number[], madeA: number[], opts: PartOptions): void {
  const { B, A, markB, markA } = w
  for (const { kb, ka, lo, hi, top } of w.windows) {
    // A top list that spans files: a heading kept in its left-out run stays alone.
    if (top && opts.topSpans === true) continue
    let k = 0
    while (k < lo && markB[present(kb[k])] === SKIP && markA[present(ka[k])] === SKIP) k++
    for (; k < lo; k++) {
      stay(B, markB, madeB, present(kb[k]))
      stay(A, markA, madeA, present(ka[k]))
    }
    let t = 0
    while (t < hi && markB[present(kb[kb.length - 1 - t])] === SKIP && markA[present(ka[ka.length - 1 - t])] === SKIP) t++
    for (; t < hi; t++) {
      stay(B, markB, madeB, present(kb[kb.length - 1 - t]))
      stay(A, markA, madeA, present(ka[ka.length - 1 - t]))
    }
  }
}

/** The headings of `keep` stay: a window widens to them, and each kept with a child left out is ajar, once. */
function keepHeadings(w: Walk, keep: ReadonlySet<string>, opts: PartOptions): void {
  const { B, A, markB, markA } = w
  const madeB: number[] = []
  const madeA: number[] = []
  keepAsked(B, markB, keep, w.plain, madeB)
  keepAsked(A, markA, keep, w.plain, madeA)
  widenWindows(w, madeB, madeA, opts)
  // Each heading kept so with a child left out is ajar, once. The top's
  // own are left out only where its list read alike, which the walk said,
  // or by its window.
  const named = new Set(w.ajar)
  for (const [c, mark, made] of [[B, markB, madeB], [A, markA, madeA]] as const) {
    for (const i of made) {
      const id = c.h.ids[i]
      if (typeof id !== 'string' || named.has(id) || !present(c.kids[i]).some(k => mark[k] === SKIP)) continue
      named.add(id)
      w.ajar.push(id)
    }
  }
}

/** Every child in `list` stays, by its own lines at least; a child kept so with children of its own left out is ajar. */
function openList(c: Cut, mark: Uint8Array, list: number[], named: Set<string>, ajar: string[]): void {
  for (const k of list) {
    if (mark[k] !== SKIP) continue
    if (!c.h.full[k]) {
      mark[k] = WHOLE
      continue
    }
    mark[k] = OWN
    const id = c.h.ids[k]
    if (id !== null && id !== undefined && present(c.kids[k]).length > 0 && !named.has(id)) {
      named.add(id)
      ajar.push(id)
    }
  }
}

/** `ids` without the ones in `drop`, in place. */
function dropIds(ids: string[], drop: ReadonlySet<string>): void {
  if (drop.size === 0) return
  for (let k = ids.length - 1; k >= 0; k--) if (drop.has(present(ids[k]))) ids.splice(k, 1)
}

/**
 * A heading asked for with its rows: every child of it stays, by its own
 * lines at least, in both texts, so its list is there in full. It is then
 * no heading held ajar, and its list no window.
 */
function openRows(w: Walk, open: ReadonlySet<string>, top: string | null): void {
  const full = new Set<string>()
  const named = new Set(w.ajar)
  const sides = w.one ? ([[w.B, w.markB]] as const) : ([[w.B, w.markB], [w.A, w.markA]] as const)
  let topFull = false
  for (const [c, mark] of sides) {
    if (top !== null && open.has(top)) {
      openList(c, mark, c.top, named, w.ajar)
      topFull = true
    }
    for (const id of openHeadings(w, c, mark, open, named)) full.add(id)
  }
  dropIds(w.ajar, full)
  dropIds(w.windowed, full)
  if (topFull) {
    w.topAjar = false
    w.topWindowed = false
  }
}

/** The list under each asked heading `c` holds in full stays; the ids of those headings come back. */
function openHeadings(w: Walk, c: Cut, mark: Uint8Array, open: ReadonlySet<string>, named: Set<string>): string[] {
  const done: string[] = []
  for (let i = 0; i < c.h.starts.length; i++) {
    const id = c.h.ids[i]
    if (id === null || id === undefined || !open.has(id) || !c.h.full[i] || mark[i] !== OWN) continue
    openList(c, mark, present(c.kids[i]), named, w.ajar)
    done.push(id)
  }
  return done
}

/**
 * `before` and `after`, one file as Aleph last wrote it and as found, each
 * cut down to the headings that differ between them and the ones above
 * those. With `opts.window`, a list that differs is read by its window; with
 * `opts.keep`, the headings of those ids are kept as well.
 */
export function readInPart(before: string, after: string, opts: PartOptions = {}): PartRead {
  const open = opts.open !== undefined && opts.open.size > 0 ? opts.open : null
  const asked = new Set([...(opts.keep ?? []), ...(opts.open ?? [])])
  const keep = asked.size > 0 ? asked : null
  // One text on both sides, an unchanged file read for the headings asked
  // of it: cut once and marked once. The walk marks the two sides alike
  // there, heading for heading, so one cut and one set of marks stand for
  // both.
  const one = before === after
  const B = cut(before, keep)
  const A = one ? B : cut(after, keep)
  const markB = new Uint8Array(B.h.starts.length)
  const w: Walk = {
    one, B, A, markB,
    markA: one ? markB : new Uint8Array(A.h.starts.length),
    ajar: [], topAjar: false, windowed: [], topWindowed: false, windows: [], plain: new Set(), keep,
  }
  walkLists(w, opts)
  if (keep !== null) keepHeadings(w, keep, opts)
  const top = fileTopNode(before.slice(0, B.h.starts.length === 0 ? before.length : B.h.starts[0]))
  if (open !== null) openRows(w, open, top)
  const b = emit(B, w.markB)
  const a = one ? b : emit(A, w.markA)
  return {
    before: b.text,
    after: a.text,
    ajar: w.ajar,
    top,
    topAjar: w.topAjar,
    headings: { before: B.h.starts.length, after: A.h.starts.length },
    kept: { before: b.kept, after: a.kept },
    windowed: w.windowed,
    topWindowed: w.topWindowed,
  }
}
