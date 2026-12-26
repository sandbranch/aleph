// A slice of long work on the formulas' columns (`formula-kept.ts`,
// `formula-built-ins.ts`): pieces of work, one after another, until the next
// would take the slice past its time, then a turn for the event loop. A piece
// is a row of a computed column and a batch of the built-in one.

/** A slice yields to the event loop by the time it has run this long, ms. */
export const SLICE_MS = 8

/** What a slice keeps of its time for its own end (the landing, the next turn's scheduling) and a young-generation collection, ms (backlog #1292). */
export const SLICE_RESERVE_MS = 0.5

/** Whether another piece fits in the slice, asked before each (`Slice.fits`). */
export type Fits = () => boolean

/** The pieces 0 to `count - 1`, one after another while `fits` says yes: all of them with no `fits`. */
export function* whileFits(count: number, fits?: Fits): Generator<number> {
  for (let k = 0; k < count && (fits === undefined || fits()); k++) yield k
}

/** One slice's time, begun as it is made. */
export class Slice {
  private readonly start = performance.now()
  private last = this.start
  /** The longest piece so far; null before the first. */
  private longest: number | null = null
  /** Whether `fits` has said no: the slice is spent. */
  over = false

  /**
   * Whether another piece fits, asked before each. The first always does, so
   * a slice gets work done however slow; one after it does when a piece as
   * long as the longest so far would end by `SLICE_MS - SLICE_RESERVE_MS`
   * (backlog #1710, #1292): a check of the time alone let every slice run one
   * piece past its end.
   */
  fits(): boolean {
    const now = performance.now()
    const first = this.longest === null
    this.longest = first ? 0 : Math.max(this.longest ?? 0, now - this.last)
    this.last = now
    if (first || now - this.start + this.longest <= SLICE_MS - SLICE_RESERVE_MS) return true
    this.over = true
    return false
  }
}
