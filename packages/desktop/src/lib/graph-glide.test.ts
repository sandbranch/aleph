import { describe, expect, it } from 'vitest'
import { aimAtPlaces, GLIDE_LANDED, GLIDE_SECONDS, glideFrame, newGlide, setDown } from './graph-glide'

/** A graph of three nodes at (0, 0), the second hidden: its target stays where it stands. Nodes 0 and 2 aim at (100, -50). */
function setup() {
  const places = { x: new Float64Array(3), y: new Float64Array(3) }
  const glide = newGlide(places)
  for (const i of [0, 2]) {
    glide.tx[i] = 100
    glide.ty[i] = -50
  }
  return { places, glide }
}

/** Frames `ms` apart until the glide lands: each frame's step along x for node 0. */
function steps(ms: number) {
  const { places, glide } = setup()
  const out: number[] = []
  let now = 1000
  for (let f = 0; f < 1000; f++) {
    const was = Number(places.x[0])
    const step = glideFrame(glide, now, places)
    out.push(Number(places.x[0]) - was)
    if (step === 'landed') return { out, places, glide, landedAt: now - 1000 }
    expect(step).toBe('moving')
    now += ms
  }
  throw new Error('the glide never landed')
}

describe('the layout’s glide (your report of 2026-12-25)', () => {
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
  })

  it('moves a node at most rate × frame ÷ e of its way in a frame, the bound the Graph’s spec holds', () => {
    const { out } = steps(1000 / 60)
    // A critically damped spring's top speed across a gap G is G × rate ÷ e,
    // the rate 4.74 ÷ GLIDE_SECONDS: 7.3% of the way a frame at 60 Hz.
    const bound = (100 * (4.74 / GLIDE_SECONDS)) / 60 / Math.E
    expect(Math.max(...out)).toBeLessThan(bound * 1.02)
    expect(Math.max(...out)).toBeGreaterThan(bound * 0.9)
  })

  it('lands on the place exactly, moves no node at rest, and looks done by its time', () => {
    const { places, glide, landedAt } = steps(1000 / 60)
    expect([places.x[0], places.y[0], places.x[2], places.y[2]]).toEqual([100, -50, 100, -50])
    expect([places.x[1], places.y[1]]).toEqual([0, 0])
    expect(landedAt).toBeLessThan(3 * GLIDE_SECONDS * 1000)
    expect(glideFrame(glide, 1e6, places)).toBe('rest')
  })

  it('takes the same time on a display twice as fast', () => {
    const at60 = steps(1000 / 60)
    const at120 = steps(1000 / 120)
    expect(Math.abs(at120.landedAt - at60.landedAt)).toBeLessThan(50)
  })

  it('follows a place that moves on, without a jump in speed', () => {
    const { places, glide } = setup()
    let now = 1000
    for (let f = 0; f < 6; f++, now += 1000 / 60) glideFrame(glide, now, places)
    const before = Number(places.x[0])
    glideFrame(glide, now, places)
    const step = Number(places.x[0]) - before
    glide.tx[0] = 300
    now += 1000 / 60
    const was = Number(places.x[0])
    glideFrame(glide, now, places)
    expect(Number(places.x[0]) - was).toBeLessThan(2 * step + GLIDE_LANDED)
  })

  it('keeps its speed when a new run aims it at the drawn places: the hand-off from one run to the next', () => {
    const { places, glide } = setup()
    let now = 1000
    for (let f = 0; f < 6; f++, now += 1000 / 60) glideFrame(glide, now, places)
    const before = Number(places.x[0])
    glideFrame(glide, now, places)
    const step = Number(places.x[0]) - before
    aimAtPlaces(glide, places)
    now += 1000 / 60
    const was = Number(places.x[0])
    glideFrame(glide, now, places)
    // Still moving forward on the speed it had, slowing toward the new target.
    const after = Number(places.x[0]) - was
    expect(after).toBeGreaterThan(0)
    expect(after).toBeLessThan(step)
  })

  it('holds a node set down by hand where it is, while the rest glide on', () => {
    const { places, glide } = setup()
    let now = 1000
    for (let f = 0; f < 6; f++, now += 1000 / 60) glideFrame(glide, now, places)
    places.x[0] = 40
    places.y[0] = 40
    setDown(glide, 0, 40, 40)
    const third = Number(places.x[2])
    glideFrame(glide, now, places)
    expect([places.x[0], places.y[0]]).toEqual([40, 40])
    expect(Number(places.x[2])).toBeGreaterThan(third)
  })
})
