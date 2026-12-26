// The Graph's layout on the GPU (EA14d, docs/plans/ea14-the-graph-at-a-million.md).
//
// cosmos.gl's simulation (`GraphSimulation`: its forces, with no drawing of
// its own) runs on the drawing's own WebGL2 context, so its places reach the
// drawing by a GPU pass (`GraphLayer.copyLayoutPlaces`). From 100,000 nodes
// up a step takes longer than a frame (23 ms at 100,000, 201 ms at a
// million), and the GPU runs one queue, so a frame waits behind a step: each
// step runs as a queue of jobs, cosmos.gl's passes called in its own order,
// the repulsion's last pass (115 ms at a million) drawn in bands of the
// nodes, a busy node's links walked a range at a time (a tag's 112,728 at a
// million, 75 ms in one pass), and each frame takes the jobs its budget
// holds. Fences keep the GPU's queue to two frames of them: a frame whose
// jobs of two frames back the GPU hasn't finished runs none. (With one frame,
// at a million every other frame waited.)
//
// The jobs reach into cosmos.gl's inner parts (`passesOf`), pinned at 3.5.1
// at your word (2026-11-11). An update that moves them is caught here, and
// the layout then runs cosmos.gl's whole steps; `graph-layout.test.ts` fails
// on such an update.
//
// The window's copy of the places (labels, line names, hover, saving) is read
// back after a frame that moved them; while reads land between frames the
// drawing shows a read's places as it lands, so nodes and labels move together
// (your report of 2026-12-25), and a frame that moves them while a read is late
// draws them at once. Reads slower than two frames (E27) keep 4 a second. A
// gliding run lands its reads as targets the scene follows (`into`, graph-glide.ts).
//
// A run's data is built on a thread of its own (lib/graph-load.ts, EA14d part
// 4b): cosmos.gl built it on the window's, 710 to 860 ms at a million nodes
// each time a run of the whole graph started. The run waits for it, the
// drawing going on, and its uploads go as jobs of their own, a band of rows
// at a time, before its steps.

import type { GraphSimulation } from '@cosmos.gl/graph'
import type { GraphLayer } from './graph-gl'
import type { GraphScene } from './graph-scene'
import { LayoutRandom, type LoadData } from './graph-load'
import { loadAway } from './graph-load-worker'

/** cosmos.gl's alpha floor: a run ends below it (its `j`). */
const ALPHA_MIN = 1e-3
/**
 * The GPU's time a frame gives the layout at first, in the jobs' estimated
 * ms (`guessMs`); the frames move it (`nextBudget`), between these.
 */
const LAYOUT_MS = 6
const BUDGET_LEAST = 1
/** Frames of jobs the GPU's queue holds at most. */
const FRAMES_QUEUED = 2
/**
 * Steps a frame takes at most, however cheap: drawn as they land, a run of a few hundred steps moves over about
 * a second at evalspace's size, as d3-force's ticks did. A gliding run (`into`) is paced by its glide, and takes
 * three times as many (#2066): its run ends in a third of the time, 0.25 s at 480 nodes; more overran the GPU's queue.
 */
const STEPS_A_FRAME_MOST = 4
const STEPS_GLIDING_MOST = 12
/** What a pass costs whatever its size, in ms: its draw call and luma.gl's work around it. */
const JOB_OVERHEAD_MS = 0.1
/**
 * A link a node walks, in ms: one GPU thread reads them in turn, so a pass
 * lasts as long as its busiest node's walk (a tag's 112,728 links at a
 * million nodes, 75 ms in one pass; EA14d, part 2).
 */
export const LINK_MS = 0.00065
/** The fewest links a pass walks of a node's, however tight the budget. */
const LINKS_LEAST = 1024
const BUDGET_MOST = 14
/** After a landing the next read waits what the landing took, divided by this: the window's share it may take. */
const READ_SHARE = 0.25
/** A read landing within this many frames keeps the drawing and the labels in step; after two slower ones in a row, reads start every `READ_EVERY_MS`. */
const READ_PROMPT_FRAMES = 2
const READ_EVERY_MS = 250
/** The most a load's upload job sends to the GPU: a band of a texture's rows. */
const UPLOAD_BAND_BYTES = 4 << 20
/** An upload's time on the window's thread, in ms a MB: 75 to 102 ms for 372 to 497 MB at a million (EA14d, part 4b). */
const UPLOAD_MS_PER_MB = 0.2
/** A load's job that sends nothing: a force's own setup, its buffers of indices made where the size changed. */
const LOAD_SETUP_MS = 2

/** Where the run's space sits in the world: space = (world − c) × scale + side / 2. */
export interface LayoutMap {
  side: number
  scale: number
  cx: number
  cy: number
}

/** cosmos.gl's forces, in its own terms and the run's space units. */
export interface LayoutForces {
  linkDistance: number
  linkSpring: number
  repulsion: number
  gravity: number
  centre: number
  friction: number
  /** Steps from an alpha of 1 to the floor. */
  decay: number
  collision: number
  /** Added to each node's radius for the collision, world units. */
  padding: number
  /** Each link's rest length varies at random within this range of `linkDistance` (cosmos.gl's default, [1, 1.2]). */
  linkVariation?: [number, number]
}

