// The Graph kept in the index (EA14b, docs/plans/ea14-the-graph-at-a-million.md,
// §1).
//
// The graph is its edges: a block is a node while it carries a tag (an edge
// to its tag's node) or ends a link the graph keeps, and a tag is a node
// while a block carries it, so a node is kept while an edge ends at it. Each
// node and each edge holds a slot, a slot left given to the next one in, and
// chunks of their records (`GRAPH_CHUNK`, `@aleph/shared`) are kept beside
// the rows, which a window opens in a few milliseconds at a million nodes.
//
// Migration v24's triggers log every block whose edges a write can change
// into `graph_pending`, on every connection that writes, every block whose
// text changed in its words alone (its label), and every node whose place
// was saved, so the log outlives a close and holds what an open's own
// passes wrote. `settleGraph` applies it: whatever reads the graph settles
// first, and so does each change set before it goes out (`../change-sets.ts`).
// A logged block's edges are read again (`edgesFrom`, and `linksTo` when its
// links in can have changed), by the rule `projectGraph` applies to every
// block at once, each by a lookup. A load
// rests the triggers and builds the graph after its rows (`buildGraph`), and
// so does the first settle of an index made before v24. What each settle
// changed waits, per connection, for the next change set (`takeGraphDelta`).
// `graph-kept.test.ts` holds the kept graph to a whole projection after each
// write of a walk, and a window's copy, kept by the change sets, to it.
//
// A value that lives only in its field draws no node: its links are its
// holders' (`drawnAs`, docs/plans/graph-values.md). `graph_folded` keeps
// each such value with its holders, as the last settle read them, so a
// settle that finds one changed reads again the rows it was drawn as and
// the rows it is drawn as now.
//
// A node's place (EA14d, part 5) is its own, `graph_node_positions`, where it
// has one: what a person placed, a drag's node and the nodes a drop pushed
// from under it, which the shared document keeps. Else it is its layout's,
// `graph_layout`, by slot: a run of the whole graph's places, and the
// neighbours a drop's settle moved (E84), which the document never holds. A
// neighbour that holds an own place keeps being saved as its own. The saves
// are in `graph-place-saves.ts`. A node let go keeps its layout place as its
// own, for when it comes back, as a node's own place always is kept; the
// graph built again carries the layout by id.

