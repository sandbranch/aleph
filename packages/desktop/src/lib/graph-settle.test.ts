import { forceCollide, forceLink, forceManyBody, forceSimulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force'
import { describe, expect, it } from 'vitest'
import { BOX_EPSILON, LABEL_PASSES, SETTLE_ALPHA_MIN, SETTLE_DECAY, settle, settleNodes, type LabelBoxes, type SettleForces } from './graph-settle'
import { present } from '@aleph/shared'

const FORCES: SettleForces = { linkDistance: 70, linkStrength: 0.4, charge: -30 * 7.3, distanceMax: 400, collidePad: 3 }

function rng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

/** A graph laid out by today's whole layout: places, radii, links. */
function laidOut(n: number, seed: number) {
  const rand = rng(seed)
  const links: number[] = []
  for (let i = 1; i < n; i++) {
    links.push(i, Math.floor(rand() * i))
    if (rand() < 0.3) links.push(i, Math.floor(rand() * n))
  }
  const r = new Float64Array(n)
  for (let i = 0; i < n; i++) r[i] = 3 + rand() * 8
  type N = SimulationNodeDatum & { i: number }
  const nodes: N[] = Array.from({ length: n }, (_, i) => ({ i, x: (rand() - 0.5) * 2000, y: (rand() - 0.5) * 2000 }))
  const edges: Array<SimulationLinkDatum<N>> = []
  for (let e = 0; e < links.length; e += 2) edges.push({ source: present(links[e]), target: present(links[e + 1]) })
  const sim = forceSimulation(nodes)
    .stop()
    .force('link', forceLink(edges).distance(FORCES.linkDistance).strength(FORCES.linkStrength))
    .force('charge', forceManyBody().strength(FORCES.charge).distanceMax(FORCES.distanceMax))
    .force('collide', forceCollide<N>().radius(d => present(r[d.i]) + FORCES.collidePad))
  for (let t = 0; t < 300; t++) sim.tick()
  return {
    x: Float64Array.from(nodes, d => present(d.x)),
    y: Float64Array.from(nodes, d => present(d.y)),
    r,
    links: Int32Array.from(links),
  }
}

/** Today's settle: every node in the layout, all but the free ones pinned. */
function wholeSettle(g: { x: Float64Array; y: Float64Array; r: Float64Array; links: Int32Array }, free: Set<number>, anchorK: Map<number, number>, alpha: number, theta = 0.9) {
  type N = SimulationNodeDatum & { i: number }
  const nodes: N[] = Array.from(g.x, (x, i) => (free.has(i) ? { i, x, y: present(g.y[i]) } : { i, x, y: present(g.y[i]), fx: x, fy: present(g.y[i]) }))
  const edges: Array<SimulationLinkDatum<N>> = []
  for (let e = 0; e < g.links.length; e += 2) edges.push({ source: present(g.links[e]), target: present(g.links[e + 1]) })
  const ax = Float64Array.from(g.x)
  const ay = Float64Array.from(g.y)
  const sim = forceSimulation(nodes)
    .stop()
    .force('link', forceLink(edges).distance(FORCES.linkDistance).strength(FORCES.linkStrength))
    .force('charge', forceManyBody().strength(FORCES.charge).distanceMax(FORCES.distanceMax).theta(theta))
    .force('collide', forceCollide<N>().radius(d => present(g.r[d.i]) + FORCES.collidePad))
    .force('anchor', (a: number) => {
      for (const d of nodes) {
        const k = anchorK.get(d.i) ?? 0
        if (k === 0 || d.fx != null) continue
        d.vx = (d.vx ?? 0) + (present(ax[d.i]) - present(d.x)) * k * a
        d.vy = (d.vy ?? 0) + (present(ay[d.i]) - present(d.y)) * k * a
      }
    })
    .alpha(alpha)
    .alphaDecay(SETTLE_DECAY)
    .alphaMin(SETTLE_ALPHA_MIN)
  while (sim.alpha() >= sim.alphaMin()) sim.tick()
  return { x: Float64Array.from(nodes, d => present(d.x)), y: Float64Array.from(nodes, d => present(d.y)) }
}

/** The settle of `free` among the nodes `settleNodes` picks, in scene indices. */
function localSettle(g: ReturnType<typeof laidOut>, free: number[], anchorK: Map<number, number>, alpha: number, reach = FORCES.distanceMax, theta = 0.9) {
  const hidden = new Uint8Array(g.x.length)
  const degree = new Int32Array(g.x.length)
  const linked = new Set<number>()
  const isFreeNode = new Set(free)
  for (let e = 0; e < g.links.length; e += 2) {
    const a = present(g.links[e])
    const b = present(g.links[e + 1])
    degree[a] = (degree[a] ?? 0) + 1
    degree[b] = (degree[b] ?? 0) + 1
    if (isFreeNode.has(a)) linked.add(b)
    if (isFreeNode.has(b)) linked.add(a)
  }
  const nodes = settleNodes(g.x, g.y, hidden, free, reach, linked)
  const local = new Map<number, number>()
  nodes.forEach((i, k) => local.set(i, k))
  const links: number[] = []
  for (let e = 0; e < g.links.length; e += 2) {
    const a = local.get(present(g.links[e]))
    const b = local.get(present(g.links[e + 1]))
    if (a !== undefined && b !== undefined) links.push(a, b)
  }
  const isFree = new Set(free)
  const run = settle({
    x: Float64Array.from(nodes, i => present(g.x[i])),
    y: Float64Array.from(nodes, i => present(g.y[i])),
    r: Float64Array.from(nodes, i => present(g.r[i])),
    free: Uint8Array.from(nodes, i => (isFree.has(i) ? 1 : 0)),
    anchorX: Float64Array.from(nodes, i => present(g.x[i])),
    anchorY: Float64Array.from(nodes, i => present(g.y[i])),
    anchorK: Float64Array.from(nodes, i => anchorK.get(i) ?? 0),
    links: Int32Array.from(links),
    degree: Int32Array.from(nodes, i => present(degree[i])),
    forces: { ...FORCES, theta },
    alpha,
  })
  let ticks = 0
  while (run.tick()) ticks++
  const x = Float64Array.from(g.x)
  const y = Float64Array.from(g.y)
  nodes.forEach((i, k) => {
    x[i] = present(run.x[k])
    y[i] = present(run.y[k])
  })
  return { x, y, ticks, held: nodes.length }
}

describe('settle', () => {
  it('moves only the nodes it frees', () => {
    const g = laidOut(400, 1)
    const free = [5, 6, 7]
    // A node dropped on another: the settle pushes them apart.
    g.x[5] = present(g.x[9])
    g.y[5] = present(g.y[9])
    const out = localSettle(g, free, new Map(), 0.3)
    for (let i = 0; i < g.x.length; i++) {
      if (free.includes(i)) continue
      expect(out.x[i]).toBe(g.x[i])
      expect(out.y[i]).toBe(g.y[i])
    }
    expect(out.ticks).toBeGreaterThan(20)
    expect(Math.hypot(present(out.x[5]) - present(g.x[5]), present(out.y[5]) - present(g.y[5]))).toBeGreaterThan(1)
  })

  it('pushes nodes dropped on one another apart', () => {
    const g = laidOut(400, 2)
    const free = [10, 11, 12, 13]
    for (const i of free) {
      g.x[i] = present(g.x[20])
      g.y[i] = present(g.y[20])
    }
    const out = localSettle(g, free, new Map(), 0.6)
    for (const i of [...free, 20]) {
      for (const j of [...free, 20]) {
        if (i === j) continue
        expect(Math.hypot(present(out.x[i]) - present(out.x[j]), present(out.y[i]) - present(out.y[j]))).toBeGreaterThan(1)
      }
    }
  })

  // Today's settle runs every node, the far ones pinned; this one holds only
  // those within the repulsion's reach and the free nodes' neighbours. Read
  // exactly, the repulsion of a node past its reach is nothing, so the two
  // land together (0.000 apart, holding 315 and 354 of 400 nodes). With d3's
  // approximation (theta 0.9) a far group pushes as one, and the groups
  // follow every node's place, the far ones too: there the two land up to
  // about 30 units apart at 600 nodes, a link being 70, where today's own
  // settle lands 16 to 17 units from the exact one.
  it('lands where the whole layout\'s settle lands, the repulsion read exactly', () => {
    for (const seed of [3, 4]) {
      const g = laidOut(400, seed)
      // A drag's release: the node, its neighbours nearly free, theirs anchored.
      const dropped = 17
      g.x[dropped] = (g.x[dropped] ?? 0) + 150
      g.y[dropped] = (g.y[dropped] ?? 0) - 90
      const free = new Set<number>()
      const anchorK = new Map<number, number>()
      const near = (i: number) => {
        const out: number[] = []
        for (let e = 0; e < g.links.length; e += 2) {
          if (g.links[e] === i) out.push(present(g.links[e + 1]))
          if (g.links[e + 1] === i) out.push(present(g.links[e]))
        }
        return out
      }
      for (const a of near(dropped)) {
        if (a === dropped) continue
        free.add(a)
        anchorK.set(a, 0.1)
        for (const b of near(a)) {
          if (b === dropped || free.has(b)) continue
          free.add(b)
          anchorK.set(b, 0.8)
        }
      }
      const whole = wholeSettle(g, free, anchorK, 0.3, 0)
      const local = localSettle(g, [...free], anchorK, 0.3, FORCES.distanceMax, 0)
      let most = 0
      for (const i of free) most = Math.max(most, Math.hypot(present(whole.x[i]) - present(local.x[i]), present(whole.y[i]) - present(local.y[i])))
      expect(most).toBeLessThan(1)
      expect(local.held).toBeLessThan(g.x.length)
    }
  }, 30_000)

  it('holds every node to today\'s settle when it holds them all', () => {
    const g = laidOut(400, 6)
    const free = new Set([3, 4, 5, 30, 31])
    const anchorK = new Map([[3, 0.1], [30, 0.8]])
    g.x[3] = (g.x[3] ?? 0) + 80
    const whole = wholeSettle(g, free, anchorK, 0.3)
    const local = localSettle(g, [...free], anchorK, 0.3, Infinity)
    let most = 0
    for (const i of free) most = Math.max(most, Math.hypot(present(whole.x[i]) - present(local.x[i]), present(whole.y[i]) - present(local.y[i])))
    expect(local.held).toBe(g.x.length)
    expect(most).toBeLessThan(0.1)
  })
})

// The finish past 50,000 nodes (`collideOnly`): d3's collision, its
// candidates found by a grid where d3 builds a quadtree (EA14d, part 6).
describe('the label boxes (EA14e, the local graph)', () => {
  /** A star: a held hub, `leaves` around it a step away, each with a label as wide as a book's title. */
  function star(leaves: number, seed: number) {
    const rand = rng(seed)
    const n = leaves + 1
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    for (let i = 1; i < n; i++) {
      const a = rand() * Math.PI * 2
      x[i] = Math.cos(a) * 40
      y[i] = Math.sin(a) * 40
    }
    const links: number[] = []
    for (let i = 1; i < n; i++) links.push(0, i)
    const boxes: LabelBoxes = {
      half: Float64Array.from({ length: n }, () => 30 + rand() * 50),
      above: new Float64Array(n).fill(6),
      below: Float64Array.from({ length: n }, () => 6 + 3 + (rand() < 0.5 ? 13 : 26)),
    }
    const free = new Uint8Array(n).fill(1)
    free[0] = 0
    return { x, y, links: Int32Array.from(links), boxes, free }
  }
  const overlaps = (x: Float64Array, y: Float64Array, b: LabelBoxes) => {
    let count = 0
    for (let i = 0; i < x.length; i++) {
      for (let j = i + 1; j < x.length; j++) {
        const ox = present(b.half[i]) + present(b.half[j]) - Math.abs(present(x[i]) - present(x[j]))
        const oy = Math.min(present(y[i]) + present(b.below[i]), present(y[j]) + present(b.below[j])) - Math.max(present(y[i]) - present(b.above[i]), present(y[j]) - present(b.above[j]))
        if (ox > BOX_EPSILON && oy > BOX_EPSILON) count++
      }
    }
    return count
  }

  for (const seed of [1, 2, 3]) {
    it(`leaves no two boxes overlapping once it has cooled, the held hub where it stood (seed ${seed})`, () => {
      const { x, y, links, boxes, free } = star(30, seed)
      const n = x.length
      const run = settle({
        x,
        y,
        r: new Float64Array(n).fill(6),
        free,
        anchorX: x,
        anchorY: y,
        anchorK: new Float64Array(n),
        links,
        degree: Int32Array.from({ length: n }, (_, i) => (i === 0 ? n - 1 : 1)),
        forces: { ...FORCES, charge: FORCES.charge * 0.3 },
        alpha: 1,
        boxes,
      })
      let ticks = 0
      while (run.tick()) ticks++
      expect(ticks).toBeLessThan(80 + LABEL_PASSES / 8)
      expect(overlaps(run.x, run.y, boxes)).toBe(0)
      expect([run.x[0], run.y[0]]).toEqual([0, 0])
      // Spread every way, as wide as the labels are: the screen is wider than tall.
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (let i = 0; i < n; i++) {
        x0 = Math.min(x0, present(run.x[i]) - present(boxes.half[i]))
        x1 = Math.max(x1, present(run.x[i]) + present(boxes.half[i]))
        y0 = Math.min(y0, present(run.y[i]) - present(boxes.above[i]))
        y1 = Math.max(y1, present(run.y[i]) + present(boxes.below[i]))
      }
      expect(x1 - x0).toBeGreaterThan(y1 - y0)
      // Without the boxes the same star leaves labels on one another.
      const plain = settle({ x, y, r: new Float64Array(n).fill(6), free, anchorX: x, anchorY: y, anchorK: new Float64Array(n), links, degree: Int32Array.from({ length: n }, (_, i) => (i === 0 ? n - 1 : 1)), forces: { ...FORCES, charge: FORCES.charge * 0.3 }, alpha: 1 })
      while (plain.tick());
      expect(overlaps(plain.x, plain.y, boxes)).toBeGreaterThan(0)
    })
  }
})

describe('the finish', () => {
  type N = SimulationNodeDatum & { i: number }
  /** d3's own: forceCollide, two iterations a tick, at full warmth. */
  function d3Finish(x: Float64Array, y: Float64Array, r: Float64Array, pad: number, ticks: number, fixed = new Set<number>()) {
    const nodes: N[] = Array.from(x, (px, i) => (fixed.has(i) ? { i, x: px, y: present(y[i]), fx: px, fy: present(y[i]) } : { i, x: px, y: present(y[i]) }))
    const sim = forceSimulation(nodes).stop().force('collide', forceCollide<N>().radius(d => present(r[d.i]) + pad).iterations(2)).alpha(1).alphaDecay(0)
    for (let t = 0; t < ticks; t++) sim.tick()
    return { x: Float64Array.from(nodes, d => present(d.x)), y: Float64Array.from(nodes, d => present(d.y)) }
  }
  function finish(x: Float64Array, y: Float64Array, r: Float64Array, pad: number, ticks: number, free = new Uint8Array(x.length).fill(1)) {
    const n = x.length
    const run = settle({
      x, y, r, free, anchorX: x, anchorY: y, anchorK: new Float64Array(n), links: new Int32Array(0), degree: new Int32Array(n),
      forces: { ...FORCES, collidePad: pad }, alpha: 1, collideOnly: ticks,
    })
    let t = 0
    while (run.tick()) t++
    return { x: run.x, y: run.y, ticks: t + 1 }
  }
  /** Nodes another disc covers by more than a tenth of the smaller's radius, as `layout-measures.ts` counts them. */
  function covered(x: Float64Array, y: Float64Array, r: Float64Array): number {
    const hit = new Set<number>()
    for (let i = 0; i < x.length; i++) {
      for (let j = i + 1; j < x.length; j++) {
        if (Math.hypot(present(x[i]) - present(x[j]), present(y[i]) - present(y[j])) < present(r[i]) + present(r[j]) - 0.1 * Math.min(present(r[i]), present(r[j]))) {
          hit.add(i)
          hit.add(j)
        }
      }
    }
    return hit.size / x.length
  }

  it('lands where d3 lands wherever a node touches one other at most', () => {
    // 300 pairs, each two discs overlapping, the pairs far apart: no push
    // has another to come before or after it, so the order can't matter.
    const rand = rng(11)
    const n = 600
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    const r = new Float64Array(n)
    for (let p = 0; p < n / 2; p++) {
      const cx = (p % 20) * 200
      const cy = Math.floor(p / 20) * 200
      r[2 * p] = 3 + rand() * 20
      r[2 * p + 1] = 3 + rand() * 20
      x[2 * p] = cx
      y[2 * p] = cy
      x[2 * p + 1] = cx + (rand() - 0.5) * 10
      y[2 * p + 1] = cy + (rand() - 0.5) * 10
    }
    const ours = finish(x, y, r, 1, 100)
    const theirs = d3Finish(x, y, r, 1, 100)
    let most = 0
    for (let i = 0; i < n; i++) most = Math.max(most, Math.abs(present(ours.x[i]) - present(theirs.x[i])), Math.abs(present(ours.y[i]) - present(theirs.y[i])))
    expect(ours.ticks).toBe(100)
    expect(most).toBeLessThan(1e-9)
    expect(covered(ours.x, ours.y, r)).toBe(0)
  })

  it('parts a dense pile as d3 does', () => {
    // 2,000 discs piled in clusters, as cosmos.gl leaves dense regions.
    const rand = rng(12)
    const n = 2000
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    const r = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const c = Math.floor(rand() * 12)
      const a = rand() * Math.PI * 2
      const d = Math.sqrt(rand()) * 160
      x[i] = (c % 4) * 400 + Math.cos(a) * d
      y[i] = Math.floor(c / 4) * 400 + Math.sin(a) * d
      r[i] = rand() < 0.1 ? 6 + rand() * 22 : 3 + rand() * 4
    }
    const before = covered(x, y, r)
    const ours = covered(...(Object.values(finish(x, y, r, 1, 100)).slice(0, 2) as [Float64Array, Float64Array]), r)
    const theirs = covered(...(Object.values(d3Finish(x, y, r, 1, 100)) as [Float64Array, Float64Array]), r)
    expect(before).toBeGreaterThan(0.3)
    expect(theirs).toBeLessThan(0.02)
    expect(ours).toBeLessThanOrEqual(theirs + 0.005)
    // Its work is fixed and costs about 1.2 s of processor time: three reads
    // of the 2 million pairs (0.27 s each) and d3's finish (0.4 s). A load
    // near 20 has stretched it past vitest's 5 s, so it has 25 times its cost.
  }, 30_000)

  it('parts hubs past the ordinary size from the nodes around them as d3 does, asleep or not', () => {
    // 1,500 small discs in clusters with 40 hubs of 40 to 96px among them
    // (2026-11-15: hubs grow with their links): the cells keep the ordinary
    // size, and a hub scans as far as it reaches.
    const rand = rng(13)
    const n = 1540
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    const r = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const c = Math.floor(rand() * 9)
      const a = rand() * Math.PI * 2
      const d = Math.sqrt(rand()) * 220
      x[i] = (c % 3) * 600 + Math.cos(a) * d
      y[i] = Math.floor(c / 3) * 600 + Math.sin(a) * d
      // The hubs spread through the list, so they take their turns among the others.
      r[i] = i % 38 === 0 ? 40 + rand() * 56 : 3 + rand() * 6
    }
    const before = covered(x, y, r)
    const ours = covered(...(Object.values(finish(x, y, r, 1, 120)).slice(0, 2) as [Float64Array, Float64Array]), r)
    const theirs = covered(...(Object.values(d3Finish(x, y, r, 1, 120)) as [Float64Array, Float64Array]), r)
    expect(before).toBeGreaterThan(0.3)
    expect(ours).toBeLessThanOrEqual(theirs + 0.005)
    // A hub left asleep beside a small disc that moves still parts from it.
    const hub = finish(Float64Array.from([0, 30]), Float64Array.from([0, 0]), Float64Array.from([90, 5]), 1, 60, Uint8Array.from([0, 1]))
    expect(Math.hypot(present(hub.x[1]) - present(hub.x[0]), present(hub.y[1]) - present(hub.y[0]))).toBeGreaterThan(95)
  })

  it('holds a node it doesn\'t free where it stands', () => {
    const x = Float64Array.from([0, 2, 4, 300])
    const y = Float64Array.from([0, 1, 0, 0])
    const r = Float64Array.from([10, 10, 10, 10])
    const free = Uint8Array.from([0, 1, 1, 1])
    const out = finish(x, y, r, 1, 100, free)
    expect([out.x[0], out.y[0]]).toEqual([0, 0])
    expect(Math.hypot(present(out.x[1]) - present(out.x[0]), present(out.y[1]) - present(out.y[0]))).toBeGreaterThan(20)
    const theirs = d3Finish(x, y, r, 1, 100, new Set([0]))
    expect(covered(out.x, out.y, r)).toBe(covered(theirs.x, theirs.y, r))
  })
})

describe('settleNodes', () => {
  it('takes the free nodes first, then the shown ones within reach of them', () => {
    const x = [0, 10, 500, 30, 2000]
    const y = [0, 0, 0, 0, 0]
    const hidden = [0, 0, 0, 1, 0]
    expect([...settleNodes(x, y, hidden, [1], 100)]).toEqual([1, 0])
    expect([...settleNodes(x, y, hidden, [1, 2], 100)]).toEqual([1, 2, 0])
  })
})
