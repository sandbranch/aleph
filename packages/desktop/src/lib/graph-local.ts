// The local graph (EA14e, docs/plans/ea14-the-graph-at-a-million.md): the
// nodes within a few links of one, the focus, drawn alone and laid out
// around it (your answers of 2026-11-13). The walk goes out from the focus
// a step at a time through what the switches show, and a node with more
// than `BUSY_MOST` such links is drawn, counted, and walked no further.

import { adjacency, edgeColumns, type GraphShape } from './held-graph.js'

/** A node with more links than this, of those the switches show, stops the walk (the focus apart). */
export const BUSY_MOST = 50
/** The depths the card offers, and the one it starts at (Claude's call: depth 1 is what a hover lights). */
export const LOCAL_DEPTHS = [1, 2, 3] as const
export type LocalDepth = (typeof LOCAL_DEPTHS)[number]
export const LOCAL_DEPTH: LocalDepth = 2

/** The local graph's focus: its node's id, and the slot the window holds it by. */
export interface LocalFocus {
  id: string
  slot: number
}

/** Why a local graph is built: a new focus, a new depth or switch, or a write. */
export type LocalWhy = 'fresh' | 'reflow' | 'keep'

/**
 * A neighbourhood as a shape of its own: its nodes in slot order, as the
 * whole shape's are, each with its slot, so its label and id are read by
 * slot as the map's are, and its size from the whole graph, so a hub stays
 * one. Its places are NaN: the Graph seeds them (`seedLocal`).
 */
export interface LocalShape extends GraphShape {
  /** The focus, by its index here. */
  focus: number
  /** Each node's index in the whole shape. */
  whole: Int32Array
  /** The nodes in the walk's order, the focus first: each comes after a neighbour of its own. */
  order: Int32Array
  /** Each node's steps from the focus. */
  hop: Uint8Array
  /** A busy node's links the switches show that the local graph leaves out; 0 for every other node. */
  more: Int32Array
}

/**
 * The nodes within `depth` steps of `focus` (an index in `shape`), through
 * the nodes `shows` keeps, every edge between them. The focus is always
 * there. Its cost is the links of the nodes it takes: a busy node's are
 * counted, never followed.
 */
export function localShape(shape: GraphShape, focus: number, depth: number, shows: (i: number) => boolean): LocalShape {
  const { firstNeighbour: first, neighbours } = shape
  // Each node's place in the walk, then its index here; -1 for one left out.
  const at = new Int32Array(shape.slots.length).fill(-1)
  const walk: number[] = [focus]
  const steps: number[] = [0]
  const busy: number[] = []
  at[focus] = 0
  for (let w = 0; w < walk.length; w++) {
    const i = Number(walk[w])
    if (i !== focus) {
      let shown = 0
      for (let k = Number(first[i]); k < Number(first[i + 1]); k++) if (shows(Number(neighbours[k]))) shown++
      if (shown > BUSY_MOST) {
        busy.push(i)
        continue
      }
    }
    if (Number(steps[w]) >= depth) continue
    for (let k = Number(first[i]); k < Number(first[i + 1]); k++) {
      const j = Number(neighbours[k])
      if (at[j] !== -1 || !shows(j)) continue
      at[j] = walk.length
      walk.push(j)
      steps.push(Number(steps[w]) + 1)
    }
  }

  // In slot order, as the whole shape's nodes are.
  const n = walk.length
  const whole = Int32Array.from(walk).sort()
  const hop = new Uint8Array(n)
  const walkAt = Int32Array.from(walk)
  for (let k = 0; k < n; k++) at[Number(whole[k])] = k
  const order = walkAt.map(i => Number(at[i]))
  walk.forEach((i, w) => {
    hop[Number(at[i])] = Number(steps[w])
  })
  const slots = new Int32Array(n)
  const indexOf = new Int32Array(shape.indexOf.length).fill(-1)
  const kind = new Uint8Array(n)
  const tag = new Int32Array(n)
  const degree = new Int32Array(n)
  for (let k = 0; k < n; k++) {
    const i = Number(whole[k])
    slots[k] = Number(shape.slots[i])
    indexOf[Number(slots[k])] = k
    kind[k] = Number(shape.kind[i])
    tag[k] = Number(shape.tag[i])
    degree[k] = Number(shape.degree[i])
  }
  const more = new Int32Array(n)
  for (const i of busy) {
    let left = 0
    for (let k = Number(first[i]); k < Number(first[i + 1]); k++) {
      const j = Number(neighbours[k])
      if (at[j] === -1 && shows(j)) left++
    }
    more[Number(at[i])] = left
  }

  // Every edge between two nodes it holds, in the whole shape's order.
  const ends: number[] = []
  const kinds: number[] = []
  const edges: number[] = []
  for (let e = 0; e < shape.source.length; e++) {
    const a = Number(at[Number(shape.source[e])])
    const b = Number(at[Number(shape.target[e])])
    if (a === -1 || b === -1) continue
    ends.push(a, b)
    kinds.push(Number(shape.edgeKind[e]))
    edges.push(Number(shape.edgeSlots[e]))
  }
  const { source, target } = edgeColumns(ends)
  const { firstNeighbour, neighbours: near } = adjacency(n, source, target)
  return {
    seq: shape.seq,
    slots,
    indexOf,
    kind,
    tag,
    degree,
    x: new Float64Array(n).fill(NaN),
    y: new Float64Array(n).fill(NaN),
    source,
    target,
    edgeKind: Uint8Array.from(kinds),
    edgeSlots: Int32Array.from(edges),
    firstNeighbour,
    neighbours: near,
    tags: shape.tags,
    focus: at[focus],
    whole,
    order,
    hop,
    more,
  }
}

/** Where each node of a local graph starts, and which of them stood somewhere before. */
export interface LocalSeeds {
  x: Float64Array
  y: Float64Array
  /** 1 for a node `prior` placed. */
  known: Uint8Array
}

/**
 * Where each node starts: where it stood before (`prior`, by slot: on the
 * map as the local graph opens, in the last local graph at a new focus or a
 * new depth); else beside the nodes that came before it in the walk, `away`
 * from one at an angle its slot's hash gives, at the middle of several. A
 * focus that stood nowhere starts at the origin.
 */
export function seedLocal(
  local: LocalShape,
  prior: (slot: number) => readonly [number, number] | null,
  hash: (slot: number) => number,
  away: number,
): LocalSeeds {
  const n = local.slots.length
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  const known = new Uint8Array(n)
  const seeded = new Uint8Array(n)
  for (const i of local.order) {
    const slot = Number(local.slots[i])
    const was = prior(slot)
    seeded[i] = 1
    if (was !== null && Number.isFinite(was[0]) && Number.isFinite(was[1])) {
      x[i] = was[0]
      y[i] = was[1]
      known[i] = 1
      continue
    }
    let sx = 0
    let sy = 0
    let count = 0
    for (let k = Number(local.firstNeighbour[i]); k < Number(local.firstNeighbour[i + 1]); k++) {
      const j = Number(local.neighbours[k])
      if (seeded[j] === 0 || j === i) continue
      sx += Number(x[j])
      sy += Number(y[j])
      count++
    }
    if (count === 0) continue
    const h = hash(slot)
    const angle = ((h & 0xffff) / 0xffff) * Math.PI * 2
    const r = count === 1 ? away : away * 0.25
    x[i] = sx / count + Math.cos(angle) * r
    y[i] = sy / count + Math.sin(angle) * r
  }
  return { x, y, known }
}
