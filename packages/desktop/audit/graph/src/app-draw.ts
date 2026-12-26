// EA14c, part 6: the app's own drawing measured (src/lib/graph-gl.ts and the
// overlay above it, graph-canvas.ts), on a graph laid out by cosmos.gl. Each
// frame is timed from the draw to the GPU's finish, while the camera moves
// about the fitted view, twice in and eight times in; then the camera stops
// and the frames until the picture is whole are counted. Pictures of each
// view go to shots/.
import { GraphLayer } from '../../../src/lib/graph-gl.js'
import { paintOverlay } from '../../../src/lib/graph-canvas.js'
import { ColorChannels, type GraphPaints } from '../../../src/lib/graph-paints.js'
import { NO_PAINT, createScene, paintId, type GraphCamera } from '../../../src/lib/graph-scene.js'
import { linkBudget } from '../../../src/lib/graph-lod.js'
import { DPR, H, W, cameraPath, fit, frame, log, png, positionsFor, radius, result, stats, type Graph } from './common.js'

const FRAMES = 120

const TINTS = [
  [214, 92, 77], [77, 153, 219], [92, 178, 107], [217, 166, 64],
  [158, 107, 204], [51, 178, 178], [217, 115, 166], [140, 140, 77],
]
const css = (c: number[], a = 1) => `rgba(${String(c[0])}, ${String(c[1])}, ${String(c[2])}, ${a})`

export const PAINTS: GraphPaints = {
  surface: 'rgb(250, 250, 248)',
  inkMuted: 'rgba(40, 40, 40, 0.7)',
  inkFaint: 'rgba(40, 40, 40, 0.45)',
  inkGhost: 'rgba(40, 40, 40, 0.25)',
  ruleStrong: 'rgba(40, 40, 40, 0.22)',
  accent: 'rgb(60, 110, 230)',
  tints: new Map(),
  inks: new Map(),
  family: 'system-ui',
  semibold: '600',
  motionQuick: 120,
  motionBase: 200,
  motionSlow: 300,
  ease: [0.16, 0.84, 0.28, 1],
}

export function sceneOf(g: Graph, pos: Float32Array) {
  const scene = createScene(g.n, g.m, 0.6)
  const id = (c: string) => paintId(scene, c)
  for (let i = 0; i < g.n; i++) {
    scene.x[i] = pos[2 * i]!
    scene.y[i] = pos[2 * i + 1]!
    scene.r[i] = radius(g, i)
    scene.tag[i] = g.kind[i] === 1 ? 1 : 0
    const t = g.tag[i]!
    const tint = t < 0 ? null : TINTS[t % TINTS.length]!
    scene.fill[i] = id(tint === null ? PAINTS.inkGhost : g.kind[i] === 1 ? css(tint) : css(tint, 0.55))
    scene.fillHi[i] = id(tint === null ? PAINTS.accent : css(tint))
  }
  const tintOf = (i: number) => (g.tag[i]! < 0 ? -1 : g.tag[i]! % TINTS.length)
  for (let e = 0; e < g.m; e++) {
    const a = g.edges[2 * e]!
    const b = g.edges[2 * e + 1]!
    scene.source[e] = a
    scene.target[e] = b
    scene.dashed[e] = g.edgeKind[e]!
    const ta = tintOf(a)
    const tb = tintOf(b)
    if (ta === tb) {
      scene.stroke[e] = id(ta < 0 ? PAINTS.ruleStrong : css(TINTS[ta]!, 0.4))
      scene.strokeHi[e] = id(ta < 0 ? PAINTS.accent : css(TINTS[ta]!))
    } else {
      scene.stroke[e] = NO_PAINT
      scene.strokeHi[e] = NO_PAINT
      scene.stopA[e] = id(ta < 0 ? PAINTS.ruleStrong : css(TINTS[ta]!, 0.4))
      scene.stopB[e] = id(tb < 0 ? PAINTS.ruleStrong : css(TINTS[tb]!, 0.4))
      scene.stopAHi[e] = id(ta < 0 ? PAINTS.accent : css(TINTS[ta]!))
      scene.stopBHi[e] = id(tb < 0 ? PAINTS.accent : css(TINTS[tb]!))
    }
  }
  return scene
}

