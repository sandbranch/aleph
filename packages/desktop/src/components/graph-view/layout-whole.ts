import { present } from '@aleph/shared'
import { cosmosForces, settleForces } from '../../lib/graph-tuning.js'
import { placeLevel, type LayoutLevels } from '../../lib/graph-levels.js'
import { levelsAway } from '../../lib/graph-levels-worker.js'
import { LABEL_GAP_EM, LABEL_LINE_EM, LABEL_REF_PX, labelScreenPx, nodeScreenScale } from '../../lib/graph-labels.js'
import { FINISH, finishMs, FIRST_RUN, LABEL_ROOM, LAYING_OUT_AFTER_MS, LEVEL_RUN, NAMED_FROM_MS, runMs } from '../../lib/graph-runs.js'
import { movementSavedAs } from '../../lib/graph-saves.js'
import { slotHash } from '../../lib/graph-seeds.js'
import type { LabelBoxes } from '../../lib/graph-settle.js'
import { settleAway } from '../../lib/graph-settle-worker.js'
import { aimAtPlaces, newGlide } from '../../lib/graph-glide.js'
import { prefersReducedMotion } from '../../lib/motion.js'
import type { GraphRun } from './run.js'

/**
 * The whole graph's layout: its runs on the GPU, the badge's progress, a
 * first layout in levels, and the finish that settles every shown node;
 * the end of a movement, which saves what moved. Its cleanup drops the
 * levels' order still being worked out, clears the badge and lets the
 * GPU's layout go.
 */
