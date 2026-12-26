import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'

// An opening body grows once what it reveals has loaded
// (docs/plans/u3b-rows-undo-views.md, item 1). The grow measures its height
// when it starts, and a row's children, its children's children and its
// properties each arrive a frame after the row that shows them: measured
// 2026-10-05, a row whose child was open grew to 55 px, the children alone,
// and snapped to 110 px at the end, when the grandchildren landed.
//
// Whatever inside fetches on mount holds the nearest opening body
// (`useHoldReveal`), and the body grows when no hold is left. One frame per
// level of nesting, against a jump at the end.

interface Gate {
  /** Holds the grow; the returned function lets go. */
  hold: () => () => void
}

/** A body's own gate, which it opens itself. */
interface OpeningGate extends Gate {
  open: () => void
}

const RevealGateContext = createContext<Gate | null>(null)

export const RevealGateProvider = RevealGateContext.Provider

/** The longest an opening body waits for what it reveals. */
const REVEAL_WAIT_MS = 200

/**
 * For a body that may open: whether to show what it holds, and the gate to
 * hand its contents. A body mounted with its host (`opening` false) is at
 * rest from the start and hands on the gate above it, so a list in a row
 * that mounts open holds the body that is opening around it.
 *
 * `waiting` is what the host itself still reads for the body: a row reads
 * its own rows outside its body, so their hold went to the gate around the
 * row, and a first open grew an empty body and showed its rows in one frame
 * (backlog #1523).
 */
export function useRevealGate(opening: boolean, waiting = false): { ready: boolean; gate: Gate | null } {
  const parent = useContext(RevealGateContext)
  // A body opens once, when it mounts.
  const [opens] = useState(opening)
  const [ready, setReady] = useState(!opens)
  const readyRef = useRef(!opens)
  const holds = useRef(0)

  const gate = useMemo<OpeningGate | null>(() => {
    if (!opens) return null
    const open = () => {
      if (readyRef.current) return
      readyRef.current = true
      setReady(true)
    }
    return {
      hold: () => {
        if (readyRef.current) return () => {}
        holds.current++
        let released = false
        return () => {
          if (released) return
          released = true
          holds.current--
          // After the commit: a list that loaded may have mounted rows whose
          // own lists hold in the same commit, after this cleanup.
          queueMicrotask(() => {
            if (holds.current === 0) open()
          })
        }
      },
      open,
    }
  }, [opens])

  // Before the check below, so a host still reading holds the body from its first frame.
  useLayoutEffect(() => {
    if (gate === null || !waiting) return
    return gate.hold()
  }, [gate, waiting])

  useLayoutEffect(() => {
    if (gate === null) return
    // The contents' layout effects ran first: their holds are in.
    if (holds.current === 0) {
      gate.open()
      return
    }
    const timer = window.setTimeout(gate.open, REVEAL_WAIT_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [gate])

  return { ready, gate: gate ?? parent }
}

/**
 * Holds the opening body around this component, or the view switch, while
 * `loading`, and for `atMost` ms at most where a read may run long.
 */
export function useHoldReveal(loading: boolean, atMost?: number): void {
  const gate = useContext(RevealGateContext)
  useLayoutEffect(() => {
    if (!loading || gate === null) return
    const release = gate.hold()
    if (atMost === undefined) return release
    const timer = window.setTimeout(release, atMost)
    return () => {
      window.clearTimeout(timer)
      release()
    }
  }, [loading, gate, atMost])
}

/** The longest a view switch waits for the view it opens. */
const VIEW_WAIT_MS = 300

/**
 * The gate a view switch waits on (docs/plans/u3b-rows-undo-views.md,
 * item 4). A view transition shows a picture of the old view while it waits,
 * then fades into the new one; waiting until the new view's lists and
 * properties have loaded makes it arrive whole, in one step, where it used to
 * show a frame with no rows, or with nothing at all. The same holds as an
 * opening row's: whatever fetches on mount holds the nearest gate, and a
 * body mounted open inside the view passes its holds up to this one.
 */
export function createViewGate(): {
  gate: Gate
  /** Starts a wait; the promise settles once nothing holds, or at the cap. */
  arm: () => Promise<void>
  /** After the switch's commit: settles the wait if nothing held. */
  settle: () => void
} {
  let holds = 0
  // Which wait a hold belongs to: one let go after its switch was overtaken
  // counts for nothing.
  let wait = 0
  let waiting: (() => void) | null = null
  let timer: number | null = null
  const finish = () => {
    if (timer !== null) window.clearTimeout(timer)
    timer = null
    const done = waiting
    waiting = null
    done?.()
  }
  const settle = () => {
    queueMicrotask(() => {
      if (waiting !== null && holds === 0) finish()
    })
  }
  return {
    gate: {
      hold: () => {
        if (waiting === null) return () => {}
        const of = wait
        holds++
        let released = false
        return () => {
          if (released || of !== wait) return
          released = true
          holds--
          settle()
        }
      },
    },
    arm: () => {
      // A switch that overtakes another stops the older one's wait.
      finish()
      wait++
      holds = 0
      return new Promise<void>((resolve) => {
        waiting = resolve
        timer = window.setTimeout(finish, VIEW_WAIT_MS)
      })
    },
    settle,
  }
}
