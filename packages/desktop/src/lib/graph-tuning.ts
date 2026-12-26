import { LABEL_MIN_ZOOM } from './graph-labels.js'
import type { LayoutForces } from './graph-layout.js'
import type { SettleForces } from './graph-settle.js'

// The tuning sliders (TASKS.md, 2026-10-01): the graph's constants, exposed
// Obsidian-style while their values are being chosen, and probably removed
// once they settle. `fadeZoom` is the zoom below which no label shows; the
// rest are the layout's forces and the drawing's sizes. The defaults are
// today's behaviour, and the values persist locally so a tuning session
// survives a relaunch.
export interface GraphTuning {
  fadeZoom: number
  nodeSize: number
  linkWidth: number
  centreForce: number
  repelForce: number
  linkForce: number
  linkDistance: number
}
export const DEFAULT_TUNING: GraphTuning = {
  fadeZoom: LABEL_MIN_ZOOM,
  nodeSize: 1,
  linkWidth: 1,
  centreForce: 0,
  repelForce: 7.3,
  linkForce: 0.4,
  linkDistance: 70,
}
export const TUNING_KEY = 'graph-tuning'
export function loadTuning(): GraphTuning {
  try {
    const raw = globalThis.localStorage?.getItem(TUNING_KEY)
    if (raw) return { ...DEFAULT_TUNING, ...(JSON.parse(raw) as Partial<GraphTuning>) }
  } catch {
    // why: unreadable or unavailable; the defaults stand.
  }
  return { ...DEFAULT_TUNING }
}
// `force`: the slider changes the layout, so moving it re-settles the
// layout live; the others change only the drawing and apply on the spot.
export const TUNING_SLIDERS: Array<{ key: keyof GraphTuning; label: string; min: number; max: number; step: number; force: boolean }> = [
  { key: 'fadeZoom', label: 'Text fade threshold', min: 0.2, max: 3, step: 0.05, force: false },
  { key: 'nodeSize', label: 'Node size', min: 0.5, max: 3, step: 0.05, force: true },
  { key: 'linkWidth', label: 'Link thickness', min: 0.5, max: 3, step: 0.05, force: false },
  { key: 'centreForce', label: 'Centre force', min: 0, max: 1, step: 0.01, force: true },
  { key: 'repelForce', label: 'Repel force', min: 0, max: 20, step: 0.25, force: true },
  { key: 'linkForce', label: 'Link force', min: 0, max: 1, step: 0.01, force: true },
  { key: 'linkDistance', label: 'Link distance', min: 30, max: 400, step: 2, force: true },
]

/**
 * The tuning's forces in cosmos.gl's terms, tuned to measures (part 1d, your
 * answer of 2026-11-11; docs/plans/ea14-the-graph-at-a-million.md): at
 * today's sliders, cosmos.gl's repulsion 32 spreads evalspace's graph as wide
 * as today's layout, its linked neighbours nearer than today's; each link's
 * rest length is the same, where cosmos.gl's default varies it by up to a
 * fifth. Then a finish parts the discs it leaves piled up (`FINISH`). A
 * smaller graph takes a stronger repulsion (`repulsionBySize`), for the
 * `count` nodes a run moves.
 */
export function cosmosForces(t: GraphTuning, decay: number, count: number): LayoutForces {
  return {
    linkDistance: t.linkDistance,
    linkSpring: t.linkForce / 0.4,
    repulsion: (t.repelForce / 7.3) * 32 * repulsionBySize(count),
    gravity: 0.1 + t.centreForce,
    centre: 0,
    friction: 0.85,
    decay,
    collision: 1,
    padding: 3,
    linkVariation: [1, 1],
  }
}

// cosmos.gl's repulsion by the graph's size (#2066). The finish's d3-force
// pushes two nodes apart only within `distanceMax` of each other, 400 world
// units at today's sliders, and cosmos.gl's pushes every pair. Part 1d's 32
// matched the two on evalspace's 2,370 nodes, where most pairs are out of
// d3's reach. On a smaller graph more of it is within that reach, so the
// finish held it wider than the run did: a switch drew the graph in to about
// half its spread, and the finish spread it out again, two moves. Measured
// through a switch of Show tags (the drawn graph's narrowest spread, then its
// spread at rest, in world units), before: 101 and 178 at 26 nodes, 123 and
// 265 at 100, 193 and 350 at 480.
//
// So the repulsion grows as the graph shrinks, by evalspace's count over the
// graph's to the power 0.75: the strongest that, on these graphs, never
// spreads a graph wider than the finish holds it. At 480 nodes that's 3.3
// times part 1d's; 4.9 spread the run 13% past the finish with the tags
// hidden, and 2.2 still drew it in. It stops at d3's own charge, 30 × the
// slider against 32 ÷ 7.3 × the slider, 6.8 times, which a graph of about 180
// nodes reaches. After, with a gliding run's faster steps (lib/graph-layout.ts):
// 177 and 186 at 26 nodes, 245 and 278 at 100, 321 and 351 at 480. At 1,200
// nodes, tag groups still draw in a little (344 and 448, where it was 269 and
// 448): cosmos.gl packs a dense group tighter than the finish at any
// repulsion that doesn't over-spread the graph with its tags hidden. From
// evalspace's size up, part 1d's tuning holds unchanged.
/** The graph's size at which part 1d tuned cosmos.gl's repulsion: evalspace's shown nodes. */
const REPULSION_TUNED_AT = 2_370
/** How fast the repulsion grows as the graph shrinks below `REPULSION_TUNED_AT`. */
const REPULSION_POWER = 0.75
/** The most it grows: d3's charge in cosmos.gl's units (`settleForces`, 30 × 7.3 ÷ 32). */
export const REPULSION_MOST = (30 * 7.3) / 32

/** cosmos.gl's repulsion for a run of `count` nodes, as a share of part 1d's tuning. */
export function repulsionBySize(count: number): number {
  return Math.min(REPULSION_MOST, Math.max(1, (REPULSION_TUNED_AT / Math.max(count, 1)) ** REPULSION_POWER))
}

/** The tuning's forces for a neighbourhood's settle: today's d3-force. */
export function settleForces(t: GraphTuning): SettleForces {
  return {
    linkDistance: t.linkDistance,
    linkStrength: t.linkForce,
    charge: -30 * t.repelForce,
    distanceMax: Math.max(400, t.linkDistance * 2),
    collidePad: 3,
  }
}
