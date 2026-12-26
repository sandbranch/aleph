// The kept graph's ids and labels, read by slot as the Graph needs them
// (EA14d, part 3, docs/plans/ea14-the-graph-at-a-million.md): the labels a
// placement can show, the node under the pointer, the one clicked. The open
// reads none: at 100,000 nodes reading every one took 288 ms, and a window
// holding a million would keep some 200 MB of them. How they are read, kept
// and forgotten is `SlotReads`: a change set that names a slot's label, or
// gives the slot to another node, forgets it.
//
// A label is shown as its node shows it (`shown`, backlog #1641): a formula
// in the node's sentence as its value. When what those show changes
// (`relabel`), their slots are told as a forget tells them, and measured
// again from the label held.

import type { GraphNames as NamesAnswer } from '@aleph/shared'
import { SlotReads } from './slot-reads.js'

const PER_CALL = 5_000

interface Name {
  id: string
  label: string
}

export class GraphNames extends SlotReads<Name> {
  /** The held slots whose label holds a formula in a sentence. */
  private readonly sentences = new Set<number>()

  constructor(
    read: (slots: number[]) => Promise<NamesAnswer>,
    most = 50_000,
    private readonly shown: (id: string, label: string) => string = (_id, label) => label,
  ) {
    super(
      (slots) =>
        read(slots).then((answer) =>
          slots.map((_, i) => {
            const id = answer.ids[i] ?? null
            return id === null ? null : { id, label: answer.labels[i] ?? '' }
          }),
        ),
      PER_CALL,
      most,
    )
  }

  id(slot: number): string | undefined {
    return this.held.get(slot)?.id
  }

  label(slot: number): string | undefined {
    const name = this.held.get(slot)
    return name === undefined ? undefined : this.shown(name.id, name.label)
  }

  protected override land(slot: number, name: Name): void {
    super.land(slot, name)
    if (name.label.includes('{=')) this.sentences.add(slot)
    else this.sentences.delete(slot)
  }

  /** What the labels holding a formula show may have changed: their slots are told, to be measured again. */
  relabel(): void {
    this.tell([...this.sentences].filter((slot) => this.held.has(slot)))
  }
}
