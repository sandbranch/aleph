// The arrowheads and the names of the Graph's lines, drawn on the canvas
// above the GPU's layer (docs/plans/graph-line-names.md): for each line whose
// fields are read (`scene.lineMarks`), a head at the value's rim and its name
// on a halo of the canvas’s colour. A lifted line's take its lit colour, the
// name its ink, by the line’s own fade, above the veils; the others, zoomed
// in, show as the node labels do, in their muted ink, under the veil.

import { edgeDrawn, edgeFade } from './graph-fades.js'
import { edgeAlpha, RING_WIDTH } from './graph-gl.js'
import { LABEL_GAP_EM, LABEL_LINE_EM, labelOpacity } from './graph-labels.js'
import { hasRoom, headSpot, levelBox, nameSpot, placeNames, type ScreenLine, type TurnedBox } from './graph-line-names.js'
import { mixRgba, type ColorChannels, type GraphPaints } from './graph-paints.js'
import { NO_PAINT, screenMeasures, type GraphCamera, type GraphScene, type GraphViewport, type LineMark, type ScreenMeasures } from './graph-scene.js'

/** The halo's width around a name, in ems. */
const HALO_EM = 0.3
/** Past this many nodes on screen their discs are left out of the names' room: lines that dense hold no name. */
const DISCS_MOST = 5_000

/** A line with something to say on this frame. */
interface MarkedLine extends ScreenLine {
  e: number
  mark: LineMark
  raised: boolean
  /** The opacity of its head and its name, the line's own aside. */
  alpha: number
}

interface Frame {
  scene: GraphScene
  camera: GraphCamera
  view: GraphViewport
  m: ScreenMeasures
}

/** The words a line shows: from the lit node at its value's end, the names that end gives its fields. */
function wordsOf(scene: GraphScene, e: number, mark: LineMark): { words: string; width: number } {
  const fromValue = scene.raisedEdges.has(e) && scene.litNode === scene.target[e]
  return fromValue ? { words: mark.other, width: mark.otherWidth } : { words: mark.own, width: mark.ownWidth }
}

/** A node's radius on screen, half its ring's width with it. */
function rimOf({ scene, m }: Frame, i: number): number {
  return Number(scene.r[i]) * m.s + (scene.tag[i] !== 0 ? (RING_WIDTH * m.s) / 2 : 0)
}

/** The marked lines that show, the lifted first, then the longest. */
function markedLines(frame: Frame): MarkedLine[] {
  const { scene, camera, view } = frame
  const rest = labelOpacity(camera.k, 0, scene.fadeZoom)
  const out: Array<MarkedLine & { length: number }> = []
  for (const [e, mark] of scene.lineMarks) {
    const state = scene.raisedEdges.get(e)
    // On its way in or out with its line.
    const alpha = Math.max(rest, state?.t ?? 0) * edgeFade(scene, e)
    if (!edgeDrawn(scene, e) || alpha === 0) continue
    const a = Number(scene.source[e])
    const b = Number(scene.target[e])
    const xa = Number(scene.x[a]) * camera.k + camera.x
    const ya = Number(scene.y[a]) * camera.k + camera.y
    const xb = Number(scene.x[b]) * camera.k + camera.x
    const yb = Number(scene.y[b]) * camera.k + camera.y
    const length = Math.hypot(xb - xa, yb - ya)
    // A bent line passes a share of its length off its chord.
    if (Math.max(xa, xb) < -length || Math.min(xa, xb) > view.width + length || Math.max(ya, yb) < -length || Math.min(ya, yb) > view.height + length) continue
    out.push({ e, mark, xa, ya, xb, yb, ra: rimOf(frame, a), rb: rimOf(frame, b), raised: state !== undefined, alpha, length })
  }
  return out.sort((p, q) => Number(q.raised) - Number(p.raised) || q.length - p.length || p.e - q.e)
}

/** What a name keeps clear of: the nodes on screen and the labels they show. */
function takenRoom({ scene, camera, view, m }: Frame): TurnedBox[] {
  const labels: TurnedBox[] = []
  const discs: TurnedBox[] = []
  for (let i = 0; i < scene.count; i++) {
    if (scene.hidden[i] !== 0) continue
    const x = Number(scene.x[i]) * camera.k + camera.x
    const y = Number(scene.y[i]) * camera.k + camera.y
    const r = Number(scene.r[i]) * m.s
    const hw = (Number(scene.width[i]) * m.labelScale) / 2
    const height = (scene.lines[i]?.length ?? 0) * LABEL_LINE_EM * m.px
    const top = y + r + LABEL_GAP_EM * m.px
    if (x + Math.max(r, hw) < 0 || x - Math.max(r, hw) > view.width || y - r > view.height || top + height < 0) continue
    if (discs.length < DISCS_MOST) discs.push(levelBox(x, y, r, r))
    if (labelOpacity(camera.k, Number(scene.labelZoom[i]), scene.fadeZoom) > 0) labels.push(levelBox(x, top + height / 2, hw, height / 2))
  }
  return discs.length < DISCS_MOST ? labels.concat(discs) : labels
}

/**
 * Says which marked lines have room for their name on this frame
 * (`LineMark.room`): their fades follow (`graph-view/line-marks.ts`).
 */
