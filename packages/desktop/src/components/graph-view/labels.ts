import {
  LABEL_MAX_LINES,
  LABEL_MAX_WIDTH_PX,
  LABEL_REF_PX,
  labelNeeds,
  labelReach,
  labelZooms,
  NAMES_AHEAD,
  wrapLabel,
  type LabelSite,
} from '../../lib/graph-labels.js'
import { labelPlacementAway } from '../../lib/graph-label-worker.js'
import { finishMs, FIRST_RUN, LEVEL_RUN, runMs } from '../../lib/graph-runs.js'
import type { GraphRun, Region, WorldBox } from './run.js'

/**
 * The Graph's labels: each label measured as a placement first needs it, the
 * names a change set forgot read again, and where each label shows, the zoom
 * from which it has room, placed for the screen and around it, at once or off
 * the window's thread. It also applies the switches to the scene and places
 * the labels again. Its cleanup stops listening for forgotten names.
 */
export function installLabels(run: GraphRun): () => void {
  const { ctx, shape, n, scene, maxR, viewSize, isTag, applyVisibility, known, probeStale, layer, saved } = run
  const { names, tuningRef, applySwitchesRef } = run

  // Each label wraps onto at most two lines, and the placement below
  // needs its widest line. Measured at LABEL_REF_PX once a placement
  // first needs it and its name is read (EA14d, part 3): a label's width
  // scales with its font size, and the font size is all the zoom changes.
  // `known` is 1 for a node whose lines and width are its own label's.
  let measureLabel: ((s: string) => number) | null = null
  let measureTagLabel: ((s: string) => number) | null = null
  function measurer(bold: boolean): (s: string) => number {
    const font = `${bold ? run.paints.semibold : 'normal'} ${LABEL_REF_PX}px ${run.paints.family}`
    return (s) => {
      ctx.font = font
      return ctx.measureText(s).width
    }
  }
  function measureOf(i: number): (s: string) => number {
    measureLabel ??= measurer(false)
    measureTagLabel ??= measurer(true)
    return isTag(i) ? measureTagLabel : measureLabel
  }
  run.measureOf = measureOf
  /** Whether node `i`'s label is read and measured; measured now if it's read. */
  function measureNode(i: number): boolean {
    if (known[i] !== 0) return true
    const label = names.label(Number(shape.slots[i]))
    if (label === undefined) return false
    const measure = measureOf(i)
    const lines = wrapLabel(label, measure)
    // A busy node's count, a line of its own under its label (EA14e).
    if (Number(scene.more[i]) > 0) lines.push(`+${String(scene.more[i])}`)
    scene.lines[i] = lines
    scene.width[i] = Math.max(...lines.map(measure))
    known[i] = 1
    return true
  }
  run.measureNode = measureNode
  // Every label measured again as it is next needed: a face that loaded.
  function forgetMeasures() {
    known.fill(0)
    measureLabel = null
    measureTagLabel = null
  }
  run.forgetMeasures = forgetMeasures
  // A change set renamed a node, or gave its slot to another: its label is
  // read again, and the labels are placed again.
  const offForget = names.onForget((slots) => {
    if (!run.alive) return
    let any = false
    for (const slot of slots) {
      const i = slot < shape.indexOf.length ? Number(shape.indexOf[slot]) : -1
      if (i < 0) continue
      known[i] = 0
      scene.lines[i] = ['']
      scene.labelZoom[i] = Infinity
      probeStale.add(slot)
      any = true
    }
    if (any && run.lastPlaced !== 0) {
      placedBox = null
      run.requestFrame()
    }
  })

  // Where each label shows (lib/graph-labels.ts): the zoom from which it
  // has room, per node by index, Infinity for a hidden node, one outside
  // the placed region, and one whose label isn't read yet. The painter
  // reads each label's opacity from it at the frame's zoom. Placed for
  // the nodes on screen and half a screen around them (EA14c,
  // docs/plans/ea14-the-graph-at-a-million.md), each read against the
  // sites within its reach, so a region's zooms are the ones a placement
  // of every node finds; against the nodes' current positions and what
  // the switches show, the most connected node's label first. A pan or a
  // zoom out past the region places it again.
  //
  // Labels are read by slot as a placement needs them (EA14d, part 3):
  // an unread one stands at its widest meanwhile, so no label shows where
  // it could stand, and the placement names the labels to read for every
  // label that can show by `NAMES_AHEAD` times the camera's zoom
  // (`labelNeeds`); a small region reads all of its own. Once they're in
  // it places again, and a zoom in past `NAMES_AGAIN` of that asks again.
  // Each placement's number: one placed off the window's thread lands
  // only when no placement began after it asked.
  let placement = 0
  // The world box whose nodes' zooms are placed; null when none are.
  let placedBox: WorldBox | null = null
  // A region of up to this many sites is placed at once as the camera
  // reaches past the last, and reads every label it holds; a larger one
  // is placed on the thread.
  const SITES_AT_ONCE = 4_000
  // Below the floor no label shows: from this factor short of it, the
  // labels are placed ahead of the zoom that shows them.
  const LABEL_LOOKAHEAD = 2
  const reachNow = () => labelReach(tuningRef.current.fadeZoom, maxR * tuningRef.current.nodeSize)
  function screenBox(): WorldBox {
    const { w, h } = viewSize()
    const { k, x, y } = run.camera
    return { x0: -x / k, y0: -y / k, x1: (w - x) / k, y1: (h - y) / k }
  }
  const inBox = (b: WorldBox, x: number, y: number, mx = 0, my = 0) => x >= b.x0 - mx && x <= b.x1 + mx && y >= b.y0 - my && y <= b.y1 + my
  // The nodes in `box`, placed against the sites within reach of it.
  function labelRegion(box: WorldBox): Region {
    const reach = reachNow()
    const nodes: number[] = []
    for (let i = 0; i < n; i++) {
      if (scene.hidden[i] !== 0) continue
      if (inBox(box, Number(scene.x[i]), Number(scene.y[i]), reach.x, reach.y)) nodes.push(i)
    }
    nodes.sort((a, b) => Number(scene.rank[a]) - Number(scene.rank[b]))
    const targets = new Uint8Array(nodes.length)
    const read = new Uint8Array(nodes.length)
    const nodeSize = tuningRef.current.nodeSize
    const sites = nodes.map((i, at): LabelSite => {
      const x = Number(scene.x[i])
      const y = Number(scene.y[i])
      targets[at] = inBox(box, x, y) ? 1 : 0
      const r = Number(scene.r[i]) * nodeSize
      if (!measureNode(i)) return { x, y, r, width: LABEL_MAX_WIDTH_PX, lines: LABEL_MAX_LINES }
      read[at] = 1
      return { x, y, r, width: Number(scene.width[i]), lines: scene.lines[i]?.length ?? 0 }
    })
    names.touch(nodes.map((i) => Number(shape.slots[i])))
    return { nodes, sites, targets, read, box }
  }
  // The screen and half a screen around it, or a label's reach where that
  // is wider: `covered()` asks the region to hold the screen and the reach
  // around it. Zoomed in on a hub (a local graph framed at zoom 2, a hub of
  // radius 68), the reach passed half the screen's height, no placement
  // ever covered, and each frame placed again and asked for the next, for
  // as long as the Graph stayed open (E81).
  function cameraRegion(): Region {
    const s = screenBox()
    const reach = reachNow()
    const mx = Math.max((s.x1 - s.x0) / 2, reach.x)
    const my = Math.max((s.y1 - s.y0) / 2, reach.y)
    return labelRegion({ x0: s.x0 - mx, y0: s.y0 - my, x1: s.x1 + mx, y1: s.y1 + my })
  }
  const wantsPlacing = () => run.camera.k * LABEL_LOOKAHEAD >= scene.fadeZoom
  run.wantsPlacing = wantsPlacing
  // Whether every label that can reach the screen has its zoom placed.
  function covered(): boolean {
    if (placedBox === null) return false
    const s = screenBox()
    const reach = reachNow()
    return inBox(placedBox, s.x0 - reach.x, s.y0 - reach.y) && inBox(placedBox, s.x1 + reach.x, s.y1 + reach.y)
  }
  run.covered = covered
  function landZooms(region: Region, zooms: Float64Array) {
    scene.labelZoom.fill(Infinity)
    region.nodes.forEach((i, at) => {
      if (region.targets[at] !== 0 && known[i] !== 0) scene.labelZoom[i] = Number(zooms[at])
    })
    placedBox = region.box
    run.requestFrame()
  }
  // The labels a placement needs read, and the placement again once
  // they're in. A slot the main process holds no node at is the copy
  // behind; its next part forgets it.
  function readNeeds(region: Region, needs: ArrayLike<number>, asked: number) {
    const slots: number[] = []
    for (let k = 0; k < needs.length; k++) {
      const slot = Number(shape.slots[Number(region.nodes[Number(needs[k])])])
      if (!names.isMissing(slot)) slots.push(slot)
    }
    if (slots.length === 0) return
    run.reading++
    names.want(slots).then(
      () => {
        run.reading--
        if (!run.alive) return
        // Measured as they land, so a label the store lets go later stays placed.
        let any = false
        for (const slot of slots) {
          const i = Number(shape.indexOf[slot])
          if (known[i] === 0 && measureNode(i)) any = true
        }
        if (any && asked === placement) place('camera')
      },
      () => {
        run.reading--
      },
    )
  }
  /** A small region's labels to read: every one it holds. */
  function unread(region: Region): number[] {
    const out: number[] = []
    region.read.forEach((r, at) => {
      if (r === 0) out.push(at)
    })
    return out
  }
  // A placement for the camera where it is: at once (`now`, where a
  // gesture asks for labels in its first frame: the graph's open, a
  // switch, a slider), off the window's thread (`away`, while the layout
  // moves and at its end, so the frames go on meanwhile,
  // lib/graph-label-worker.ts), or at once while the region is small
  // (`camera`, a pan or a zoom out past the last region, labels read).
  function place(how: 'now' | 'away' | 'camera') {
    run.lastPlaced = performance.now()
    const asked = ++placement
    if (!wantsPlacing()) {
      scene.labelZoom.fill(Infinity)
      placedBox = null
      run.namesZoom = Infinity
      return
    }
    const region = cameraRegion()
    const floor = tuningRef.current.fadeZoom
    const zoom = run.camera.k * NAMES_AHEAD
    const small = region.sites.length <= SITES_AT_ONCE
    if (how === 'now' || (how === 'camera' && small)) {
      landZooms(region, labelZooms(region.sites, floor, region.targets))
      run.namesZoom = small ? Infinity : zoom
      readNeeds(region, small ? unread(region) : labelNeeds(region.sites, region.read, floor, region.targets, zoom), asked)
      return
    }
    run.away++
    void labelPlacementAway(region.sites, floor, region.targets.slice(), region.read.slice(), zoom).then((placed) => {
      run.away--
      if (!run.alive || asked !== placement) return
      landZooms(region, placed.zooms)
      run.namesZoom = small ? Infinity : zoom
      readNeeds(region, small ? unread(region) : placed.needs, asked)
    })
  }
  run.place = place
  const placeLabels = () => place('now')
  run.placeLabels = placeLabels
  const placeLabelsAway = () => place('away')
  run.placeLabelsAway = placeLabelsAway
  // One node's zoom, from the sites around it, wherever it stands: "Show
  // in graph" zooms in until its label is in, once their labels are read
  // (`applyFocusRef`); an unread one leaves it further in.
  function aroundNode(i: number): Region {
    const x = Number(scene.x[i])
    const y = Number(scene.y[i])
    return labelRegion({ x0: x, y0: y, x1: x, y1: y })
  }
  run.aroundNode = aroundNode
  function zoomOfNode(i: number): number {
    const region = aroundNode(i)
    const at = region.nodes.indexOf(i)
    if (at === -1) return Infinity
    return Number(labelZooms(region.sites, tuningRef.current.fadeZoom, region.targets)[at])
  }
  run.zoomOfNode = zoomOfNode
  applySwitchesRef.current = () => {
    const abandoned = run.abandonLevels()
    const wasHidden = scene.hidden.slice()
    const wasEdgeHidden = scene.edgeHidden.slice()
    applyVisibility()
    layer.visibilityChanged()
    run.enterShown(wasHidden, wasEdgeHidden)
    placeLabels()
    // The rest of a first layout in levels, run whole under the new
    // switches: from the seed, a first layout's run, if the order hadn't
    // landed. A flipped switch's reflow, right after, leaves it running;
    // "Show in graph" turning a switch on quietly asks none.
    if (abandoned !== null) {
      const layoutRun = abandoned === 'ordering' ? FIRST_RUN : LEVEL_RUN
      run.planPhases([runMs(run.shownCount(), layoutRun), finishMs(run.shownCount())], true)
      run.wholeRun(layoutRun, (i) => saved[i] !== 0)
      run.rerun = true
      queueMicrotask(() => {
        run.rerun = false
      })
    }
  }

  return () => {
    offForget()
    applySwitchesRef.current = null
  }
}
