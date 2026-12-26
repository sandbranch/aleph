import { GRAPH_EDGE_SUPERTAG, GRAPH_NODE_DAY, GRAPH_NODE_OPTION, GRAPH_NODE_TAG, present } from '@aleph/shared'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import { drag as d3Drag, type DragBehavior } from 'd3-drag'
import { select, type Selection } from 'd3-selection'
import { zoom as d3Zoom, type ZoomBehavior, type ZoomTransform } from 'd3-zoom'
import type { useGraphCalls } from '../../hooks/useGraphCalls.js'
import type { useGraphPointerCards } from '../../hooks/useGraphPointerCards.js'
import type { useTagColors } from '../../hooks/useTagColors.js'
import { GraphLayer } from '../../lib/graph-gl.js'
import { buildGridAway } from '../../lib/graph-grid-worker.js'
import type { NearPlaces } from '../../lib/graph-hit.js'
import { GRAPH_ZOOM_MIN, type LabelSite } from '../../lib/graph-labels.js'
import type { Glide } from '../../lib/graph-glide.js'
import { GpuLayout } from '../../lib/graph-layout.js'
import type { LocalShape, LocalWhy } from '../../lib/graph-local.js'
import type { LinesLeftOut } from '../../hooks/useGraphLineFilter.js'
import type { GraphLines } from '../../lib/graph-lines.js'
import type { GraphNames } from '../../lib/graph-names.js'
import { ColorChannels, cubicBezier, resolveGraphPaints, type GraphPaints } from '../../lib/graph-paints.js'
import { isLocal, nodeRadius, ROOM_MOST } from '../../lib/graph-runs.js'
import type { SavedAs } from '../../lib/graph-saves.js'
import { createScene, type GraphCamera, type GraphScene, type GraphViewport } from '../../lib/graph-scene.js'
import type { MapScene, seedPlaces, ShownScene } from '../../lib/graph-seeds.js'
import type { LabelBoxes } from '../../lib/graph-settle.js'
import type { SettleTick } from '../../lib/graph-settle-worker.js'
import { hiddenBy, isMuted, type Visibility } from '../../lib/graph-switches.js'
import type { GraphTuning } from '../../lib/graph-tuning.js'
import type { GraphShape } from '../../lib/held-graph.js'

// The Graph's build as one run record (docs/plans/split-graphview.md, The
// build effect; docs/engine.md, The Graph). `createRun` makes the
// scene from the shape and everything the concerns share; each concern
// then installs itself on the run (`installX(run)`, in the build's order)
// and returns its cleanup. A concern destructures the run's constants once,
// and reads its state and calls another concern's functions through `run.`
// at every access: a copy of the state goes stale the moment another
// concern moves it.

/** What the drag takes hold of: the node, at its screen point, so d3-drag's coordinates stay in pixels. */
export interface DragSubject {
  x: number
  y: number
  i: number
}

/** A box in the world's coordinates. */
export interface WorldBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** The nodes a label placement reads, and their sites. */
export interface Region {
  /** Nodes by index, most important first, and their sites. */
  nodes: number[]
  sites: LabelSite[]
  /** 1 for a node whose zoom is placed. */
  targets: Uint8Array
  /** 1 for a node whose label is read. */
  read: Uint8Array
  box: WorldBox
}

type PointerCards = ReturnType<typeof useGraphPointerCards>
type GraphCalls = ReturnType<typeof useGraphCalls>

