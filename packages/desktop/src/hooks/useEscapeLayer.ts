import { useEffect, useRef } from 'react'
import { pushOverlay } from '../lib/overlay-stack.js'

/**
 * Makes an overlay (a dialog, the Settings window) close on Escape when it is
 * the topmost one open, and not otherwise. It joins the stack as it mounts, so
 * one opened later sits above it. `onEscape` may change between renders
 * without moving the overlay in the stack.
 */
export function useEscapeLayer(onEscape: () => void): void {
  const ref = useRef(onEscape)
  ref.current = onEscape
  useEffect(
    () =>
      pushOverlay(() => {
        ref.current()
      }),
    [],
  )
}
