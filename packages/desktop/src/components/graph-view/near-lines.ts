import { GRAPH_EDGE_LINK } from '@aleph/shared'
import { nearLines } from '../../lib/graph-line-names.js'
import type { GraphRun, WorldBox } from './run.js'

/** Found again past this much further in, where shorter lines have room. */
const AGAIN = 1.5
/** The shortest line worth reading, on screen: one shorter holds no arrowhead (`headSpot`). */
const SHORTEST_PX = 24

/** The lines on screen that can say something, zoomed in. */
interface NearLinesOf {
  lines: () => readonly number[]
  /** Finds them for the frame about to paint; true when they are others. */
  find: () => boolean
  /** The next frame finds them anew: the lines the card leaves out changed. */
  again: () => void
}

/**
 * The lines on screen and half a screen around it, from the zoom that shows
 * node labels (docs/plans/graph-line-names.md): found again with the labels'
 * placement (a pan past it, a layout's moves, a switch), past the box they
 * were found in, and further in.
 */
export function nearLinesOf(run: GraphRun): NearLinesOf {
  const { shape, scene } = run
  let near: readonly number[] = []
  let box: WorldBox | null = null
  let zoom = 0
  let placed = -1

  function screenBox(): WorldBox {
    const { w, h } = run.viewSize()
    const { k, x, y } = run.camera
    return { x0: -x / k, y0: -y / k, x1: (w - x) / k, y1: (h - y) / k }
  }

  function find(): boolean {
    const { k } = run.camera
    if (k <= scene.fadeZoom) {
      const had = near.length > 0
      near = []
      box = null
      return had
    }
    const s = screenBox()
    const held = box !== null && s.x0 >= box.x0 && s.y0 >= box.y0 && s.x1 <= box.x1 && s.y1 <= box.y1
    if (held && placed === run.lastPlaced && k <= zoom * AGAIN) return false
    const mx = (s.x1 - s.x0) / 2
    const my = (s.y1 - s.y0) / 2
    box = { x0: s.x0 - mx, y0: s.y0 - my, x1: s.x1 + mx, y1: s.y1 + my }
    zoom = k
    placed = run.lastPlaced
    near = nearLines(scene, { ...box, shortest: SHORTEST_PX / (k * AGAIN) }, (e) => shape.edgeKind[e] === GRAPH_EDGE_LINK && scene.edgeHidden[e] === 0)
    return true
  }

  return {
    lines: () => near,
    find,
    again: () => {
      box = null
    },
  }
}
