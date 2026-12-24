// A window whose page process ends draws its page again (backlog #1822).
//
// Chromium draws each window and runs its outline in a page process of its
// own. A crash, the system ending it for memory or a GPU fault takes it, and
// the window keeps an empty surface until something loads it again. Every
// Aleph window loads its page again by itself, back on what it showed: the
// first window's tabs are kept for the next launch, another window's for its
// own reloads (`src/lib/kept-tabs.ts`), quick capture's draft in its file.
// A page that ends three times within a minute stops there, on a plain page
// that says so and tries again at a press, so a page that crashes as it loads
// doesn't loop. Each end goes to the activity log with its reason.
//
// Installed once at start, as the windows' guard is (`window-guard.ts`), so
// every window made from then on has it. Keep page's reading windows
// (`keep-page.ts`) stand aside: hidden, in a session of their own, and closed
// once their page is read.

import { now as appNow } from '@aleph/shared'
import { app, session, type RenderProcessGoneDetails } from 'electron'
import type { ActivityLog } from './services/activity-log.js'

/** How long ends are counted for, and how many in it stop the reloads. */
export const PAGE_ENDS_SPAN_MS = 60_000
const PAGE_ENDS_TO_STOP = 3

/** What a window does when its page process ends: load its page again, or show the plain page. */
export type PageEndAnswer = 'reload' | 'stop'

/**
 * The answer to an end at `at`, with the ends before it: the third within
 * `PAGE_ENDS_SPAN_MS` stops, and the count starts over, so a press of Try
 * again gets its own three.
 */
export function answerPageEnd(before: readonly number[], at: number): { answer: PageEndAnswer; ends: number[] } {
  const ends = [...before.filter((t) => at - t < PAGE_ENDS_SPAN_MS), at]
  return ends.length >= PAGE_ENDS_TO_STOP ? { answer: 'stop', ends: [] } : { answer: 'reload', ends }
}

/** Which window a page address belongs to, by its hash: `main`, `window` (File › New Window) or `capture`. */
export function windowOfPage(url: string): string {
  try {
    const hash = new URL(url).hash.replace(/^#/u, '')
    return hash === '' ? 'main' : hash
  } catch {
    // why: an address that won't parse is the window as it opened.
    return 'main'
  }
}

export interface PageEndsDeps {
  /** The open workspace's activity log, when one is open. */
  log: () => ActivityLog | null
  /** The plain page's address, its button going back to Aleph's page at `hash` (`''` for the first window). */
  stoppedPage: (hash: string) => string
  now?: () => number
}

/** Every window made from now on loads its page again when its page process ends. */
export function watchPageEnds(deps: PageEndsDeps): void {
  const now = deps.now ?? appNow
  let quitting = false
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('browser-window-created', (_event, win) => {
    const contents = win.webContents
    if (contents.session !== session.defaultSession) return
    let ends: number[] = []
    contents.on('render-process-gone', (_gone, details: RenderProcessGoneDetails) => {
      if (details.reason === 'clean-exit' || quitting || win.isDestroyed()) return
      const url = contents.getURL()
      const next = answerPageEnd(ends, now())
      ends = next.ends
      const which = windowOfPage(url)
      console.warn(
        `[windows] the ${which} window's page process ended (${details.reason}, ${String(details.exitCode)}): ${next.answer === 'reload' ? 'loading it again' : 'stopped'}`,
      )
      deps.log()?.pageGone({ window: which, reason: details.reason, exitCode: details.exitCode, answer: next.answer })
      // On the next turn: the window's contents are still settling the end.
      setImmediate(() => {
        if (win.isDestroyed()) return
        if (next.answer === 'reload') contents.reload()
        else void contents.loadURL(deps.stoppedPage(which === 'main' ? '' : which))
      })
    })
  })
}
