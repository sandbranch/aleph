import { describe, expect, it } from 'vitest'
import { advanceSwitched, startFades } from './graph-fades.js'
import { MOST_LABELS, paintOverlay, type PaintTools } from './graph-canvas.js'
import { NODE_VEIL, SEARCH_EDGE_ALPHA } from './graph-gl.js'
import { LABEL_ASCENT_EM, LABEL_GAP_EM, nodeScreenScale } from './graph-labels.js'
import { ColorChannels, type GraphPaints } from './graph-paints.js'
import { createScene, paintId, type GraphScene } from './graph-scene.js'
import { paintIds } from '../../test-support/scene-paints.js'
import { present } from '@aleph/shared'

// A context that records what is drawn: each path as the paint it goes
// down with and the calls that shape it.
interface Call {
  op: string
  args: unknown[]
}
class Recorder {
  calls: Call[] = []
  fillStyle: unknown = ''
  strokeStyle: unknown = ''
  lineWidth = 1
  globalAlpha = 1
  font = ''
  textAlign = ''
  textBaseline = ''
  lineCap = ''
  lineJoin = ''
  private record(op: string, ...args: unknown[]) {
    this.calls.push({ op, args })
  }
  setTransform(...a: unknown[]) { this.record('setTransform', ...a) }
  clearRect(...a: unknown[]) { this.record('clearRect', ...a) }
  setLineDash(a: number[]) { this.record('setLineDash', [...a]) }
  beginPath() { this.record('beginPath') }
  moveTo(x: number, y: number) { this.record('moveTo', x, y) }
  lineTo(x: number, y: number) { this.record('lineTo', x, y) }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) { this.record('quadraticCurveTo', cx, cy, x, y) }
  arc(...a: unknown[]) { this.record('arc', ...a) }
  stroke() { this.record('stroke', this.strokeStyle, this.lineWidth, this.globalAlpha) }
  fill() { this.record('fill', this.fillStyle, this.globalAlpha) }
  fillRect(...a: unknown[]) { this.record('fillRect', this.fillStyle, this.globalAlpha, ...a) }
  fillText(text: string, x: number, y: number) { this.record('fillText', text, x, y, this.fillStyle, this.globalAlpha, this.font) }
  strokeText(text: string, x: number, y: number) { this.record('strokeText', text, x, y, this.strokeStyle, this.globalAlpha) }
  createLinearGradient(...a: unknown[]) {
    this.record('createLinearGradient', ...a)
    const stops: Array<[number, string]> = []
    const g = { stops, addColorStop: (o: number, c: string) => { stops.push([o, c]) } }
    return g as unknown as CanvasGradient
  }
}

const PAINTS: GraphPaints = {
  surface: 'rgb(255, 255, 255)',
  inkMuted: 'rgb(100, 100, 100)',
  inkFaint: 'rgb(150, 150, 150)',
  inkGhost: 'rgb(200, 200, 200)',
  ruleStrong: 'rgb(220, 220, 220)',
  accent: 'rgb(0, 0, 255)',
  tints: new Map(),
  inks: new Map([['rgb(0, 0, 200)', 'rgb(0, 0, 120)']]),
  family: 'sans-serif',
  semibold: '600',
  motionQuick: 120,
  motionBase: 180,
  motionSlow: 280,
  ease: [0.16, 0.84, 0.28, 1],
}

function tools(): PaintTools {
  return { paints: PAINTS, channels: new ColorChannels() }
}

const GREY = 'rgb(100, 100, 100)'
const BLUE = 'rgb(0, 0, 200)'
const VIEW = { width: 400, height: 300, dpr: 1 }
const CAMERA = { k: 1, x: 0, y: 0 }
// A node body's scale on screen at zoom 1 (the semantic zoom).
const S = nodeScreenScale(1)

