// The far view's level of detail (docs/plans/ea14-the-graph-at-a-million.md,
// EA14c, part 6). Links fade by their length on screen only while the screen
// holds more of them than a frame draws; past LIVE_NODES_MOST nodes on screen
// they draw across frames into a kept picture (graph-gl.ts).
//
// What the screen holds is read from a fixed sample of the edges and nodes,
// the same at every frame of a build, so the estimate moves with the camera
// and never jumps between frames. An edge's cost is the pixels it covers on
// screen, its part inside the window at its width; a long link across a
// dense middle is what fills a frame (EA14a). The budget is in those pixels,
// and fits the machine: the GPU's timer measures what a pixel of link costs
// on it, from a small drawing of known size (graph-gl.ts), and the budget is
// what TARGET_MS buys. A link's other costs, its corners and the passes a
// tag's dashed lines take, don't shrink as links fade, so a frame's own time
// would read them as pixels and fade far more than it saves.

import { edgeDrawn, nodeDrawn } from './graph-fades.js'
import type { GraphCamera, GraphScene, GraphViewport } from './graph-scene.js'

/** Past this many nodes on screen the links draw across frames (your answer of 2026-11-10). */
export const LIVE_NODES_MOST = 400_000
/** Back to live links below this, so the camera at the edge doesn't flip between the two. */
export const LIVE_NODES_BACK = 360_000
/** The frames the kept picture's links may take. */
export const KEPT_FRAMES = 4
/** The sample's size: every edge and node below it. */
const SAMPLE_SIZE = 16_384

/** What the pixels the links cover may take of a frame on the GPU, in ms. */
export const TARGET_MS = 6
/** The budget where the GPU has no timer, and until it has measured, in pixels. */
export const DEFAULT_PX = 24_000_000
/** The measures taken; the cheapest stands, the GPU's clock up to speed. */
export const MEASURES = 5
/**
 * The least the budget falls to: evalspace's links cover about half a million
 * pixels in its fitted view, so its graph never fades on any machine.
 */
export const LEAST_PX = 4_000_000
const MOST_PX = 2_000_000_000

/** A fixed sample of a build's edges and nodes. */
export interface LodSample {
  edges: Int32Array
  nodes: Int32Array
  /** What one sampled edge, and one sampled node, stand for. */
  edgeScale: number
  nodeScale: number
}

function strided(count: number, size: number): Int32Array {
  if (count <= size) return Int32Array.from({ length: count }, (_, i) => i)
  // Evenly spread, each pick jittered inside its stride by a fixed sequence,
  // so a pattern in the order (a tile of the graph, a run of one tag) can't
  // line up with the stride.
  const out = new Int32Array(size)
  const stride = count / size
  let jitter = 0.5
  for (let i = 0; i < size; i++) {
    jitter = (jitter + 0.6180339887498949) % 1
    out[i] = Math.min(count - 1, Math.floor((i + jitter) * stride))
  }
  return out
}

export function lodSample(edgeCount: number, nodeCount: number, size = SAMPLE_SIZE): LodSample {
  const edges = strided(edgeCount, size)
  const nodes = strided(nodeCount, size)
  return {
    edges,
    nodes,
    edgeScale: edges.length === 0 ? 0 : edgeCount / edges.length,
    nodeScale: nodes.length === 0 ? 0 : nodeCount / nodes.length,
  }
}

/** The lengths a histogram bucket holds: four to an octave, from a pixel up. */
const PER_OCTAVE = 4
const BUCKETS = 72
const bucketFloor = (b: number): number => 2 ** (b / PER_OCTAVE)

/** What a frame's screen holds, estimated from the sample. */
export interface ScreenLoad {
  /** Nodes on screen, shown. */
  nodes: number
  /** The pixels every shown link would cover. */
  fill: number
  /** By length on screen (four buckets to an octave), the pixels the sample's links in it cover. */
  buckets: Float64Array
  /** What one sampled edge stands for. */
  scale: number
}

/**
 * Reads the sample at a camera: each shown edge's length on screen (its
 * ends', whole, which is what the shader fades by) and the pixels its part
 * inside the window covers at `width` device pixels.
 */