/** What the component hands the run: the shape and where its nodes start, the names, its refs and its calls. */
export interface RunHandIns {
  readonly shape: GraphShape
  readonly seeded: ReturnType<typeof seedPlaces>
  readonly names: GraphNames
  /** What each line is, by edge slot (docs/plans/graph-line-names.md). */
  readonly lines: GraphLines
  readonly containerRef: RefObject<HTMLDivElement>
  readonly canvasRef: RefObject<HTMLCanvasElement>
  readonly glCanvasRef: RefObject<HTMLCanvasElement>
  readonly pictureCanvasRef: RefObject<HTMLCanvasElement>
  /** The frame's copy in the Graph's backdrop, behind the bars (`BackdropMirror`). */
  readonly mirrorRef: RefObject<HTMLCanvasElement>
  readonly shownRef: MutableRefObject<boolean>
  readonly tagColorsRef: MutableRefObject<ReturnType<typeof useTagColors>['byName']>
  readonly tuningRef: MutableRefObject<GraphTuning>
  readonly visibilityRef: MutableRefObject<Visibility>
  readonly localWhyRef: MutableRefObject<LocalWhy>
  readonly sceneLocalRef: MutableRefObject<boolean>
  readonly lastSceneRef: MutableRefObject<ShownScene | null>
  readonly mapSceneRef: MutableRefObject<MapScene | null>
  readonly selectionRef: MutableRefObject<(() => number | null) | null>
  readonly returnToRef: MutableRefObject<number | null>
  readonly pictureRef: MutableRefObject<'quick' | 'slow' | null>
  readonly pictureEndsRef: MutableRefObject<number>
  readonly localOnRef: MutableRefObject<boolean>
  readonly focusOnSlotRef: MutableRefObject<(slot: number) => void>
  readonly fitToViewportRef: MutableRefObject<(() => void) | null>
  readonly applyFocusRef: MutableRefObject<((i: number) => void) | null>
  readonly applySearchRef: MutableRefObject<((matches: Set<number>, searching: boolean) => void) | null>
  readonly applySwitchesRef: MutableRefObject<(() => void) | null>
  /** The lines the card leaves out, by edge slot, and what applies a change of them to the scene. */
  readonly linesRef: MutableRefObject<LinesLeftOut>
  readonly applyTintsRef: MutableRefObject<(() => void) | null>
  readonly applyTuningRef: MutableRefObject<((live?: boolean) => void) | null>
  readonly reflowRef: MutableRefObject<(() => void) | null>
  readonly restRef: MutableRefObject<((rest: boolean) => void) | null>
  readonly openBlock: (id: string) => void
  readonly navigateToTag: (tag: string) => void
  readonly setTooltip: PointerCards['setTooltip']
  readonly moveTooltip: PointerCards['moveTooltip']
  readonly showPreview: PointerCards['showPreview']
  readonly schedulePreviewHide: PointerCards['schedulePreviewHide']
  readonly saveInTurns: GraphCalls['saveInTurns']
  readonly getBlockTags: GraphCalls['getBlockTags']
  readonly graphNames: GraphCalls['graphNames']
  readonly setLayingOut: Dispatch<SetStateAction<number | null>>
}

/** The scene's constants, made once by `createRun` from the shape. */
interface RunScene {
  readonly container: HTMLDivElement
  /** The canvas above the GPU's, which the labels and the pointer use. */
  readonly canvas: HTMLCanvasElement
  readonly gpuCanvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D
  /** A local graph's shape (EA14e), null on the map. */
  readonly localView: LocalShape | null
  /** Why this local graph is built, which says what moves. */
  readonly why: LocalWhy
  readonly n: number
  readonly m: number
  /** The nodes and edges as the painter reads them, by index. */
  readonly scene: GraphScene
  readonly maxR: number
  /** Edges that go with "Show untagged", "Show options" and "Show days"; a tag's are `scene.dashed`. */
  readonly mutedEdge: Uint8Array
  readonly optionEdge: Uint8Array
  readonly dayEdge: Uint8Array
  /** 1 for a line the card leaves out: a property unticked, or Show links off. */
  readonly lineOff: Uint8Array
  /** The view's size, read live: the window may have been resized since the build. */
  readonly viewSize: () => { w: number; h: number }
  readonly isTag: (i: number) => boolean
  /** What the switches hide, for the forces and the drag: a hidden node holds its spot and exerts nothing. */
  readonly isHidden: (i: number) => boolean
  /** Each neighbour of node `i`, once. */
  readonly eachNeighbour: (i: number, visit: (j: number) => void) => void
  /** The places moved: the hover grid's drift follows, and the grid is built again past half a cell. */
  readonly placesMoved: () => void
  /** The switches and the levels still to come, applied to the scene's nodes and edges. */
  readonly applyVisibility: () => void
}

