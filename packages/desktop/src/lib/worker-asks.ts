// A worker the window asks things of (`card-thumbs.ts`, `link-pictures.ts`):
// started at the first ask, each ask numbered so its answer finds it, and
// stopped once nothing has been asked of it for a while, its memory with it.
// The caller makes the worker, so the bundler still sees each worker's file
// where it is named.

/** An answer from the worker, carrying the number of the ask it answers. */
interface Numbered {
  seq: number
}

/**
 * Asks of the worker `make` starts, each answered with its answer, or null
 * where the window has no workers. The worker stops `idleMs` after its last
 * answer when nothing waits on it, and starts again at the next ask.
 */
export function workerAsks<Answer extends Numbered>(make: () => Worker, idleMs: number): (ask: object, transfer?: Transferable[]) => Promise<Answer | null> {
  let worker: Worker | null = null
  let seq = 0
  const waiting = new Map<number, (answer: Answer) => void>()
  let idle: ReturnType<typeof setTimeout> | null = null

  const stopWhenIdle = (): void => {
    if (idle !== null) clearTimeout(idle)
    idle = setTimeout(() => {
      idle = null
      if (waiting.size > 0) return
      worker?.terminate()
      worker = null
    }, idleMs)
  }

  const started = (): Worker | null => {
    if (worker !== null) return worker
    if (typeof Worker === 'undefined') return null
    const made = make()
    made.onmessage = (event: MessageEvent<Answer>) => {
      const reply = waiting.get(event.data.seq)
      waiting.delete(event.data.seq)
      if (waiting.size === 0) stopWhenIdle()
      reply?.(event.data)
    }
    worker = made
    return made
  }

  return (ask, transfer = []) => {
    const thread = started()
    if (thread === null) return Promise.resolve(null)
    const at = ++seq
    return new Promise((resolve) => {
      waiting.set(at, resolve)
      thread.postMessage({ ...ask, seq: at }, { transfer })
    })
  }
}
