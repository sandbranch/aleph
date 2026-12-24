import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import { token, tokenMs } from '../lib/css-tokens.js'
import { prefersReducedMotion } from '../lib/motion.js'
import { flipAt, flipBox, flipFrom, flipTransform, holdExtent, holdPagePoint, pagePointAt, paperBox, type Box, type Flip } from '../lib/pdf-motion.js'
import type { Point } from '../lib/zoom-pan.js'

// The PDF viewer's zoom step (design-system D94, U4 drift 9, Step 25b): the
// pages ease from their old size to the new one over `base`, round the point
// under the zoom, as the image viewer's step does (D130). pdf.js lays the new
// scale out at once; the step reads where the pages were, lets pdf.js change,
// scrolls the point back, and eases `.pdfViewer` from the old picture to none
// (`lib/pdf-motion.ts`). Under reduced motion it lands in that frame.
//
// A step during a step shares the running one's clock. A new animation starts
// at its first commit, after the click's task and pdf.js's layout, while the
// compositor runs the old one on; started there from where the main thread read
// the pages, it would take the screen back. So the new tween starts, on the
// document's timeline, at the time its from-picture is worked out for. A tween
// that has not started yet has no clock to share, though the compositor may
// already be running it: a step that finds one waits for its start (`ready`),
// and the steps that come meanwhile are made with it, as one.

/** A page whose width moves less than this has no step to show (pdf.js's limits). */
const SAME_WIDTH_PX = 0.5

interface Running {
  anim: Animation
  /** The transform the tween starts from. */
  flip: Flip
  release: () => void
}

/** A step held until the running tween has started. */
interface Waiting {
  /** Each step's call, in the order they came. */
  changes: Array<() => void>
  /** The latest step's point. */
  at: Point
}

/** A running tween on the document's clock now. */
interface Standing {
  /** What it shows now. */
  flip: Flip
  /** The clock's time that was worked out for. */
  time: CSSNumberish | null
}

/** Where `running` stands, from its own start, length and easing; null when none runs. */
function standingOf(running: Running | null): Standing | null {
  if (running === null || running.anim.playState === 'finished') return null
  // No progress yet: the clock's time is from before the tween's start, so it shows its from-picture.
  const progress = running.anim.effect?.getComputedTiming().progress ?? 0
  return { flip: flipAt(running.flip, progress), time: document.timeline.currentTime }
}

/** What one step is made from. */
interface Step {
  pane: HTMLElement
  viewer: HTMLElement
  /** The tween that was running, now ended, or null. */
  standing: Standing | null
  change: () => void
  at: Point
  /** False to land at once. */
  tween: boolean
}

/** Let pdf.js change, hold the point under the zoom, and start the tween from where the pages were; null when the step landed at once. */
function easeStep({ pane, viewer, standing, change, at, tween }: Step): Running | null {
  // The boxes read are the layout's own, the running tween being ended.
  const origin = viewer.getBoundingClientRect()
  const drawn = (page: HTMLElement): Box => (standing === null ? paperBox(page) : flipBox(standing.flip, paperBox(page), { x: origin.left, y: origin.top }))
  // Where the point under the zoom is on screen.
  const anchor = pagePointAt(pane, at, drawn)
  const before = anchor === null ? null : drawn(anchor.page)
  change()
  if (anchor === null || before === null) return null
  holdPagePoint(pane, anchor, at)
  const after = paperBox(anchor.page)
  if (!tween || prefersReducedMotion() || Math.abs(before.width - after.width) < SAME_WIDTH_PX) return null
  const v = viewer.getBoundingClientRect()
  const release = holdExtent(pane)
  const flip = flipFrom(before, after, { x: v.left, y: v.top })
  const anim = viewer.animate([{ transform: flipTransform(flip) }, { transform: 'none' }], {
    duration: tokenMs('--motion-base'),
    easing: token('--ease-out') || 'ease-out',
  })
  // On the running tween's clock, from the moment `before` is the picture of.
  if (standing !== null) anim.startTime = standing.time
  return { anim, flip, release }
}

export interface PdfZoom {
  /** Run `change` (a pdf.js scale call, which is synchronous) and ease the pages round `at`, in client coordinates. */
  step: (change: () => void, at: Point) => void
  /** Finish a running step now; a step still waiting is made at once, with no tween. */
  land: () => void
}

export function usePdfZoom(paneRef: RefObject<HTMLElement | null>): PdfZoom {
  const running = useRef<Running | null>(null)
  const waiting = useRef<Waiting | null>(null)
  // The step's tween, ended at once, its hidden box gone.
  const end = useCallback((how: 'cancel' | 'finish') => {
    const current = running.current
    running.current = null
    if (current === null) return
    if (how === 'finish') current.anim.finish()
    else current.anim.cancel()
    current.release()
  }, [])
  const make = useCallback(
    (change: () => void, at: Point, tween: boolean) => {
      const pane = paneRef.current
      const viewer = pane?.querySelector<HTMLElement>('.pdfViewer') ?? null
      if (pane === null || viewer === null) {
        change()
        return
      }
      const standing = standingOf(running.current)
      end('cancel')
      const entry = easeStep({ pane, viewer, standing, change, at, tween })
      if (entry === null) return
      running.current = entry
      // Ended or cancelled, by the guard of its own identity: a cancel's event arrives after the next step has started.
      const done = () => {
        if (running.current !== entry) return
        running.current = null
        entry.release()
      }
      entry.anim.addEventListener('finish', done)
      entry.anim.addEventListener('cancel', done)
    },
    [paneRef, end],
  )
  // The steps held, made as one: nothing left waiting once it runs.
  const makeHeld = useCallback(
    (held: Waiting, tween: boolean) => {
      if (waiting.current !== held) return
      waiting.current = null
      make(
        () => {
          for (const change of held.changes) change()
        },
        held.at,
        tween,
      )
    },
    [make],
  )
  const step = useCallback(
    (change: () => void, at: Point) => {
      if (waiting.current !== null) {
        waiting.current.changes.push(change)
        waiting.current.at = at
        return
      }
      const anim = running.current?.anim
      if (anim?.startTime !== null) {
        make(change, at, true)
        return
      }
      const held: Waiting = { changes: [change], at }
      waiting.current = held
      void anim.ready.then(
        () => {
          makeHeld(held, true)
        },
        () => {
          /* why: a tween ended before it started was ended by `land`, which made the held steps, or by the viewer closing, which drops them. */
        },
      )
    },
    [make, makeHeld],
  )
  const land = useCallback(() => {
    end('finish')
    if (waiting.current !== null) makeHeld(waiting.current, false)
  }, [end, makeHeld])
  // Closing drops what waits: the pages it would change are going.
  useEffect(
    () => () => {
      waiting.current = null
      end('finish')
    },
    [end],
  )
  return useMemo(() => ({ step, land }), [step, land])
}
