import { token, tokenMs } from './css-tokens.js'

// A task's box that a gesture of yours makes fades in over `quick` (U4 item
// C, design-system D23); a box a page's load, an undo, a new row or another
// device brings stands at once (motion rule 2). The gesture names the
// blocks before it writes (`boxesMade`), and each box that mounts for one
// of them within a second plays the fade, from the moment the first one
// did: a clone's box fades with it, and a row mounted again mid-fade carries
// on. The box plays it as it mounts, since on the main process's path it
// mounts a commit after the write; the fade is a Web Animation from opacity 0
// to the box's own, played from where it stands (a lone keyframe would be the
// animation's end, not its start).

const FRESH_MS = 1000

const made = new Map<string, { at: number; started: number | null }>()

/** The blocks a gesture is about to give a box. */
export function boxesMade(blockIds: readonly string[], now = performance.now()): void {
  for (const id of blockIds) made.set(id, { at: now, started: null })
}

/** How far into its fade a box for `blockId` mounting now is, in ms; null when it stands at once. */
export function boxFadeAt(blockId: string, quickMs: number, now = performance.now()): number | null {
  const entry = made.get(blockId)
  if (entry === undefined) return null
  if (entry.started === null) {
    if (now - entry.at > FRESH_MS) {
      made.delete(blockId)
      return null
    }
    entry.started = now
    return 0
  }
  const into = now - entry.started
  if (into >= quickMs) {
    made.delete(blockId)
    return null
  }
  return into
}

/** Fades in the box `el` of `blockId` when a gesture just made it. */
export function fadeInIfMade(el: HTMLElement, blockId: string): void {
  // Nothing to play where nothing animates (jsdom).
  if (typeof el.animate !== 'function') return
  const quick = tokenMs('--motion-quick')
  const into = boxFadeAt(blockId, quick)
  if (into === null) return
  const fade = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: quick, easing: token('--ease-out') || 'ease-out' })
  fade.currentTime = into
}
