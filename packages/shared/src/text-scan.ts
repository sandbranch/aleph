// The places a text's readers look ahead to, so that reading a row takes time
// in proportion to its length (#2022). An opener that never closes sends a
// reader to the end of the text, and the next opener used to send it again: a
// long run of them cost its square. A `LinkScan` answers those questions for
// one text. It asks the text itself, which costs a row with its few links
// nothing more, until those questions have read the text over twice; from then
// on each answer comes from one reading of it, kept.

import { closingOfLabel, labelClosers } from './org-label.js'
import { present } from './present'

/** The index in the sorted `places` of the first at or after `from`; their number when none is. */
export function firstFrom(places: readonly number[], from: number): number {
  let low = 0
  let high = places.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (present(places[mid]) < from) low = mid + 1
    else high = mid
  }
  return low
}

/** What a link's readers look ahead to in one text, each an index in it, or -1. A reader asking at many places holds one and hands it on. */
export class LinkScan {
  /** How many characters the questions put to the text itself have read. */
  private read = 0
  private readonly places = new Map<string, number[]>()
  private closes: ((from: number) => number) | null = null

  constructor(private readonly text: string) {}

  /** The first `]` at or after `from`, which ends an id's or a file's address. */
  bracket(from: number): number {
    return this.next(']', from)
  }

  /** The first `]]` at or after `from`, which ends a web link's label. */
  labelEnd(from: number): number {
    return this.next(']]', from)
  }

  /** The first line break at or after `from`. */
  newline(from: number): number {
    return this.next('\n', from)
  }

  /** `closingOfLabel(text, from)`. */
  labelClose(from: number): number {
    if (this.asksTheText()) return this.counted(from, closingOfLabel(this.text, from))
    this.closes ??= labelClosers(this.text)
    return this.closes(from)
  }

  /** `text.indexOf(needle, from)`. */
  next(needle: string, from: number): number {
    if (this.asksTheText()) return this.counted(from, this.text.indexOf(needle, from))
    let places = this.places.get(needle)
    if (places === undefined) {
      places = []
      for (let i = this.text.indexOf(needle); i >= 0; i = this.text.indexOf(needle, i + 1)) places.push(i)
      this.places.set(needle, places)
    }
    return places[firstFrom(places, from)] ?? -1
  }

  private asksTheText(): boolean {
    return this.read <= 2 * this.text.length
  }

  /** `found`, with what finding it from `from` read added up: to the end, when nothing was found. */
  private counted(from: number, found: number): number {
    this.read += (found < 0 ? this.text.length : found) - from
    return found
  }
}