/** A run: the nodes it moves and holds, their links and sizes, and how warm it starts. */
export interface LayoutRun {
  /** Each node's index in the scene, in the run's order. */
  nodes: Int32Array
  /** Pairs of indices in the run. */
  links: Float32Array
  /** Per node in the run: 1 holds its place. */
  pinned: Uint8Array
  /** Per node in the run: its radius, in world units. */
  radii: Float32Array
  alpha: number
  forces: LayoutForces
}

/** A job's kind, timed as one: its cost a frame's budget counts. */
export type JobKind = 'gravity' | 'centre' | 'pairs' | 'level' | 'slot' | 'band' | 'update' | 'linkIn' | 'linkOut' | 'linkRange' | 'collision' | 'alpha' | 'load'

export interface Job {
  kind: JobKind
  run(): void
  /** The places moved when it ends: the drawing takes them. */
  moves: boolean
  /** It swaps the places' two textures and leaves them unmoved: a pass that moves them follows. */
  swaps?: boolean
  /** The most links one node walks in it: a link pass lasts as long as that walk. */
  links?: number
  /** A load's job: what it sends to the GPU. */
  bytes?: number
}

/** The power of two the run's space takes: room for the graph to spread twice its size, and the scale that fits it. */
export function layoutMap(xs: ArrayLike<number>, ys: ArrayLike<number>, nodes: ArrayLike<number>, maxSide: number): LayoutMap {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let k = 0; k < nodes.length; k++) {
    const i = Number(nodes[k])
    const x = Number(xs[i]), y = Number(ys[i])
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  if (!isFinite(x0)) return { side: 1024, scale: 1, cx: 0, cy: 0 }
  const room = 2 * Math.max(x1 - x0, y1 - y0, 256)
  let side = 1024
  while (side < room && side < maxSide) side *= 2
  side = Math.min(side, maxSide)
  return { side, scale: Math.min(1, side / room), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 }
}

/** The widest space cosmos.gl takes: under the GPU's largest texture, a power of two (its `adjustSpaceSize`). */
export function layoutSideMost(gl: WebGL2RenderingContext): number {
  const most = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096
  return Math.max(1024, most / 2)
}

/** The repulsion's last pass, cut into bands of the nodes that each fit `bandMs`. */
export function bandsFor(forcesMs: number, bandMs: number, side: number): number {
  if (!(forcesMs > 0)) return 1
  return Math.max(1, Math.min(side, Math.ceil(forcesMs / bandMs)))
}

/** The links a link pass walks of each node's, so a pass of `passMs` and its walk fit `budgetMs`. */
export function linksPerPassFor(budgetMs: number, passMs: number): number {
  return Math.max(LINKS_LEAST, Math.floor((budgetMs - passMs) / LINK_MS))
}

/**
 * The frame's budget after a frame `gap` ms from the last, where frames come
 * every `interval` ms: it grows while frames come on time, and shrinks when
 * one is late. The GPU's own timer can't set it: on ANGLE over Metal a query
 * reads several ms for a pass that costs next to nothing (EA14d, the build).
 * A gap past 100 ms is a pause between frames, not a late one.
 */
export function nextBudget(budget: number, gap: number, interval: number): number {
  if (!(gap > 0) || gap > 100) return budget
  if (gap > interval * 1.5) return Math.max(BUDGET_LEAST, budget * 0.6)
  return Math.min(BUDGET_MOST, budget + 0.25)
}

/**
 * The jobs a frame takes: from the queue's head, while the budget holds
 * their estimates. At least one when `atLeastOne` (a frame's first take:
 * the queue never stalls).
 */
export function takeJobs(queue: readonly Job[], estimate: (job: Job) => number, budgetMs: number, atLeastOne = true): number {
  let spent = 0
  let n = 0
  for (const job of queue) {
    const ms = estimate(job)
    if ((n > 0 || !atLeastOne) && spent + ms > budgetMs) break
    spent += ms
    n++
  }
  return n
}

// cosmos.gl's inner parts the jobs call (3.5.1). Everything here is
// private to it: `passesOf` checks each is there.
interface Store {
  alpha: number
  alphaTarget: number
  simulationProgress: number
  isSimulationRunning: boolean
  pointsTextureSize: number
  linksTextureSize: number
  addAlpha(decay: number): number
  getRandomFloat(from: number, to: number): number
}
interface Force {
  run(): void
}
/** Patched (patches/@cosmos.gl__graph@3.5.1.patch): a node's links walked a range at a time. */
interface LinkForce extends Force {
  /** The links a pass walks of each node's. */
  linksPerPass: number
  /** The most links a node has. */
  readonly maxPointDegree: number
  /** The passes a run takes, `linksPerPass` of each node's links a pass. */
  readonly passes: number
  runPass(r: number): void
}
interface ManyBody {
  usesAllPairs: boolean
  levels: number
  nearFieldSlots: number
  drawAllPairsForce(): void
  /** Patched (patches/@cosmos.gl__graph@3.5.1.patch): a range of the grid's levels. */
  drawLevels(from?: number, to?: number): void
  /** Patched: a range of the near field's passes, with the tick's seed. */
  drawNearFieldSlots(from?: number, to?: number, seed?: number): void
  drawForces(): void
}
interface Collision extends Force {
  create(): void
  initPrograms(): void
}
export interface Passes {
  store: Store
  config: { simulationGravity: number; simulationCenter: number; simulationCollision: number; simulationDecay: number }
  points: { swapFbo(): void; updatePosition(): void; previousPositionTexture?: unknown }
  manyBody: ManyBody
  gravity: Force | undefined
  centre: Force | undefined
  linkIn: LinkForce | undefined
  linkOut: LinkForce | undefined
  collision: Collision | undefined
  /** Runs `work` under the GL state cosmos.gl's passes assume, the drawing's put back after. */
  guard(work: () => void): void
  /** The collision force made, as cosmos.gl makes it at its first step that needs it. */
  ensureCollision(): void
}