// Four nodes and four edges. Nodes 0-2 on screen, node 3 far off it.
// Edges: 0-1 grey, 1-2 grey, 0-2 a gradient, 2-3 dashed and off screen at one end.
function scene(): GraphScene {
  const s = createScene(4, 4, 0.6)
  s.x.set([50, 150, 250, 5000])
  s.y.set([100, 100, 100, 5000])
  s.r.set([6, 6, 6, 6])
  s.lines = [['Zero'], ['One', 'more'], ['Two'], ['Three']]
  s.width.set([30, 40, 30, 36])
  s.labelZoom.set([0, 0, Infinity, 0])
  s.fill = paintIds(s, ['rgb(1, 1, 1)', 'rgb(1, 1, 1)', 'rgb(2, 2, 2)', 'rgb(1, 1, 1)'])
  s.fillHi = paintIds(s, ['rgb(9, 9, 9)', 'rgb(9, 9, 9)', 'rgb(9, 9, 9)', 'rgb(9, 9, 9)'])
  s.source.set([0, 1, 0, 2])
  s.target.set([1, 2, 2, 3])
  s.dashed.set([0, 0, 0, 1])
  s.stroke = paintIds(s, [GREY, GREY, null, GREY])
  s.strokeHi = paintIds(s, [BLUE, BLUE, null, BLUE])
  s.stopA[2] = paintId(s, 'rgb(255, 0, 0)')
  s.stopB[2] = paintId(s, 'rgb(0, 128, 0)')
  s.stopAHi[2] = paintId(s, 'rgb(255, 0, 0)')
  s.stopBHi[2] = paintId(s, 'rgb(0, 255, 0)')
  return s
}

const ops = (r: Recorder, op: string) => r.calls.filter(c => c.op === op)
const paint = (r: Recorder, s: GraphScene, camera = CAMERA) =>
  paintOverlay(r as unknown as CanvasRenderingContext2D, s, camera, VIEW, tools())

