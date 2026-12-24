// The outline's scroll, moved by code: writing mode's typewriter scroll
// (docs/plans/writing-mode.md). A row window (`RowWindow`) keeps the offset
// its last scroll event gave it, and corrects the scroll by a row's change in
// height from that offset. A move it did not see, made in the same frame
// before the next scroll event, would be undone by its next correction. So a
// move made in code goes through here: the scroller moves, and each window on
// it hears of the move at once, as it hears of its own corrections.

/** Told where the scroller now stands, in pixels from its top. */
type Follower = (top: number) => void

const followers = new WeakMap<HTMLElement, Set<Follower>>()

/** Tell `fn` of every move `scrollOutlineTo` makes on `scroller`. Returns the way to stop. */
export function followOutlineScroll(scroller: HTMLElement, fn: Follower): () => void {
  let set = followers.get(scroller)
  if (set === undefined) {
    set = new Set()
    followers.set(scroller, set)
  }
  set.add(fn)
  return () => {
    set.delete(fn)
  }
}

/**
 * Move `scroller` to `top`, and tell the windows on it where it landed, which
 * the browser may clamp at either end. Returns that offset.
 */
export function scrollOutlineTo(scroller: HTMLElement, top: number): number {
  scroller.scrollTop = top
  const landed = scroller.scrollTop
  const set = followers.get(scroller)
  if (set !== undefined) for (const fn of set) fn(landed)
  return landed
}
