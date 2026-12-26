// Where a line's name and its arrowhead go (docs/plans/graph-line-names.md).

import { describe, expect, it } from 'vitest'
import { present } from '@aleph/shared'
import { bentControl } from './graph-gl.js'
import { hasRoom, headSpot, levelBox, nameSpot, nearLines, placeNames, type ScreenLine, type TurnedBox } from './graph-line-names.js'

/** A point of the curve a line is drawn as. */
function onCurve(xa: number, ya: number, xb: number, yb: number, t: number): [number, number] {
  const [cx, cy] = bentControl(xa, ya, xb, yb)
  const u = 1 - t
  return [u * u * xa + 2 * u * t * cx + t * t * xb, u * u * ya + 2 * u * t * cy + t * t * yb]
}

/** A line on screen, its nodes of no size unless said. */
const line = (xa: number, ya: number, xb: number, yb: number, ra = 0, rb = 0): ScreenLine => ({ xa, ya, xb, yb, ra, rb })

const around = Array.from({ length: 16 }, (_, i) => (i * Math.PI) / 8)

describe('nameSpot', () => {
  it('stands at the middle of the bent line, along it, whichever way it points', () => {
    for (const angle of around) {
      const [xb, yb] = [100 + 200 * Math.cos(angle), 50 + 200 * Math.sin(angle)]
      const spot = nameSpot(line(100, 50, xb, yb))
      const [x, y] = onCurve(100, 50, xb, yb, 0.5)
      expect(spot.x).toBeCloseTo(x)
      expect(spot.y).toBeCloseTo(y)
      expect(spot.length).toBeCloseTo(200)
      // Along the line, never upside down.
      expect(Math.abs(spot.ux * Math.sin(angle) - spot.uy * Math.cos(angle))).toBeCloseTo(0)
      expect(spot.ux).toBeGreaterThanOrEqual(-1e-9)
    }
  })

  it('gives the two lines of a pair joined both ways a name each, either side', () => {
    const there = nameSpot(line(0, 0, 200, 0))
    const back = nameSpot(line(200, 0, 0, 0))
    expect(there.y).toBeCloseTo(20)
    expect(back.y).toBeCloseTo(-20)
  })
})

describe('hasRoom', () => {
  it('asks for the name and an em at each side between the two rims', () => {
    expect(hasRoom(line(0, 0, 60, 80, 10, 10), 55, 12)).toBe(true)
    expect(hasRoom(line(0, 0, 60, 80, 10, 10), 56, 12)).toBe(false)
    expect(hasRoom(line(0, 0, 60, 80, 30, 10), 55, 12)).toBe(false)
  })
})

describe('headSpot', () => {
  it('touches the rim where the curve does, and points along it', () => {
    for (const angle of around) {
      const [xb, yb] = [300 * Math.cos(angle), 300 * Math.sin(angle)]
      const spot = present(headSpot(line(0, 0, xb, yb, 5, 20), 8))
      expect(Math.hypot(spot.x - xb, spot.y - yb)).toBeCloseTo(20, 3)
      expect(Math.hypot(spot.ux, spot.uy)).toBeCloseTo(1)
      // On the bend's side of the chord, turning back to the value.
      expect(spot.ux * (xb - spot.x) + spot.uy * (yb - spot.y)).toBeGreaterThan(19)
    }
  })

  it('leaves a line too short for it without one', () => {
    expect(headSpot(line(0, 0, 35, 0, 10, 10), 8)).toBeNull()
    expect(headSpot(line(0, 0, 0, 0, 10, 10), 8)).toBeNull()
  })
})

describe('placeNames', () => {
  const name = (x: number, y: number, angle = 0): TurnedBox => ({ x, y, ux: Math.cos(angle), uy: Math.sin(angle), hw: 30, hh: 7 })

  it('leaves out a name over a label, and one over a name before it', () => {
    expect([...placeNames([name(100, 100), name(120, 105), name(100, 130)], [levelBox(100, 130, 20, 7)])]).toEqual([1, 0, 0])
  })

  it('takes the first of two that would cover each other', () => {
    expect([...placeNames([name(0, 0), name(10, 0), name(70, 0)], [])]).toEqual([1, 0, 1])
  })

  it('reads a turned name by its own sides, not the square around it', () => {
    // A label in the corner of the square around a name turned 45°, clear of the name.
    const corner = levelBox(118, 82, 6, 6)
    expect([...placeNames([name(100, 100, Math.PI / 4)], [corner])]).toEqual([1])
    expect([...placeNames([name(100, 100, -Math.PI / 4)], [corner])]).toEqual([0])
  })

  it('finds what a name covers across the squares it is filed by, off screen too', () => {
    const long: TurnedBox = { x: -10, y: 0, ux: 1, uy: 0, hw: 300, hh: 7 }
    expect([...placeNames([long], [levelBox(250, 5, 4, 4)])]).toEqual([0])
    expect([...placeNames([long], [levelBox(250, 15, 4, 4)])]).toEqual([1])
  })

  it('writes so many and no more', () => {
    const names = Array.from({ length: 10 }, (_, i) => name(0, i * 40))
    expect([...placeNames(names, [], 4)]).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0, 0])
  })
})

describe('nearLines', () => {
  // Nodes on a level line: 0 at 0, 1 at 100, 2 at 1,000, 3 at 1,010, 4 at -900.
  const places = { x: [0, 100, 1000, 1010, -900], y: [0, 0, 0, 0, 0], source: [0, 0, 2, 4, 2], target: [1, 2, 3, 2, 0] }
  const box = { x0: -50, y0: -300, x1: 150, y1: 300, shortest: 20 }

  it('takes a line whose value or whose middle stands in the box, long enough to say something', () => {
    // 0 ends in it; 1 only leaves from it; 2 is short and elsewhere; 3 passes through, its middle in it; 4 ends in it.
    expect(nearLines(places, box, () => true)).toEqual([0, 3, 4])
    expect(nearLines(places, { ...box, shortest: 200 }, () => true)).toEqual([3, 4])
  })

  it('leaves out a hidden line, and past the cap keeps the longest', () => {
    expect(nearLines(places, box, (e) => e !== 3)).toEqual([0, 4])
    expect(nearLines(places, box, () => true, 2)).toEqual([3, 4])
  })
})
