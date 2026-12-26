// The layout's runs timed in advance (lib/graph-runs.ts), for the badge's
// progress, at the sizes their comments name.

import { describe, expect, it } from 'vitest'
import { adjacency, type GraphShape } from './held-graph'
import { nodeRadiusFor } from './graph-node-size'
import { FINISH, finishMs, FIRST_RUN, isLocal, LEVEL_RUN, nodeRadius, REFLOW_RUN, runMs, TUNE_RUN } from './graph-runs'

/** cosmos.gl's steps a frame where they're cheap: four in a 60 Hz frame. */
const CHEAP_STEP_MS = 1000 / 60 / 4

describe('runMs', () => {
  it("counts a first run's 300 steps from full warmth", () => {
    // Where steps are cheap (a small graph), four a frame.
    expect(runMs(2_000, FIRST_RUN)).toBeCloseTo(300 * CHEAP_STEP_MS)
  })

  it('takes 0.65 µs a node a step at 100,000 nodes and at a million', () => {
    expect(runMs(100_000, FIRST_RUN)).toBeCloseTo(300 * 65)
    expect(runMs(1_000_000, FIRST_RUN)).toBeCloseTo(300 * 650)
  })

  it('takes the dearer of the two rates past where they cross', () => {
    const crossing = CHEAP_STEP_MS / 0.00065
    expect(runMs(Math.floor(crossing) - 100, FIRST_RUN)).toBeCloseTo(300 * CHEAP_STEP_MS)
    expect(runMs(Math.ceil(crossing) + 100, FIRST_RUN)).toBeGreaterThan(300 * CHEAP_STEP_MS)
  })

  it("gives a level after the first a third of a first layout's steps, about 90", () => {
    const ratio = runMs(1_000_000, LEVEL_RUN) / runMs(1_000_000, FIRST_RUN)
    expect(ratio * 300).toBeCloseTo(90, 0)
  })

  it('times the cooler runs shorter', () => {
    const count = 100_000
    expect(runMs(count, REFLOW_RUN)).toBeLessThan(runMs(count, FIRST_RUN))
    expect(runMs(count, TUNE_RUN)).toBeLessThan(runMs(count, REFLOW_RUN))
  })
})

describe('finishMs', () => {
  it("runs today's forces up to 50,000 nodes: 74 ticks at 3.4 µs a node", () => {
    expect(finishMs(2_000)).toBeCloseTo(74 * 2_000 * 0.0034)
    expect(finishMs(FINISH.fullMost)).toBeCloseTo(74 * 50_000 * 0.0034)
  })

  it('runs the collision alone past it: 2.8 s at 100,000 nodes, 28 s at a million', () => {
    expect(finishMs(FINISH.fullMost + 1)).toBeCloseTo(100 * 50_001 * 0.00028)
    expect(finishMs(100_000)).toBeCloseTo(2_800)
    expect(finishMs(1_000_000)).toBeCloseTo(28_000)
  })
})

describe('nodeRadius and isLocal', () => {
  const n = 3
  const source = Int32Array.from([0, 0])
  const target = Int32Array.from([1, 2])
  const { degree, firstNeighbour, neighbours } = adjacency(n, source, target)
  const shape: GraphShape = {
    seq: 1,
    slots: Int32Array.from([0, 1, 2]),
    indexOf: Int32Array.from([0, 1, 2]),
    kind: new Uint8Array(n).fill(1),
    tag: new Int32Array(n).fill(-1),
    degree,
    x: new Float64Array(n),
    y: new Float64Array(n),
    source,
    target,
    edgeKind: Uint8Array.from([1, 1]),
    edgeSlots: Int32Array.from([0, 1]),
    firstNeighbour,
    neighbours,
    tags: [],
  }

  it("sizes a node by its links' count", () => {
    expect(nodeRadius(shape, 0)).toBe(nodeRadiusFor(2))
    expect(nodeRadius(shape, 1)).toBe(nodeRadiusFor(1))
  })

  it("tells a local graph's shape by its focus", () => {
    expect(isLocal(shape)).toBe(false)
    expect(isLocal({ ...shape, focus: 0 } as GraphShape)).toBe(true)
  })
})
