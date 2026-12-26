import type { RaisedState } from '../../lib/graph-scene.js'
import { tagName } from '../../lib/graph-switches.js'
import type { GraphRun } from './run.js'

/** A value moving from `from` to `to` over `duration` ms since `start`. */
interface Tween {
  from: number
  to: number
  start: number
  duration: number
}

/**
 * The Graph's pointer on its nodes: a click that selects a node and a double
 * click that opens it, the hover's highlight and its fades, the tooltip, the
 * Alt preview, and the pointer's moves over the canvas. The tooltip's and the
 * preview's state stay in the component (`useGraphPointerCards`), which hands
 * in their calls. Its cleanup clears the tooltip and the timers, and takes
 * the pointer's and Alt's listeners off.
 */
export function installHover(run: GraphRun): () => void {
  const { canvas, shape, localView, n, m, scene, isTag, lineOff } = run
  const { names, shownRef, selectionRef, localOnRef, focusOnSlotRef, openBlock, navigateToTag } = run
  const { setTooltip, moveTooltip, showPreview, schedulePreviewHide, getBlockTags } = run

  // Click vs. double-click on a node: single click "sticks" the highlight,
  // double click hoists into the node. d3-drag swallows the synthetic
  // click event, so we can't rely on the browser's native dblclick — we
  // disambiguate by deferring the single-click action ~220ms and
  // cancelling it if a second click on the same node lands first.
  selectionRef.current = () => (run.selected >= 0 && run.selected < n ? Number(shape.slots[run.selected]) : null)
  let pendingClick: { i: number; timer: number } | null = null
  const DOUBLE_CLICK_MS = 220

  function clearPendingClick() {
    if (pendingClick) {
      clearTimeout(pendingClick.timer)
      pendingClick = null
    }
  }
  run.clearPendingClick = clearPendingClick

  /** Node `i`'s id, read by its slot. */
  async function idOf(i: number): Promise<string | undefined> {
    const slot = Number(shape.slots[i])
    await names.want([slot])
    return names.id(slot)
  }

  function navigateNode(i: number) {
    if (isTag(i)) {
      const tag = tagName(shape, i)
      if (tag) navigateToTag(tag)
      return
    }
    void idOf(i).then((id) => {
      if (run.alive && id !== undefined) openBlock(id)
    })
  }

  function handleNodeClick(i: number) {
    if (pendingClick && pendingClick.i === i) {
      clearPendingClick()
      navigateNode(i)
      return
    }
    clearPendingClick()
    const timer = window.setTimeout(() => {
      pendingClick = null
      // With the local graph's switch on, a click moves the focus to the
      // node (EA14e): a busy node's links are one click away.
      if (localOnRef.current) {
        if (localView === null || i !== localView.focus) focusOnSlotRef.current(Number(shape.slots[i]))
        return
      }
      run.selected = i
      applyHover(i)
    }, DOUBLE_CLICK_MS)
    pendingClick = { i, timer }
  }
  run.handleNodeClick = handleNodeClick

  // The hover highlight (lib/graph-canvas.ts): the hovered node, its
  // neighbours and the edges between them rise above two veils in the
  // canvas colour, and the veils fade in over the rest of the graph; what
  // rose fades into its highlight colours on top. The dim fades in over
  // `base` and out over `slow`, and so do the colours. Leaving the
  // highlight for another node's, an element goes under the veil at
  // once, in its rest colour; leaving it for none, it fades back to that
  // colour above the veil, and goes under once the veil is gone.
  const nodeTweens = new Map<number, Tween>()
  const edgeTweens = new Map<number, Tween>()
  let dimTween: Tween | null = null
  let dimTarget = 0
  function tweenValue(tw: Tween, now: number): number {
    if (tw.duration <= 0) return tw.to
    const p = Math.min(1, Math.max(0, (now - tw.start) / tw.duration))
    return tw.from + (tw.to - tw.from) * run.ease(p)
  }
  function retarget(raised: Map<number, RaisedState>, tweens: Map<number, Tween>, keep: Set<number>, leavingForAnother: boolean, now: number) {
    for (const [i, state] of raised) {
      if (keep.has(i)) continue
      if (leavingForAnother) {
        raised.delete(i)
        tweens.delete(i)
      } else if (state.lit) {
        state.lit = false
        tweens.set(i, { from: state.t, to: 0, start: now, duration: run.paints.motionSlow })
      }
    }
    for (const i of keep) {
      const state = raised.get(i)
      if (state) {
        if (!state.lit) {
          state.lit = true
          tweens.set(i, { from: state.t, to: 1, start: now, duration: run.paints.motionBase })
        }
      } else {
        raised.set(i, { lit: true, t: 0 })
        tweens.set(i, { from: 0, to: 1, start: now, duration: run.paints.motionBase })
      }
    }
  }
  function applyHover(h: number) {
    cancelHover()
    const now = performance.now()
    const nodes = new Set<number>()
    const edges = new Set<number>()
    if (h !== -1) {
      scene.litNode = h
      nodes.add(h)
      // The lines the card leaves out join nothing here.
      for (let e = 0; e < m; e++) {
        const a = Number(scene.source[e])
        const b = Number(scene.target[e])
        if ((a !== h && b !== h) || lineOff[e] !== 0) continue
        edges.add(e)
        nodes.add(a)
        nodes.add(b)
      }
    }
    retarget(scene.raisedNodes, nodeTweens, nodes, h !== -1, now)
    retarget(scene.raisedEdges, edgeTweens, edges, h !== -1, now)
    const target = h !== -1 ? 1 : 0
    if (target !== dimTarget || (dimTween === null && scene.dim !== target)) {
      dimTarget = target
      dimTween = { from: scene.dim, to: target, start: now, duration: target === 1 ? run.paints.motionBase : run.paints.motionSlow }
    }
    run.markLines()
  }
  run.applyHover = applyHover
  // What a switch shows fades in over `base` (motion rule 4): its nodes,
  // their edges and their labels, from where they stand, as the layout's
  // glide carries them on. Under reduced motion `base` is `quick` (rule 7).
  // Shown again while fading in, a node starts from nothing.
  let enterTween: Tween | null = null
  function enterShown(wasHidden: Uint8Array, wasEdgeHidden: Uint8Array) {
    const nodes = new Set<number>()
    for (let i = 0; i < n; i++) if (wasHidden[i] !== 0 && scene.hidden[i] === 0) nodes.add(i)
    const edges = new Set<number>()
    for (let e = 0; e < m; e++) if (wasEdgeHidden[e] !== 0 && scene.edgeHidden[e] === 0) edges.add(e)
    if (nodes.size === 0 && edges.size === 0) return
    scene.entering = { nodes, edges, t: 0 }
    enterTween = { from: 0, to: 1, start: performance.now(), duration: run.paints.motionBase }
    run.layer.visibilityChanged()
    run.requestFrame()
  }
  run.enterShown = enterShown
  function advanceEnter(now: number): boolean {
    const entering = scene.entering
    if (enterTween === null || entering === null) return false
    if (now - enterTween.start >= enterTween.duration) {
      scene.entering = null
      enterTween = null
      run.layer.visibilityChanged()
      return false
    }
    entering.t = tweenValue(enterTween, now)
    run.layer.enterChanged()
    return true
  }
  // Moves every fade on; true while any still runs. Once the veils are
  // gone, what rose and went out goes back under them.
  function advanceFades(now: number): boolean {
    let running = advanceEnter(now)
    if (dimTween !== null) {
      if (now - dimTween.start >= dimTween.duration) {
        scene.dim = dimTween.to
        dimTween = null
      } else {
        scene.dim = tweenValue(dimTween, now)
        running = true
      }
    }
    const advance = (raised: Map<number, RaisedState>, tweens: Map<number, Tween>) => {
      for (const [i, tw] of tweens) {
        const state = raised.get(i)
        if (!state) {
          tweens.delete(i)
          continue
        }
        if (now - tw.start >= tw.duration) {
          state.t = tw.to
          tweens.delete(i)
        } else {
          state.t = tweenValue(tw, now)
          running = true
        }
      }
    }
    advance(scene.raisedNodes, nodeTweens)
    advance(scene.raisedEdges, edgeTweens)
    if (dimTween === null && scene.dim === 0) {
      for (const [i, state] of scene.raisedNodes) if (!state.lit) scene.raisedNodes.delete(i)
      if (scene.raisedEdges.size > 0) {
        for (const [e, state] of scene.raisedEdges) if (!state.lit) scene.raisedEdges.delete(e)
        // What they said goes with them.
        run.markLines()
      }
    }
    return running
  }
  run.advanceFades = advanceFades
  // The highlight waits for the pointer to settle on a node, so a sweep
  // across the graph doesn't light up every node it passes, and the
  // tooltip comes with it, unless the Alt preview is up. Leaving waits
  // a little less, so a pointer on its way to the next node doesn't lift
  // the veils and drop them again in between.
  const HOVER_DELAY_MS = 120
  const LEAVE_DELAY_MS = 80
  let hoverTimer = 0
  function cancelHover() {
    if (hoverTimer !== 0) window.clearTimeout(hoverTimer)
    hoverTimer = 0
  }
  function hoverSoon(i: number, delay: number) {
    cancelHover()
    hoverTimer = window.setTimeout(() => {
      hoverTimer = 0
      applyHover(i)
      if (i === -1 || run.hovered?.i !== i || run.hovered.previewing || run.dragging !== -1) return
      showTooltip(i)
    }, delay)
  }
  // The tooltip of the node under the pointer, once its label is read: the
  // hover's delay covers the read, which entering the node starts.
  // A block's tags are read with its label (your Inbox of 2026-11-13: XPTO
  // showed #reunião alone of its two).
  function showTooltip(i: number) {
    const slot = Number(shape.slots[i])
    const tag = tagName(shape, i)
    const tags =
      isTag(i) || tag === null
        ? Promise.resolve(tag === null ? [] : [tag])
        : idOf(i).then((id) =>
            id === undefined
              ? [tag]
              : getBlockTags(id).then(
                  (ts) => ts.map((t) => t.tag),
                  () => [tag],
                ),
          )
    void Promise.all([names.want([slot]), tags]).then(([, all]) => {
      if (!run.alive || run.hovered?.i !== i || run.hovered.previewing || run.dragging !== -1) return
      setTooltip({
        kind: isTag(i) ? 'tag' : 'block',
        tag,
        tags: all,
        label: names.label(slot) ?? '',
        pageX: run.hovered.x,
        pageY: run.hovered.y,
      })
    })
  }
  run.showTooltip = showTooltip
  // The Alt preview of the node under the pointer, once its id is read.
  function previewNode(i: number) {
    void idOf(i).then((id) => {
      if (run.alive && id !== undefined && run.hovered?.i === i && run.hovered.previewing) showPreview(id, run.hovered.x, run.hovered.y)
    })
  }
  // Alt pressed over the node under the pointer (`run.hovered`) opens the
  // preview without a move.
  function onAltDown(e: KeyboardEvent) {
    // A hover can go stale when the view hides under the pointer: no
    // pointerleave fires, and Alt elsewhere must not open a preview here.
    if (!shownRef.current) return
    if (e.key !== 'Alt' || run.hovered === null || isTag(run.hovered.i)) return
    run.hovered.previewing = true
    previewNode(run.hovered.i)
  }
  window.addEventListener('keydown', onAltDown)

  // The pointer on the canvas: a change of the node under it runs what
  // entering and leaving a node's element ran. A hovered tag ring thickens.
  function setHovered(i: number) {
    if (i === run.hoveredIndex) return
    run.hoveredIndex = i
    scene.hoveredNode = i
    canvas.classList.toggle('is-over-node', i !== -1)
    run.requestFrame()
  }
  run.setHovered = setHovered
  function enterNode(i: number, ev: PointerEvent) {
    const previewing = ev.altKey && !isTag(i)
    run.hovered = { i, x: ev.clientX, y: ev.clientY, previewing }
    // Its name, read while the hover waits.
    void names.want([Number(shape.slots[i])])
    hoverSoon(i, HOVER_DELAY_MS)
    if (previewing) previewNode(i)
  }
  function moveOnNode(i: number, ev: PointerEvent) {
    if (run.hovered) {
      run.hovered.x = ev.clientX
      run.hovered.y = ev.clientY
    }
    if (ev.altKey && !isTag(i)) {
      if (run.hovered) run.hovered.previewing = true
      previewNode(i)
      return
    }
    moveTooltip(ev.clientX, ev.clientY)
  }
  function leaveNode() {
    run.hovered = null
    setTooltip(null)
    schedulePreviewHide()
    hoverSoon(run.selected, LEAVE_DELAY_MS)
  }
  function onPointerMove(e: PointerEvent) {
    if (run.dragging !== -1) return
    const [px, py] = run.pointOf(e)
    const i = run.hitAt(px, py)
    if (i !== run.hoveredIndex) {
      if (run.hoveredIndex !== -1) leaveNode()
      setHovered(i)
      if (i !== -1) enterNode(i, e)
    } else if (i !== -1) {
      moveOnNode(i, e)
    }
  }
  function onPointerLeave() {
    if (run.dragging !== -1) return
    if (run.hoveredIndex === -1) return
    leaveNode()
    setHovered(-1)
  }
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerleave', onPointerLeave)

  return () => {
    // The tooltip described this scene's node.
    setTooltip(null)
    selectionRef.current = null
    clearPendingClick()
    cancelHover()
    window.removeEventListener('keydown', onAltDown)
    canvas.removeEventListener('pointermove', onPointerMove)
    canvas.removeEventListener('pointerleave', onPointerLeave)
    canvas.classList.remove('is-over-node')
  }
}
