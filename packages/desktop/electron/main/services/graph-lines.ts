// What a line of the Graph is (docs/plans/graph-line-names.md): the fields
// that join its two nodes, and whether a link in text or a placement does
// too. The kept graph holds each line's two ends and its kind alone
// (`graph-kept.ts`); its fields are read when a window needs them, for the
// lines it lights or shows close up (`graphLines`), and whole, off the main
// process, for the card's filter (`graphLinesWhole`). The first reads by
// `GraphRule`, the second by `projectGraph`, as the kept graph is settled and
// built, and `graph-lines.test.ts` holds the two to one another.

import type { Database } from 'better-sqlite3'
import {
  GRAPH_EDGE_LINK,
  GRAPH_LINES_MOST,
  lineHidden,
  plainInline,
  type GraphLine,
  type GraphLineFilter,
  type GraphLines,
  type GraphLinesWhole,
} from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx } from './context.js'
import { pairKey, projectGraph, type Joins } from './graph.js'
import { settleGraph } from './graph-kept.js'
import { GraphRule } from './graph-rule.js'
import { sectionsByField } from './tag-field-settings.js'

/** A field of a single block's own is known by its key alone (`fieldKey`). */
const OWN_KEY = 'key:'

/** Each field's name: its definition's, else its key. */
function fieldNames(db: Database, ids: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>()
  const read = statement(db, 'SELECT b.content, (SELECT key FROM block_properties WHERE property_id = b.id LIMIT 1) FROM blocks b WHERE b.id = ?', {
    raw: true,
  })
  for (const id of ids) {
    if (out.has(id)) continue
    if (id.startsWith(OWN_KEY)) {
      out.set(id, id.slice(OWN_KEY.length))
      continue
    }
    const row = read.get(id) as [string, string | null] | undefined
    out.set(id, plainInline(row?.[0] ?? '').trim() || (row?.[1] ?? ''))
  }
  return out
}

/** The lines at the edge slots asked, `GRAPH_LINES_MOST` at most: null for a slot no link holds. */
export function graphLines(ctx: Ctx, asked: readonly number[]): GraphLines {
  const { db } = ctx
  settleGraph(db)
  const slots = asked.slice(0, GRAPH_LINES_MOST)
  const edge = statement(
    db,
    `SELECT s.id, t.id FROM graph_edges e JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target
      WHERE e.slot = ? AND e.kind = ${GRAPH_EDGE_LINK}`,
    { raw: true },
  )
  const ends = slots.map((slot) => edge.get(slot) as [string, string] | undefined)
  // Each source's links are read once, however many of its lines are asked.
  const rule = new GraphRule(db)
  const drawn = new Map<string, Map<string, Set<string | null>>>()
  const joinsOf = (source: string): Map<string, Set<string | null>> => {
    let to = drawn.get(source)
    if (to !== undefined) return to
    to = new Map()
    drawn.set(source, to)
    const joins = to
    rule.joinsFrom(source, (target, field) => {
      const by = joins.get(target)
      if (by === undefined) joins.set(target, new Set([field]))
      else by.add(field)
    })
    return to
  }
  const by = ends.map((pair) => (pair === undefined ? [] : [...(joinsOf(pair[0]).get(pair[1]) ?? [])]))
  const fields = by.map((all) => all.filter((field) => field !== null))
  const names = fieldNames(db, fields.flat())
  const refs = fields.flatMap((ids, i) => ids.map((id) => ({ blockId: ends[i]?.[0] ?? '', propertyId: id.startsWith(OWN_KEY) ? null : id })))
  const inverses = sectionsByField(db, refs)
  let at = 0
  const lines = ends.map((pair, i): GraphLine | null => {
    const named = (fields[i] ?? []).map((id) => ({ id, name: names.get(id) ?? '', inverse: inverses[at++] ?? null }))
    return pair === undefined ? null : { fields: named, linked: by[i]?.includes(null) ?? false }
  })
  return { slots, lines }
}

/** Whether a field is still there, in the trash too: one unticked keeps its untick until it is gone for good. */
function fieldStands(db: Database, id: string): boolean {
  const row = id.startsWith(OWN_KEY)
    ? statement(db, 'SELECT 1 FROM block_properties WHERE property_id IS NULL AND key = ? LIMIT 1').get(id.slice(OWN_KEY.length))
    : statement(db, 'SELECT 1 FROM blocks WHERE id = ?').get(id)
  return row !== undefined
}

/**
 * Every line read at once, for the card: the fields that draw one, by name,
 * and the lines the filter hides. It reads every block, so a window's ask
 * runs on the search thread (`search-runs.ts`), on the graph as last settled.
 */
export function readLinesWhole(db: Database, filter: GraphLineFilter): GraphLinesWhole {
  const joins: Joins = new Map()
  projectGraph(db, joins)
  const off = new Set(filter.fields)
  const counts = new Map<string, number>()
  const hidden: number[] = []
  const idOf = new Map(statement(db, 'SELECT slot, id FROM graph_nodes', { raw: true }).all() as Array<[number, string]>)
  const edges = statement(db, `SELECT slot, source, target FROM graph_edges WHERE kind = ${GRAPH_EDGE_LINK} ORDER BY slot`, { raw: true })
  for (const [slot, source, target] of edges.iterate() as IterableIterator<[number, number, number]>) {
    const by = joins.get(pairKey(idOf.get(source) ?? '', idOf.get(target) ?? ''))
    if (by === undefined) continue
    const fields: string[] = []
    for (const field of by) {
      if (field === null) continue
      fields.push(field)
      counts.set(field, (counts.get(field) ?? 0) + 1)
    }
    if (lineHidden(fields, by.has(null), off, filter.properties)) hidden.push(slot)
  }
  const names = fieldNames(db, counts.keys())
  const fields = [...counts].map(([id, count]) => ({ id, name: names.get(id) ?? '', count }))
  fields.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
  return { fields, hidden, gone: filter.fields.filter((id) => !fieldStands(db, id)) }
}

/** `readLinesWhole` on the search thread, or here when there is none. */
export async function graphLinesWhole(ctx: Ctx, filter: GraphLineFilter): Promise<GraphLinesWhole> {
  settleGraph(ctx.db)
  return (await ctx.graphLines?.(filter)) ?? readLinesWhole(ctx.db, filter)
}
