// The window's copy of the kept graph (EA14b,
// docs/plans/ea14-the-graph-at-a-million.md, §1): each node's and each edge's
// record by slot, as the main process keeps them (`graph-kept.ts`), opened
// whole (`open_graph`) and kept by each change set's `graph` part, which says
// how each slot it changed stands now. Labels and ids are asked by slot.

import type { GraphDelta, GraphOpen } from '@aleph/shared'
import { GRAPH_CHUNK, GRAPH_EDGE_WORDS, GRAPH_NODE_WORDS } from '@aleph/shared'

export class HeldGraph {
  /** Node records, `GRAPH_NODE_WORDS` words a slot: kind and tag as integers. */
  nodes: Int32Array
  /** The same bytes as floats: a slot's x and y at words 2 and 3, NaN for no place. */
  places: Float32Array
  /** Edge records, `GRAPH_EDGE_WORDS` words a slot. */
  edges: Int32Array
  /** One past the highest node slot and edge slot held; a slot below may be empty (kind 0). */
  nodeSlots: number
  edgeSlots: number
  readonly tags: string[]
  /** The last change set the copy holds. */
  seq: number

  constructor(open: GraphOpen) {
    const nodeBytes = new Uint8Array(Math.max(open.nodes.length * GRAPH_CHUNK, open.nodeSlots) * GRAPH_NODE_WORDS * 4)
    open.nodes.forEach((chunk, i) => nodeBytes.set(chunk, i * GRAPH_CHUNK * GRAPH_NODE_WORDS * 4))
    this.nodes = new Int32Array(nodeBytes.buffer)
    this.places = new Float32Array(nodeBytes.buffer)
    const edgeBytes = new Uint8Array(Math.max(open.edges.length * GRAPH_CHUNK, open.edgeSlots) * GRAPH_EDGE_WORDS * 4)
    open.edges.forEach((chunk, i) => edgeBytes.set(chunk, i * GRAPH_CHUNK * GRAPH_EDGE_WORDS * 4))
    this.edges = new Int32Array(edgeBytes.buffer)
    this.nodeSlots = open.nodeSlots
    this.edgeSlots = open.edgeSlots
    this.tags = [...open.tags]
    this.seq = open.seq
  }

  /**
   * A change set's part, applied: false when the graph was built again and
   * is to be opened whole.
   */
  apply(seq: number, delta: GraphDelta): boolean {
    if (seq <= this.seq) return true
    this.seq = seq
    if (delta.whole === true) return false
    for (const [index, tag] of delta.tags) this.tags[index] = tag
    for (let i = 0; i < delta.nodes.length; i += 5) {
      const slot = Number(delta.nodes[i])
      this.holdNode(slot)
      const at = slot * GRAPH_NODE_WORDS
      this.nodes[at] = Number(delta.nodes[i + 1])
      this.nodes[at + 1] = Number(delta.nodes[i + 2])
      this.places[at + 2] = Number(delta.nodes[i + 3])
      this.places[at + 3] = Number(delta.nodes[i + 4])
    }
    // A run of the whole graph's places: node chunks as stored (EA14d, part 5).
    for (const [chunk, data] of delta.chunks ?? []) {
      const first = chunk * GRAPH_CHUNK
      const count = data.byteLength / 4 / GRAPH_NODE_WORDS
      this.roomFor(first + count - 1)
      new Uint8Array(this.nodes.buffer).set(data, first * GRAPH_NODE_WORDS * 4)
      for (let slot = first + count - 1; slot >= first && slot >= this.nodeSlots; slot--) {
        if (this.nodes[slot * GRAPH_NODE_WORDS] !== 0) {
          this.nodeSlots = slot + 1
          break
        }
      }
    }
    for (let i = 0; i < delta.edges.length; i += 4) {
      const slot = Number(delta.edges[i])
      this.holdEdge(slot)
      this.edges.set([Number(delta.edges[i + 1]), Number(delta.edges[i + 2]), Number(delta.edges[i + 3])], slot * GRAPH_EDGE_WORDS)
    }
    return true
  }

  /** Room for a node slot, the arrays doubled when it lies past them. */
  private holdNode(slot: number): void {
    if (slot >= this.nodeSlots) this.nodeSlots = slot + 1
    this.roomFor(slot)
  }

