// The finish's glide (your report of 2026-12-25: a switch moved the graph
// "in 3 or 4 jumps, instead of with a smooth continuous transition").
//
// A run of the whole graph ends with a finish of today's forces
// (`FINISH`, layout-whole.ts), and its first tick moves every node far: the
// run on the GPU leaves a small graph packed to about half the spread the
// finish's forces hold (30 nodes: 94 world units from the centre on average,
// then 169; 480 nodes: 191, then 361), and at those sizes all its ticks fit
// in a frame's time. Drawn as they landed, every node jumped in one frame.
// The drawing follows the finish's latest places on a spring instead (motion
// rule 5): critically damped, so a node starts from rest, gains speed and
// settles on its place without overshooting, whatever the display's rate.
// Pure, for tests.

/** How long a glide looks under way: a finish's places reached, to the eye, this long after its last tick lands. */
export const GLIDE_SECONDS = 0.3
/** The spring's rate, per second: what's left of a move is 5% at `GLIDE_SECONDS`, (1 + 4.74) e^−4.74. */
const GLIDE_RATE = 4.74 / GLIDE_SECONDS
/** Close enough to land, in world units, both off its place and in a frame's travel. */
export const GLIDE_LANDED = 0.05
/** The longest frame a glide takes as such: after a pause (the view hidden, a stall) it goes on from where it was. */
const FRAME_MOST_MS = 100
/** A frame's time at 60 Hz, for the travel `GLIDE_LANDED` bounds. */
const FRAME_MS = 1000 / 60

/** A glide's state: each held node's velocity, by its index in the settle, and the last frame's time (0 before the first). */
export interface Glide {
  vx: Float64Array
  vy: Float64Array
  at: number
}

export function newGlide(count: number): Glide {
  return { vx: new Float64Array(count), vy: new Float64Array(count), at: 0 }
}

/** Places by node, x and y apart. */
export interface Places {
  x: Float64Array
  y: Float64Array
}

/**
 * One frame of a glide, at `now`: each free node of `held` (its place in
 * `places`, by its index in the graph) moved along the spring toward its
 * place in `target`, by its index in `held.nodes`. Returns whether every
 * node has landed, then set on its target exactly.
 */
export function glideFrame(glide: Glide, now: number, held: { nodes: Int32Array; free: Uint8Array }, places: Places, target: Places): boolean {
  const { nodes, free } = held
  const { x, y } = places
  const { x: tx, y: ty } = target
  const ms = glide.at === 0 ? FRAME_MS : Math.min(Math.max(now - glide.at, 0), FRAME_MOST_MS)
  glide.at = now
  const s = ms / 1000
  const decay = Math.exp(-GLIDE_RATE * s)
  const { vx, vy } = glide
  let landed = true
  for (let k = 0; k < nodes.length; k++) {
    if (free[k] === 0) continue
    const i = Number(nodes[k])
    const ex = Number(x[i]) - Number(tx[k])
    const ey = Number(y[i]) - Number(ty[k])
    const cx = Number(vx[k]) + GLIDE_RATE * ex
    const cy = Number(vy[k]) + GLIDE_RATE * ey
    const nx = (ex + cx * s) * decay
    const ny = (ey + cy * s) * decay
    const nvx = (Number(vx[k]) - GLIDE_RATE * cx * s) * decay
    const nvy = (Number(vy[k]) - GLIDE_RATE * cy * s) * decay
    x[i] = Number(tx[k]) + nx
    y[i] = Number(ty[k]) + ny
    vx[k] = nvx
    vy[k] = nvy
    const travel = (Math.abs(nvx) + Math.abs(nvy)) * (FRAME_MS / 1000)
    if (Math.abs(nx) + Math.abs(ny) > GLIDE_LANDED || travel > GLIDE_LANDED) landed = false
  }
  if (!landed) return false
  for (let k = 0; k < nodes.length; k++) {
    if (free[k] === 0) continue
    const i = Number(nodes[k])
    x[i] = Number(tx[k])
    y[i] = Number(ty[k])
    vx[k] = 0
    vy[k] = 0
  }
  return true
}