/** What one concern makes once and the others read, made by `createRun` so it is there from the start. */
interface RunParts {
  readonly channels: ColorChannels
  /** The GPU's layer, which draws the scene (lib/graph-gl.ts). */
  readonly layer: GraphLayer
  /** 1 for a node whose label lines and width are its own label's (the labels). */
  readonly known: Uint8Array
  /**
   * Every node's id and label as a probe's snapshot reads them, kept apart
   * from the placement's. A slot's node is the scene's for its life, so a
   * forget leaves its id, and its label is read again at the next snapshot.
   */
  readonly probeNames: Map<number, { id: string; label: string }>
  /** The slots whose probe name a change set made stale. */
  readonly probeStale: Set<number>
  /** d3-drag on the canvas, which the drag configures and the camera attaches. */
  readonly dragBehavior: DragBehavior<HTMLCanvasElement, unknown, DragSubject>
  readonly canvasSel: Selection<HTMLCanvasElement, unknown, null, undefined>
  /** d3-zoom on the canvas, which the camera configures and attaches. */
  readonly zoomBehavior: ZoomBehavior<HTMLCanvasElement, unknown>
  /** The whole graph's layout on the GPU (lib/graph-layout.ts). */
  readonly layout: GpuLayout
  /** 1 for a node with a saved place. */
  readonly saved: Uint8Array
  /** A local graph keeps its labels' room as it settles (`LABEL_ROOM`), up to `ROOM_MOST` nodes. */
  readonly roomy: boolean
}

/** The state more than one concern reads or writes. Read through `run.` at every access, never copied. */
interface RunState {
  /** False once the cleanup ran: a late answer lands nowhere. */
  alive: boolean
  /** The camera easing to the fit a step a frame (`frameStep`): a local graph as it settles, and Zoom to fit. */
  framing: boolean
  /** The hover's grid of the places, null until the first is built (lib/graph-grid.ts, EA14c). */
  near: NearPlaces | null
  /** A first layout in levels (EA14d, part 4): 1 for a node whose level hasn't come. */
  waitingFor: Uint8Array | null
  /** The animation frame asked for, 0 for none. */
  frame: number
  /** The places moved since the last frame. */
  ticked: boolean
  /** The tokens resolved against the container (lib/graph-paints.ts), again at a theme or colour change. */
  paints: GraphPaints
  ease: (t: number) => number
  /** A colour changed while hidden: the show resolves the paints. */
  paintsStale: boolean
  /**
   * The node under a press, from mousedown to release; -1 for none. The node
   * follows the pointer a frame behind, so a fast drag slips off it, and the
   * first move can leave it before the drag is even recognised. While this
   * is set the hover handlers stand down; once the press moves, the node
   * keeps its highlight and the tooltip stays away.
   */
  dragging: number
  /** d3-zoom's transform on the canvas, mirrored for the painter and the hit-test. */
  camera: GraphCamera
  zoomScale: number
  /** The node a click selected, -1 for none. */
  selected: number
  /** The node under the pointer, and whether the Alt preview is up for it. */
  hovered: { i: number; x: number; y: number; previewing: boolean } | null
  /** The node the pointer is over, -1 for none. */
  hoveredIndex: number
  /** When the labels were last placed, 0 for never. */
  lastPlaced: number
  /** Placements asked of the thread and not yet answered, and names reads. */
  away: number
  reading: number
  /** The zoom the last placement's reads cover. */
  namesZoom: number
  /** The zoom's floor: GRAPH_ZOOM_MIN, or below it while the whole graph needs more room to fit. */
  zoomFloor: number
  /** The node "Show in graph" keeps in the middle while the layout settles; -1 for none. */
  follow: number
  /** What moves the places: a run of the whole graph's, a neighbourhood's settle, or nothing. */
  moving: 'whole' | 'local' | null
  /** The movement under way began with a run of the whole graph's: its end saves what moved as the layout (part 5), its finish and a drag in it too. */
  wholeMovement: boolean
  /** A drop's settle under way: the nodes a person placed, the node dragged and those under the drop (E84). Its end saves them as their own places. */
  placedByHand: Set<number> | null
  /** The places when the movement began: its end saves what moved off them. */
  restAt: { x: Float64Array; y: Float64Array } | null
  /** A neighbourhood's settle: what ends it, the nodes it holds, which of them it moves, its last tick. */
  stopSettle: (() => void) | null
  settleHeld: Int32Array | null
  settleFree: Uint8Array | null
  settleTick: SettleTick | null
  /**
   * A whole movement's glide (lib/graph-glide.ts): the layout's places, its
   * run's reads and then its finish's ticks, are the glide's targets, and the
   * scene's places follow them a frame at a time. Null for places drawn as
   * they land: reduced motion, a graph past the finish's full forces, a
   * neighbourhood's settle.
   */
  glide: Glide | null
  /** How many nodes have a saved place. */
  savedCount: number
  /** When a whole layout began, for the badge; 0 for none. */
  layoutBegan: number
  /** How far the finish's settle has come, 0 to 1. */
  finishProgress: number
  /** The badge's last percent, null for none. */
  shownPercent: number | null
  /** The rest of a first layout in levels began this task: the switch's reflow leaves it. */
  rerun: boolean
  /** Hidden, the Graph rests (E3). */
  resting: boolean
}

