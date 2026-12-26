import { tokenMs } from '../../lib/css-tokens.js'
import { paintOverlay } from '../../lib/graph-canvas.js'
import { LABEL_GAP_EM, LABEL_LINE_EM, labelOpacity, wrapLabel } from '../../lib/graph-labels.js'
import { lineSays } from '../../lib/graph-line-paint.js'
import { NO_PAINT, paintOf, screenMeasures } from '../../lib/graph-scene.js'
import type { GraphSnapshot } from '../../lib/graph-snapshot.js'
import { tagName } from '../../lib/graph-switches.js'
import type { GraphRun } from './run.js'

/**
 * The Graph's snapshot for probes and specs (`__graph`, `__graphNow` on the
 * `.graph-view` container, read by e2e/graph.ts and audit/gestures.spec.ts),
 * and the picture a scene leaves as the next is built. Its cleanup leaves
 * the picture, then takes the probes' hooks off.
 */
export function installSnapshot(run: GraphRun): () => void {
  const { container, canvas, gpuCanvas, ctx, shape, localView, n, m, scene, isTag, channels, layer, known, probeNames, probeStale } = run
  const { names, graphNames, pictureRef, pictureCanvasRef, pictureEndsRef, shownRef } = run

  // The scene as drawn, for probes and specs. Its ids and labels are every
  // node's, read for it apart from the placement's (`probeNames`):
  // `__graph()` reads them first and answers a promise; `__graphNow()`
  // answers at once with what the last read found, for a probe sampling
  // every frame.
  function nameOf(i: number): { id: string; label: string } | null {
    const slot = Number(shape.slots[i])
    const probed = probeNames.get(slot)
    if (probed !== undefined) return probed
    const id = names.id(slot)
    return id === undefined ? null : { id, label: names.label(slot) ?? '' }
  }
  function snapshotNow(): GraphSnapshot {
    const { k, x: tx, y: ty } = run.camera
    const ms = screenMeasures(k, scene.nodeSize)
    return {
      camera: { ...run.camera },
      settling: !run.resting && run.moving !== null,
      dim: scene.dim,
      hovered: run.hoveredIndex === -1 ? null : (nameOf(run.hoveredIndex)?.id ?? null),
      searching: scene.matches !== null,
      lod: layer.levelOfDetail(),
      placesDrawn: layer.placesDrawn,
      nodes: Array.from({ length: n }, (_, i) => {
        const sx = Number(scene.x[i]) * k + tx
        const sy = Number(scene.y[i]) * k + ty
        const sr = Number(scene.r[i]) * ms.s
        const raised = scene.raisedNodes.get(i)
        const name = nameOf(i)
        // A label the placement hasn't read, wrapped for the probe alone.
        let lines = scene.lines[i] ?? []
        let width = Number(scene.width[i])
        if (known[i] === 0) {
          const measure = run.measureOf(i)
          lines = wrapLabel(name?.label ?? '', measure)
          if (Number(scene.more[i]) > 0) lines.push(`+${String(scene.more[i])}`)
          width = Math.max(...lines.map(measure))
        }
        const w = width * ms.labelScale
        return {
          id: name?.id ?? '',
          kind: isTag(i) ? ('tag' as const) : ('block' as const),
          tag: tagName(shape, i),
          x: Number(scene.x[i]),
          y: Number(scene.y[i]),
          sx,
          sy,
          sr,
          hidden: scene.hidden[i] !== 0,
          lit: raised?.lit ?? false,
          raised: raised !== undefined,
          match: scene.matches?.has(i) ?? false,
          focused: scene.focusedNode === i,
          fill: scene.palette[Number(scene.fill[i])] ?? '',
          fillHi: scene.palette[Number(scene.fillHi[i])] ?? '',
          label: {
            lines,
            opacity: labelOpacity(k, Number(scene.labelZoom[i]), scene.fadeZoom),
            px: ms.px,
            left: sx - w / 2,
            top: sy + sr + LABEL_GAP_EM * ms.px,
            width: w,
            height: lines.length * LABEL_LINE_EM * ms.px,
          },
        }
      }),
      edges: Array.from({ length: m }, (_, e) => ({
        source: nameOf(Number(scene.source[e]))?.id ?? '',
        target: nameOf(Number(scene.target[e]))?.id ?? '',
        kind: scene.dashed[e] !== 0 ? ('supertag' as const) : ('link' as const),
        hidden: scene.edgeHidden[e] !== 0,
        lit: scene.raisedEdges.get(e)?.lit ?? false,
        says: lineSays(scene, run.camera, e),
        stroke: paintOf(scene, Number(scene.stroke[e])),
        stops:
          scene.stroke[e] === NO_PAINT
            ? ([scene.palette[Number(scene.stopA[e])] ?? '', scene.palette[Number(scene.stopB[e])] ?? ''] as [string, string])
            : null,
      })),
    }
  }
  async function snapshot(): Promise<GraphSnapshot> {
    const wanted: number[] = []
    for (let i = 0; i < n; i++) {
      const slot = Number(shape.slots[i])
      if (!probeNames.has(slot) || probeStale.has(slot)) wanted.push(slot)
    }
    for (const slot of wanted) probeStale.delete(slot)
    for (let at = 0; at < wanted.length; at += 5_000) {
      const answer = await graphNames(wanted.slice(at, at + 5_000))
      answer.slots.forEach((slot, j) => {
        const id = answer.ids[j] ?? null
        if (id !== null) probeNames.set(slot, { id, label: answer.labels[j] ?? '' })
      })
    }
    return snapshotNow()
  }
  // The picture this scene leaves as the next is built (EA14e): drawn now,
  // laid over the next scene and faded out, so what leaves fades rather
  // than vanishing, the nodes that stay drawn in both places at once until
  // the next scene's travel starts. A local graph leaves one at `quick`
  // unless a gesture asked for another; the map, only when one asked.
  function leavePicture() {
    const fade = pictureRef.current ?? (localView !== null ? 'quick' : null)
    pictureRef.current = null
    const picture = pictureCanvasRef.current
    if (fade === null || picture === null || !shownRef.current) return
    const view = run.fitCanvas()
    // Drawn and copied in one task: the GPU's canvas keeps its picture until the frame is shown.
    layer.draw(run.camera, view, run.paints, performance.now())
    paintOverlay(ctx, scene, run.camera, view, { paints: run.paints, channels })
    picture.width = canvas.width
    picture.height = canvas.height
    const drawn = picture.getContext('2d')
    if (drawn === null) return
    drawn.clearRect(0, 0, picture.width, picture.height)
    drawn.drawImage(gpuCanvas, 0, 0, picture.width, picture.height)
    drawn.drawImage(canvas, 0, 0)
    const duration = tokenMs(fade === 'quick' ? '--motion-quick' : '--motion-slow')
    pictureEndsRef.current = performance.now() + duration
    for (const running of picture.getAnimations()) running.cancel()
    picture.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration,
      easing: `cubic-bezier(${run.paints.ease.join(', ')})`,
      fill: 'forwards',
    })
  }

  const probeHost = container as HTMLDivElement & { __graph?: () => Promise<GraphSnapshot>; __graphNow?: () => GraphSnapshot }
  probeHost.__graph = snapshot
  probeHost.__graphNow = snapshotNow

  return () => {
    leavePicture()
    delete probeHost.__graph
    delete probeHost.__graphNow
  }
}
