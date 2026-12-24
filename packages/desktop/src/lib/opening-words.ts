// The opening card's words (EA15d, docs/plans/ea15d-waiting-screens.md,
// §4.1): the line under `Opening {name}…` while a workspace's index is
// built or caught up, and where a failed open stopped. The count and its
// unit are the words module's (`status-words.ts`), as for every wait.

import type { CountUnit, OpeningProgress } from '@aleph/shared'
import { countWords, secondsSoFar } from './status-words.js'

/** Each phase as the line says it while it runs, before its count. */
const DOING = new Map<string, string>([
  ['folder', 'Waiting for the workspace’s folder to open'],
  ['history', 'Reading your notes’ earlier versions'],
  ['load', 'Reading your notes'],
  ['join', 'Reading your other devices’ changes'],
  ['write', 'Writing your other devices’ changes into the files'],
  ['settle', 'Finishing your last changes'],
  ['base', 'Waiting for your other devices’ changes to sync'],
])

/** Before any phase is heard, or one the card has no words for. */
const GETTING_READY = 'Getting the workspace ready'

/** Each phase as the failure card names where it stopped. */
const STOPPED = new Map<string, string>([
  ['history', 'reading your notes’ earlier versions'],
  ['load', 'reading your notes'],
  ['join', 'reading your other devices’ changes'],
  ['write', 'writing the files'],
  ['settle', 'finishing your last changes'],
])

/** Under the line, once nothing has changed for a minute (the plan's decision 5). */
export const OPENING_LONG = 'This is taking longer than usual. Quitting is safe: Aleph picks up where it stopped at the next open.'

/**
 * The wait for the workspace's base (#1378): the button that opens the
 * workspace now, and the sentence beside it.
 */
export const BASE_WAIT_SKIP = 'Open now'
export const BASE_WAIT_HELP = 'Aleph adds your other devices’ changes when they arrive, and keeps what you write here.'

/** A phase's report that carries a count. */
type CountedProgress = OpeningProgress & { done: number; total: number; unit: CountUnit }

/** Whether the phase has a count to show. */
export function counted(progress: OpeningProgress | undefined): progress is CountedProgress {
  return progress?.done !== undefined && progress.total !== undefined && progress.unit !== undefined && progress.total > 0
}

/** What the line says, as a key: its phase and its count, which change it; its seconds and thresholds don't. */
export function lineKey(progress: OpeningProgress | undefined): string {
  return JSON.stringify([progress?.phase ?? null, progress?.done ?? null, progress?.total ?? null])
}

/**
 * The line: the phase's words, its count when `count` and it has one, the
 * ellipsis, and how long the wait has run when `soFar` is given.
 * "Finishing your last changes: 12,000 of 45,901 nodes…", "Reading your notes… 20 s".
 */
export function openingLine(progress: OpeningProgress | undefined, shown: { count: boolean; soFar: number | null }): string {
  const words = (progress === undefined ? undefined : DOING.get(progress.phase)) ?? GETTING_READY
  const count = shown.count && counted(progress) ? `: ${countWords(progress.done, progress.total, progress.unit)}` : ''
  const ran = shown.soFar === null ? '' : ` ${secondsSoFar(shown.soFar)}`
  return `${words}${count}…${ran}`
}

/** "It stopped while reading your notes.", or null for a failure with no phase heard. */
export function stoppedWhile(phase: string | undefined): string | null {
  const words = phase === undefined ? undefined : STOPPED.get(phase)
  return words === undefined ? null : `It stopped while ${words}.`
}
