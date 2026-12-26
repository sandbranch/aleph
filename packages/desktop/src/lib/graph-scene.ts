// The scene the graph's canvas draws (docs/plans/graph-canvas.md): the
// simulation's nodes and edges as parallel arrays in simulation order, their
// resolved colours, and the highlight, search, focus and visibility state.
// GraphView fills it and keeps it current; `paintGraph` (graph-canvas.ts)
// draws it, and `nodeAt` (graph-hit.ts) reads it for the pointer.

import { noFades, type GraphFades } from './graph-fades.js'
import { LABEL_REF_PX, labelScreenPx, nodeScreenScale } from './graph-labels.js'

export interface GraphCamera {
  k: number
  x: number
  y: number
}

export interface GraphViewport {
  width: number
  height: number
  dpr: number
}

/** A raised node or edge: above the veils, its colour fading between rest (0) and lit (1). */
export interface RaisedState {
  /** In the highlight now. Off, it fades back and goes under once the veils are gone. */
  lit: boolean
  /** The colour fade's progress, 0 rest to 1 lit. */
  t: number
}

/** What a line says once its fields are read (docs/plans/graph-line-names.md). */
export interface LineMark {
  /** The fields' names, from the block that holds them, and from the value, each as wide as it is at LABEL_REF_PX. */
  own: string
  ownWidth: number
  other: string
  otherWidth: number
  /** Whether the last frame found room for the name. */
  room: boolean
  /** The fades, 0 to 1: the arrowhead's since its line was read, the name's as it finds room and loses it. */
  head: number
  name: number
  /** On its way out while its line stays: Show properties went off on a line a link joins too. */
  leaving?: boolean
}

export interface GraphScene {
  // Nodes.
  count: number
  /** World positions, copied from the simulation before each frame. */
  x: Float64Array
  y: Float64Array
  /** World radius. */
  r: Float64Array
  /** 1 for a tag node (a ring), 0 for a block (a disc). */
  tag: Uint8Array
  /** Hidden by a switch: not hit, and not drawn once its fade out is over (`fades`). */
  hidden: Uint8Array
  /** The label's lines, wrapped at LABEL_REF_PX. */
  lines: string[][]
  /** The label's widest line at LABEL_REF_PX. */
  width: Float64Array
  /** The zoom from which the label has room; Infinity when it never does, or isn't placed. */
  labelZoom: Float64Array
  /** The label's place in the order of importance, 0 the most important. */
  rank: Int32Array
  /**
   * A busy node's links the local graph leaves out (EA14e), written as its
   * label's last line ("+707") in the faint ink; 0 for every other node.
   */
  more: Int32Array
  /**
   * The paints the colours below name, resolved, each once (`paintId`): a
   * node's and an edge's colours are indices into it. Strings a node, the
   * drawing's first frame looked each up by its text, 5 million lookups and
   * 230 ms at a million nodes (EA14d, part 6).
   */
  palette: string[]
  paletteIds: Map<string, number>
  /** A disc's fill or a ring's stroke at rest, into `palette`. */
  fill: Uint16Array
  /** The same, lit: the tint, or the accent. The label takes it too. */
  fillHi: Uint16Array

  // Edges.
  edgeCount: number
  source: Int32Array
  target: Int32Array
  /** 1 for a tag edge, drawn dashed. */
  dashed: Uint8Array
  /** Hidden by a switch. */
  edgeHidden: Uint8Array
  /** A solid edge's stroke at rest and lit, into `palette`; `NO_PAINT` for a gradient edge, whose stops follow. */
  stroke: Uint16Array
  strokeHi: Uint16Array
  stopA: Uint16Array
  stopB: Uint16Array
  stopAHi: Uint16Array
  stopBHi: Uint16Array

