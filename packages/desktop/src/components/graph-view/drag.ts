import type { D3DragEvent } from 'd3-drag'
import { loosenedBy as dropLoosens } from '../../lib/graph-drop.js'
import { setDown } from '../../lib/graph-glide.js'
import { nodeAt } from '../../lib/graph-hit.js'
import { LOCAL_MOST, nodeRadius } from '../../lib/graph-runs.js'
import { placesSaved, SAVE_BATCH, type SavedAs } from '../../lib/graph-saves.js'
import type { DragSubject, GraphRun } from './run.js'

/**
 * The Graph's drag: a node pressed and moved alone, set down where it is
 * let go, its neighbourhood settled around it, and the places saved; the
 * pointer's point in the world and the node under it, which the hover and
 * the camera read. Its cleanup takes the drag off the canvas.
 */
export function installDrag(run: GraphRun): () => void {
  const { canvas, shape, localView, n, scene, isHidden, eachNeighbour, layer, dragBehavior, canvasSel, layout, saved } = run
  const { tuningRef, setTooltip, saveInTurns } = run

  // Drag wiring (TASKS.md, 2026-10-01). d3-drag runs on the canvas, and
  // takes hold of the node under the press (`subject`), carried at its
  // screen point so the drag's coordinates stay in pixels; the camera
  // converts them to world.
  let dragStartX = 0
  let dragStartY = 0
  let didMove = false

  // A drag moves its node alone: the rest of the graph holds still under
  // it, a layout still settling too, and nothing happens until the press
  // moves. On release the layout finds the node's new place: its
  // neighbourhood loosens, a neighbour nearly free and a neighbour's
  // neighbour anchored softly to where it stood, and whatever lies under
  // the drop loosens too, so collision pushes it out from under — a node
  // never comes to rest on top of another. The rest of the graph holds
  // (anchoring it instead let one drag slide the whole cloud ~14 units on
  // evalspace.org, and the layout is the user's to keep). The neighbourhood
  // settles (`localRun`), and what moved is saved: the node dragged and
  // those under the drop as their own places, the rest as layout (E84).
  // Your report,
  // 2026-11-09: neighbours that followed the pointer wobbled under it for
  // the whole drag; the simulation ran under the drag since 2026-10-01,
  // when a drag that left the layout alone could drop a node on top of
  // another. Mid-reflow, the reflow goes on with the node set down where
  // it was dropped.
  /** What a drop of `from` at (x, y) loosens (lib/graph-drop.ts): the nodes it frees, and those under it. */
  const loosenedBy = (from: number, x: number, y: number) => {
    const reach = (nodeRadius(shape, from) + 34) * tuningRef.current.nodeSize
    return dropLoosens({ x: scene.x, y: scene.y, count: n, hidden: isHidden, eachNeighbour }, from, { x, y, reach }, LOCAL_MOST)
  }

  // Places saved by slot (EA14d, part 3), as of the change set the shape
  // holds: the main process keeps none for a slot another node took since.
  // A drag's are each node's own; a run's and a settle's are as
  // `lib/graph-saves.ts` says (E84).
  function savePlaces(nodes: readonly number[], as: SavedAs = 'own') {
    // A local graph's places are its own (EA14e): kept in the scene for
    // the next local graph to start from, and never saved.
    if (localView !== null) return
    const at = { seq: shape.seq, slots: shape.slots, x: scene.x, y: scene.y }
    void saveInTurns(placesSaved(at, nodes, as, SAVE_BATCH))
  }
  run.savePlaces = savePlaces

  // The pointer's pixels in the world, through the camera (`run.camera`),
  // and the node under them.
  const toWorld = (px: number, py: number): [number, number] => [(px - run.camera.x) / run.camera.k, (py - run.camera.y) / run.camera.k]
  const pointOf = (e: { clientX: number; clientY: number }): [number, number] => {
    const rect = canvas.getBoundingClientRect()
    return [e.clientX - rect.left, e.clientY - rect.top]
  }
  run.pointOf = pointOf
  const hitAt = (px: number, py: number): number => nodeAt(scene, run.camera, px, py, run.near)
  run.hitAt = hitAt

  type DragEvent = D3DragEvent<HTMLCanvasElement, unknown, DragSubject>
  // Null for a press beside every node: d3-drag then starts nothing, and
  // the pan has the press (its types don't say so).
  const subjectAt = (event: DragEvent): DragSubject | null => {
    const i = hitAt(event.x, event.y)
    if (i === -1) return null
    return { x: Number(scene.x[i]) * run.camera.k + run.camera.x, y: Number(scene.y[i]) * run.camera.k + run.camera.y, i }
  }
  dragBehavior
    .container(canvas)
    .subject(subjectAt as unknown as (event: DragEvent) => DragSubject)
    .on('start', (event: DragEvent) => {
      dragStartX = event.x
      dragStartY = event.y
      didMove = false
      run.dragging = event.subject.i
    })
    .on('drag', (event: DragEvent) => {
      const i = event.subject.i
      const [wx, wy] = toWorld(event.x, event.y)
      if (!didMove && (Math.abs(event.x - dragStartX) > 3 || Math.abs(event.y - dragStartY) > 3)) {
        didMove = true
        setTooltip(null)
        run.applyHover(i)
        run.holdLayout()
      }
      if (!didMove) return
      scene.x[i] = wx
      scene.y[i] = wy
      // A whole movement's glide holds it under the pointer as the rest glide on.
      if (run.glide !== null) setDown(run.glide, i, wx, wy)
      layer.placesChanged()
      run.ticked = true
      run.requestFrame()
    })
    .on('end', (event: DragEvent) => {
      const i = event.subject.i
      run.dragging = -1
      if (didMove) {
        const [wx, wy] = toWorld(event.x, event.y)
        // The pointer is on the node it let go of.
        const src = event.sourceEvent as MouseEvent | undefined
        if (src) {
          run.hovered = { i, x: src.clientX, y: src.clientY, previewing: false }
          run.showTooltip(i)
        }
        run.setHovered(i)
        run.applyHover(i)
        scene.x[i] = wx
        scene.y[i] = wy
        if (run.glide !== null) setDown(run.glide, i, wx, wy)
        layer.placesChanged()
        // The dragged node is saved now; the rest save where they settle.
        savePlaces([i])
        // The layout finds the node's new place. Mid-reflow (a switch or
        // a slider still settling) the visible nodes are free already: the
        // node is set down in it, and the reflow goes on.
        if (run.moving === 'whole') {
          layout.place(i, wx, wy)
          layout.release()
          // Saved where it was set down: a first layout's later levels hold it there.
          if (saved[i] === 0) {
            saved[i] = 1
            run.savedCount++
          }
          run.requestFrame()
        } else {
          const { freed, under } = loosenedBy(i, wx, wy)
          // A drag that stopped an earlier drop's settle keeps what that drop placed.
          run.placedByHand = new Set([...(run.placedByHand ?? []), i, ...under])
          run.localRun(freed, 0.3)
          // The settle ended at once, or never began: nothing waits for the set.
          if (run.moving !== 'local') run.placedByHand = null
        }
      } else {
        run.handleNodeClick(i)
      }
    })

  // On the canvas: a press on a node is the drag's, and one beside every node
  // passes on to the camera's pan (installCamera's zoom filter).
  canvasSel.call(dragBehavior)

  return () => {
    canvasSel.on('.drag', null)
  }
}
