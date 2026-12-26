// The outline's scroll, moved by code: writing mode's typewriter scroll
// (docs/plans/writing-mode.md). A row window (`RowWindow`) keeps the offset
// its last scroll event gave it, and corrects the scroll by a row's change in
// height from that offset. A move it did not see, made in the same frame
// before the next scroll event, would be undone by its next correction. So a
// move made in code goes through here: the scroller moves, and each window on
// it hears of the move at once, as it hears of its own corrections.
//
// The window also corrects by itself: a row it mounts above the view stands at
// an estimated height until its real one is read, late in the frame, and the
// scroll then moves by the difference. A line read before that has already
// moved by the same difference, so a hold that answered it moved the page
// twice, for one painted frame. A hold asks for `settleOutline` first: the
// windows take their rows' real heights, and the line it reads is the one left.

/** Told where the scroller now stands, in pixels from its top. */
type Follower = (top: number) => void

interface Following {
  moved: Follower
  settle: (() => void) | undefined
}

const followers = new WeakMap<HTMLElement, Set<Following>>()

/**
 * Tell `moved` of every move `scrollOutlineTo` makes on `scroller`, and run
 * `settle` for each `settleOutline`. Returns the way to stop.
 */
export function followOutlineScroll(scroller: HTMLElement, moved: Follower, settle?: () => void): () => void {
  const following: Following = { moved, settle }
  let set = followers.get(scroller)
  if (set === undefined) {
    set = new Set()
    followers.set(scroller, set)
  }
  set.add(following)
  return () => {
    set.delete(following)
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
  if (set !== undefined) for (const { moved } of set) moved(landed)
  return landed
}

/**
 * Have the windows on `scroller` take in the real heights of the rows they
 * mounted, with the corrections of the scroll these make: before reading where
 * a line stands to move it. It renders, so it is called from a frame or an
 * observer, never from an effect.
 */
export function settleOutline(scroller: HTMLElement): void {
  const set = followers.get(scroller)
  if (set !== undefined) for (const { settle } of set) settle?.()
}
