// When History's half-hourly bundle runs in a probe's app, so the harness
// keeps it out of every gesture's window (backlog #1911).
//
// History writes the month's bundle into the folder every half hour, on a
// timer the open starts (`HISTORY_BUNDLE_MS` in `session/services.ts`). It
// is no gesture's work, and it writes 1 to 2 MB into `.aleph/history/`
// wherever it lands: a run of the catalogue meets it about twice a
// workspace. A gesture whose window could take the next one waits for it
// to run first (`clearOfBundle` in `harness.ts`).

/** History's timer (`HISTORY_BUNDLE_MS` in `session/services.ts`). */
export const BUNDLE_EVERY_MS = 30 * 60_000

/** The scope the bundle's timer runs under (`bundleEvery` in `history/workspace-history.ts`). */
export const BUNDLE_SCOPE = 'history-bundle'

/** The line the open prints just before it starts History's timers (`workspace-session.ts`). */
export const SERVICES_LINE = /^\[startup\] .*: index \S+ in \d+ ms$/

/**
 * When History's timer started, in ms since the epoch: between `from` and
 * `to`. Both are the time the harness heard `SERVICES_LINE`; without it,
 * the launch's start and the window showing the workspace.
 */
export interface BundleClock {
  from: number
  to: number
}

/**
 * Until when a gesture starting `at`, its window lasting `ahead` ms at most,
 * waits for the next bundle: the latest time that bundle can start, or null
 * when none can start inside the window.
 */
export function bundleWait(clock: BundleClock, at: number, ahead: number): number | null {
  // The first bundle whose latest start is still to come.
  const k = Math.max(1, Math.ceil((at - clock.to) / BUNDLE_EVERY_MS))
  if (clock.from + k * BUNDLE_EVERY_MS > at + ahead) return null
  return clock.to + k * BUNDLE_EVERY_MS
}
