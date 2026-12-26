// Which formulas stand in a cycle (`formula-kept.ts`): the formulas, cells and
// computed columns being worked out, innermost last, and those worked out
// whose cycle is not all worked out yet.
//
// A formula that reads itself through any others shows `#REF!`, whichever of
// them the keeper reaches first (backlog #1707). Meeting one on the stack is
// not enough to say so: with Y reading Z, and Z reading Y and then X, a read
// of Y that starts at Z ends with Y worked out while Z is still going, and X,
// which reads Y, meets nothing on the stack though it stands on the way from Y
// to Z and back. So what is worked out inside a cycle stays open until the
// first formula of that cycle ends, and a read of an open one is a cycle too:
// Tarjan's strongly connected components, one push, one pop and a map entry
// for each formula in a cycle, nothing kept for any other.
//
// What a formula reads can depend on the errors it reads, and still the answer
// is one: a read gives `#REF!` when what is read reads back, which the reads
// already made prove, or a value that no later read changes.

/** One formula being worked out. */
interface Going {
  readonly id: string
  /** Its place in the order the formulas were begun. */
  readonly at: number
  /** The earliest begun that its reads reach. */
  reaches: number
  /** Whether one of its reads came back to it, or to one begun before it. */
  met: boolean
  /** How many were open as it was begun: those after them are its own. */
  readonly open: number
}

export class Cycles {
  private readonly stack: Going[] = []
  /** Each id on the stack, by the first place it was begun at: a column met again on its own way stands there twice. */
  private readonly going = new Map<string, number>()
  /** Worked out, in a cycle whose first formula is still going: each by its place. */
  private readonly open = new Map<string, number>()
  private readonly opened: string[] = []
  private begun = 0

  /** Whether `id` is being worked out. */
  has(id: string): boolean {
    return this.going.has(id)
  }

  /** `waiting`: what waits on `id`, put beneath it, as it stands there when `id` is worked out for it: `id` reading one of them is a cycle too. */
  push(id: string, waiting: readonly string[] = []): void {
    for (const reader of waiting) this.push(reader)
    const at = this.begun++
    if (!this.going.has(id)) this.going.set(id, at)
    this.stack.push({ id, at, reaches: at, met: false, open: this.opened.length })
  }

  /** The innermost worked out, and `waiting` beneath it let go, which were not being worked out: whether it stands in a cycle. */
  pop(waiting = 0): boolean {
    const done = this.stack.pop()
    if (done === undefined) return false
    if (this.going.get(done.id) === done.at) this.going.delete(done.id)
    if (done.reaches < done.at) {
      this.open.set(done.id, done.at)
      this.opened.push(done.id)
      this.reach(done.reaches)
    } else for (const id of this.opened.splice(done.open)) this.open.delete(id)
    for (let i = 0; i < waiting; i++) this.pop()
    if (this.stack.length === 0) this.begun = 0
    return done.met
  }

  /** The innermost read `id`, which is being worked out: a cycle from `id` on. */
  meet(id: string): void {
    this.reach(this.going.get(id))
  }

  /** The innermost read `id`, which is worked out: a cycle too, when `id` stands in one still going. */
  join(id: string): void {
    this.reach(this.open.get(id))
  }

  private reach(at: number | undefined): void {
    const top = this.stack.at(-1)
    if (top === undefined || at === undefined) return
    top.reaches = Math.min(top.reaches, at)
    top.met = true
  }

  clear(): void {
    this.stack.length = 0
    this.going.clear()
    this.open.clear()
    this.opened.length = 0
    this.begun = 0
  }
}
