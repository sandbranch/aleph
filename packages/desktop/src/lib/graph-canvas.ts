// Drawing what is few above the GPU's layer (docs/plans/graph-canvas.md;
// docs/plans/ea14-the-graph-at-a-million.md, EA14c): the labels of the nodes
// the GPU drew, then the node veil, then what the highlight raised, above
// both veils, in its fading colours. The edges, the edge veil and the nodes
// below are graph-gl.ts's. Raised edges draw in world space, with the camera
// as the context's transform and their widths in world units; nodes and
// labels draw in screen space, where a label is set at its screen size. What
// is off screen is not drawn at all.

import {
  LABEL_ASCENT_EM,
  LABEL_GAP_EM,
  LABEL_LINE_EM,
  labelOpacity,
} from './graph-labels.js'
import { edgeDrawn, edgeFade, labelZoomOf, leavingLabels, nodeDrawn, nodeFade } from './graph-fades.js'
import {
  bentControl,
  edgeAlpha,
  GRAPH_BEND,
  FOCUS_WIDTH,
  MATCH_WIDTH,
  NODE_VEIL,
  RING_HOVER_WIDTH,
  RING_WIDTH,
  SEARCH_NODE_ALPHA,
} from './graph-gl.js'
import { layOutLineMarks } from './graph-line-paint.js'
import { mixRgba, type ColorChannels, type GraphPaints } from './graph-paints.js'
import { NO_PAINT, screenMeasures, type GraphCamera, type GraphScene, type GraphViewport } from './graph-scene.js'

export interface PaintTools {
  paints: GraphPaints
  channels: ColorChannels
}

const TAU = Math.PI * 2
const NO_DASH: number[] = []
/**
 * The most labels a frame writes, the most important first (EA14c): placed
 * by room they come nowhere near it at evalspace's size (89 at most on
 * screen, 2026-11-09), and a million nodes on screen still write a few
 * hundred.
 */
export const MOST_LABELS = 400

