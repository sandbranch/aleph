// What a switch on the Graph's card shows and hides, fading (motion rule 4:
// what arrives takes `base`, what leaves takes `quick`).
//
// A switch hides a node at once for everything that reads `hidden`: the
// pointer, the labels' room, the layout's forces, the counts, a search's
// frame. Only the drawing goes on, for what is hidden and still in a fade
// (`nodeDrawn`, `edgeDrawn`), until the fade ends. So a node on its way out
// can't be hovered, clicked or pushed, and nothing has to remember to skip it.
//
// Each node and edge names the fade it is in by a slot, 0 for none, and a
// slot's opacity is one number: a frame of a fade writes `FADE_SLOTS` numbers
// to the GPU, however many nodes it moves. A switch turned back before its
// fade ends opens a new slot from the opacity the old one had reached, so
// nothing jumps, and what two switches change fades side by side.
// Pure, for tests.

/** The slots: 0 for what is in no fade, whole, and one for each fade under way. In a node's flags they are three bits. */
export const FADE_SLOTS = 8

interface Fade {
  from: number
  /** 1 for what arrives, 0 for what leaves. */
  to: 0 | 1
  duration: number
  /** The time of the first frame that drew it; null before. The work of the switch itself takes nothing off the fade. */
  start: number | null
  /** The zooms the labels on their way out had their room from: the placement forgets a hidden node's. */
  zooms: Map<number, number>
}

export interface GraphFades {
  /** Each node's slot, and each edge's. */
  node: Uint8Array
  edge: Uint8Array
  /** The opacity of each slot now, and where its fade ends. */
  opacity: Float32Array
  ends: Float32Array
  running: Array<Fade | null>
}

/** What the fades read of a scene (`GraphScene`). */
export interface FadingScene {
  hidden: Uint8Array
  edgeHidden: Uint8Array
  labelZoom: Float64Array
  fades: GraphFades
}

export function noFades(count: number, edgeCount: number): GraphFades {
  return {
    node: new Uint8Array(count),
    edge: new Uint8Array(edgeCount),
    opacity: new Float32Array(FADE_SLOTS).fill(1),
    ends: new Float32Array(FADE_SLOTS).fill(1),
    running: Array.from({ length: FADE_SLOTS }, () => null),
  }
}

/** Whether node `i` is drawn: shown, or on its way out. */
export const nodeDrawn = (scene: FadingScene, i: number): boolean => scene.hidden[i] === 0 || scene.fades.node[i] !== 0
/** Whether edge `e` is. */
export const edgeDrawn = (scene: FadingScene, e: number): boolean => scene.edgeHidden[e] === 0 || scene.fades.edge[e] !== 0
/** How far in a drawn node is, 1 when it is in no fade. */
export const nodeFade = (scene: FadingScene, i: number): number => Number(scene.fades.opacity[Number(scene.fades.node[i])])
/** How far in a drawn edge is. */
export const edgeFade = (scene: FadingScene, e: number): number => Number(scene.fades.opacity[Number(scene.fades.edge[e])])

/** The zoom a drawn node's label has room from: on its way out, the one it had. */
export function labelZoomOf(scene: FadingScene, i: number): number {
  if (scene.hidden[i] === 0) return Number(scene.labelZoom[i])
  return scene.fades.running[Number(scene.fades.node[i])]?.zooms.get(i) ?? Infinity
}

/** The nodes on their way out whose labels had room. */
export function leavingLabels(scene: FadingScene): number[] {
  const out: number[] = []
  scene.fades.running.forEach((fade, slot) => {
    if (fade !== null) for (const i of fade.zooms.keys()) if (scene.fades.node[i] === slot && scene.hidden[i] !== 0) out.push(i)
  })
  return out
}

/** A slot's fade over: what was in it is in none. */
function land(fades: GraphFades, slot: number): void {
  for (const of of [fades.node, fades.edge]) {
    for (let k = of.indexOf(slot); k !== -1; k = of.indexOf(slot, k + 1)) of[k] = 0
  }
  fades.running[slot] = null
  fades.opacity[slot] = 1
  fades.ends[slot] = 1
}

/** A slot to open: a free one, or, with every one taken, the one whose fade began first, ended there; 0 when `kept` holds them all. */
function freeSlot(fades: GraphFades, kept: ReadonlySet<number>): number {
  let oldest = 0
  let began = Infinity
  for (let slot = 1; slot < FADE_SLOTS; slot++) {
    const fade = fades.running[slot]
    if (!fade) return slot
    if (kept.has(slot) || (fade.start ?? Infinity) >= began) continue
    began = fade.start ?? Infinity
    oldest = slot
  }
  if (oldest !== 0) land(fades, oldest)
  return oldest
}

/**
 * Starts the fades of what a switch changed, from what was hidden before it:
 * each node and edge from the opacity it is drawn at. With every slot taken,
 * the fade that began first ends there. Says whether any started.
 */
export function startFades(scene: FadingScene, wasHidden: Uint8Array, wasEdgeHidden: Uint8Array, ms: { arrive: number; leave: number }): boolean {
  const { fades } = scene
  // The slots this change opened, by the slot left and the way it goes.
  const opened = new Map<number, number>()
  const slots = new Set<number>()
  function open(left: number, to: 0 | 1): number {
    const slot = freeSlot(fades, slots)
    // Every slot is this change's own: what's left changes at once.
    if (slot === 0) return 0
    const from = left === 0 ? 1 - to : Number(fades.opacity[left])
    fades.running[slot] = { from, to, duration: to === 1 ? ms.arrive : ms.leave, start: null, zooms: new Map() }
    fades.opacity[slot] = from
    fades.ends[slot] = to
    slots.add(slot)
    return slot
  }
  function change(of: Uint8Array, was: Uint8Array, now: Uint8Array, left: (k: number, slot: number) => void) {
    for (let k = 0; k < now.length; k++) {
      if ((was[k] !== 0) === (now[k] !== 0)) continue
      const to = now[k] === 0 ? 1 : 0
      const key = Number(of[k]) * 2 + to
      let slot = opened.get(key)
      if (slot === undefined) {
        slot = open(Number(of[k]), to)
        opened.set(key, slot)
      }
      of[k] = slot
      if (to === 0) left(k, slot)
    }
  }
  change(fades.node, wasHidden, scene.hidden, (i, slot) => {
    const zoom = Number(scene.labelZoom[i])
    if (Number.isFinite(zoom)) fades.running[slot]?.zooms.set(i, zoom)
  })
  change(fades.edge, wasEdgeHidden, scene.edgeHidden, () => {
    // why: a line's name is a mark of its own, kept while the line is drawn (graph-view/line-marks.ts).
  })
  return slots.size > 0
}

/** Moves every fade on to `now`: whether any still runs, and whether one ended. */
export function advanceSwitched(fades: GraphFades, now: number, ease: (t: number) => number): { running: boolean; landed: boolean } {
  let running = false
  let landed = false
  fades.running.forEach((fade, slot) => {
    if (fade === null) return
    fade.start ??= now
    if (now - fade.start >= fade.duration) {
      land(fades, slot)
      landed = true
      return
    }
    const p = Math.max(0, now - fade.start) / fade.duration
    fades.opacity[slot] = fade.from + (fade.to - fade.from) * ease(p)
    running = true
  })
  return { running, landed }
}
