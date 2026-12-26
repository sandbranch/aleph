// The layout's glide (your report of 2026-12-25: a switch moved the graph
// "in 3 or 4 jumps, instead of with a smooth continuous transition").
//
// A movement of the whole graph is a run on the GPU (lib/graph-layout.ts)
// and a finish of today's forces (`FINISH`, layout-whole.ts), and each moves
// the nodes far in a frame. The run's first frame takes a finished graph
// most of the way to the spread cosmos.gl's forces hold, about half the
// finish's (measured on 29 nodes: 294 world units from the centre on
// average, then 170 after the first frame's four steps; 488 nodes: 465,
// then 263). The finish then spreads it again, all its ticks in a frame's
// time at those sizes. Drawn as they landed, every node jumped.
//
// The drawing follows the layout's latest places on one spring for the
// whole movement instead (motion rule 5): the layout writes its places as
// the glide's target, by node, and each frame moves the drawn places a
// frame's way toward it. Critically damped, so a node starts from rest,
// gains speed and settles on its place without overshooting, whatever the
// display's rate, and its velocity carries from the run into the finish.
// Pure, for tests.

/** How long a glide looks under way: a target reached, to the eye, this long after it last moved. */
export const GLIDE_SECONDS = 0.4
/** The spring's rate, per second: what's left of a move is 5% at `GLIDE_SECONDS`, (1 + 4.74) e^−4.74. */
const GLIDE_RATE = 4.74 / GLIDE_SECONDS
/** Close enough to land, in world units, both off its place and in a frame's travel. */
export const GLIDE_LANDED = 0.05
/** The longest frame a glide takes as such: after a pause (the view hidden, a stall) it goes on from where it was. */
const FRAME_MOST_MS = 100
/** A frame's time at 60 Hz, for the travel `GLIDE_LANDED` bounds. */
const FRAME_MS = 1000 / 60

/** Places by node, x and y apart. */
export interface Places {
  x: Float64Array
  y: Float64Array
}

/** A glide's state, by node: its target, its velocity, and the last frame's time (0 before the first). */
export interface Glide {
  tx: Float64Array
  ty: Float64Array
  vx: Float64Array
  vy: Float64Array
  at: number
}

/** A glide at rest, its targets where the nodes stand. */
export function newGlide(places: Places): Glide {
  return { tx: places.x.slice(), ty: places.y.slice(), vx: new Float64Array(places.x.length), vy: new Float64Array(places.x.length), at: 0 }
}

/** The targets moved back to where the nodes stand, their velocities kept: a run that starts from the drawn places. */
export function aimAtPlaces(glide: Glide, places: Places): void {
  glide.tx.set(places.x)
  glide.ty.set(places.y)
}

/** A node set where it stands, at rest: a drag holds it under the pointer. */
export function setDown(glide: Glide, i: number, x: number, y: number): void {
  glide.tx[i] = x
  glide.ty[i] = y
  glide.vx[i] = 0
  glide.vy[i] = 0
}

/**
 * What a frame of a glide did: moved nodes that are still on their way,
 * landed the last of them on their targets exactly, or found every node at
 * rest on its target and moved none.
 */
export type GlideFrame = 'moving' | 'landed' | 'rest'

/** One frame of a glide, at `now`: each node moved along the spring from its place in `places` toward its target. */
export function glideFrame(glide: Glide, now: number, places: Places): GlideFrame {
  const { x, y } = places
  const { tx, ty, vx, vy } = glide
  const ms = glide.at === 0 ? FRAME_MS : Math.min(Math.max(now - glide.at, 0), FRAME_MOST_MS)
  glide.at = now
  const s = ms / 1000
  const decay = Math.exp(-GLIDE_RATE * s)
  let landed = true
  let moved = false
  for (let i = 0; i < x.length; i++) {
    const ex = Number(x[i]) - Number(tx[i])
    const ey = Number(y[i]) - Number(ty[i])
    const wx = Number(vx[i])
    const wy = Number(vy[i])
    // A node at rest on its target: nothing to do, as for every hidden node.
    if (ex === 0 && ey === 0 && wx === 0 && wy === 0) continue
    moved = true
    const cx = wx + GLIDE_RATE * ex
    const cy = wy + GLIDE_RATE * ey
    const nx = (ex + cx * s) * decay
    const ny = (ey + cy * s) * decay
    const nvx = (wx - GLIDE_RATE * cx * s) * decay
    const nvy = (wy - GLIDE_RATE * cy * s) * decay
    x[i] = Number(tx[i]) + nx
    y[i] = Number(ty[i]) + ny
    vx[i] = nvx
    vy[i] = nvy
    const travel = (Math.abs(nvx) + Math.abs(nvy)) * (FRAME_MS / 1000)
    if (Math.abs(nx) + Math.abs(ny) > GLIDE_LANDED || travel > GLIDE_LANDED) landed = false
  }
  if (!landed) return 'moving'
  if (!moved) return 'rest'
  x.set(tx)
  y.set(ty)
  vx.fill(0)
  vy.fill(0)
  return 'landed'
}
