// The graph's bulk on the GPU (docs/plans/ea14-the-graph-at-a-million.md,
// EA14c): the edges, the edge veil and the nodes, drawn with WebGL2 from the
// scene, in the order the canvas painted them. The canvas above it
// (graph-canvas.ts) keeps what is few: the labels, the node veil and what the
// highlight raised.
//
// The picture is the canvas's. Each edge is a quad and each node a square,
// and the fragment shader draws a line, a disc, a ring or a dash by its
// distance in device pixels, so their edges are as soft as the canvas's at
// every zoom. Colours go out premultiplied, as the canvas composites. A path
// the canvas stroked whole never blended with itself: solid edges of one
// paint under an alpha below 1 (a tag edge at rest, every edge a search
// fades) are drawn as their coverage into a texture that keeps the most of
// each pixel, then laid down once in their colour: four groups at a time,
// one to a channel, laid down in one pass. Edges draw by paint: the dashed
// tag edges first, under the links, then the solid links, each in the order
// its paint first appears, then the gradient ones by index.
//
// The places live in a texture the shaders read by node index, written again
// at each tick; the colours, radii and edges at a build or a change of
// colours; what a switch hides, a search matches or the highlight raised in
// one flag per node and edge, written when it changes. A layout on the GPU
// copies its places into a second texture, set aside, and the drawing takes
// it when the window's copy holds the same places, or at once while that
// read is late (`copyLayoutPlaces`, `showLayoutPlaces`): the nodes, the
// edges and the labels the canvas above draws move together.
//
// The level of detail (part 6, graph-lod.ts): a node a few pixels across is
// one GPU point, the same disc; links fade by their length on screen while
// the screen holds more of them than a frame draws; and past LIVE_NODES_MOST
// nodes on screen the links draw across frames into a kept picture, which
// follows the camera as an image while it moves and cross-fades to the next
// once it is whole.

import {
  KEPT_FRAMES,
  linkBudget,
  linkFade,
  LIVE_NODES_BACK,
  LIVE_NODES_MOST,
  lodSample,
  NO_FADE,
  screenLoad,
  type LinkFade,
  type LodSample,
} from './graph-lod.js'
import { edgeDrawn, FADE_SLOTS, nodeDrawn } from './graph-fades.js'
import type { ColorChannels, GraphPaints, Rgba } from './graph-paints.js'
import { edgeOrder, type EdgeGroup } from './graph-edge-order.js'
import { NO_PAINT, screenMeasures, type GraphCamera, type GraphScene, type GraphViewport } from './graph-scene.js'
import { clearForEdges, compile, sameCamera, LAYOUT_COPY_FS, PICTURE_FS, SCREEN_FS, SCREEN_VS, uniform, type Program } from './graph-gl-passes.js'

/** The dim a veil gives what is under it: the edge veil's and the node veil's. */
const EDGE_VEIL = 0.7
export const NODE_VEIL = 0.5
/** Under a search, what isn't a match. */
export const SEARCH_NODE_ALPHA = 0.18
export const SEARCH_EDGE_ALPHA = 0.08
/** A tag edge's rest opacity. */
export const DASHED_ALPHA = 0.8
/** A tag ring's width in body units, and under the pointer. */
export const RING_WIDTH = 2.5
export const RING_HOVER_WIDTH = 3
/** The focus ring's and a match's, in body units. */
export const FOCUS_WIDTH = 4
export const MATCH_WIDTH = 3
/**
 * The widest node drawn as one GPU point, in CSS pixels. A point leaves the
 * picture whole once its centre leaves the window, which a node this small
 * does unseen; a larger one is a square of two triangles, cut at the edge.
 * Each frame draws the nodes this small as points, then the rest as
 * squares: at a million nodes, points save 4 to 6 ms a frame on this Mac.
 */
const POINT_MOST_PX = 6

/** An edge at rest: its opacity, whatever its paint. */
export function edgeAlpha(scene: GraphScene, e: number, lit: boolean): number {
  return scene.matches !== null ? SEARCH_EDGE_ALPHA : !lit && scene.dashed[e] !== 0 ? DASHED_ALPHA : 1
}

/**
 * The edges' drawing as steps: runs drawn straight, and the solid groups
 * under an alpha below 1 four at a time, each one's coverage gathered into a
 * channel of a cleared texture, then the four laid down in one pass, in
 * order. Live, a frame runs them all; for the kept picture, a frame runs as
 * many edges as its budget holds.
 */
export type EdgeStep =
  | { kind: 'draw'; start: number; count: number }
  | { kind: 'clear' }
  | { kind: 'cover'; start: number; count: number; channel: number }
  | { kind: 'lay'; layers: Array<{ stroke: string; alpha: number }> }

/** The groups a coverage pass gathers: a texture's four channels. */
const CHANNELS = 4

export function edgeSteps(groups: readonly EdgeGroup[], searching: boolean): EdgeStep[] {
  const steps: EdgeStep[] = []
  let run: { kind: 'draw'; start: number; count: number } | null = null
  let lay: { kind: 'lay'; layers: Array<{ stroke: string; alpha: number }> } | null = null
  const closeLay = () => {
    if (lay) steps.push(lay)
    lay = null
  }
  for (const group of groups) {
    const alpha = group.stroke === null ? 1 : searching ? SEARCH_EDGE_ALPHA : group.dashed ? DASHED_ALPHA : 1
    if (group.stroke === null || alpha >= 1) {
      closeLay()
      if (run === null) {
        run = { kind: 'draw', start: group.start, count: 0 }
        steps.push(run)
      }
      run.count += group.count
      continue
    }
    run = null
    if (lay === null) {
      steps.push({ kind: 'clear' })
      lay = { kind: 'lay', layers: [] }
    }
    const current: { kind: 'lay'; layers: Array<{ stroke: string; alpha: number }> } = lay
    steps.push({ kind: 'cover', start: group.start, count: group.count, channel: current.layers.length })
    current.layers.push({ stroke: group.stroke, alpha })
    if (current.layers.length === CHANNELS) closeLay()
  }
  closeLay()
  return steps
}

/**
 * The lists the nodes' squares pass draws from, each in index order, so
 * squares overlap as they did: the tags, for their rings; and the blocks at
 * or past each of a few radii, the largest first. A frame draws the discs
 * small enough as points and the rest from the shortest list that holds
 * them; with none, every node an instance. A list longer than half the
 * nodes saves little over that, so the lists stop there.
 */
export interface NodeLists {
  /** Every list, one after another. */
  nodes: Uint32Array
  tags: { offset: number; count: number }
  /** The blocks of `radius` or more, the largest `radius` first. */
  from: Array<{ radius: number; offset: number; count: number }>
}

export function nodeLists(scene: GraphScene): NodeLists {
  const tags: number[] = []
  let most = 0
  let least = Infinity
  for (let i = 0; i < scene.count; i++) {
    if (scene.tag[i] !== 0) {
      tags.push(i)
      continue
    }
    most = Math.max(most, Number(scene.r[i]))
    least = Math.min(least, Number(scene.r[i]))
  }
  const lists: number[][] = [tags]
  const from: Array<{ radius: number; offset: number; count: number }> = []
  let offset = tags.length
  for (let radius = most / 1.25; radius > least; radius /= 1.25) {
    const list: number[] = []
    for (let i = 0; i < scene.count; i++) if (scene.tag[i] === 0 && Number(scene.r[i]) >= radius) list.push(i)
    if (list.length > scene.count / 2) break
    lists.push(list)
    from.push({ radius, offset, count: list.length })
    offset += list.length
  }
  return { nodes: Uint32Array.from(lists.flat()), tags: { offset: 0, count: tags.length }, from }
}

// A number as GLSL writes a float.
const f = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n))

/**
 * How far a line bends off the straight, at its middle, as a share of its
 * length (your answer of 2026-11-14): a slight arc, all one way, turning to
 * the same side going from the holder to the value. The shader draws the
 * parabola through both ends in `EDGE_PIECES` pieces; the canvas strokes a
 * raised line as the quadratic curve it is (`bentControl`).
 */
