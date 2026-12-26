// EA14d, part 1a: the app's own layout on the GPU (src/lib/graph-layout.ts)
// with its own drawing. Two checks:
//
// 1. Its jobs compute what cosmos.gl's whole steps compute: the same start,
//    `--check` steps each way, the places compared (space units).
// 2. The frames while it runs from the seed with the camera moving, 16.7 ms
//    at 60 a second, and the steps it takes.
import { GraphSimulation, webgl2Adapter } from '../../desktop-cosmos.js'
import { GraphSimulation as OwnSimulation } from '@cosmos.gl/graph'
import { GraphLayer } from '../../../src/lib/graph-gl.js'
import { GpuLayout, layoutMap, layoutSideMost, type LayoutForces, type LayoutRun } from '../../../src/lib/graph-layout.js'
import { paintOverlay } from '../../../src/lib/graph-canvas.js'
import { ColorChannels } from '../../../src/lib/graph-paints.js'
import type { GraphCamera } from '../../../src/lib/graph-scene.js'
import { DPR, H, W, cameraPath, fit, frame, log, png, radius, result, seedPositions, stats, type Graph } from './common.js'
import { PAINTS, sceneOf } from './app-draw.js'

const FORCES: LayoutForces = {
  linkDistance: 10, linkSpring: 1, repulsion: 1, gravity: 0.25, centre: 0,
  friction: 0.85, decay: 5000, collision: 0, padding: 0,
}

function linksOf(g: Graph, which: string): Float32Array {
  const out: number[] = []
  if (which !== 'none') for (let e = 0; e < g.m; e++) if (which === 'all' || g.edgeKind[e] === 0) out.push(g.edges[2 * e]!, g.edges[2 * e + 1]!)
  return new Float32Array(out)
}

function runOf(g: Graph, links: Float32Array, forces: LayoutForces): LayoutRun {
  const nodes = new Int32Array(g.n)
  const radii = new Float32Array(g.n)
  for (let i = 0; i < g.n; i++) {
    nodes[i] = i
    radii[i] = radius(g, i)
  }
  return { nodes, links, pinned: new Uint8Array(g.n), radii, alpha: 1, forces }
}