export function paintOverlay(
  ctx: CanvasRenderingContext2D,
  scene: GraphScene,
  camera: GraphCamera,
  view: GraphViewport,
  tools: PaintTools,
): void {
  const { k, x: tx, y: ty } = camera
  const { width: W, height: H, dpr } = view
  const { paints, channels } = tools
  const m = screenMeasures(k, scene.nodeSize)
  const { s, px, labelScale } = m
  const unit = s / k
  const lineWidth = unit * scene.linkWidth
  const dash = 3 * unit
  const matches = scene.matches
  const searching = matches !== null

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'

  // The visible world rect, for culling.
  const wx0 = -tx / k
  const wy0 = -ty / k
  const wx1 = (W - tx) / k
  const wy1 = (H - ty) / k

  const edgeOnScreen = (e: number): boolean => {
    const a = Number(scene.source[e])
    const b = Number(scene.target[e])
    const xa = Number(scene.x[a])
    const ya = Number(scene.y[a])
    const xb = Number(scene.x[b])
    const yb = Number(scene.y[b])
    // A bent line passes a share of its length off its chord.
    const pad = lineWidth + GRAPH_BEND * Math.hypot(xb - xa, yb - ya)
    return !(
      Math.max(xa, xb) < wx0 - pad ||
      Math.min(xa, xb) > wx1 + pad ||
      Math.max(ya, yb) < wy0 - pad ||
      Math.min(ya, yb) > wy1 + pad
    )
  }
  const strokeEdge = (e: number): void => {
    const from = Number(scene.source[e])
    const to = Number(scene.target[e])
    // Bent as the GPU draws it below (`GRAPH_BEND`): the quadratic curve
    // its parabola is.
    const x0 = Number(scene.x[from])
    const y0 = Number(scene.y[from])
    const x1 = Number(scene.x[to])
    const y1 = Number(scene.y[to])
    const [cx, cy] = bentControl(x0, y0, x1, y1)
    ctx.moveTo(x0, y0)
    ctx.quadraticCurveTo(cx, cy, x1, y1)
  }
  const worldSpace = (): void => {
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty)
  }
  const screenSpace = (): void => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  // 1. The labels of the nodes below.
  // A node a switch shows or hides fades, and its label with it (`scene.fades`).
  const nodeAlpha = (i: number): number => (searching && !matches.has(i) ? SEARCH_NODE_ALPHA : 1) * nodeFade(scene, i)
  const isMarked = (i: number): boolean => (searching && matches.has(i)) || scene.focusedNode === i
  const markWidth = (i: number): number => (searching && matches.has(i) ? MATCH_WIDTH : FOCUS_WIDTH) * s
  const labelAlphaOf = (i: number): number => labelOpacity(k, labelZoomOf(scene, i), scene.fadeZoom)
  const onScreen = (i: number, sx: number, sy: number, sr: number, labelAlpha: number): boolean => {
    const halfW = Math.max(sr, (Number(scene.width[i]) * labelScale) / 2)
    const bottom = sy + sr + (labelAlpha > 0 ? (LABEL_GAP_EM + (scene.lines[i]?.length ?? 0) * LABEL_LINE_EM) * px : 0)
    return !(sx + halfW < 0 || sx - halfW > W || sy - sr > H || bottom < 0)
  }
  const circle = (i: number): void => {
    const sx = Number(scene.x[i]) * k + tx
    const sy = Number(scene.y[i]) * k + ty
    const sr = Number(scene.r[i]) * s
    ctx.moveTo(sx + sr, sy)
    ctx.arc(sx, sy, sr, 0, TAU)
  }
  const label = (i: number, color: string, alpha: number): void => {
    const bold = scene.tag[i] !== 0 || isMarked(i)
    ctx.font = `${bold ? paints.semibold : 'normal'} ${px}px ${paints.family}`
    ctx.fillStyle = color
    ctx.globalAlpha = alpha
    const sx = Number(scene.x[i]) * k + tx
    const top = Number(scene.y[i]) * k + ty + Number(scene.r[i]) * s + (LABEL_GAP_EM + LABEL_ASCENT_EM) * px
    const lines = scene.lines[i] ?? []
    // A busy node's count, its last line, in the muted ink and the regular weight.
    const counted = Number(scene.more[i]) > 0 ? lines.length - 1 : lines.length
    let li = 0
    for (const line of lines) {
      if (li === counted) {
        ctx.font = `normal ${px}px ${paints.family}`
        ctx.fillStyle = paints.inkMuted
      }
      ctx.fillText(line, sx, top + li * LABEL_LINE_EM * px)
      li++
    }
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  const shown: number[] = []
  const consider = (i: number): void => {
    if (scene.raisedNodes.has(i)) return
    const labelAlpha = labelAlphaOf(i)
    if (labelAlpha <= 0) return
    const sx = Number(scene.x[i]) * k + tx
    const sy = Number(scene.y[i]) * k + ty
    const sr = Number(scene.r[i]) * s
    if (onScreen(i, sx, sy, sr, labelAlpha)) shown.push(i)
  }
  for (let i = 0; i < scene.count; i++) if (scene.hidden[i] === 0) consider(i)
  for (const i of leavingLabels(scene)) consider(i)
  if (shown.length > MOST_LABELS) {
    shown.sort((a, b) => Number(scene.rank[a]) - Number(scene.rank[b]))
    shown.length = MOST_LABELS
  }
  // What the lines on screen say, zoomed in, under the labels and the veil.
  const marks = layOutLineMarks(scene, camera, view)
  marks?.paint(ctx, false, paints, channels)
  ctx.textAlign = 'center'
  for (const i of shown) label(i, isMarked(i) ? paints.accent : paints.inkMuted, nodeAlpha(i) * labelAlphaOf(i))

  // 2. The node veil.
  if (scene.dim > 0) {
    ctx.fillStyle = paints.surface
    ctx.globalAlpha = NODE_VEIL * scene.dim
    ctx.fillRect(0, 0, W, H)
  }

  // 3. What rose: its edges, then its nodes and their labels, each in the
  // colour its fade has reached.
  if (scene.raisedEdges.size > 0) {
    worldSpace()
    for (const [e, state] of scene.raisedEdges) {
      if (!edgeDrawn(scene, e) || !edgeOnScreen(e)) continue
      const t = state.t
      const { palette } = scene
      const rest = Number(scene.stroke[e])
      if (rest !== NO_PAINT) {
        ctx.strokeStyle = mixRgba(channels.of(palette[rest] ?? ''), channels.of(palette[Number(scene.strokeHi[e])] ?? ''), t)
      } else {
        const a = Number(scene.source[e])
        const b = Number(scene.target[e])
        const g = ctx.createLinearGradient(Number(scene.x[a]), Number(scene.y[a]), Number(scene.x[b]), Number(scene.y[b]))
        g.addColorStop(0, mixRgba(channels.of(palette[Number(scene.stopA[e])] ?? ''), channels.of(palette[Number(scene.stopAHi[e])] ?? ''), t))
        g.addColorStop(1, mixRgba(channels.of(palette[Number(scene.stopB[e])] ?? ''), channels.of(palette[Number(scene.stopBHi[e])] ?? ''), t))
        ctx.strokeStyle = g
      }
      ctx.lineWidth = lineWidth * (1 + t)
      ctx.globalAlpha = edgeAlpha(scene, e, state.lit) * edgeFade(scene, e)
      ctx.setLineDash(scene.dashed[e] !== 0 ? [dash, dash] : NO_DASH)
      ctx.beginPath()
      strokeEdge(e)
      ctx.stroke()
    }
    ctx.setLineDash(NO_DASH)
    screenSpace()
    marks?.paint(ctx, true, paints, channels)
  }
  if (scene.raisedNodes.size > 0) {
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    for (const [i, state] of scene.raisedNodes) {
      if (!nodeDrawn(scene, i)) continue
      const sx = Number(scene.x[i]) * k + tx
      const sy = Number(scene.y[i]) * k + ty
      const sr = Number(scene.r[i]) * s
      const labelAlpha = labelAlphaOf(i)
      if (!onScreen(i, sx, sy, sr, labelAlpha)) continue
      const t = state.t
      const alpha = nodeAlpha(i)
      const marked = isMarked(i)
      const fill = scene.palette[Number(scene.fill[i])] ?? ''
      const fillHi = scene.palette[Number(scene.fillHi[i])] ?? ''
      ctx.globalAlpha = alpha
      ctx.beginPath()
      circle(i)
      if (scene.tag[i] !== 0) {
        // A marked ring rests in the accent, and lights in the tint.
        const rest = marked ? paints.accent : fill
        ctx.strokeStyle = mixRgba(channels.of(rest), channels.of(fillHi), t)
        ctx.lineWidth = marked ? markWidth(i) : (scene.hoveredNode === i ? RING_HOVER_WIDTH : RING_WIDTH) * s
        ctx.stroke()
      } else {
        ctx.fillStyle = mixRgba(channels.of(fill), channels.of(fillHi), t)
        ctx.fill()
        if (marked) {
          ctx.strokeStyle = paints.accent
          ctx.lineWidth = markWidth(i)
          ctx.stroke()
        }
      }
      if (labelAlpha > 0) {
        label(
          i,
          marked ? paints.accent : mixRgba(channels.of(paints.inkMuted), channels.of(fillHi), t),
          alpha * labelAlpha,
        )
      }
    }
  }
  ctx.globalAlpha = 1
}