/** cosmos.gl's inner parts, or null where an update moved one. */
function passesOf(sim: GraphSimulation): Passes | null {
  const s = sim as unknown as Record<string, unknown>
  const fn = (o: unknown, name: string) => typeof (o as Record<string, unknown> | undefined)?.[name] === 'function'
  const store = s['store'] as Store | undefined
  const points = s['points'] as Passes['points'] | undefined
  const manyBody = s['forceManyBody'] as ManyBody | undefined
  const linked = (o: unknown) => fn(o, 'runPass') && String((o as LinkForce).runPass).startsWith('runPass(r)') &&
    typeof (o as LinkForce).linksPerPass === 'number' && typeof (o as LinkForce).maxPointDegree === 'number'
  if (
    !store || typeof store.alpha !== 'number' || !fn(store, 'addAlpha') ||
    !points || !fn(points, 'swapFbo') || !fn(points, 'updatePosition') ||
    !manyBody || !fn(manyBody, 'drawLevels') || !fn(manyBody, 'drawNearFieldSlots') || !fn(manyBody, 'drawForces') ||
    !fn(manyBody, 'drawAllPairsForce') || typeof manyBody.usesAllPairs !== 'boolean' ||
    typeof manyBody.levels !== 'number' || typeof manyBody.nearFieldSlots !== 'number' || !fn(store, 'getRandomFloat') ||
    // The patch's ranges, which an install without it leaves out.
    !String(manyBody.drawLevels).startsWith('drawLevels(from = 0') || !String(manyBody.drawNearFieldSlots).startsWith('drawNearFieldSlots(from = 0') ||
    !linked(s['forceLinkIncoming']) || !linked(s['forceLinkOutgoing']) ||
    !fn(s, 'withExternalDeviceState') || typeof s['config'] !== 'object'
  ) {
    return null
  }
  const force = (name: string): Force | undefined => (fn(s[name], 'run') ? (s[name] as Force) : undefined)
  const guard = (s['withExternalDeviceState'] as (work: () => void) => void).bind(sim)
  return {
    store,
    config: s['config'] as Passes['config'],
    points,
    manyBody,
    gravity: force('forceGravity'),
    centre: force('forceCenter'),
    linkIn: s['forceLinkIncoming'] as LinkForce,
    linkOut: s['forceLinkOutgoing'] as LinkForce,
    get collision() {
      return force('forceCollision') as Collision | undefined
    },
    guard,
    ensureCollision() {
      if (s['isForceCollisionReady'] === true) return
      const c = force('forceCollision') as Collision | undefined
      if (!c || !fn(c, 'create') || !fn(c, 'initPrograms')) return
      c.create()
      c.initPrograms()
      s['isForceCollisionReady'] = true
    },
  }
}

/** Patched (patches/@cosmos.gl__graph@3.5.1.patch, EA14d part 4b): a run's data built elsewhere, loaded in pieces. */
interface Prepared {
  loadPrepared(data: LoadData, alpha: number, bandBytes: number): Array<{ bytes: number; run(): void }>
}

/** The simulation's prepared load and its random numbers, or null without the patch. */
function preparedOf(sim: GraphSimulation): { load: Prepared; random: LayoutRandom } | null {
  const s = sim as unknown as { loadPrepared?: unknown; store?: { random?: unknown } }
  const random = s.store?.random
  if (typeof s.loadPrepared !== 'function' || !(random instanceof LayoutRandom)) return null
  return { load: sim as unknown as Prepared, random }
}

/**
 * One step's jobs, in the order cosmos.gl's step runs its passes
 * (`runStepPasses`): each force moves the places before the next reads
 * them. The repulsion runs a job per level of its grid and per pass of its
 * near field (the patch's ranges), the near field's seed drawn once a step
 * as cosmos.gl draws it; its last pass is drawn a band of rows of the places
 * at a time, through a scissor: its target, the velocities, is cleared
 * within it. Each link force walks `linksPerPass` of a node's links a job
 * (the patch's `runPass`), each job from the velocities the one before it
 * left, so a node's sum keeps cosmos.gl's order.
 */
