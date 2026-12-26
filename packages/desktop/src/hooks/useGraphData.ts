import { useContext, useEffect, useRef, useState } from 'react'
import type { GraphDelta } from '@aleph/shared'
import { GRAPH_CHUNK, GRAPH_EDGE_WORDS, GRAPH_NODE_WORDS, present } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { GRAPH_SETTLED_MS, onGraphDelta } from '../services/graph-changes.js'
import { graphLineService } from '../services/graph-line-service.js'
import { PROPERTY_DEFINITIONS_TOPIC } from '../services/data-version-bridge.js'
import { DataVersionContext, useTopicVersion } from '../contexts/DataVersion.js'
import { shownText, subscribeShownText } from '../lib/shown-text.js'
import { GraphLines } from '../lib/graph-lines.js'
import { GraphNames } from '../lib/graph-names.js'
import { HeldGraph, heldRecords, shapeOf, type GraphShape } from '../lib/held-graph.js'
import { useShownCheck } from '../lib/shown-check.js'

/**
 * The graph's shape, from the window's copy of the kept graph (EA14b,
 * docs/plans/ea14-the-graph-at-a-million.md, §1): opened from its chunks,
 * then kept by each change set's graph part. Nothing reads the whole graph
 * after a write. While the view is hidden (`shown` false, the graph kept
 * mounted) the parts are taken and the shape is made at the next show;
 * while it shows, once the writes pause, as the whole read was, so a word
 * typed beside it builds no scene. A part that moves only places, or names
 * a label, keeps the shape it has, so the scene isn't built again under a
 * drag; Reset layout bumps `graph`, and the graph opens again.
 *
 * The shape holds no id or label (EA14d, part 3): the Graph reads them by
 * slot as it needs them (`names`), and what each line is (`lines`,
 * docs/plans/graph-line-names.md), and a part forgets the ones it changed.
 */
export function useGraphData(shown = true) {
  const version = useTopicVersion('graph')
  const [data, setData] = useState<GraphShape | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { subscribe } = useContext(DataVersionContext)
  // A label holding a formula in its node's sentence shows its value (#1641).
  const [names] = useState(() => new GraphNames(slots => localDataService.graphNames(slots), undefined, (id, label) => shownText(id, label, subscribe)))
  const [lines] = useState(() => new GraphLines(slots => graphLineService.lines(slots)))
  // A field renamed, or its name at the other end: every line's names are read again.
  const definitions = useTopicVersion(PROPERTY_DEFINITIONS_TOPIC)
  useEffect(() => { lines.forgetAll() }, [lines, definitions])
  useEffect(() => subscribeShownText(() => { names.relabel() }), [names])
  const copyRef = useRef<GraphCopy | null>(null)
  const shownRef = useRef(shown)
  shownRef.current = shown

  useEffect(() => {
    const copy = new GraphCopy(
      names,
      lines,
      next => {
        setData(next)
        setLoading(false)
      },
      err => {
        console.error('[graph] the graph could not be opened:', err)
        setError(String((err as Error | undefined)?.message ?? err))
        setLoading(false)
      },
      () => shownRef.current,
    )
    copyRef.current = copy
    const off = onGraphDelta((seq, delta, all) => copy.take(seq, delta, all))
    return () => {
      off()
      copy.close()
      copyRef.current = null
    }
  }, [names, lines])

  // Opened at mount and again at each `graph` bump: a Reset layout.
  useEffect(() => {
    setError(null)
    copyRef.current?.open()
  }, [version])

  // Made at the show when parts came while hidden.
  useEffect(() => {
    if (shown) copyRef.current?.show()
  }, [shown])

  // The window's check (EA6): the copy, as the change sets kept it, against
  // the kept graph opened fresh.
  useShownCheck(
    () => (copyRef.current?.opened() === true ? 'the kept graph' : null),
    () => localDataService.openGraph().then(open => heldRecords(new HeldGraph(open))),
    { toJSON: () => copyRef.current?.records() ?? null },
  )

  return { data, names, lines, loading, error }
}

/** The window's copy. */
class GraphCopy {
  closed = false
  private held: HeldGraph | null = null
  /** The parts heard while an open is out, taken once it lands. */
  private waiting: Array<[seq: number, delta: GraphDelta | null, all: boolean]> | null = null
  /** Parts changed what the shape holds since it was last made. */
  private stale = false
  /** The shape is made once the writes pause, */
  private pause: ReturnType<typeof setTimeout> | null = null
  /** or at once, after an open or a show. */
  private urgent = false

  constructor(
    private readonly names: GraphNames,
    private readonly lines: GraphLines,
    private readonly emit: (shape: GraphShape) => void,
    private readonly fail: (err: unknown) => void,
    private readonly shown: () => boolean,
  ) {}

