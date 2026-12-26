import { describe, expect, it } from 'vitest'
import { advanceSwitched, edgeDrawn, FADE_SLOTS, labelZoomOf, leavingLabels, nodeDrawn, nodeFade, startFades } from './graph-fades.js'
import { nodeAt } from './graph-hit.js'
import { createScene, type GraphScene } from './graph-scene.js'

const MS = { arrive: 180, leave: 120 }
const linear = (t: number) => t

/** Four nodes and two edges, every label with room from zoom 1. */
function scene(): GraphScene {
  const s = createScene(4, 2, 0.6)
  s.labelZoom.fill(1)
  s.r.fill(10)
  s.x.set([0, 100, 200, 300])
  return s
}

/** A switch: nodes and edges hidden or shown, and the placement after it, which forgets a hidden node's label. */
function flip(s: GraphScene, nodes: Record<number, 0 | 1>, edges: Record<number, 0 | 1> = {}): boolean {
  const was = s.hidden.slice()
  const wasEdge = s.edgeHidden.slice()
  for (const [i, h] of Object.entries(nodes)) s.hidden[Number(i)] = h
  for (const [e, h] of Object.entries(edges)) s.edgeHidden[Number(e)] = h
  const started = startFades(s, was, wasEdge, MS)
  for (let i = 0; i < s.count; i++) s.labelZoom[i] = s.hidden[i] === 0 ? 1 : Infinity
  return started
}

const move = (s: GraphScene, now: number) => advanceSwitched(s.fades, now, linear)

describe('what a switch hides', () => {
  it('is drawn over quick with its edge and its label, then not at all', () => {
    const s = scene()
    expect(flip(s, { 1: 1 }, { 0: 1 })).toBe(true)
    // The fade's clock starts at its first frame, however late.
    expect(move(s, 5_000)).toEqual({ running: true, landed: false })
    expect(nodeFade(s, 1)).toBe(1)
    move(s, 5_060)
    expect(nodeFade(s, 1)).toBeCloseTo(0.5)
    expect(nodeFade(s, 0)).toBe(1)
    expect([nodeDrawn(s, 1), edgeDrawn(s, 0)]).toEqual([true, true])
    expect(leavingLabels(s)).toEqual([1])
    expect(labelZoomOf(s, 1)).toBe(1)
    expect(move(s, 5_120)).toEqual({ running: false, landed: true })
    expect([nodeDrawn(s, 1), edgeDrawn(s, 0)]).toEqual([false, false])
    expect(leavingLabels(s)).toEqual([])
    expect(move(s, 5_140)).toEqual({ running: false, landed: false })
  })

  it('is never under the pointer while it fades', () => {
    const s = scene()
    const camera = { k: 1, x: 0, y: 0 }
    expect(nodeAt(s, camera, 100, 0)).toBe(1)
    flip(s, { 1: 1 })
    move(s, 0)
    move(s, 60)
    expect(nodeDrawn(s, 1)).toBe(true)
    expect(nodeAt(s, camera, 100, 0)).toBe(-1)
  })

  it('comes back from the opacity it had reached, over base', () => {
    const s = scene()
    flip(s, { 1: 1 })
    move(s, 0)
    move(s, 90)
    flip(s, { 1: 0 })
    expect(nodeFade(s, 1)).toBeCloseTo(0.25)
    move(s, 100)
    move(s, 190)
    expect(nodeFade(s, 1)).toBeCloseTo(0.625)
    // The fade it left ends on its own time and takes nothing with it.
    move(s, 280)
    expect(nodeFade(s, 1)).toBe(1)
    expect(s.fades.node[1]).toBe(0)
  })

  it('leaves mid-way in from the opacity it had reached', () => {
    const s = scene()
    s.hidden[1] = 1
    flip(s, { 1: 0 })
    move(s, 0)
    move(s, 90)
    expect(nodeFade(s, 1)).toBeCloseTo(0.5)
    flip(s, { 1: 1 })
    expect(nodeFade(s, 1)).toBeCloseTo(0.5)
    move(s, 100)
    move(s, 160)
    expect(nodeFade(s, 1)).toBeCloseTo(0.25)
  })

  it('fades beside what a second switch hides, each on its own clock', () => {
    const s = scene()
    flip(s, { 1: 1 })
    move(s, 0)
    move(s, 60)
    flip(s, { 2: 1 })
    move(s, 60)
    expect([nodeFade(s, 1), nodeFade(s, 2)]).toEqual([0.5, 1])
    move(s, 120)
    expect([nodeDrawn(s, 1), nodeDrawn(s, 2)]).toEqual([false, true])
    expect(nodeFade(s, 2)).toBeCloseTo(0.5)
  })

  it('ends the oldest fade when every slot is taken', () => {
    const s = createScene(FADE_SLOTS, 0, 0.6)
    for (let i = 0; i < FADE_SLOTS; i++) {
      flip(s, { [i]: 1 })
      move(s, i)
    }
    expect(nodeDrawn(s, 0)).toBe(false)
    for (let i = 1; i < FADE_SLOTS; i++) expect(nodeDrawn(s, i)).toBe(true)
    move(s, 1_000)
    for (let i = 0; i < FADE_SLOTS; i++) expect(nodeDrawn(s, i)).toBe(false)
  })

  it('starts nothing when nothing changed', () => {
    const s = scene()
    expect(flip(s, {})).toBe(false)
    expect(move(s, 0)).toEqual({ running: false, landed: false })
  })
})
