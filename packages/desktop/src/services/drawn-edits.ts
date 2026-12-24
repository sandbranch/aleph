// A gesture on a row a calendar node draws from no block makes its copy
// first (backlog #1586, docs/plans/calendar-tags.md, part 3). The drawn row
// already stands under the ids its copy takes (`lib/drawn-rows.ts`), so the
// gesture's own edit names it as any row; this module puts the `drawn` ops
// ahead of it: one for the row, for each drawn row it stands under, and for
// the drawn rows above it in its list, so the order the Template gives
// holds once some are written and some still drawn. A row deleted makes its
// copy alone, which the delete then takes out of the node for good
// (`:TEMPLATE_DELETED:`).

import { drawnAroundPlace, drawnRowMade, listKey, present, type BlockWithPlacement, type DrawnOp, type OutlineOp, now } from '@aleph/shared'
import { anyDrawn, drawnEntry, drawnUnder, type DrawnEntry } from '../lib/drawn-rows.js'
import { bridgeLandEdit, bridgeSettleEdit, bridgeShownList } from './data-version-bridge.js'
import { historyStore } from './history/history-store.js'
import { attachToTextEdit } from './history/text-edit-coalesce.js'
import type { Command } from './history/types.js'
import { rawLocalDataService } from './local-data-service.js'
import { setDrawnMaker } from './drawn-writes.js'

/** The drawn ops a gesture needs ahead of its own, and the rows they make, by placement. */
export interface DrawnAhead {
  ops: DrawnOp[]
  rows: Map<string, BlockWithPlacement>
}

/** Whether a drawn row still waits for its copy: the list it stands in holds no row of its ids. */
function waits(e: DrawnEntry): boolean {
  return bridgeShownList(listKey(e.row.placement.parentId))?.some((r) => r.placement.id === e.row.placement.id) !== true
}

/** Whether `id` names a drawn row that still waits for its copy. */
function waitsById(id: string): boolean {
  const e = drawnEntry(id)
  return e !== undefined && waits(e)
}

/** The rows to make, each after the row it stands under and the rows above it. */
function gather(): { add: (e: DrawnEntry, above: boolean) => void; placed: (parentId: string | null, position: string) => void; out: DrawnEntry[] } {
  const out: DrawnEntry[] = []
  const seen = new Set<string>()
  const add = (e: DrawnEntry, above: boolean): void => {
    if (seen.has(e.row.block.id) || !waits(e)) return
    const parentId = e.row.placement.parentId
    const parent = parentId === null ? undefined : drawnEntry(parentId)
    if (parent !== undefined) add(parent, above)
    if (above && parentId !== null) {
      for (const sibling of drawnUnder(parentId)) {
        if (sibling.row.placement.position >= e.row.placement.position) break
        add(sibling, false)
      }
    }
    if (seen.has(e.row.block.id)) return
    seen.add(e.row.block.id)
    out.push(e)
  }
  // A row put above a drawn row: the drawn rows before its place, and the
  // one right after it, so the row stays where it was put between them. A
  // row put below every drawn row makes none: they keep their place above.
  // A connection's write follows the same rule (`drawnAroundPlace`).
  const placed = (parentId: string | null, position: string): void => {
    if (parentId === null) return
    for (const sibling of drawnAroundPlace(drawnUnder(parentId).filter(waits), position)) add(sibling, false)
  }
  return { add, placed, out }
}

function aheadOf(entries: readonly DrawnEntry[], at: number): DrawnAhead | null {
  if (entries.length === 0) return null
  const ops: DrawnOp[] = []
  const rows = new Map<string, BlockWithPlacement>()
  for (const { nodeId, sourceId, row } of entries) {
    ops.push({
      kind: 'drawn',
      nodeId,
      sourceId,
      blockId: row.block.id,
      placementId: row.placement.id,
      parentId: present(row.placement.parentId),
      position: row.placement.position,
      at,
    })
    rows.set(row.placement.id, drawnRowMade(row, at))
  }
  return { ops, rows }
}

/** Each id an op names as a row to change, and each place it puts a row at. */
function namedBy(op: OutlineOp): { ids: string[]; alone?: string[]; places?: Array<[string | null, string]> } {
  switch (op.kind) {
    case 'move':
      return { ids: [op.blockId, op.placementId, ...(op.to.parentId === null ? [] : [op.to.parentId])], places: [[op.to.parentId, op.to.position]] }
    case 'create':
    case 'restore':
      return { ids: op.parentId === null ? [] : [op.parentId], places: [[op.parentId, op.position]] }
    case 'reify':
      return { ids: [op.placementId, op.canonicalId] }
    case 'unwrap':
      return { ids: [op.placementId, op.canonicalId] }
    case 'trash':
      return { ids: [], alone: [op.blockId] }
    case 'copy':
      return {
        ids: [op.parentId, ...op.sources.map((s) => s.blockId), ...op.made.map((m) => m.parentId)],
        places: op.made.map((m): [string, string] => [m.parentId, m.position]),
      }
    case 'drawn':
      return { ids: [] }
    case 'text':
    case 'task':
    case 'note':
      return { ids: [op.blockId] }
  }
}

