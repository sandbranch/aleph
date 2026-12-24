import { newBlockId, type BlockWithPlacement, type DrawnTemplate, type SearchQuery, now } from '@aleph/shared'

// The Template rows a calendar node draws from no block (backlog #1586,
// docs/plans/calendar-tags.md, part 3). The main process answers which rows
// a node draws (`get_drawn_template`); this module gives each one the ids its
// copy will take, kept for the pair of node and Template row while the window
// lives, so a row drawn again is the same row, and the copy a gesture makes
// stands in the drawn row's place with nothing remounted.
//
// A drawn row is in no list the main process reads. It is one while the
// answer names it and the list it stands in holds no row of its ids: the
// copy made at the key lands in that list, and from then on the row is the
// list's.

/** A drawn row: the node that draws it, the Template row it shows, and the row under the ids its copy will take. */
export interface DrawnEntry {
  nodeId: string
  sourceId: string
  row: BlockWithPlacement
  /** A search row's query, the Template search's own (part 4). */
  query?: SearchQuery
}

const ids = new Map<string, { blockId: string; placementId: string }>()
const byNode = new Map<string, readonly DrawnEntry[]>()
const byId = new Map<string, DrawnEntry>()

/** The ids the copy of `sourceId` on `nodeId` takes: made once, the same at every read. */
function idsOf(nodeId: string, sourceId: string): { blockId: string; placementId: string } {
  const key = `${nodeId}:${sourceId}`
  let made = ids.get(key)
  if (made === undefined) ids.set(key, (made = { blockId: newBlockId(now()), placementId: crypto.randomUUID() }))
  return made
}

function forget(nodeId: string): void {
  for (const e of byNode.get(nodeId) ?? []) {
    if (byId.get(e.row.block.id) === e) byId.delete(e.row.block.id)
    if (byId.get(e.row.placement.id) === e) byId.delete(e.row.placement.id)
  }
  byNode.delete(nodeId)
}

/**
 * What `nodeId` draws now, from the main process's answer: each row under
 * the ids this window keeps for it, its parent's with it. Null: the node
 * draws nothing.
 */
export function takeDrawnTemplate(nodeId: string, template: DrawnTemplate | null): readonly BlockWithPlacement[] {
  forget(nodeId)
  if (template === null || template.rows.length === 0) return NONE
  const mine = new Map(template.rows.map((r) => [r.row.block.id, idsOf(nodeId, r.sourceId)]))
  const entries = template.rows.map(({ sourceId, row, query }): DrawnEntry => {
    const own = idsOf(nodeId, sourceId)
    const parentId = row.placement.parentId === null ? null : (mine.get(row.placement.parentId)?.blockId ?? row.placement.parentId)
    return {
      nodeId,
      sourceId,
      ...(query !== undefined ? { query } : {}),
      row: { ...row, block: { ...row.block, id: own.blockId }, placement: { ...row.placement, id: own.placementId, blockId: own.blockId, parentId } },
    }
  })
  byNode.set(nodeId, entries)
  for (const e of entries) {
    byId.set(e.row.block.id, e)
    byId.set(e.row.placement.id, e)
  }
  return entries.map((e) => e.row)
}

/** The queries of the search rows `nodeId` draws, each as text, by the row's block id: what a later read is compared with. */
export function drawnQueries(nodeId: string): Map<string, string> {
  return new Map((byNode.get(nodeId) ?? []).flatMap((e) => (e.query === undefined ? [] : [[e.row.block.id, JSON.stringify(e.query)] as const])))
}

/** The node's rows are off screen: nothing of it is drawn. */
export function dropDrawnTemplate(nodeId: string): void {
  forget(nodeId)
}

/** The drawn row a block id or a placement id names, or undefined. */
export function drawnEntry(id: string): DrawnEntry | undefined {
  return byId.size === 0 ? undefined : byId.get(id)
}

/** Whether any row is drawn in this window: with none, a gesture asks nothing more. */
export function anyDrawn(): boolean {
  return byId.size > 0
}

/** The rows drawn under `parentId`, in their order: a node's own, or those under one of its drawn rows or copies. */
export function drawnUnder(parentId: string): DrawnEntry[] {
  const out: DrawnEntry[] = []
  for (const entries of byNode.values()) for (const e of entries) if (e.row.placement.parentId === parentId) out.push(e)
  return out.sort((a, b) => (a.row.placement.position < b.row.placement.position ? -1 : a.row.placement.position > b.row.placement.position ? 1 : 0))
}

/**
 * `stored`, the rows a list holds, with the rows `drawn` draws under
 * `parentId` each where its copy would stand. A drawn row the list holds
 * already (its copy, made at the key) is the list's. A list a view orders
 * shows the drawn rows first.
 */
export function withDrawnRows(parentId: string, stored: BlockWithPlacement[], drawn: readonly BlockWithPlacement[]): BlockWithPlacement[] {
  if (drawn.length === 0) return stored
  const held = new Set(stored.map((r) => r.placement.id))
  const mine = drawn.filter((r) => r.placement.parentId === parentId && !held.has(r.placement.id))
  if (mine.length === 0) return stored
  if (stored.some((r) => r.view !== undefined)) return [...mine, ...stored]
  const out = [...stored, ...mine]
  // Stable: rows at one position keep the list's rows first.
  return out
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (a.row.placement.position < b.row.placement.position ? -1 : a.row.placement.position > b.row.placement.position ? 1 : a.i - b.i))
    .map((x) => x.row)
}

const NONE: readonly BlockWithPlacement[] = []
