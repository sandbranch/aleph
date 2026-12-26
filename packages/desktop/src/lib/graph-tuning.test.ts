// The Graph's tuning (lib/graph-tuning.ts): the sliders' values read back
// from this computer, and the forces each layout takes from them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cosmosForces, DEFAULT_TUNING, loadTuning, REPULSION_MOST, repulsionBySize, settleForces, TUNING_KEY, TUNING_SLIDERS } from './graph-tuning'

describe('loadTuning', () => {
  beforeEach(() => {
    localStorage.clear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('gives the defaults with nothing kept', () => {
    expect(loadTuning()).toEqual(DEFAULT_TUNING)
  })

  it('gives the defaults for a value that is no JSON', () => {
    localStorage.setItem(TUNING_KEY, 'repel: 9')
    expect(loadTuning()).toEqual(DEFAULT_TUNING)
  })

  it('gives the defaults when the storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage unavailable')
      },
    })
    expect(loadTuning()).toEqual(DEFAULT_TUNING)
  })

  it('takes the values a partial object holds, and the defaults for the rest', () => {
    localStorage.setItem(TUNING_KEY, JSON.stringify({ repelForce: 12, linkWidth: 2.5 }))
    expect(loadTuning()).toEqual({ ...DEFAULT_TUNING, repelForce: 12, linkWidth: 2.5 })
  })

  it('hands out a copy, so a change leaves the defaults alone', () => {
    const tuning = loadTuning()
    tuning.linkDistance = 300
    expect(DEFAULT_TUNING.linkDistance).toBe(70)
  })
})

describe('TUNING_SLIDERS', () => {
  it('holds each value once, its default inside its range', () => {
    const keys = TUNING_SLIDERS.map((s) => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect([...keys].sort()).toEqual(Object.keys(DEFAULT_TUNING).sort())
    for (const s of TUNING_SLIDERS) {
      expect(DEFAULT_TUNING[s.key]).toBeGreaterThanOrEqual(s.min)
      expect(DEFAULT_TUNING[s.key]).toBeLessThanOrEqual(s.max)
    }
  })

  it('runs the layout for the forces alone: the label fade and the link thickness only draw', () => {
    expect(TUNING_SLIDERS.filter((s) => !s.force).map((s) => s.key)).toEqual(['fadeZoom', 'linkWidth'])
  })
})

describe('the forces', () => {
  it("give cosmos.gl's tuned values at the default sliders, from the size part 1d tuned them at", () => {
    const f = cosmosForces(DEFAULT_TUNING, 300, 2_370)
    expect(f.linkDistance).toBe(70)
    expect(f.linkSpring).toBeCloseTo(1)
    expect(f.repulsion).toBeCloseTo(32)
    expect(f.gravity).toBeCloseTo(0.1)
    expect(f.decay).toBe(300)
    expect(f.linkVariation).toEqual([1, 1])
  })

  // #2066: a smaller graph's run held it narrower than the finish, which then
  // spread it out again; its repulsion grows as it shrinks, up to d3's charge.
  it("push a smaller graph's nodes apart harder, up to d3-force's own charge, and a larger one's as tuned", () => {
    const at = (count: number) => cosmosForces(DEFAULT_TUNING, 200, count).repulsion / 32
    expect(at(2_370)).toBeCloseTo(1)
    expect(at(100_000)).toBeCloseTo(1)
    expect(at(1_200)).toBeCloseTo(repulsionBySize(1_200))
    expect(at(480)).toBeCloseTo(3.31, 2)
    expect(at(26)).toBeCloseTo(REPULSION_MOST)
    expect(at(0)).toBeCloseTo(REPULSION_MOST)
    // d3's charge in cosmos.gl's units: the same ratio at every slider.
    expect(REPULSION_MOST).toBeCloseTo(-settleForces(DEFAULT_TUNING).charge / 32)
    for (let count = 10; count < 5_000; count += 10) expect(repulsionBySize(count)).toBeGreaterThanOrEqual(repulsionBySize(count + 10))
  })

  it("give d3-force's values for a neighbourhood's settle", () => {
    expect(settleForces({ ...DEFAULT_TUNING, linkDistance: 250 })).toEqual({
      linkDistance: 250,
      linkStrength: 0.4,
      charge: -219,
      distanceMax: 500,
      collidePad: 3,
    })
    expect(settleForces(DEFAULT_TUNING).distanceMax).toBe(400)
  })
})