/**
 * A slot for each function another concern calls, written onto the run by
 * the concern that owns it before any of its statements runs at the build.
 */
interface RunSlots {
  // The frames.
  requestFrame: () => void
  repaint: () => void
  fitCanvas: () => GraphViewport
  // The labels.
  measureOf: (i: number) => (s: string) => number
  measureNode: (i: number) => boolean
  forgetMeasures: () => void
  wantsPlacing: () => boolean
  covered: () => boolean
  place: (how: 'now' | 'away' | 'camera') => void
  placeLabels: () => void
  placeLabelsAway: () => void
  aroundNode: (i: number) => Region
  zoomOfNode: (i: number) => number
  // What the lines say.
  markLines: (again?: boolean) => void
  settleMarks: () => void
  advanceMarks: (now: number) => boolean
  forgetMarks: () => void
  // The drag.
  savePlaces: (nodes: readonly number[], as?: SavedAs) => void
  pointOf: (e: { clientX: number; clientY: number }) => [number, number]
  hitAt: (px: number, py: number) => number
  // Click and hover.
  clearPendingClick: () => void
  handleNodeClick: (i: number) => void
  applyHover: (h: number) => void
  advanceFades: (now: number) => boolean
  enterShown: (wasHidden: Uint8Array, wasEdgeHidden: Uint8Array) => void
  showTooltip: (i: number) => void
  setHovered: (i: number) => void
  // The camera.
  settleZoomFloor: () => void
  getViewportInsets: () => { left: number; top: number; right: number; bottom: number }
  computeFitTransformFor: (of?: Iterable<number>, kMax?: number) => ZoomTransform
  // The focus.
  centerOn: (i: number) => void
  frameStep: () => void
  // The whole graph's layout.
  boxesOf: (nodes: ArrayLike<number>) => LabelBoxes
  beginMoving: () => void
  planPhases: (next: number[], first?: boolean) => void
  showProgress: (now: number) => void
  endMoving: () => void
  wholeRun: (layoutRun: { alpha: number; decay: number }, keep: (i: number) => boolean) => void
  firstInLevels: () => void
  abandonLevels: () => 'ordering' | 'levels' | null
  // A neighbourhood's layout.
  holdLayout: () => void
  stopLocal: () => void
  localRun: (freed: Map<number, number>, alpha: number, fast?: boolean, glides?: boolean) => void
  applySettleTick: (now: number) => void
  glideStep: (now: number) => boolean
  shownCount: () => number
}

/** The Graph's build: what the component hands in, the scene, its parts, the shared state, and the slots. */
export type GraphRun = RunHandIns & RunScene & RunParts & RunState & RunSlots

/** A slot no concern has filled: called, it names itself. */
const unset = (name: string) => (): never => {
  throw new Error(`The graph's ${name} was called before its concern installed it`)
}