describe('paintOverlay', () => {
  it('draws the label, the raised node and the raised edge a switch hid at their fade, until it ends', () => {
    const s = scene()
    s.raisedNodes.set(1, { lit: true, t: 1 })
    s.raisedEdges.set(0, { lit: true, t: 1 })
    const was = s.hidden.slice()
    const wasEdge = s.edgeHidden.slice()
    s.hidden.set([1, 1, 0, 0])
    s.edgeHidden[0] = 1
    startFades(s, was, wasEdge, { arrive: 180, leave: 120 })
    s.labelZoom.fill(Infinity)
    advanceSwitched(s.fades, 0, t => t)
    advanceSwitched(s.fades, 60, t => t)
    const mid = new Recorder()
    paint(mid, s)
    expect(ops(mid, 'fillText').map(c => [c.args[0], c.args[4]])).toEqual([['Zero', 0.5], ['One', 0.5], ['more', 0.5]])
    expect(ops(mid, 'fill').map(c => c.args[1])).toEqual([0.5])
    expect(ops(mid, 'stroke').map(c => c.args[2])).toEqual([0.5])
    advanceSwitched(s.fades, 120, t => t)
    const gone = new Recorder()
    paint(gone, s)
    expect(['fillText', 'fill', 'stroke'].flatMap(op => ops(gone, op))).toEqual([])
  })

  it('leaves the edges and the nodes at rest to the GPU', () => {
    const r = new Recorder()
    paint(r, scene())
    expect(ops(r, 'stroke')).toHaveLength(0)
    expect(ops(r, 'fill')).toHaveLength(0)
    expect(ops(r, 'arc')).toHaveLength(0)
  })

  it('draws no veil at rest, and the node veil at its weight under a dim, over the labels', () => {
    const r = new Recorder()
    paint(r, scene())
    expect(ops(r, 'fillRect')).toHaveLength(0)
    const s = scene()
    s.dim = 0.5
    const r2 = new Recorder()
    paint(r2, s)
    const veils = ops(r2, 'fillRect')
    expect(veils).toHaveLength(1)
    expect(present(veils[0]).args[1]).toBeCloseTo(NODE_VEIL * 0.5)
    expect(r2.calls.findIndex(c => c.op === 'fillText')).toBeLessThan(r2.calls.indexOf(present(veils[0])))
  })

  it('writes a label with room, line by line, and none without', () => {
    const r = new Recorder()
    paint(r, scene())
    const texts = ops(r, 'fillText')
    expect(texts.map(c => c.args[0])).toEqual(['Zero', 'One', 'more'])
    // Under the disc: the gap and the ascent, then a line apart.
    const px = 11 // labelScreenPx(1)
    const one = present(texts[1])
    const more = present(texts[2])
    expect(one.args[1]).toBe(150)
    expect(one.args[2]).toBeCloseTo(100 + 6 * S + (LABEL_GAP_EM + LABEL_ASCENT_EM) * px)
    expect((more.args[2] as number) - (one.args[2] as number)).toBeCloseTo(1.2 * px)
    expect(one.args[3]).toBe(PAINTS.inkMuted)
    expect(one.args[5]).toBe(`normal ${px}px sans-serif`)
  })

  it('leaves the label of a hidden node and of one off screen out', () => {
    const s = scene()
    s.hidden[1] = 1
    s.labelZoom[2] = 0
    const r = new Recorder()
    paint(r, s)
    // Node 3 has room too, but stands far off screen.
    expect(ops(r, 'fillText').map(c => c.args[0])).toEqual(['Zero', 'Two'])
  })

  it("dims the labels a search does not match, and writes a match's in the accent, bold", () => {
    const s = scene()
    s.matches = new Set([1])
    const r = new Recorder()
    paint(r, s)
    const texts = ops(r, 'fillText')
    const zero = present(texts.find(c => c.args[0] === 'Zero'))
    expect(zero.args[4]).toBeCloseTo(0.18)
    const one = present(texts.find(c => c.args[0] === 'One'))
    expect(one.args[3]).toBe(PAINTS.accent)
    expect(one.args[4]).toBe(1)
    expect(one.args[5]).toBe('600 11px sans-serif')
  })

  it('draws what rose above the veil, in its fading colour', () => {
    const s = scene()
    s.dim = 1
    s.raisedNodes.set(0, { lit: true, t: 0.5 })
    s.raisedEdges.set(0, { lit: true, t: 0.5 })
    const r = new Recorder()
    paint(r, s)
    const veil = present(ops(r, 'fillRect')[0])
    const after = r.calls.slice(r.calls.indexOf(veil))
    // The raised edge: halfway from grey to blue, and halfway to twice the
    // width (the edge width at zoom 1 is the body scale).
    const edge = present(after.find(c => c.op === 'stroke'))
    expect(edge.args[0]).toBe('rgba(50, 50, 150, 1)')
    expect(edge.args[1]).toBeCloseTo(S * 1.5)
    // The raised disc: halfway between its rest and lit fills.
    const disc = present(after.find(c => c.op === 'fill'))
    expect(disc.args[0]).toBe('rgba(5, 5, 5, 1)')
    // Its label fades from the muted ink toward the lit colour.
    const text = present(after.find(c => c.op === 'fillText'))
    expect(text.args[0]).toBe('Zero')
    expect(text.args[3]).toBe('rgba(55, 55, 55, 1)')
    // And it was not written under the veil as well.
    expect(ops(r, 'fillText').filter(c => c.args[0] === 'Zero')).toHaveLength(1)
  })

  it('draws a raised tag as a ring, thicker under the pointer', () => {
    const s = scene()
    s.tag[2] = 1
    s.hoveredNode = 2
    s.dim = 1
    s.raisedNodes.set(2, { lit: true, t: 0 })
    const r = new Recorder()
    paint(r, s)
    // At rest in the fade: its own colour, as the fade writes it.
    const ring = present(ops(r, 'stroke').find(c => c.args[0] === 'rgba(2, 2, 2, 1)'))
    expect(ring).toBeDefined()
    expect(ring.args[1]).toBeCloseTo(3 * S)
    expect(ops(r, 'fill')).toHaveLength(0)
  })

  it('writes the most important labels alone past the most a frame writes', () => {
    const n = MOST_LABELS + 30
    const s = createScene(n, 0, 0.6)
    for (let i = 0; i < n; i++) {
      s.x[i] = (i % 40) * 10
      s.y[i] = Math.floor(i / 40) * 25
      s.r[i] = 1
      s.lines[i] = [`n${i}`]
      s.width[i] = 10
      s.labelZoom[i] = 0
      s.fill[i] = paintId(s, 'rgb(1, 1, 1)')
      s.fillHi[i] = paintId(s, 'rgb(9, 9, 9)')
      // The last nodes are the most important.
      s.rank[i] = n - 1 - i
    }
    const r = new Recorder()
    paint(r, s)
    const texts = ops(r, 'fillText').map(c => c.args[0])
    expect(texts).toHaveLength(MOST_LABELS)
    expect(texts).toContain(`n${n - 1}`)
    expect(texts).not.toContain('n0')
  })
})

