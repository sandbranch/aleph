// What a step of the catalogue leaves behind, taken back after it,
// unmeasured, so every gesture after it meets the workspace in the state its
// ceilings were set in: the state a step run alone (`AUDIT_ONLY`) meets
// (backlog #1911). Each says in the run's output whether it took all of it
// back, in counts, never the workspace's text.

import { present } from '@aleph/shared'
import { invokeIn, type Session } from './harness.js'

/** How many lines one text holds that the other lacks, counted both ways: 0 when they hold the same lines. */
export function linesApart(a: string, b: string): number {
  const count = new Map<string, number>()
  for (const line of a.split('\n')) count.set(line, (count.get(line) ?? 0) + 1)
  for (const line of b.split('\n')) count.set(line, (count.get(line) ?? 0) - 1)
  let apart = 0
  for (const n of count.values()) apart += Math.abs(n)
  return apart
}

/** Every block id the workspace's files hold. */
export function idsIn(text: string): Set<string> {
  return new Set([...text.matchAll(/^:ID: (\S+)$/gm)].map((m) => present(m[1])))
}

/**
 * A gesture that changed the files undone by one Cmd+Z, and its save's later
 * work waited out: `before` is the files' text before it. A gesture that
 * changed nothing (its step failed) is left alone, so the undo never takes
 * the step before it.
 */
export async function undoOne(s: Session, before: string, what: string): Promise<void> {
  if (s.text() === before) return
  await s.page.keyboard.press('Meta+z')
  await s.quiet()
  const apart = linesApart(s.text(), before)
  console.log(`${what} ${apart === 0 ? 'undone' : `not undone: ${String(apart)} lines differ`}`)
}

/**
 * The edit holding the caret ended, as a click elsewhere ends it, and its
 * later work waited out. A rename typed in a title relabels its holders when
 * its edit ends (`services/labels.ts`); left to the next step's set-up, the
 * catch-up that writes their files landed inside the gesture after it.
 */
export async function endEdit(s: Session): Promise<void> {
  await s.page.evaluate(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
  await s.quiet()
}

/**
 * Every block the files hold now and did not in `before` (their text then),
 * out of the workspace for good: trashed, then deleted from the trash, so the
 * trash file is as it was too.
 */
export async function takeAwayMade(s: Session, before: string, what: string): Promise<void> {
  const had = idsIn(before)
  const made = [...idsIn(s.text())].filter((id) => !had.has(id))
  if (made.length === 0) return
  await invokeIn(s.page, 'trash_blocks', { blockIds: made })
  await s.quiet()
  await invokeIn(s.page, 'delete_for_good', { ids: made })
  await s.quiet()
  const after = s.text()
  const left = [...idsIn(after)].filter((id) => !had.has(id)).length
  console.log(
    `${what}: ${String(made.length)} blocks made, ${left === 0 ? 'all taken away' : `${String(left)} still in the files`}; ${String(linesApart(after, before))} lines differ from before them`,
  )
}
