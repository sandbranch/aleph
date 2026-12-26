import { auditFrame } from '../../lib/audit.js'
import { copyFrame, viewFading } from '../../lib/backdrop-mirror.js'
import { paintOverlay } from '../../lib/graph-canvas.js'
import { NAMES_AGAIN } from '../../lib/graph-labels.js'
import { cubicBezier, resolveGraphPaints } from '../../lib/graph-paints.js'
import { clearPalette, NO_PAINT, paintId, type GraphViewport } from '../../lib/graph-scene.js'
import type { GraphRun } from './run.js'

/**
 * The Graph's frames: a frame asked for and painted, the paints and the tag
 * tints, the WebGL context lost and restored, the canvas's size, and the
 * observers that ask for a frame or the paints again. Its cleanup cancels
 * the frame, takes the observers and the context's listeners off, and
 * disposes of the GPU's layer, last of the build's cleanups.
 */
export function installFrames(run: GraphRun): () => void {
  const { container, canvas, gpuCanvas, ctx, shape, n, m, scene, viewSize, isTag, channels, layer, layout } = run
  const { shownRef, tagColorsRef, applyTintsRef } = run

  // Frames. One is requested by whatever changed the picture, and painted
  // at the next animation frame (`paint`, below); a running fade asks for
  // the next. Idle, nothing runs.
  function requestFrame() {
    if (run.frame === 0) run.frame = requestAnimationFrame(paint)
  }
  run.requestFrame = requestFrame

  function onContextLost(e: Event) {
    e.preventDefault()
    layer.loseContext()
  }
  function onContextRestored() {
    layer.restore()
    // A run of the whole graph's went with the context: it ends where the
    // window's copy last read it.
    layout.restored()
    if (run.moving === 'whole') run.endMoving()
    requestFrame()
  }
  gpuCanvas.addEventListener('webglcontextlost', onContextLost)
  gpuCanvas.addEventListener('webglcontextrestored', onContextRestored)
  // The paints (`run.paints`, lib/graph-paints.ts) are resolved against
  // the container, again at a theme or colour change. Tag colours
  // (docs/plans/tag-colours.md): a block's disc fills with its first
  // tag's colour, a tag's ring strokes in it, and an edge whose two ends
  // differ runs a gradient between them; untinted, the ink steps.
  // Each colour by its index in the scene's palette (`paintId`), each tag's
  // tint resolved once: a node's and an edge's are indices, read by index.
  function applyTints() {
    const tagColors = tagColorsRef.current
    clearPalette(scene)
    const inkMuted = paintId(scene, run.paints.inkMuted)
    const inkFaint = paintId(scene, run.paints.inkFaint)
    const inkGhost = paintId(scene, run.paints.inkGhost)
    const accent = paintId(scene, run.paints.accent)
    const rule = paintId(scene, run.paints.ruleStrong)
    // Each tint in use, once; each tag's, by the tag's index: two tags of
    // one colour share it.
    const tints: Array<{ tint: number; disc: number; stop: number }> = []
    const tintByName = new Map<string, number>()
    const tintOfTag = shape.tags.map((tag) => {
      const name = tagColors.get(tag)
      const tint = name ? run.paints.tints.get(name) : undefined
      if (!name || !tint) return -1
      let k = tintByName.get(name)
      if (k === undefined) {
        k = tints.length
        tints.push({ tint: paintId(scene, tint.tint), disc: paintId(scene, tint.disc), stop: paintId(scene, tint.stop) })
        tintByName.set(name, k)
      }
      return k
    })
    const tintOf = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      const t = Number(shape.tag[i])
      const tagged = t >= 0 && t < shape.tags.length
      const k = tagged ? Number(tintOfTag[t]) : -1
      tintOf[i] = k
      const tinted = k >= 0 ? tints[k] : undefined
      if (tinted !== undefined) {
        scene.fill[i] = isTag(i) ? tinted.tint : tinted.disc
        scene.fillHi[i] = tinted.tint
      } else {
        scene.fill[i] = isTag(i) ? inkMuted : tagged ? inkFaint : inkGhost
        scene.fillHi[i] = accent
      }
    }
    for (let e = 0; e < m; e++) {
      const a = Number(tintOf[Number(scene.source[e])])
      const b = Number(tintOf[Number(scene.target[e])])
      const ta = a < 0 ? undefined : tints[a]
      const tb = b < 0 ? undefined : tints[b]
      if (a === b) {
        // Both untinted: the edge's grey, lifting to the accent. Both one
        // tint: that tint's stop.
        scene.stroke[e] = ta === undefined ? rule : ta.stop
        scene.strokeHi[e] = ta === undefined ? accent : ta.tint
        continue
      }
      // The ends differ. An untagged end runs from the edge's own grey and
      // lifts to the accent, as an untinted edge does.
      scene.stroke[e] = NO_PAINT
      scene.strokeHi[e] = NO_PAINT
      scene.stopA[e] = ta === undefined ? rule : ta.stop
      scene.stopB[e] = tb === undefined ? rule : tb.stop
      scene.stopAHi[e] = ta === undefined ? accent : ta.tint
      scene.stopBHi[e] = tb === undefined ? accent : tb.tint
    }
    layer.paintsChanged()
    requestFrame()
  }
  // Hidden, a change of colour only marks the paints stale, and the show
  // resolves them (`rest`): a drag on a Settings colour strip changes the
  // root's colours every frame, and the kept Graph behind the page
  // resolving its paints at each step held the drag to a few frames a
  // second (2026-11-22).
  function repaint() {
    if (!run.alive) return
    if (!shownRef.current) {
      run.paintsStale = true
      return
    }
    run.paintsStale = false
    run.paints = resolveGraphPaints(container, tagColorsRef.current.values())
    run.ease = cubicBezier(run.paints.ease)
    applyTints()
  }
  run.repaint = repaint
  applyTints()
  applyTintsRef.current = () => {
    // A new tag colour may be one the palette has not resolved yet.
    repaint()
  }

  // The canvas's backing store follows the container and the display.
  let storeW = 0
  let storeH = 0
  function fitCanvas(): GraphViewport {
    const { w, h } = viewSize()
    const dpr = window.devicePixelRatio || 1
    const sw = Math.round(w * dpr)
    const sh = Math.round(h * dpr)
    if (sw !== storeW || sh !== storeH) {
      storeW = sw
      storeH = sh
      canvas.width = sw
      canvas.height = sh
    }
    return { width: w, height: h, dpr }
  }
  run.fitCanvas = fitCanvas
  function paint(now: number) {
    run.frame = 0
    // Hidden, nothing is painted; the show paints what changed meanwhile.
    if (!run.alive || !shownRef.current) return
    // The layout's jobs this frame (lib/graph-layout.ts), and the last
    // tick of a neighbourhood's settle or a finish's.
    let laying = false
    if (run.moving === 'whole' && !layout.held) laying = layout.frame(now)
    if (run.settleTick !== null) run.applySettleTick(now)
    // A whole movement's glide (lib/graph-glide.ts) between its finish's ticks:
    // to the run's latest read, through a drag's hold, and from the run's
    // end to the finish's first tick.
    else if (run.glide !== null) run.glideStep(now)
    if (run.ticked) {
      run.ticked = false
      // A run on the GPU hands the drawing its places itself, as a read
      // lands or at once (lib/graph-layout.ts); else the drawing takes the
      // scene's.
      if (!layout.drawsPlaces) layer.placesChanged()
      // The first paint places the labels: which show, from which zoom.
      // Each is drawn at its node's place every frame. While the layout
      // runs they are placed again a few times a second, and the layout's
      // end places them for good, off the window's thread: right after Reset layout, at
      // 2,500 nodes, each placement held the window a third of a second
      // and the dots moved in jumps (your report, 2026-11-09). With the
      // camera at or below the floor no label shows (`labelOpacity`), nor
      // with every label shown, so a run there places none until its end.
      // A drag moves one node, and its release places them again.
      if (run.lastPlaced === 0) run.placeLabels()
      else if (run.dragging === -1 && run.camera.k > scene.fadeZoom && run.away === 0 && now - run.lastPlaced > 400) {
        run.placeLabelsAway()
      }
      if (run.follow !== -1) run.centerOn(run.follow)
    }
    if (run.lastPlaced !== 0 && run.away === 0 && run.wantsPlacing()) {
      if (!run.covered()) run.place('camera')
      // Zoomed in past what the last reads cover: more labels can show.
      else if (run.reading === 0 && run.camera.k * NAMES_AGAIN > run.namesZoom) run.place('camera')
    }
    if (run.framing) run.frameStep()
    const fading = run.advanceFades(now)
    const view = fitCanvas()
    // The far view's links catching up ask for the next frame too.
    const catchingUp = layer.draw(run.camera, view, run.paints, now)
    run.settleMarks()
    paintOverlay(ctx, scene, run.camera, view, { paints: run.paints, channels })
    const marking = run.advanceMarks(now)
    auditFrame()
    // A frame the layout painted moves the badge: none is asked for it alone.
    if (run.layoutBegan !== 0 || run.shownPercent !== null) run.showProgress(now)
    const more = fading || marking || catchingUp || laying || run.framing
    // The frame behind the bars (lib/backdrop-mirror.ts): copied as the
    // scene comes to rest, and on each frame a view's fade draws, in the
    // task that drew the GPU's canvas, which keeps its picture till then.
    const mirror = run.mirrorRef.current
    if (mirror !== null && (!more || viewFading())) copyFrame(mirror, [gpuCanvas, canvas])
    if (more) requestFrame()
  }
  const resizeObserver = new ResizeObserver(() => requestFrame())
  resizeObserver.observe(container)
  // A theme or an appearance colour lands on the root (`data-theme`, its
  // inline custom properties) or comes from the system: the paints
  // resolve again.
  const themeObserver = new MutationObserver(() => repaint())
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  const scheme = window.matchMedia('(prefers-color-scheme: dark)')
  scheme.addEventListener('change', repaint)
  // A label face still loading measures with its fallback: measure again
  // once it is in.
  if (document.fonts.status !== 'loaded') {
    void document.fonts.ready.then(() => {
      if (!run.alive) return
      run.forgetMeasures()
      run.forgetMarks()
      run.placeLabels()
    })
  }

  return () => {
    applyTintsRef.current = null
    if (run.frame) cancelAnimationFrame(run.frame)
    resizeObserver.disconnect()
    themeObserver.disconnect()
    scheme.removeEventListener('change', repaint)
    gpuCanvas.removeEventListener('webglcontextlost', onContextLost)
    gpuCanvas.removeEventListener('webglcontextrestored', onContextRestored)
    layer.dispose()
  }
}