  // State.
  /** The veils' progress, 0 to 1. */
  dim: number
  /** What the highlight raised above the veils, by index. */
  raisedNodes: Map<number, RaisedState>
  raisedEdges: Map<number, RaisedState>
  /** The node whose highlight rose last, -1 before any: a line lifted from its value's end reads from there. */
  litNode: number
  /** What the lines lifted, and those on screen zoomed in, say: by index, each once its fields are read. */
  lineMarks: Map<number, LineMark>
  /** The node under the pointer, or -1: a hovered tag ring thickens. */
  hoveredNode: number
  /** "Show in graph"'s node for a few seconds, the local graph's focus while it shows; -1 for none. Its ring and label in the accent. */
  focusedNode: number
  /** The search's matches, or null while not searching. */
  matches: Set<number> | null
  /** What a switch just showed, fading in, and what it hid, drawn while it fades out (lib/graph-fades.ts). */
  fades: GraphFades
  /** The tuning panel's values. */
  fadeZoom: number
  nodeSize: number
  linkWidth: number
}

export function createScene(count: number, edgeCount: number, fadeZoom: number): GraphScene {
  return {
    count,
    x: new Float64Array(count),
    y: new Float64Array(count),
    r: new Float64Array(count),
    tag: new Uint8Array(count),
    hidden: new Uint8Array(count),
    lines: Array.from({ length: count }, () => ['']),
    width: new Float64Array(count),
    labelZoom: new Float64Array(count).fill(Infinity),
    rank: Int32Array.from({ length: count }, (_, i) => i),
    more: new Int32Array(count),
    palette: [],
    paletteIds: new Map(),
    fill: new Uint16Array(count),
    fillHi: new Uint16Array(count),
    edgeCount,
    source: new Int32Array(edgeCount),
    target: new Int32Array(edgeCount),
    dashed: new Uint8Array(edgeCount),
    edgeHidden: new Uint8Array(edgeCount),
    stroke: new Uint16Array(edgeCount).fill(NO_PAINT),
    strokeHi: new Uint16Array(edgeCount).fill(NO_PAINT),
    stopA: new Uint16Array(edgeCount),
    stopB: new Uint16Array(edgeCount),
    stopAHi: new Uint16Array(edgeCount),
    stopBHi: new Uint16Array(edgeCount),
    dim: 0,
    fades: noFades(count, edgeCount),
    raisedNodes: new Map(),
    raisedEdges: new Map(),
    litNode: -1,
    lineMarks: new Map(),
    hoveredNode: -1,
    focusedNode: -1,
    matches: null,
    fadeZoom,
    nodeSize: 1,
    linkWidth: 1,
  }
}

/** No paint: a gradient edge's stroke. */
export const NO_PAINT = 0xffff

/** A paint's index in the scene's palette, added the first time it's named. */
export function paintId(scene: GraphScene, css: string): number {
  const known = scene.paletteIds.get(css)
  if (known !== undefined) return known
  const id = scene.palette.length
  if (id >= NO_PAINT) throw new Error('the graph names more paints than its palette holds')
  scene.palette.push(css)
  scene.paletteIds.set(css, id)
  return id
}

/** The palette emptied, for a repaint to name its paints again. */
export function clearPalette(scene: GraphScene): void {
  scene.palette = []
  scene.paletteIds = new Map()
}

/** A paint by its index; null for `NO_PAINT`. */
export function paintOf(scene: GraphScene, id: number): string | null {
  return id === NO_PAINT ? null : scene.palette[id] ?? null
}

/** The screen measures at a zoom: a node body's scale and a label's font size. */
export interface ScreenMeasures {
  /** Screen pixels per world unit of a node body (the semantic zoom times the size slider). */
  s: number
  /** A label's font size on screen. */
  px: number
  /** A label width measured at LABEL_REF_PX, to screen. */
  labelScale: number
}

export function screenMeasures(k: number, nodeSize: number): ScreenMeasures {
  const px = labelScreenPx(k)
  return { s: nodeScreenScale(k) * nodeSize, px, labelScale: px / LABEL_REF_PX }
}

