// Where a line's name and its arrowhead go (docs/plans/graph-line-names.md),
// on screen, y down. A name stands at the middle of its bent line, turned
// along it, never upside down, and shows when the line between its two nodes
// is longer than the name with an em to spare at each side, and when it covers
// no node, no node's label and no name placed before it. The arrowhead's tip
// touches the value's rim where the line reaches it. Pure: `graph-line-paint.ts`
// draws them.

import { bentControl } from './graph-gl.js'

/** The most names a frame writes, in the order they are placed. */
const MOST_LINE_NAMES = 400

/** A box on screen by its middle, turned along (ux, uy), with its half width and half height. */
export interface TurnedBox {
  x: number
  y: number
  ux: number
  uy: number
  hw: number
  hh: number
}

/** A box with its sides level, by its middle. */
export const levelBox = (x: number, y: number, hw: number, hh: number): TurnedBox => ({ x, y, ux: 1, uy: 0, hw, hh })

/** A line on screen: its two ends, and its nodes' radii there, the holder's (a) and the value's (b). */
export interface ScreenLine {
  xa: number
  ya: number
  xb: number
  yb: number
  ra: number
  rb: number
}

/** A line's name on screen: the middle of the bent line, the way it reads, and the line's length end to end. */
interface NameSpot {
  x: number
  y: number
  /** The way the name reads, a unit vector that never points left. */
  ux: number
  uy: number
  length: number
}

/** Where a line carries its name. */
export function nameSpot({ xa, ya, xb, yb }: ScreenLine): NameSpot {
  const dx = xb - xa
  const dy = yb - ya
  const length = Math.hypot(dx, dy)
  // The curve's middle is half way from the chord's to the control point, and runs along the chord there.
  const [cx, cy] = bentControl(xa, ya, xb, yb)
  const x = ((xa + xb) / 2 + cx) / 2
  const y = ((ya + yb) / 2 + cy) / 2
  if (length === 0) return { x, y, ux: 1, uy: 0, length }
  // A line straight up or down reads upwards, whichever way it points.
  const flip = dx < 0 || (dx === 0 && dy > 0) ? -1 : 1
  return { x, y, ux: (flip * dx) / length, uy: (flip * dy) / length, length }
}

/** Whether a line has room for a name `width` wide between its nodes' rims, an em (`px`) to spare at each side. */
export function hasRoom({ xa, ya, xb, yb, ra, rb }: ScreenLine, width: number, px: number): boolean {
  return Math.hypot(xb - xa, yb - ya) - ra - rb > width + 2 * px
}

/** An arrowhead: its tip, and the way it points, a unit vector. */
export interface HeadSpot {
  x: number
  y: number
  ux: number
  uy: number
}

/**
 * A line's arrowhead: its tip where the curve reaches the value's rim,
 * pointing the way the curve runs there. Null for
 * a line too short to hold a head `size` long clear of both nodes.
 */
export function headSpot({ xa, ya, ra, xb, yb, rb }: ScreenLine, size: number): HeadSpot | null {
  const length = Math.hypot(xb - xa, yb - ya)
  if (length - ra - rb < 2 * size) return null
  const [cx, cy] = bentControl(xa, ya, xb, yb)
  const at = (t: number): [number, number] => {
    const u = 1 - t
    return [u * u * xa + 2 * u * t * cx + t * t * xb, u * u * ya + 2 * u * t * cy + t * t * yb]
  }
  // Along the curve the end only comes nearer: halved down to the rim.
  let far = 0
  let near = 1
  for (let i = 0; i < 24; i++) {
    const t = (far + near) / 2
    const [x, y] = at(t)
    if (Math.hypot(xb - x, yb - y) > rb) far = t
    else near = t
  }
  const [x, y] = at(near)
  const tx = (1 - near) * (cx - xa) + near * (xb - cx)
  const ty = (1 - near) * (cy - ya) + near * (yb - cy)
  const run = Math.hypot(tx, ty)
  return { x, y, ux: tx / run, uy: ty / run }
}

const reachX = (b: TurnedBox): number => Math.abs(b.ux) * b.hw + Math.abs(b.uy) * b.hh
const reachY = (b: TurnedBox): number => Math.abs(b.uy) * b.hw + Math.abs(b.ux) * b.hh

/** The edges a screen's marks are read for at most, the longest first: a name asks for a long line, and the cap of names is a fifth of it. */
const NEAR_MOST = 2_000