  /** Whether the copy is open, and no open is out. */
  opened(): boolean {
    return this.held !== null && this.waiting === null
  }

  /** The copy's records, for the window's check; null before it opens. */
  records(): ReturnType<typeof heldRecords> | null {
    return this.opened() ? heldRecords(present(this.held)) : null
  }

  close(): void {
    this.closed = true
    if (this.pause !== null) clearTimeout(this.pause)
    this.pause = null
  }

  open(): void {
    const waiting: NonNullable<GraphCopy['waiting']> = []
    this.waiting = waiting
    void localDataService
      .openGraph()
      .then(open => {
        if (this.closed || this.waiting !== waiting) return
        // Opened whole, a slot may hold another node than it did.
        if (this.held !== null) {
          this.names.forgetAll()
          this.lines.forgetAll()
        }
        this.held = new HeldGraph(open)
        this.waiting = null
        this.stale = true
        this.urgent = true
        for (const [seq, delta, all] of waiting) this.take(seq, delta, all)
        this.flush()
      })
      .catch((err: unknown) => {
        if (!this.closed) this.fail(err)
      })
  }

  /** A change set's graph part. */
  take(seq: number, delta: GraphDelta | null, all: boolean): void {
    if (this.waiting !== null) {
      this.waiting.push([seq, delta, all])
      return
    }
    const held = this.held
    if (held === null || seq <= held.seq) return
    if (all || delta === null) {
      if (all) this.open()
      return
    }
    // What the shape holds that the part changes: a node made, gone or
    // retagged, an edge, a tag. Places alone change the copy and nothing
    // shown: a scene built again under a drag would drop it, and the canvas
    // keeps its own. A label changes no shape; its name is read again.
    let shape = delta.edges.length > 0 || delta.tags.length > 0
    const renamed: number[] = [...delta.labels]
    for (let i = 0; i < delta.nodes.length; i += 5) {
      const slot = present(delta.nodes[i])
      const at = slot * GRAPH_NODE_WORDS
      const was = slot < held.nodeSlots ? present(held.nodes[at]) : 0
      if (was !== delta.nodes[i + 1] || (slot < held.nodeSlots ? held.nodes[at + 1] : -1) !== delta.nodes[i + 2]) shape = true
      if (was !== delta.nodes[i + 1]) renamed.push(slot)
    }
    // A chunk sent whole, for a run's places, holds its slots' records too.
    for (const [chunk, data] of delta.chunks ?? []) {
      const words = new Int32Array(data.slice().buffer)
      for (let k = 0; k < words.length / GRAPH_NODE_WORDS; k++) {
        const slot = chunk * GRAPH_CHUNK + k
        const at = slot * GRAPH_NODE_WORDS
        const was = slot < held.nodeSlots ? present(held.nodes[at]) : 0
        const kind = present(words[k * GRAPH_NODE_WORDS])
        if (was !== kind || (kind !== 0 && held.nodes[at + 1] !== words[k * GRAPH_NODE_WORDS + 1])) shape = true
        if (was !== kind) renamed.push(slot)
      }
    }
    if (!held.apply(seq, delta)) {
      this.open()
      return
    }
    if (renamed.length > 0) this.names.forget(renamed)
    this.forgetLines(held, delta, renamed)
    if (shape) this.stale = true
    this.flush()
  }

  /** The lines a part may have changed: those it names, and those leaving a node it names. */
  private forgetLines(held: HeldGraph, delta: GraphDelta, named: readonly number[]): void {
    const slots: number[] = []
    for (let i = 0; i < delta.edges.length; i += 4) slots.push(present(delta.edges[i]))
    if (slots.length > 0) this.lines.forget(slots)
    const ends = new Set(named)
    if (ends.size > 0) this.lines.forgetFrom(ends, slot => held.edges[slot * GRAPH_EDGE_WORDS] ?? -1)
    if (!this.lines.watched) return
    // The card hides lines the window hasn't read: each leaving a node named.
    if (ends.size > 0) {
      for (let at = 0; at < held.edges.length; at += GRAPH_EDGE_WORDS) if (ends.has(present(held.edges[at]))) slots.push(at / GRAPH_EDGE_WORDS)
    }
    this.lines.changed(slots)
  }

  show(): void {
    this.urgent = true
    this.flush()
  }

  /** The shape made where it's shown: once the writes pause, or at once after an open or a show. */
  private flush(): void {
    if (!this.stale || this.held === null || !this.shown()) return
    if (this.pause !== null) clearTimeout(this.pause)
    this.pause = null
    if (!this.urgent) {
      this.pause = setTimeout(() => {
        this.pause = null
        this.urgent = true
        if (!this.closed) this.flush()
      }, GRAPH_SETTLED_MS)
      return
    }
    this.urgent = false
    this.stale = false
    this.emit(shapeOf(this.held))
  }
}