function layered(): { gl: HTMLCanvasElement; over: HTMLCanvasElement } {
  const make = () => {
    const c = document.createElement('canvas')
    c.width = W * DPR
    c.height = H * DPR
    c.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${H}px`
    document.body.appendChild(c)
    return c
  }
  return { gl: make(), over: make() }
}

/** The two layers over the surface, as one picture. */
function shot(name: string, glc: HTMLCanvasElement, over: HTMLCanvasElement): void {
  const c = document.createElement('canvas')
  c.width = W * DPR
  c.height = H * DPR
  const ctx = c.getContext('2d')!
  ctx.fillStyle = PAINTS.surface
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(glc, 0, 0)
  ctx.drawImage(over, 0, 0)
  png(name, c)
  // The pixels as they are, for a diff (rgba, row by row).
  const { ipcRenderer } = require('electron')
  ipcRenderer.send('raw', name.replace(/\.png$/, '.rgba'), ctx.getImageData(0, 0, c.width, c.height).data)
}
declare const require: (m: string) => any

export async function appDraw(g: Graph, size: string, layout?: string): Promise<void> {
  const pos = positionsFor(g, layout)
  const q = new URLSearchParams(location.search)
  // A budget no graph reaches: nothing fades, so a picture differs from the
  // old code's only by what else changed.
  if (q.get('noFade')) {
    linkBudget.px = Infinity
    ;(linkBudget as unknown as { measured: () => void }).measured = () => {}
  }
  // Parts left out, to see what a frame's time is made of.
  const without = new Set((q.get('without') ?? '').split(',').filter(Boolean))
  if (without.has('links')) {
    linkBudget.px = 1e-9
    ;(linkBudget as unknown as { measured: () => void }).measured = () => {}
  }
  const { gl: glc, over } = layered()
  const scene = sceneOf(g, pos)
  if (without.has('nodes')) scene.hidden.fill(1)
  // Tag edges drawn as plain lines: no coverage passes.
  if (without.has('cover')) scene.dashed.fill(0)
  const channels = new ColorChannels()
  const t0 = performance.now()
  const layer = new GraphLayer(glc, scene, channels)
  const ctx = over.getContext('2d')!
  const gl = glc.getContext('webgl2')!
  const pixel = new Uint8Array(4)
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
  const view = { width: W, height: H, dpr: DPR }
  const tag = new URLSearchParams(location.search).get('tag') ?? 'now'
  // `draw` answers whether it wants another frame (part 6); before, nothing.
  const drawOnce = (cam: GraphCamera): { more: boolean; glMs: number; overlayMs: number } => {
    const s = performance.now()
    const more = (layer.draw(cam, view, PAINTS) as unknown) === true
    finish()
    const m = performance.now()
    paintOverlay(ctx, scene, cam, view, { paints: PAINTS, channels })
    ctx.getImageData(0, 0, 1, 1)
    return { more, glMs: m - s, overlayMs: performance.now() - m }
  }
  const base = fit(pos)
  drawOnce(base)
  const out: Record<string, unknown> = { renderer: 'app', tag, layout: layout ?? 'seed', setupMs: Math.round(performance.now() - t0), fitK: base.k }
  for (let i = 0; i < 10; i++) { drawOnce(base); await frame() }
  const views = (q.get('views') ?? 'all:1,x2:2,in:8').split(',').map(v => v.split(':') as [string, string])
  for (const [view_, zoomText] of views) {
    const zoom = Number(zoomText)
    const gls: number[] = []
    const overs: number[] = []
    const totals: number[] = []
    for (const cam of cameraPath(base, FRAMES, zoom)) {
      const r = drawOnce(cam)
      gls.push(r.glMs)
      overs.push(r.overlayMs)
      totals.push(r.glMs + r.overlayMs)
      await frame()
    }
    // The same path drawn as the app draws, with no wait for the GPU: the
    // gaps between the window's frames, 16.7 ms at 60 a second.
    const gaps: number[] = []
    let last = await frame()
    for (const cam of cameraPath(base, FRAMES, zoom)) {
      layer.draw(cam, view, PAINTS)
      paintOverlay(ctx, scene, cam, view, { paints: PAINTS, channels })
      const t = await frame()
      gaps.push(t - last)
      last = t
    }
    // The camera stops: frames until the picture is whole.
    const still = cameraPath(base, 1, zoom)[0]!
    let catchUp = 0
    let catchMs = 0
    for (let f = 0; f < 60; f++) {
      const r = drawOnce(still)
      catchMs += r.glMs + r.overlayMs
      if (!r.more) break
      catchUp++
      await frame()
    }
    const lod = (layer as unknown as { levelOfDetail?: () => unknown }).levelOfDetail?.()
    out[view_] = { gl: stats(gls), overlay: stats(overs), total: stats(totals), gaps: stats(gaps), catchUpFrames: catchUp, catchUpMs: Math.round(catchMs), lod }
    log(`app ${size} ${view_} gaps ${JSON.stringify(stats(gaps))} gl ${JSON.stringify(stats(gls))} overlay ${JSON.stringify(stats(overs))} catch-up ${catchUp} frames lod ${JSON.stringify(lod)}`)
    shot(`app-${tag}-${size}-${view_}.png`, glc, over)
  }
  result(out)
  layer.dispose()
}