  private roomFor(slot: number): void {
    if ((slot + 1) * GRAPH_NODE_WORDS <= this.nodes.length) return
    const bytes = new Uint8Array(Math.max(this.nodes.length * 2, (slot + 1) * GRAPH_NODE_WORDS, GRAPH_CHUNK * GRAPH_NODE_WORDS) * 4)
    bytes.set(new Uint8Array(this.nodes.buffer))
    this.nodes = new Int32Array(bytes.buffer)
    this.places = new Float32Array(bytes.buffer)
  }

  private holdEdge(slot: number): void {
    if (slot >= this.edgeSlots) this.edgeSlots = slot + 1
    if ((slot + 1) * GRAPH_EDGE_WORDS <= this.edges.length) return
    const edges = new Int32Array(Math.max(this.edges.length * 2, (slot + 1) * GRAPH_EDGE_WORDS, GRAPH_CHUNK * GRAPH_EDGE_WORDS))
    edges.set(this.edges)
    this.edges = edges
  }
}

/**
 * What the Graph's scene is built from (EA14d, part 3): the copy's nodes and
 * edges in slot order, each node by its index, with no id or label, which
 * the Graph reads by slot as it needs them (`graph-names.ts`).
 */
export interface GraphShape {
  /** The last change set the copy held: places found on the shape name it (`GraphPlaces`). */
  seq: number
  /** Each node's slot, by index; each slot's index, -1 for none. */
  slots: Int32Array
  indexOf: Int32Array
  /** Each node's kind (`GRAPH_NODE_BLOCK`, `_TAG`, `_DAY`), its tag's index in `tags` or -1, and its edges' count. */
  kind: Uint8Array
  tag: Int32Array
  degree: Int32Array
  /** Its saved place, NaN for none. */
  x: Float64Array
  y: Float64Array
  /** Each edge's ends, by node index, and kind (`GRAPH_EDGE_LINK`, `_SUPERTAG`). */
  source: Int32Array
  target: Int32Array
  edgeKind: Uint8Array
  /** Each edge's slot. */
  edgeSlots: Int32Array
  /** Each node's neighbours, once each: `neighbours` from `firstNeighbour[i]` up to `firstNeighbour[i + 1]`. */
  firstNeighbour: Int32Array
  neighbours: Int32Array
  readonly tags: readonly string[]
}

/** A copy's shape, its empty slots left out. */
export function shapeOf(held: HeldGraph): GraphShape {
  const indexOf = new Int32Array(held.nodeSlots).fill(-1)
  let n = 0
  for (let slot = 0; slot < held.nodeSlots; slot++) {
    if (held.nodes[slot * GRAPH_NODE_WORDS] !== 0) indexOf[slot] = n++
  }
  const slots = new Int32Array(n)
  const kind = new Uint8Array(n)
  const tag = new Int32Array(n)
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  for (let slot = 0; slot < held.nodeSlots; slot++) {
    const i = Number(indexOf[slot])
    if (i < 0) continue
    const at = slot * GRAPH_NODE_WORDS
    slots[i] = slot
    kind[i] = Number(held.nodes[at])
    tag[i] = Number(held.nodes[at + 1])
    x[i] = Number(held.places[at + 2])
    y[i] = Number(held.places[at + 3])
  }
  const ends: number[] = []
  const kinds: number[] = []
  const at: number[] = []
  for (let slot = 0; slot < held.edgeSlots; slot++) {
    const w = slot * GRAPH_EDGE_WORDS
    const k = Number(held.edges[w + 2])
    if (k === 0) continue
    const s = indexOf[Number(held.edges[w])] ?? -1
    const t = indexOf[Number(held.edges[w + 1])] ?? -1
    if (s < 0 || t < 0) continue
    ends.push(s, t)
    kinds.push(k)
    at.push(slot)
  }
  const { source, target } = edgeColumns(ends)
  const { degree, firstNeighbour, neighbours } = adjacency(n, source, target)
  return {
    seq: held.seq,
    slots,
    indexOf,
    kind,
    tag,
    degree,
    x,
    y,
    source,
    target,
    edgeKind: Uint8Array.from(kinds),
    edgeSlots: Int32Array.from(at),
    firstNeighbour,
    neighbours,
    tags: [...held.tags],
  }
}