export async function appGpuLayout(g: Graph, size: string): Promise<void> {
  const q = new URLSearchParams(location.search)
  const which = q.get('links') ?? 'plain'
  const seconds = Number(q.get('seconds') ?? 10)
  const check = Number(q.get('check') ?? 0)
  const forces = { ...FORCES, collision: Number(q.get('collision') ?? 0), padding: Number(q.get('padding') ?? 0) }
  const make = () => {
    const c = document.createElement('canvas')
    c.width = W * DPR
    c.height = H * DPR
    c.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${H}px`
    document.body.appendChild(c)
    return c
  }
  const glc = make()
  const over = make()
  const seed = seedPositions(g)
  const scene = sceneOf(g, seed)
  const channels = new ColorChannels()
  const layer = new GraphLayer(glc, scene, channels)
  const gl = glc.getContext('webgl2')!
  const ctx = over.getContext('2d')!
  const view = { width: W, height: H, dpr: DPR }
  const links = linksOf(g, which)
  const out: Record<string, unknown> = { links: which, collision: forces.collision }

  // 1. Jobs against whole steps.
  if (check > 0) {
    const layout = new GpuLayout(gl, layer, scene)
    const run = runOf(g, links, forces)
    const map = layoutMap(scene.x, scene.y, run.nodes, layoutSideMost(gl))
    const positions = new Float32Array(2 * g.n)
    const sizes = new Float32Array(g.n)
    for (let i = 0; i < g.n; i++) {
      positions[2 * i] = (scene.x[i]! - map.cx) * map.scale + map.side / 2
      positions[2 * i + 1] = (scene.y[i]! - map.cy) * map.scale + map.side / 2
      sizes[i] = 2 * run.radii[i]! * map.scale
    }
    const reference = new GraphSimulation({
      spaceSize: map.side, enableSimulation: true, rescalePositions: false, randomSeed: 1,
      simulationLinkDistance: forces.linkDistance * map.scale, simulationLinkSpring: forces.linkSpring,
      simulationRepulsion: forces.repulsion, simulationGravity: forces.gravity, simulationCenter: forces.centre,
      simulationFriction: forces.friction, simulationDecay: forces.decay, simulationCollision: forces.collision,
      simulationCollisionPadding: forces.padding * map.scale,
    }, webgl2Adapter.attach(gl))
    reference.setPointPositions(positions, true)
    reference.setPointSizes(sizes)
    reference.setLinks(links)
    await reference.ready
    reference.applyData(1)
    reference.start(1)
    for (let k = 0; k < check; k++) reference.step()
    const want = reference.getPointPositionsArray()
    // `--against=cosmos`: cosmos.gl as published (audit/graph's own copy, no
    // patch) from the same start, on a context of its own: the patch's link
    // pass against cosmos.gl's.
    if (q.get('against') === 'cosmos') {
      const original = new OwnSimulation({
        spaceSize: map.side, enableSimulation: true, rescalePositions: false, randomSeed: 1,
        simulationLinkDistance: forces.linkDistance * map.scale, simulationLinkSpring: forces.linkSpring,
        simulationRepulsion: forces.repulsion, simulationGravity: forces.gravity, simulationCenter: forces.centre,
        simulationFriction: forces.friction, simulationDecay: forces.decay, simulationCollision: forces.collision,
        simulationCollisionPadding: forces.padding * map.scale,
      })
      original.setPointPositions(positions, true)
      original.setPointSizes(sizes)
      original.setLinks(links)
      await original.ready
      original.applyData(1)
      original.start(1)
      for (let k = 0; k < check; k++) original.step()
      const was = original.getPointPositionsArray()
      let most = 0, sum = 0, same = 0, moved = 0
      for (let i = 0; i < 2 * g.n; i++) {
        const d = Math.abs(was[i]! - want[i]!)
        most = Math.max(most, d)
        sum += d
        if (was[i] === want[i]) same++
        moved = Math.max(moved, Math.abs(was[i]! - positions[i]!))
      }
      out['against'] = { steps: check, mostApart: most, meanApart: sum / (2 * g.n), sameBits: same / (2 * g.n), mostMoved: moved }
      log(`gpu-layout ${size} against cosmos.gl as published ${JSON.stringify(out['against'])}`)
      original.destroy()
    }

    layout.start(run)
    let landed = false
    layout.onPlaces = () => { if (layout.held) landed = true }
    // A frame takes up to four steps (part 1c): the run is held at the end
    // of its last, before a frame starts the next.
    const inner = layout as unknown as { afterStep(): void }
    const afterStep = inner.afterStep.bind(layout)
    inner.afterStep = () => {
      afterStep()
      if (layout.steps >= check) layout.hold()
    }
    let frames = 0
    while (!landed && frames < 20_000) {
      layout.frame(performance.now())
      await frame()
      frames++
    }
    let most = 0
    let sum = 0
    for (let i = 0; i < g.n; i++) {
      const sx = (scene.x[i]! - map.cx) * map.scale + map.side / 2
      const sy = (scene.y[i]! - map.cy) * map.scale + map.side / 2
      const d = Math.max(Math.abs(sx - want[2 * i]!), Math.abs(sy - want[2 * i + 1]!))
      most = Math.max(most, d)
      sum += d
    }
    // How far the places moved in those steps, for scale.
    let moved = 0
    for (let i = 0; i < g.n; i++) moved = Math.max(moved, Math.abs(want[2 * i]! - positions[2 * i]!), Math.abs(want[2 * i + 1]! - positions[2 * i + 1]!))
    out['check'] = { steps: check, frames, side: map.side, scale: map.scale, mostApart: most, meanApart: sum / g.n, mostMoved: moved }
    log(`gpu-layout ${size} check ${JSON.stringify(out['check'])}`)
    reference.destroy()
    layout.dispose()
    for (let i = 0; i < g.n; i++) {
      scene.x[i] = seed[2 * i]!
      scene.y[i] = seed[2 * i + 1]!
    }
    layer.placesChanged()
  }

  // 2. The frames while it runs.
  if (seconds > 0) {
    const layout = new GpuLayout(gl, layer, scene)
    // `--noread`: no read-backs while it runs, to see what they cost.
    if (q.get('noread')) Reflect.set(layout, 'read', () => undefined)
    let reads = 0
    layout.onPlaces = () => { reads++ }
    // The jobs each frame ran: a slow frame is named with the six frames of
    // jobs before it, the GPU's queue holding two.
    let ran: string[] = []
    const ranByFrame: string[][] = []
    layout.onJob = (job, ms) => { ran.push(`${job.kind}${job.links ? ` ${job.links}` : ''} ~${ms.toFixed(1)}`) }
    layout.start(runOf(g, links, forces))
    const base: GraphCamera = fit(seed)
    const path = cameraPath(base, 120, 1)
    const gaps: number[] = []
    const cpu: number[] = []
    const long: number[] = []
    const obs = new PerformanceObserver(list => { for (const e of list.getEntries()) long.push(Math.round(e.duration)) })
    obs.observe({ type: 'longtask', buffered: false })
    let f = 0
    let last = await frame()
    const end = last + seconds * 1000
    while (last < end) {
      const s = performance.now()
      ran = []
      layout.frame(s)
      ranByFrame.push(ran)
      const cam = path[f % path.length]!
      layer.draw(cam, view, PAINTS)
      paintOverlay(ctx, scene, cam, view, { paints: PAINTS, channels })
      cpu.push(performance.now() - s)
      const t = await frame()
      gaps.push(t - last)
      last = t
      f++
    }
    obs.disconnect()
    out['frames'] = {
      seconds, steps: layout.steps, stepsPerSecond: Math.round((10 * layout.steps) / seconds) / 10, reads,
      gaps: stats(gaps), slowFrames: gaps.map((g_, i) => [i, Math.round(g_)]).filter(([, g_]) => g_! > 34).slice(0, 12),
      cpu: stats(cpu), long: long.length, longMost: Math.max(0, ...long), progress: layout.progress, budget: layout.budget(),
    }
    if (q.get('jobs')) {
      for (const [i, gap] of gaps.map((g_, i) => [i, g_] as const).filter(([i, g_]) => g_ > 34 && i > 0).slice(0, 8)) {
        log(`jobs ${size} slow frame ${i} ${Math.round(gap)} ms after: ${JSON.stringify(ranByFrame.slice(Math.max(0, i - 6), i + 1).map((r, k) => `${Math.round(gaps[Math.max(0, i - 6) + k]!)}ms ${r.join(", ")}`))}`)
      }
    }
    log(`gpu-layout ${size} frames ${JSON.stringify(out['frames'])}`)
    layer.draw(base, view, PAINTS)
    paintOverlay(ctx, scene, base, view, { paints: PAINTS, channels })
    const c = document.createElement('canvas')
    c.width = W * DPR
    c.height = H * DPR
    const pc = c.getContext('2d')!
    pc.fillStyle = PAINTS.surface
    pc.fillRect(0, 0, c.width, c.height)
    pc.drawImage(glc, 0, 0)
    pc.drawImage(over, 0, 0)
    png(`gpu-layout-${size}-${which}.png`, c)
    layout.dispose()
  }
  result(out)
  layer.dispose()
}