export const GRAPH_BEND = 0.1
/** The pieces a bent line is drawn in, each a quad of the strip. */
const EDGE_PIECES = 8
/** A bent line's length over its chord's, near enough for its dashes and its gradient. */
const BENT_LENGTH = 1 + (8 / 3) * GRAPH_BEND * GRAPH_BEND
/** The strip's vertices: each piece's two ends, one either side of the line. */
const EDGE_VERTICES = 2 * (EDGE_PIECES + 1)

/**
 * The control point of the quadratic curve a line from (xa, ya) to (xb, yb)
 * is drawn as: the chord's middle, twice the bend off it to the line's left
 * (y down), so the curve passes `GRAPH_BEND` of the length off the chord.
 */
export function bentControl(xa: number, ya: number, xb: number, yb: number): [number, number] {
  const off = 2 * GRAPH_BEND
  return [(xa + xb) / 2 - (yb - ya) * off, (ya + yb) / 2 + (xb - xa) * off]
}

/** The strip's corners: for each piece's end, its share along the line and its side. */
function edgeStrip(): Float32Array {
  const out = new Float32Array(EDGE_VERTICES * 2)
  for (let i = 0; i <= EDGE_PIECES; i++) {
    out.set([i / EDGE_PIECES, -1, i / EDGE_PIECES, 1], i * 4)
  }
  return out
}

// A node's flags.
const HIDDEN = 1
const RAISED = 2
const MATCH = 4
const FADE_BITS = 3 // from this bit, the slot of the fade a switch put it in, 0 for none (`scene.fades`, `uFades`)
// An edge's: the kept picture keeps a raised edge, which the canvas above
// draws again over the veil, so a hover doesn't draw the picture again.
const EDGE_HIDDEN = 1
const EDGE_RAISED = 2
const EDGE_FADE_BITS = 2

