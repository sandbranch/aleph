// The version a node's history has in view (H2, docs/plans/history.md).
//
// While it is set, every call to the main process carries it (`lib/ipc.ts`),
// so what the view reads answers from that version's scratch index and any
// write is refused there: the outline draws a past page through the same
// rows and hooks as a live one, none of them knowing which they read. The
// history view sets it and clears it, and lands every list each time, so no
// cache carries a past row into the live outline or back.

let scope: string | null = null

export function historyScope(): string | null {
  return scope
}

export function setHistoryScope(next: string | null): void {
  scope = next
}

/**
 * `call`'s reads, made in a scope that isn't in view: the next page's, read
 * while this one stays. `invoke` takes the scope as each call is made, so it
 * covers what `call` asks before it returns, and it never spans an `await`:
 * the page on screen never reads from another version.
 */
export function inScope<T>(at: string | null, call: () => T): T {
  const was = scope
  scope = at
  try {
    return call()
  } finally {
    scope = was
  }
}