export function stepJobs(p: Passes, gl: WebGL2RenderingContext, bands: number, linksPerPass: number, onAlpha: () => void): Job[] {
  const jobs: Job[] = []
  const { points, manyBody, config } = p
  const pass = (kind: JobKind, work: () => void, moves = true, swaps = false): Job => ({ kind, run: () => p.guard(work), moves, swaps })
  if (config.simulationGravity && p.gravity) {
    const f = p.gravity
    jobs.push(pass('gravity', () => { points.swapFbo(); f.run(); points.updatePosition() }))
  }
  if (config.simulationCenter && p.centre) {
    const f = p.centre
    jobs.push(pass('centre', () => { points.swapFbo(); f.run(); points.updatePosition() }))
  }
  if (manyBody.usesAllPairs) {
    jobs.push(pass('pairs', () => { points.swapFbo(); manyBody.drawAllPairsForce(); points.updatePosition() }))
  } else {
    const levels = Math.max(1, manyBody.levels)
    for (let l = 0; l < levels; l++) {
      jobs.push(pass('level', () => {
        if (l === 0) points.swapFbo()
        manyBody.drawLevels(l, l + 1)
      }, false, l === 0))
    }
    let seed = 0
    for (let r = 0; r < manyBody.nearFieldSlots; r++) {
      jobs.push(pass('slot', () => {
        if (r === 0) seed = p.store.getRandomFloat(0, 1)
        manyBody.drawNearFieldSlots(r, r + 1, seed)
      }, false))
    }
    const side = p.store.pointsTextureSize
    const rows = Math.ceil(side / Math.max(1, bands))
    for (let r = 0; r < side; r += rows) {
      const h = Math.min(rows, side - r)
      jobs.push(pass('band', () => {
        gl.enable(gl.SCISSOR_TEST)
        gl.scissor(0, r, side, h)
        manyBody.drawForces()
        gl.disable(gl.SCISSOR_TEST)
      }, false))
    }
    jobs.push(pass('update', () => points.updatePosition()))
  }
  if (p.store.linksTextureSize && p.linkIn && p.linkOut) {
    for (const [kind, f] of [['linkIn', p.linkIn], ['linkOut', p.linkOut]] as const) {
      f.linksPerPass = linksPerPass
      const n = f.passes
      for (let r = 0; r < n; r++) {
        const first = r === 0
        const last = r === n - 1
        const job = pass(first ? kind : 'linkRange', () => {
          if (first) points.swapFbo()
          f.runPass(r)
          if (last) points.updatePosition()
        }, last, first && !last)
        job.links = Math.max(0, Math.min(linksPerPass, f.maxPointDegree - (first ? 0 : r * linksPerPass)))
        jobs.push(job)
      }
    }
  }
  if (config.simulationCollision) {
    p.ensureCollision()
    const c = p.collision
    if (c) jobs.push(pass('collision', () => { points.swapFbo(); c.run(); points.updatePosition() }))
  }
  jobs.push({ kind: 'alpha', run: onAlpha, moves: false })
  return jobs
}

/**
 * A job's GPU time at `n` nodes, in ms, from EA14d's measure at a million
 * (by the clock, a read waiting for each pass): what the jobs cost against
 * each other, which the frame's budget scales. A band's is the whole pass's,
 * which the bands share. A link pass's is before its walk (`Job.links`): a
 * first range, where every node walks its own links, and a range after it,
 * where the busy nodes alone walk and the rest copy their velocities across
 * (EA14d, part 2, timed by a fence ten passes at a time).
 */
export function guessMs(kind: JobKind, n: number): number {
  const m = n / 1e6
  switch (kind) {
    case 'band': return 115 * m
    case 'level':
    case 'slot': return JOB_OVERHEAD_MS + 5 * m
    case 'linkIn':
    case 'linkOut': return JOB_OVERHEAD_MS + 6 * m
    case 'linkRange': return JOB_OVERHEAD_MS + 2 * m
    // cosmos.gl reads every pair up to 4,096 nodes (its ALL_PAIRS_MAX_POINTS).
    case 'pairs': return JOB_OVERHEAD_MS + 3 * (n / 4096) ** 2
    case 'alpha': return 0
    case 'load': return JOB_OVERHEAD_MS
    default: return JOB_OVERHEAD_MS + 1.5 * m
  }
}

/**
 * The forces in the run's space, `scale` of its units to a world unit, as
 * cosmos.gl's settings. The links' rest length, the sizes and the padding
 * scale with it, and gravity, the springs and the collision move a node by a
 * share of a distance. The repulsion falls off as one over the distance, so
 * it takes the scale's square: unscaled, a graph that needs a space wider
 * than the GPU's (past about 13,000 nodes) was pushed 1/scale² too hard, 7.7
 * times at 100,000, swelled to the space's walls, and linked nodes stood
 * apart (EA14d, part 4). Evalspace's runs fit at scale 1.
 */
export function layoutConfig(f: LayoutForces, scale: number) {
  const s = scale
  return {
    simulationLinkDistance: f.linkDistance * s,
    simulationLinkSpring: f.linkSpring,
    simulationRepulsion: f.repulsion * s * s,
    simulationGravity: f.gravity,
    simulationCenter: f.centre,
    simulationFriction: f.friction,
    simulationDecay: f.decay,
    simulationCollision: f.collision,
    simulationCollisionPadding: f.padding * s,
    ...(f.linkVariation ? { simulationLinkDistRandomVariationRange: f.linkVariation } : {}),
  }
}

