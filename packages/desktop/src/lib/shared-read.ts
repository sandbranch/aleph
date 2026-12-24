// A read the window shares while it waits for its answer (backlog #1637).
//
// A node on screen twice at once, such as a pin in the sidebar that is also a
// row of the page a launch reopens, mounts two rows that each read the same
// facts of it, and the second row mounts before the first row's reads are
// answered. A launch onto the Notebook asked the main process for each of
// those facts twice. Here the second ask joins the first one's read.
//
// Only a read in flight is shared. Calls reach the main process in the order
// they are made, and its answers come back in that order, so a change set for
// a write made after the read was sent lands after its answer and reads again
// what it changed. An answer kept beyond that would miss such a write. The
// caller names the read so that two asks join only when one answer serves
// both: the same node, at the same version of its topic, in the same version
// of history.

/** The reads in flight, by the names their callers give them. */
export type SharedReads<T> = Map<string, Promise<T>>

/** `read()`, or the read of the same `name` that is still waiting for its answer. */
export function sharedRead<T>(reads: SharedReads<T>, name: string, read: () => Promise<T>): Promise<T> {
  const running = reads.get(name)
  if (running !== undefined) return running
  const asked = read()
  reads.set(name, asked)
  const settled = () => {
    if (reads.get(name) === asked) reads.delete(name)
  }
  asked.then(settled, settled)
  return asked
}