const COMMON = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uPos;
uniform vec2 uView;
uniform vec3 uCam;
uniform float uDpr;
vec2 placeOf(uint i) { return texelFetch(uPos, ivec2(int(i & 2047u), int(i >> 11u)), 0).xy; }
vec2 deviceOf(vec2 world) { return (world * uCam.x + uCam.yz) * uDpr; }
vec4 clipOf(vec2 device) {
  vec2 c = device / (uView * uDpr) * 2.0 - 1.0;
  return vec4(c.x, -c.y, 0.0, 1.0);
}
const vec4 AWAY = vec4(2.0, 2.0, 2.0, 1.0);
uniform float uFades[${FADE_SLOTS}];
float fadeOf(uint slot) { return slot == 0u ? 1.0 : uFades[slot]; }
`

const EDGE_VS = `${COMMON}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in uvec2 aEnds;
layout(location = 2) in vec4 aColA;
layout(location = 3) in vec4 aColB;
layout(location = 4) in uint aDashed;
layout(location = 5) in uint aSkip;
uniform float uWidth;
uniform float uSearching;
uniform uint uSkipMask;
uniform vec2 uFade;
out vec4 vColA;
out vec4 vColB;
out float vAlong;
out float vAcross;
out float vLen;
out float vAlpha;
out float vFade;
flat out uint vDashed;
void main() {
  if ((aSkip & uSkipMask) != 0u) { gl_Position = AWAY; return; }
  vec2 a = deviceOf(placeOf(aEnds.x));
  vec2 b = deviceOf(placeOf(aEnds.y));
  vec2 d = b - a;
  float len = length(d);
  float fade = fadeOf(aSkip >> ${EDGE_FADE_BITS}u);
  if (fade <= 0.0) { gl_Position = AWAY; return; }
  // Long on screen past the budget: fading from uFade.x, gone at uFade.y.
  if (uFade.y > 0.0) {
    if (len >= uFade.y) { gl_Position = AWAY; return; }
    float t = clamp((len - uFade.x) / max(uFade.y - uFade.x, 1e-3), 0.0, 1.0);
    fade *= 1.0 - t * t * (3.0 - 2.0 * t);
  }
  vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float reach = max(uWidth * uDpr, 1.0) * 0.5 + 1.0;
  // The parabola through both ends, the bend off the chord at its middle
  // (GRAPH_BEND), sampled at this corner's share t; each end reaches a pixel
  // past along the curve, for its soft cap.
  float t = aCorner.x;
  float sag = ${f(GRAPH_BEND)} * len;
  vec2 at = a + d * t + nrm * (4.0 * sag * t * (1.0 - t));
  vec2 tan = d + nrm * (4.0 * sag * (1.0 - 2.0 * t));
  float tl = length(tan);
  vec2 tdir = tl > 1e-4 ? tan / tl : dir;
  vec2 tnrm = vec2(-tdir.y, tdir.x);
  float curve = len * ${f(BENT_LENGTH)};
  float ext = t <= 0.0 ? -1.0 : t >= 1.0 ? 1.0 : 0.0;
  float along = t * curve + ext;
  float across = aCorner.y * reach;
  gl_Position = clipOf(at + tdir * ext + tnrm * across);
  vColA = aColA;
  vColB = aColB;
  vAlong = along;
  vAcross = across;
  vLen = curve;
  vDashed = aDashed;
  vFade = fade;
  vAlpha = (uSearching > 0.5 ? ${f(SEARCH_EDGE_ALPHA)} : aDashed != 0u ? ${f(DASHED_ALPHA)} : 1.0) * fade;
}`

const EDGE_FS = `#version 300 es
precision highp float;
precision highp int;
in vec4 vColA;
in vec4 vColB;
in float vAlong;
in float vAcross;
in float vLen;
in float vAlpha;
in float vFade;
flat in uint vDashed;
uniform float uWidth;
uniform float uDash;
uniform float uDpr;
uniform float uCoverOnly;
out vec4 o;
void main() {
  float w = uWidth * uDpr;
  float cover = clamp(max(w, 1.0) * 0.5 + 0.5 - abs(vAcross), 0.0, 1.0) * min(w, 1.0);
  cover *= clamp(min(vAlong, vLen - vAlong) + 0.5, 0.0, 1.0);
  if (vDashed != 0u) {
    // On for a dash, off for a dash, from the source end: the canvas's
    // dash pattern starts again at each edge's first point.
    float dash = uDash * uDpr;
    float mid = dash * 0.5;
    float d = abs(mod(vAlong, 2.0 * dash) - mid);
    d = min(d, 2.0 * dash - d);
    cover *= clamp(mid + 0.5 - d, 0.0, 1.0);
  }
  if (cover <= 0.0) discard;
  if (uCoverOnly > 0.5) { o = vec4(cover * vFade); return; }
  vec4 c = mix(vColA, vColB, clamp(vAlong / max(vLen, 1e-4), 0.0, 1.0));
  float a = c.a * vAlpha * cover;
  o = vec4(c.rgb * a, a);
}`

const NODE_VS = `${COMMON}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in uint aNode;
uniform highp sampler2D uRadius;
uniform highp sampler2D uFill;
uniform highp usampler2D uTag;
uniform highp usampler2D uFlags;
uniform int uMode;
uniform int uPoints;
uniform int uIndirect;
uniform int uSplit;
uniform float uPointMost;
uniform int uHovered;
uniform int uFocused;
uniform float uSearching;
uniform float uS;
uniform vec4 uAccent;
out vec2 vOff;
out float vR;
out float vW;
out float vReach;
out vec4 vCol;
out float vAlpha;
flat out int vRing;
flat out int vPoint;
void main() {
  // The node: a vertex's, an instance's, or one a list names.
  uint n = uIndirect == 1 ? aNode : uint(uPoints == 1 ? gl_VertexID : gl_InstanceID);
  int i = int(n);
  ivec2 cell = ivec2(int(n & 2047u), int(n >> 11u));
  bool tag = texelFetch(uTag, cell, 0).r != 0u;
  uint flags = texelFetch(uFlags, cell, 0).r;
  bool searching = uSearching > 0.5;
  bool match = (flags & ${MATCH}u) != 0u;
  bool marked = (searching && match) || i == uFocused;
  float markWidth = (searching && match ? ${f(MATCH_WIDTH)} : ${f(FOCUS_WIDTH)}) * uS;
  bool draws;
  float width = 0.0;
  vec4 fill = texelFetch(uFill, cell, 0);
  vec4 col = fill;
  if (uMode == 0) {
    draws = !tag;
  } else if (uMode == 1) {
    draws = tag;
    col = marked ? uAccent : fill;
    width = marked ? markWidth : (i == uHovered ? ${f(RING_HOVER_WIDTH)} : ${f(RING_WIDTH)}) * uS;
  } else {
    draws = !tag && marked;
    col = uAccent;
    width = markWidth;
  }
  if (!draws || (flags & ${HIDDEN | RAISED}u) != 0u) { gl_Position = AWAY; gl_PointSize = 0.0; return; }
  float r = texelFetch(uRadius, cell, 0).r * uS * uDpr;
  float w = width * uDpr;
  float reach = r + (uMode == 0 ? 0.0 : max(w, 1.0) * 0.5) + 1.0;
  // Split, the points pass draws the nodes small enough, the squares pass the rest.
  if (uSplit == 1 && (uPoints == 1) != (reach <= uPointMost)) { gl_Position = AWAY; gl_PointSize = 0.0; return; }
  vec2 centre = deviceOf(placeOf(n));
  if (uPoints == 1) {
    // One point, a square 2 * reach across: gl_PointCoord gives the
    // fragment shader the offset the quad's corners would.
    gl_Position = clipOf(centre);
    gl_PointSize = 2.0 * reach;
    vOff = vec2(0.0);
  } else {
    vec2 off = aCorner * reach;
    gl_Position = clipOf(centre + off);
    vOff = off;
  }
  vR = r;
  vW = w;
  vReach = reach;
  vCol = col;
  vAlpha = (searching && !match ? ${f(SEARCH_NODE_ALPHA)} : 1.0) * fadeOf(flags >> ${FADE_BITS}u);
  vRing = uMode == 0 ? 0 : 1;
  vPoint = uPoints;
}`

const NODE_FS = `#version 300 es
precision highp float;
in vec2 vOff;
in float vR;
in float vW;
in float vReach;
in vec4 vCol;
in float vAlpha;
flat in int vRing;
flat in int vPoint;
out vec4 o;
void main() {
  vec2 off = vPoint == 1 ? (gl_PointCoord * 2.0 - 1.0) * vReach : vOff;
  float d = length(off);
  float cover = vRing == 1
    ? clamp(max(vW, 1.0) * 0.5 + 0.5 - abs(d - vR), 0.0, 1.0) * min(vW, 1.0)
    : clamp(vR + 0.5 - d, 0.0, 1.0);
  if (cover <= 0.0) discard;
  float a = vCol.a * vAlpha * cover;
  o = vec4(vCol.rgb * a, a);
}`

const TEX_WIDTH = 2048
// Per edge in the instance buffer: its ends (2 × u32), its two colours
// (2 × 4 × u8) and its dash (u32).
const EDGE_STRIDE = 20

/** A picture of the links, kept between frames. */
interface Picture {
  texture: WebGLTexture
  frame: WebGLFramebuffer
  camera: GraphCamera
  /** What it was drawn from: all but the places, and the places. */
  key: string
  places: number
  fade: LinkFade
}

/** A kept picture being drawn, a budget of edges a frame. */
interface Drawing {
  picture: Picture
  steps: EdgeStep[]
  step: number
  /** Into the step's edges. */
  done: number
  perFrame: number
  fade: LinkFade
}

/** The level of detail a frame took, for probes and specs. */
export interface GraphLod {
  /** Links fading from `fadeStart` to `fadeEnd` pixels on screen; 0 when none fade. */
  fadeStart: number
  fadeEnd: number
  /** Links drawn across frames into a kept picture. */
  kept: boolean
  /** The kept picture still being drawn, or cross-fading in. */
  catchingUp: boolean
  /** Some nodes drawn as GPU points: those POINT_MOST_PX across or less. */
  points: boolean
  /** Nodes on screen, estimated. */
  nodesOnScreen: number
  /** The links' budget, in pixels. */
  budget: number
  /** The GPU's time for the links and for the nodes, in ms, as last timed; 0 where it has no timer. */
  linkMs: number
  nodeMs: number
}

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

/** The scene's bulk, drawn on a WebGL2 canvas. One per build of the scene. */
export class GraphLayer {
  private gl: WebGL2RenderingContext
  private scene: GraphScene
  private channels: ColorChannels
  // GPU state, made again after a lost context.
  private edgeProgram!: Program
  private nodeProgram!: Program
  private screenProgram!: Program
  private pictureProgram!: Program
  private corners!: WebGLBuffer
  /** The bent line's strip (`edgeStrip`), every edge drawn as an instance of it. */
  private edgeCorners!: WebGLBuffer
  private edgeData!: WebGLBuffer
  private edgeSkipBuffer!: WebGLBuffer
  private edgeVao!: WebGLVertexArrayObject
  // A node's radius, fill, tag and flags, in textures read by its index.
  private nodeRadius!: WebGLTexture
  private nodeFill!: WebGLTexture
  private nodeTag!: WebGLTexture
  private nodeFlagTexture!: WebGLTexture
  // The squares: every node an instance, or a list's nodes.
  private squareVao!: WebGLVertexArrayObject
  private listVao!: WebGLVertexArrayObject
  private listBuffer!: WebGLBuffer
  private pointVao!: WebGLVertexArrayObject
  private emptyVao!: WebGLVertexArrayObject
  private places!: WebGLTexture
  // The layout's copy of its places (EA14d): its program, the texture it
  // fills, set aside until the window's copy holds the same places, a target
  // on it and one on the places shown, swapped with them, and each node's
  // index in the run. Null where a float texture can't be drawn into: the
  // layout's places come by the window's copy.
  private layoutCopy: { program: Program; frame: WebGLFramebuffer; shownFrame: WebGLFramebuffer; aside: WebGLTexture; runIndex: WebGLTexture } | null =
    null
  private runIndexData: Int32Array | null = null
  private cover!: WebGLTexture
  private coverFrame!: WebGLFramebuffer
  private coverW = 0
  private coverH = 0
  private timer: TimerExt | null = null
  private timings: Array<{ query: WebGLQuery; kind: 'measure' | 'links' | 'nodes'; fill: number }> = []
  private linkMs = 0
  private nodeMs = 0
  // The drawing the link budget is measured on, made at the first measure.
  private measure: { places: WebGLTexture; edges: WebGLBuffer; skip: WebGLBuffer; vao: WebGLVertexArrayObject; texture: WebGLTexture; frame: WebGLFramebuffer; count: number; fill: number } | null = null
  private pointMost = 1
  // The kept pictures: the one shown, the one being drawn, the one fading out.
  private pictures: Picture[] = []
  private shown: Picture | null = null
  private drawing: Drawing | null = null
  private crossFade: { from: Picture; start: number } | null = null
  private lastCamera: GraphCamera | null = null
  private kept = false
  // CPU copies.
  private readonly rows: number
  private readonly placeData: Float32Array
  // The blocks' radii, and the lists the squares pass draws from (`nodeLists`).
  private readonly maxRadius: number
  private readonly minRadius: number
  private readonly lists: NodeLists
  private readonly sample: LodSample
  private order: Int32Array = new Int32Array(0)
  private slotOfEdge: Int32Array
  private groups: EdgeGroup[] = []
  private readonly edgeSkip: Uint8Array
  private readonly nodeFlags: Uint8Array
  private flaggedNodes = new Set<number>()
  private flaggedEdges = new Set<number>()
  private matches: Set<number> | null = null
  // What is due before the next draw.
  private placesDue = true
  private paintsDue = true
  private flagsDue = true
  private lost = false
  // What the links were drawn from: the places, and everything else.
  private placesVersion = 0
  private version = 0
  private lod: GraphLod = { fadeStart: 0, fadeEnd: 0, kept: false, catchingUp: false, points: false, nodesOnScreen: 0, budget: 0, linkMs: 0, nodeMs: 0 }

  constructor(canvas: HTMLCanvasElement, scene: GraphScene, channels: ColorChannels) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    })
    if (!gl) throw new Error('the graph needs WebGL2')
    this.gl = gl
    this.scene = scene
    this.channels = channels
    this.rows = Math.max(1, Math.ceil(scene.count / TEX_WIDTH))
    this.placeData = new Float32Array(TEX_WIDTH * this.rows * 2)
    this.slotOfEdge = new Int32Array(scene.edgeCount)
    this.edgeSkip = new Uint8Array(scene.edgeCount)
    this.nodeFlags = new Uint8Array(TEX_WIDTH * this.rows)
    this.lists = nodeLists(scene)
    let maxRadius = 0
    let minRadius = Infinity
    for (let i = 0; i < scene.count; i++) {
      if (scene.tag[i] !== 0) continue
      maxRadius = Math.max(maxRadius, Number(scene.r[i]))
      minRadius = Math.min(minRadius, Number(scene.r[i]))
    }
    this.maxRadius = maxRadius
    this.minRadius = minRadius
    this.sample = lodSample(scene.edgeCount, scene.count)
    this.makeResources()
  }

  /** After a lost context comes back: everything again. */
  restore(): void {
    this.lost = false
    this.makeResources()
  }

  /** The context went: nothing draws until `restore`. */
  loseContext(): void {
    this.lost = true
  }

  private makeResources(): void {
    const gl = this.gl
    this.edgeProgram = compile(gl, EDGE_VS, EDGE_FS)
    this.nodeProgram = compile(gl, NODE_VS, NODE_FS)
    this.screenProgram = compile(gl, SCREEN_VS, SCREEN_FS)
    this.pictureProgram = compile(gl, SCREEN_VS, PICTURE_FS)
    this.corners = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

    this.edgeCorners = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeCorners)
    gl.bufferData(gl.ARRAY_BUFFER, edgeStrip(), gl.STATIC_DRAW)

    this.edgeData = gl.createBuffer()
    this.edgeSkipBuffer = gl.createBuffer()
    this.edgeVao = gl.createVertexArray()
    gl.bindVertexArray(this.edgeVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeCorners)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    for (const at of [1, 2, 3, 4, 5]) {
      gl.enableVertexAttribArray(at)
      gl.vertexAttribDivisor(at, 1)
    }

    this.listBuffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.listBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.lists.nodes, gl.STATIC_DRAW)
    this.squareVao = gl.createVertexArray()
    gl.bindVertexArray(this.squareVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.listVao = gl.createVertexArray()
    gl.bindVertexArray(this.listVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.listBuffer)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0)
    gl.vertexAttribDivisor(1, 1)
    this.pointVao = gl.createVertexArray()
    // The node's list entry, read only from a list: elsewhere WebGL2 still
    // wants its default value an integer, as the shader declares it.
    gl.vertexAttribI4ui(1, 0, 0, 0, 0)
    this.emptyVao = gl.createVertexArray()
    gl.bindVertexArray(null)

    this.places = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.places)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, TEX_WIDTH, this.rows)
    this.filter(gl.NEAREST)
    // Made again for a layout under way: the context was lost.
    this.layoutCopy = null
    if (this.runIndexData !== null) {
      this.makeLayoutCopy()
      this.writeRunIndex()
    }

    this.cover = gl.createTexture()
    this.coverFrame = gl.createFramebuffer()
    this.coverW = 0
    this.coverH = 0
    this.pictures = []
    this.shown = null
    this.drawing = null
    this.crossFade = null
    this.timings = []
    this.measure = null
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null
    this.pointMost = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1] ?? 1

    // The nodes' textures, and the radii and tags, which a build fixes.
    const scene = this.scene
    const texture = (format: number) => {
      const t = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, TEX_WIDTH, this.rows)
      this.filter(gl.NEAREST)
      return t
    }
    this.nodeRadius = texture(gl.R32F)
    this.nodeFill = texture(gl.RGBA8)
    this.nodeTag = texture(gl.R8UI)
    this.nodeFlagTexture = texture(gl.R8UI)
    const radii = new Float32Array(TEX_WIDTH * this.rows)
    const tags = new Uint8Array(TEX_WIDTH * this.rows)
    for (let i = 0; i < scene.count; i++) {
      radii[i] = Number(scene.r[i])
      tags[i] = Number(scene.tag[i])
    }
    gl.bindTexture(gl.TEXTURE_2D, this.nodeRadius)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, this.rows, gl.RED, gl.FLOAT, radii)
    gl.bindTexture(gl.TEXTURE_2D, this.nodeTag)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, this.rows, gl.RED_INTEGER, gl.UNSIGNED_BYTE, tags)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeData)
    gl.bufferData(gl.ARRAY_BUFFER, Math.max(1, scene.edgeCount) * EDGE_STRIDE, gl.DYNAMIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeSkipBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, Math.max(1, scene.edgeCount), gl.DYNAMIC_DRAW)

    this.placesDue = true
    this.paintsDue = true
    this.flagsDue = true
  }

  private filter(mode: number): void {
    const gl = this.gl
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mode)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mode)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  /** The places moved: a tick. */
  placesChanged(): void {
    this.placesDue = true
  }

  /**
   * The nodes a layout on the GPU moves (EA14d, lib/graph-layout.ts): each
   * node's index in the run, -1 for one it holds out. False where the places
   * can't be drawn into, and the layout's places come by the CPU.
   */
  layoutNodes(runIndex: Int32Array): boolean {
    this.runIndexData = runIndex
    if (this.lost || this.gl.isContextLost()) return false
    if (this.layoutCopy === null) this.makeLayoutCopy()
    if (this.layoutCopy === null) return false
    this.writeRunIndex()
    return true
  }

  private writeRunIndex(): void {
    const { gl, layoutCopy, runIndexData } = this
    if (layoutCopy === null || runIndexData === null) return
    const data = new Int32Array(TEX_WIDTH * this.rows).fill(-1)
    data.set(runIndexData.subarray(0, Math.min(runIndexData.length, this.scene.count)))
    gl.bindTexture(gl.TEXTURE_2D, layoutCopy.runIndex)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, this.rows, gl.RED_INTEGER, gl.INT, data)
  }

  /**
   * The places as the layout left them on the GPU, copied aside: cosmos.gl's
   * texture of `side` texels square, its space mapped to the world by
   * `map`. The drawing takes them at `showLayoutPlaces`; a node the run
   * holds out keeps the place the drawing shows now.
   */
  copyLayoutPlaces(from: WebGLTexture, side: number, map: { scale: number; cx: number; cy: number; side: number }): boolean {
    const copy = this.layoutCopy
    const gl = this.gl
    if (copy === null || this.lost || gl.isContextLost()) return false
    // The places the drawing shows, as the held-out nodes' source, written first.
    if (this.placesDue) {
      this.placesDue = false
      this.writePlaces()
    }
    const p = copy.program
    gl.bindFramebuffer(gl.FRAMEBUFFER, copy.frame)
    gl.viewport(0, 0, TEX_WIDTH, this.rows)
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)
    gl.useProgram(p.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, from)
    gl.uniform1i(uniform(gl, p, 'uFrom'), 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, copy.runIndex)
    gl.uniform1i(uniform(gl, p, 'uRunIndex'), 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.places)
    gl.uniform1i(uniform(gl, p, 'uKeep'), 2)
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform1i(uniform(gl, p, 'uSide'), side)
    gl.uniform1i(uniform(gl, p, 'uCount'), this.scene.count)
    // world = (space - side / 2) / scale + c
    const inv = 1 / map.scale
    gl.uniform3f(uniform(gl, p, 'uMap'), inv, map.cx - (map.side / 2) * inv, map.cy - (map.side / 2) * inv)
    gl.bindVertexArray(this.emptyVao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return true
  }

  /**
   * The places last copied aside become the drawing's: the window's copy
   * holds them now. The texture they replace takes the next copy.
   */
  showLayoutPlaces(): void {
    const copy = this.layoutCopy
    if (copy === null || this.lost || this.gl.isContextLost()) return
    const shown = this.places
    this.places = copy.aside
    copy.aside = shown
    const frame = copy.frame
    copy.frame = copy.shownFrame
    copy.shownFrame = frame
    this.placesVersion++
  }

  private makeLayoutCopy(): void {
    const gl = this.gl
    if (!gl.getExtension('EXT_color_buffer_float')) return
    const aside = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, aside)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, TEX_WIDTH, this.rows)
    this.filter(gl.NEAREST)
    const frame = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, aside, 0)
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (!complete) {
      gl.deleteFramebuffer(frame)
      gl.deleteTexture(aside)
      return
    }
    const shownFrame = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, shownFrame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.places, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    const runIndex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, runIndex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32I, TEX_WIDTH, this.rows)
    this.filter(gl.NEAREST)
    this.layoutCopy = { program: compile(gl, SCREEN_VS, LAYOUT_COPY_FS), frame, shownFrame, aside, runIndex }
  }

  private dropLayoutCopy(): void {
    const copy = this.layoutCopy
    if (copy === null) return
    this.layoutCopy = null
    const gl = this.gl
    gl.deleteFramebuffer(copy.frame)
    gl.deleteFramebuffer(copy.shownFrame)
    gl.deleteTexture(copy.aside)
    gl.deleteTexture(copy.runIndex)
    gl.deleteProgram(copy.program.program)
  }

  /** The colours changed: a build, a theme, a tag's colour. */
  paintsChanged(): void {
    this.paintsDue = true
  }

  /** What the switches show changed; `landed`, a fade of theirs ended, and the kept picture, drawn as they end, stands. */
  visibilityChanged(landed = false): void {
    this.flagsDue = true
    if (!landed) this.version++
  }

  /** How many times the places the drawing reads have changed, for probes: the frames on which the nodes moved. */
  get placesDrawn(): number {
    return this.placesVersion
  }

  /** The level of detail the last frame took. */
  levelOfDetail(): GraphLod {
    return { ...this.lod }
  }

  private rgba(css: string): Rgba {
    return this.channels.of(css)
  }

  private writePlaces(): void {
    const { scene, placeData, gl } = this
    for (let i = 0; i < scene.count; i++) {
      placeData[2 * i] = Number(scene.x[i])
      placeData[2 * i + 1] = Number(scene.y[i])
    }
    gl.bindTexture(gl.TEXTURE_2D, this.places)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, this.rows, gl.RG, gl.FLOAT, placeData)
    this.placesVersion++
  }

  private writePaints(): void {
    const { scene, gl } = this
    // Each paint resolved once, as the four bytes the GPU reads, in a word.
    const bytesOf = new Uint8Array(4)
    const wordOf = new Uint32Array(bytesOf.buffer)
    const paints = new Uint32Array(scene.palette.length)
    scene.palette.forEach((css, id) => {
      const c = this.rgba(css)
      bytesOf[0] = c[0]
      bytesOf[1] = c[1]
      bytesOf[2] = c[2]
      bytesOf[3] = Math.round(c[3] * 255)
      paints[id] = Number(wordOf[0])
    })
    const colors = new Uint32Array(TEX_WIDTH * this.rows)
    for (let i = 0; i < scene.count; i++) colors[i] = Number(paints[Number(scene.fill[i])])
    gl.bindTexture(gl.TEXTURE_2D, this.nodeFill)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, this.rows, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(colors.buffer))

    const { order, groups } = edgeOrder(scene)
    this.order = order
    this.groups = groups
    const data = new ArrayBuffer(Math.max(1, scene.edgeCount) * EDGE_STRIDE)
    const words = new Uint32Array(data)
    const STRIDE = EDGE_STRIDE / 4
    for (let slot = 0; slot < order.length; slot++) {
      const e = Number(order[slot])
      this.slotOfEdge[e] = slot
      const at = slot * STRIDE
      words[at] = Number(scene.source[e])
      words[at + 1] = Number(scene.target[e])
      const solid = Number(scene.stroke[e])
      words[at + 2] = Number(paints[solid === NO_PAINT ? Number(scene.stopA[e]) : solid])
      words[at + 3] = Number(paints[solid === NO_PAINT ? Number(scene.stopB[e]) : solid])
      words[at + 4] = Number(scene.dashed[e])
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeData)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(data))
    // The order moved every edge's slot.
    this.flagsDue = true
    this.version++
  }

  /** Every flag from the scene: at a build, a switch, a new order. */
  private writeAllFlags(): void {
    const { scene } = this
    const nodeFlags = this.nodeFlags
    for (let i = 0; i < scene.count; i++) nodeFlags[i] = (nodeDrawn(scene, i) ? 0 : HIDDEN) | (Number(scene.fades.node[i]) << FADE_BITS)
    const matches = scene.matches
    if (matches) for (const i of matches) nodeFlags[i] = Number(nodeFlags[i]) | MATCH
    for (const i of scene.raisedNodes.keys()) nodeFlags[i] = Number(nodeFlags[i]) | RAISED
    for (let e = 0; e < scene.edgeCount; e++) this.edgeSkip[Number(this.slotOfEdge[e])] = (edgeDrawn(scene, e) ? 0 : EDGE_HIDDEN) | (Number(scene.fades.edge[e]) << EDGE_FADE_BITS)
    for (const e of scene.raisedEdges.keys()) this.edgeSkip[Number(this.slotOfEdge[e])] = Number(this.edgeSkip[Number(this.slotOfEdge[e])]) | EDGE_RAISED
    this.flaggedNodes = new Set(scene.raisedNodes.keys())
    this.flaggedEdges = new Set(scene.raisedEdges.keys())
    if (matches !== this.matches) this.version++
    this.matches = matches
    this.uploadFlags()
  }

  private uploadFlags(): void {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.nodeFlagTexture)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, this.rows, gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.nodeFlags)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeSkipBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeSkip)
  }

  /**
   * What the highlight raised, or a search matched, since the last frame:
   * the raised go to the canvas above, so they leave the bulk.
   */
  private followRaised(): void {
    const { scene } = this
    let changed = false
    if (scene.matches !== this.matches) {
      for (let i = 0; i < scene.count; i++) this.nodeFlags[i] = Number(this.nodeFlags[i]) & ~MATCH
      if (scene.matches) for (const i of scene.matches) this.nodeFlags[i] = Number(this.nodeFlags[i]) | MATCH
      this.matches = scene.matches
      changed = true
      // A search fades every edge: a kept picture draws again.
      this.version++
    }
    for (const i of this.flaggedNodes) {
      if (scene.raisedNodes.has(i)) continue
      this.nodeFlags[i] = Number(this.nodeFlags[i]) & ~RAISED
      this.flaggedNodes.delete(i)
      changed = true
    }
    for (const i of scene.raisedNodes.keys()) {
      if (this.flaggedNodes.has(i)) continue
      this.nodeFlags[i] = Number(this.nodeFlags[i]) | RAISED
      this.flaggedNodes.add(i)
      changed = true
    }
    for (const e of this.flaggedEdges) {
      if (scene.raisedEdges.has(e)) continue
      this.edgeSkip[Number(this.slotOfEdge[e])] = Number(this.edgeSkip[Number(this.slotOfEdge[e])]) & ~EDGE_RAISED
      this.flaggedEdges.delete(e)
      changed = true
    }
    for (const e of scene.raisedEdges.keys()) {
      if (this.flaggedEdges.has(e)) continue
      this.edgeSkip[Number(this.slotOfEdge[e])] = Number(this.edgeSkip[Number(this.slotOfEdge[e])]) | EDGE_RAISED
      this.flaggedEdges.add(e)
      changed = true
    }
    if (changed) this.uploadFlags()
  }

  /** The texture a group's coverage gathers in, the canvas's size. */
  private coverTarget(width: number, height: number): void {
    const gl = this.gl
    if (width === this.coverW && height === this.coverH) return
    gl.deleteTexture(this.cover)
    this.cover = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.cover)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
    this.filter(gl.NEAREST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.coverFrame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cover, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.coverW = width
    this.coverH = height
    // The kept pictures are the canvas's size too.
    this.dropPictures()
  }

  /**
   * Draws a frame, and answers whether it wants another: the kept picture
   * still being drawn or cross-fading in, or waiting for the camera to stop.
   */
  draw(camera: GraphCamera, view: GraphViewport, paints: GraphPaints, now = performance.now()): boolean {
    const { gl, scene } = this
    if (this.lost || gl.isContextLost()) return false
    const canvas = gl.canvas as HTMLCanvasElement
    const width = Math.round(view.width * view.dpr)
    const height = Math.round(view.height * view.dpr)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    // Sized before anything samples it, a veil included.
    this.coverTarget(width, height)
    if (this.placesDue) {
      this.placesDue = false
      this.writePlaces()
    }
    if (this.paintsDue) {
      this.paintsDue = false
      this.writePaints()
    }
    if (this.flagsDue) {
      this.flagsDue = false
      this.writeAllFlags()
    } else {
      this.followRaised()
    }
    this.readTimings()
    if (this.timer && linkBudget.measuring) this.measureBudget()

    const m = screenMeasures(camera.k, scene.nodeSize)
    const searching = scene.matches !== null
    const linkPx = Math.max(m.s * scene.linkWidth * view.dpr, 1)
    const load = screenLoad(scene, this.sample, camera, view, linkPx)
    if (this.kept ? load.nodes < LIVE_NODES_BACK : load.nodes > LIVE_NODES_MOST) this.kept = !this.kept

    gl.viewport(0, 0, width, height)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    clearForEdges(gl, this.places)

    // 1. The edges: live, within a frame's budget; or the kept picture.
    let more = false
    let fade: LinkFade
    if (!this.kept) {
      this.dropPictures()
      fade = linkFade(load, linkBudget.px)
      const steps = edgeSteps(this.groups, searching)
      this.timed('links', fade.fill, () => {
        this.edgeUniforms(camera, view, m.s, searching, fade, EDGE_HIDDEN | EDGE_RAISED, scene.fades.opacity)
        this.runSteps(steps, { step: 0, done: 0 }, Infinity, null)
      })
    } else {
      const out = this.keptLinks(camera, view, m.s, searching, load, paints, now)
      more = out.more
      fade = out.fade
    }
    this.lastCamera = { ...camera }

    // 2. The edge veil.
    if (scene.dim > 0) this.veil(this.rgba(paints.surface), EDGE_VEIL * scene.dim)

    // 3. The nodes: discs, then rings, then the marks on discs. The discs
    // small enough are points, then the larger ones squares, from the
    // shortest list that holds them all; the rings squares, from the tags'
    // list; the marks only while something is marked.
    const pointMost = Math.min(this.pointMost, POINT_MOST_PX * view.dpr) / 2
    // A disc past this radius is a square (`reach` in NODE_VS).
    const squareFrom = (pointMost - 1) / (m.s * view.dpr)
    const points = this.minRadius <= squareFrom
    const squares = this.maxRadius > squareFrom
    const np = this.nodeProgram
    gl.useProgram(np.program)
    this.cameraUniforms(np, camera, view)
    gl.uniform1f(uniform(gl, np, 'uS'), m.s)
    gl.uniform1f(uniform(gl, np, 'uSearching'), searching ? 1 : 0)
    gl.uniform1fv(uniform(gl, np, 'uFades'), scene.fades.opacity)
    gl.uniform1i(uniform(gl, np, 'uHovered'), scene.hoveredNode)
    gl.uniform1i(uniform(gl, np, 'uFocused'), scene.focusedNode)
    gl.uniform1f(uniform(gl, np, 'uPointMost'), pointMost)
    const accent = this.rgba(paints.accent)
    gl.uniform4f(uniform(gl, np, 'uAccent'), accent[0] / 255, accent[1] / 255, accent[2] / 255, accent[3])
    const units: Array<[string, WebGLTexture]> = [['uRadius', this.nodeRadius], ['uFill', this.nodeFill], ['uTag', this.nodeTag], ['uFlags', this.nodeFlagTexture]]
    units.forEach(([name, t], k) => {
      gl.activeTexture(gl.TEXTURE2 + k)
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.uniform1i(uniform(gl, np, name), 2 + k)
    })
    gl.activeTexture(gl.TEXTURE0)
    const pass = (mode: number, kind: 'points' | 'all' | 'list', split: boolean, list?: { offset: number; count: number }) => {
      gl.uniform1i(uniform(gl, np, 'uMode'), mode)
      gl.uniform1i(uniform(gl, np, 'uSplit'), split ? 1 : 0)
      gl.uniform1i(uniform(gl, np, 'uPoints'), kind === 'points' ? 1 : 0)
      gl.uniform1i(uniform(gl, np, 'uIndirect'), kind === 'list' ? 1 : 0)
      if (kind === 'points') {
        gl.bindVertexArray(this.pointVao)
        gl.drawArrays(gl.POINTS, 0, scene.count)
      } else if (kind === 'all') {
        gl.bindVertexArray(this.squareVao)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.count)
      } else if (list && list.count > 0) {
        gl.bindVertexArray(this.listVao)
        gl.bindBuffer(gl.ARRAY_BUFFER, this.listBuffer)
        gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, list.offset * 4)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.count)
      }
    }
    this.timed('nodes', 0, () => {
      if (!points) pass(0, 'all', false)
      else {
        pass(0, 'points', true)
        if (squares) {
          const list = this.lists.from.find(l => l.radius <= squareFrom)
          if (list) pass(0, 'list', true, list)
          else pass(0, 'all', true)
        }
      }
      pass(1, 'list', false, this.lists.tags)
      if (searching || scene.focusedNode >= 0) pass(2, 'all', false)
    })
    gl.bindVertexArray(null)

    this.lod = {
      fadeStart: fade.start,
      fadeEnd: fade.end,
      kept: this.kept,
      catchingUp: more,
      points,
      nodesOnScreen: Math.round(load.nodes),
      budget: linkBudget.px,
      linkMs: this.linkMs,
      nodeMs: this.nodeMs,
    }
    return more
  }

  private cameraUniforms(p: Program, camera: GraphCamera, view: GraphViewport): void {
    const gl = this.gl
    gl.uniform1i(uniform(gl, p, 'uPos'), 0)
    gl.uniform2f(uniform(gl, p, 'uView'), view.width, view.height)
    gl.uniform3f(uniform(gl, p, 'uCam'), camera.k, camera.x, camera.y)
    gl.uniform1f(uniform(gl, p, 'uDpr'), view.dpr)
  }

  private edgeUniforms(camera: GraphCamera, view: GraphViewport, s: number, searching: boolean, fade: LinkFade, skip: number, fades: Float32Array): void {
    const gl = this.gl
    const ep = this.edgeProgram
    gl.useProgram(ep.program)
    this.cameraUniforms(ep, camera, view)
    gl.uniform1f(uniform(gl, ep, 'uWidth'), s * this.scene.linkWidth)
    gl.uniform1f(uniform(gl, ep, 'uDash'), 3 * s)
    gl.uniform1f(uniform(gl, ep, 'uSearching'), searching ? 1 : 0)
    gl.uniform1f(uniform(gl, ep, 'uCoverOnly'), 0)
    gl.uniform1ui(uniform(gl, ep, 'uSkipMask'), skip)
    gl.uniform2f(uniform(gl, ep, 'uFade'), fade.start, fade.end)
    gl.uniform1fv(uniform(gl, ep, 'uFades'), fades)
  }

  /**
   * Runs the edge steps from `at`, up to `budget` edges, onto `target` (null
   * for the screen). Answers the edges drawn; `at` moves past them.
   */
  private runSteps(steps: readonly EdgeStep[], at: { step: number; done: number }, budget: number, target: WebGLFramebuffer | null): number {
    const gl = this.gl
    const ep = this.edgeProgram
    let drawn = 0
    let left = budget
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.bindVertexArray(this.edgeVao)
    for (let step = steps[at.step]; step !== undefined && left > 0; step = steps[at.step]) {
      if (step.kind === 'clear') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.coverFrame)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.bindFramebuffer(gl.FRAMEBUFFER, target)
        at.step++
        continue
      }
      if (step.kind === 'lay') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target)
        this.lay(step.layers.map(l => {
          const c = this.rgba(l.stroke)
          return [c[0], c[1], c[2], c[3] * l.alpha] as Rgba
        }))
        gl.useProgram(ep.program)
        gl.bindVertexArray(this.edgeVao)
        at.step++
        continue
      }
      const n = Math.min(step.count - at.done, left)
      if (step.kind === 'cover') {
        // Its coverage, at the most each pixel gets, in its channel.
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.coverFrame)
        gl.blendEquation(gl.MAX)
        gl.colorMask(step.channel === 0, step.channel === 1, step.channel === 2, step.channel === 3)
        gl.uniform1f(uniform(gl, ep, 'uCoverOnly'), 1)
        this.drawEdges(step.start + at.done, n)
        gl.uniform1f(uniform(gl, ep, 'uCoverOnly'), 0)
        gl.colorMask(true, true, true, true)
        gl.blendEquation(gl.FUNC_ADD)
        gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      } else {
        this.drawEdges(step.start + at.done, n)
      }
      at.done += n
      left -= n
      drawn += n
      if (at.done >= step.count) {
        at.step++
        at.done = 0
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return drawn
  }

  /**
   * The links past LIVE_NODES_MOST nodes on screen. The picture shown is laid
   * down at the camera it was drawn at, moved to this one. Once the camera
   * has stopped for a frame, a new picture is drawn, a frame's budget of
   * edges at a time, and cross-fades in when whole. A tick of the layout
   * doesn't stop one being drawn: the next takes the places it missed.
   */
  private keptLinks(
    camera: GraphCamera,
    view: GraphViewport,
    s: number,
    searching: boolean,
    load: ReturnType<typeof screenLoad>,
    paints: GraphPaints,
    now: number,
  ): { more: boolean; fade: LinkFade } {
    const gl = this.gl
    const key = `${this.version}|${this.coverW}x${this.coverH}|${searching ? 1 : 0}|${this.scene.linkWidth}|${this.scene.nodeSize}`
    const still = this.lastCamera !== null && sameCamera(this.lastCamera, camera)
    const shown = this.shown
    const current = shown !== null && shown.key === key && shown.places === this.placesVersion && sameCamera(shown.camera, camera)
    if (this.drawing && (this.drawing.picture.key !== key || !sameCamera(this.drawing.picture.camera, camera))) this.drawing = null
    if (!current && this.drawing === null && still) {
      const fade = linkFade(load, linkBudget.px * KEPT_FRAMES)
      const picture = this.freePicture(camera, key, fade)
      const total = this.order.length
      const frames = Math.min(KEPT_FRAMES * 2, Math.max(1, Math.ceil(fade.fill / linkBudget.px)))
      // Its own picture, cleared.
      gl.bindFramebuffer(gl.FRAMEBUFFER, picture.frame)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      this.crossFade = null
      this.drawing = { picture, steps: edgeSteps(this.groups, searching), step: 0, done: 0, perFrame: Math.ceil(total / frames), fade }
    }
    const drawing = this.drawing
    if (drawing) {
      const at = { step: drawing.step, done: drawing.done }
      const share = drawing.fade.fill * (drawing.perFrame / Math.max(1, this.order.length))
      this.timed('links', share, () => {
        // Drawn as a switch's fades end: the pictures' cross-fade is its links' fade.
        this.edgeUniforms(drawing.picture.camera, view, s, searching, drawing.fade, EDGE_HIDDEN, this.scene.fades.ends)
        this.runSteps(drawing.steps, at, drawing.perFrame, drawing.picture.frame)
      })
      drawing.step = at.step
      drawing.done = at.done
      if (at.step >= drawing.steps.length) {
        this.crossFade = this.shown ? { from: this.shown, start: now } : { from: drawing.picture, start: now }
        this.shown = drawing.picture
        this.drawing = null
      }
    }

    // The picture on the screen, cross-fading from the last.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    let more = this.drawing !== null
    if (this.shown) {
      let t = 1
      if (this.crossFade) {
        t = Math.min(1, (now - this.crossFade.start) / Math.max(1, paints.motionQuick))
        if (t >= 1) this.crossFade = null
        else more = true
      }
      gl.blendFunc(gl.ONE, gl.ONE)
      if (this.crossFade && this.crossFade.from !== this.shown) this.layPicture(this.crossFade.from, camera, view, 1 - t)
      this.layPicture(this.shown, camera, view, t)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }
    const whole = this.shown !== null && this.shown.key === key && this.shown.places === this.placesVersion && sameCamera(this.shown.camera, camera)
    if (!whole) more = true
    return { more, fade: this.drawing?.fade ?? this.shown?.fade ?? NO_FADE }
  }

  /** A picture to draw into, at the places as they are now: any but the one shown. */
  private freePicture(camera: GraphCamera, key: string, fade: LinkFade): Picture {
    const gl = this.gl
    let picture = this.pictures.find(p => p !== this.shown)
    if (!picture) {
      const texture = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.coverW, this.coverH)
      this.filter(gl.LINEAR)
      const frame = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.places)
      picture = { texture, frame, camera, key, places: this.placesVersion, fade }
      this.pictures.push(picture)
    }
    picture.camera = { ...camera }
    picture.key = key
    picture.places = this.placesVersion
    picture.fade = fade
    return picture
  }

  private layPicture(picture: Picture, camera: GraphCamera, view: GraphViewport, alpha: number): void {
    const gl = this.gl
    const pp = this.pictureProgram
    gl.useProgram(pp.program)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, picture.texture)
    gl.uniform1i(uniform(gl, pp, 'uPicture'), 1)
    gl.uniform3f(uniform(gl, pp, 'uFrom'), picture.camera.k, picture.camera.x, picture.camera.y)
    gl.uniform3f(uniform(gl, pp, 'uTo'), camera.k, camera.x, camera.y)
    gl.uniform2f(uniform(gl, pp, 'uSize'), this.coverW, this.coverH)
    gl.uniform1f(uniform(gl, pp, 'uDpr'), view.dpr)
    gl.uniform1f(uniform(gl, pp, 'uAlpha'), alpha)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindVertexArray(this.emptyVao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  private dropPictures(): void {
    if (this.pictures.length === 0) return
    const gl = this.gl
    for (const p of this.pictures) {
      gl.deleteTexture(p.texture)
      gl.deleteFramebuffer(p.frame)
    }
    this.pictures = []
    this.shown = null
    this.drawing = null
    this.crossFade = null
  }

  /** Times what `draw` sends the GPU, where it has a timer. */
  private timed(kind: 'measure' | 'links' | 'nodes', fill: number, draw: () => void): void {
    const gl = this.gl
    const timer = this.timer
    if (!timer || this.timings.length >= 12) {
      draw()
      return
    }
    const query = gl.createQuery()
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query)
    draw()
    gl.endQuery(timer.TIME_ELAPSED_EXT)
    this.timings.push({ query, kind, fill })
  }

  private readTimings(): void {
    const gl = this.gl
    const timer = this.timer
    if (!timer) return
    for (let first = this.timings[0]; first !== undefined; first = this.timings[0]) {
      const { query, kind, fill } = first
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) as boolean
      const ms = (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6
      gl.deleteQuery(query)
      this.timings.shift()
      if (disjoint) continue
      if (kind === 'measure') linkBudget.measured(ms, fill)
      else if (kind === 'links') this.linkMs = ms
      else this.nodeMs = ms
    }
    if (!linkBudget.measuring && this.measure) this.dropMeasure()
  }

  /**
   * What a pixel of link costs this GPU: a drawing of known size, timed, off
   * screen. Links of 22 to 64 pixels, the far view's, across a 512-pixel
   * square, laid over each other 24 times as a dense middle lays them, in
   * gradients, the dearest paint. A few milliseconds of the GPU's, at the
   * first frames of a window.
   */
  private measureBudget(): void {
    const gl = this.gl
    if (this.timings.some(t => t.kind === 'measure')) return
    if (!this.measure) {
      const SIDE = 512
      const GRID = 32
      const SPACING = SIDE / GRID
      let seed = 7
      const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
      const placeData = new Float32Array(TEX_WIDTH * 2)
      for (let i = 0; i < GRID * GRID; i++) {
        placeData[2 * i] = (i % GRID) * SPACING + rand() * 6
        placeData[2 * i + 1] = Math.floor(i / GRID) * SPACING + rand() * 6
      }
      const pairs: number[] = []
      for (let r = 0; r < GRID; r++) {
        for (let c = 0; c < GRID; c++) {
          const i = r * GRID + c
          if (c + 4 < GRID) pairs.push(i, i + 4)
          if (r + 1 < GRID && c + 1 < GRID) pairs.push(i, i + GRID + 1)
          if (r + 3 < GRID) pairs.push(i, i + 3 * GRID)
        }
      }
      const LAYERS = 24
      const count = (pairs.length / 2) * LAYERS
      const data = new ArrayBuffer(count * EDGE_STRIDE)
      const words = new Uint32Array(data)
      const bytes = new Uint8Array(data)
      let fill = 0
      for (let n = 0; n < count; n++) {
        const p = n % (pairs.length / 2)
        const a = Number(pairs[2 * p])
        const b = Number(pairs[2 * p + 1])
        const at = n * EDGE_STRIDE
        words[at / 4] = a
        words[at / 4 + 1] = b
        bytes.set([200, 80, 60, 255], at + 8)
        bytes.set([60, 120, 200, 255], at + 12)
        words[at / 4 + 4] = 0
        const len = Math.hypot(Number(placeData[2 * b]) - Number(placeData[2 * a]), Number(placeData[2 * b + 1]) - Number(placeData[2 * a + 1]))
        fill += (len + 2) * 3
      }
      const places = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, places)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, TEX_WIDTH, 1)
      this.filter(gl.NEAREST)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, 1, gl.RG, gl.FLOAT, placeData)
      const edges = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, edges)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      const skip = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, skip)
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(count), gl.STATIC_DRAW)
      const vao = gl.createVertexArray()
      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeCorners)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
      gl.bindBuffer(gl.ARRAY_BUFFER, edges)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, EDGE_STRIDE, 0)
      gl.enableVertexAttribArray(2)
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, EDGE_STRIDE, 8)
      gl.enableVertexAttribArray(3)
      gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, EDGE_STRIDE, 12)
      gl.enableVertexAttribArray(4)
      gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, EDGE_STRIDE, 16)
      gl.bindBuffer(gl.ARRAY_BUFFER, skip)
      gl.enableVertexAttribArray(5)
      gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_BYTE, 1, 0)
      for (const at of [1, 2, 3, 4, 5]) gl.vertexAttribDivisor(at, 1)
      gl.bindVertexArray(null)
      const texture = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, SIDE, SIDE)
      this.filter(gl.NEAREST)
      const frame = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      this.measure = { places, edges, skip, vao, texture, frame, count, fill }
    }
    const me = this.measure
    const ep = this.edgeProgram
    gl.bindFramebuffer(gl.FRAMEBUFFER, me.frame)
    gl.viewport(0, 0, 512, 512)
    clearForEdges(gl, me.places)
    gl.useProgram(ep.program)
    this.cameraUniforms(ep, { k: 1, x: 0, y: 0 }, { width: 512, height: 512, dpr: 1 })
    gl.uniform1f(uniform(gl, ep, 'uWidth'), 1)
    gl.uniform1f(uniform(gl, ep, 'uDash'), 3)
    gl.uniform1f(uniform(gl, ep, 'uSearching'), 0)
    gl.uniform1f(uniform(gl, ep, 'uCoverOnly'), 0)
    gl.uniform1ui(uniform(gl, ep, 'uSkipMask'), EDGE_HIDDEN | EDGE_RAISED)
    gl.uniform2f(uniform(gl, ep, 'uFade'), 0, 0)
    gl.bindVertexArray(me.vao)
    this.timed('measure', me.fill, () => gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, EDGE_VERTICES, me.count))
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  private dropMeasure(): void {
    const me = this.measure
    if (!me) return
    const gl = this.gl
    gl.deleteTexture(me.places)
    gl.deleteTexture(me.texture)
    gl.deleteFramebuffer(me.frame)
    gl.deleteBuffer(me.edges)
    gl.deleteBuffer(me.skip)
    gl.deleteVertexArray(me.vao)
    this.measure = null
  }

  /** Edges in `order` from `start`: their instance attributes pointed at that slot. */
  private drawEdges(start: number, count: number): void {
    const gl = this.gl
    const base = start * EDGE_STRIDE
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeData)
    gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, EDGE_STRIDE, base)
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, EDGE_STRIDE, base + 8)
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, EDGE_STRIDE, base + 12)
    gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, EDGE_STRIDE, base + 16)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeSkipBuffer)
    gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_BYTE, 1, start)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, EDGE_VERTICES, count)
  }

  private veil(color: Rgba, alpha: number): void {
    const gl = this.gl
    const sp = this.screenProgram
    gl.useProgram(sp.program)
    gl.uniform4f(uniform(gl, sp, 'uColor'), color[0] / 255, color[1] / 255, color[2] / 255, alpha)
    gl.uniform1i(uniform(gl, sp, 'uLayers'), 0)
    this.screen()
  }

  /** Up to four gathered groups laid down, each in its colour, the first lowest. */
  private lay(layers: Rgba[]): void {
    const gl = this.gl
    const sp = this.screenProgram
    gl.useProgram(sp.program)
    const colors = new Float32Array(16)
    layers.forEach((c, i) => colors.set([c[0] / 255, c[1] / 255, c[2] / 255, c[3]], 4 * i))
    gl.uniform4fv(uniform(gl, sp, 'uLayerColor'), colors)
    gl.uniform1i(uniform(gl, sp, 'uLayers'), layers.length)
    this.screen()
  }

  private screen(): void {
    const gl = this.gl
    const sp = this.screenProgram
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.cover)
    gl.uniform1i(uniform(gl, sp, 'uCover'), 1)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindVertexArray(this.emptyVao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** Lets go of the GPU's copies: the build ended. */
  dispose(): void {
    const gl = this.gl
    if (gl.isContextLost()) return
    this.dropPictures()
    this.dropMeasure()
    this.dropLayoutCopy()
    for (const { query } of this.timings) gl.deleteQuery(query)
    this.timings = []
    for (const b of [this.corners, this.edgeCorners, this.edgeData, this.edgeSkipBuffer, this.listBuffer]) gl.deleteBuffer(b)
    for (const t of [this.nodeRadius, this.nodeFill, this.nodeTag, this.nodeFlagTexture]) gl.deleteTexture(t)
    for (const v of [this.edgeVao, this.squareVao, this.listVao, this.pointVao, this.emptyVao]) gl.deleteVertexArray(v)
    gl.deleteTexture(this.places)
    gl.deleteTexture(this.cover)
    gl.deleteFramebuffer(this.coverFrame)
    for (const p of [this.edgeProgram, this.nodeProgram, this.screenProgram, this.pictureProgram]) gl.deleteProgram(p.program)
  }
}
