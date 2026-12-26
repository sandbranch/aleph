// The Graph's switches (lib/graph-switches.ts): what each hides, named in the
// card's order, and the card's state read back from this computer.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GRAPH_NODE_BLOCK, GRAPH_NODE_DAY, GRAPH_NODE_OPTION, GRAPH_NODE_TAG } from '@aleph/shared'
import { adjacency, type GraphShape } from './held-graph'
import { DEFAULT_SWITCHES, hiddenBy, hidingSwitches, isMuted, loadSwitches, SWITCH_ORDER, SWITCHES_KEY, tagName, type Visibility } from './graph-switches'

// One node of each sort: a tag, a field's option, a block with no tag, a day
// with no tag, a tagged block, a tagged day.
const TAG = 0
const OPTION = 1
const UNTAGGED = 2
const DAY = 3
const TAGGED = 4
const TAGGED_DAY = 5

function shapeOfSorts(): GraphShape {
  const kind = Uint8Array.from([GRAPH_NODE_TAG, GRAPH_NODE_OPTION, GRAPH_NODE_BLOCK, GRAPH_NODE_DAY, GRAPH_NODE_BLOCK, GRAPH_NODE_DAY])
  const n = kind.length
  const source = new Int32Array(0)
  const target = new Int32Array(0)
  const { degree, firstNeighbour, neighbours } = adjacency(n, source, target)
  return {
    seq: 1,
    slots: Int32Array.from({ length: n }, (_, i) => i),
    indexOf: Int32Array.from({ length: n }, (_, i) => i),
    kind,
    // The tag node is its own tag; the option holds the field's tag.
    tag: Int32Array.from([0, 1, -1, -1, 0, 1]),
    degree,
    x: new Float64Array(n).fill(Number.NaN),
    y: new Float64Array(n).fill(Number.NaN),
    source,
    target,
    edgeKind: new Uint8Array(0),
    edgeSlots: new Int32Array(0),
    firstNeighbour,
    neighbours,
    tags: ['recipe', 'status'],
  }
}

const ALL_ON: Visibility = { showTags: true, showOptions: true, showUntagged: true, showDays: true }
const ALL_OFF: Visibility = { showTags: false, showOptions: false, showUntagged: false, showDays: false }

describe('hidingSwitches', () => {
  const shape = shapeOfSorts()

  it('names each switch that hides a node, by its name on the card', () => {
    expect(hidingSwitches(shape, TAG, ALL_OFF)).toEqual(['Show tags'])
    expect(hidingSwitches(shape, OPTION, ALL_OFF)).toEqual(['Show options'])
    expect(hidingSwitches(shape, UNTAGGED, ALL_OFF)).toEqual(['Show untagged'])
    expect(hidingSwitches(shape, TAGGED_DAY, ALL_OFF)).toEqual(['Show days'])
    expect(hidingSwitches(shape, TAGGED, ALL_OFF)).toEqual([])
  })

  it("lists two switches in the card's order", () => {
    // A day with no tag is untagged too.
    expect(hidingSwitches(shape, DAY, ALL_OFF)).toEqual(['Show untagged', 'Show days'])
    expect(SWITCH_ORDER).toEqual(['Show tags', 'Show options', 'Show untagged', 'Show days'])
  })

  it('names one switch alone when only it is off', () => {
    expect(hidingSwitches(shape, DAY, { ...ALL_ON, showDays: false })).toEqual(['Show days'])
    expect(hidingSwitches(shape, DAY, { ...ALL_ON, showUntagged: false })).toEqual(['Show untagged'])
    expect(hidingSwitches(shape, TAG, { ...ALL_ON, showOptions: false })).toEqual([])
  })

  it('names none with every switch on', () => {
    for (let i = 0; i < shape.slots.length; i++) expect(hidingSwitches(shape, i, ALL_ON)).toEqual([])
  })
})

describe('hiddenBy', () => {
  const shape = shapeOfSorts()

  it('hides a node exactly when a switch names it, in every setting of the four', () => {
    for (let bits = 0; bits < 16; bits++) {
      const v: Visibility = {
        showTags: (bits & 1) !== 0,
        showOptions: (bits & 2) !== 0,
        showUntagged: (bits & 4) !== 0,
        showDays: (bits & 8) !== 0,
      }
      for (let i = 0; i < shape.slots.length; i++) {
        const names = hidingSwitches(shape, i, v)
        expect(hiddenBy(shape, i, v)).toBe(names.length > 0)
        expect(names).toEqual(SWITCH_ORDER.filter((name) => names.includes(name)))
      }
    }
  })
})

describe('isMuted and tagName', () => {
  const shape = shapeOfSorts()

  it('mutes a block or a day with no tag, never a tag', () => {
    expect([TAG, OPTION, UNTAGGED, DAY, TAGGED, TAGGED_DAY].map((i) => isMuted(shape, i))).toEqual([false, false, true, true, false, false])
  })

  it("names a node's tag, null for none", () => {
    expect(tagName(shape, TAG)).toBe('recipe')
    expect(tagName(shape, OPTION)).toBe('status')
    expect(tagName(shape, UNTAGGED)).toBeNull()
  })
})

describe('loadSwitches', () => {
  beforeEach(() => {
    localStorage.clear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('gives the defaults with nothing kept', () => {
    expect(loadSwitches()).toEqual(DEFAULT_SWITCHES)
  })

  it('gives the defaults for a value that is no JSON', () => {
    localStorage.setItem(SWITCHES_KEY, '{not json')
    expect(loadSwitches()).toEqual(DEFAULT_SWITCHES)
  })

  it('gives the defaults when the storage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage unavailable')
      },
    })
    expect(loadSwitches()).toEqual(DEFAULT_SWITCHES)
  })

  it('takes the switches a partial object holds, and the defaults for the rest', () => {
    localStorage.setItem(SWITCHES_KEY, JSON.stringify({ showTags: true, showDays: 'no', panelOpen: false, other: true }))
    expect(loadSwitches()).toEqual({ ...DEFAULT_SWITCHES, showTags: true, panelOpen: false })
  })

  it('ignores Show links kept off by an earlier version, and keeps Show properties off', () => {
    localStorage.setItem(SWITCHES_KEY, JSON.stringify({ showLinks: false }))
    expect(loadSwitches()).toEqual(DEFAULT_SWITCHES)
    expect(DEFAULT_SWITCHES.showProperties).toBe(true)
    localStorage.setItem(SWITCHES_KEY, JSON.stringify({ showProperties: false }))
    expect(loadSwitches().showProperties).toBe(false)
  })

  it('hands out a copy, so a change leaves the defaults alone', () => {
    const switches = loadSwitches()
    switches.showTags = !DEFAULT_SWITCHES.showTags
    expect(loadSwitches().showTags).toBe(DEFAULT_SWITCHES.showTags)
  })
})
