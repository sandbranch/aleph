// The local graph's walk (EA14e, lib/graph-local.ts), held to a walk written
// plainly over the edge list: the same nodes at the same steps, every edge
// between them, a busy node counted and never followed, its count the links
// left out. And where its nodes start.

import { describe, expect, it } from 'vitest'
import { adjacency, withoutLines, type GraphShape } from './held-graph'
import { BUSY_MOST, localShape, seedLocal } from './graph-local'
import { present } from '@aleph/shared'

type Edge = [a: number, b: number, kind: number]

/** A shape of `n` nodes from an edge list, its slots spread with gaps, as a held copy's are. */
function shapeFrom(n: number, edges: Edge[]): GraphShape {
  const slots = Int32Array.from({ length: n }, (_, i) => i * 3 + 1)
  const indexOf = new Int32Array(n * 3 + 2).fill(-1)
  slots.forEach((slot, i) => {
    indexOf[slot] = i
  })
  const source = Int32Array.from(edges, e => e[0])
  const target = Int32Array.from(edges, e => e[1])
  const { degree, firstNeighbour, neighbours } = adjacency(n, source, target)
  return {
    seq: 1,
    slots,
    indexOf,
    kind: new Uint8Array(n).fill(1),
    tag: new Int32Array(n).fill(-1),
    degree,
    x: new Float64Array(n),
    y: new Float64Array(n),
    source,
    target,
    edgeKind: Uint8Array.from(edges, e => e[2]),
    edgeSlots: Int32Array.from(edges, (_, e) => e),
    firstNeighbour,
    neighbours,
    tags: [],
  }
}

/** A random graph: most nodes linking one or two before them, a few hubs past the busy line, a self link, doubled edges. */
function randomEdges(n: number, seed: number): Edge[] {
  let s = seed
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
  const edges: Edge[] = []
  const hubs = [0, 1, 2]
  for (let i = 3; i < n; i++) {
    edges.push([i, Math.floor(rand() * i), 1])
    if (rand() < 0.3) edges.push([i, Math.floor(rand() * i), rand() < 0.2 ? 2 : 1])
    // The hubs: 0 and 1 past the line, 2 near it.
    if (rand() < 0.25) edges.push([i, present(hubs[Math.floor(rand() * 3)]), 1])
  }
  edges.push([5, 5, 1])
  edges.push([7, 8, 1], [8, 7, 2])
  return edges
}

/** The walk, plainly: each node's neighbours as a set, a ring at a time. */
function plainWalk(n: number, edges: Edge[], focus: number, depth: number, shows: (i: number) => boolean) {
  const nb = Array.from({ length: n }, () => new Set<number>())
  for (const [a, b] of edges) {
    present(nb[a]).add(b)
    present(nb[b]).add(a)
  }
  const shownLinks = (i: number) => [...present(nb[i])].filter(shows).length
  const hop = new Map<number, number>([[focus, 0]])
  let ring = [focus]
  for (let d = 1; d <= depth; d++) {
    const next: number[] = []
    for (const i of ring) {
      if (i !== focus && shownLinks(i) > BUSY_MOST) continue
      for (const j of present(nb[i])) {
        if (hop.has(j) || !shows(j)) continue
        hop.set(j, d)
        next.push(j)
      }
    }
    ring = next
  }
  const more = new Map<number, number>()
  for (const i of hop.keys()) {
    if (i === focus || shownLinks(i) <= BUSY_MOST) continue
    more.set(i, [...present(nb[i])].filter(j => shows(j) && !hop.has(j)).length)
  }
  const kept = edges.filter(([a, b]) => hop.has(a) && hop.has(b))
  return { hop, more, edges: kept }
}