/** The layout on the GPU, for one build of the scene. */
export class GpuLayout {
  private sim: GraphSimulation | null = null
  private making: Promise<GraphSimulation | null> | null = null
  private side = 0
  private passes: Passes | null = null
  private run: LayoutRun | null = null
  private map: LayoutMap = { side: 1024, scale: 1, cx: 0, cy: 0 }
  private queue: Job[] = []
  private bands = 1
  // The fences after the last two frames' jobs, oldest first.
  private fences: WebGLSync[] = []
  // The frame's budget, and the gaps between frames it reads.
  private budgetMs = LAYOUT_MS
  private lastFrame = 0
  private gaps: number[] = []
  // Frames that ran jobs, and frames whose last jobs the GPU hadn't finished.
  private ran = 0
  private waited = 0
  private version = 0
  private reading = false
  // Places moved since the last read began; when the next may start; when the last began; slow reads in a row; the drawing went ahead of the read under way.
  private unread = false
  private readAfter = 0
  private readStarted = 0
  private slowReads = 0
  private ahead = false
  private readOut: Float32Array | null = null
  private holding = false
  // The run's data is in the simulation.
  private loaded = false
  // The run's data on its way: what drops it while the thread builds it,
  // then its uploads, each a job, and the run's start after the last.
  private dropLoad: (() => void) | null = null
  private loading: Job[] = []
  private onLoaded: (() => void) | null = null
  // What came for the run while its data loaded: nodes set down by hand
  // (index in the run, x, y in its space), and the warmth a slider asked.
  private pendingPlaces: number[] = []
  private pendingWarm: number | null = null
  // A pass swapped the places without moving them yet (the repulsion's
  // first job): a hold that drops the rest swaps them back.
  private swapped = false
  private ending = false
  private disposed = false
  /** Steps the runs have taken, for probes. */
  steps = 0

