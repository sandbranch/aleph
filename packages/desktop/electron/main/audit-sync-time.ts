// The time a scope's own code runs on the main process's thread (backlog
// #173). A scope's wall time runs from its call until it settles, so an
// asynchronous handler's holds its waits too: the days read showed 128 ms at
// a million blocks while its JavaScript took 0.8 ms (E110). Here each slice
// that runs under a scope is timed, the call itself and every continuation
// (Node's async hooks name them), and the waits between are left out. A scope
// inside another counts in both, as its wall time does. Only with the audit's
// switch on: a hook on every promise costs time of its own.

import { createHook } from 'node:async_hooks'

/** One run of a scope. */
export interface ScopeRun {
  scope: string
  /** What its code has run so far, ms. */
  syncMs: number
  /** Once settled it is timed no more: what it left running, a timer say, is no part of the call. */
  settled: boolean
  /** The run it was started inside, still going then. */
  parent: ScopeRun | undefined
}

interface SyncTimer {
  /** A run of `scope`, started inside `outer` when there is one. */
  run(scope: string, outer: ScopeRun | undefined): ScopeRun
  /** Run `fn`, the call itself, as a slice of `run`. */
  within<T>(run: ScopeRun, fn: () => T): T
  /** `run` settled: what it ran, ms. */
  settle(run: ScopeRun): number
}

/** `current` names the run whose code is running now, for what that code starts. */
export function syncTimer(current: () => ScopeRun | undefined): SyncTimer {
  /** The run each asynchronous resource was made under: its callbacks are that run's slices. */
  const made = new Map<number, ScopeRun>()
  /** The slices running now, the one inside last. */
  const running: ScopeRun[] = []
  let mark = 0

  /** The time since the last mark, to the run on top and those it is inside. */
  const charge = (): void => {
    const at = performance.now()
    for (let run = running[running.length - 1]; run !== undefined; run = run.parent) {
      if (!run.settled) run.syncMs += at - mark
    }
    mark = at
  }
  const enter = (run: ScopeRun): void => {
    charge()
    running.push(run)
  }
  const leave = (): void => {
    charge()
    running.pop()
  }

  createHook({
    init(id) {
      const run = current()
      if (run !== undefined && !run.settled) made.set(id, run)
    },
    before(id) {
      const run = made.get(id)
      if (run !== undefined) enter(run)
    },
    after(id) {
      if (made.has(id)) leave()
    },
    destroy(id) {
      made.delete(id)
    },
  }).enable()

  return {
    run(scope, outer) {
      let parent = outer
      while (parent?.settled === true) parent = parent.parent
      return { scope, syncMs: 0, settled: false, parent }
    },
    within(run, fn) {
      enter(run)
      try {
        return fn()
      } finally {
        leave()
      }
    },
    settle(run) {
      charge()
      run.settled = true
      return run.syncMs
    },
  }
}