describe('localShape', () => {
  for (const seed of [1, 2, 3, 4]) {
    for (const depth of [1, 2, 3]) {
      it(`holds the plain walk's nodes, steps, edges and counts (seed ${seed}, depth ${depth})`, () => {
        const n = 900
        const edges = randomEdges(n, seed)
        const shape = shapeFrom(n, edges)
        // Some nodes hidden by a switch: out of the walk and the counts.
        const hidden = new Set<number>()
        for (let i = seed; i < n; i += 13 + seed) hidden.add(i)
        const shows = (i: number) => !hidden.has(i)
        // A busy focus, a plain one, and a node a switch hides: the focus is there whatever.
        for (const focus of [0, 40 + seed, present([...hidden][3])]) {
          const plain = plainWalk(n, edges, focus, depth, shows)
          const local = localShape(shape, focus, depth, shows)
          const wholeOf = (k: number) => present(local.whole[k])

          expect(new Set(local.whole)).toEqual(new Set(plain.hop.keys()))
          expect(local.slots.length).toBe(plain.hop.size)
          expect(wholeOf(local.focus)).toBe(focus)
          for (let k = 0; k < local.slots.length; k++) {
            const i = wholeOf(k)
            expect(local.slots[k]).toBe(shape.slots[i])
            expect(local.indexOf[present(shape.slots[i])]).toBe(k)
            expect(local.hop[k]).toBe(plain.hop.get(i))
            expect(local.degree[k]).toBe(shape.degree[i])
            expect(local.more[k]).toBe(plain.more.get(i) ?? 0)
            expect(k === 0 || wholeOf(k) > wholeOf(k - 1), `node ${k} follows the one before it`).toBe(true)
          }
          const named = (a: number, b: number, kind: number) => `${a}-${b}-${kind}`
          const got = Array.from(local.source, (a, e) => named(wholeOf(a), wholeOf(present(local.target[e])), present(local.edgeKind[e])))
          expect(got).toEqual(plain.edges.map(([a, b, kind]) => named(a, b, kind)))

          // The walk's order: the focus first, each node after a neighbour of its own.
          expect(local.order[0]).toBe(local.focus)
          const before = new Set<number>()
          for (const k of local.order) {
            let joined = k === local.focus
            for (let q = present(local.firstNeighbour[k]); q < present(local.firstNeighbour[k + 1]); q++) {
              if (before.has(present(local.neighbours[q]))) joined = true
            }
            expect(joined).toBe(true)
            before.add(k)
          }
        }
      })
    }
  }

  it('stops at a busy node and counts what it leaves out; a node at the line goes on', () => {
    // 0 — 1 (busy, 51 more) and 0 — 2 (50 more, at the line).
    const edges: Edge[] = [[0, 1, 1], [0, 2, 1]]
    let next = 3
    for (let k = 0; k < 51; k++) edges.push([1, next++, 1])
    for (let k = 0; k < 49; k++) edges.push([2, next++, 1])
    const shape = shapeFrom(next, edges)
    const local = localShape(shape, 0, 2, () => true)
    const at = (i: number) => present(local.indexOf[present(shape.slots[i])])
    expect(local.slots.length).toBe(3 + 49)
    expect(local.more[at(1)]).toBe(51)
    expect(local.more[at(2)]).toBe(0)
    // The focus is never busy: from 1, its 52 links all show.
    const around = localShape(shape, 1, 1, () => true)
    expect(around.slots.length).toBe(53)
    expect(around.more[around.focus]).toBe(0)
    // Its count is of the links the switches show: one hidden leaves it busy
    // with 50 more, two put it at the line, and the walk goes through.
    const hidingOne = localShape(shape, 0, 2, i => i !== 30)
    expect(hidingOne.more[present(hidingOne.indexOf[present(shape.slots[1])])]).toBe(50)
    const hidingTwo = localShape(shape, 0, 2, i => i !== 30 && i !== 31)
    expect(hidingTwo.more[present(hidingTwo.indexOf[present(shape.slots[1])])]).toBe(0)
    expect(hidingTwo.slots.length).toBe(3 + 49 + 49)
  })
})

describe('seedLocal', () => {
  it('keeps where a node stood, and starts the rest beside the nodes before them', () => {
    const edges: Edge[] = [[0, 1, 1], [0, 2, 1], [1, 3, 1], [2, 3, 1], [3, 4, 1]]
    const shape = shapeFrom(5, edges)
    const local = localShape(shape, 0, 3, () => true)
    const slotOf = (i: number) => present(shape.slots[i])
    const at = (i: number) => present(local.indexOf[slotOf(i)])
    // The focus and node 2 stood somewhere; the rest are new.
    const prior = new Map<number, [number, number]>([[slotOf(0), [100, 50]], [slotOf(2), [130, 90]]])
    const seeds = seedLocal(local, slot => prior.get(slot) ?? null, slot => slot * 2654435761, 40)
    expect([seeds.x[at(0)], seeds.y[at(0)]]).toEqual([100, 50])
    expect([seeds.x[at(2)], seeds.y[at(2)]]).toEqual([130, 90])
    expect(Array.from(seeds.known)).toEqual(Array.from(local.slots, s => (prior.has(s) ? 1 : 0)))
    // Node 1, beside the focus alone: at the distance asked.
    expect(Math.hypot(present(seeds.x[at(1)]) - 100, present(seeds.y[at(1)]) - 50)).toBeCloseTo(40, 6)
    // Node 3 joins 1 and 2: near the middle of them.
    const midX = (present(seeds.x[at(1)]) + 130) / 2
    const midY = (present(seeds.y[at(1)]) + 90) / 2
    expect(Math.hypot(present(seeds.x[at(3)]) - midX, present(seeds.y[at(3)]) - midY)).toBeCloseTo(10, 6)
    for (let k = 0; k < local.slots.length; k++) {
      expect(Number.isFinite(present(seeds.x[k])) && Number.isFinite(present(seeds.y[k]))).toBe(true)
    }
    // A focus that stood nowhere starts at the origin.
    const fresh = seedLocal(local, () => null, slot => slot, 40)
    expect([fresh.x[local.focus], fresh.y[local.focus]]).toEqual([0, 0])
  })
})

// docs/plans/graph-line-names.md: the walk goes by the lines the card shows.
describe('withoutLines', () => {
  it('leaves a node reached only through a line left out no neighbour, every node in place', () => {
    const whole = shapeFrom(4, [[0, 1, 1], [1, 2, 1], [0, 3, 1]])
    const less = withoutLines(whole, slot => slot === 1)
    expect(Array.from(less.edgeSlots)).toEqual([0, 2])
    expect(less.slots).toBe(whole.slots)
    expect(less.degree).toBe(whole.degree)
    expect(Array.from(localShape(less, 0, 2, () => true).whole)).toEqual([0, 1, 3])
    expect(Array.from(localShape(whole, 0, 2, () => true).whole)).toEqual([0, 1, 2, 3])
  })
})
