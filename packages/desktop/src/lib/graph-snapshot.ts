import type { GraphEdgeKind, GraphNodeKind } from '@aleph/shared'
import type { GraphLod } from './graph-gl.js'
import type { GraphCamera } from './graph-scene.js'

/**
 * The scene as drawn, for probes and specs, exposed on `.graph-view` as
 * `__graph()` the way the outliner exposes `__rows` (VZ1).
 */
export interface GraphSnapshot {
  camera: GraphCamera
  /** The layout still running: false once it has settled, and while the view hides. */
  settling: boolean
  /** The veils' progress, 0 to 1. */
  dim: number
  hovered: string | null
  searching: boolean
  /** The level of detail the last frame took (EA14c, part 6). */
  lod: GraphLod
  /**
   * How many times the places the GPU's drawing reads have changed: a probe
   * sampling each frame tells by it the frames on which the drawn nodes
   * moved, beside `nodes`' places, which the labels are drawn at.
   */
  placesDrawn: number
  nodes: Array<{
    id: string
    kind: GraphNodeKind
    tag: string | null
    /** World position. */
    x: number
    y: number
    /** Screen position and radius. */
    sx: number
    sy: number
    sr: number
    hidden: boolean
    /** In the highlight. */
    lit: boolean
    /** Above the veils, lit or fading back. */
    raised: boolean
    match: boolean
    focused: boolean
    /** A disc's fill or a ring's stroke at rest, and lit. */
    fill: string
    fillHi: string
    label: {
      lines: string[]
      opacity: number
      /** The font size on screen. */
      px: number
      left: number
      top: number
      width: number
      height: number
    }
  }>
  edges: Array<{
    source: string
    target: string
    kind: GraphEdgeKind
    hidden: boolean
    lit: boolean
    /** What the line says (docs/plans/graph-line-names.md): its name where it has room, how far in it is, and its arrowhead's opacity; null for a line that says nothing. */
    says: { name: string | null; opacity: number; head: number } | null
    /** A solid edge's stroke at rest, or null for a gradient edge. */
    stroke: string | null
    /** A gradient edge's stops at rest. */
    stops: [string, string] | null
  }>
}
