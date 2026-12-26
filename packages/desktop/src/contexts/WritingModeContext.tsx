import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'

// Writing mode (docs/plans/writing-mode.md): whether this window shows its
// node alone. It is a view state the person sets for as long as the window is
// open, so it lives in the window's memory and nowhere else: no file, no
// setting, no main process. A relaunch opens outside it, and another window
// isn't changed. `AppShell` holds the state and provides it.

export interface WritingMode {
  on: boolean
  set: (on: boolean) => void
}

const OUT: WritingMode = { on: false, set: () => {} }

const WritingModeContext = createContext<WritingMode>(OUT)

export const WritingModeProvider = WritingModeContext.Provider

/** What runs as the window is asked to go in or out, while the page still shows as it was. */
const beforeChange = new Set<(on: boolean) => void>()

/**
 * Run `fn` each time the window is asked to go in or out, before anything on
 * the page changes: the typewriter scroll reads there where the caret's line
 * stands, to keep it on screen. Returns the way to stop.
 */
export function beforeWritingModeChange(fn: (on: boolean) => void): () => void {
  beforeChange.add(fn)
  return () => {
    beforeChange.delete(fn)
  }
}

/** The window's state: `AppShell` calls it once and provides the answer. */
export function useWritingModeState(): WritingMode {
  const [on, setOn] = useState(false)
  const set = useCallback((next: boolean) => {
    for (const fn of beforeChange) fn(next)
    setOn(next)
  }, [])
  return useMemo(() => ({ on, set }), [on, set])
}

/** Whether the window is in the mode; out of it where no provider stands (a test, quick capture). */
export function useWritingMode(): WritingMode {
  return useContext(WritingModeContext)
}

/**
 * Ends the mode, if the window is in it: for what has to show and the mode
 * hides, such as the side pane (backlog #1979) and a field just added
 * (backlog #2071). The answer stays the same function, and reads the mode as
 * it is when called, so it can follow an await.
 */
export function useEndWritingMode(): () => void {
  const mode = useWritingMode()
  const latest = useRef(mode)
  latest.current = mode
  return useCallback(() => {
    if (latest.current.on) latest.current.set(false)
  }, [])
}

/**
 * The attributes of a piece of chrome the mode hides: `inert`, so Tab, the
 * pointer and a screen reader reach nothing hidden. The piece stays mounted
 * and keeps its state, and comes back in a frame.
 */
export function useChromeInert(): { inert?: '' } {
  return useWritingMode().on ? { inert: '' } : {}
}
