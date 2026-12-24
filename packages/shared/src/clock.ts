// The app's one clock (backlog #1325, docs/plans/app-clock.md). Every read of
// the wall-clock time goes through `now()` or `nowDate()`, in the main
// process, its child processes, its threads and the window. The clock is the
// real one plus an offset, which is 0 unless a test set one with `ALEPH_NOW`
// (an ISO time) at launch. A shifted clock keeps running from the moment it
// was set to, so a debounce, a timeout or an elapsed time read as two `now()`s
// work unchanged, and only the day and the stamps move.
//
// The main process turns `ALEPH_NOW` into an offset once, and hands that
// offset in milliseconds to every process and thread it starts: an offset
// worked out again in a child started later would put the child behind the
// main process by the time between the two starts.

/** The variable a test sets at launch: the time the app's clock starts at, in ISO form. */
export const CLOCK_NOW_ENV = 'ALEPH_NOW'
/** The variable the main process hands a child process: the offset in milliseconds. */
export const CLOCK_OFFSET_ENV = 'ALEPH_CLOCK_OFFSET'
/** The switch the main process gives a window, read by the preload from `process.argv`. */
export const CLOCK_OFFSET_ARG = '--aleph-clock-offset='
/** The key of a worker thread's data that carries the offset. */
export const CLOCK_OFFSET_KEY = 'alephClockOffset'

let offset = 0

/** The time now, in milliseconds since the epoch, on the app's clock. */
export function now(): number {
  return Date.now() + offset
}

/** The time now on the app's clock, as a `Date`. */
export function nowDate(): Date {
  return new Date(now())
}

/** Moves the app's clock `ms` milliseconds away from the real one; 0 puts it back. */
export function setClockOffset(ms: number): void {
  offset = ms
}

/** How far the app's clock is from the real one, in milliseconds. */
export function clockOffset(): number {
  return offset
}

/** An offset as a child is given it, or null when `text` names no whole number of milliseconds. */
function readOffset(text: string): number | null {
  if (!/^-?\d+$/.test(text)) return null
  const ms = Number(text)
  return Number.isSafeInteger(ms) ? ms : null
}

/**
 * The offset a process starts with, from its environment: the one its parent
 * handed it (`ALEPH_CLOCK_OFFSET`), or the one `ALEPH_NOW` makes against
 * `realNow`, or 0. A value that names no time throws, so a test with a typo
 * fails at launch instead of running on the real day.
 */
export function offsetFromEnv(env: Readonly<Record<string, string | undefined>>, realNow: number = Date.now()): number {
  const handed = env[CLOCK_OFFSET_ENV]
  if (handed !== undefined && handed !== '') {
    const ms = readOffset(handed)
    if (ms === null) throw new Error(`${CLOCK_OFFSET_ENV} is no number of milliseconds: ${handed}`)
    return ms
  }
  const at = env[CLOCK_NOW_ENV]
  if (at === undefined || at === '') return 0
  const ms = Date.parse(at)
  if (Number.isNaN(ms)) throw new Error(`${CLOCK_NOW_ENV} names no time: ${at}`)
  return ms - realNow
}

/** The environment a child process is started with: `env`, with the offset of this process's clock. */
export function envWithClockOffset(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value
  out[CLOCK_OFFSET_ENV] = String(offset)
  return out
}

/** The switch that hands a window this process's offset, for `additionalArguments`. */
export function clockOffsetArg(): string {
  return `${CLOCK_OFFSET_ARG}${offset}`
}

/** The offset a window was handed in its `argv` (`clockOffsetArg`), or 0 with none. */
export function offsetFromArgv(argv: readonly string[]): number {
  for (const arg of argv) {
    if (!arg.startsWith(CLOCK_OFFSET_ARG)) continue
    const ms = readOffset(arg.slice(CLOCK_OFFSET_ARG.length))
    if (ms === null) throw new Error(`no number of milliseconds in ${arg}`)
    return ms
  }
  return 0
}

/** A worker thread's data, with this process's offset beside what the thread reads. */
export function withClockOffset<T extends object>(data: T): T & { [CLOCK_OFFSET_KEY]: number } {
  return { ...data, [CLOCK_OFFSET_KEY]: offset }
}

/** The offset a worker thread was handed in its data (`withClockOffset`), or 0 with none. */
export function offsetFromThreadData(data: unknown): number {
  if (typeof data !== 'object' || data === null) return 0
  const ms = (data as Record<string, unknown>)[CLOCK_OFFSET_KEY]
  return typeof ms === 'number' && Number.isSafeInteger(ms) ? ms : 0
}
