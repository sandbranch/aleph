// Where one reading of a row's markup (`org-inline.ts`) finds its markers:
// what may open at a place, and where a marker closes. The writer reads its
// own output with the same rules and puts a zero-width space wherever a span
// would open that it didn't mean. It keeps those places beside the text, so
// that one reading takes them all and the text is rebuilt once (#2024).

import { isPost, isPre, isSpace } from './org-code.js'
import { present } from './present'
import { firstFrom } from './text-scan.js'

export interface Atom {
  start: number
  end: number
  index: number
}

/** A span still being read: its marker, and the stretch it holds. */
export interface OpenSpan {
  mark: string
  from: number
  to: number
}

/** The markers that close by what follows them, which a space there changes. */
const CLOSING = ['~', '=', '*', '/', '_', '+', '==']

/**
 * Where `mark` closes, as far as a reading has asked: the first such place at
 * or after `from` (`at`, -1 for none), and those a space has made since, in
 * order.
 */
interface Found {
  from: number
  at: number
  made: number[]
}

/** The text of one reading, with its atoms and the places a space goes before. */
export class Places {
  private readonly starts: number[]
  private readonly lists = new Map<string, number[]>()
  private readonly found = new Map<string, Found>()
  private readonly failures = new Map<string, { opener: number; limit: number }>()
  private parts: Array<[number, number]> | null = null

  constructor(
    readonly s: string,
    private readonly atoms: readonly Atom[],
    private readonly from: number,
    private readonly to: number,
    /** The writer's; none in a plain reading, which puts no space in and so keeps no failure. */
    private readonly spaced?: ReadonlySet<number>,
  ) {
    // The atoms come in the text's order, so their starts are sorted.
    this.starts = atoms.map((a) => a.start)
  }

  /** Where the first atom at or after `i` starts. */
  nextAtom(i: number): number {
    return this.starts[firstFrom(this.starts, i)] ?? Infinity
  }

  /** Whether a space goes before the character at `i`. */
  spacedAt(i: number): boolean {
    return this.spaced?.has(i) === true
  }

  /** Whether what comes before `s[j]` is whitespace. */
  spaceBefore(j: number): boolean {
    return this.spacedAt(j) || isSpace(this.s[j - 1])
  }

  /** Whether what comes after `s[i]` is whitespace. */
  spaceAfter(i: number): boolean {
    return this.spacedAt(i + 1) || isSpace(this.s[i + 1])
  }

  /** Whether an opening marker may stand at `i`. */
  preAt(i: number): boolean {
    return this.spacedAt(i) || isPre(this.s[i - 1])
  }

  /** The first backtick at or after `from`, or -1. */
  backtick(from: number): number {
    const places = this.list('`')
    return places[firstFrom(places, from)] ?? -1
  }

  /**
   * The first place from `at` where `mark` closes, by Org's rule (after a
   * non-space and before what may follow a span), with its closing marker
   * inside `end`, or at `end` itself when that is an emphasis's `edge`; -1
   * when none. A reading asks from left to right.
   */
  close(mark: string, at: number, end: number, edge: boolean): number {
    const found = this.firstClose(mark, at)
    if (found >= 0 && found + mark.length <= end) return found
    // An emphasis's contents end as a line does, whatever follows them.
    const last = end - mark.length
    return edge && last >= at && this.stands(mark, last) && !this.spaceBefore(last) && !this.covered(mark, last) ? last : -1
  }

  /** Keep that `mark` opening at `opener` found no closer before `limit`. */
  failed(mark: string, opener: number, limit: number): void {
    if (this.spaced === undefined) return
    const held = this.failures.get(mark)
    if (held === undefined || limit > held.limit) this.failures.set(mark, { opener, limit })
  }

