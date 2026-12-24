import { useCallback, useRef } from 'react'

/**
 * Focuses an input inside a `PortaledAutocomplete` the moment the popup is
 * placed: hand what this returns to its `onPlaced`.
 *
 * The popup stays `visibility: hidden` until it is placed, and a hidden input
 * refuses focus, so `autoFocus` lands nowhere. Placement lands before the
 * popup's first frame, so the first key typed once it shows is the input's
 * (backlog #1797: a retry per frame left a frame where that key went
 * elsewhere). Later placements, as the popup follows its anchor, leave focus
 * where the person put it.
 */
export function useFocusWhenPlaced(ref: React.RefObject<HTMLInputElement | null>, { select = false }: { select?: boolean } = {}): () => void {
  const done = useRef(false)
  return useCallback(() => {
    const input = ref.current
    if (done.current || !input) return
    done.current = true
    input.focus()
    if (select) input.select()
  }, [ref, select])
}
