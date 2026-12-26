import { present } from '@aleph/shared'
import { settleNodes } from '../../lib/graph-settle.js'
import { settleAway } from '../../lib/graph-settle-worker.js'
import { glideFrame, newGlide } from '../../lib/graph-glide.js'
import { prefersReducedMotion } from '../../lib/motion.js'
import { cosmosForces, settleForces } from '../../lib/graph-tuning.js'
import { finishMs, FIRST_RUN, LEVELS_FROM, LOCAL_CHARGE, LOCAL_MOST, REFLOW_RUN, runMs, TUNE_RUN } from '../../lib/graph-runs.js'
import type { GraphRun } from './run.js'

/**
 * A neighbourhood's layout: a drag's hold, a neighbourhood's settle on a
 * thread of its own and its ticks, a local graph's open, the open of the
 * map's nodes with no place, the tuning sliders, a switch's reflow and the
 * rest while the view is hidden. Its cleanup stops the settle, lets the
 * component's refs go and clears the tuning's timer.
 */
export function installLayoutLocal(run: GraphRun): () => void {
  const { shape, seeded, names, localView, why, n, m, scene, eachNeighbour, placesMoved } = run
  const { layer, layout, saved, roomy, tuningRef, pictureEndsRef, applyTuningRef, reflowRef, restRef } = run

  // A drag takes hold: a run of the whole graph's stops where it stands,
  // its places read back, and a glide goes on to them; a neighbourhood's
  // settle stops where its last tick, or its glide, put the nodes.
  function holdLayout() {
    if (run.moving === 'whole') layout.hold()
    else if (run.moving === 'local') {
      stopLocal()
      run.glide = null
    }
  }
  run.holdLayout = holdLayout

  function stopLocal() {
    run.stopSettle?.()
    run.stopSettle = null
    run.settleHeld = null
    run.settleFree = null
    run.settleTick = null
    if (run.moving === 'local') run.moving = null
  }
  run.stopLocal = stopLocal
  // A neighbourhood's settle (lib/graph-settle.ts): the `freed` nodes,
  // each drawn back to where it stands by its weight, among the shown
  // nodes within the repulsion's reach and their neighbours, held. With
  // `glides` (a whole movement's finish), the settle starts from the
  // glide's targets, where the run left the places, and the drawing goes on
  // gliding to each tick's.
  function localRun(freed: Map<number, number>, alpha: number, fast = false, glides = false) {
    if (run.moving === 'whole') return
    stopLocal()
    const glide = glides ? (run.glide ?? newGlide(scene)) : null
    run.glide = glide
    const from = glide === null ? scene : { x: glide.tx, y: glide.ty }
    if (freed.size === 0) {
      if (run.restAt !== null) run.endMoving()
      return
    }
    run.beginMoving()
    const t = tuningRef.current
    const forces = settleForces(t)
    const free = [...freed.keys()]
    const linked = new Set<number>()
    for (const i of free) eachNeighbour(i, (j) => linked.add(j))
    const nodes = settleNodes(from.x, from.y, scene.hidden, free, forces.distanceMax, linked)
    const at = new Map<number, number>()
    nodes.forEach((i, k) => at.set(i, k))
    // The shown links among them, and each node's shown links in the
    // whole graph, by which d3's link force shares a pull.
    const links: number[] = []
    const degree = new Int32Array(nodes.length)
    for (let e = 0; e < m; e++) {
      const a = Number(scene.source[e])
      const b = Number(scene.target[e])
      if (scene.hidden[a] !== 0 || scene.hidden[b] !== 0) continue
      const ka = at.get(a)
      const kb = at.get(b)
      if (ka !== undefined) degree[ka] = Number(degree[ka]) + 1
      if (kb !== undefined) degree[kb] = Number(degree[kb]) + 1
      if (ka !== undefined && kb !== undefined) links.push(ka, kb)
    }
    const isFree = new Uint8Array(nodes.length)
    for (const i of free) isFree[Number(at.get(i))] = 1
    const x = Float64Array.from(nodes, (i) => Number(from.x[i]))
    const y = Float64Array.from(nodes, (i) => Number(from.y[i]))
    run.settleHeld = nodes
    run.settleFree = isFree
    run.moving = 'local'
    run.stopSettle = settleAway(
      {
        x,
        y,
        r: Float64Array.from(nodes, (i) => Number(scene.r[i]) * t.nodeSize),
        free: isFree,
        anchorX: x.slice(),
        anchorY: y.slice(),
        anchorK: Float64Array.from(nodes, (i) => freed.get(i) ?? 0),
        links: Int32Array.from(links),
        degree,
        forces: roomy ? { ...forces, charge: forces.charge * LOCAL_CHARGE } : forces,
        alpha,
        fast,
        ...(roomy ? { boxes: run.boxesOf(nodes) } : {}),
      },
      (tick) => {
        run.settleTick = tick
        run.requestFrame()
      },
    )
  }
  run.localRun = localRun
  // A settle's last tick, drawn: its places, or, gliding, the glide's
  // targets and a frame's way toward them, the tick kept for the next frame
  // until the nodes land.
  function applySettleTick(now: number) {
    const tick = present(run.settleTick, 'a settle tick')
    run.settleTick = null
    run.finishProgress = tick.progress
    const nodes = run.settleHeld
    const free = run.settleFree
    if (nodes === null || free === null) return
    const glide = run.glide
    const to = glide === null ? scene : { x: glide.tx, y: glide.ty }
    for (let k = 0; k < nodes.length; k++) {
      if (free[k] === 0) continue
      to.x[Number(nodes[k])] = Number(tick.x[k])
      to.y[Number(nodes[k])] = Number(tick.y[k])
    }
    let landed = true
    if (glide === null) {
      placesMoved()
      layer.placesChanged()
      run.ticked = true
    } else {
      landed = glideStep(now)
    }
    if (!landed) {
      run.settleTick = tick
      return
    }
    if (tick.done) {
      run.stopSettle = null
      run.settleHeld = null
      run.settleFree = null
      run.endMoving()
    }
  }
  run.applySettleTick = applySettleTick
  // A frame of the movement's glide: the drawn places a frame's way to the
  // layout's latest, and the next frame asked while they haven't landed.
  // Says whether they have.
  function glideStep(now: number): boolean {
    const step = glideFrame(present(run.glide, 'a glide'), now, scene)
    if (step === 'rest') return true
    placesMoved()
    layer.placesChanged()
    run.ticked = true
    if (step === 'moving') run.requestFrame()
    return step === 'landed'
  }
  run.glideStep = glideStep

  // A local graph opens (EA14e): a new focus lays its neighbourhood out
  // fresh around it, and a depth or a switch re-settles it gently, from
  // where its nodes stand; a write settles only what's new, beside the
  // rest. The focus holds still. Its labels are read first, for the room
  // they take, and the travel starts once the last picture has faded.
  function openLocal(focus: number) {
    const free: number[] = []
    for (let i = 0; i < n; i++) {
      if (i !== focus && (why !== 'keep' || seeded.placed[i] === 0)) free.push(i)
    }
    if (free.length === 0) return
    const frames = why !== 'keep' || free.length === n - 1
    const reads = roomy ? names.want(shape.slots) : Promise.resolve()
    const wait = Math.max(0, pictureEndsRef.current - performance.now())
    void Promise.all([reads, new Promise((done) => window.setTimeout(done, wait))]).then(() => {
      if (!run.alive) return
      if (roomy) for (let i = 0; i < n; i++) run.measureNode(i)
      // The camera moves with the travel, once the picture has gone.
      run.framing = frames
      const layoutRun = why === 'reflow' ? REFLOW_RUN : FIRST_RUN
      if (n <= LOCAL_MOST) {
        localRun(new Map(free.map((i) => [i, 0])), layoutRun.alpha, prefersReducedMotion())
        return
      }
      const freed = new Uint8Array(n)
      for (const i of free) freed[i] = 1
      run.planPhases([runMs(n, layoutRun), finishMs(n)], why === 'fresh')
      run.wholeRun(layoutRun, (i) => freed[i] === 0)
    })
    run.requestFrame()
  }

  // An open that finds nodes with no place: a few beside placed ones
  // settle there, as layout (E84, `movementSavedAs`); many, or a graph
  // with none placed, lay out whole.
  if (localView !== null) openLocal(localView.focus)
  else {
    const unplaced: number[] = []
    for (let i = 0; i < n; i++) {
      if (saved[i] === 0 && scene.hidden[i] === 0) unplaced.push(i)
    }
    if (unplaced.length > 0 && run.savedCount > 0 && unplaced.length <= LOCAL_MOST) {
      localRun(new Map(unplaced.map((i) => [i, 0])), FIRST_RUN.alpha)
    } else if (unplaced.length > LEVELS_FROM && run.savedCount === 0) {
      run.firstInLevels()
    } else if (unplaced.length > 0) {
      run.planPhases([runMs(unplaced.length, FIRST_RUN), finishMs(unplaced.length)], true)
      run.wholeRun(FIRST_RUN, (i) => saved[i] !== 0)
    } else if (run.savedCount < n) {
      // Only hidden nodes are new: they're saved where they were seeded,
      // as a layout's places, which a whole layout's hidden nodes can be.
      run.beginMoving()
      run.wholeMovement = true
      run.endMoving()
    }
  }

  // The tuning sliders, applied to the drawing and the labels.
  function applyTuning() {
    const t = tuningRef.current
    scene.fadeZoom = t.fadeZoom
    scene.nodeSize = t.nodeSize
    scene.linkWidth = t.linkWidth
    run.placeLabels()
  }

  // A force slider moves: the layout re-settles under it in real time,
  // staying warm while the slider keeps moving, and cooling shortly after
  // the last change; its end saves what it found. A run under way takes
  // the new forces.
  let tuneTimer = 0
  function tuneLive() {
    // A local graph re-settles under the slider on its own thread, the focus held.
    if (roomy) {
      const free: number[] = []
      const focus = present(localView, 'the local view').focus
      for (let i = 0; i < n; i++) if (i !== focus) free.push(i)
      localRun(new Map(free.map((i) => [i, 0])), TUNE_RUN.alpha)
      return
    }
    if (run.moving === 'whole' && !layout.held) layout.setForces(cosmosForces(tuningRef.current, TUNE_RUN.decay, shownCount()))
    else {
      run.planPhases([runMs(shownCount(), TUNE_RUN), finishMs(shownCount())])
      run.wholeRun(TUNE_RUN, (i) => i === run.dragging)
    }
    layout.warm(0.3)
    if (tuneTimer !== 0) window.clearTimeout(tuneTimer)
    tuneTimer = window.setTimeout(() => {
      tuneTimer = 0
      layout.warm(0)
    }, 600)
  }
  applyTuningRef.current = (live?: boolean) => {
    applyTuning()
    if (live) tuneLive()
  }
  applyTuning()

  // A flipped switch re-arranges the graph, one settling run: what was
  // shown or hidden changes the forces, so the shape that fits them is a
  // different shape.
  function reflow() {
    if (run.rerun) return
    run.planPhases([runMs(shownCount(), REFLOW_RUN), finishMs(shownCount())])
    run.wholeRun(REFLOW_RUN, (i) => i === run.dragging)
  }
  function shownCount(): number {
    let count = 0
    for (let i = 0; i < n; i++) if (scene.hidden[i] === 0) count++
    return count
  }
  run.shownCount = shownCount
  reflowRef.current = reflow

  // Hidden, the Graph rests (E3, docs/efficiency-audit.md): no frame is
  // painted, so a run of the whole graph's takes no steps, and a
  // neighbourhood's last tick waits. It ran on after the view hid, at
  // 100,000 blocks for minutes. Shown again, the layout goes on from
  // there, and a frame paints what changed meanwhile.
  function rest(hidden: boolean) {
    run.resting = hidden
    if (hidden) {
      // A run of the whole graph's holds, its places read into the scene.
      if (run.moving === 'whole') layout.hold()
      if (run.frame !== 0) {
        cancelAnimationFrame(run.frame)
        run.frame = 0
      }
      return
    }
    if (run.moving === 'whole' && run.dragging === -1) layout.release()
    // A colour that changed while hidden: resolved before the first frame.
    if (run.paintsStale) run.repaint()
    run.requestFrame()
  }
  restRef.current = rest

  return () => {
    stopLocal()
    applyTuningRef.current = null
    reflowRef.current = null
    restRef.current = null
    if (tuneTimer !== 0) window.clearTimeout(tuneTimer)
  }
}