  /**
   * Take in the space now before `p`, inside the spans `open`. A marker just
   * before it may close now. Whether that changes what was read already, so
   * that the reading starts again.
   */
  take(p: number, open: readonly OpenSpan[]): boolean {
    // A span being read whose closing marker the space stands before, or inside.
    if (open.some((o) => o.mark !== '' && (p === o.to || (o.mark.length === 2 && p === o.to + 1)))) return true
    if (isPost(this.s[p])) return false
    return CLOSING.some((mark) => this.gained(mark, p - mark.length, open))
  }

  private gained(mark: string, g: number, open: readonly OpenSpan[]): boolean {
    if (!this.fits(mark, g)) return false
    const made = this.found.get(mark)?.made
    made?.splice(firstFrom(made, g), 0, g)
    const failure = this.failures.get(mark)
    if (failure !== undefined && failure.opener + 2 <= g && g < failure.limit) return true
    return open.some((o) => o.mark === mark && o.from < g && g < o.to)
  }

  private firstClose(mark: string, at: number): number {
    let held = this.found.get(mark)
    if (held === undefined || held.from > at) {
      held = { from: at, at: this.listedClose(mark, at), made: held?.made ?? [] }
      this.found.set(mark, held)
    } else if (held.at >= 0 && (held.at < at || !this.fits(mark, held.at))) {
      held.at = this.listedClose(mark, Math.max(at, held.at))
    }
    const made = this.madeClose(held.made, mark, at)
    return made >= 0 && (held.at < 0 || made < held.at) ? made : held.at
  }

  private listedClose(mark: string, at: number): number {
    const places = this.list(mark)
    let k = firstFrom(places, at)
    while (k < places.length && !this.fits(mark, present(places[k]))) k++
    return places[k] ?? -1
  }

  private madeClose(made: readonly number[], mark: string, at: number): number {
    let k = firstFrom(made, at)
    while (k < made.length && !this.fits(mark, present(made[k]))) k++
    return made[k] ?? -1
  }

  /** Whether the whole of `mark` stands at `j`, with no space inside it. */
  private stands(mark: string, j: number): boolean {
    return this.s.startsWith(mark, j) && (mark.length === 1 || !this.spacedAt(j + 1))
  }

  private fits(mark: string, j: number): boolean {
    const after = j + mark.length
    return this.stands(mark, j) && !this.spaceBefore(j) && (this.spacedAt(after) || isPost(this.s[after])) && !this.covered(mark, j)
  }

  /** Whether `mark` at `j` is inside an atom. Code, which ends before the next one, takes every place. */
  private covered(mark: string, j: number): boolean {
    if (mark === '~' || mark === '=') return false
    const atom = this.atoms[firstFrom(this.starts, j + 1) - 1]
    return atom !== undefined && j < atom.end
  }

  /**
   * The stretches of the reading a marker is looked up in: all but what the
   * links and formulas cover, which no reading enters. Each starts with a
   * bracket or a brace. Another atom, given by a caller of `readStyled`, can
   * start with a marker and be read into, so it stays.
   */
  private between(): Array<[number, number]> {
    const parts: Array<[number, number]> = []
    let at = this.from
    for (let k = firstFrom(this.starts, this.from); k < this.atoms.length; k++) {
      const atom = present(this.atoms[k])
      if (atom.start >= this.to) break
      if (this.s[atom.start] !== '[' && this.s[atom.start] !== '{') continue
      parts.push([at, atom.start])
      at = atom.end
    }
    parts.push([at, this.to])
    return parts
  }

  /** Where `mark` stands in the reading, listed at its first opener. */
  private list(mark: string): number[] {
    let places = this.lists.get(mark)
    if (places === undefined) {
      places = []
      this.parts ??= this.between()
      for (const [from, to] of this.parts) {
        const part = this.s.slice(from, to)
        for (let j = part.indexOf(mark); j >= 0; j = part.indexOf(mark, j + 1)) places.push(from + j)
      }
      // Only those that close as the text stands are kept: what a space makes close later is `made`.
      if (mark !== '`') places = places.filter((j) => this.fits(mark, j))
      this.lists.set(mark, places)
    }
    return places
  }
}
