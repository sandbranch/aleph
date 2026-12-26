// What the Graph reads of the kept graph by slot, as it needs it: its nodes'
// ids and labels (`graph-names.ts`), its lines' fields (`graph-lines.ts`).
//
// What a window asks in one tick goes as one read, cut into calls of
// `perCall` slots so the main process answers other calls between them. A
// change set that names a slot forgets it (`forget`), and a read already out
// for it is read again. It keeps the last `most` slots read or used, the
// oldest let go first.

interface Batch {
  slots: Set<number>
  done: Promise<void>
}

export class SlotReads<T> {
  /** Each slot's answer, oldest used first. */
  protected readonly held = new Map<number, T>()
  /** Slots the main process holds nothing at: the copy hasn't heard yet. */
  private readonly missing = new Set<number>()
  /** Each slot's forgets: a read that went out before the last one is read again. */
  private readonly epoch = new Map<number, number>()
  private readonly listeners = new Set<(slots: readonly number[]) => void>()
  /** The slots asked this tick, read at its end. */
  private batch: Batch | null = null
  /** The read each slot out waits on. */
  private readonly out = new Map<number, Promise<void>>()

  /** `read` answers each slot asked in its order, null for one that holds nothing. */
  constructor(
    private readonly read: (slots: number[]) => Promise<Array<T | null>>,
    private readonly perCall: number,
    private readonly most: number,
  ) {}

  /** Whether a read found nothing at the slot: the copy is behind, and its next part forgets it. */
  isMissing(slot: number): boolean {
    return this.missing.has(slot)
  }

  /** The slots used again, so they're the last let go. */
  touch(slots: Iterable<number>): void {
    for (const slot of slots) {
      const answer = this.held.get(slot)
      if (answer === undefined) continue
      this.held.delete(slot)
      this.held.set(slot, answer)
    }
  }

  /** Reads the slots not held; settles once each is held, or found missing. */
  want(slots: Iterable<number>): Promise<void> {
    const waits = new Set<Promise<void>>()
    for (const slot of slots) {
      if (this.held.has(slot) || this.missing.has(slot)) continue
      let out = this.out.get(slot)
      if (out === undefined) {
        const batch = this.batch ?? this.startBatch()
        batch.slots.add(slot)
        out = batch.done
        this.out.set(slot, out)
      }
      waits.add(out)
    }
    if (waits.size === 0) return Promise.resolve()
    if (waits.size === 1) {
      const [only] = waits
      if (only !== undefined) return only
    }
    return Promise.all(waits).then(() => undefined)
  }

  private startBatch(): Batch {
    const batch: Batch = { slots: new Set(), done: Promise.resolve() }
    batch.done = Promise.resolve().then(() => this.send(batch))
    this.batch = batch
    return batch
  }

  /** A slot's answer, held. */
  protected land(slot: number, answer: T): void {
    this.held.set(slot, answer)
  }

  /** A tick's slots, read in calls of `perCall`, and again any forgotten meanwhile. */
  private async send(batch: Batch): Promise<void> {
    if (this.batch === batch) this.batch = null
    try {
      let slots = [...batch.slots]
      while (slots.length > 0) {
        const at = new Map(slots.map((slot) => [slot, this.epoch.get(slot) ?? 0]))
        const calls: number[][] = []
        for (let i = 0; i < slots.length; i += this.perCall) calls.push(slots.slice(i, i + this.perCall))
        const again: number[] = []
        const answers = await Promise.all(calls.map((call) => this.read(call)))
        calls.forEach((call, c) => {
          call.forEach((slot, i) => {
            const answer = answers[c]?.[i] ?? null
            if ((this.epoch.get(slot) ?? 0) !== at.get(slot)) again.push(slot)
            else if (answer === null) this.missing.add(slot)
            else this.land(slot, answer)
          })
        })
        slots = again
      }
    } finally {
      for (const slot of batch.slots) if (this.out.get(slot) === batch.done) this.out.delete(slot)
      this.trim(batch.slots)
    }
  }

  /**
   * The oldest let go past `most`, never one just read: a read larger than
   * `most` keeps all of it, so its asker finds what it asked.
   */
  private trim(read: ReadonlySet<number>): void {
    let over = this.held.size - this.most
    if (over <= 0) return
    for (const slot of [...this.held.keys()]) {
      if (over <= 0) break
      if (read.has(slot)) continue
      this.held.delete(slot)
      over--
    }
  }

  /** Every slot held, found missing, or out. */
  protected *known(): Iterable<number> {
    yield* this.held.keys()
    yield* this.missing
    yield* this.out.keys()
  }

  /** Slots that may read otherwise: read again when next wanted. */
  forget(slots: Iterable<number>): void {
    const gone: number[] = []
    for (const slot of slots) {
      this.epoch.set(slot, (this.epoch.get(slot) ?? 0) + 1)
      const had = this.held.delete(slot)
      if (this.missing.delete(slot) || had) gone.push(slot)
    }
    this.tell(gone)
  }

  /** Every slot forgotten: the graph opened whole, its slots maybe others'. */
  forgetAll(): void {
    this.forget(new Set(this.known()))
  }

  protected tell(slots: readonly number[]): void {
    if (slots.length > 0) for (const listener of this.listeners) listener(slots)
  }

  /** Hears the held slots forgotten. */
  onForget(listener: (slots: readonly number[]) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
