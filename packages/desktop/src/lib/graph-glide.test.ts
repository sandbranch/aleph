import { describe, expect, it } from 'vitest'
import { GLIDE_LANDED, GLIDE_SECONDS, glideFrame, newGlide } from './graph-glide'

/** Three nodes of a graph of four, the second held, gliding from (0, 0) to (100, -50) each. */
function setup() {
  const held = { nodes: Int32Array.from([3, 0, 2]), free: Uint8Array.from([1, 0, 1]) }
  const places = { x: new Float64Array(4), y: new Float64Array(4) }
  const target = { x: Float64Array.from([100, 100, 100]), y: Float64Array.from([-50, -50, -50]) }
  return { held, places, target, glide: newGlide(3) }
}

/** Frames `ms` apart until the glide lands: each frame's step along x for node 3. */
function steps(ms: number) {
  const { held, places, target, glide } = setup()
  const out: number[] = []
  let now = 1000
  for (let f = 0; f < 1000; f++) {
    const was = Number(places.x[3])
    const landed = glideFrame(glide, now, held, places, target)
    out.push(Number(places.x[3]) - was)
    if (landed) return { out, places, landedAt: now - 1000 }
    now += ms
  }
  throw new Error('the glide never landed')
}

describe('the finish’s glide (your report of 2026-12-25)', () => {
  it('starts from rest, gains speed, then slows onto the place without passing it', () => {
    const { out } = steps(1000 / 60)
    const top = Math.max(...out)
    const peak = out.indexOf(top)
    // A first frame that moves a few percent, where every node used to jump the whole way.
    expect(Number(out[0])).toBeLessThan(5)
    expect(peak).toBeGreaterThan(0)
    for (let f = 1; f <= peak; f++) expect(Number(out[f])).toBeGreaterThanOrEqual(Number(out[f - 1]))
    for (let f = peak + 1; f < out.length - 1; f++) expect(Number(out[f])).toBeLessThanOrEqual(Number(out[f - 1]))
    expect(out.every((d) => d >= 0)).toBe(true)
    // At most a tenth of the way in any frame.
    expect(top).toBeLessThan(10)
  })

  it('lands on the place exactly, moves no node it holds, and looks done by its time', () => {
    const { places, landedAt } = steps(1000 / 60)
    expect([places.x[3], places.y[3], places.x[2], places.y[2]]).toEqual([100, -50, 100, -50])
    expect([places.x[0], places.y[0]]).toEqual([0, 0])
    expect(landedAt).toBeLessThan(3 * GLIDE_SECONDS * 1000)
  })

  it('takes the same time on a display twice as fast', () => {
    const at60 = steps(1000 / 60)
    const at120 = steps(1000 / 120)
    expect(Math.abs(at120.landedAt - at60.landedAt)).toBeLessThan(50)
  })

  it('follows a place that moves on, without a jump in speed', () => {
    const { held, places, target, glide } = setup()
    let now = 1000
    for (let f = 0; f < 6; f++, now += 1000 / 60) glideFrame(glide, now, held, places, target)
    const before = Number(places.x[3])
    glideFrame(glide, now, held, places, target)
    const step = Number(places.x[3]) - before
    target.x.fill(300)
    now += 1000 / 60
    const was = Number(places.x[3])
    glideFrame(glide, now, held, places, target)
    expect(Number(places.x[3]) - was).toBeLessThan(2 * step + GLIDE_LANDED)
  })
})