export function screenLoad(
  scene: GraphScene,
  sample: LodSample,
  camera: GraphCamera,
  view: GraphViewport,
  width: number,
): ScreenLoad {
  const { k, x: tx, y: ty } = camera
  const dpr = view.dpr
  const W = view.width * dpr
  const H = view.height * dpr
  const across = Math.max(width, 1) + 2
  const buckets = new Float64Array(BUCKETS)
  let fill = 0
  for (let s = 0; s < sample.edges.length; s++) {
    const e = Number(sample.edges[s])
    if (!edgeDrawn(scene, e)) continue
    const a = Number(scene.source[e])
    const b = Number(scene.target[e])
    const x0 = (Number(scene.x[a]) * k + tx) * dpr
    const y0 = (Number(scene.y[a]) * k + ty) * dpr
    const x1 = (Number(scene.x[b]) * k + tx) * dpr
    const y1 = (Number(scene.y[b]) * k + ty) * dpr
    const inside = clippedLength(x0, y0, x1, y1, W, H)
    if (inside < 0) continue
    const cost = (inside + 2) * across
    const len = Math.hypot(x1 - x0, y1 - y0)
    const bucket = len <= 1 ? 0 : Math.min(BUCKETS - 1, Math.floor(Math.log2(len) * PER_OCTAVE))
    buckets[bucket] = Number(buckets[bucket]) + cost
    fill += cost
  }
  let nodes = 0
  for (let s = 0; s < sample.nodes.length; s++) {
    const i = Number(sample.nodes[s])
    if (!nodeDrawn(scene, i)) continue
    const sx = (Number(scene.x[i]) * k + tx) * dpr
    const sy = (Number(scene.y[i]) * k + ty) * dpr
    if (sx >= 0 && sy >= 0 && sx <= W && sy <= H) nodes++
  }
  return { nodes: nodes * sample.nodeScale, fill: fill * sample.edgeScale, buckets, scale: sample.edgeScale }
}

/**
 * The length of a segment's part inside [0, W] × [0, H] (Liang–Barsky), or
 * -1 when none of it is.
 */
export function clippedLength(x0: number, y0: number, x1: number, y1: number, W: number, H: number): number {
  const dx = x1 - x0
  const dy = y1 - y0
  let t0 = 0
  let t1 = 1
  const edge = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  if (!edge(-dx, x0) || !edge(dx, W - x0) || !edge(-dy, y0) || !edge(dy, H - y0)) return -1
  return (t1 - t0) * Math.hypot(dx, dy)
}

/** How links fade: from `start` to `end` pixels on screen; `end` 0 when none fade. */
export interface LinkFade {
  start: number
  end: number
  /** The pixels the links that draw cover, estimated. */
  fill: number
}

export const NO_FADE: LinkFade = { start: 0, end: 0, fill: 0 }

/**
 * The fade that brings what the links cover within `budget` pixels: the
 * longest go first. Nothing fades while everything fits. Past that, `end`
 * is the length the budget reaches, found inside its bucket so it moves
 * smoothly with the camera, and the fade ramps in from `end` as far down as
 * half of it the further the screen is over the budget, so a link starts to
 * fade the moment the screen passes the budget, by a hair.
 */
export function linkFade(load: ScreenLoad, budget: number): LinkFade {
  if (load.fill <= budget) return { start: 0, end: 0, fill: load.fill }
  const want = budget / load.scale
  let before = 0
  for (let b = 0; b < BUCKETS; b++) {
    const here = Number(load.buckets[b])
    if (before + here < want) {
      before += here
      continue
    }
    const part = here > 0 ? (want - before) / here : 0
    const end = b === 0 ? part : bucketFloor(b) * 2 ** (part / PER_OCTAVE)
    const over = Math.min(1, Math.max(0, budget / load.fill))
    const ramp = 0.5 + 0.5 * over
    return { start: end * ramp, end: Math.max(end, 1e-3), fill: budget }
  }
  return { start: 0, end: 0, fill: load.fill }
}

/**
 * The links' budget on this machine: the pixels TARGET_MS of the GPU's time
 * covers, from MEASURES timed drawings of known size (the
 * `EXT_disjoint_timer_query_webgl2` extension), the cheapest standing, since
 * an idle GPU's first work runs slow. Where the GPU has no timer it stays at
 * DEFAULT_PX. One per window: the GPU is the window's.
 */
export class LinkBudget {
  px = DEFAULT_PX
  private costs: number[] = []

  /** It wants another measure. */
  get measuring(): boolean {
    return this.costs.length < MEASURES
  }

  /** A measure: the GPU took `ms` to draw links covering `fill` pixels. */
  measured(ms: number, fill: number): void {
    if (!(ms > 0) || !(fill > 0)) return
    this.costs.push(ms / fill)
    const cheapest = Math.min(...this.costs)
    this.px = Math.min(MOST_PX, Math.max(LEAST_PX, TARGET_MS / cheapest))
  }
}

export const linkBudget = new LinkBudget()
