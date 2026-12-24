// The main process's one supervisor of a request thread (CH3 step 3, group M,
// docs/plans/merge-duplicates.md). A worker is started at the first ask; each
// ask goes with the next id and is answered by the reply that carries it, as
// it comes; every ask still waiting is settled when the thread fails; and
// `stop` ends it. The two families differ only in what a failure does:
//
// - `restartingThread` (the search thread, `services/search-runs.ts`; the
//   places thread, `graph-places.ts`; the snapshot thread,
//   `org-sync/snapshot-builds.ts`): an ask the thread can't answer answers
//   null, and its caller does the work on the main process. A thread that
//   exits starts again at the next ask, three times a session at most.
// - `rejectingThread` (the map's cuts, `map/tile-cuts.ts`; the save's bytes,
//   `save-bytes.ts`): the waiting asks reject. The thread is unreferenced, so
//   it never holds the process open, and the next ask starts a new one.

import { Worker } from 'node:worker_threads'
import { withClockOffset } from '@aleph/shared'

/** A message the thread answers: its reply carries the same id. */
interface Asked {
  id: number
}

/** How an ask waiting for its reply is settled. */
interface Waiting<Reply> {
  answer: (reply: Reply) => void
  fail: (err: Error) => void
}

/** The asks sent and waiting for their replies, by id. */
function waitingAsks<Reply extends Asked>() {
  let nextId = 1
  const waiting = new Map<number, Waiting<Reply>>()
  return {
    /** `make(id)` with the next id, `settle` waiting for its reply. */
    take<Req extends Asked>(make: (id: number) => Req, settle: Waiting<Reply>): Req {
      const message = make(nextId++)
      waiting.set(message.id, settle)
      return message
    },
    /** The ask `reply` answers, answered; a reply no ask waits for is dropped. */
    reply(reply: Reply): void {
      const settle = waiting.get(reply.id)
      if (settle === undefined) return
      waiting.delete(reply.id)
      settle.answer(reply)
    },
    /** Every waiting ask failed with `err`. */
    failAll(err: Error): void {
      const all = [...waiting.values()]
      waiting.clear()
      for (const settle of all) settle.fail(err)
    },
  }
}

export interface RestartingThread<Req extends Asked, Reply extends Asked> {
  /** True when a thread runs, started now if need be; false once stopped or past its restarts. */
  start(): boolean
  /** `make(id)` sent; its reply, or null when no thread can start or the thread exits first. `make` runs only once a thread runs. */
  ask(make: (id: number) => Req): Promise<Reply | null>
  /** `message` sent to the thread if one runs, with nothing to answer. */
  post(message: unknown): void
  /** The waiting asks answer null, and no thread starts again. */
  stop(): void
}

/** A thread that exits is started again this many times in a session, no more. */
const RESTARTS = 3

/** The thread of `workerPath`, given `workerData`; `name` heads its log lines. */
export function restartingThread<Req extends Asked, Reply extends Asked>(options: {
  name: string
  workerPath: string
  workerData: object
}): RestartingThread<Req, Reply> {
  const { name } = options
  let worker: Worker | null = null
  let stopped = false
  let restarts = 0
  const asks = waitingAsks<Reply>()

  function start(): Worker | null {
    if (worker !== null || stopped) return worker
    if (restarts > RESTARTS) return null
    // The data, with the app clock's offset beside it (./clock-start.ts).
    const thread = new Worker(options.workerPath, { workerData: withClockOffset(options.workerData) })
    worker = thread
    thread.on('message', (reply: Reply) => {
      asks.reply(reply)
    })
    thread.on('error', (err) => {
      console.error(`[${name}] the ${name} thread failed:`, err)
    })
    thread.once('exit', (code) => {
      if (worker === thread) worker = null
      asks.failAll(new Error(`the ${name} thread exited`))
      if (!stopped) {
        restarts++
        console.error(`[${name}] the ${name} thread exited with ${code}`)
      }
    })
    return thread
  }

  return {
    start: () => start() !== null,
    ask(make) {
      const thread = start()
      if (thread === null) return Promise.resolve(null)
      return new Promise((resolve) => {
        thread.postMessage(
          asks.take(make, {
            answer: resolve,
            fail: () => {
              resolve(null)
            },
          }),
        )
      })
    },
    post(message) {
      worker?.postMessage(message)
    },
    stop() {
      stopped = true
      const thread = worker
      worker = null
      asks.failAll(new Error(`the ${name} thread stopped`))
      void thread?.terminate()
    },
  }
}

export interface RejectingThread<Req extends Asked, Reply extends Asked> {
  /** `make(id)` sent; its reply. Rejects when the thread fails, exits or can't start before it answers. */
  ask(make: (id: number) => Req): Promise<Reply>
  /** The waiting asks reject with the reason the thread was given. A later ask starts a new thread. */
  stop(): void
}

/** The thread of `workerPath`; `name` names it in an exit's error, and `closed` is the error a stop leaves the waiting asks. */
export function rejectingThread<Req extends Asked, Reply extends Asked>(options: {
  name: string
  workerPath: string
  closed: string
}): RejectingThread<Req, Reply> {
  let worker: Worker | null = null
  const asks = waitingAsks<Reply>()
  const fail = (of: Worker, err: Error): void => {
    // A thread stopped or replaced since: its asks were settled then.
    if (worker !== of) return
    worker = null
    asks.failAll(err)
  }
  const start = (): Worker => {
    if (worker !== null) return worker
    // No data but the app clock's offset (./clock-start.ts).
    const made = new Worker(options.workerPath, { workerData: withClockOffset({}) })
    made.on('message', (reply: Reply) => {
      asks.reply(reply)
    })
    made.on('error', (err) => {
      fail(made, err)
    })
    made.on('exit', (code) => {
      fail(made, new Error(`the ${options.name} thread exited (${code})`))
    })
    made.unref()
    worker = made
    return made
  }
  return {
    // A thread that can't start throws in the promise, which rejects.
    ask: (make) =>
      new Promise((resolve, reject) => {
        const to = start()
        to.postMessage(asks.take(make, { answer: resolve, fail: reject }))
      }),
    stop: () => {
      const was = worker
      worker = null
      void was?.terminate()
      asks.failAll(new Error(options.closed))
    },
  }
}
