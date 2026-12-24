import { describe, expect, it } from 'vitest'
import { flipAt, flipBox, flipFrom, flipTransform, railFrame, type Box, type RailPlan } from './pdf-motion.js'

// The zoom step's transform (Step 25b): it maps the page's new box onto its
// old one from `.pdfViewer`'s top-left corner, and the point the step is round
// stays where it is at every progress.

/** Where `transform` (from `origin`) draws the client point `p`. */
function drawn(f: { s: number; x: number; y: number }, origin: { x: number; y: number }, p: { x: number; y: number }) {
  return { x: origin.x + f.x + f.s * (p.x - origin.x), y: origin.y + f.y + f.s * (p.y - origin.y) }
}

/** The transform `progress` of the way from `f` to none. */
const eased = (f: { s: number; x: number; y: number }, progress: number) => ({
  s: f.s + (1 - f.s) * progress,
  x: f.x * (1 - progress),
  y: f.y * (1 - progress),
})

describe('flipFrom', () => {
  const origin = { x: 40, y: 100 }

  it('halves a box that doubled, and puts the old box back', () => {
    const before: Box = { left: 60, top: 140, width: 300, height: 400 }
    const after: Box = { left: 80, top: 180, width: 600, height: 800 }
    const f = flipFrom(before, after, origin)
    expect(f.s).toBe(0.5)
    const topLeft = drawn(f, origin, { x: after.left, y: after.top })
    expect(topLeft.x).toBeCloseTo(before.left, 9)
    expect(topLeft.y).toBeCloseTo(before.top, 9)
    const bottomRight = drawn(f, origin, { x: after.left + after.width, y: after.top + after.height })
    expect(bottomRight.x).toBeCloseTo(before.left + before.width, 9)
    expect(bottomRight.y).toBeCloseTo(before.top + before.height, 9)
  })

  it('is the identity when the boxes match', () => {
    const box: Box = { left: 12, top: 34, width: 500, height: 700 }
    expect(flipFrom(box, box, origin)).toEqual({ s: 1, x: 0, y: 0 })
  })

  it('gives the picture a tween shows part of the way, box and all', () => {
    const before: Box = { left: 60, top: 140, width: 300, height: 400 }
    const after: Box = { left: 80, top: 180, width: 600, height: 800 }
    const f = flipFrom(before, after, origin)
    // At its start the old box, at its end the new one, halfway their middle.
    expect(flipBox(flipAt(f, 0), after, origin)).toEqual(before)
    expect(flipBox(flipAt(f, 1), after, origin)).toEqual(after)
    expect(flipBox(flipAt(f, 0.5), after, origin)).toEqual({ left: 70, top: 160, width: 450, height: 600 })
  })

  it('writes the transform as CSS', () => {
    expect(flipTransform({ s: 0.5, x: -10, y: 4 })).toBe('translate(-10px, 4px) scale(0.5)')
  })

  it('keeps the point the step is round where it is, at three progresses', () => {
    // The point sits a third across and a quarter down the page, and the page grows by 1.2.
    const before: Box = { left: 100, top: 50, width: 500, height: 700 }
    const at = { x: before.left + before.width / 3, y: before.top + before.height / 4 }
    const after: Box = { left: 20, top: -90, width: 600, height: 840 }
    // The step scrolled the pages until the point stood at `at` again.
    const shifted: Box = { left: at.x - (at.x - before.left) * 1.2, top: at.y - (at.y - before.top) * 1.2, width: after.width, height: after.height }
    const f = flipFrom(before, shifted, origin)
    for (const progress of [0, 0.3, 0.8]) {
      const p = drawn(eased(f, progress), origin, at)
      expect(p.x).toBeCloseTo(at.x, 9)
      expect(p.y).toBeCloseTo(at.y, 9)
    }
  })
})

// The rail's move (Step 25c): the pane's edge travels 180 px, the rail slides
// with it, and at the fit the pages scale round the paper's left edge and the
// view's top, so the paper keeps its gap from the pane's edge.

/** The scale and translation a `translate(x, y) scale(s)` transform holds. */
function parse(transform: string | null) {
  const m = /^translate\((.+)px, (.+)px\) scale\((.+)\)$/.exec(transform ?? '')
  if (m === null) throw new Error(`not a transform: ${String(transform)}`)
  return { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) }
}

describe('railFrame', () => {
  // At the fit the paper is 1051 px wide, 20 px in from the pane's edge, the view 300 px down `.pdfViewer`.
  const opening: RailPlan = { from: 0, to: 180, opening: true, fits: true, ox: 20, oy: 300, scale: 1 - 180 / 1051 }
  const closing: RailPlan = { from: 180, to: 0, opening: false, fits: true, ox: 20, oy: 300, scale: 1 + 180 / 871 }

  it('opening, starts with the rail out of sight and the pages as they were', () => {
    const f = railFrame(opening, 0)
    expect(f.e).toBe(0)
    expect(f.railTranslate).toBe(-100)
    expect(parse(f.transform)).toEqual({ x: 0, y: 0, s: 1 })
  })

  it('opening, halfway: the rail half in, the paper the fit for the pane then, its left edge and the view held', () => {
    const f = railFrame(opening, 90)
    expect(f.e).toBe(0.5)
    expect(f.railTranslate).toBe(-50)
    const t = parse(f.transform)
    // The paper is the pane's width less its gaps: 1051 less half the rail.
    expect(1051 * t.s).toBeCloseTo(1051 - 90, 9)
    // The paper's left edge (20) and the view's top (300) are drawn where they are.
    expect(t.x + t.s * 20).toBeCloseTo(20, 9)
    expect(t.y + t.s * 300).toBeCloseTo(300, 9)
  })

  it("opening, ends with the rail in and the paper the rail's width narrower", () => {
    const f = railFrame(opening, 180)
    expect(f.e).toBe(1)
    expect(f.railTranslate).toBe(0)
    expect(1051 * parse(f.transform).s).toBeCloseTo(871, 9)
  })

  it("closing, slides the rail out and the paper grows back the rail's width", () => {
    expect(railFrame(closing, 180).railTranslate).toBe(0)
    expect(parse(railFrame(closing, 180).transform).s).toBe(1)
    const half = railFrame(closing, 90)
    expect(half.e).toBe(0.5)
    expect(half.railTranslate).toBe(-50)
    expect(871 * parse(half.transform).s).toBeCloseTo(961, 9)
    const end = railFrame(closing, 0)
    expect(end.railTranslate).toBe(-100)
    expect(871 * parse(end.transform).s).toBeCloseTo(1051, 9)
  })

  it('with a stepped zoom, moves the rail and leaves the pages alone', () => {
    const stepped: RailPlan = { ...opening, fits: false, scale: 1 }
    for (const [left, translate] of [
      [0, -100],
      [90, -50],
      [180, 0],
    ] as const) {
      const f = railFrame(stepped, left)
      expect(f.railTranslate).toBe(translate)
      expect(f.transform).toBeNull()
    }
    expect(railFrame({ ...closing, fits: false }, 90)).toEqual({ e: 0.5, railTranslate: -50, transform: null })
  })
})