// docs/plans/graph-line-names.md: a lifted line whose fields are read ends in
// an arrowhead at the value's rim and carries its name.
describe('what a line says', () => {
  /** Two nodes of their own radii, the line between them lifted from `lit` and marked. */
  function pair(lit: number, rb = 6): GraphScene {
    const s = createScene(2, 1, 0.6)
    s.x.set([50, 330])
    s.y.set([60, 200])
    s.r.set([6, rb])
    s.lines = [['Job'], ['Client']]
    s.fill = paintIds(s, [GREY, GREY])
    s.fillHi = paintIds(s, [BLUE, BLUE])
    s.source.set([0])
    s.target.set([1])
    s.stroke = paintIds(s, [GREY])
    s.strokeHi = paintIds(s, [BLUE])
    s.raisedEdges.set(0, { lit: true, t: 1 })
    s.litNode = lit
    s.lineMarks.set(0, { own: 'company', ownWidth: 50, other: 'Jobs', otherWidth: 25, room: false, head: 1, name: 1 })
    return s
  }
  const triangle = (r: Recorder) => {
    const at = r.calls.findIndex((c, i) => c.op === 'moveTo' && r.calls[i + 1]?.op === 'lineTo')
    return r.calls.slice(at, at + 3).map(c => c.args as [number, number])
  }

  it.each([
    [6, 1],
    [6, 8],
    [40, 1],
    [40, 2.5],
    [2, 0.7],
  ])('puts the head’s tip on the rim of a value of radius %d at zoom %d', (rb, k) => {
    const r = new Recorder()
    const camera = { k, x: 200 - 190 * k, y: 150 - 130 * k }
    paint(r, pair(0, rb), camera)
    const [tip, left, right] = triangle(r) as [[number, number], [number, number], [number, number]]
    const value: [number, number] = [330 * k + camera.x, 200 * k + camera.y]
    const away = ([x, y]: [number, number]) => Math.hypot(x - value[0], y - value[1])
    expect(away(tip)).toBeCloseTo(rb * nodeScreenScale(k), 2)
    // It points at the value: its two back corners stand further off, alike either side.
    expect(away(left)).toBeGreaterThan(away(tip) + 3)
    expect(away(right)).toBeGreaterThan(away(tip) + 3)
  })

  it('reads by the lit end, on a halo, in the lit colour’s ink', () => {
    const from = new Recorder()
    paint(from, pair(0))
    expect(ops(from, 'strokeText').map(c => [c.args[0], c.args[3]])).toEqual([['company', PAINTS.surface]])
    expect(ops(from, 'fillText').find(c => c.args[0] === 'company')?.args[3]).toBe('rgba(0, 0, 120, 1)')
    const to = new Recorder()
    paint(to, pair(1))
    expect(ops(to, 'strokeText').map(c => c.args[0])).toEqual(['Jobs'])
  })

  it('leaves out a name too long for its line, and keeps the head', () => {
    const s = pair(0)
    const mark = present(s.lineMarks.get(0))
    mark.ownWidth = 400
    mark.name = 0
    const r = new Recorder()
    paint(r, s)
    expect(mark.room).toBe(false)
    expect(ops(r, 'strokeText')).toEqual([])
    expect(triangle(r)).toHaveLength(3)
  })

  it('at rest says it from the zoom that shows labels, in their muted ink, under the veil, and in a search dims with its line', () => {
    const at = (k: number, change: (s: GraphScene) => void = () => undefined) => {
      const s = pair(0)
      s.raisedEdges.clear()
      change(s)
      const r = new Recorder()
      paint(r, s, { k, x: 0, y: 0 })
      return r
    }
    expect(ops(at(0.6), 'strokeText')).toEqual([])
    const shown = at(1, (s) => { s.dim = 0.5 })
    const name = present(ops(shown, 'fillText').find(c => c.args[0] === 'company'))
    expect(name.args.slice(3, 5)).toEqual(['rgba(100, 100, 100, 1)', 1])
    expect(shown.calls.indexOf(name)).toBeLessThan(shown.calls.findIndex(c => c.op === 'fillRect'))
    const searching = at(1, (s) => { s.matches = new Set([1]) })
    expect(ops(searching, 'fillText').find(c => c.args[0] === 'company')?.args[4]).toBe(SEARCH_EDGE_ALPHA)
  })

  it('covers no node’s label: the name waits for room', () => {
    const s = pair(0)
    s.count = 2
    // The value's label, moved over the line's middle.
    s.x[1] = 330
    s.labelZoom.set([0, 0])
    s.width.set([20, 500])
    const r = new Recorder()
    paint(r, s, { k: 1, x: 0, y: 0 })
    const clear = present(s.lineMarks.get(0)).room
    s.y.set([60, 80])
    paint(new Recorder(), s, { k: 1, x: 0, y: 0 })
    expect([clear, present(s.lineMarks.get(0)).room]).toEqual([true, false])
  })

  it('says nothing of a line hidden, or one not read', () => {
    const hidden = pair(0)
    hidden.edgeHidden[0] = 1
    const unread = pair(0)
    unread.lineMarks.clear()
    for (const s of [hidden, unread]) {
      const r = new Recorder()
      paint(r, s)
      expect(ops(r, 'strokeText')).toEqual([])
      expect(ops(r, 'lineTo')).toEqual([])
    }
  })
})
