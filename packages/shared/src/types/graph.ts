export type GraphNodeKind = 'block' | 'tag'

export type GraphEdgeKind = 'link' | 'supertag'

/**
 * Which of the blocks asked about the graph draws, and as which node: a
 * block node by its own id, a tag's block by its tag's node (`tag:<name>`)
 * while some block carries the tag, null for a block in no graph, whatever
 * the graph's switches say: "Show in graph" isn't offered for it.
 */
export interface GraphMembership {
  nodeOf: Record<string, string | null>
}

// The Graph kept in the index (EA14b, docs/plans/ea14-the-graph-at-a-million.md,
// §1): each node a slot, each edge a slot, read in chunks of numbers.

/** Slots a chunk holds, of nodes or of edges. */
export const GRAPH_CHUNK = 16_384

/**
 * A node slot's record, four 32-bit words: its kind (`GRAPH_NODE_*`), the
 * index of its tag in the graph's tags (a block's first tag, a tag node's
 * own; -1 for none), and its saved place as two floats, NaN when it has none.
 */
export const GRAPH_NODE_WORDS = 4
export const GRAPH_NODE_EMPTY = 0
export const GRAPH_NODE_BLOCK = 1
export const GRAPH_NODE_TAG = 2
/** A calendar day: the card's Show days hides it with its edges. */
export const GRAPH_NODE_DAY = 3
/**
 * A fixed field's option: an untagged row a definition's `Options` holds,
 * to two levels (docs/plans/graph-values.md). The card's Show options hides
 * it with its edges.
 */
export const GRAPH_NODE_OPTION = 4

/** An edge slot's record, three 32-bit words: its source's slot, its target's, and its kind (`GRAPH_EDGE_*`). */
export const GRAPH_EDGE_WORDS = 3
export const GRAPH_EDGE_EMPTY = 0
export const GRAPH_EDGE_LINK = 1
export const GRAPH_EDGE_SUPERTAG = 2

/** The kept graph as a window opens it. */
export interface GraphOpen {
  /** The last change set the read holds: the window takes those after it. */
  seq: number
  /** One past the highest node slot, and edge slot, in use. */
  nodeSlots: number
  edgeSlots: number
  /** The tags by index. */
  tags: string[]
  /** Chunks of `GRAPH_CHUNK` node records, in order, as `Int32Array` words (places as `Float32Array` on the same bytes). */
  nodes: Uint8Array[]
  /** Chunks of `GRAPH_CHUNK` edge records, in order, as `Int32Array` words. */
  edges: Uint8Array[]
}

/**
 * What a change set changed of the kept graph: each slot as it is now, so a
 * window applies it however many it missed of the same slot.
 */
export interface GraphDelta {
  /** Node slots, five numbers each: slot, kind, tag, x, y (NaN for no place). */
  nodes: number[]
  /** Edge slots, four numbers each: slot, source, target, kind. */
  edges: number[]
  /** Node slots whose label may read otherwise. */
  labels: number[]
  /** Tags new to the graph's tags, by index. */
  tags: Array<[index: number, tag: string]>
  /** The graph was built again: the window opens it whole. */
  whole?: true
  /**
   * Node chunks as they're stored, each whole, as an open reads them: a run
   * of the whole graph's places saved (EA14d, part 5). A window copies each
   * in after `nodes`.
   */
  chunks?: Array<[chunk: number, data: Uint8Array]>
}

/** The nodes "Find a node" found (EA14c): by slot, ascending, with their ids. */
export interface GraphFound {
  slots: number[]
  ids: string[]
}

/** Node slots' ids and labels, as asked. */
export interface GraphNames {
  slots: number[]
  ids: Array<string | null>
  labels: Array<string | null>
}

/** A field on a line of the Graph (docs/plans/graph-line-names.md): the line's source holds it, its target is the value. */
export interface GraphLineField {
  /** Its definition's id, or `key:` and its key for one of a single block's own. */
  id: string
  name: string
  /** The name its other end gives it, null for none: the one the holder's tag sets, else the field's. */
  inverse: string | null
}

/** What joins a line's two nodes: the fields, and whether a link in text or a placement does too. */
export interface GraphLine {
  fields: GraphLineField[]
  linked: boolean
}

/** Link lines by edge slot, as asked: null for a slot no link holds. */
export interface GraphLines {
  slots: number[]
  lines: Array<GraphLine | null>
}

/** What the Graph's card leaves out of the lines: the fields unticked, by id, and every field's with Show properties off. */
export interface GraphLineFilter {
  fields: string[]
  properties: boolean
}

/** The lines read whole: each field that draws one with how many, by name, the edge slots `GraphLineFilter` hides, ascending, and which of the filter's fields are gone for good. */
export interface GraphLinesWhole {
  fields: Array<{ id: string; name: string; count: number }>
  hidden: number[]
  gone: string[]
}

/** Edge slots a call of `graph_lines` reads at most. */
export const GRAPH_LINES_MOST = 2_000

/**
 * Whether the card's filter hides a line: no link in text joins the pair,
 * since links always show, and every field on it is unticked, or Show
 * properties is off.
 */
export function lineHidden(fields: readonly string[], linked: boolean, off: ReadonlySet<string>, properties: boolean): boolean {
  if (linked) return false
  return !properties || fields.every((id) => off.has(id))
}

/**
 * Places a window found for node slots (EA14d, part 3): the window holds
 * the graph by slot, and the main process saves each place under the id
 * its slot holds. `seq` is the last change set the window's copy held when
 * it found them: a slot whose node another took since then keeps no place
 * from it.
 */
export interface GraphPlaces {
  seq: number
  slots: number[]
  x: number[]
  y: number[]
  /**
   * A run of the whole graph's places (EA14d, part 5): kept as its layout,
   * by slot, and never in the shared document. Absent, a drag's: each a
   * node's own place, which the document keeps.
   */
  whole?: true
  /**
   * A settle's (E84): the slots a person placed (a drop's node dragged and
   * the nodes pushed from under it; none for an open's) are saved as own
   * places. Every other slot is a node the settle moved: its own place where
   * it holds one, else its layout place. Absent: a drag's, each an own place.
   */
  hand?: number[]
}

/** The slots of the nodes asked by id: null for an id the graph draws no node for. */
export interface GraphSlots {
  slots: Array<number | null>
}
