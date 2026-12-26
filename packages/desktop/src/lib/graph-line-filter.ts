// Which lines the Graph's card leaves out (docs/plans/graph-line-names.md):
// a property unticked, and every one with Show properties off. A line a link in
// text joins too always shows (`lineHidden`). The lines hidden
// are read whole when the filter changes, off the main process's thread, and
// kept with the graph after that: a change set's lines are read again, by
// slot, and each hides or shows by the same rule. With nothing left out,
// nothing is read.

import { GRAPH_LINES_MOST, lineHidden, type GraphLineFilter, type GraphLinesWhole } from '@aleph/shared'
import type { GraphLines } from './graph-lines.js'

const NONE: ReadonlySet<number> = new Set()

export class LineFilter {
  private off: ReadonlySet<string> = new Set()
  private properties = true
  private held: ReadonlySet<number> = NONE
  /** Each whole read's number: only the last asked lands. */
  private asked = 0
  private reading = false
  /** The lines a change set named while a whole read was out: read after it lands. */
  private readonly meanwhile = new Set<number>()

  constructor(
    private readonly lines: GraphLines,
    private readonly whole: (filter: GraphLineFilter) => Promise<GraphLinesWhole>,
    /** Hears each new set of lines hidden. */
    private readonly hides: (hidden: ReadonlySet<number>) => void,
    /** Hears each whole read: the fields that draw a line, and those of the filter gone for good. */
    private readonly told: (answer: GraphLinesWhole) => void,
  ) {}

  private get active(): boolean {
    return this.off.size > 0 || !this.properties
  }

  /** Watches the graph's changes until the answer is called. */
  watch(): () => void {
    return this.lines.onChanged((slots) => {
      if (!this.active) return
      if (slots === null || slots.length > GRAPH_LINES_MOST) void this.read()
      else if (this.reading) for (const slot of slots) this.meanwhile.add(slot)
      else void this.again(slots)
    })
  }

  /** The fields unticked, and whether any field's lines show. */
  set(off: ReadonlySet<string>, properties: boolean): void {
    this.off = off
    this.properties = properties
    if (this.active) {
      void this.read()
      return
    }
    this.asked++
    this.reading = false
    this.land(NONE)
  }

  /** Every line read, by the filter as it stands: the lines hidden land, and the fields are answered, null when a later read took its place. */
  async read(): Promise<GraphLinesWhole | null> {
    const asked = ++this.asked
    this.reading = true
    this.meanwhile.clear()
    try {
      const answer = await this.whole({ fields: [...this.off], properties: this.properties })
      if (asked !== this.asked) return null
      this.reading = false
      this.land(answer.hidden.length === 0 ? NONE : new Set(answer.hidden))
      this.told(answer)
      if (this.meanwhile.size > 0) void this.again([...this.meanwhile])
      return answer
    } catch (err) {
      if (asked === this.asked) this.reading = false
      console.error('[graph] the lines could not be read:', err)
      return null
    }
  }

  /** The lines at the slots read again, each hidden or shown by what it is now. */
  private async again(slots: readonly number[]): Promise<void> {
    const asked = this.asked
    await this.lines.want(slots)
    if (asked !== this.asked) return
    const next = new Set(this.held)
    for (const slot of slots) {
      const line = this.lines.line(slot)
      const hidden =
        line !== undefined &&
        lineHidden(
          line.fields.map((f) => f.id),
          line.linked,
          this.off,
          this.properties,
        )
      if (hidden) next.add(slot)
      else next.delete(slot)
    }
    this.land(next)
  }

  private land(next: ReadonlySet<number>): void {
    if (next.size === this.held.size && [...next].every((slot) => this.held.has(slot))) return
    this.held = next
    this.hides(next)
  }
}
