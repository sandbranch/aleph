// Where each node starts (lib/graph-seeds.ts): its saved place, beside its
// placed neighbours, on the seed's disc, or where the local graph left it on
// the map's return.

import { describe, expect, it } from 'vitest'
import { adjacency, type GraphShape } from './held-graph'
import { seedPlaces, seedPosition, slotHash, type MapScene } from './graph-seeds'

type Place = readonly [number, number] | null

/** A shape from each node's saved place (null for none) and an edge list; slots spread with gaps. */
function shapeFrom(places: Place[], edges: Array<[number, number]>): GraphShape {
  const n = places.length
  const slots = Int32Array.from({ length: n }, (_, i) => i * 5 + 2)
  const indexOf = new Int32Array(n * 5 + 3).fill(-1)
  slots.forEach((slot, i) => {
    indexOf[slot] = i
  })
  const source = Int32Array.from(edges, (e) => e[0])
  const target = Int32Array.from(edges, (e) => e[1])
  const { degree, firstNeighbour, neighbours } = adjacency(n, source, target)
  return {
    seq: 1,
    slots,
    indexOf,
    kind: new Uint8Array(n).fill(1),
    tag: new Int32Array(n).fill(-1),
    degree,
    x: Float64Array.from(places, (p) => (p === null ? Number.NaN : p[0])),
    y: Float64Array.from(places, (p) => (p === null ? Number.NaN : p[1])),
    source,
    target,
    edgeKind: new Uint8Array(edges.length).fill(1),
    edgeSlots: Int32Array.from(edges, (_, e) => e),
    firstNeighbour,
    neighbours,
    tags: [],
  }
}

/** Node `i`'s start, NaN for a node past the arrays. */
function startOf(seeds: { x: Float64Array; y: Float64Array }, i: number): [number, number] {
  return [seeds.x[i] ?? Number.NaN, seeds.y[i] ?? Number.NaN]
}

describe('seedPlaces', () => {
  it('keeps a placed node where it was saved', () => {
    const shape = shapeFrom([[120, -40], [-300, 75.5], null], [[0, 2]])
    const seeds = seedPlaces(shape, null, null, 70)
    expect([seeds.x[0], seeds.y[0], seeds.placed[0]]).toEqual([120, -40, 1])
    expect([seeds.x[1], seeds.y[1], seeds.placed[1]]).toEqual([-300, 75.5, 1])
    expect(seeds.placed[2]).toBe(0)
  })

  it("lands a new node within 20 of its placed neighbours' centre", () => {
    // Node 3 links two placed nodes and one new one; the new one makes no centre.
    const shape = shapeFrom(
      [[100, 100], [300, -100], null, null],
      [
        [3, 0],
        [3, 1],
        [3, 2],
      ],
    )
    const seeds = seedPlaces(shape, null, null, 70)
    expect(seeds.placed[3]).toBe(0)
    const [x, y] = startOf(seeds, 3)
    expect(Math.abs(x - 200)).toBeLessThanOrEqual(20)
    expect(Math.abs(y - 0)).toBeLessThanOrEqual(20)
  })

  it('spreads several new nodes beside one neighbour apart', () => {
    const shape = shapeFrom(
      [[0, 0], null, null, null],
      [
        [1, 0],
        [2, 0],
        [3, 0],
      ],
    )
    const seeds = seedPlaces(shape, null, null, 70)
    const spots = new Set([1, 2, 3].map((i) => startOf(seeds, i).join(',')))
    expect(spots.size).toBe(3)
  })

  it("lands a node with no placed neighbour on the seed's disc, by its slot", () => {
    const shape = shapeFrom([null, null, [10, 10]], [[0, 1]])
    const seeds = seedPlaces(shape, null, null, 70)
    for (const i of [0, 1]) {
      const seed = seedPosition(slotHash(shape.slots[i] ?? -1), 3)
      expect(startOf(seeds, i)).toEqual([seed.x, seed.y])
      expect(Math.hypot(...startOf(seeds, i))).toBeLessThanOrEqual(200)
    }
  })

  it('sizes the disc to the graph', () => {
    const count = 1_000_000
    let widest = 0
    for (let slot = 0; slot < 2_000; slot++) {
      const seed = seedPosition(slotHash(slot), count)
      widest = Math.max(widest, Math.hypot(seed.x, seed.y))
    }
    expect(widest).toBeLessThanOrEqual(Math.sqrt(count) * 18)
    expect(widest).toBeGreaterThan(200)
  })

  it('takes the saved places of the shape the local graph left, on the map’s return', () => {
    const shape = shapeFrom([[5, 5], null, null], [[1, 2]])
    const map: MapScene = {
      shape,
      x: Float64Array.from([40, 60, 80]),
      y: Float64Array.from([-40, -60, -80]),
      saved: Uint8Array.from([1, 1, 0]),
    }
    const seeds = seedPlaces(shape, null, map, 70)
    // Saved by the layout: the map's scene; not saved: the shape's own place, or none.
    expect([seeds.x[0], seeds.y[0], seeds.placed[0]]).toEqual([40, -40, 1])
    expect([seeds.x[1], seeds.y[1], seeds.placed[1]]).toEqual([60, -60, 1])
    expect(seeds.placed[2]).toBe(0)
  })

  it('leaves the map’s scene of another shape alone', () => {
    const shape = shapeFrom([[5, 5], null], [])
    const other = shapeFrom([[5, 5], null], [])
    const map: MapScene = { shape: other, x: Float64Array.from([40, 60]), y: Float64Array.from([-40, -60]), saved: Uint8Array.from([1, 1]) }
    const seeds = seedPlaces(shape, null, map, 70)
    expect([seeds.x[0], seeds.y[0], seeds.placed[0]]).toEqual([5, 5, 1])
    expect(seeds.placed[1]).toBe(0)
  })
})
