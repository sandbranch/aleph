import { useLayoutEffect, useRef, type RefObject } from 'react'
import { leaveAsCopy } from '../lib/overlay-motion.js'

/**
 * An overlay that leaves: when the component unmounts, the element `ref`
 * holds stays behind as an inert copy for the length of its leave animation
 * (lib/overlay-motion.ts). For the primitives that paint an overlay, so
 * every caller's overlay leaves the same way without knowing it. `plays`,
 * asked as the overlay unmounts, says whether this leave plays: every
 * overlay's does unless its owner says otherwise (the rows' toolbar, D148).
 */
export function useOverlayLeave(ref: RefObject<HTMLElement | null>, plays?: () => boolean): void {
  const playsRef = useRef(plays)
  playsRef.current = plays
  // The element as of the last commit. A layout effect's cleanup runs while
  // React removes the component, before the element leaves the document.
  const last = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    last.current = ref.current
  })
  useLayoutEffect(
    () => () => {
      if (last.current !== null && (playsRef.current?.() ?? true)) leaveAsCopy(last.current)
    },
    [],
  )
}