export function installLayoutWhole(run: GraphRun): () => void {
  const { shape, localView, n, m, scene, placesMoved, applyVisibility } = run
  const { layer, known, layout, saved, tuningRef, mapSceneRef, setLayingOut } = run

  // The layout (EA14d, `layout`, made with the run): cosmos.gl on the GPU for what moves the whole
  // graph, today's d3-force on a thread of its own for a neighbourhood
  // (module comment at LOCAL_MOST). No centring by default: it pulls every
  // free node toward the centroid, which feels like an invisible spring
  // back when you drag a hub; the Centre force slider adds it by choice.
  // Collision keeps the discs apart and nothing more: labels make their own
  // room by zoom (lib/graph-labels.ts), and when the layout reserved it
  // instead, every node sat a label's width from every other and the
  // clusters died into a uniform cloud (TASKS.md, 2026-10-01). A hidden
  // node is out of the layout: it holds its spot and pushes nothing. Tags
  // are a clustering agent, so the layout with them is a different layout
  // from the one without (TASKS.md, 2026-10-01). What moves the places is
  // `run.moving`: a run of the whole graph's, a neighbourhood's settle, or
  // nothing.

  // A local graph keeps its labels' room as it settles (`LABEL_ROOM`), up
  // to `ROOM_MOST` nodes: each node with its label as one box, as it
  // stands on screen at zoom 1. Past that, labels by zoom, as on the map.
  function boxesOf(nodes: ArrayLike<number>): LabelBoxes {
    const px = labelScreenPx(1)
    const disc = nodeScreenScale(1) * tuningRef.current.nodeSize
    const count = nodes.length
    const boxes: LabelBoxes = { half: new Float64Array(count), above: new Float64Array(count), below: new Float64Array(count) }
    for (let k = 0; k < count; k++) {
      const i = Number(nodes[k])
      const r = Number(scene.r[i]) * disc
      const label = known[i] !== 0
      const width = label ? (Number(scene.width[i]) * px) / LABEL_REF_PX : 0
      const lines = label ? (scene.lines[i]?.length ?? 0) : 0
      boxes.half[k] = LABEL_ROOM * (Math.max(r, width / 2) + 2)
      boxes.above[k] = LABEL_ROOM * (r + 1)
      boxes.below[k] = LABEL_ROOM * (r + (lines > 0 ? (LABEL_GAP_EM + lines * LABEL_LINE_EM) * px : 0) + 1)
    }
    return boxes
  }
  run.boxesOf = boxesOf

  if (localView === null) mapSceneRef.current = { shape, x: scene.x, y: scene.y, saved }

  function beginMoving() {
    if (run.restAt === null) run.restAt = { x: scene.x.slice(), y: scene.y.slice() }
  }
  run.beginMoving = beginMoving

  // The badge's progress: a whole layout's phases, each its time expected
  // (`runMs`, `finishMs`), the one under way, and when the layout began.
  // A drag's settle is no whole layout, and names none.
  let phases: number[] = []
  let phase = 0
  let named = false
  /** A whole layout's phases; `first` for a first layout, which the badge names whatever its length. */
  function planPhases(next: number[], first = false) {
    phases = next
    phase = 0
    run.finishProgress = 0
    named = first || next.reduce((a, b) => a + b, 0) >= NAMED_FROM_MS
    if (run.layoutBegan === 0) run.layoutBegan = performance.now()
  }
  run.planPhases = planPhases
  function wholeProgress(): number {
    let total = 0
    for (const ms of phases) total += ms
    if (total <= 0) return 0
    let done = 0
    for (let k = 0; k < phase && k < phases.length; k++) done += Number(phases[k])
    const under = phase < phases.length ? Number(phases[phase]) : 0
    const share = run.moving === 'whole' ? layout.progress : run.moving === 'local' ? run.finishProgress : 0
    return Math.min(1, (done + under * share) / total)
  }
  /** The badge's percent, past `LAYING_OUT_AFTER_MS`; React hears a change of a whole percent at most. */
  function showProgress(now: number) {
    const percent = named && run.layoutBegan !== 0 && now - run.layoutBegan >= LAYING_OUT_AFTER_MS ? Math.floor(wholeProgress() * 100) : null
    if (percent === run.shownPercent) return
    run.shownPercent = percent
    setLayingOut(percent)
  }
  run.showProgress = showProgress
  function layoutEnded() {
    phases = []
    run.layoutBegan = 0
    named = false
    showProgress(0)
  }
  // The movement ended: what moved off its start is saved, and a node
  // placed for the first time; the labels and the zoom's floor follow.
  // A settle saves what a person placed in it as own places and its other
  // nodes as layout; an open's names no one (E84, `movementSavedAs`).
  function endMoving() {
    run.moving = null
    run.glide = null
    layout.into = null
    layoutEnded()
    const moved: number[] = []
    for (let i = 0; i < n; i++) {
      const x = Number(scene.x[i])
      const y = Number(scene.y[i])
      if ((run.restAt !== null && Math.hypot(x - Number(run.restAt.x[i]), y - Number(run.restAt.y[i])) > 0.5) || saved[i] === 0) {
        moved.push(i)
        if (saved[i] === 0) run.savedCount++
        saved[i] = 1
      }
    }
    run.restAt = null
    run.ticked = true
    run.settleZoomFloor()
    // The labels have their places: the followed node gets its last
    // centring at the zoom its label needs, so it waits for them.
    if (run.follow !== -1) {
      run.placeLabels()
      run.centerOn(run.follow)
      run.follow = -1
    } else {
      run.placeLabelsAway()
    }
    run.savePlaces(moved, movementSavedAs(run.wholeMovement, run.placedByHand))
    run.placedByHand = null
    run.wholeMovement = false
    run.requestFrame()
  }
  run.endMoving = endMoving

  // A graph the finish settles whole glides from a run's start to rest
  // (lib/graph-glide.ts): the run's reads land as the glide's targets,
  // which start where the nodes are drawn, and a glide under way keeps its
  // speed. Past it, and under reduced motion, the drawing takes the run's
  // places as they land.
  function glideRun(count: number) {
    if (count <= FINISH.fullMost && !prefersReducedMotion()) {
      if (run.glide === null) run.glide = newGlide(scene)
      else aimAtPlaces(run.glide, scene)
      layout.into = { x: run.glide.tx, y: run.glide.ty }
    } else {
      run.glide = null
      layout.into = null
    }
  }

  // The whole graph's layout, on the GPU: every shown node, those `keep`
  // names held where they stand.
  function wholeRun(layoutRun: { alpha: number; decay: number }, keep: (i: number) => boolean) {
    run.stopLocal()
    beginMoving()
    run.wholeMovement = true
    // In typed arrays: 20 to 33 ms at a million nodes. Arrays of numbers
    // took 96 to 139 ms (EA14d, part 4b).
    let count = 0
    for (let i = 0; i < n; i++) if (scene.hidden[i] === 0) count++
    const nodes = new Int32Array(count)
    const at = new Int32Array(n).fill(-1)
    for (let i = 0, k = 0; i < n; i++) {
      if (scene.hidden[i] !== 0) continue
      nodes[k] = i
      at[i] = k++
    }
    const links = new Float32Array(2 * m)
    let linked = 0
    for (let e = 0; e < m; e++) {
      const a = Number(at[Number(scene.source[e])])
      const b = Number(at[Number(scene.target[e])])
      if (a < 0 || b < 0 || a === b) continue
      links[2 * linked] = a
      links[2 * linked + 1] = b
      linked++
    }
    glideRun(count)
    const nodeSize = tuningRef.current.nodeSize
    const pinned = new Uint8Array(count)
    const radii = new Float32Array(count)
    for (let k = 0; k < count; k++) {
      const i = Number(nodes[k])
      pinned[k] = keep(i) ? 1 : 0
      radii[k] = Number(scene.r[i]) * nodeSize
    }
    layout.start({
      nodes,
      links: links.subarray(0, 2 * linked),
      pinned,
      radii,
      alpha: layoutRun.alpha,
      forces: cosmosForces(tuningRef.current, layoutRun.decay, count),
    })
    run.moving = 'whole'
    run.requestFrame()
  }
  run.wholeRun = wholeRun
  layout.onPlaces = () => {
    // Gliding, a read moves the targets; the drawn places follow at the frame.
    if (run.glide !== null) {
      run.requestFrame()
      return
    }
    placesMoved()
    run.ticked = true
    // Held for a drag: the drawing takes the scene's places from here.
    if (layout.held) layer.placesChanged()
    run.requestFrame()
  }
  layout.onEnd = () => {
    if (run.moving !== 'whole') return
    if (levels !== null && level < levels.ends.length - 1) nextLevel()
    else {
      levels = null
      run.waitingFor = null
      phase = Math.max(0, phases.length - 1)
      finishWhole()
    }
  }

  // The first layout in levels (EA14d, part 4; lib/graph-levels.ts): the
  // order worked out on a thread of its own, every node waiting meanwhile;
  // then each level's new nodes placed beside what's placed, and a run of
  // every node shown so far. The last level's end takes the finish.
  let levels: LayoutLevels | null = null
  let level = -1
  let dropOrder: (() => void) | null = null
  function firstInLevels() {
    beginMoving()
    run.wholeMovement = true
    run.moving = 'whole'
    const shown = new Uint8Array(n)
    const waits = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      if (scene.hidden[i] !== 0) continue
      shown[i] = 1
      waits[i] = 1
    }
    run.waitingFor = waits
    applyVisibility()
    layer.visibilityChanged()
    planPhases([], true)
    dropOrder = levelsAway(shown, shape.firstNeighbour, shape.neighbours, (plan) => {
      dropOrder = null
      if (!run.alive) return
      levels = plan
      level = -1
      const plans: number[] = []
      plan.ends.forEach((end, k) => plans.push(runMs(end, k === 0 ? FIRST_RUN : LEVEL_RUN)))
      plans.push(finishMs(plan.order.length))
      planPhases(plans, true)
      nextLevel()
    })
    run.requestFrame()
  }
  run.firstInLevels = firstInLevels
  function nextLevel() {
    const plan = present(levels, 'the plan of levels')
    level++
    phase = level
    const from = level === 0 ? 0 : Number(plan.ends[level - 1])
    const to = Number(plan.ends[level])
    placeLevel(plan, from, to, shape.firstNeighbour, shape.neighbours, scene.x, scene.y, tuningRef.current.linkDistance / 2, (i) =>
      slotHash(Number(shape.slots[i])),
    )
    const waits = present(run.waitingFor, "the levels' waiting list")
    for (let k = from; k < to; k++) waits[Number(plan.order[k])] = 0
    applyVisibility()
    layer.visibilityChanged()
    layer.placesChanged()
    placesMoved()
    wholeRun(level === 0 ? FIRST_RUN : LEVEL_RUN, (i) => saved[i] !== 0)
  }
  /**
   * A switch changed under a first layout in levels: what the levels hadn't
   * reached starts beside what's placed, for every shown node to run
   * (`applySwitchesRef`). Says what it ended: the order still being worked
   * out, or the levels; null for neither.
   */
  function abandonLevels(): 'ordering' | 'levels' | null {
    if (dropOrder === null && levels === null) return null
    const was = levels === null ? 'ordering' : 'levels'
    dropOrder?.()
    dropOrder = null
    if (levels !== null) {
      const from = Number(levels.ends[Math.max(0, level)])
      placeLevel(levels, from, levels.order.length, shape.firstNeighbour, shape.neighbours, scene.x, scene.y, tuningRef.current.linkDistance / 2, (i) =>
        slotHash(Number(shape.slots[i])),
      )
      layer.placesChanged()
    }
    levels = null
    run.waitingFor = null
    return was
  }
  run.abandonLevels = abandonLevels
  // The finish (`FINISH`): every shown node, today's forces, or past
  // `fullMost` the collision alone.
  function finishWhole() {
    const nodes: number[] = []
    for (let i = 0; i < n; i++) if (scene.hidden[i] === 0) nodes.push(i)
    const count = nodes.length
    if (count <= FINISH.fullMost) {
      run.moving = null
      // Its ticks as fast as they run, from the run's last places, and the
      // drawing gliding on to each (lib/graph-glide.ts).
      run.localRun(new Map(nodes.map((i) => [i, 0])), FINISH.alpha, true, run.glide !== null)
      return
    }
    const t = tuningRef.current
    const x = Float64Array.from(nodes, (i) => Number(scene.x[i]))
    const y = Float64Array.from(nodes, (i) => Number(scene.y[i]))
    run.settleHeld = Int32Array.from(nodes)
    run.settleFree = new Uint8Array(count).fill(1)
    run.moving = 'local'
    run.stopSettle = settleAway(
      {
        x,
        y,
        r: Float64Array.from(nodes, (i) => Number(scene.r[i]) * t.nodeSize),
        free: run.settleFree,
        anchorX: x,
        anchorY: y,
        anchorK: new Float64Array(count),
        links: new Int32Array(0),
        degree: new Int32Array(count),
        forces: { ...settleForces(t), collidePad: FINISH.pad },
        alpha: 1,
        collideOnly: FINISH.ticks,
      },
      (tick) => {
        run.settleTick = tick
        run.requestFrame()
      },
    )
  }

  return () => {
    dropOrder?.()
    setLayingOut(null)
    layout.dispose()
  }
}