/**
 * The shape without the lines `hides` names by slot, for a walk that goes by
 * the lines that show. Every node stays, at its index and of its size.
 */
export function withoutLines(shape: GraphShape, hides: (slot: number) => boolean): GraphShape {
  const kept: number[] = []
  shape.edgeSlots.forEach((slot, e) => {
    if (!hides(slot)) kept.push(e)
  })
  const source = Int32Array.from(kept, (e) => Number(shape.source[e]))
  const target = Int32Array.from(kept, (e) => Number(shape.target[e]))
  const { firstNeighbour, neighbours } = adjacency(shape.slots.length, source, target)
  return {
    ...shape,
    source,
    target,
    edgeKind: Uint8Array.from(kept, (e) => Number(shape.edgeKind[e])),
    edgeSlots: Int32Array.from(kept, (e) => Number(shape.edgeSlots[e])),
    firstNeighbour,
    neighbours,
  }
}

/** The two ends of each edge, from `ends` holding them as source, target, source, target, and so on. */
export function edgeColumns(ends: readonly number[]): { source: Int32Array; target: Int32Array } {
  const m = ends.length / 2
  const source = new Int32Array(m)
  const target = new Int32Array(m)
  for (let e = 0; e < m; e++) {
    source[e] = Number(ends[2 * e])
    target[e] = Number(ends[2 * e + 1])
  }
  return { source, target }
}

/**
 * Each of `n` nodes' edges counted, and its neighbours both ways, a node
 * linked twice named once: `neighbours` from `firstNeighbour[i]` up to
 * `firstNeighbour[i + 1]`.
 */
export function adjacency(
  n: number,
  source: Int32Array,
  target: Int32Array,
): { degree: Int32Array; firstNeighbour: Int32Array; neighbours: Int32Array } {
  const m = source.length
  const degree = new Int32Array(n)
  for (let e = 0; e < m; e++) {
    degree[Number(source[e])] = Number(degree[Number(source[e])]) + 1
    degree[Number(target[e])] = Number(degree[Number(target[e])]) + 1
  }
  const firstNeighbour = new Int32Array(n + 1)
  for (let i = 0; i < n; i++) firstNeighbour[i + 1] = Number(firstNeighbour[i]) + Number(degree[i])
  const raw = new Int32Array(Number(firstNeighbour[n]))
  const fill = firstNeighbour.slice(0, n)
  for (let e = 0; e < m; e++) {
    const s = Number(source[e])
    const t = Number(target[e])
    raw[Number(fill[s])] = t
    fill[s] = Number(fill[s]) + 1
    raw[Number(fill[t])] = s
    fill[t] = Number(fill[t]) + 1
  }
  const seen = new Int32Array(n).fill(-1)
  const neighbours = new Int32Array(raw.length)
  let at = 0
  for (let i = 0; i < n; i++) {
    const from = Number(firstNeighbour[i])
    const to = Number(firstNeighbour[i + 1])
    firstNeighbour[i] = at
    for (let k = from; k < to; k++) {
      const j = Number(raw[k])
      if (seen[j] === i) continue
      seen[j] = i
      neighbours[at++] = j
    }
  }
  firstNeighbour[n] = at
  return { degree, firstNeighbour, neighbours: neighbours.slice(0, at) }
}

/** A copy's records as plain values, its empty slots left out: what the window's check compares. */
export function heldRecords(held: HeldGraph): { nodes: number[][]; edges: number[][]; tags: string[] } {
  const nodes: number[][] = []
  for (let slot = 0; slot < held.nodeSlots; slot++) {
    const at = slot * GRAPH_NODE_WORDS
    if (held.nodes[at] === 0) continue
    nodes.push([slot, Number(held.nodes[at]), Number(held.nodes[at + 1]), Number(held.places[at + 2]), Number(held.places[at + 3])])
  }
  const edges: number[][] = []
  for (let slot = 0; slot < held.edgeSlots; slot++) {
    const at = slot * GRAPH_EDGE_WORDS
    if (held.edges[at + 2] === 0) continue
    edges.push([slot, Number(held.edges[at]), Number(held.edges[at + 1]), Number(held.edges[at + 2])])
  }
  return { nodes, edges, tags: [...held.tags] }
}