/** A box of the world, and the shortest line in it worth reading. */
export interface NearLines {
  x0: number
  y0: number
  x1: number
  y1: number
  shortest: number
}

/** The scene's lines as `nearLines` reads them. */
interface LinePlaces {
  source: ArrayLike<number>
  target: ArrayLike<number>
  x: ArrayLike<number>
  y: ArrayLike<number>
}

/** The lines, of those `can` keeps, whose name or arrowhead can stand in `box`: the longest, `most` at most. */
export function nearLines(places: LinePlaces, box: NearLines, can: (e: number) => boolean, most = NEAR_MOST): number[] {
  const { source, target, x, y } = places
  const found: Array<{ e: number; length: number }> = []
  const holds = (px: number, py: number): boolean => px >= box.x0 && px <= box.x1 && py >= box.y0 && py <= box.y1
  for (let e = 0; e < source.length; e++) {
    const a = Number(source[e])
    const b = Number(target[e])
    const spot = { xa: Number(x[a]), ya: Number(y[a]), xb: Number(x[b]), yb: Number(y[b]) }
    const length = Math.hypot(spot.xb - spot.xa, spot.yb - spot.ya)
    if (length < box.shortest || !can(e)) continue
    if (holds(spot.xb, spot.yb)) found.push({ e, length })
    else {
      const [cx, cy] = bentControl(spot.xa, spot.ya, spot.xb, spot.yb)
      if (holds(((spot.xa + spot.xb) / 2 + cx) / 2, ((spot.ya + spot.yb) / 2 + cy) / 2)) found.push({ e, length })
    }
  }
  if (found.length > most) {
    found.sort((p, q) => q.length - p.length || p.e - q.e)
    found.length = most
  }
  return found.map(({ e }) => e)
}

/** Whether two boxes overlap: no side of either keeps them apart. */
function overlap(a: TurnedBox, b: TurnedBox): boolean {
  const dx = b.x - a.x
  const dy = b.y - a.y
  if (Math.abs(dx) >= reachX(a) + reachX(b) || Math.abs(dy) >= reachY(a) + reachY(b)) return false
  const cos = Math.abs(a.ux * b.ux + a.uy * b.uy)
  const sin = Math.abs(a.ux * b.uy - a.uy * b.ux)
  const apart = (one: TurnedBox, two: TurnedBox): boolean =>
    Math.abs(dx * one.ux + dy * one.uy) >= one.hw + cos * two.hw + sin * two.hh || Math.abs(dy * one.ux - dx * one.uy) >= one.hh + sin * two.hw + cos * two.hh
  return !apart(a, b) && !apart(b, a)
}

const CELL = 64

/** Boxes filed by the square of the screen they stand in. */
class Boxes {
  private readonly cells = new Map<number, TurnedBox[]>()

  private *around(b: TurnedBox): Iterable<number> {
    const rx = reachX(b)
    const ry = reachY(b)
    for (let ix = Math.floor((b.x - rx) / CELL); ix <= Math.floor((b.x + rx) / CELL); ix++) {
      for (let iy = Math.floor((b.y - ry) / CELL); iy <= Math.floor((b.y + ry) / CELL); iy++) yield (ix + 32_768) * 65_536 + iy + 32_768
    }
  }

  add(b: TurnedBox): void {
    for (const cell of this.around(b)) {
      const held = this.cells.get(cell)
      if (held === undefined) this.cells.set(cell, [b])
      else held.push(b)
    }
  }

  covers(b: TurnedBox): boolean {
    for (const cell of this.around(b)) if (this.cells.get(cell)?.some((held) => overlap(b, held)) === true) return true
    return false
  }
}

/**
 * Which names show, 1 for each, `names` in the order they are placed: each
 * that covers no box `taken` and no name shown before it, `most` in all.
 */
export function placeNames(names: readonly TurnedBox[], taken: readonly TurnedBox[], most = MOST_LINE_NAMES): Uint8Array {
  const out = new Uint8Array(names.length)
  if (names.length === 0) return out
  const boxes = new Boxes()
  for (const b of taken) boxes.add(b)
  let shown = 0
  names.forEach((name, i) => {
    if (shown >= most || boxes.covers(name)) return
    boxes.add(name)
    out[i] = 1
    shown++
  })
  return out
}