function giveRoom(frame: Frame, lines: readonly MarkedLine[]): void {
  const { scene, view, m } = frame
  const asked: MarkedLine[] = []
  const boxes: TurnedBox[] = []
  for (const line of lines) {
    line.mark.room = false
    const { words, width: at } = wordsOf(scene, line.e, line.mark)
    const width = at * m.labelScale
    const spot = nameSpot(line)
    if (words === '' || !hasRoom(line, width, m.px)) continue
    if (spot.x < 0 || spot.x > view.width || spot.y < 0 || spot.y > view.height) continue
    asked.push(line)
    boxes.push({ x: spot.x, y: spot.y, ux: spot.ux, uy: spot.uy, hw: width / 2 + HALO_EM * m.px, hh: (LABEL_LINE_EM * m.px) / 2 })
  }
  if (asked.length === 0) return
  const shown = placeNames(boxes, takenRoom(frame))
  asked.forEach(({ mark }, i) => {
    mark.room = shown[i] !== 0
  })
}

/** An arrowhead's length on screen: with the label's size and the line's weight. */
function headSize(m: ScreenMeasures, linkWidth: number): number {
  return 0.45 * m.px + 2.5 * m.s * linkWidth
}

/** The marks of one frame, laid out once and painted in two goes, either side of the node veil. */
export interface LineMarksFrame {
  paint: (ctx: CanvasRenderingContext2D, raised: boolean, paints: GraphPaints, channels: ColorChannels) => void
}

/** What the lines say on this frame, null when none has anything to. */
export function layOutLineMarks(scene: GraphScene, camera: GraphCamera, view: GraphViewport): LineMarksFrame | null {
  if (scene.lineMarks.size === 0) return null
  const frame: Frame = { scene, camera, view, m: screenMeasures(camera.k, scene.nodeSize) }
  const lines = markedLines(frame)
  giveRoom(frame, lines)
  return {
    paint: (ctx, raised, paints, channels) => {
      for (const line of lines) if (line.raised === raised) paintHead(ctx, frame, line, channels)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.font = `normal ${frame.m.px}px ${paints.family}`
      for (const line of lines) if (line.raised === raised && line.mark.name > 0) paintName(ctx, frame, line, paints, channels)
      ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0)
      ctx.lineJoin = 'miter'
      ctx.textBaseline = 'alphabetic'
      ctx.globalAlpha = 1
    },
  }
}

/** The line's colour where it meets the value, at rest and lit. */
function endColours(scene: GraphScene, e: number): { rest: string; lit: string } {
  const solid = scene.stroke[e] !== NO_PAINT
  return {
    rest: scene.palette[Number(solid ? scene.stroke[e] : scene.stopB[e])] ?? '',
    lit: scene.palette[Number(solid ? scene.strokeHi[e] : scene.stopBHi[e])] ?? '',
  }
}

function paintHead(ctx: CanvasRenderingContext2D, frame: Frame, line: MarkedLine, channels: ColorChannels): void {
  const { scene, m } = frame
  const size = headSize(m, scene.linkWidth)
  const spot = headSpot(line, size)
  if (spot === null) return
  const state = scene.raisedEdges.get(line.e)
  const { rest, lit } = endColours(scene, line.e)
  const half = size * 0.42
  const { x, y, ux, uy } = spot
  ctx.globalAlpha = edgeAlpha(scene, line.e, state?.lit ?? false) * line.alpha * line.mark.head
  ctx.fillStyle = mixRgba(channels.of(rest), channels.of(lit), state?.t ?? 0)
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - ux * size - uy * half, y - uy * size + ux * half)
  ctx.lineTo(x - ux * size + uy * half, y - uy * size - ux * half)
  ctx.fill()
}

function paintName(ctx: CanvasRenderingContext2D, { scene, view, m }: Frame, line: MarkedLine, paints: GraphPaints, channels: ColorChannels): void {
  const state = scene.raisedEdges.get(line.e)
  const { x, y, ux, uy } = nameSpot(line)
  const { words } = wordsOf(scene, line.e, line.mark)
  const { dpr } = view
  ctx.setTransform(dpr * ux, dpr * uy, -dpr * uy, dpr * ux, dpr * x, dpr * y)
  ctx.globalAlpha = edgeAlpha(scene, line.e, state?.lit ?? false) * line.alpha * line.mark.name
  ctx.strokeStyle = paints.surface
  ctx.lineWidth = 2 * HALO_EM * m.px
  ctx.strokeText(words, 0, 0)
  const { lit } = endColours(scene, line.e)
  ctx.fillStyle = mixRgba(channels.of(paints.inkMuted), channels.of(paints.inks.get(lit) ?? lit), state?.t ?? 0)
  ctx.fillText(words, 0, 0)
}

/** What a line says on this frame, for a probe: its words while they have room, and its head's opacity; null for a line that says nothing. */
export function lineSays(scene: GraphScene, camera: GraphCamera, e: number): { name: string | null; opacity: number; head: number } | null {
  const mark = scene.lineMarks.get(e)
  if (mark === undefined || scene.edgeHidden[e] !== 0) return null
  const shown = Math.max(labelOpacity(camera.k, 0, scene.fadeZoom), scene.raisedEdges.get(e)?.t ?? 0)
  if (shown === 0) return null
  return { name: mark.room ? wordsOf(scene, e, mark).words : null, opacity: shown * mark.name, head: shown * mark.head }
}