import type { Database } from 'better-sqlite3'
import type { GraphDelta, GraphMembership, GraphNames, GraphOpen, GraphSlots } from '@aleph/shared'
import { CODE_KIND,
  DAYS_BLOCK_ID,
  FIELDS_KIND,
  GRAPH_CHUNK,
  GRAPH_EDGE_LINK,
  GRAPH_EDGE_SUPERTAG,
  GRAPH_EDGE_WORDS,
  GRAPH_NODE_BLOCK,
  GRAPH_NODE_DAY,
  GRAPH_NODE_OPTION,
  GRAPH_NODE_TAG,
  GRAPH_NODE_WORDS,
  OPTIONS_KIND,
  TAGS_BLOCK_ID,
  placeGroup, present, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { restTriggers } from '../db/triggers.js'
import { fieldHolders, inFieldSql } from './node-places.js'
import { dayIso } from './calendar-blocks.js'
import type { Ctx } from './context.js'
import { DATE_FIELD_SQL } from './date-values.js'
import {
  blockNodeLabel,
  dateValueDays,
  dayLabel,
  drawnAs,
  extractInlineLinkTargets,
  foldedInto,
  isAnchor,
  isPureMentionBlock,
  projectGraph,
  tagNodeId,
  tagNodeLabel,
} from './graph.js'

/** The two kinds of slot, as `graph_free` and `graph_chunks` name them. */
export const NODES = 0
const EDGES = 1
const UNPLACE = 'DELETE FROM graph_node_positions WHERE node_id = ?'
export const TAG_PREFIX = 'tag:'

/** The slots each connection's settles changed, for its next change set. */
interface Outgoing {
  nodes: Set<number>
  edges: Set<number>
  labels: Set<number>
  tags: Map<number, string>
  whole: boolean
  /** Node slots given to a node, or let go: another node's, for a window that hasn't heard. */
  born: Set<number>
  /** Node chunks a run's places were written into, sent whole. */
  chunks: Set<number>
  /** Node slots a drop's settle wrote places into, in their chunks: sent a record each, read from the chunks. */
  placed: Set<number>
}

const outgoing = new WeakMap<Database, Outgoing>()

function outgoingOf(db: Database): Outgoing {
  let out = outgoing.get(db)
  if (out === undefined) {
    out = { nodes: new Set(), edges: new Set(), labels: new Set(), tags: new Map(), whole: false, born: new Set(), chunks: new Set(), placed: new Set() }
    outgoing.set(db, out)
  }
  return out
}

/**
 * Which change set carried each node slot's last change of node, per
 * connection, so places a window found by slot are saved only where its
 * copy held the node the slot holds now (EA14d, part 3; `saveGraphPlaces`).
 * In memory: a new connection opens with every window told to read
 * everything, and the sender's floor (`everythingSeq`) covers it.
 */
interface Carried {
  /** Slot → the change set that carried its last change of node. */
  at: Map<number, number>
  /** The change set that carried the graph built again: an older copy holds no slot. */
  whole: number
}

const carried = new WeakMap<Database, Carried>()

function carriedOf(db: Database): Carried {
  let c = carried.get(db)
  if (c === undefined) {
    c = { at: new Map(), whole: 0 }
    carried.set(db, c)
  }
  return c
}

/** The log's triggers taken off for a load; the function puts them back. */
export function restGraphTriggers(db: Database): () => void {
  return restTriggers(db, 'graph_pending_*')
}

/** The writing connections whose graph isn't kept: the Graph off on this computer. */
const notKept = new WeakSet<Database>()

/**
 * Whether the graph is kept as the writes come (Settings › Features, your
 * answers of 2026-11-18): off, nothing settles it and its log is let go, so a
 * write does none of the graph's work but the log's triggers; on again, it is
 * built from the index, each node at its layout place, its change set
 * carrying it whole.
 */
export function keepGraph(db: Database, on: boolean): void {
  if (on !== notKept.has(db)) return
  if (!on) {
    notKept.add(db)
    statement(db, 'DELETE FROM graph_pending').run()
    return
  }
  notKept.delete(db)
  db.transaction(() => { buildGraph(db) })()
}

/** Whether writes are logged that the graph hasn't settled: a change set is owed to the windows. */
export function graphOwed(db: Database): boolean {
  if (notKept.has(db)) return false
  // A run's places go out without the log: written by slot (EA14d, part 5).
  const out = outgoing.get(db)
  if (out !== undefined && (out.chunks.size > 0 || out.placed.size > 0 || out.nodes.size > 0 || out.edges.size > 0)) return true
  return statement(db, 'SELECT EXISTS (SELECT 1 FROM graph_pending)', { pluck: true }).get() === 1
}

/**
 * The graph brought up to the writes logged since it was last settled. A
 * read-only connection reads it as the writing one last settled it, which it
 * does before each change set goes out.
 */
export function settleGraph(db: Database): void {
  if (db.readonly) return
  if (notKept.has(db)) {
    if (statement(db, 'SELECT EXISTS (SELECT 1 FROM graph_pending)', { pluck: true }).get() === 1) statement(db, 'DELETE FROM graph_pending').run()
    return
  }
  if (statement(db, 'SELECT EXISTS (SELECT 1 FROM graph_pending)', { pluck: true }).get() !== 1) return
  db.transaction(() => {
    const logged = statement(db, 'SELECT kind, id FROM graph_pending', { raw: true }).all() as Array<[string, string]>
    statement(db, 'DELETE FROM graph_pending').run()
    if (logged.some(([kind]) => kind === 'all')) {
      buildGraph(db)
      return
    }
    const keep = new Keep(db, outgoingOf(db))
    const blocks = new Set(logged.filter(([kind]) => kind === 'b').map(([, id]) => id))
    // A value that lives only in its field, now or at the last settle, is
    // drawn as the rows holding it: each is read again, its links in too.
    // Every row it was drawn as is read before the record changes.
    const forced = new Set<string>()
    const values = [...blocks].filter(id => keep.folded(id) || keep.wasFolded(id))
    for (const id of values) for (const row of [...keep.drawnBefore(id), ...keep.drawn(id)]) forced.add(row)
    for (const id of values) keep.recordFolded(id)
    for (const id of forced) blocks.add(id)
    // Whether each ended a link is read before any is read again: one
    // settled first can link to another.
    const ended = new Set([...blocks].filter(id => keep.endedOne(id)))
    for (const id of blocks) keep.dates(id)
    const redated = new Set([...blocks].filter(id => keep.day(id)))
    for (const id of blocks) keep.block(id, ended.has(id), redated.has(id) || forced.has(id))
    for (const [kind, id] of logged) if (kind === 'p') keep.placed(id)
    keep.finish([...blocks], logged.filter(([kind]) => kind === 'l').map(([, id]) => id))
  })()
}

/**
 * The graph made again from the index, the log emptied: after a load, and at
 * the first settle of an index made before the graph was kept.
 */
export function buildGraph(db: Database): void {
  // The layout's places by id, for the slots the graph is made with.
  const layout = new Map<string, [number, number]>()
  for (const [id, x, y] of statement(db, 'SELECT n.id, l.x, l.y FROM graph_layout l JOIN graph_nodes n ON n.slot = l.slot', { raw: true }).all() as Array<
    [string, number, number]
  >) {
    layout.set(id, [x, y])
  }
  for (const table of ['graph_nodes', 'graph_edges', 'graph_free', 'graph_chunks', 'graph_layout', 'graph_tags', 'graph_dates', 'graph_days', 'graph_folded', 'graph_pending'] as const) {
    statement(db, `DELETE FROM ${table}`).run()
  }
  const graph = projectGraph(db)
  // A node the graph draws no more keeps its layout place as its own, for
  // when it comes back, as a node let go does (`Keep.finish`); the prune
  // below takes those whose block or tag is gone.
  const drawn = new Set<string>(graph.blockNodeIds)
  for (const tag of graph.tagSet) drawn.add(tagNodeId(tag))
  const keepOwn = db.prepare('INSERT OR IGNORE INTO graph_node_positions (node_id, x, y, updated_at) VALUES (?, ?, ?, ?)')
  const now = clockNow()
  for (const [id, [x, y]] of layout) if (!drawn.has(id)) keepOwn.run(id, x, y, now)
  // The saved places of nodes that are gone: a block no longer in the
  // index, or a tag that no block carries and no tag block names. A live
  // block merely off the graph keeps its place for when it comes back; a
  // trashed one is still in the index, so an undo finds it where it was.
  db.prepare(
    `DELETE FROM graph_node_positions
       WHERE node_id NOT IN (SELECT id FROM blocks)
         AND node_id NOT IN (SELECT 'tag:' || tag FROM block_tags)
         AND node_id NOT IN (SELECT 'tag:' || b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ?)`,
  ).run(TAGS_BLOCK_ID)
  // A value that lives only in its field draws no node, and keeps no place.
  const addFolded = db.prepare('INSERT INTO graph_folded (id, holder) VALUES (?, ?)')
  const unplace = db.prepare(UNPLACE)
  for (const [value, holders] of graph.folded) {
    for (const holder of new Set(holders)) addFolded.run(value, holder)
    unplace.run(value)
  }
  db.prepare("DELETE FROM graph_pending WHERE kind = 'p'").run()

  const addDate = db.prepare('INSERT OR IGNORE INTO graph_dates (day, owner) VALUES (?, ?)')
  for (const [owner, value] of statement(db, `SELECT bp.block_id, bpv.value FROM block_property_values bpv JOIN block_properties bp ON bp.id = bpv.property_id
        WHERE ${DATE_FIELD_SQL} AND bpv.value != ''`, { raw: true })
    .all() as Array<[string, string]>) {
    for (const iso of dateValueDays(value)) addDate.run(iso, owner)
  }

  const addDay = db.prepare('INSERT OR IGNORE INTO graph_days (day, id) VALUES (?, ?)')
  for (const [id, heading] of graph.days) {
    const iso = dayIso(heading)
    if (iso !== null) addDay.run(iso, id)
  }

  const tags = new Map<string, number>()
  const tagIndex = (tag: string): number => {
    let index = tags.get(tag)
    if (index === undefined) {
      index = tags.size
      tags.set(tag, index)
    }
    return index
  }
  const dayNodes = new Set<string>()
  for (const [id, heading] of graph.days) if (dayLabel(heading) !== null) dayNodes.add(id)

  const slots = new Map<string, number>()
  const nodes: Array<[id: string, kind: number, tag: number]> = []
  for (const id of graph.blockNodeIds) {
    const first = graph.blockFirstTag.get(id)
    slots.set(id, nodes.length)
    const kind = dayNodes.has(id) ? GRAPH_NODE_DAY : graph.options.has(id) ? GRAPH_NODE_OPTION : GRAPH_NODE_BLOCK
    nodes.push([id, kind, first === undefined ? -1 : tagIndex(first)])
  }
  for (const tag of graph.tagSet) {
    const id = tagNodeId(tag)
    slots.set(id, nodes.length)
    nodes.push([id, GRAPH_NODE_TAG, tagIndex(tag)])
  }
  const edges: Array<[source: number, target: number, kind: number]> = []
  for (const [a, b] of graph.linkEdges) edges.push([present(slots.get(a)), present(slots.get(b)), GRAPH_EDGE_LINK])
  for (const [a, t] of graph.supertagEdges) edges.push([present(slots.get(a)), present(slots.get(t)), GRAPH_EDGE_SUPERTAG])

  const addTag = db.prepare('INSERT INTO graph_tags (idx, tag) VALUES (?, ?)')
  for (const [tag, index] of tags) addTag.run(index, tag)
  const addNode = db.prepare('INSERT INTO graph_nodes (slot, id, kind, tag, grp) VALUES (?, ?, ?, ?, ?)')
  nodes.forEach(([id, kind, tag], slot) => addNode.run(slot, id, kind, tag, placeGroup(id)))
  const addEdge = db.prepare('INSERT INTO graph_edges (slot, source, target, kind) VALUES (?, ?, ?, ?)')
  edges.forEach(([source, target, kind], slot) => addEdge.run(slot, source, target, kind))
  const addLayout = db.prepare('INSERT INTO graph_layout (slot, x, y) VALUES (?, ?, ?)')
  nodes.forEach(([id], slot) => {
    const place = layout.get(id)
    if (place !== undefined) addLayout.run(slot, place[0], place[1])
  })

  // A node's own place over its layout's.
  const places = new Map(layout)
  for (const [id, x, y] of statement(db, 'SELECT node_id, x, y FROM graph_node_positions', { raw: true }).all() as Array<[string, number, number]>) {
    places.set(id, [x, y])
  }
  const writeChunk = db.prepare('INSERT OR REPLACE INTO graph_chunks (part, chunk, data) VALUES (?, ?, ?)')
  for (let chunk = 0; chunk * GRAPH_CHUNK < nodes.length; chunk++) {
    const bytes = new Uint8Array(GRAPH_CHUNK * GRAPH_NODE_WORDS * 4)
    const words = new Int32Array(bytes.buffer)
    const floats = new Float32Array(bytes.buffer)
    const end = Math.min(nodes.length, (chunk + 1) * GRAPH_CHUNK)
    for (let slot = chunk * GRAPH_CHUNK; slot < end; slot++) {
      const [id, kind, tag] = present(nodes[slot])
      const at = (slot - chunk * GRAPH_CHUNK) * GRAPH_NODE_WORDS
      const place = places.get(id)
      words[at] = kind
      words[at + 1] = tag
      floats[at + 2] = place === undefined ? NaN : place[0]
      floats[at + 3] = place === undefined ? NaN : place[1]
    }
    writeChunk.run(NODES, chunk, bytes)
  }
  for (let chunk = 0; chunk * GRAPH_CHUNK < edges.length; chunk++) {
    const words = new Int32Array(GRAPH_CHUNK * GRAPH_EDGE_WORDS)
    const end = Math.min(edges.length, (chunk + 1) * GRAPH_CHUNK)
    for (let slot = chunk * GRAPH_CHUNK; slot < end; slot++) {
      const at = (slot - chunk * GRAPH_CHUNK) * GRAPH_EDGE_WORDS
      words.set(present(edges[slot]), at)
    }
    writeChunk.run(EDGES, chunk, new Uint8Array(words.buffer))
  }

  const out = outgoingOf(db)
  out.nodes.clear()
  out.edges.clear()
  out.labels.clear()
  out.tags.clear()
  out.born.clear()
  out.chunks.clear()
  out.whole = true
}

/** A block's own rows, as the graph's rule reads them; null for no block. */
interface Facts {
  content: string
  kind: string | null
  trashed: boolean
  /** Its tags, the first-made first: the first decides its node's colour. */
  tags: string[]
  /** It has a place in the outline. */
  placed: boolean
  /** A field's value names it. */
  value: boolean
}

/** One settle's work: the blocks logged read again, the slots changed written to their chunks. */
class Keep {
  private readonly facts = new Map<string, Facts | null>()
  /** Node slots whose edges changed, or that were made: kept or let go at the end. */
  private readonly touched = new Set<number>()
  /** Edge slots written. */
  private readonly edgesWritten = new Set<number>()
  /** Node slots whose record or place changed. */
  private readonly nodesWritten = new Set<number>()

  constructor(
    private readonly db: Database,
    private readonly out: Outgoing,
  ) {}

  private factsOf(id: string): Facts | null {
    let f = this.facts.get(id)
    if (f !== undefined) return f
    const row = statement(
      this.db,
      `SELECT content, kind, EXISTS (SELECT 1 FROM trash WHERE block_id = b.id) AS trashed,
              EXISTS (SELECT 1 FROM placements WHERE block_id = b.id) AS placed,
              ${inFieldSql('b.id')} AS value
         FROM blocks b WHERE id = ?`,
    ).get(id) as { content: string; kind: string | null; trashed: number; placed: number; value: number } | undefined
    f =
      row === undefined
        ? null
        : {
            content: row.content,
            kind: row.kind,
            trashed: row.trashed === 1,
            placed: row.placed === 1,
            value: row.value === 1,
            tags: statement(this.db, 'SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag', { pluck: true }).all(id) as string[],
          }
    this.facts.set(id, f)
    return f
  }

  /** Whether a block can end a link the graph keeps: no anchor, in no trash, no fields container, no value drawn as its rows, no mention pill of no tag. */
  private ends(id: string): boolean {
    const f = this.factsOf(id)
    if (f === null || f.trashed || isAnchor(id) || f.kind === FIELDS_KIND || this.folded(id)) return false
    return f.kind === CODE_KIND || f.tags.length > 0 || !isPureMentionBlock(f.content)
  }

  /** Whether a block is a value that lives only in its field: no place in the outline, no tag, in no trash. */
  folded(id: string): boolean {
    const f = this.factsOf(id)
    return f !== null && f.value && !f.placed && !f.trashed && f.tags.length === 0
  }

  /** Whether the last settle found the block a value that lives only in its field. */
  wasFolded(id: string): boolean {
    return statement(this.db, 'SELECT 1 FROM graph_folded WHERE id = ? LIMIT 1', { pluck: true }).get(id) !== undefined
  }

  private readonly holders = new Map<string, string[]>()
  /** The rows whose fields name a block. */
  private holdersOf(id: string): string[] {
    let held = this.holders.get(id)
    if (held === undefined) {
      held = fieldHolders(this.db, id)
      this.holders.set(id, held)
    }
    return held
  }

  private readonly values = new Map<string, string[]>()
  /** The blocks a row's fields name. */
  private valuesOf(id: string): string[] {
    let named = this.values.get(id)
    if (named === undefined) {
      named = this.ids(
        `SELECT DISTINCT bpv.ref_block_id FROM block_properties bp JOIN block_property_values bpv ON bpv.property_id = bp.id
          WHERE bp.block_id = ? AND bpv.ref_block_id IS NOT NULL`,
        id,
      )
      this.values.set(id, named)
    }
    return named
  }

  /** The rows a block's links are drawn from and land on, as the index reads now. */
  drawn(id: string): string[] {
    return drawnAs(id, v => this.folded(v), v => this.holdersOf(v))
  }

  /** The rows a block's links were drawn as at the last settle, by its record. */
  drawnBefore(id: string): string[] {
    const held = (v: string) => this.ids('SELECT holder FROM graph_folded WHERE id = ?', v)
    return drawnAs(id, v => this.wasFolded(v), held)
  }

  /** A block's record as a value that lives only in its field, written again; such a value keeps no place. */
  recordFolded(id: string): void {
    statement(this.db, 'DELETE FROM graph_folded WHERE id = ?').run(id)
    if (!this.folded(id)) return
    for (const holder of this.holdersOf(id)) statement(this.db, 'INSERT INTO graph_folded (id, holder) VALUES (?, ?)').run(id, holder)
    statement(this.db, UNPLACE).run(id)
  }

  /** Whether an untagged row is a fixed field's option: under an `Options` container, to two levels, not by reference. */
  private isOption(id: string): boolean {
    return (
      statement(
        this.db,
        `SELECT 1 FROM placements p JOIN blocks c ON c.id = p.parent_id
          WHERE p.block_id = @id AND p.is_reference = 0 AND c.kind = '${OPTIONS_KIND}'
         UNION ALL
         SELECT 1 FROM placements p JOIN placements g ON g.block_id = p.parent_id AND g.is_reference = 0 JOIN blocks c ON c.id = g.parent_id
          WHERE p.block_id = @id AND p.is_reference = 0 AND c.kind = '${OPTIONS_KIND}'
         LIMIT 1`,
        { pluck: true },
      ).get({ id }) !== undefined
    )
  }

  /** Whether `id` sits where a calendar day does: under a month, under a year, under the Calendar. */
  private placedAsDay(id: string): boolean {
    return (
      statement(
        this.db,
        `SELECT 1 FROM placements d JOIN placements m ON m.block_id = d.parent_id JOIN placements y ON y.block_id = m.parent_id
          WHERE d.block_id = ? AND y.parent_id = ? LIMIT 1`,
        { pluck: true },
      ).get(id, DAYS_BLOCK_ID) !== undefined
    )
  }

  /** A block's Date values, by the days they fall in, read again. */
  dates(owner: string): void {
    statement(this.db, 'DELETE FROM graph_dates WHERE owner = ?').run(owner)
    const values = statement(
      this.db,
      `SELECT bpv.value FROM block_property_values bpv JOIN block_properties bp ON bp.id = bpv.property_id
        WHERE ${DATE_FIELD_SQL} AND bpv.value != '' AND bp.block_id = ?`,
      { pluck: true },
    ).all(owner) as string[]
    const add = statement(this.db, 'INSERT OR IGNORE INTO graph_dates (day, owner) VALUES (?, ?)')
    for (const value of values) for (const iso of dateValueDays(value)) add.run(iso, owner)
  }

  /** The date a block names as a calendar day, read again: whether it changed. */
  day(id: string): boolean {
    const was = statement(this.db, 'SELECT day FROM graph_days WHERE id = ?', { pluck: true }).get(id) as string | undefined
    const f = this.factsOf(id)
    const iso = f === null ? null : dayIso(f.content)
    const now = iso !== null && this.placedAsDay(id) ? iso : undefined
    if (was === now) return false
    statement(this.db, 'DELETE FROM graph_days WHERE id = ?').run(id)
    if (now !== undefined) statement(this.db, 'INSERT INTO graph_days (day, id) VALUES (?, ?)').run(now, id)
    return true
  }

  private ids(sql: string, ...params: unknown[]): string[] {
    return statement(this.db, sql, { pluck: true }).all(...params) as string[]
  }

  /**
   * The edges from a block, by the graph's rule: its tags, then each link
   * from its fields' nodes, its Date values' days, its text's links and its
   * reference placements to a block that can end one too, its own and those
   * of the values drawn as it, each to the rows its target is drawn as.
   */
  private edgesFrom(x: string): Array<[source: string, target: string, kind: number]> {
    const fx = this.factsOf(x)
    if (fx === null || fx.trashed || isAnchor(x) || this.folded(x)) return []
    const out: Array<[string, string, number]> = fx.tags.map(tag => [x, tagNodeId(tag), GRAPH_EDGE_SUPERTAG])
    if (!this.ends(x)) return out
    const seen = new Set<string>()
    const link = (target: string) => {
      for (const t of this.drawn(target)) {
        if (t === x || seen.has(t) || !this.ends(t)) continue
        seen.add(t)
        out.push([x, t, GRAPH_EDGE_LINK])
      }
    }
    for (const a of [x, ...foldedInto(x, v => this.folded(v), v => this.valuesOf(v))]) {
      const fa = present(this.factsOf(a))
      for (const t of this.valuesOf(a)) link(t)
      for (const t of this.ids('SELECT y.id FROM graph_dates o JOIN graph_days y ON y.day = o.day WHERE o.owner = ?', a)) link(t)
      if (fa.kind !== CODE_KIND) for (const t of extractInlineLinkTargets(fa.content)) link(t)
      for (const t of this.ids('SELECT block_id FROM placements WHERE parent_id = ? AND is_reference = 1', a)) link(t)
    }
    return out
  }

  /**
   * The links to a block that can end one, by the graph's rule: from the
   * fields naming it, the Date values falling on it, the texts linking to it
   * and its reference placements, each from a block that can end one too.
   */
  private linksTo(x: string): Array<[source: string, target: string, kind: number]> {
    if (!this.ends(x)) return []
    const out: Array<[string, string, number]> = []
    const seen = new Set<string>()
    const link = (source: string) => {
      for (const s of this.drawn(source)) {
        if (s === x || seen.has(s) || !this.ends(s)) continue
        seen.add(s)
        out.push([s, x, GRAPH_EDGE_LINK])
      }
    }
    for (const b of [x, ...foldedInto(x, v => this.folded(v), v => this.valuesOf(v))]) {
      for (const s of this.holdersOf(b)) link(s)
      for (const s of this.ids('SELECT o.owner FROM graph_days y JOIN graph_dates o ON o.day = y.day WHERE y.id = ?', b)) link(s)
      const linking = statement(
        this.db,
        `SELECT b.id, b.content FROM block_links l JOIN blocks b ON b.id = l.source_id
          WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block' AND IFNULL(b.kind, '') != ?`,
        { raw: true },
      ).all(b, CODE_KIND) as Array<[string, string]>
      for (const [s, content] of linking) if (extractInlineLinkTargets(content).includes(b)) link(s)
      for (const s of this.ids('SELECT parent_id FROM placements WHERE block_id = ? AND is_reference = 1 AND parent_id IS NOT NULL', b)) link(s)
    }
    return out
  }

  private slotOf(id: string): number | undefined {
    return statement(this.db, 'SELECT slot FROM graph_nodes WHERE id = ?', { pluck: true }).get(id) as number | undefined
  }

  private freeSlot(part: number, table: 'graph_nodes' | 'graph_edges'): number {
    const free = statement(this.db, 'SELECT slot FROM graph_free WHERE part = ? ORDER BY slot LIMIT 1', { pluck: true }).get(part) as
      | number
      | undefined
    if (free !== undefined) {
      statement(this.db, 'DELETE FROM graph_free WHERE part = ? AND slot = ?').run(part, free)
      return free
    }
    return statement(this.db, `SELECT COALESCE(MAX(slot), -1) + 1 FROM ${table}`, { pluck: true }).get() as number
  }

  private tagIndex(tag: string): number {
    const index = statement(this.db, 'SELECT idx FROM graph_tags WHERE tag = ?', { pluck: true }).get(tag) as number | undefined
    if (index !== undefined) return index
    const next = statement(this.db, 'SELECT COALESCE(MAX(idx), -1) + 1 FROM graph_tags', { pluck: true }).get() as number
    statement(this.db, 'INSERT INTO graph_tags (idx, tag) VALUES (?, ?)').run(next, tag)
    this.out.tags.set(next, tag)
    return next
  }

  /** A node's kind and tag, as its block or its tag reads now. */
  private recordOf(id: string): [kind: number, tag: number] {
    if (id.startsWith(TAG_PREFIX)) return [GRAPH_NODE_TAG, this.tagIndex(id.slice(TAG_PREFIX.length))]
    const f = this.factsOf(id)
    const first = f?.tags[0]
    const day = f !== null && dayLabel(f.content) !== null && this.placedAsDay(id)
    const option = !day && f !== null && first === undefined && this.isOption(id)
    return [day ? GRAPH_NODE_DAY : option ? GRAPH_NODE_OPTION : GRAPH_NODE_BLOCK, first === undefined ? -1 : this.tagIndex(first)]
  }

  /** The node's slot, made when it has none. */
  private nodeSlot(id: string): number {
    const held = this.slotOf(id)
    if (held !== undefined) return held
    const slot = this.freeSlot(NODES, 'graph_nodes')
    const [kind, tag] = this.recordOf(id)
    statement(this.db, 'INSERT INTO graph_nodes (slot, id, kind, tag, grp) VALUES (?, ?, ?, ?, ?)').run(slot, id, kind, tag, placeGroup(id))
    this.touched.add(slot)
    this.nodesWritten.add(slot)
    this.out.labels.add(slot)
    this.out.born.add(slot)
    return slot
  }

  /** Whether a block ends a link the graph keeps, either way. */
  endedOne(x: string): boolean {
    const slot = this.slotOf(x)
    return (
      slot !== undefined &&
      statement(
        this.db,
        `SELECT EXISTS (SELECT 1 FROM graph_edges WHERE source = @slot AND kind = ${GRAPH_EDGE_LINK})
             OR EXISTS (SELECT 1 FROM graph_edges WHERE target = @slot AND kind = ${GRAPH_EDGE_LINK})`,
        { pluck: true },
      ).get({ slot }) === 1
    )
  }

  /**
   * A logged block's edges read again, and the kept ones changed to match.
   * Its edges out are its own rows' and are read every time. Its links in
   * are other blocks' rows, each logged when it changes, so they are read
   * only when whether this one can end a link may have changed (it ended
   * none before the settle, or can't now), its date as a calendar day did,
   * or a value drawn as it changed (`redated` then): a word typed in a node
   * thousands link to reads its own rows alone.
   */
  block(x: string, endedOne: boolean, redated: boolean): void {
    const slot = this.slotOf(x)
    const linksIn = !this.ends(x) || !endedOne || redated
    const want = new Map<string, [string, string, number]>()
    for (const edge of [...this.edgesFrom(x), ...(linksIn ? this.linksTo(x) : [])]) want.set(`${edge[0]}\u0000${edge[1]}\u0000${edge[2]}`, edge)
    if (slot !== undefined) {
      this.touched.add(slot)
      const held = statement(
        this.db,
        `SELECT e.slot, s.id, t.id, e.kind, e.source, e.target FROM graph_edges e
           JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target
          WHERE e.source = @slot`,
        { raw: true },
      ).all({ slot }) as Array<[number, string, string, number, number, number]>
      if (linksIn) {
        held.push(
          ...(statement(
            this.db,
            `SELECT e.slot, s.id, t.id, e.kind, e.source, e.target FROM graph_edges e
               JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target
              WHERE e.target = @slot AND e.kind = ${GRAPH_EDGE_LINK}`,
            { raw: true },
          ).all({ slot }) as Array<[number, string, string, number, number, number]>),
        )
      }
      for (const [edge, source, target, kind, s, t] of held) {
        if (want.delete(`${source}\u0000${target}\u0000${kind}`)) continue
        statement(this.db, 'DELETE FROM graph_edges WHERE slot = ?').run(edge)
        statement(this.db, 'INSERT INTO graph_free (part, slot) VALUES (?, ?)').run(EDGES, edge)
        this.edgesWritten.add(edge)
        this.touched.add(s)
        this.touched.add(t)
      }
    }
    for (const [source, target, kind] of want.values()) {
      const s = this.nodeSlot(source)
      const t = this.nodeSlot(target)
      const edge = this.freeSlot(EDGES, 'graph_edges')
      statement(this.db, 'INSERT INTO graph_edges (slot, source, target, kind) VALUES (?, ?, ?, ?)').run(edge, s, t, kind)
      this.edgesWritten.add(edge)
    }
    // A block gone from the index takes its place with it; one in the
    // trash keeps it, so an undo finds it where it was.
    if (this.factsOf(x) === null) statement(this.db, UNPLACE).run(x)
  }

  /**
   * A node's place saved, moved or cleared: its record says so. A place
   * saved for a block no longer in the index, or a tag no block carries and
   * no tag block names, goes.
   */
  placed(id: string): void {
    const slot = this.slotOf(id)
    if (slot !== undefined) this.nodesWritten.add(slot)
    else if (!this.named(id)) statement(this.db, UNPLACE).run(id)
  }

  /**
   * Whether a logged block's write can end the last name of a tag the graph
   * draws no node for. Such a tag's carriers are all anchors or in the
   * trash (the projection draws a tag carried by any other row), so only a
   * block gone, one in the trash, an anchor, or a tag block can: one under
   * Tags, or one whose text still names a tag with a saved place (a tag
   * block moved out from under Tags).
   */
  private mayEndTagName(id: string): boolean {
    const f = this.factsOf(id)
    if (f === null || f.trashed || isAnchor(id)) return true
    if (statement(this.db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ? LIMIT 1', { pluck: true }).get(id, TAGS_BLOCK_ID) !== undefined) return true
    return statement(this.db, 'SELECT 1 FROM graph_node_positions WHERE node_id = ?', { pluck: true }).get(TAG_PREFIX + f.content) !== undefined
  }

  /** Whether the index still holds what a node id names: a block, or a tag carried or named. */
  private named(id: string): boolean {
    return id.startsWith(TAG_PREFIX) ? nodeNamed(this.db, id) : this.factsOf(id) !== null
  }

  /**
   * The nodes no edge ends at let go, the logged blocks' records read
   * again, and every slot written into its chunk.
   */
  finish(logged: readonly string[], relabelled: readonly string[]): void {
    for (const id of relabelled) {
      const slot = this.slotOf(id)
      if (slot !== undefined) this.out.labels.add(slot)
    }
    for (const slot of this.touched) {
      const ended = statement(
        this.db,
        'SELECT EXISTS (SELECT 1 FROM graph_edges WHERE source = @slot) OR EXISTS (SELECT 1 FROM graph_edges WHERE target = @slot)',
        { pluck: true },
      ).get({ slot })
      if (ended === 1) continue
      const id = statement(this.db, 'SELECT id FROM graph_nodes WHERE slot = ?', { pluck: true }).get(slot) as string | undefined
      if (id === undefined) continue
      // Its layout place becomes its own, kept for when it comes back, as
      // the graph built again keeps it; a block gone, a tag no more, or a
      // value that lives only in its field keeps none.
      const laid = statement(this.db, 'SELECT x, y FROM graph_layout WHERE slot = ?', { raw: true }).get(slot) as [number, number] | undefined
      if (laid !== undefined) {
        statement(this.db, 'DELETE FROM graph_layout WHERE slot = ?').run(slot)
        if (this.named(id) && !this.folded(id)) {
          statement(this.db, 'INSERT OR IGNORE INTO graph_node_positions (node_id, x, y, updated_at) VALUES (?, ?, ?, ?)').run(id, laid[0], laid[1], clockNow())
        }
      }
      statement(this.db, 'DELETE FROM graph_nodes WHERE slot = ?').run(slot)
      statement(this.db, 'INSERT INTO graph_free (part, slot) VALUES (?, ?)').run(NODES, slot)
      this.nodesWritten.add(slot)
      this.out.born.add(slot)
      // A tag no block carries and no tag block names takes its place with it.
      if (id.startsWith(TAG_PREFIX) && !this.named(id)) statement(this.db, UNPLACE).run(id)
    }
    // A tag let go earlier keeps its place while a block carries it (one in
    // the trash included) or a tag block names it. The last of those gone (a
    // row gone for good, a tag taken off a row in the trash, a tag block
    // renamed, replaced or deleted), its place goes, as the graph built again
    // drops it. Only such a write is followed by the scan: a write to a live
    // row that is no tag block can't end a name an undrawn tag still has.
    if (logged.some(id => this.mayEndTagName(id))) {
      const undrawn = statement(
        this.db,
        `SELECT p.node_id FROM graph_node_positions p
          WHERE p.node_id >= '${TAG_PREFIX}' AND p.node_id < '${TAG_PREFIX.slice(0, -1)};'
            AND NOT EXISTS (SELECT 1 FROM graph_nodes n WHERE n.id = p.node_id)`,
        { pluck: true },
      ).all() as string[]
      for (const id of undrawn) if (!this.named(id)) statement(this.db, UNPLACE).run(id)
    }
    for (const id of logged) {
      const slot = this.slotOf(id)
      if (slot === undefined) continue
      this.out.labels.add(slot)
      const [kind, tag] = this.recordOf(id)
      const changed = statement(this.db, 'UPDATE graph_nodes SET kind = ?, tag = ? WHERE slot = ? AND (kind != ? OR tag != ?)').run(
        kind,
        tag,
        slot,
        kind,
        tag,
      ).changes
      if (changed > 0) this.nodesWritten.add(slot)
    }
    writeChunks(this.db, NODES, this.nodesWritten)
    writeChunks(this.db, EDGES, this.edgesWritten)
    for (const slot of this.nodesWritten) this.out.nodes.add(slot)
    for (const slot of this.edgesWritten) this.out.edges.add(slot)
  }
}

/** Whether the index holds what a node id names: a block, or a tag a block carries or a tag block names. */
function nodeNamed(db: Database, id: string): boolean {
  if (!id.startsWith(TAG_PREFIX)) return statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true }).get(id) !== undefined
  const tag = id.slice(TAG_PREFIX.length)
  return (
    statement(db, 'SELECT 1 FROM block_tags WHERE tag = ? LIMIT 1', { pluck: true }).get(tag) !== undefined ||
    statement(db, 'SELECT 1 FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.content = ? LIMIT 1', {
      pluck: true,
    }).get(TAGS_BLOCK_ID, tag) !== undefined
  )
}

/** A node slot's record as it stands: kind, tag, x, y (its own place over its layout's); an empty slot's kind is 0. */
function nodeRecord(db: Database, slot: number): [number, number, number, number] {
  const row = statement(
    db,
    `SELECT n.kind, n.tag, COALESCE(p.x, l.x), COALESCE(p.y, l.y) FROM graph_nodes n
       LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot
      WHERE n.slot = ?`,
    { raw: true },
  ).get(slot) as [number, number, number | null, number | null] | undefined
  if (row === undefined) return [0, -1, NaN, NaN]
  return [row[0], row[1], row[2] ?? NaN, row[3] ?? NaN]
}

/** An edge slot's record as it stands: source, target, kind; an empty slot's kind is 0. */
function edgeRecord(db: Database, slot: number): [number, number, number] {
  const row = statement(db, 'SELECT source, target, kind FROM graph_edges WHERE slot = ?', { raw: true }).get(slot) as
    | [number, number, number]
    | undefined
  return row ?? [0, 0, 0]
}

/** The slots written into their chunks, each chunk read, patched and written once. */
function writeChunks(db: Database, part: number, slots: ReadonlySet<number>): void {
  if (slots.size === 0) return
  const words = part === NODES ? GRAPH_NODE_WORDS : GRAPH_EDGE_WORDS
  const byChunk = new Map<number, number[]>()
  for (const slot of slots) {
    const chunk = Math.floor(slot / GRAPH_CHUNK)
    const held = byChunk.get(chunk)
    if (held === undefined) byChunk.set(chunk, [slot])
    else held.push(slot)
  }
  for (const [chunk, inChunk] of byChunk) {
    const bytes = new Uint8Array(GRAPH_CHUNK * words * 4)
    const stored = statement(db, 'SELECT data FROM graph_chunks WHERE part = ? AND chunk = ?', { pluck: true }).get(part, chunk) as
      | Buffer
      | undefined
    if (stored !== undefined) bytes.set(stored)
    const ints = new Int32Array(bytes.buffer)
    const floats = new Float32Array(bytes.buffer)
    for (const slot of inChunk) {
      const at = (slot - chunk * GRAPH_CHUNK) * words
      if (part === NODES) {
        const [kind, tag, x, y] = nodeRecord(db, slot)
        ints[at] = kind
        ints[at + 1] = tag
        floats[at + 2] = x
        floats[at + 3] = y
      } else {
        ints.set(edgeRecord(db, slot), at)
      }
    }
    statement(db, 'INSERT OR REPLACE INTO graph_chunks (part, chunk, data) VALUES (?, ?, ?)').run(part, chunk, bytes)
  }
}

/**
 * What the settles since the last change set changed of the graph, each
 * slot as it stands now; null when they changed nothing. `carriedBy` is the
 * number of the change set it goes out in, which a slot given to another
 * node remembers (`saveGraphPlaces`); a delta no window hears names none.
 */
export function takeGraphDelta(db: Database, carriedBy?: number): GraphDelta | null {
  const out = outgoing.get(db)
  if (out === undefined) return null
  outgoing.delete(db)
  if (carriedBy !== undefined) {
    const c = carriedOf(db)
    if (out.whole) {
      c.at.clear()
      c.whole = carriedBy
    }
    for (const slot of out.born) c.at.set(slot, carriedBy)
  }
  if (out.whole) return { nodes: [], edges: [], labels: [], tags: [], whole: true }
  if (out.nodes.size + out.edges.size + out.labels.size + out.tags.size + out.chunks.size + out.placed.size === 0) return null
  const nodes: number[] = []
  for (const slot of out.nodes) {
    // A slot in a chunk sent whole goes with it.
    if (!out.chunks.has(Math.floor(slot / GRAPH_CHUNK))) nodes.push(slot, ...nodeRecord(db, slot))
  }
  nodes.push(...placedRecords(db, out))
  const edges: number[] = []
  for (const slot of out.edges) edges.push(slot, ...edgeRecord(db, slot))
  const delta: GraphDelta = { nodes, edges, labels: [...out.labels], tags: [...out.tags] }
  if (out.chunks.size > 0) {
    const read = statement(db, 'SELECT data FROM graph_chunks WHERE part = ? AND chunk = ?', { pluck: true })
    delta.chunks = [...out.chunks].sort((a, b) => a - b).flatMap(chunk => {
      const data = read.get(NODES, chunk) as Buffer | undefined
      return data === undefined ? [] : [[chunk, new Uint8Array(data)] as [number, Uint8Array]]
    })
  }
  return delta
}

/**
 * The records of the slots a drop's settle placed (E84), five numbers each
 * as `GraphDelta.nodes` holds them, read from their chunks as stored: a
 * statement a chunk, none a slot. A slot going out by its own record, or in
 * a chunk sent whole, is left to that.
 */
function placedRecords(db: Database, out: Outgoing): number[] {
  const byChunk = new Map<number, number[]>()
  for (const slot of out.placed) {
    const chunk = Math.floor(slot / GRAPH_CHUNK)
    if (out.nodes.has(slot) || out.chunks.has(chunk)) continue
    const held = byChunk.get(chunk)
    if (held === undefined) byChunk.set(chunk, [slot])
    else held.push(slot)
  }
  const records: number[] = []
  const read = statement(db, 'SELECT data FROM graph_chunks WHERE part = ? AND chunk = ?', { pluck: true })
  for (const [chunk, slots] of byChunk) {
    const data = read.get(NODES, chunk) as Buffer | undefined
    if (data === undefined) continue
    const bytes = new Uint8Array(data)
    const ints = new Int32Array(bytes.buffer)
    const floats = new Float32Array(bytes.buffer)
    for (const slot of slots) {
      const w = (slot - chunk * GRAPH_CHUNK) * GRAPH_NODE_WORDS
      records.push(slot, ints[w] ?? 0, ints[w + 1] ?? -1, floats[w + 2] ?? NaN, floats[w + 3] ?? NaN)
    }
  }
  return records
}

/** The kept graph whole, as a window opens it: its chunks, read as they are stored. */
export function openGraph(ctx: Ctx, seq: number): GraphOpen {
  const db = ctx.db
  settleGraph(db)
  const chunks = (part: number): Uint8Array[] => {
    const rows = statement(db, 'SELECT chunk, data FROM graph_chunks WHERE part = ? ORDER BY chunk', { raw: true }).all(part) as Array<
      [number, Buffer]
    >
    // A copy of each, so a window is sent its bytes alone, never the buffer they sit in.
    return rows.map(([, data]) => new Uint8Array(data))
  }
  return {
    seq,
    nodeSlots: statement(db, 'SELECT COALESCE(MAX(slot), -1) + 1 FROM graph_nodes', { pluck: true }).get() as number,
    edgeSlots: statement(db, 'SELECT COALESCE(MAX(slot), -1) + 1 FROM graph_edges', { pluck: true }).get() as number,
    tags: statement(db, 'SELECT tag FROM graph_tags ORDER BY idx', { pluck: true }).all() as string[],
    nodes: chunks(NODES),
    edges: chunks(EDGES),
  }
}

/** The ids and labels of the node slots asked: null for a slot no node holds. */
export function graphNames(ctx: Ctx, slots: readonly number[]): GraphNames {
  const db = ctx.db
  settleGraph(db)
  const ids: Array<string | null> = []
  const labels: Array<string | null> = []
  const read = statement(
    db,
    'SELECT n.id, n.kind, b.content, b.kind FROM graph_nodes n LEFT JOIN blocks b ON b.id = n.id WHERE n.slot = ?',
    { raw: true },
  )
  for (const slot of slots) {
    const row = read.get(slot) as [string, number, string | null, string | null] | undefined
    if (row === undefined) {
      ids.push(null)
      labels.push(null)
      continue
    }
    const [id, kind, content, blockKind] = row
    ids.push(id)
    labels.push(kind === GRAPH_NODE_TAG ? tagNodeLabel(id.slice(TAG_PREFIX.length)) : blockNodeLabel(content ?? '', blockKind, kind === GRAPH_NODE_DAY))
  }
  return { slots: [...slots], ids, labels }
}

/** The slots of the nodes `ids` name: "Show in graph" finds its node in a window's copy by slot. */
export function graphSlots(ctx: Ctx, ids: readonly string[]): GraphSlots {
  const db = ctx.db
  settleGraph(db)
  const read = statement(db, 'SELECT slot FROM graph_nodes WHERE id = ?', { pluck: true })
  return { slots: ids.map(id => (read.get(id) as number | undefined) ?? null) }
}

/**
 * Which slots a window's copy at change set `seq` held the node of, for the
 * places it found by slot (`saveGraphPlaces`, `graph-place-saves.ts`). A slot
 * whose node the copy hadn't heard of keeps none: one another node took or
 * let go after `seq`, or not yet sent. Null: a copy older than the graph
 * built again, or than the windows' last read of everything (`floor`),
 * holds no slot.
 */
export function slotsHeard(db: Database, seq: number, floor: number): ((slot: number) => boolean) | null {
  settleGraph(db)
  const c = carriedOf(db)
  if (seq < floor || seq < c.whole) return null
  const pending = outgoing.get(db)
  return slot => pending?.whole !== true && pending?.born.has(slot) !== true && (c.at.get(slot) ?? 0) <= seq
}

/** A node chunk whose places a run wrote from what a window sent goes out whole with the next change set. */
export function sendChunkWhole(db: Database, chunk: number): void {
  outgoingOf(db).chunks.add(chunk)
}

/** Node slots whose places a drop's settle wrote into their chunks go out a record each (`placedRecords`). */
export function sendPlaced(db: Database, slots: Iterable<number>): void {
  const out = outgoingOf(db)
  for (const slot of slots) out.placed.add(slot)
}

/** The layout's places by node id: what a rebuild of the index carries (`keepLayout`). */
export function layoutById(db: Database): Array<[id: string, x: number, y: number]> {
  return statement(db, 'SELECT n.id, l.x, l.y FROM graph_layout l JOIN graph_nodes n ON n.slot = l.slot', { raw: true }).all() as Array<
    [string, number, number]
  >
}

/**
 * Layout places by node id, each on the slot its node holds here, and its
 * chunk written: a rebuild of the index carries the old one's (EA14d, part
 * 5), as it carries own places. A node with no slot here takes none.
 * `replace`: the layout held before goes.
 */
export function keepLayout(db: Database, places: ReadonlyArray<readonly [id: string, x: number, y: number]>, replace = false): void {
  if (places.length === 0 && !replace) return
  settleGraph(db)
  const slotOf = statement(db, 'SELECT slot FROM graph_nodes WHERE id = ?', { pluck: true })
  const put = statement(db, 'INSERT INTO graph_layout (slot, x, y) VALUES (?, ?, ?) ON CONFLICT(slot) DO UPDATE SET x = excluded.x, y = excluded.y')
  const slots = new Set<number>()
  db.transaction(() => {
    // Replacing: the layout held before goes first.
    if (replace) {
      for (const slot of statement(db, 'SELECT slot FROM graph_layout', { pluck: true }).all() as number[]) slots.add(slot)
      statement(db, 'DELETE FROM graph_layout').run()
    }
    for (const [id, x, y] of places) {
      const slot = slotOf.get(id) as number | undefined
      if (slot === undefined) continue
      put.run(slot, x, y)
      slots.add(slot)
    }
    writeChunks(db, NODES, slots)
  })()
  const out = outgoingOf(db)
  for (const slot of slots) out.nodes.add(slot)
}

/**
 * A group's places, read from its file in the folder (`../graph-places.ts`),
 * as the layout of its nodes here: each node of the group the file names
 * takes its place by slot, and one it doesn't name has none; own places
 * stand over it. A block or tag the index holds that the graph draws no node
 * for takes its place as its own, kept for when it comes back, unless it has
 * one: a fresh index on a new computer finds them so. An id the index
 * doesn't hold takes none. Returns the slots whose layout changed, their
 * chunks written and the windows told.
 */
export function takeLayoutGroup(db: Database, group: number, places: ReadonlyArray<readonly [id: string, x: number, y: number]>): number {
  settleGraph(db)
  const want = new Map(places.map(([id, x, y]) => [id, [Math.round(x), Math.round(y)] as const]))
  const drawn = statement(db, 'SELECT 1 FROM graph_nodes WHERE id = ?', { pluck: true })
  const keepOwn = statement(db, 'INSERT OR IGNORE INTO graph_node_positions (node_id, x, y, updated_at) VALUES (?, ?, ?, ?)')
  const now = clockNow()
  db.transaction(() => {
    for (const [id, [x, y]] of want) if (drawn.get(id) === undefined && nodeNamed(db, id)) keepOwn.run(id, x, y, now)
  })()
  const put = statement(db, 'INSERT INTO graph_layout (slot, x, y) VALUES (?, ?, ?) ON CONFLICT(slot) DO UPDATE SET x = excluded.x, y = excluded.y')
  const drop = statement(db, 'DELETE FROM graph_layout WHERE slot = ?')
  const slots = new Set<number>()
  db.transaction(() => {
    for (const [slot, id, x, y] of statement(
      db,
      'SELECT n.slot, n.id, l.x, l.y FROM graph_nodes n LEFT JOIN graph_layout l ON l.slot = n.slot WHERE n.grp = ?',
      { raw: true },
    ).all(group) as Array<[number, string, number | null, number | null]>) {
      const place = want.get(id)
      if (place === undefined) {
        if (x === null) continue
        drop.run(slot)
      } else if (place[0] !== x || place[1] !== y) {
        put.run(slot, place[0], place[1])
      } else {
        continue
      }
      slots.add(slot)
    }
    writeChunks(db, NODES, slots)
  })()
  const out = outgoingOf(db)
  for (const slot of slots) out.nodes.add(slot)
  return slots.size
}

/** Reset layout: every place goes, the nodes' own and the layout's, and every node chunk is sent whole. */
export function clearGraphPositions(ctx: Ctx): void {
  const db = ctx.db
  settleGraph(db)
  const out = outgoingOf(db)
  db.transaction(() => {
    db.prepare('DELETE FROM graph_node_positions').run()
    db.prepare('DELETE FROM graph_layout').run()
    const write = db.prepare('INSERT OR REPLACE INTO graph_chunks (part, chunk, data) VALUES (?, ?, ?)')
    for (const [chunk, stored] of statement(db, 'SELECT chunk, data FROM graph_chunks WHERE part = ?', { raw: true }).all(NODES) as Array<[number, Buffer]>) {
      const bytes = new Uint8Array(stored)
      const ints = new Int32Array(bytes.buffer)
      const floats = new Float32Array(bytes.buffer)
      for (let w = 0; w < floats.length; w += GRAPH_NODE_WORDS) {
        if (ints[w] === 0) continue
        floats[w + 2] = NaN
        floats[w + 3] = NaN
      }
      write.run(NODES, chunk, bytes)
      out.chunks.add(chunk)
    }
  })()
  ctx.requestOrgSync()
}

/**
 * Which of `ids` the graph draws, and as which node: a block by its own
 * node, a tag's block by its tag's node while some block carries the tag.
 * Each is one lookup in the kept graph, so the row the caret settles in
 * costs what it asks (the efficiency ledger's E16).
 */
export function getGraphMembership(ctx: Ctx, ids: readonly string[]): GraphMembership {
  const db = ctx.db
  settleGraph(db)
  const nodeOf: Record<string, string | null> = {}
  const drawn = statement(db, 'SELECT 1 FROM graph_nodes WHERE id = ?', { pluck: true })
  for (const id of new Set(ids)) {
    if (drawn.get(id) !== undefined) {
      nodeOf[id] = id
      continue
    }
    const tag = statement(
      db,
      `SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id
        WHERE p.parent_id = ? AND p.block_id = ? AND NOT EXISTS (SELECT 1 FROM trash WHERE block_id = b.id)`,
      { pluck: true },
    ).get(TAGS_BLOCK_ID, id) as string | undefined
    nodeOf[id] = tag !== undefined && drawn.get(tagNodeId(tag)) !== undefined ? tagNodeId(tag) : null
  }
  return { nodeOf }
}