function unsetSlots(): RunSlots {
  return {
    requestFrame: unset('requestFrame'),
    repaint: unset('repaint'),
    fitCanvas: unset('fitCanvas'),
    measureOf: unset('measureOf'),
    measureNode: unset('measureNode'),
    forgetMeasures: unset('forgetMeasures'),
    wantsPlacing: unset('wantsPlacing'),
    covered: unset('covered'),
    place: unset('place'),
    placeLabels: unset('placeLabels'),
    placeLabelsAway: unset('placeLabelsAway'),
    aroundNode: unset('aroundNode'),
    zoomOfNode: unset('zoomOfNode'),
    markLines: unset('markLines'),
    settleMarks: unset('settleMarks'),
    advanceMarks: unset('advanceMarks'),
    forgetMarks: unset('forgetMarks'),
    savePlaces: unset('savePlaces'),
    pointOf: unset('pointOf'),
    hitAt: unset('hitAt'),
    clearPendingClick: unset('clearPendingClick'),
    handleNodeClick: unset('handleNodeClick'),
    applyHover: unset('applyHover'),
    advanceFades: unset('advanceFades'),
    enterShown: unset('enterShown'),
    showTooltip: unset('showTooltip'),
    setHovered: unset('setHovered'),
    settleZoomFloor: unset('settleZoomFloor'),
    getViewportInsets: unset('getViewportInsets'),
    computeFitTransformFor: unset('computeFitTransformFor'),
    centerOn: unset('centerOn'),
    frameStep: unset('frameStep'),
    boxesOf: unset('boxesOf'),
    beginMoving: unset('beginMoving'),
    planPhases: unset('planPhases'),
    showProgress: unset('showProgress'),
    endMoving: unset('endMoving'),
    wholeRun: unset('wholeRun'),
    firstInLevels: unset('firstInLevels'),
    abandonLevels: unset('abandonLevels'),
    holdLayout: unset('holdLayout'),
    stopLocal: unset('stopLocal'),
    localRun: unset('localRun'),
    applySettleTick: unset('applySettleTick'),
    glideStep: unset('glideStep'),
    shownCount: unset('shownCount'),
  }
}

/** The shared state as a build starts. */
function startState(paints: GraphPaints, savedCount: number): RunState {
  return {
    alive: true,
    framing: false,
    near: null,
    waitingFor: null,
    frame: 0,
    ticked: false,
    paints,
    ease: cubicBezier(paints.ease),
    paintsStale: false,
    dragging: -1,
    camera: { k: 1, x: 0, y: 0 },
    zoomScale: 1,
    selected: -1,
    hovered: null,
    hoveredIndex: -1,
    lastPlaced: 0,
    away: 0,
    reading: 0,
    namesZoom: Infinity,
    zoomFloor: GRAPH_ZOOM_MIN,
    follow: -1,
    moving: null,
    wholeMovement: false,
    placedByHand: null,
    restAt: null,
    stopSettle: null,
    settleHeld: null,
    settleFree: null,
    settleTick: null,
    glide: null,
    savedCount,
    layoutBegan: 0,
    finishProgress: 0,
    shownPercent: null,
    rerun: false,
    resting: false,
  }
}

/**
 * Edges that touch an untagged block go with the "Show untagged" switch,
 * tag edges with "Show tags", an option's with "Show options", and a
 * day's with "Show days".
 */
function edgeFlags(shape: GraphShape, scene: GraphScene): { mutedEdge: Uint8Array; optionEdge: Uint8Array; dayEdge: Uint8Array } {
  const m = shape.source.length
  const mutedEdge = new Uint8Array(m)
  const optionEdge = new Uint8Array(m)
  const dayEdge = new Uint8Array(m)
  for (let e = 0; e < m; e++) {
    const a = Number(shape.source[e])
    const b = Number(shape.target[e])
    scene.dashed[e] = shape.edgeKind[e] === GRAPH_EDGE_SUPERTAG ? 1 : 0
    if (isMuted(shape, a) || isMuted(shape, b)) mutedEdge[e] = 1
    if (shape.kind[a] === GRAPH_NODE_OPTION || shape.kind[b] === GRAPH_NODE_OPTION) optionEdge[e] = 1
    if (shape.kind[a] === GRAPH_NODE_DAY || shape.kind[b] === GRAPH_NODE_DAY) dayEdge[e] = 1
  }
  return { mutedEdge, optionEdge, dayEdge }
}

