import { GRAPH_EDGE_LINK } from '@aleph/shared'
import { edgeDrawn } from '../../lib/graph-fades.js'
import { LABEL_REF_PX } from '../../lib/graph-labels.js'
import { lineName } from '../../lib/graph-lines.js'
import type { GraphScene, LineMark } from '../../lib/graph-scene.js'
import { nearLinesOf } from './near-lines.js'
import type { GraphRun } from './run.js'

/**
 * What the Graph's lines say (docs/plans/graph-line-names.md): the fields of
 * the lines lifted, and of those on screen from the zoom that shows node
 * labels, are read by edge slot (`lib/graph-lines.ts`), and each
 * becomes a mark on the scene, an arrowhead and a name, which
 * `lib/graph-line-paint.ts` draws. A line not read yet draws alone. Here too
 * are their fades: a head's from when its line is read, a name's as it finds
 * room on a frame and loses it. Its cleanup stops listening for forgotten
 * lines.
 */
export function installLineMarks(run: GraphRun): () => void {
  const { shape, scene, lines } = run

  // The lines to mark changed, or what one of them says.
  let stale = false
  /** `again` finds the lines on screen anew: those the card leaves out changed. */
  function markLines(again = false) {
    stale = true
    if (again) near.again()
    run.requestFrame()
  }
  run.markLines = markLines

  // A mark as its line reads now. One already drawn keeps its fades.
  function markOf(e: number, was: LineMark | undefined): LineMark | undefined {
    const line = lines.line(Number(shape.edgeSlots[e]))
    // Read again meanwhile: what it said stands till the answer lands.
    if (line === undefined) return was
    // With Show properties off, a line a link joins too stays, as a link's: what it said fades.
    if (line.linked && !run.linesRef.current.properties) return was !== undefined && was.head > 0 ? { ...was, leaving: true } : undefined
    const own = lineName(line, false)
    if (own === '') return undefined
    const other = lineName(line, true)
    if (was?.own === own && was.other === other && was.leaving !== true) return was
    return { own, ownWidth: widthOf(run, own), other, otherWidth: widthOf(run, other), room: false, head: was?.head ?? 0, name: was?.name ?? 0 }
  }

  const near = nearLinesOf(run)

  /** The lines to mark on this frame, by index. */
  function wanted(): Set<number> {
    const out = new Set(near.lines())
    for (const e of scene.raisedEdges.keys()) if (shape.edgeKind[e] === GRAPH_EDGE_LINK) out.add(e)
    // A line on its way out says what it said until it's gone.
    for (const e of scene.lineMarks.keys()) if (scene.edgeHidden[e] !== 0 && edgeDrawn(scene, e)) out.add(e)
    return out
  }

  // The marks a frame draws, settled before it paints: those of the lines
  // wanted, and the reads of the ones not held.
  run.settleMarks = () => {
    if (near.find()) stale = true
    if (!stale) return
    stale = false
    const now = wanted()
    for (const e of scene.lineMarks.keys()) if (!now.has(e)) scene.lineMarks.delete(e)
    const asked: number[] = []
    for (const e of now) {
      const slot = Number(shape.edgeSlots[e])
      if (lines.line(slot) === undefined && !lines.isMissing(slot)) asked.push(slot)
      const mark = markOf(e, scene.lineMarks.get(e))
      if (mark === undefined) scene.lineMarks.delete(e)
      else scene.lineMarks.set(e, mark)
    }
    lines.touch(Array.from(now, (e) => Number(shape.edgeSlots[e])))
    if (asked.length === 0) return
    lines.want(asked).then(
      () => {
        if (run.alive) markLines()
      },
      () => {
        // why: a line whose read failed draws as every line does, and the next hover asks again.
      },
    )
  }

  // The fades, moved on after a frame has said which names have room; true
  // while any still runs. A mark that shows with its line's own lift starts
  // whole: the lift is its fade.
  let last = 0
  /** A frame's share of a fade at most, so one that begins after a rest begins at its start. */
  const FRAME_MS = 34
  run.advanceMarks = (now) => {
    const step = run.paints.motionBase > 0 ? Math.min(1, Math.min(FRAME_MS, Math.max(0, now - last)) / run.paints.motionBase) : 1
    last = now
    return moveFades(scene, step)
  }

  followLeftOut(run)

  run.forgetMarks = () => {
    scene.lineMarks.clear()
    markLines()
  }
  const offForget = lines.onForget(() => {
    if (run.alive) markLines()
  })

  return () => {
    offForget()
    run.linesRef.current.apply = null
  }
}

/**
 * The lines the card leaves out changed: they fade where they are, no node
 * moved, and a highlight goes by the lines that show. Show properties alone
 * changes what a line says, before the lines it hides are read.
 */
function followLeftOut(run: GraphRun): void {
  const { scene, linesRef } = run
  let applied = { ...linesRef.current }
  linesRef.current.apply = () => {
    const { hidden, properties } = linesRef.current
    if (applied.hidden === hidden && applied.properties === properties) return
    const same = applied.hidden === hidden
    applied = { ...linesRef.current }
    if (!same) run.showSwitched()
    run.markLines(true)
    if (!same && scene.raisedNodes.get(scene.litNode)?.lit === true) run.applyHover(scene.litNode)
  }
}

/** A name's width at LABEL_REF_PX. */
function widthOf({ ctx, paints }: GraphRun, words: string): number {
  ctx.font = `normal ${LABEL_REF_PX}px ${paints.family}`
  return ctx.measureText(words).width
}

/** Each mark's fades moved on by `step`, a share of the whole; true while any still runs. */
function moveFades(scene: GraphScene, step: number): boolean {
  let running = false
  for (const [e, mark] of scene.lineMarks) {
    const lifting = scene.raisedEdges.get(e)
    const whole = lifting !== undefined && lifting.t < 0.5
    const up = (t: number) => (whole ? 1 : Math.min(1, t + step))
    const head = mark.leaving === true ? Math.max(0, mark.head - step) : up(mark.head)
    const name = mark.room && mark.leaving !== true ? up(mark.name) : Math.max(0, mark.name - step)
    if (head !== mark.head || name !== mark.name) running = true
    mark.head = head
    mark.name = name
    if (mark.leaving === true && head === 0 && name === 0) scene.lineMarks.delete(e)
  }
  return running
}