  /** The frame's budget, the bands and the frames' interval, for probes. */
  budget(): { ms: number; bands: number; interval: number; ran: number; waited: number } {
    return { ms: Math.round(this.budgetMs * 100) / 100, bands: this.bands, interval: Math.round(this.interval() * 10) / 10, ran: this.ran, waited: this.waited }
  }
  /** Each job as a frame runs it, with its estimate, for probes. */
  onJob: ((job: Job, ms: number) => void) | null = null
  /** The window's copy moved: a read-back landed in the scene, and the drawing shows it. */
  onPlaces: (() => void) | null = null
  /** The run ended, its last places in the scene. */
  onEnd: (() => void) | null = null

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly layer: GraphLayer,
    private readonly scene: GraphScene,
  ) {}

  /** A run under way: steps left, or its last read still to land. */
  get running(): boolean {
    return this.run !== null
  }

  /** How far the run has come, 0 to 1: its steps, the alpha falling by a share a step from the run's own to the floor. */
  get progress(): number {
    const store = this.passes?.store
    if (!store || !this.run) return this.run ? 0 : 1
    const from = Math.max(this.run.alpha, ALPHA_MIN * 1.0001)
    return Math.min(1, Math.max(0, Math.log(from / Math.max(store.alpha, ALPHA_MIN)) / Math.log(from / ALPHA_MIN)))
  }

  /** Where a read lands the run's places: a glide's targets, set before `start`; null for the scene. */
  into: { x: Float64Array; y: Float64Array } | null = null
  /** Whether the drawing's places come from the GPU while a run moves them (else from the window's copy). */
  get drawsPlaces(): boolean {
    return this.run !== null && this.copies
  }
  private copies = false

  /** Starts a run from the scene's places; one under way gives way to it. */
  start(run: LayoutRun): void {
    this.version++
    this.run = run
    this.queue = []
    this.ending = false
    this.holding = false
    this.swapped = false
    // Until the run's data loads, the simulation is the last run's, ended.
    this.loaded = false
    this.passes = null
    this.dropLoad?.()
    this.dropLoad = null
    this.loading = []
    this.onLoaded = null
    this.pendingPlaces = []
    this.pendingWarm = null
    this.map = layoutMap(this.scene.x, this.scene.y, run.nodes, this.maxSide())
    const index = new Int32Array(this.scene.count).fill(-1)
    for (let k = 0; k < run.nodes.length; k++) index[Number(run.nodes[k])] = k
    this.copies = this.into === null && this.layer.layoutNodes(index)
    const version = this.version
    void this.simulation(this.map.side).then(sim => {
      if (sim === null || this.disposed || version !== this.version) return
      this.load(sim, run)
    })
  }

  /** The run's forces changed under it: a slider. */
  setForces(forces: LayoutForces): void {
    if (!this.run) return
    this.run.forces = forces
    this.sim?.setConfig(this.config(forces))
  }

  /** How warm the run stays: above the floor while a slider moves, 0 to cool. */
  warm(target: number): void {
    const store = this.passes?.store
    if (store) store.alphaTarget = target
    else if (this.run) this.pendingWarm = target
  }

  /**
   * Stops the run where it stands, its places read into the scene before it
   * returns: a drag takes hold, the Graph hides. The step under way is
   * dropped, its alpha kept; the places are those of its last pass that
   * moved them. The read waits for the GPU's queue, two frames of jobs at
   * most, and a read still under way is dropped, being older.
   */
  hold(): void {
    if (this.holding) return
    this.holding = true
    if (this.swapped && this.passes) {
      const points = this.passes.points
      this.passes.guard(() => points.swapFbo())
    }
    this.swapped = false
    this.queue = []
    this.readGen++
    const sim = this.sim
    const run = this.run
    if (!sim || !run || !this.passes) return
    const out = sim.getPointPositionsArray(this.holdOut ?? undefined)
    this.holdOut = out
    this.land(out, run)
  }
  // The buffer a hold reads into, apart from the reads under way.
  private holdOut: Float32Array | null = null
  // Each read's number: a read that lands after a newer one began is dropped.
  private readGen = 0

  release(): void {
    this.holding = false
  }

  /** Held by `hold`: no steps run until `release`. */
  get held(): boolean {
    return this.holding
  }

  /** A node set down by hand during a run: its place in the run, held there. */
  place(sceneIndex: number, x: number, y: number): void {
    const run = this.run
    if (!run) return
    const k = run.nodes.indexOf(sceneIndex)
    if (k === -1) return
    const { scale, side, cx, cy } = this.map
    const sx = (x - cx) * scale + side / 2
    const sy = (y - cy) * scale + side / 2
    run.pinned[k] = 1
    const sim = this.sim
    // Its data still loading: set down once it has.
    if (!sim || !this.loaded) {
      this.pendingPlaces.push(k, sx, sy)
      return
    }
    sim.setPointPosition(k, sx, sy)
    sim.setPinnedPoint(k, true)
  }

  /** Ends the run where it stands, its places read back first. */
  stop(): void {
    if (!this.run) return
    this.holding = true
    this.finish()
  }

  /** This frame's jobs. True while the run wants frames. */
  frame(now: number): boolean {
    const run = this.run
    if (!run) return false
    this.paced(now)
    const sim = this.sim
    // The run's data on its thread, or the run ending.
    if (sim === null || this.ending || (!this.loaded && this.loading.length === 0)) return true
    if (this.holding) return false
    const gl = this.gl
    const oldest = this.fences.length >= FRAMES_QUEUED ? this.fences[0] : undefined
    if (oldest !== undefined) {
      if (gl.getSyncParameter(oldest, gl.SYNC_STATUS) !== gl.SIGNALED) {
        this.waited++
        return true
      }
      gl.deleteSync(oldest)
      this.fences.shift()
    }
    const p = this.passes
    let moved = false // by this frame's jobs
    if (!this.loaded) {
      // The run's uploads, as many as the budget holds.
      this.ran++
      const n = takeJobs(this.loading, job => this.estimate(job), this.budgetMs)
      for (const job of this.loading.splice(0, n)) {
        this.onJob?.(job, this.estimate(job))
        job.run()
      }
      if (this.loading.length === 0) this.onLoaded?.()
    } else if (p === null) {
      // cosmos.gl's own step, whole, where its passes moved.
      sim.step()
      this.steps++
      this.unread = true
      moved = true
      if (!sim.isSimulationRunning) this.finish()
    } else {
      // As many jobs as the budget holds, steps after steps where they're cheap: a small graph takes several a frame.
      this.ran++
      let spent = 0
      for (let steps = 0, most = this.into === null ? STEPS_A_FRAME_MOST : STEPS_GLIDING_MOST; steps < most; steps++) {
        if (this.queue.length === 0) {
          if (this.run === null || this.ending || this.holding) break
          const n = run.nodes.length
          this.bands = bandsFor(guessMs('band', n), this.budgetMs, p.store.pointsTextureSize)
          this.queue = stepJobs(p, gl, this.bands, linksPerPassFor(this.budgetMs, guessMs('linkRange', n)), () => this.afterStep())
        }
        const n = takeJobs(this.queue, job => this.estimate(job), this.budgetMs - spent, spent === 0)
        for (const job of this.queue.splice(0, n)) {
          const ms = this.estimate(job)
          spent += ms
          this.onJob?.(job, ms)
          job.run()
          if (job.swaps) this.swapped = true
          if (job.moves) {
            this.swapped = false
            this.unread = true
            moved = true
          }
        }
        if (this.queue.length > 0 || spent >= this.budgetMs) break
      }
    }
    // The places these jobs moved, drawn and read back. Mid-swap a read holds a
    // step before: it waits a frame, unless the labels have waited `READ_EVERY_MS`.
    if (this.run !== null && this.loaded && !this.ending) {
      const due = now >= this.readAfter && (!this.swapped || now - this.readStarted >= READ_EVERY_MS)
      const shows = this.unread && !this.reading && due && this.read()
      if (moved && !shows && this.copyAside()) {
        this.layer.showLayoutPlaces()
        this.ahead = true
      }
    }
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    if (fence !== null) this.fences.push(fence)
    return true
  }

  /** The latest places on the GPU (mid-swap, in the other texture), copied aside for the drawing. */
  private copyAside(): boolean {
    if (!this.copies || !this.sim) return false
    const texture = this.sim.getPointPositionTexture()
    const latest = this.swapped ? this.passes?.points.previousPositionTexture : texture?.texture
    const handle = (latest as { handle?: WebGLTexture } | undefined)?.handle
    if (texture && handle && this.layer.copyLayoutPlaces(handle, texture.textureSize, this.map)) return true
    this.copies = false
    return false
  }

  /** The GPU's places as the drawing reads them, made again: a lost context came back. */
  restored(): void {
    this.readGen++
    this.dropLoad?.()
    this.dropLoad = null
    this.loading = []
    this.onLoaded = null
    this.sim = null
    this.passes = null
    this.making = null
    this.side = 0
    this.fences = []
    this.run = null
    this.queue = []
  }

  dispose(): void {
    this.disposed = true
    this.run = null
    this.queue = []
    this.dropLoad?.()
    this.dropLoad = null
    this.loading = []
    this.onLoaded = null
    const gl = this.gl
    if (!gl.isContextLost()) {
      for (const fence of this.fences) gl.deleteSync(fence)
      try {
        this.sim?.destroy()
      } catch {
        // why: the context went with it.
      }
    }
    this.fences = []
    this.sim = null
  }

  private maxSide(): number {
    return layoutSideMost(this.gl)
  }

  /** The simulation for a space of `side`, made once and again when the side changes. */
  private simulation(side: number): Promise<GraphSimulation | null> {
    if (this.sim !== null && this.side === side) return Promise.resolve(this.sim)
    if (this.making !== null && this.side === side) return this.making
    this.side = side
    const old = this.sim
    this.sim = null
    this.passes = null
    try {
      old?.destroy()
    } catch {
      // why: gone with a lost context.
    }
    const making = (async () => {
      const [{ GraphSimulation }, { webgl2Adapter }] = await Promise.all([import('@cosmos.gl/graph'), import('@luma.gl/webgl')])
      const device = webgl2Adapter.attach(this.gl)
      const sim = new GraphSimulation({ spaceSize: side, enableSimulation: true, rescalePositions: false, randomSeed: 1 }, device)
      await sim.ready
      // Its random numbers ours, so a thread can draw them in its place (lib/graph-load.ts).
      const store = (sim as unknown as { store?: { random?: unknown } }).store
      if (store) store.random = new LayoutRandom(1)
      return sim
    })().then(
      sim => {
        if (this.disposed || this.making !== making) {
          try {
            sim.destroy()
          } catch {
            // why: nothing to let go.
          }
          return null
        }
        this.sim = sim
        this.making = null
        return sim
      },
      (error: unknown) => {
        console.error('graph layout: cosmos.gl did not start', error)
        if (this.making === making) this.making = null
        return null
      },
    )
    this.making = making
    return making
  }

  private config(f: LayoutForces) {
    return layoutConfig(f, this.map.scale)
  }

  /**
   * The run's data into the simulation, warmed to the run's alpha: built on
   * a thread of its own, then uploaded a job at a time (`frame`). Without
   * the patch, cosmos.gl's own load, whole, on this thread.
   */
  private load(sim: GraphSimulation, run: LayoutRun): void {
    const { scale, side, cx, cy } = this.map
    const n = run.nodes.length
    const positions = new Float32Array(2 * n)
    const sizes = new Float32Array(n)
    for (let k = 0; k < n; k++) {
      const i = Number(run.nodes[k])
      positions[2 * k] = (Number(this.scene.x[i]) - cx) * scale + side / 2
      positions[2 * k + 1] = (Number(this.scene.y[i]) - cy) * scale + side / 2
      sizes[k] = 2 * Number(run.radii[k]) * scale
    }
    sim.setConfig(this.config(run.forces))
    const prepared = preparedOf(sim)
    if (prepared === null) {
      console.error('graph layout: cosmos.gl has no prepared load; its own runs on this thread')
      const pinned: number[] = []
      for (let k = 0; k < n; k++) if (run.pinned[k] !== 0) pinned.push(k)
      sim.setPointPositions(positions, true)
      sim.setPointSizes(sizes)
      sim.setLinks(run.links)
      sim.setPinnedPoints(pinned)
      sim.applyData(run.alpha)
      this.loadEnded(sim, run)
      return
    }
    const version = this.version
    this.dropLoad = loadAway({ positions, sizes, pinned: run.pinned.slice(), links: run.links, random: prepared.random.state }, data => {
      this.dropLoad = null
      if (version !== this.version || this.disposed || this.sim !== sim) return
      run.links = data.links
      prepared.random.state = data.random
      this.loading = prepared.load.loadPrepared(data, run.alpha, UPLOAD_BAND_BYTES).map(piece => ({ kind: 'load', run: piece.run, moves: false, bytes: piece.bytes }))
      this.onLoaded = () => {
        this.onLoaded = null
        if (version === this.version && !this.disposed && this.sim === sim) this.loadEnded(sim, run)
      }
      if (this.loading.length === 0) this.onLoaded()
    })
  }

  /** The run's data loaded: its start, and what came for it meanwhile. */
  private loadEnded(sim: GraphSimulation, run: LayoutRun): void {
    sim.start(run.alpha)
    this.passes = passesOf(sim)
    if (this.passes === null) console.error('graph layout: cosmos.gl moved its passes; whole steps run')
    this.loaded = true
    this.readOut = new Float32Array(2 * run.nodes.length)
    this.readAfter = 0
    this.ahead = false
    const places = this.pendingPlaces
    this.pendingPlaces = []
    for (let j = 0; j < places.length; j += 3) {
      sim.setPointPosition(Number(places[j]), Number(places[j + 1]), Number(places[j + 2]))
      sim.setPinnedPoint(Number(places[j]), true)
    }
    if (this.pendingWarm !== null && this.passes) this.passes.store.alphaTarget = this.pendingWarm
    this.pendingWarm = null
  }

  /** A step's last job: the alpha decayed, and the end below its floor. */
  private afterStep(): void {
    const p = this.passes
    const run = this.run
    if (!p || !run) return
    const store = p.store
    store.alpha += store.addAlpha(run.forces.decay)
    store.simulationProgress = this.progress
    this.steps++
    if (store.alpha < ALPHA_MIN && store.alphaTarget < ALPHA_MIN) this.finish()
  }

  /** The run's last places read back into the scene, then its end. */
  private finish(): void {
    this.ending = true
    const version = this.version
    const land = () => {
      if (version !== this.version || this.disposed) return
      this.run = null
      this.queue = []
      this.ending = false
      this.onEnd?.()
    }
    if (!this.loaded) {
      // Nothing moved yet: the scene holds the places.
      this.dropLoad?.()
      this.dropLoad = null
      this.loading = []
      this.onLoaded = null
      void Promise.resolve().then(land)
      return
    }
    if (this.reading) {
      const wait = () => (this.reading ? setTimeout(wait, 4) : void this.readNow().then(land))
      wait()
    } else {
      void this.readNow().then(land)
    }
  }

  /** The places these frames moved, read back; while reads land promptly, copied aside for the drawing, which says so. */
  private read(): boolean {
    this.unread = false
    this.readStarted = performance.now()
    const show = this.slowReads < 2 && !this.swapped && this.copyAside()
    if (show) this.ahead = false
    void this.readNow(show)
    return show
  }

  /** The GPU's places into the scene, for the run's nodes; with `show`, the drawing takes the copy set aside as it began, unless it went ahead. */
  private async readNow(show = false): Promise<void> {
    const sim = this.sim
    const run = this.run
    if (!sim || !run || !this.readOut) return
    this.reading = true
    const version = this.version
    const gen = this.readGen
    const started = performance.now()
    try {
      const out = await sim.getPointPositionsAsync(this.readOut)
      if (version !== this.version || gen !== this.readGen || this.disposed || out.length < 2 * run.nodes.length) return
      const began = performance.now()
      if (show && !this.ahead) this.layer.showLayoutPlaces()
      this.land(out, run)
      const landed = performance.now()
      this.slowReads = began - started > READ_PROMPT_FRAMES * this.interval() ? this.slowReads + 1 : 0
      this.readAfter = this.slowReads < 2 ? landed + (landed - began) / READ_SHARE : started + READ_EVERY_MS
    } finally {
      this.reading = false
    }
  }

  /** Places read from the GPU into the scene, or a glide's targets, for the run's nodes. */
  private land(out: Float32Array, run: LayoutRun): void {
    const { scale, side, cx, cy } = this.map
    const inv = 1 / scale
    const to = this.into ?? this.scene
    for (let k = 0; k < run.nodes.length; k++) {
      const i = Number(run.nodes[k])
      to.x[i] = (Number(out[2 * k]) - side / 2) * inv + cx
      to.y[i] = (Number(out[2 * k + 1]) - side / 2) * inv + cy
    }
    this.onPlaces?.()
  }

  private estimate(job: Job): number {
    if (job.kind === 'load') return JOB_OVERHEAD_MS + (job.bytes ? (job.bytes / 1e6) * UPLOAD_MS_PER_MB : LOAD_SETUP_MS)
    const ms = guessMs(job.kind, this.run?.nodes.length ?? 0)
    if (job.kind === 'band') return JOB_OVERHEAD_MS + ms / this.bands
    return ms + (job.links ?? 0) * LINK_MS
  }

  /**
   * The frames' interval: the gap a quarter of the last few seconds' frames
   * come within. Their shortest is a frame that caught up after a late one,
   * a few ms after it.
   */
  private interval(): number {
    if (this.gaps.length < 8) return 1000 / 60
    const sorted = [...this.gaps].sort((a, b) => a - b)
    return Math.max(4, Number(sorted[Math.floor(sorted.length / 4)]))
  }

  /** The budget moved by the gap since the last frame. */
  private paced(now: number): void {
    const gap = now - this.lastFrame
    this.lastFrame = now
    if (!(gap > 0) || gap > 100) return
    this.budgetMs = nextBudget(this.budgetMs, gap, this.interval())
    this.gaps.push(gap)
    if (this.gaps.length > 180) this.gaps.shift()
  }
}