/**
 * The scene from the shape, and everything the concerns share: null while
 * the view has no canvases yet. Builds the hover's first grid, and applies
 * the switches to the scene.
 */
export function createRun(hand: RunHandIns): GraphRun | null {
  const { shape, seeded, containerRef, canvasRef, glCanvasRef, localWhyRef, sceneLocalRef, lastSceneRef, tuningRef, visibilityRef, tagColorsRef } = hand
  const host = containerRef.current
  const canvasEl = canvasRef.current
  const glCanvas = glCanvasRef.current
  if (!host || !canvasEl || !glCanvas) return null
  const container: HTMLDivElement = host
  const canvas: HTMLCanvasElement = canvasEl
  const gpuCanvas: HTMLCanvasElement = glCanvas
  const context = canvas.getContext('2d')
  if (!context) return null
  const ctx: CanvasRenderingContext2D = context
  // A local graph (EA14e): its focus, and why it's built, which says what moves.
  const localView = isLocal(shape) ? shape : null
  const why = localWhyRef.current
  localWhyRef.current = 'keep'
  sceneLocalRef.current = localView !== null

  // The view's size, read live: the window may have been resized since
  // the build, and the fit and the centring have to use what is there.
  const viewSize = () => ({
    w: container.clientWidth || 800,
    h: container.clientHeight || 600,
  })

  const n = shape.slots.length
  const m = shape.source.length
  const isTag = (i: number) => shape.kind[i] === GRAPH_NODE_TAG
  // What the switches hide, for the forces and the drag: a hidden node
  // holds its spot, pinned, and exerts nothing (applyVisibilityToForces).
  // A local graph's walk took only what they show, and its focus whatever
  // they say, with every edge between them.
  const isHidden = (i: number) => localView === null && hiddenBy(shape, i, visibilityRef.current)

  // The scene: the nodes and edges as the painter reads them, by index.
  const scene: GraphScene = createScene(n, m, tuningRef.current.fadeZoom)
  if (localView !== null) {
    scene.more.set(localView.more)
    scene.focusedNode = localView.focus
  }
  // Where the next local graph's nodes start: these places, as they move.
  lastSceneRef.current = { indexOf: shape.indexOf, x: scene.x, y: scene.y }
  for (let i = 0; i < n; i++) {
    scene.r[i] = nodeRadius(shape, i)
    scene.tag[i] = isTag(i) ? 1 : 0
  }
  // The labels' order of importance: the most connected node first, as
  // its radius says, then by index.
  Int32Array.from({ length: n }, (_, i) => i)
    .sort((a, b) => Number(scene.r[b]) - Number(scene.r[a]) || a - b)
    .forEach((i, at) => {
      scene.rank[i] = at
    })
  let maxR = 0
  for (let i = 0; i < n; i++) maxR = Math.max(maxR, Number(scene.r[i]))
  scene.source.set(shape.source)
  scene.target.set(shape.target)
  const { mutedEdge, optionEdge, dayEdge } = edgeFlags(shape, scene)
  /** Each neighbour of node `i`, once. */
  function eachNeighbour(i: number, visit: (j: number) => void) {
    for (let k = Number(shape.firstNeighbour[i]); k < Number(shape.firstNeighbour[i + 1]); k++) visit(Number(shape.neighbours[k]))
  }
  // Hover reads a grid of the places (lib/graph-grid.ts, EA14c), built on
  // a thread of its own as the layout moves them. `drift` is how far any
  // node stands, across or down, from where the grid filed it; a lookup
  // widens by it, so it finds what testing every node finds, and past half
  // a cell the grid is built again.
  let gridX: Float64Array | null = null
  let gridY: Float64Array | null = null
  let gridAsked = false
  function driftFrom(fromX: Float64Array, fromY: Float64Array): number {
    let most = 0
    for (let i = 0; i < n; i++) {
      most = Math.max(most, Math.abs(Number(scene.x[i]) - Number(fromX[i])), Math.abs(Number(scene.y[i]) - Number(fromY[i])))
    }
    return most
  }
  function askGrid() {
    if (gridAsked) return
    gridAsked = true
    const atX = scene.x.slice()
    const atY = scene.y.slice()
    void buildGridAway(atX.slice(), atY.slice(), Math.max(1, 2 * maxR * tuningRef.current.nodeSize)).then((grid) => {
      gridAsked = false
      if (!run.alive) return
      gridX = atX
      gridY = atY
      run.near = { grid, drift: driftFrom(atX, atY), maxR }
      if (run.near.drift > grid.cell / 2) askGrid()
    })
  }
  // The scene holds the places (EA14d): the layout writes them there, and
  // the grid's drift follows.
  function placesMoved() {
    if (gridX === null || gridY === null || run.near === null) return
    let drift = 0
    for (let i = 0; i < n; i++) {
      drift = Math.max(drift, Math.abs(Number(scene.x[i]) - Number(gridX[i])), Math.abs(Number(scene.y[i]) - Number(gridY[i])))
    }
    run.near.drift = drift
    if (drift > run.near.grid.cell / 2) askGrid()
  }
  scene.x.set(seeded.x)
  scene.y.set(seeded.y)
  askGrid()
  // A first layout in levels (EA14d, part 4): a node whose level hasn't
  // come (`waitingFor`) is out of the drawing, the hover, the labels and
  // the runs, and so are its edges.
  const lineOff = new Uint8Array(m)
  function applyVisibility() {
    const off = hand.linesRef.current.hidden
    for (let e = 0; e < m; e++) lineOff[e] = Number(off.has(Number(shape.edgeSlots[e])))
    const { showTags, showOptions, showUntagged, showDays } = visibilityRef.current
    const waits = run.waitingFor
    for (let i = 0; i < n; i++) scene.hidden[i] = isHidden(i) || (waits !== null && waits[i] !== 0) ? 1 : 0
    const switched = localView === null
    for (let e = 0; e < m; e++) {
      scene.edgeHidden[e] =
        lineOff[e] !== 0 ||
        (switched && scene.dashed[e] !== 0 && !showTags) ||
        (switched && optionEdge[e] !== 0 && !showOptions) ||
        (switched && mutedEdge[e] !== 0 && !showUntagged) ||
        (switched && dayEdge[e] !== 0 && !showDays) ||
        (waits !== null && (waits[Number(scene.source[e])] !== 0 || waits[Number(scene.target[e])] !== 0))
          ? 1
          : 0
    }
  }

  // The parts the concerns share, in the order the build made them: the
  // paints and the GPU's layer (the frames), then what the labels, the
  // drag, the camera and the layouts keep. Only the layer's context and
  // the paints touch the page; the rest is made in memory.
  const paints = resolveGraphPaints(container, tagColorsRef.current.values())
  const channels = new ColorChannels()
  const layer = new GraphLayer(gpuCanvas, scene, channels)
  const saved = seeded.placed.slice()
  let savedCount = 0
  for (let i = 0; i < n; i++) savedCount += Number(saved[i])
  const run: GraphRun = {
    ...hand,
    container,
    canvas,
    gpuCanvas,
    ctx,
    localView,
    why,
    n,
    m,
    scene,
    maxR,
    mutedEdge,
    optionEdge,
    dayEdge,
    lineOff,
    viewSize,
    isTag,
    isHidden,
    eachNeighbour,
    placesMoved,
    applyVisibility,
    channels,
    layer,
    known: new Uint8Array(n),
    probeNames: new Map<number, { id: string; label: string }>(),
    probeStale: new Set<number>(),
    dragBehavior: d3Drag<HTMLCanvasElement, unknown, DragSubject>(),
    canvasSel: select<HTMLCanvasElement, unknown>(canvas),
    zoomBehavior: d3Zoom<HTMLCanvasElement, unknown>(),
    layout: new GpuLayout(present(gpuCanvas.getContext('webgl2'), 'a WebGL2 context'), layer, scene),
    saved,
    roomy: localView !== null && n <= ROOM_MOST,
    ...startState(paints, savedCount),
    ...unsetSlots(),
  }
  applyVisibility()
  return run
}
