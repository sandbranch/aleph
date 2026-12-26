// EA14b's kept graph (docs/plans/ea14-the-graph-at-a-million.md, §1): after
// a load, after each of the writer's cases, and after each step of a random
// walk over its operations and the graph's own (Date values on days, a field
// retyped, reference placements, mention pills, places saved and cleared, the
// trash emptied, values that live only in their field and what links to them,
// a fixed field's options), the graph its log keeps equals a projection of the whole
// index, node for node and edge for edge, its chunks equal its rows, and a
// window's copy, opened once and kept by the change sets, equals them.
//
// Both sides of that comparison start from `projectGraph`: the keeper's first
// build runs it, so a change to what it draws, made alike on both sides,
// passes every case here (test audit MA8). What it draws is held by the
// fixed cases of graph-data.test.ts, each with its answer written out, read
// from the graph a load builds: a tag's Fields container and the properties
// it binds left out, a day's node named as every surface names it, the
// blocks drawn and a plain row left out, a value's links drawn from its row
// and no node for the value, and a fixed field's options drawn as nodes of
// their own kind.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, type GraphDelta } from '@aleph/shared'
import { GRAPH_EDGE_LINK, GRAPH_EDGE_SUPERTAG, GRAPH_EDGE_WORDS, GRAPH_NODE_BLOCK, GRAPH_NODE_DAY, GRAPH_NODE_OPTION, GRAPH_NODE_TAG, GRAPH_NODE_WORDS, newBlockId } from '@aleph/shared'
import { DAY_ROW, DONE, HOME, OPTIONS, SOURCE, STEP, TAGS, TODO, WRITE, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { changedOutside, reloadInSlices, rowsToChange } from '../../../test-support/outside-reload.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { HeldGraph } from '../../../src/lib/held-graph.js'
import { movementSavedAs, placesSaved } from '../../../src/lib/graph-saves.js'
import { getOrCreateDate } from './calendar-dates.js'
import { addTag, removeTag } from './tag-edits.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addTagProperty } from './tag-schema.js'
import { addPropertyValue, getBlockProperties, removePropertyValue } from './block-properties.js'
import { createPropertyDefinition, updatePropertyDefinition } from './property-definitions.js'
import type { Ctx } from './context.js'
import { dayLabel, pairKey, projectGraph, writeGraphPositions, tagNodeId, type Joins } from './graph.js'
import { buildGraph, clearGraphPositions, getGraphMembership, graphNames, graphOwed, graphSlots, keepGraph, openGraph, settleGraph, takeGraphDelta } from './graph-kept.js'
import { graphLines } from './graph-lines.js'
import { saveGraphPlaces } from './graph-place-saves.js'
import { createPlacement } from './placement-edits.js'
import { deleteForGood } from './trash-view.js'
import { replaceTag } from './tag-replace.js'
import { trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-graph-kept-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A graph as ids: each node's kind and tag, and each edge. */
interface Shape {
  nodes: Map<string, string>
  edges: Set<string>
}

const KIND = { [GRAPH_NODE_BLOCK]: 'block', [GRAPH_NODE_DAY]: 'day', [GRAPH_NODE_TAG]: 'tag', [GRAPH_NODE_OPTION]: 'option' } as Record<number, string>

/** The graph a projection of the whole index draws. */
function whole(db: Database): Shape {
  const g = projectGraph(db)
  const days = new Set([...g.days].filter(([, heading]) => dayLabel(heading) !== null).map(([id]) => id))
  const nodes = new Map<string, string>()
  for (const id of g.blockNodeIds) nodes.set(id, `${days.has(id) ? 'day' : g.options.has(id) ? 'option' : 'block'} ${g.blockFirstTag.get(id) ?? ''}`)
  for (const tag of g.tagSet) nodes.set(tagNodeId(tag), `tag ${tag}`)
  const edges = new Set([...g.linkEdges.map(([a, b]) => `link ${a} ${b}`), ...g.supertagEdges.map(([a, t]) => `supertag ${a} ${t}`)])
  return { nodes, edges }
}

/** The graph the index keeps, read from its rows. */
function kept(db: Database): Shape {
  const nodes = new Map<string, string>()
  for (const [id, kind, tag] of db
    .prepare('SELECT n.id, n.kind, t.tag FROM graph_nodes n LEFT JOIN graph_tags t ON t.idx = n.tag')
    .raw()
    .all() as Array<[string, number, string | null]>) {
    nodes.set(id, `${String(KIND[kind])} ${tag ?? ''}`)
  }
  const edges = new Set(
    (
      db
        .prepare('SELECT e.kind, s.id, t.id FROM graph_edges e JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target')
        .raw()
        .all() as Array<[number, string, string]>
    ).map(([kind, s, t]) => `${kind === GRAPH_EDGE_LINK ? 'link' : kind === GRAPH_EDGE_SUPERTAG ? 'supertag' : '?'} ${s} ${t}`),
  )
  return { nodes, edges }
}

/** The rows by slot: each node's record (kind, tag, its own place over its layout's) and each edge's. */
function rows(db: Database): { nodes: Map<number, string>; edges: Map<number, string> } {
  const nodes = new Map<number, string>()
  for (const [slot, kind, tag, x, y] of db
    .prepare(
      `SELECT n.slot, n.kind, n.tag, COALESCE(p.x, l.x), COALESCE(p.y, l.y) FROM graph_nodes n
         LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot`,
    )
    .raw()
    .all() as Array<[number, number, number, number | null, number | null]>) {
    nodes.set(slot, `${kind} ${tag} ${x ?? 'NaN'} ${y ?? 'NaN'}`)
  }
  const edges = new Map<number, string>()
  for (const [slot, s, t, kind] of db.prepare('SELECT slot, source, target, kind FROM graph_edges').raw().all() as Array<[number, number, number, number]>) {
    edges.set(slot, `${s} ${t} ${kind}`)
  }
  return { nodes, edges }
}

/** A window's copy, by slot, its empty slots left out. */
function held(graph: HeldGraph): { nodes: Map<number, string>; edges: Map<number, string> } {
  const nodes = new Map<number, string>()
  for (let slot = 0; slot < graph.nodeSlots; slot++) {
    const at = slot * GRAPH_NODE_WORDS
    if (graph.nodes[at] === 0) continue
    const place = (v: number) => (Number.isNaN(v) ? 'NaN' : String(v))
    nodes.set(slot, `${String(graph.nodes[at])} ${String(graph.nodes[at + 1])} ${place(present(graph.places[at + 2]))} ${place(present(graph.places[at + 3]))}`)
  }
  const edges = new Map<number, string>()
  for (let slot = 0; slot < graph.edgeSlots; slot++) {
    const at = slot * GRAPH_EDGE_WORDS
    if (graph.edges[at + 2] === 0) continue
    edges.set(slot, `${String(graph.edges[at])} ${String(graph.edges[at + 1])} ${String(graph.edges[at + 2])}`)
  }
  return { nodes, edges }
}

const sorted = <T>(m: Map<T, string>) => [...m].map(([k, v]) => `${String(k)}: ${v}`).sort()

/** Every place the index keeps, by node id: a drawn node's own over its layout's, and the own places of nodes not drawn. */
function placesById(db: Database): string[] {
  return (
    db
      .prepare(
        `SELECT n.id, COALESCE(p.x, l.x), COALESCE(p.y, l.y) FROM graph_nodes n
           LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot
          WHERE p.node_id IS NOT NULL OR l.slot IS NOT NULL
         UNION ALL
         SELECT p.node_id, p.x, p.y FROM graph_node_positions p WHERE p.node_id NOT IN (SELECT id FROM graph_nodes)`,
      )
      .raw()
      .all() as Array<[string, number, number]>
  )
    .map(([id, x, y]) => `${id} ${x} ${y}`)
    .sort()
}

/**
 * Counts the runs of the kept graph's scan of undrawn tag nodes' places,
 * from here until `stop`: every statement's `all` is watched for its text.
 */
function countTagScans(): { n: number; stop: () => void } {
  const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as { all: (...args: unknown[]) => unknown }
  const original = proto.all
  const out = { n: 0, stop: () => void (proto.all = original) }
  proto.all = function (this: { source: string }, ...args: unknown[]) {
    if (/FROM graph_node_positions p\s+WHERE p\.node_id >= 'tag:'/.test(this.source)) out.n++
    return original.apply(this, args)
  }
  return out
}

/** A run of the whole graph's places, as a window saves them (EA14d, part 5): each node slot listed, at `x`, `y`. */
function saveLayout(ctx: Ctx, slots: readonly number[], at: (slot: number) => [number, number]) {
  return saveGraphPlaces(ctx, { seq: 0, slots: [...slots], x: slots.map(s => at(s)[0]), y: slots.map(s => at(s)[1]), whole: true }, 0)
}
const shapeOf = (s: Shape) => ({ nodes: sorted(s.nodes), edges: [...s.edges].sort() })

/**
 * What each link line the index keeps is, by the rule that settles one block
 * (`graphLines`), and by the one that reads them all (`projectGraph`): the
 * same fields and links, and something on every line.
 */
function checkLines(ctx: Ctx, label: string): void {
  const joins: Joins = new Map()
  projectGraph(ctx.db, joins)
  const said = (by: ReadonlyArray<string | null>) => (by.length === 0 ? 'nothing' : by.map(f => f ?? 'a link').sort().join(', '))
  const edges = ctx.db
    .prepare(`SELECT e.slot, s.id, t.id FROM graph_edges e JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target WHERE e.kind = ${GRAPH_EDGE_LINK} ORDER BY e.slot`)
    .raw()
    .all() as Array<[number, string, string]>
  const { lines } = graphLines(ctx, edges.map(([slot]) => slot))
  const asked = edges.map(([, s, t], i) => `${s} ${t}: ${said([...(lines[i]?.fields.map(f => f.id) ?? []), ...(lines[i]?.linked === true ? [null] : [])])}`)
  expect(asked, `${label}: the lines`).toEqual(edges.map(([, s, t]) => `${s} ${t}: ${said([...(joins.get(pairKey(s, t)) ?? [])])}`))
  expect(asked.filter(line => line.endsWith('nothing')), `${label}: a line of nothing`).toEqual([])
}

function session() {
  const writer = new OrgWriter(db)
  writer.install()
  writer.render()
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  const changes = new ChangeSets(db)
  changes.install()
  const ctx: Ctx = { db, requestOrgSync: () => { trashHeld.settle() } }
  let seq = 0
  // The load built the graph whole, which a window opening now holds.
  settleGraph(db)
  takeGraphDelta(db)
  const window = new HeldGraph(openGraph(ctx, seq))
  const reopened = { n: 0 }
  /** Whether an edge reached a day (a link, a Date value), a value lived only in its field, an option drew, and a value's link drew from its row. */
  const reached = { day: false, folded: false, option: false, drawnAsRow: false, laidOut: false, leftLaidOut: false }
  // The nodes with a layout place at the last check: one let go keeps it as its own. A large write of three that
  // saved places too may have moved a node's layout place before letting it go, in the same step (#1930).
  let laid = new Map<string, string>()
  const placesSaved = { now: false }
  // A slice of a large write (EA15b part 3): what a session does after it,
  // as after a call, before the write commits.
  const slice = () => {
    changes.drain()
    const delta = takeGraphDelta(db)
    seq++
    if (delta !== null && !window.apply(seq, delta)) {
      reopened.n++
      Object.assign(window, new HeldGraph(openGraph(ctx, seq)))
    }
  }
  // What a session does after a call: its change set drained, the graph's
  // part taken with it, the window applying it.
  const check = (label: string) => {
    changes.drain()
    const delta = takeGraphDelta(db)
    seq++
    if (delta !== null && !window.apply(seq, delta)) {
      reopened.n++
      Object.assign(window, new HeldGraph(openGraph(ctx, seq)))
    }
    expect(shapeOf(kept(db)), `${label}: the kept graph`).toEqual(shapeOf(whole(db)))
    const stored = rows(db)
    expect(sorted(held(new HeldGraph(openGraph(ctx, seq))).nodes), `${label}: the chunks`).toEqual(sorted(stored.nodes))
    if (db.prepare(`SELECT EXISTS (SELECT 1 FROM graph_edges e JOIN graph_nodes t ON t.slot = e.target WHERE t.kind = ${GRAPH_NODE_DAY})`).pluck().get() === 1) {
      reached.day = true
    }
    if (db.prepare('SELECT EXISTS (SELECT 1 FROM graph_folded)').pluck().get() === 1) reached.folded = true
    // A node let go with a layout place keeps it as its own, unless its block went for good or it folded.
    const now = new Map(
      (
        db
          .prepare('SELECT n.id, l.x, l.y FROM graph_layout l JOIN graph_nodes n ON n.slot = l.slot WHERE n.id NOT IN (SELECT node_id FROM graph_node_positions)')
          .raw()
          .all() as Array<[string, number, number]>
      ).map(([id, x, y]) => [id, `${x} ${y}`]),
    )
    if (db.prepare('SELECT EXISTS (SELECT 1 FROM graph_layout)').pluck().get() === 1) reached.laidOut = true
    for (const [id, place] of laid) {
      if (placesSaved.now || now.has(id) || db.prepare('SELECT 1 FROM graph_nodes WHERE id = ?').pluck().get(id) !== undefined) continue
      const own = db.prepare('SELECT x, y FROM graph_node_positions WHERE node_id = ?').raw().get(id) as [number, number] | undefined
      if (own === undefined) continue
      reached.leftLaidOut = true
      expect(`${own[0]} ${own[1]}`, `${label}: ${id} let go keeps its layout place`).toBe(place)
    }
    laid = now
    if (db.prepare(`SELECT EXISTS (SELECT 1 FROM graph_nodes WHERE kind = ${GRAPH_NODE_OPTION})`).pluck().get() === 1) reached.option = true
    // A link from a value's own text, drawn from the row holding it.
    if (
      db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM graph_folded f JOIN block_links l ON l.source_id = f.id AND l.source_kind = 'block' AND l.kind = 'id'
             JOIN graph_nodes s ON s.id = f.holder JOIN graph_nodes t ON t.id = l.target
             JOIN graph_edges e ON e.source = s.slot AND e.target = t.slot)`,
        )
        .pluck()
        .get() === 1
    ) {
      reached.drawnAsRow = true
    }
    checkLines(ctx, label)
    const copy = held(window)
    expect(sorted(copy.nodes), `${label}: the window's nodes`).toEqual(sorted(stored.nodes))
    expect(sorted(copy.edges), `${label}: the window's edges`).toEqual(sorted(stored.edges))
  }
  return { ctx, check, slice, reopened, reached, placesSaved }
}

describe('the kept graph', () => {
  it('equals a projection of the whole index after a load', () => {
    settleGraph(db)
    const k = kept(db)
    expect(shapeOf(k)).toEqual(shapeOf(whole(db)))
    expect(k.edges.size).toBeGreaterThan(3)
  })

  it('is built whole at the first settle of an index made before it', () => {
    db.prepare('DELETE FROM graph_nodes').run()
    db.prepare('DELETE FROM graph_edges').run()
    db.prepare("INSERT INTO graph_pending (kind, id) VALUES ('all', '')").run()
    settleGraph(db)
    expect(shapeOf(kept(db))).toEqual(shapeOf(whole(db)))
    expect(takeGraphDelta(db)).toEqual({ nodes: [], edges: [], labels: [], tags: [], whole: true })
  })

  for (const [name, run] of SCENARIOS) {
    it(`follows the writes: ${name}`, () => {
      const { ctx, check } = session()
      const steps: string[] = []
      // After every step: a step that leaves the kept graph wrong fails here, though a later step repairs it.
      run(ctx, label => {
        steps.push(label)
        check(`after ${steps.join(', ')}`)
      })
      expect(steps.length, 'the case checked the kept graph at least once').toBeGreaterThan(0)
    })
  }

  it('names a node by its block or tag, and reads membership from what it keeps', () => {
    const { ctx } = session()
    settleGraph(db)
    const slots = db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]
    const names = graphNames(ctx, slots)
    const ids = db.prepare('SELECT id FROM graph_nodes ORDER BY slot').pluck().all() as string[]
    expect(names.ids).toEqual(ids)
    expect(names.labels.every(l => typeof l === 'string' && l.length > 0)).toBe(true)
    expect(graphNames(ctx, [999_999]).ids).toEqual([null])
    const nodeOf = getGraphMembership(ctx, ids.filter(id => !id.startsWith('tag:'))).nodeOf
    for (const [id, node] of Object.entries(nodeOf)) expect(node).toBe(id)
  })

  // A reload of many headings lands in slices (EA15b part 4, step 7): the
  // graph's part is taken with each slice's change set, on an index where a
  // heading whose rows were dropped is not yet written again.
  it('follows a change of many headings made outside Aleph, landed in slices', async () => {
    const { ctx, check, slice } = session()
    const rows = rowsToChange(ctx)
    check('rows made')
    const { size, slices } = await reloadInSlices(db, text => changedOutside(text, rows), slice)
    ctx.requestOrgSync()
    expect(size).toBeGreaterThanOrEqual(50)
    expect(slices).toBeGreaterThan(50)
    check('reloaded in slices')
  }, 60_000)

  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
  it(`follows a random walk of ${STEPS} steps`, async () => {
    const { ctx, check, slice, reopened, reached, placesSaved } = session()
    const random = seeded(Number(process.env['ALEPH_WALK_SEED'] ?? 0xea14))
    // The steps that save places, whose layout a node let go in the same step may have taken.
    const saving = new Set<() => void>()
    const saves = (f: () => void) => (saving.add(f), f)
    const { ops, at, pick, live } = walkOps(ctx, random)
    // A Date field on every task, its values on days the walk makes.
    const WHEN = createPropertyDefinition(ctx, 'when', 'date', false).id
    addTagProperty(ctx, 'task', WHEN)
    // The days the walk's values fall on, and one value on them from the start.
    for (let day = 1; day <= 5; day++) getOrCreateDate(ctx, 2026, 10, day)
    addPropertyValue(ctx, present(getBlockProperties(ctx, WRITE).find(p => p.propertyId === WHEN)), '2026-10-02', null)
    // A text field, any block's, its values blocks of their own.
    const AKA = createPropertyDefinition(ctx, 'aka', 'free', true).id
    const values = () =>
      db
        .prepare(
          `SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
            WHERE bp.property_id = ? AND v.ref_block_id NOT IN (SELECT block_id FROM trash) GROUP BY v.ref_block_id ORDER BY MIN(v.rowid)`,
        )
        .pluck()
        .all(AKA) as string[]
    const nodes = () => db.prepare('SELECT id FROM graph_nodes ORDER BY slot').pluck().all() as string[]
    const trashed = () => db.prepare('SELECT block_id FROM trash WHERE root_id IS NULL ORDER BY rowid').pluck().all() as string[]
    ops.push(
      // A Date value: a day, or a range of days.
      () => {
        const rows = getBlockProperties(ctx, pick(live())).filter(p => p.propertyId === WHEN)
        const day = 1 + Math.floor(random() * 5)
        const value = random() < 0.7 ? `2026-10-0${day}` : `2026-10-0${day}/2026-10-0${Math.min(5, day + 2)}`
        if (rows.length > 0) addPropertyValue(ctx, present(rows[0]), value, null)
      },
      () => {
        const values = db
          .prepare('SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.property_id = ? ORDER BY v.rowid')
          .pluck()
          .all(WHEN) as string[]
        if (values.length > 0) removePropertyValue(ctx, pick(values))
      },
      // The field retyped, and back: its values reach their days or don't.
      () => updatePropertyDefinition(ctx, WHEN, { type: random() < 0.5 ? 'free' : 'date' }),
      // A reference placement, and a mention pill.
      () => createPlacement(ctx, pick(live()), pick([HOME, ...live()]), `r${String(at.n).padStart(5, '0')}`, { isReference: true }),
      () => updateBlock(ctx, pick(live()), `[[id:${pick(live())}][pill]]`, null),
      // A node's place saved, or every place cleared.
      // Saved twice before a settle, as a drag's save and the layout's at
      // its end: each an upsert, whose conflict clause the log's give way to.
      saves(() => {
        const ids = nodes()
        if (ids.length === 0) return
        const id = pick(ids)
        writeGraphPositions(ctx, [[id, at.n, -at.n]])
        if (random() < 0.5) writeGraphPositions(ctx, [[id, at.n + 1, -at.n]])
      }),
      saves(() => {
        if (random() < 0.1) clearGraphPositions(ctx)
      }),
      // A run of the whole graph's places (EA14d, part 5): every node, or
      // some, as a run that held the rest; a drag's own places dropped.
      saves(() => {
        const slots = db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]
        const some = random() < 0.5 ? slots : slots.filter(() => random() < 0.5)
        saveLayout(ctx, some, s => [at.n * 3 + s, s - at.n])
      }),
      // A drop's settle (E84): some nodes moved, a few of them placed by hand,
      // the rest each its own place where it holds one, else its layout's.
      saves(() => {
        const slots = (db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]).filter(() => random() < 0.5)
        const hand = slots.filter(() => random() < 0.2)
        saveGraphPlaces(ctx, { seq: 0, slots, x: slots.map(s => at.n * 5 + s), y: slots.map(s => s - at.n * 2), hand }, 0)
      }),
      // A block gone for good.
      () => {
        const ids = trashed()
        if (ids.length > 0) deleteForGood(ctx, [pick(ids)])
      },
      // Values that live only in their field (docs/plans/graph-values.md):
      // made, their text a word or a link, and given values of their own.
      () => {
        const holder = random() < 0.8 ? pick(live()) : pick([...values(), ...live()])
        const id = newBlockId()
        const text = random() < 0.5 ? `aka ${at.n}` : `Directed by [[id:${pick(live())}][x]]`
        db.prepare('INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, text, Date.now(), Date.now())
        addPropertyValue(ctx, { id: newBlockId(), blockId: holder, propertyId: AKA }, text, id)
      },
      () => {
        const v = values()
        if (v.length > 0) updateBlock(ctx, pick(v), random() < 0.5 ? `word ${at.n}` : `See [[id:${pick(live())}][x]]`, null)
      },
      // A row linking to a value, and a value a second row names.
      () => {
        const v = values()
        if (v.length > 0) updateBlock(ctx, pick(live()), `Of [[id:${pick(v)}][v]] ${at.n}`, null)
      },
      () => {
        const v = values()
        if (v.length > 0) addPropertyValue(ctx, { id: newBlockId(), blockId: pick(live()), propertyId: AKA }, 'shared', pick(v))
      },
      // A value given a place, or a tag, and either taken off again.
      () => {
        const v = values()
        if (v.length > 0) createPlacement(ctx, pick(v), pick([HOME, ...live()]), `v${String(at.n).padStart(5, '0')}`)
      },
      () => {
        const v = values()
        if (v.length > 0) (random() < 0.5 ? addTag : removeTag)(ctx, pick(v), 'idea')
      },
      () => {
        const named = db
          .prepare('SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.property_id = ? ORDER BY v.rowid')
          .pluck()
          .all(AKA) as string[]
        if (named.length > 0) removePropertyValue(ctx, pick(named))
      },
      // A fixed field's options: a row made under the options, or under an
      // option, which turns it into a group of them.
      () => createBlock(ctx, `Option ${at.n}`, null, pick([OPTIONS, TODO, DONE]), `o${String(at.n).padStart(5, '0')}`),
    )
    check('before the walk')
    for (at.n = 0; at.n < STEPS; at.n++) {
      if (at.n % 100 === 0) await new Promise(resolve => setImmediate(resolve))
      let op = -1
      placesSaved.now = false
      const write = () => {
        op = Math.floor(random() * ops.length)
        if (saving.has(present(ops[op]))) placesSaved.now = true
        try {
          present(ops[op])()
        } catch (err) {
          // A refused step writes nothing the graph keeps that it can't
          // settle; the graph's log refusing a write is a bug.
          if (((err as { message?: string }).message ?? '').includes('graph_')) throw err
        }
      }
      // One step in ten is a large write of three (EA15b part 3): in slices,
      // inside one transaction, the graph settled and the window's copy
      // taking its part with each slice's change set.
      if (throughLineAt(at.n)) await throughLine(db, [write, write, write], slice)
      else write()
      check(`step ${at.n} (op ${op})`)
    }
    expect(reopened.n).toBe(0)
    expect(reached).toEqual({ day: true, folded: true, option: true, drawnAsRow: true, laidOut: true, leftLaidOut: true })
    // The graph built again, as a load builds it, keeps every place by id.
    const places = placesById(db)
    buildGraph(db)
    expect(placesById(db)).toEqual(places)
  })

  // A drag's save and the layout's at its end, before any settle: each an
  // upsert, whose conflict clause a trigger's own gives way to. A log row
  // met twice aborted the second save (found 2026-11-09 by the drag's e2e).
  it('takes a place saved twice before a settle, and a text and its tags written twice', () => {
    const { ctx, check } = session()
    const id = db.prepare('SELECT id FROM graph_nodes WHERE id NOT LIKE ? ORDER BY slot LIMIT 1').pluck().get('tag:%') as string
    writeGraphPositions(ctx, [[id, 1, 2]])
    writeGraphPositions(ctx, [[id, 3, 4]])
    expect(db.prepare('SELECT x, y FROM graph_node_positions WHERE node_id = ?').get(id)).toEqual({ x: 3, y: 4 })
    updateBlock(ctx, id, 'Once', null)
    updateBlock(ctx, id, 'Twice', null)
    check('after two saves and two texts')
  })

  // Found by the walk under ALEPH_WALK_SEED=4 (2026-11-21): a tag carried by
  // one row, placed; the row trashed lets the tag node go, and its place is
  // kept, as the row in the trash still carries the tag. The tag replaced by
  // another sends its tag block to the trash, where it still names the tag;
  // that block gone for good leaves the tag carried by no block and named by
  // no tag block, so its place goes, as the graph built again drops it.
  it('lets an undrawn tag node’s place go once nothing names the tag', () => {
    const { ctx, check } = session()
    const made = createBlock(ctx, 'Lone', null, HOME, 'zz').block.id
    addTag(ctx, made, 'lonely')
    const tagBlock = db.prepare('SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.content = ?').pluck().get(TAGS, 'lonely') as string
    check('tagged')
    writeGraphPositions(ctx, [[tagNodeId('lonely'), 5, 6]])
    check('placed')
    trashBlock(ctx, made)
    check('the row trashed')
    replaceTag(ctx, 'lonely', 'task')
    check('replaced')
    expect(placesById(db)).toContain(`${tagNodeId('lonely')} 5 6`)
    // The scan of undrawn tags' places follows only a write that can end a
    // tag's last name: a link typed in a live row, which the graph reads
    // again (a plain word only relabels it), runs none.
    const scans = countTagScans()
    try {
      updateBlock(ctx, WRITE, `A word and [[id:${STEP}][a link]]`, null)
      check('a link typed in a live row')
      expect(scans.n, 'a typed link scans no tag places').toBe(0)
      deleteForGood(ctx, [tagBlock])
      check('its tag block gone for good')
      expect(scans.n, 'a block gone for good scans them').toBeGreaterThan(0)
    } finally {
      scans.stop()
    }
    const places = placesById(db)
    expect(places.some(p => p.startsWith(`${tagNodeId('lonely')} `))).toBe(false)
    buildGraph(db)
    expect(placesById(db)).toEqual(places)
  })

  // EA14d, part 3: a window holds the graph by slot, and finds places for
  // slots. A slot let go and given to another node keeps none from a copy
  // that hadn't heard: the place it found was the node before's.
  it('saves a place by slot only where the copy held the node the slot holds now', () => {
    const { ctx } = session()
    const slotOf = (id: string) => db.prepare('SELECT slot FROM graph_nodes WHERE id = ?').pluck().get(id) as number
    const placeOf = (id: string) => db.prepare('SELECT x, y FROM graph_node_positions WHERE node_id = ?').get(id)
    // Each change set the windows hear: what the settles changed, numbered.
    let seq = 0
    const send = () => {
      settleGraph(db)
      takeGraphDelta(db, ++seq)
    }
    addTag(ctx, STEP, 'film')
    send()
    const s = slotOf(STEP)
    expect(graphSlots(ctx, [STEP, 'nothing']).slots).toEqual([s, null])
    expect(saveGraphPlaces(ctx, { seq: 1, slots: [s], x: [10], y: [20] }, 0)).toBe(1)
    expect(placeOf(STEP)).toEqual({ x: 10, y: 20 })
    // A copy older than the change set that gave the slot its node.
    expect(saveGraphPlaces(ctx, { seq: 0, slots: [s], x: [11], y: [21] }, 0)).toBe(0)
    expect(placeOf(STEP)).toEqual({ x: 10, y: 20 })
    // The step leaves the graph, and another node takes its slot.
    removeTag(ctx, STEP, 'film')
    settleGraph(db)
    addTag(ctx, DAY_ROW, 'film')
    settleGraph(db)
    const other = db.prepare('SELECT id FROM graph_nodes WHERE slot = ?').pluck().get(s) as string
    expect(other).toBeDefined()
    expect(other).not.toBe(STEP)
    // Not sent yet, and then sent: a copy that hasn't heard keeps none.
    expect(saveGraphPlaces(ctx, { seq: 1, slots: [s], x: [30], y: [40] }, 0)).toBe(0)
    send()
    expect(saveGraphPlaces(ctx, { seq: 1, slots: [s], x: [30], y: [40] }, 0)).toBe(0)
    expect(placeOf(other)).toBeUndefined()
    expect(saveGraphPlaces(ctx, { seq: 2, slots: [s], x: [30], y: [40] }, 0)).toBe(1)
    expect(placeOf(other)).toEqual({ x: 30, y: 40 })
    // A slot whose node stayed takes a place from any copy that held it,
    // a place saved since included.
    const write = slotOf(WRITE)
    expect(saveGraphPlaces(ctx, { seq: 0, slots: [write], x: [1], y: [2] }, 0)).toBe(1)
    expect(saveGraphPlaces(ctx, { seq: 0, slots: [write], x: [3], y: [4] }, 0)).toBe(1)
    expect(placeOf(WRITE)).toEqual({ x: 3, y: 4 })
    // A copy older than the windows' last read of everything holds none,
    // nor one older than the graph built again.
    expect(saveGraphPlaces(ctx, { seq: 2, slots: [write], x: [5], y: [6] }, 3)).toBe(0)
    buildGraph(db)
    expect(saveGraphPlaces(ctx, { seq: 2, slots: [slotOf(WRITE)], x: [5], y: [6] }, 0)).toBe(0)
    takeGraphDelta(db, ++seq)
    expect(saveGraphPlaces(ctx, { seq: 2, slots: [slotOf(WRITE)], x: [5], y: [6] }, 0)).toBe(0)
    expect(saveGraphPlaces(ctx, { seq: 3, slots: [slotOf(WRITE)], x: [7], y: [8] }, 0)).toBe(1)
    expect(placeOf(WRITE)).toEqual({ x: 7, y: 8 })
  })

  // Found by the Graph's e2e specs: a run's places log nothing, and the
  // session sent no change set for them, so a window kept none.
  it('owes the windows a change set after a run’s places, which log nothing (EA14d, part 5)', () => {
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    settleGraph(db)
    takeGraphDelta(db)
    expect(graphOwed(db)).toBe(false)
    const slots = db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]
    expect(saveLayout(ctx, slots, s => [s, -s])).toBe(slots.length)
    expect(graphOwed(db)).toBe(true)
    const delta = present(takeGraphDelta(db))
    expect(delta.chunks?.length).toBeGreaterThan(0)
    expect(graphOwed(db)).toBe(false)
    const window = held(new HeldGraph(openGraph(ctx, 0)))
    for (const slot of slots) expect(window.nodes.get(slot)).toMatch(new RegExp(` ${slot} ${-slot}$`))
  })

  // E84: a drop's settle names the slots a person placed (`hand`). They are
  // saved as own places, which the shared document keeps; a neighbour the
  // settle moved keeps its own place where it holds one, else its layout's.
  it('a drop’s settle saves the hand as own places, a neighbour as its layout’s, and an own neighbour as its own', () => {
    const { ctx } = session()
    const all = db.prepare('SELECT slot, id FROM graph_nodes ORDER BY slot').raw().all() as Array<[number, string]>
    const [[A, idA], [B, idB], [C, idC]] = all as [[number, string], [number, string], [number, string]]
    saveLayout(ctx, all.map(([s]) => s), s => [s, -s])
    writeGraphPositions(ctx, [[idC, 500, 600]])
    settleGraph(db)
    takeGraphDelta(db)
    const window = new HeldGraph(openGraph(ctx, 0))
    const own = (id: string) => db.prepare('SELECT x, y FROM graph_node_positions WHERE node_id = ?').raw().get(id)
    const layout = (slot: number) => db.prepare('SELECT x, y FROM graph_layout WHERE slot = ?').raw().get(slot)
    expect(saveGraphPlaces(ctx, { seq: 0, slots: [A, B, C], x: [10.4, 20.6, 30], y: [11, 21, 31], hand: [A] }, 0)).toBe(3)
    expect(own(idA)).toEqual([10, 11])
    expect(own(idC)).toEqual([30, 31])
    expect(own(idB)).toBeUndefined()
    expect(layout(B)).toEqual([21, 21])
    expect(graphOwed(db)).toBe(true)
    settleGraph(db)
    const delta = takeGraphDelta(db) ?? { nodes: [], edges: [], labels: [], tags: [] }
    // The neighbour goes out as its slot's record, as the own places do: no chunk whole.
    expect(delta.chunks).toBeUndefined()
    const sent = new Map<number, number[]>()
    for (let i = 0; i < delta.nodes.length; i += 5) sent.set(delta.nodes[i] ?? -1, delta.nodes.slice(i + 3, i + 5))
    expect([...sent.keys()].sort((a, b) => a - b)).toEqual([A, B, C].sort((a, b) => a - b))
    expect(sent.get(B)).toEqual([21, 21])
    expect(sent.get(A)).toEqual([10, 11])
    // The chunks as stored carry all three, and the window's copy follows by the change set.
    const stored = rows(db)
    for (const [slot, place] of [[A, '10 11'], [B, '21 21'], [C, '30 31']] as const) expect(stored.nodes.get(slot)).toMatch(new RegExp(` ${place}$`))
    expect(sorted(held(new HeldGraph(openGraph(ctx, 1))).nodes)).toEqual(sorted(stored.nodes))
    expect(window.apply(1, delta)).toBe(true)
    expect(sorted(held(window).nodes)).toEqual(sorted(stored.nodes))
    // An empty hand is still a settle's: a neighbour with no own place takes none.
    expect(saveGraphPlaces(ctx, { seq: 0, slots: [B], x: [40], y: [41], hand: [] }, 0)).toBe(1)
    expect(own(idB)).toBeUndefined()
    expect(layout(B)).toEqual([40, 41])

    // A slot whose node the window's copy hadn't heard of saves nothing on this path either.
    let seq = 1
    const send = () => {
      settleGraph(db)
      takeGraphDelta(db, ++seq)
    }
    addTag(ctx, STEP, 'film')
    send()
    const s = db.prepare('SELECT slot FROM graph_nodes WHERE id = ?').pluck().get(STEP) as number
    expect(saveGraphPlaces(ctx, { seq: 1, slots: [s], x: [70], y: [71], hand: [s] }, 0)).toBe(0)
    expect(saveGraphPlaces(ctx, { seq: 1, slots: [s], x: [70], y: [71], hand: [] }, 0)).toBe(0)
    expect(own(STEP)).toBeUndefined()
    expect(layout(s)).toBeUndefined()
    expect(saveGraphPlaces(ctx, { seq: 2, slots: [s, B], x: [70, 50], y: [71, 51], hand: [s] }, 0)).toBe(2)
    expect(own(STEP)).toEqual([70, 71])
    expect(layout(B)).toEqual([50, 51])
  })

  /** A workspace of 2,100 tagged rows in a database of its own, its graph settled: its context and its nodes' slots. */
  function largeGraph(): { ctx: Ctx; slots: number[] } {
    db.close()
    db = openDatabase(join(dir, 'large'))
    const rowId = (n: number) => `aa000000-0000-4000-a000-${String(n).padStart(12, '0')}`
    const heading = (lvl: number, title: string, id: string) => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-20 Tue 09:00]\n:END:\n`
    let org = heading(1, 'Root', '00000000-0000-0000-0000-000000000001') + heading(2, 'Home', '00000000-0000-0000-0000-000000000008')
    for (let i = 1; i <= 2100; i++) org += heading(3, `Row ${String(i)} :t:`, rowId(i))
    loadWorkspace(db, org)
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    settleGraph(db)
    takeGraphDelta(db)
    const slots = db.prepare('SELECT slot FROM graph_nodes ORDER BY slot').pluck().all() as number[]
    expect(slots.length).toBeGreaterThan(2001)
    return { ctx, slots }
  }

  /** How many statements `act` runs, each run, get, all and iterate counted. */
  function statementsOf(act: () => void): number {
    type Call = (...args: unknown[]) => unknown
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as Record<'run' | 'get' | 'all' | 'iterate', Call>
    const originals = { run: proto.run, get: proto.get, all: proto.all, iterate: proto.iterate }
    let count = 0
    for (const [name, original] of Object.entries(originals) as Array<[keyof typeof originals, Call]>) {
      proto[name] = function (this: unknown, ...args: unknown[]) {
        count++
        return original.apply(this, args)
      }
    }
    try {
      act()
    } finally {
      Object.assign(proto, originals)
    }
    return count
  }

  // E84's measure: a drop's neighbours are written by chunk and one
  // statement, so the save runs the same statements with 20 as with 2,000.
  it('a drop’s statements do not grow with its neighbours', () => {
    const { ctx, slots } = largeGraph()
    saveLayout(ctx, slots, s => [s, -s])
    takeGraphDelta(db)
    const before = new HeldGraph(openGraph(ctx, 0))
    // What each drop's change set carries to a window.
    const sends: GraphDelta[] = []
    const drop = (neighbours: number, by: number): number =>
      statementsOf(() => {
        const moved = slots.slice(0, neighbours + 1)
        const saved = saveGraphPlaces(ctx, { seq: 0, slots: moved, x: moved.map(s => s + by), y: moved.map(s => by - s), hand: moved.slice(0, 1) }, 0)
        expect(saved).toBe(moved.length)
        settleGraph(db)
        sends.push(takeGraphDelta(db) ?? { nodes: [], edges: [], labels: [], tags: [] })
      })
    const few = drop(20, 7)
    const many = drop(2000, 9)
    expect(many).toBe(few)
    expect(few).toBeLessThanOrEqual(40)
    // The change set follows what moved, a record a slot, and carries no chunk whole:
    // a node chunk is 256 KB, and a drop's 2,000 neighbours can span many at a million nodes.
    expect(sends.map(delta => [delta.nodes.length, delta.chunks])).toEqual([
      [21 * 5, undefined],
      [2001 * 5, undefined],
    ])
    expect(JSON.stringify(sends[1]).length).toBeLessThan(60_000)
    // A window that held the graph before the drops stands where one opening it now does.
    expect(sorted(held(before).nodes)).not.toEqual(sorted(held(new HeldGraph(openGraph(ctx, 2))).nodes))
    for (const [i, delta] of sends.entries()) expect(before.apply(i + 1, delta)).toBe(true)
    expect(sorted(held(before).nodes)).toEqual(sorted(held(new HeldGraph(openGraph(ctx, 2))).nodes))
    expect(db.prepare('SELECT COUNT(*) FROM graph_node_positions').pluck().get()).toBe(1)
    const last = slots[2000] ?? -1
    expect(db.prepare('SELECT x, y FROM graph_layout WHERE slot = ?').raw().get(last)).toEqual([last + 9, 9 - last])
  })

  // The open's settle (E84's follow-up, the user's answer of 2026-12-02): an
  // open that finds new nodes beside placed ones settles them there, and
  // names no one as having placed them (`movementSavedAs`), so its places
  // are layout, the shared document keeps none, and the save runs the same
  // statements whatever the new nodes' count.
  it('an open’s settle saves the new nodes it places as layout, no own place, its statements the same for 20 as for 2,000', () => {
    const { ctx, slots } = largeGraph()
    // A graph with 50 nodes placed; the rest are new.
    saveLayout(ctx, slots.slice(0, 50), s => [s, -s])
    settleGraph(db)
    takeGraphDelta(db)
    const window = new HeldGraph(openGraph(ctx, 0))
    const kept = (from: number, count: number, by: number) => {
      const fresh = slots.slice(from, from + count)
      const scene = { seq: 0, slots: fresh, x: fresh.map(s => s + by), y: fresh.map(s => by - s) }
      const saves = placesSaved(scene, fresh.map((_, i) => i), movementSavedAs(false, null), 20_000)
      expect(saves.map(save => [save.whole, save.hand])).toEqual([[undefined, []]])
      return statementsOf(() => {
        for (const save of saves) expect(saveGraphPlaces(ctx, save, 0)).toBe(count)
      })
    }
    const few = kept(50, 20, 3)
    const many = kept(70, 2000, 5)
    expect(many).toBe(few)
    expect(few).toBeLessThanOrEqual(40)
    expect(db.prepare('SELECT COUNT(*) FROM graph_node_positions').pluck().get()).toBe(0)
    const layout = (slot: number) => db.prepare('SELECT x, y FROM graph_layout WHERE slot = ?').raw().get(slot)
    expect(layout(slots[50] ?? -1)).toEqual([(slots[50] ?? -1) + 3, 3 - (slots[50] ?? -1)])
    expect(layout(slots[2069] ?? -1)).toEqual([(slots[2069] ?? -1) + 5, 5 - (slots[2069] ?? -1)])
    // A window's copy follows by the change set, and one opening the graph now stands where it does.
    settleGraph(db)
    expect(window.apply(1, takeGraphDelta(db) ?? { nodes: [], edges: [], labels: [], tags: [] })).toBe(true)
    expect(sorted(held(window).nodes)).toEqual(sorted(held(new HeldGraph(openGraph(ctx, 1))).nodes))
    // A rebuild of the graph from the index loses none of them.
    const placed = placesById(db)
    buildGraph(db)
    expect(placesById(db)).toEqual(placed)
  })

  // E105: a run's batch is patched into its chunks and written in one
  // statement, so a batch of 2,000 runs the statements one of 100 does.
  it('a run’s statements do not grow with its places', () => {
    const { ctx, slots } = largeGraph()
    const run = (count: number, by: number) =>
      statementsOf(() => {
        expect(saveLayout(ctx, slots.slice(0, count), s => [s + by, by - s])).toBe(count)
      })
    const few = run(100, 3)
    const many = run(2000, 5)
    expect(many).toBe(few)
    expect(few).toBeLessThanOrEqual(40)
    const last = slots[1999] ?? -1
    expect(db.prepare('SELECT x, y FROM graph_layout WHERE slot = ?').raw().get(last)).toEqual([last + 5, 5 - last])
  })

  // A change to a node many rows link to reads its own rows alone (ME9): the links into it are other
  // rows', each logged when it changes, so the settle reads them only when whether the node ends a
  // link may have changed. A tag added to it is such a change, counted by the statements it and its
  // settle run.
  it('settles a tag added to a node that rows link to without reading the links into it', () => {
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    settleGraph(db)
    for (let i = 0; i < 30; i++) createBlock(ctx, `Mention ${String(i)} of [[id:${WRITE}][the thing]]`, null, HOME, `zz${String(i).padStart(2, '0')}`)
    settleGraph(db)
    takeGraphDelta(db)
    const tagged = statementsOf(() => {
      addTag(ctx, WRITE, 'idea')
      settleGraph(db)
    })
    // 108 statements with the rule, 173 with every block reading its links in, at 30 rows linking.
    expect(tagged).toBeLessThanOrEqual(130)
    expect(shapeOf(kept(db))).toEqual(shapeOf(whole(db)))
  })

  it('builds the same graph again from the same index', () => {
    settleGraph(db)
    const before = shapeOf(kept(db))
    buildGraph(db)
    expect(shapeOf(kept(db))).toEqual(before)
  })

  // Settings › Features (your answers of 2026-11-18): the Graph off on this
  // computer, nothing keeps it as the writes come, and its log is let go; on
  // again, it is built from the index, each node at its layout place, and
  // its change set carries it whole.
  it('is kept no more while off, and built again, each node where it was, when it comes back', () => {
    settleGraph(db)
    takeGraphDelta(db)
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    saveLayout(ctx, graphSlots(ctx, [WRITE]).slots.filter((slot): slot is number => slot !== null), () => [123, 456])
    const placed = placesById(db).filter(p => p.startsWith(WRITE))
    keepGraph(db, false)
    const made = createBlock(ctx, `About [[id:${WRITE}][the thing]]`, null, HOME, 'zz')
    settleGraph(db)
    expect(graphOwed(db)).toBe(false)
    expect(db.prepare('SELECT COUNT(*) FROM graph_pending').pluck().get()).toBe(0)
    expect(shapeOf(kept(db))).not.toEqual(shapeOf(whole(db)))
    keepGraph(db, true)
    expect(shapeOf(kept(db))).toEqual(shapeOf(whole(db)))
    expect(graphSlots(ctx, [made.block.id]).slots[0]).not.toBeNull()
    expect(placesById(db).filter(p => p.startsWith(WRITE))).toEqual(placed)
    expect(takeGraphDelta(db)).toMatchObject({ whole: true })
  })
})