/** What a gesture names: the rows it changes, the rows it takes away, and the places it puts a row at. */
interface Named {
  ids: Iterable<string>
  alone?: Iterable<string>
  places?: Iterable<readonly [string | null, string]>
}

/** The drawn ops the rows `named` need, made at `at`: null when none of them is a drawn row still waiting. */
function needed(named: Iterable<Named>, at: number): DrawnAhead | null {
  const { add, placed, out } = gather()
  const take = (ids: Iterable<string>, above: boolean): void => {
    for (const id of ids) {
      const e = drawnEntry(id)
      if (e !== undefined) add(e, above)
    }
  }
  for (const n of named) {
    take(n.ids, true)
    take(n.alone ?? [], false)
    for (const [parentId, position] of n.places ?? []) placed(parentId, position)
  }
  return aheadOf(out, at)
}

/**
 * The drawn ops `ops` need ahead of them: null when they name no drawn row,
 * which with no row drawn in the window is known at once.
 */
export function drawnAhead(ops: readonly OutlineOp[], at: number = now()): DrawnAhead | null {
  return anyDrawn() ? needed(ops.map(namedBy), at) : null
}

/** A drawn op as its undo step's command: the undo takes the copy away for good, and the row is drawn again. */
export function drawnCommand(op: DrawnOp): Command {
  return { kind: 'createBlock', blockId: op.blockId, placementId: op.placementId, parentId: op.parentId, position: op.position, blockType: null }
}

/** How `makeDrawn` is asked: see there. */
interface Making {
  typing?: string
  alone?: boolean
  live?: string
  places?: ReadonlyArray<readonly [string | null, string]>
}

/**
 * The drawn rows among `ids` made their copies, for a gesture that goes the
 * main process's way: landed at the key, sent, and resolved once the main
 * process holds them, so the gesture's own call finds its row. `typing`:
 * the row whose typing asks, its copy undone with the typing's step; any
 * other gesture's copies join the undo step that is open, or are a step of
 * their own. `alone`: a delete's row. `places`: where the gesture puts a
 * row, each a list and a position.
 */
export async function makeDrawn(ids: Iterable<string>, how: Making = {}): Promise<void> {
  const ahead = aheadFor(ids, how)
  if (ahead !== null) await send(ahead, how)
}

/** The drawn ops `ids` and `how.places` need now: null when no drawn row among them waits. */
function aheadFor(ids: Iterable<string>, how: Making): DrawnAhead | null {
  if (!anyDrawn()) return null
  const places = how.places ?? []
  return needed([how.alone === true ? { ids: [], alone: ids, places } : { ids, places }], now())
}

/** The copies landed at the key, recorded and sent: resolved once the main process holds them. */
async function send(ahead: DrawnAhead, how: Making): Promise<void> {
  const live = how.typing !== undefined && how.live !== undefined ? { live: { blockId: how.typing, content: how.live } } : {}
  const seq = bridgeLandEdit(ahead.ops, undefined, { made: ahead.rows, ...live })
  const step = recorded(ahead, how.typing)
  try {
    await rawLocalDataService.applyOutlineEdit({ ops: ahead.ops })
    if (seq !== null) bridgeSettleEdit(seq, true)
  } catch (err) {
    if (seq !== null) bridgeSettleEdit(seq, false)
    if (step !== null) historyStore.dropStep(step)
    throw err
  }
}

/**
 * `run`, a write that names `ids` or places a row at `how.places`, after the
 * copies it needs, the copies and the write one undo step. With none to
 * make, `run` alone, as it would have run.
 */
function afterDrawn(ids: Iterable<string>, how: Making, run: () => unknown): unknown {
  const ahead = aheadFor(ids, how)
  if (ahead === null) return run()
  return historyStore.batch('drawn', async () => {
    await send(ahead, how)
    return run()
  })
}

// The data service's wrapper (`drawn-writes.ts`) makes its copies through here.
setDrawnMaker({ after: afterDrawn, waits: waitsById })

/** The copies in the undo history: attached to the typing of `typing`, or recorded as a step; the step, when it is one of its own. */
function recorded(ahead: DrawnAhead, typing: string | undefined): ReturnType<typeof historyStore.recordStep> {
  const commands = ahead.ops.map(drawnCommand)
  if (typing !== undefined) {
    for (const command of commands) attachToTextEdit(typing, command)
    return null
  }
  const step = historyStore.recordStep('drawn', commands, null)
  if (step !== null) step.rows = new Map(ahead.rows)
  return step
}
