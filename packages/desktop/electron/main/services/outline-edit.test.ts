// A gesture made at the key (P4, docs/plans/p4-instant-row-move.md) is the
// window's prediction of what the main process will hold: over the org
// writer's workspace and its random walk (`test-support/writer-workspace.ts`),
// with views set on random rows as it goes, each gesture on random rows is
// computed from the lists the window would hold (`indentEdit`, `splitEdit`,
// `tickEdit`, …) and landed on them (`applyOutlineOps`), a list a view
// orders that a move goes into as the main process reads it ahead
// (`previewOutlineEdit`), a row made under a block whose tags give its rows
// a tag dressed as the main process reads such a row ahead (`madeUnder`),
// then applied here (`applyOutlineEdit`): every list read again equals the
// window's, row for row, facts included. And an edit whose rows have moved
// since, or that a write would put elsewhere, is refused whole, with nothing written.
import { listRowsApart } from '../../../test-support/list-rows.js'
import { touchedBy, untouched } from '../../../test-support/outline-edit-touched.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  applyOutlineOps,
  generateKeyBetween,
  indentEdit,
  indentOp,
  LIBRARY_BLOCK_ID,
  listKey,
  outdentEdit,
  outdentOp,
  present, splitEdit,
  childEdit,
  linesEdit,
  removeEdit,
  swapEdit,
  tickEdit,
  mergeEdit,
  indentRunsEdit,
  outdentRunsEdit,
  dropEdit,
  type UnwrapAhead,
  TAGS_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  movesInsideItself,
  movesDoneOutOfSight,
  rowsMovedBy,
  ROOT_BLOCK_ID,
  type BlockWithPlacement,
  type BlockView,
  type KeyEdit,
  type MoveOp,
  type OutlineEdit,
  type PasteSlot,
  type RowFacts,
  type PastedNode,
  isNoView,
  rowsEdit,
  copyEdit,
  withFillTokens,
  configRowOf,
  configSplitRefused,
  configMoveRefused,
  configSplitEdit,
  slotEdit,
  lastChildEdit,
  type ConfigRow,
  TEMPLATE_KIND,
  type MadeUnder,
  type BlockKind,
} from '@aleph/shared'
import { letGo } from '../../../test-support/let-go.js'
import { NODE_LINK, NODE_LINK_ALL, SOLE_LINK, byPosition, insideLink, meaningApart, touchesLinkOnly, type Meant } from '../../../test-support/walk-links.js'
import { DIRECTOR, DONE, FILM, HOME, PERSON, PROJECT, SOURCE, STATUS, STEP, TASK, TODO, atTheirTime, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { headingAsLoaded, normalizeNote } from '@aleph/org'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { applyOutlineEdit, madeUnder, previewOutlineEdit } from './outline-edit.js'
import { childTagsUnder, setTagChildTag } from './tag-children.js'
import { setTagTask } from './tag-tasks.js'
import { wrapperFor } from '../../../src/lib/clone-wrapper.js'
import { definitionRows } from '../../../src/lib/definition-rows.js'
import { createSourceSearch } from './node-sources.js'
import { createPlacement, movePlacement } from './placement-edits.js'
import { getChildren, getChildrenOf } from './child-rows.js'
import { duplicateRows } from './paste-rows.js'
import { batchFieldFacts } from './row-facts.js'
import { isTagBlock } from './tag-routing.js'
import { getPlaceCount } from './block-reads.js'
import { addTag } from './tag-edits.js'
import { createBlock, setBlockNote, setTaskState } from './block-edits.js'
import { addTagProperty } from './tag-schema.js'
import { ensureTagContainer, findOrCreateTagBlock } from './tag-blocks.js'
import { addPropertyValue, getBlockProperties, removePropertyValue } from './block-properties.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { fillValueId } from './field-from-parent.js'
import { reconcileAllLibraryFiling } from './library-filing.js'
import { settleTrashHeld } from './trash-held.js'
import { getBlockView, setBlockView } from './views.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { isSchemaBlock } from './schema-blocks.js'
import { canonicalizeContentLinks } from './canonical.js'
import { drifted } from '../../../test-support/walk-drift.js'
import { DATED, copied, copiedValueLists, pastedNodes } from '../../../test-support/walk-copies.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-outline-edit-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ctxOf = (): Ctx => ({ db, requestOrgSync: () => {} })

/** Every list a window could hold: each parent's rows, as its read gives them. */
function everyList(ctx: Ctx): Map<string, BlockWithPlacement[]> {
  // In the order the blocks were made, so the seed walks one path every run.
  const parents = db
    .prepare('SELECT b.id FROM blocks b WHERE b.id IN (SELECT parent_id FROM placements) ORDER BY b.rowid')
    .pluck()
    .all() as string[]
  return new Map(parents.map((p) => [listKey(p), getChildren(ctx, p)]))
}

/**
 * The lists after the edit, as the window lands them: the edit's on top of
 * the rest, and the lists it read, a list read ahead with the edit made
 * (`overrides`) as it was read.
 */
function landed(
  before: Map<string, BlockWithPlacement[]>,
  made: KeyEdit,
  overrides: ReadonlyMap<string, readonly BlockWithPlacement[]> = new Map(),
): Map<string, BlockWithPlacement[]> {
  const held = new Map<string, readonly BlockWithPlacement[]>(before)
  for (const [key, rows] of made.lists) if (!held.has(key)) held.set(key, rows)
  const out = new Map(before)
  for (const [key, rows] of applyOutlineOps(held, made.edit.ops, made.rows)) out.set(key, rows)
  for (const [key, rows] of overrides) out.set(key, [...rows])
  // A list the window holds empty reads as none.
  for (const [key, rows] of out) if (rows.length === 0) out.delete(key)
  return out
}

/**
 * The rows a gesture changes elsewhere, which land with its change set and
 * the window leaves as they were: a clone made a wrapper takes a place from
 * its node, whose other rows count one place less and may stop being clones,
 * and the nodes its text links to count one mention less (a mention counts
 * each place of the text holding it).
 */
function elsewhere(edit: OutlineEdit, before: Map<string, BlockWithPlacement[]>, repointed: ReadonlySet<string>): Set<string> {
  // The Library's own row counts the nodes it files, which a stand-in made or
  // a place taken files or lets go: the filing's upkeep, elsewhere.
  const out = new Set<string>([LIBRARY_BLOCK_ID, ...repointed])
  const linkedFrom = (text: string) => {
    for (const target of [...text.matchAll(/\[\[id:([^\]]+)\]/g)].map((m) => present(m[1]))) out.add(target)
  }
  for (const op of edit.ops) {
    if (op.kind === 'reify') {
      out.add(op.canonicalId)
      linkedFrom([...before.values()].flat().find((r) => r.block.id === op.canonicalId)?.block.content ?? '')
    }
    // A link moved from one text to another counts the places of the text
    // that holds it now: the node it links to counts its mentions anew, the
    // links a text lost and the ones it gained alike.
    if (op.kind === 'text') {
      linkedFrom(op.before)
      linkedFrom(op.content)
      // A row renamed relabels the links to it (labels follow renames).
      for (const r of [...before.values()].flat()) if (r.block.content.includes(`[[id:${op.blockId}]`)) out.add(r.block.id)
    }
    if (op.kind === 'create') linkedFrom(op.content)
    // A task opened again under a parent hiding done tasks comes back into
    // its list there, which the window doesn't hold: the parent counts it.
    if (op.kind === 'task' && op.before === 'done' && op.after !== 'done') {
      const parents = db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').pluck().all(op.blockId) as string[]
      for (const parent of parents) if (getBlockView(db, parent)?.hideDone === true) out.add(parent)
    }
    // A row trashed: a row linking to it tints the link no more. Only a row
    // in the trash can (a live mention keeps the row from going). A wrapper
    // turned back into a clone of its node goes to the trash too.
    if (op.kind === 'trash' || op.kind === 'unwrap') {
      const gone = op.kind === 'trash' ? op.blockId : op.wrapperId
      for (const r of [...before.values()].flat()) if (r.facts?.links[gone] !== undefined) out.add(r.block.id)
    }
    // A row that is one link and holds no rows is a place of its node: a row
    // moved or made under it, or moved out of it, takes that place away or
    // gives it back.
    if (op.kind === 'move' || op.kind === 'create') {
      // A stand-in moved is a place of its node in its new parent, as filed.
      for (const parent of op.kind === 'move' ? [op.from.parentId, op.to.parentId, op.blockId] : [op.parentId]) {
        const text = [...before.values()].flat().find((r) => r.block.id === parent)?.block.content ?? ''
        if (/^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test(text.trim())) linkedFrom(text)
      }
    }
  }
  return out
}

/**
 * The lists a gesture changes that the window leaves to the read, with the
 * change set: a list a view orders that shows a block whose text, note or
 * box the edit writes (the write may move the row there), or a row changed
 * elsewhere, and the list of a parent hiding done tasks that a task opened
 * again comes back into.
 */
function readLater(edit: OutlineEdit, before: Map<string, BlockWithPlacement[]>, elsewhere: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  // A row changed elsewhere (a link relabelled by a rename) may move in a
  // list a view orders, the rows around it with it.
  for (const [key, rows] of before) if (rows.some((r) => r.view !== undefined && elsewhere.has(r.block.id))) out.add(key)
  for (const op of edit.ops) {
    if (op.kind !== 'text' && op.kind !== 'note' && op.kind !== 'task') continue
    for (const [key, rows] of before) if (rows.some((r) => r.block.id === op.blockId && r.view !== undefined)) out.add(key)
    if (op.kind === 'task' && op.before === 'done' && op.after !== 'done') {
      const parents = db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').pluck().all(op.blockId) as string[]
      for (const parent of parents) if (getBlockView(db, parent)?.hideDone === true) out.add(listKey(parent))
    }
  }
  return out
}

/**
 * The lists a gesture changes that the window leaves to the read, with the
 * change set, because a group's heading reads a node the gesture renamed: a
 * view grouping by a field heads a row's group with its value's text, which
 * may hold a mention of the node ("Directed by [[Ana]]", a value with no
 * place of its own). The window keeps the old name in the heading until the
 * change set lands, as it does for a mention in another row (your answer of
 * 2026-11-20). Only a list grouped by a field, with a row whose value names
 * a renamed node, is left.
 */
function headedByRenamed(edit: OutlineEdit, before: Map<string, BlockWithPlacement[]>): Set<string> {
  const out = new Set<string>()
  const renamed = edit.ops.flatMap((op) => (op.kind === 'text' ? [op.blockId] : []))
  if (renamed.length === 0) return out
  for (const [key, rows] of before) {
    const group = key === 'null' ? undefined : getBlockView(db, key)?.groupPropertyId
    if (group === undefined || group === null) continue
    // What a value's heading reads: its own text and its node's, where it
    // names one.
    const named = db
      .prepare(
        `SELECT v.value || ' ' || COALESCE(n.content, '') || ' ' || COALESCE(v.ref_block_id, '')
           FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id LEFT JOIN blocks n ON n.id = v.ref_block_id
          WHERE bp.block_id = ? AND bp.property_id = ?`,
      )
      .pluck()
    if (rows.some((r) => (named.all(r.block.id, group) as string[]).some((text) => renamed.some((id) => text.includes(id))))) out.add(key)
  }
  return out
}

/**
 * What each move's fill from the row above wrote (./field-from-parent.ts):
 * by block, the nodes its values name.
 */
function fillsOf(edit: OutlineEdit): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const op of edit.ops) {
    if (op.kind !== 'move' || op.fill === undefined) continue
    const token = op.fill
    const values = db
      .prepare('SELECT v.id AS id, bp.property_id AS def, v.ref_block_id AS ref FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = ?')
      .all(op.blockId) as Array<{ id: string; def: string; ref: string | null }>
    const made = values.filter((v) => values.some((_, i) => v.id === fillValueId(token, op.blockId, v.def, i, 'value')))
    if (made.length > 0) out.set(op.blockId, made.flatMap((v) => (v.ref === null ? [] : [v.ref])))
  }
  return out
}

/**
 * The window's lists with the filled blocks' rows as their change set lands
 * them: a field holds a value, and a field left to fill (`RowFacts.fills`)
 * is as the block's read has it, and its edited time is the edit's (`at`).
 */
function withFilled(window: Map<string, BlockWithPlacement[]>, fills: ReadonlyMap<string, string[]>, at: number): Map<string, BlockWithPlacement[]> {
  if (fills.size === 0) return window
  const still = batchFieldFacts(ctxOf(), [...fills.keys()]).fills
  const landed = (facts: RowFacts, id: string): RowFacts => {
    const { fills: _fills, ...rest } = facts
    return { ...rest, fields: 'held', ...(still.has(id) ? { fills: true as const } : {}) }
  }
  return new Map(
    [...window].map(([key, rows]) => [key, rows.map((r) => (fills.has(r.block.id) && r.facts !== undefined ? { ...r, block: { ...r.block, updatedAt: at }, facts: landed(r.facts, r.block.id) } : r))]),
  )
}

/**
 * The lists a view orders that showed a filled block before the edit, where
 * the fill may move its row, left to the read; the list a move went into,
 * read ahead with the fill made, holds the row where it stays.
 */
function orderedByFill(
  before: Map<string, BlockWithPlacement[]>,
  fills: ReadonlyMap<string, string[]>,
  overrides: ReadonlyMap<string, readonly BlockWithPlacement[]>,
): Set<string> {
  const out = new Set<string>()
  for (const [key, rows] of before) if (!overrides.has(key) && rows.some((r) => fills.has(r.block.id) && r.view !== undefined)) out.add(key)
  return out
}

/** Each list whose read differs from the window's: its rows, and what differs in each. */
function differences(
  window: Map<string, BlockWithPlacement[]>,
  read: Map<string, BlockWithPlacement[]>,
  leave = new Set<string>(),
  touched: { placements: Set<string>; blocks: Set<string>; moved: Set<string> } | null = null,
  later = new Set<string>(),
) {
  const out: Array<{ key: string; rows: unknown }> = []
  // A link's tint blends its node's tags in equal shares, so their order
  // draws nothing: a row's tags come in name order, a link's in the order
  // the node took them.
  const tintsAsSets = (r: BlockWithPlacement): BlockWithPlacement =>
    r.facts === undefined
      ? r
      : { ...r, facts: { ...r.facts, links: Object.fromEntries(Object.entries(r.facts.links).map(([id, tags]) => [id, tags === null ? null : [...tags].sort()])) } }
  const kept = (rows: BlockWithPlacement[]) =>
    rows
      .filter((r) => !leave.has(r.block.id))
      .map(tintsAsSets)
      .map((r) => {
        if (touched === null || touched.blocks.has(r.block.id)) return r
        if (!touched.placements.has(r.placement.id)) return untouched(r) as BlockWithPlacement
        if (!touched.moved.has(r.placement.id)) return r
        const { isClone: _c, placementCount: _p, ...rest } = r
        return rest as BlockWithPlacement
      })
  for (const key of new Set([...window.keys(), ...read.keys()])) {
    // The Library files itself: its list is the filing's, elsewhere. A
    // block in the trash shows its rows in the Trash alone, which reads them
    // there, the rows trashed under it before with them (TV1).
    if (touched !== null && (key === LIBRARY_BLOCK_ID || db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(key) !== undefined)) continue
    if (later.has(key)) continue
    const w = kept(window.get(key) ?? [])
    const r = kept(read.get(key) ?? [])
    if (JSON.stringify(w) === JSON.stringify(r)) continue
    const rows: unknown[] = []
    for (let i = 0; i < Math.max(w.length, r.length); i++) {
      const a = w[i] as unknown as Record<string, unknown> | undefined
      const b = r[i] as unknown as Record<string, unknown> | undefined
      if (JSON.stringify(a) === JSON.stringify(b)) continue
      if (a === undefined || b === undefined || (a['placement'] as { id: string }).id !== (b['placement'] as { id: string }).id) {
        rows.push({ at: i, window: a?.['placement'], read: b?.['placement'] })
        continue
      }
      const fields = Object.keys({ ...a, ...b }).filter((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f]))
      rows.push({ at: i, block: (b['block'] as { id: string }).id, fields: Object.fromEntries(fields.map((f) => [f, { window: a[f], read: b[f] }])) })
    }
    out.push({ key, rows })
  }
  return out
}

/**
 * Whether a row the window can't see stands somewhere under `blockId`: a
 * done task a view hides, or a block in the trash, whose rows keep their
 * places there.
 */
function hiddenUnder(blockId: string): boolean {
  const seen = new Set<string>()
  const below = [blockId]
  while (below.length > 0) {
    const id = present(below.pop())
    if (seen.has(id)) continue
    seen.add(id)
    const hides = getBlockView(db, id)?.hideDone === true
    const children = db
      .prepare('SELECT b.id, b.task_state, (SELECT 1 FROM trash t WHERE t.block_id = b.id) AS trashed FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ?')
      .all(id) as Array<{ id: string; task_state: string | null; trashed: number | null }>
    for (const child of children) {
      if ((hides && child.task_state === 'done') || child.trashed === 1) return true
      below.push(child.id)
    }
  }
  return false
}

/**
 * The positions a list's view hides, as its read brings them to the window
 * (`ListWindow.hidden`): its done tasks, when its view hides them.
 */
function hiddenOf(key: string): readonly string[] | undefined {
  if (key === 'null' || getBlockView(db, key)?.hideDone !== true) return undefined
  return db
    .prepare(
      `SELECT p.position FROM placements p JOIN blocks b ON b.id = p.block_id
        WHERE p.parent_id = ? AND b.task_state = 'done' AND p.block_id NOT IN (SELECT block_id FROM trash) ORDER BY p.position`,
    )
    .pluck()
    .all(key) as string[]
}

/**
 * The rows `edit` placed that share their position with another live row
 * under the same parent: a done task a view hides, which the window doesn't
 * hold, the one it could tie with.
 */
function tiesMadeBy(edit: OutlineEdit): string[] {
  const out: string[] = []
  const placed = edit.ops.flatMap((op) =>
    op.kind === 'copy'
      ? op.made
      : op.kind === 'create'
        ? [{ parentId: op.parentId, position: op.position, placementId: op.placementId }]
        : op.kind === 'move'
          ? [{ parentId: op.to.parentId, position: op.to.position, placementId: op.placementId }]
          : [],
  )
  for (const op of placed) {
    const { parentId, position } = op
    const tied = db
      .prepare(
        'SELECT p.block_id FROM placements p WHERE p.parent_id = ? AND p.position = ? AND p.id != ? AND p.block_id NOT IN (SELECT block_id FROM trash)',
      )
      .pluck()
      .all(parentId, position, op.placementId) as string[]
    for (const id of tied) out.push(`${op.placementId} ties with ${id} at ${position}`)
  }
  return out
}

/** The ancestors of a parent, up its first placement, to tell an outline row from a configuration one. */
function ancestorsOf(id: string): string[] {
  const out: string[] = []
  let at: string | null = id
  for (let i = 0; at !== null && i < 64; i++) {
    out.push(at)
    at = (db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY rowid LIMIT 1').pluck().get(at) as string | null | undefined) ?? null
  }
  return out
}

/**
 * A row the window makes gestures at the key on (`OutlineItem`'s
 * `atKeyRow`, and the guards before it): under a plain, live parent of the
 * outline, outside the Library's top level, the Tags page, Properties and
 * the calendar's own rows.
 */
function outlineRow(row: BlockWithPlacement): boolean {
  // A year, a month or a day stays in the calendar: the walk moves them
  // anywhere, where the outline leaves them be (their rows are read-only).
  if (/^\d{4}(-\d{2}){0,2}( |$)/.test(row.block.content) || isCalendarBlock(db, row.block.id)) return false
  const parent = row.placement.parentId
  // The anchors are pages, the Library's top level files itself, and the
  // pins are the sidebar's.
  if (parent === null || parent === ROOT_BLOCK_ID || parent === LIBRARY_BLOCK_ID || parent === FAVORITES_BLOCK_ID) return false
  const up = ancestorsOf(parent)
  // Under a pin, rows are no places (a pin is a bookmark): the walk pins
  // nodes whose only place is the pin, which the outline never lists.
  if (up.includes(TAGS_BLOCK_ID) || up.includes(PROPERTIES_BLOCK_ID) || up.includes(FAVORITES_BLOCK_ID)) return false
  const kind = db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck().get(parent) as string | null
  if (kind !== null) return false
  // The calendar, its years and months hold the calendar's own rows: a year
  // is placed under the calendar, a month under a year (createBlock's rule).
  if (up.includes(DAYS_BLOCK_ID) && up.indexOf(DAYS_BLOCK_ID) <= 2) return false
  const yearOrMonth = db
    .prepare(
      'SELECT 1 FROM placements p1 WHERE p1.block_id = ? AND (p1.parent_id = ? OR p1.parent_id IN (SELECT block_id FROM placements WHERE parent_id = ?))',
    )
    .get(parent, DAYS_BLOCK_ID, DAYS_BLOCK_ID)
  if (yearOrMonth !== undefined || parent === DAYS_BLOCK_ID) return false
  return db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(parent) === undefined
}

/** What the index holds, counted: a read ahead that writes and rolls back leaves it as it was. */
function written(): unknown {
  return db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM blocks), (SELECT COUNT(*) FROM placements), (SELECT COUNT(*) FROM block_tags),
              (SELECT COUNT(*) FROM block_properties), (SELECT COUNT(*) FROM block_property_values), (SELECT MAX(updated_at) FROM blocks)`,
    )
    .raw()
    .get()
}

// The walk's gestures that fill a status from the row above, at the least
// (two at its seed, 2026-11-19, afternoon). A field holding a node makes its
// one row a clone (docs/plans/exact-clones.md, revised): a row the walk puts
// under PERSON, whom its fields hold, goes into a wrapper with no status to
// lend, where it filled from PERSON's before.
const FILLED_AT_LEAST = 1

describe('a gesture made at the key', () => {
  it('lands in the window as the main process holds it, over the random walk', async () => {
    const ctx = ctxOf()
    // 0x9ab5 since 2026-12-24, when the walk's steps picked values that live in their field alone (#1930) and 0x9ab4
    // fell short of the view-ordered moves and the fills; 0x9ab4 since 2026-12-01, when an empty row's delete went for
    // good (docs/plans/empty-rows-skip-the-trash.md) and 0x9ab3 fell short of a link-alone count; 0x9ab3 since
    // 2026-11-20 (P4, `towardTags`); 0x9aa6 to 0x9ab2 fell short of the fills or the view-ordered moves once a link
    // alone landed at the key (`towardLink`); 900 steps and `towardUnwrap` since 2026-11-19 (docs/plans/exact-clones.md, revised).
    const random = seeded(0x9ab5)
    // Per-tag field settings and formula rows (FX2) change nothing a gesture reads: left out, the walk keeps its tuned path.
    const { ops, at, pick } = walkOps(ctx, random, { tagSettings: false, formulas: false, restores: false })
    // A row a gesture puts under a new parent fills its status from the row
    // above (docs/plans/field-from-parent.md): the window sends the move with
    // its token, and the row's disc lands with the change set.
    updatePropertyDefinition(ctx, STATUS, { fromParent: true })
    // Rows that rows go under, holding a status to lend: a step's fills
    // the step from its project's.
    for (const [row, option, name] of [[PROJECT, DONE, 'Done'], [STEP, TODO, 'Todo'], [PERSON, TODO, 'Todo'], [FILM, DONE, 'Done']] as const) {
      addTag(ctx, row, 'task')
      const field = getBlockProperties(ctx, row).find((p) => p.propertyId === STATUS)
      if (field?.values.length === 0) addPropertyValue(ctx, field, name, option)
    }
    let filled = 0
    // A tag whose blocks give their rows another (P4, child tags): a row made
    // under a #meeting takes #agenda, which makes it a task, binds the status
    // it fills from the meeting's, and seeds the two rows of its Template.
    const meetingTag = findOrCreateTagBlock(ctx, 'meeting', 1_790_000_000_000)
    const agendaTag = findOrCreateTagBlock(ctx, 'agenda', 1_790_000_000_000)
    setTagChildTag(ctx, meetingTag, agendaTag)
    addTagProperty(ctx, 'agenda', STATUS)
    setTagTask(ctx, agendaTag, { mode: 'on', fieldId: null, doneId: null, todoId: null })
    const agendaTemplate = ensureTagContainer(ctx, agendaTag, TEMPLATE_KIND, 1_790_000_000_000)
    createBlock(ctx, 'Notes', null, agendaTemplate, 'a0')
    createBlock(ctx, 'Decisions', null, agendaTemplate, 'a1')
    // And a #list's rows take #item, which gives them nothing more.
    setTagChildTag(ctx, findOrCreateTagBlock(ctx, 'list', 1_790_000_000_000), findOrCreateTagBlock(ctx, 'item', 1_790_000_000_000))
    // Its own picks, so the walk's others keep their path.
    const tagging = seeded(0x7a6)
    const unwrapping = seeded(0x3b7)
    const linking = seeded(0x51d)
    const meeting = seeded(0xc41)
    let made = 0
    let reified = 0
    let created = 0
    let ticked = 0
    let merged = 0
    let unwrapped = 0
    let runs = 0
    let viewMoves = 0
    let pasted = 0
    // Lines pasted into an empty row, which the paste made its own (F6).
    let pastedInto = 0
    let duplicated = 0
    // The gestures that made or took away a link alone on a row, by kind.
    const linkOnly = { enter: 0, paste: 0, duplicate: 0, merge: 0, remove: 0 }
    // Each kind of gesture the window's builders took, and the ones they left to the main process (a builder
    // returning null, the window's own refusals): a guard made stricter sends more of a kind that way.
    const builtAtKey: Record<string, number> = {}
    const leftToMain: Record<string, number> = {}
    const held: Record<string, number> = {}
    // The gestures that made rows under a block whose tags give its rows a
    // tag, by kind, and those whose tag seeded its Template's rows.
    const underTags = { enter: 0, shiftEnter: 0, paste: 0, rows: 0, duplicate: 0 }
    let templated = 0
    const refusals: string[] = []
    // A row whose Shift+Tab out of its wrapper the window leaves to the main
    // process stays, as the walk applies nothing left there: met at every
    // try and step after, it held the walk for good (half the seeds tried,
    // 0x9ab4 once backlog #157 moved its path). It is met once.
    const leftUnwraps = new Set<string>()
    for (let step = 0; step < 900; step++) {
      // better-sqlite3 frees a statement's memory only once the process
      // yields and its handles are collected (`letGo`): with a yield alone
      // the walk reached 2.6 to 2.7 GB, past the guard's line, and with it
      // 0.9 to 1.0 GB.
      if (step % 10 === 9) await letGo()
      at.n = step
      // The walk's own step moves the workspace on.
      try {
        pick(ops)()
      } catch {
        // A step the services refuse writes nothing.
      }
      // Every twentieth step, a node placed on Home a second time, a clone,
      // with a row after it: a Tab under a clone to make.
      if (step % 20 === 10) {
        const homeRows = getChildren(ctx, HOME)
        const last = homeRows[homeRows.length - 1]?.placement.position ?? null
        // A node with one row outside the Library: a field holding it may
        // make that row a clone already (docs/plans/exact-clones.md, revised
        // 2026-11-19), which leaves it a node to place twice all the same.
        const rowsOf = ctx.db.prepare("SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id IS NOT '00000000-0000-0000-0000-000000000002'").pluck()
        const node = pick<(typeof homeRows)[number] | undefined>(homeRows.filter((r) => (rowsOf.get(r.block.id) as number) === 1 && (r.block.kind ?? null) === null))
        try {
          if (node !== undefined && /^[a-zA-Z0-9]+$/.test(last ?? 'a0')) {
            const p = generateKeyBetween(last, null)
            createPlacement(ctx, node.block.id, PROJECT, generateKeyBetween(getChildren(ctx, PROJECT).at(-1)?.placement.position ?? null, null))
            createBlock(ctx, `after a clone ${step}`, null, HOME, p)
          }
        } catch {
          // Refused (a node inside itself): the walk goes on.
        }
      }
      // Every tenth step, an outline row tagged #task, its status empty
      // unless the row it stands under lends one: a row a gesture can put
      // under a row holding a status, which fills it.
      if (step % 10 === 3) {
        const rows = [...everyList(ctx).values()].flat().filter((r) => outlineRow(r) && (r.block.kind ?? null) === null)
        const row = rows[Math.floor(tagging() * rows.length)]
        try {
          if (row !== undefined) addTag(ctx, row.block.id, 'task')
        } catch {
          // A block that takes no tag: the walk goes on.
        }
      }
      // Every tenth step, an outline row tagged #meeting or #list with a row
      // under it: rows made under it take #agenda or #item.
      if (step % 10 === 5) {
        const rows = [...everyList(ctx).values()].flat().filter((r) => outlineRow(r) && (r.block.kind ?? null) === null)
        const row = rows[Math.floor(meeting() * rows.length)]
        try {
          if (row !== undefined) {
            addTag(ctx, row.block.id, step % 20 === 15 ? 'meeting' : 'list')
            createBlock(ctx, `agenda ${step}`, null, row.block.id, generateKeyBetween(getChildren(ctx, row.block.id).at(-1)?.placement.position ?? null, null))
          }
        } catch {
          // A block that takes no tag: the walk goes on.
        }
      }
      // Every tenth step, a view on an outline row's own list, or none:
      // sorted, grouped, done tasks hidden, fields shown.
      if (step % 10 === 7) {
        const outline = [...everyList(ctx).values()].flat().filter((r) => outlineRow(r) && (r.block.kind ?? null) === null)
        const row = pick<(typeof outline)[number] | undefined>(outline)
        const view = pick<BlockView | null>([
          null,
          { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
          { sort: { by: 'created', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false },
          { sort: { by: 'edited', propertyId: null, desc: false }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
          { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
          { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: DIRECTOR, hideDone: false, showFields: null, showPath: false },
          { sort: null, groupPropertyId: null, hideDone: false, showFields: [STATUS], showPath: false },
        ])
        try {
          if (row !== undefined) setBlockView(ctx, row.block.id, view)
        } catch {
          // A block that takes no view: the walk goes on.
        }
      }
      // The walk tags and moves blocks as the app never does (a calendar's
      // own), and can leave a node's filing behind: the load's repair pass
      // puts it right, so each gesture is predicted from a workspace that
      // holds the filing rule, as a user's does.
      reconcileAllLibraryFiling(db)
      // And it can trash a block without settling the rows that hang under
      // it alone, which every trash of the app settles (EA4).
      settleTrashHeld(db)
      const before = everyList(ctx)
      const rows = [...before.values()].flat().filter(outlineRow)
      // A few rows tried, until one takes the gesture at the key.
      let made_: KeyEdit | null = null
      // A list a move goes into that a view orders, as read ahead.
      let overrides = new Map<string, readonly BlockWithPlacement[]>()
      const viewMove = (op: MoveOp | null): KeyEdit | null => {
        if (op === null) return null
        const read = previewOutlineEdit(ctx, { ops: [op] }, [op.to.parentId])
        // The preview wrote nothing.
        expect(differences(before, everyList(ctx))).toEqual([])
        if (read === null) return null
        overrides = new Map([[listKey(op.to.parentId), present(read[0])]])
        return { edit: { ops: [op] }, lists: new Map() }
      }
      // A row with a clone above, half the time, so the clone rule's
      // wrapper is met as often as the walk makes clones.
      const underClones = rows.filter((r) => {
        const list = present(before.get(listKey(r.placement.parentId)))
        return list[list.findIndex((x) => x.placement.id === r.placement.id) - 1]?.isClone === true
      })
      const towardClone = underClones.length > 0 && random() < 0.5
      // Now and then, the one row under a wrapper Shift+Tabbed out of it: the
      // wrapper unwraps. A link with rows under it is no place of its node
      // (docs/plans/exact-clones.md, revised 2026-11-19), so its node's other
      // rows stop being clones, and the walk Tabs under fewer of them.
      const soleUnderWrappers = rows.filter((r) => {
        const parent = rows.find((p) => p.block.id === r.placement.parentId)
        return !leftUnwraps.has(r.placement.id) && parent !== undefined && before.get(listKey(parent.block.id))?.length === 1 && /^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test(parent.block.content.trim())
      })
      const towardUnwrap = !towardClone && soleUnderWrappers.length > 0 && unwrapping() < 0.25
      // A fifth of the steps, a row whose text holds a link to a node, half
      // the time one that is the link alone: Enter before the link, a paste,
      // a merge, a Backspace or a Duplicate on it makes or takes away a link
      // alone on a row, which lands at the key (backlog, Outliner, 2026-11-19).
      const linkRows = rows.filter((r) => NODE_LINK.test(r.block.content))
      const soleLinkRows = linkRows.filter((r) => SOLE_LINK.test(r.block.content.trim()) && (before.get(listKey(r.block.id))?.length ?? 0) === 0)
      const towardLink = !towardClone && !towardUnwrap && linkRows.length > 0 && linking() < 0.2
      // A sixth of the rest, a row under a block whose tags give its rows a
      // tag, or one whose own do: Enter, Shift+Enter, a paste or a Duplicate
      // there makes its rows dressed as read ahead (`madeUnder`).
      const givers = new Set<string>()
      const towardTags = !towardClone && !towardUnwrap && !towardLink && meeting() < 0.17
      if (towardTags) {
        for (const id of new Set(rows.flatMap((r) => [present(r.placement.parentId), r.block.id]))) if (childTagsUnder(ctx, id).length > 0) givers.add(id)
      }
      const tagKind = towardTags ? present((['enter', 'shiftEnter', 'paste', 'rows', 'duplicate'] as const)[Math.floor(meeting() * 5)]) : null
      // Shift+Enter's row gives its new row a tag; the others' parent does.
      const tagRows = rows.filter((r) => givers.has(tagKind === 'shiftEnter' ? r.block.id : present(r.placement.parentId)))
      const leanTags = tagKind !== null && tagRows.length > 0
      // What a row made under a block takes, read as the window reads it
      // ahead, once a step: the read writes nothing.
      const reads = new Map<string, MadeUnder | null>()
      const readUnder = (id: string): MadeUnder | null => {
        if (reads.has(id)) return reads.get(id) ?? null
        const was = written()
        const under = madeUnder(ctx, id)
        expect(written()).toEqual(was)
        reads.set(id, under)
        return under
      }
      let takes: MadeUnder | null = null
      let gestureKind = ''
      let meant: Meant | null = null
      for (let tries = 0; tries < 20 && made_ === null && rows.length > 0; tries++) {
        overrides = new Map()
        takes = null
        gestureKind = ''
        meant = null
        const row = leanTags
          ? present(tagRows[Math.floor(meeting() * tagRows.length)])
          : towardClone
          ? pick(underClones)
          : towardUnwrap
            ? present(soleUnderWrappers[Math.floor(unwrapping() * soleUnderWrappers.length)])
            : towardLink
              ? (soleLinkRows.length > 0 && linking() < 0.5 ? present(soleLinkRows[Math.floor(linking() * soleLinkRows.length)]) : present(linkRows[Math.floor(linking() * linkRows.length)]))
              : pick(rows)
        const list = present(before.get(listKey(row.placement.parentId)))
        const gesture = leanTags
          ? (tagKind === 'enter' ? 0.2 : tagKind === 'shiftEnter' ? 0.4 : 0.5)
          : towardClone ? 0.5 : towardUnwrap ? 0.99 : towardLink ? (linking() < 0.4 ? 0.2 : 0.5) : random()
        if (gesture < 0.35) {
          // Enter: a split at a word's edge (the editor never splits a link),
          // an empty row above, or a first row under an open row with rows.
          const where = pick(['above', 'after', 'after', 'first'] as const)
          const under = where === 'first' ? row.block.id : present(row.placement.parentId)
          const content = row.block.content
          // At the row's start, Enter makes the empty row above (`handleEnter`).
          const edges = [content.length, ...[...content.matchAll(/ /g)].map((m) => present(m.index))].filter((i) => i > 0 && !insideLink(content, i))
          if (where === 'after' && edges.length === 0) continue
          // Toward a link, the cut just before the row's last link: its tail is the link and what follows it.
          const lastLink = [...content.matchAll(NODE_LINK_ALL)].at(-1)
          const beforeLink = towardLink && lastLink !== undefined && edges.includes(present(lastLink.index) - 1) ? present(lastLink.index) - 1 : undefined
          const cut = where === 'after' ? (beforeLink ?? pick(edges)) : 0
          const head = where === 'above' ? '' : content.slice(0, cut)
          const tail = where === 'above' ? content : content.slice(cut).replace(/^\s+/u, '')
          if (where === 'above' && content === '') continue
          gestureKind = 'enter'
          meant = { gesture: 'enter', row, list, where, children: where === 'first' ? (before.get(listKey(row.block.id)) ?? null) : null }
          takes = readUnder(under)
          made_ = splitEdit({
            row,
            list,
            children: where === 'first' ? (before.get(listKey(row.block.id)) ?? null) : null,
            head: where === 'first' ? content : head,
            tail: where === 'first' ? '' : tail,
            before: content,
            where,
            made: { blockId: randomUUID(), placementId: randomUUID(), at: 1_800_000_000_000 + step },
            task: row.block.task !== undefined ? 'todo' : null,
            hidden: hiddenOf,
            under: takes,
          })
        } else if (gesture < 0.45) {
          // Shift+Enter: an empty first row under it, under a clone's wrapper.
          const wrapper = row.isClone === true ? wrapperFor(row) : undefined
          // A wrapper made here has no tags: its new row takes none.
          takes = wrapper !== undefined && wrapper !== 'as-is' ? null : readUnder(row.block.id)
          const own = random() < 0.5 ? (before.get(listKey(row.block.id)) ?? []) : null
          gestureKind = 'shiftEnter'
          made_ = childEdit(row, own, { blockId: randomUUID(), placementId: randomUUID(), at: 1_800_000_000_000 + step }, wrapper, hiddenOf, takes)
        } else if (gesture < 0.52) {
          // A paste of lines, a swap up or down, or Backspace on a row with
          // nothing under it (the editor takes it only when it is empty).
          const kind = leanTags && (tagKind === 'paste' || tagKind === 'rows' || tagKind === 'duplicate')
            ? tagKind
            : towardLink
            ? present((['paste', 'remove', 'merge', 'merge', 'duplicate'] as const)[Math.floor(linking() * 5)])
            : pick(['paste', 'up', 'down', 'remove', 'tick', 'tick', 'merge', 'merge', 'rows', 'duplicate'] as const)
          if (kind === 'rows' || kind === 'duplicate') {
            // A paste of whole rows, before, after or onto an empty row, or a
            // Duplicate of a row whose rows the window holds.
            const parentId = present(row.placement.parentId)
            // A list a view orders places rows by values the window doesn't hold.
            if (list.some((r) => r.view !== undefined)) continue
            takes = readUnder(parentId)
            // Rows pasted from outside open as they're made: under a tag whose
            // Template gives them rows, the window leaves them to the main process.
            if (kind === 'rows' && (takes?.facts.children ?? 0) > 0) continue
            const at = list.findIndex((r) => r.placement.id === row.placement.id)
            const next = list[at + 1]?.placement.position ?? null
            const where = kind === 'duplicate' ? 'after' : pick(['after', 'before', 'replace'] as const)
            const empty =
              row.block.content.replace(/[\u200B\uFEFF]/gu, '').trim() === '' &&
              (row.block.kind ?? null) === null &&
              (row.facts?.children ?? 0) === 0 &&
              row.placementCount === 1 &&
              (row.tags?.length ?? 0) === 0
            const hidden = hiddenOf(listKey(parentId))
            const slot: PasteSlot =
              where === 'before'
                ? { parentId, lower: list[at - 1]?.placement.position ?? null, upper: row.placement.position, replace: null, ...(hidden !== undefined ? { hidden } : {}), under: takes }
                : { parentId, lower: row.placement.position, upper: next, replace: where === 'replace' && empty ? row : null, ...(hidden !== undefined ? { hidden } : {}), under: takes }
            const nodes = kind === 'duplicate' ? copied(row, before) : pastedNodes(random, step)
            if (nodes === null) continue
            gestureKind = kind
            made_ = rowsEdit(slot, kind === 'duplicate' ? [nodes as PastedNode] : (nodes as PastedNode[]), () => ({ blockId: randomUUID(), placementId: randomUUID() }), 1_800_000_000_000 + step)
            if (made_ !== null && kind === 'duplicate') duplicated++
            else if (made_ !== null) pasted++
          } else if (kind === 'merge') {
            // A merge into the row above it (its sibling, or its parent when
            // it is the first) or of the row below it into it.
            const at = list.findIndex((r) => r.placement.id === row.placement.id)
            const parentRow = [...before.values()].flat().find((r) => r.block.id === row.placement.parentId && outlineRow(r))
            const pair = random() < 0.5
              ? { into: list[at - 1] ?? parentRow, away: row }
              : { into: row, away: list[at + 1] }
            const { into, away } = pair
            // A day's row is read-only where the walk put it: no merge reaches it.
            if (into === undefined || away === undefined || !outlineRow(into) || !outlineRow(away)) continue
            const awayList = before.get(listKey(away.placement.parentId)) ?? []
            const awayParent = [...before.values()].flat().find((r) => r.block.id === away.placement.parentId)
            const empties = awayList.length === 1 && away.placement.parentId !== into.block.id && /^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test((awayParent?.block.content ?? '').trim()) && (awayParent?.placementCount ?? 0) <= 1
            if (empties) continue
            const awayNote = away.block.note ?? ''
            gestureKind = 'merge'
            const merge = mergeEdit({
              into,
              away,
              content: `${into.block.content}${away.block.content}`,
              before: into.block.content,
              note: awayNote !== '' ? normalizeNote(into.block.note !== undefined ? `${into.block.note}\n\n${awayNote}` : awayNote) : null,
              awayRows: before.get(listKey(away.block.id)) ?? [],
              intoRows: before.get(listKey(into.block.id)) ?? [],
              at: 1_800_000_000_000 + step,
              hidden: hiddenOf,
            })
            // Refused, the merge rings and writes nothing.
            made_ = merge === 'refused' ? null : merge
          } else if (kind === 'tick') {
            // A tag's row ticks the main process's way (`tickAtKey`).
            if (isSchemaBlock(db, row.block.id)) continue
            const next = pick([null, 'todo', 'done'] as const)
            gestureKind = 'tick'
            made_ = tickEdit(row, next, 1_800_000_000_000 + step)
          } else if (kind === 'paste') {
            takes = readUnder(present(row.placement.parentId))
            const n = 1 + Math.floor(random() * 3)
            gestureKind = 'paste'
            made_ = linesEdit({
              row,
              list,
              content: `${row.block.content} pasted ${step}`,
              before: row.block.content,
              // Toward a link, the first line pasted is a link the row holds, alone.
              contents: Array.from({ length: n }, (_, i) => (i === 0 && towardLink ? (NODE_LINK.exec(row.block.content)?.[0] ?? `line ${step}.${i}`) : `line ${step}.${i}`)),
              made: Array.from({ length: n }, () => ({ blockId: randomUUID(), placementId: randomUUID() })),
              at: 1_800_000_000_000 + step,
              hidden: hiddenOf,
              // Text from outside (F6): the rows it alone wrote are marked, the
              // row pasted into when it was empty, the last unless a tail went in.
              // By the step, so the walk's own draws stay as they were.
              ...(step % 10 < 7 ? { pasted: { tail: step % 2 === 0 ? '' : ' tail' } } : {}),
              under: takes,
            })
            if (made_?.edit.ops.some((op) => op.kind === 'text' && op.origin !== undefined)) pastedInto++
          } else if (kind === 'remove') {
            const parentRow = [...before.values()].flat().find((r) => r.block.id === row.placement.parentId)
            const wrapperLeftEmpty = list.length === 1 && /^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test((parentRow?.block.content ?? '').trim()) && (parentRow?.placementCount ?? 0) <= 1
            // Backspace takes a row once its text is gone.
            // Backspace takes a link alone on its row too, its editor emptied
            // before its text was saved: the list still holds the link.
            const emptied = row.block.content === '' || (towardLink && SOLE_LINK.test(row.block.content.trim()))
            if (!emptied || (before.get(listKey(row.block.id))?.length ?? 0) > 0 || wrapperLeftEmpty) continue
            gestureKind = 'remove'
            made_ = removeEdit(row)
          } else {
            gestureKind = kind
            made_ = swapEdit(row, list, kind, hiddenOf)
          }
        } else if (gesture < 0.6) {
          // A selection of a row and its next siblings: Tab or Shift+Tab; or
          // a drop of the run elsewhere.
          const at = list.findIndex((r) => r.placement.id === row.placement.id)
          const run = list.slice(at, at + 1 + Math.floor(random() * 3)).filter(outlineRow)
          const held = (key: string) => before.get(key)
          const kind = pick(['indent', 'outdent', 'drop'] as const)
          gestureKind = `run-${kind}`
          if (kind === 'indent') {
            made_ = indentRunsEdit(run, new Set(run.map((r) => r.placement.id)), held, hiddenOf)
          } else if (kind === 'outdent') {
            const parentOf = (r: BlockWithPlacement) => [...before.values()].flat().find((p) => p.block.id === r.placement.parentId && outlineRow(p))
            const wrappers = new Set(
              run.map(parentOf).filter((p): p is BlockWithPlacement => p !== undefined && /^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test(p.block.content.trim()) && p.placementCount <= 1).map((p) => p.block.id),
            )
            made_ = outdentRunsEdit(run, parentOf, held, wrappers, hiddenOf)
          } else {
            const parents = [...before.values()].flat().filter((r) => outlineRow(r) && !run.some((x) => x.block.id === r.block.id))
            const parentRow = pick<(typeof parents)[number] | undefined>(parents)
            if (parentRow === undefined) continue
            if (run.some((r) => childTagsUnder(ctx, parentRow.block.id).length < 0 || r.block.id === parentRow.block.id)) continue
            const targetRows = before.get(listKey(parentRow.block.id)) ?? []
            const insertBefore = targetRows.length > 0 && random() < 0.5 ? pick(targetRows).placement.id : null
            meant = { gesture: 'drop', run, into: parentRow.block.id, staying: targetRows.filter((r) => !run.some((x) => x.placement.id === r.placement.id)), before: insertBefore }
            made_ = dropEdit(run, parentRow.block.id, parentRow, targetRows, insertBefore, parentRow.isClone === true ? wrapperFor(parentRow) : undefined, hiddenOf)
          }
          if (made_ !== null && movesInsideItself(before, made_.edit.ops)) made_ = null
        } else if (gesture < 0.7) {
          const target = list[list.findIndex((r) => r.placement.id === row.placement.id) - 1]
          if (target === undefined) continue
          gestureKind = 'tab'
          // Half the time the target is closed: the window holds no list of it.
          const targetRows = random() < 0.5 ? (before.get(listKey(target.block.id)) ?? []) : null
          meant = { gesture: 'tab', row, into: target.block.id, intoRows: targetRows }
          made_ = indentEdit(row, target, targetRows, target.isClone === true ? wrapperFor(target) : undefined, hiddenOf)
          // Into a list a view orders, last in your order, as read ahead.
          if (made_ === null && !isNoView(target.block.view) && (target.block.kind ?? null) === null && target.isClone !== true) {
            // Clear of the done tasks its view hides (`readViewAhead`).
            const own = before.get(listKey(target.block.id)) ?? []
            if (!own.some((r) => r.block.id === row.block.id)) made_ = viewMove(indentOp(row, target, byPosition(own), hiddenOf))
          }
        } else {
          const parentId = present(row.placement.parentId)
          const parentRows = [...before.values()].flat().filter((r) => r.block.id === parentId && outlineRow(r))
          if (parentRows.length === 0) continue
          const parentRow = pick(parentRows)
          gestureKind = 'shift-tab'
          meant = { gesture: 'shift-tab', row, parentRow, grandRows: present(before.get(listKey(parentRow.placement.parentId))) }
          // A wrapper that stands elsewhere too stays as it is when emptied
          // (`convertToClone`), and so does one whose node is in no other
          // place, read ahead (`wrapperStays`): a link to it stays a link.
          const target = /^\[\[id:([^\]]+)\]/.exec(parentRow.block.content.trim())?.[1]
          const stays = target !== undefined && getPlaceCount(ctx, target) === 0
          const emptiesWrapper =
            list.length === 1 && /^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test(parentRow.block.content.trim()) && parentRow.placementCount <= 1 && !stays
          // The wrapper's node, read ahead as the window reads it: the row
          // leaving, the wrapper unwrapped, written and rolled back.
          let unwrap: UnwrapAhead | undefined
          if (emptiesWrapper && target !== undefined && target !== parentRow.block.id) {
            const op = { kind: 'unwrap' as const, placementId: parentRow.placement.id, wrapperId: parentRow.block.id, canonicalId: target, newPlacementId: randomUUID(), at: 1_800_000_000_000 + step }
            const leave = { kind: 'move' as const, placementId: row.placement.id, blockId: row.block.id, from: { parentId: row.placement.parentId, position: row.placement.position }, to: { parentId: parentRow.placement.parentId, position: 'zzzzzz' } }
            const preview = previewOutlineEdit(ctx, { ops: [leave, op] }, [parentRow.placement.parentId])
            const read = preview?.[0]?.find((r) => r.placement.id === op.newPlacementId)
            if (read !== undefined) unwrap = { op, row: read }
            // The preview wrote nothing.
            refusals.push(...drifted(`step ${step}: the preview wrote`, differences(before, everyList(ctx))))
          }
          const grandparentRows = present(before.get(listKey(parentRow.placement.parentId)))
          // As the window does: a wrapper it can't read unwrapped ahead (a
          // link to a day, which the calendar keeps) goes the slow way.
          made_ = emptiesWrapper && unwrap === undefined ? null : outdentEdit(row, parentRow, grandparentRows, emptiesWrapper, unwrap, hiddenOf)
          // Out into a list a view orders, as read ahead.
          if (made_ === null && parentRow.view !== undefined && !emptiesWrapper && !grandparentRows.some((r) => r.block.id === row.block.id)) {
            made_ = viewMove(outdentOp(row, parentRow, byPosition(grandparentRows), hiddenOf))
          }
        }
        // The window's own checks, on every list it holds (`landEdit`).
        if (made_ !== null && movesInsideItself(before, made_.edit.ops)) made_ = null
        if (made_ !== null && movesDoneOutOfSight(before, made_.edit.ops, new Map([...rowsMovedBy(before, made_.edit.ops), ...(made_.rows ?? [])]))) made_ = null
        if (gestureKind !== '') {
          const counts = made_ === null ? leftToMain : builtAtKey
          counts[gestureKind] = (counts[gestureKind] ?? 0) + 1
        }
        if (made_ === null && towardUnwrap && gestureKind === 'shift-tab') {
          leftUnwraps.add(row.placement.id)
          break
        }
      }
      const apart = meant !== null && made_ !== null ? meaningApart(meant, made_.edit) : null
      if (meant !== null && apart === '') held[meant.gesture] = (held[meant.gesture] ?? 0) + 1
      else if (apart !== null) refusals.push(`step ${String(step)}: ${apart}`)
      if (made_ === null) continue
      // Sent as the window sends it (`editAtKey`): a token on each move under a new parent.
      const edit = withFillTokens(made_.edit, randomUUID)
      const window = landed(before, made_, overrides)
      // A text's write points a link at the node its target stands for (a
      // stand-in, one link alone), label kept (`canonicalizeContentLinks`):
      // the row's read brings it, with the change set.
      const repointed = new Set(
        edit.ops.flatMap((op) => (op.kind === 'text' && canonicalizeContentLinks(db, op.content, op.blockId) !== op.content ? [op.blockId] : [])),
      )
      try {
        atTheirTime(1_800_000_000_000 + step, () => applyOutlineEdit(ctx, edit))
      } catch (err) {
        // Refused: nothing written, and the window reads its lists back. A
        // move into the row's own subtree down a row a view hides, or one in
        // the trash, is one the window can't see, and the main process
        // refuses it.
        if (!(String(err).includes('cannot move inside itself') && edit.ops.some((op) => op.kind === 'move' && hiddenUnder(op.blockId)))) {
          refusals.push(`step ${step}: ${String(err)}`)
        }
        refusals.push(...drifted(`step ${step}: a refusal wrote`, differences(before, everyList(ctx))))
        continue
      }
      made++
      if (touchesLinkOnly(edit, before) && gestureKind in linkOnly) linkOnly[gestureKind as keyof typeof linkOnly]++
      if (takes !== null && edit.ops.some((op) => op.kind === 'create') && gestureKind in underTags) underTags[gestureKind as keyof typeof underTags]++
      if (takes !== null && takes.facts.children > 0 && edit.ops.some((op) => op.kind === 'create')) templated++
      if (edit.ops.some((op) => op.kind === 'reify')) reified++
      if (edit.ops.some((op) => op.kind === 'create')) created++
      if (edit.ops.some((op) => op.kind === 'task')) ticked++
      if (edit.ops.some((op) => op.kind === 'trash') && edit.ops.some((op) => op.kind === 'text' || op.kind === 'note')) merged++
      if (edit.ops.some((op) => op.kind === 'unwrap')) unwrapped++
      if (edit.ops.filter((op) => op.kind === 'move').length > 1) runs++
      if (overrides.size > 0) viewMoves++
      // What the moves filled lands with the change set (your answer of
      // 2026-11-16): each filled block's rows take their disc, and the nodes
      // its values name count one value more.
      const fills = fillsOf(edit)
      if (fills.size > 0) filled++
      // A row made under a block whose tags give it fields filled from the
      // block: the nodes its values name count one value more, elsewhere,
      // with the change set. And the rows its tag's Template seeds under it,
      // closed as it's made, are read when it opens.
      // The rows made at the top, which take what their parent's tags give.
      const creates = edit.ops.filter((op) => op.kind === 'create')
      const createdIds = new Set(creates.map((op) => op.blockId))
      const madeTop = takes === null ? [] : creates.filter((op) => !createdIds.has(op.parentId ?? '')).map((op) => op.blockId)
      const valuesNamed = madeTop.flatMap((id) =>
        db.prepare('SELECT v.ref_block_id FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = ? AND v.ref_block_id IS NOT NULL').pluck().all(id) as string[],
      )
      const seededUnder = takes !== null && takes.facts.children > 0 ? madeTop.map(listKey) : []
      const leave = new Set([...elsewhere(edit, before, repointed), ...[...fills.values()].flat(), ...valuesNamed])
      const later = new Set([...readLater(edit, before, leave), ...orderedByFill(before, fills, overrides), ...seededUnder, ...headedByRenamed(edit, before)])
      const diff = differences(withFilled(window, fills, 1_800_000_000_000 + step), everyList(ctx), leave, touchedBy(edit), later)
      expect(diff, `step ${step}: ${JSON.stringify(edit)}`).toEqual([])
      // Each list's kept counts follow every edit a rule makes (EA15b part 5b).
      expect(listRowsApart(db, `step ${step}`)).toBe('')
      // A row the edit placed takes a position no other row under its
      // parent holds, a done task its view hides among them.
      expect(tiesMadeBy(edit), `step ${step}: ${JSON.stringify(edit)}`).toEqual([])
    }
    // The walk made gestures enough to hold the rule, and the window
    // foresaw every refusal.
    expect(refusals).toEqual([])
    // And each gesture's ops mean what it says (S1), met often enough to hold it.
    for (const g of ['tab', 'shift-tab', 'enter', 'drop']) expect(held[g] ?? 0, `${g} read against its meaning`).toBeGreaterThan(3)
    // Each kind of gesture the window leaves to the main process (a builder returning null, or the window's own
    // refusal) stays under a ceiling, so a guard made stricter, which sends more of a kind that way and makes each
    // a frame late or more, fails here: the counts at the seed, with room (S2).
    const LEFT_AT_MOST: Record<string, number> = { up: 7, down: 19, tick: 79, merge: 146, enter: 110, shiftEnter: 33, paste: 20, rows: 58, duplicate: 11, remove: 9, tab: 15, 'shift-tab': 28, 'run-indent': 7, 'run-outdent': 7, 'run-drop': 7 }
    for (const [kind, most] of Object.entries(LEFT_AT_MOST)) expect(leftToMain[kind] ?? 0, `${kind} left to the main process, of ${String((builtAtKey[kind] ?? 0) + (leftToMain[kind] ?? 0))} made`).toBeLessThanOrEqual(most)
    expect(made).toBeGreaterThan(500)
    // Clones above met often enough to hold the clone rule's wrapper, and
    // rows made often enough to hold Enter's.
    expect(reified).toBeGreaterThan(4)
    expect(created).toBeGreaterThan(150)
    expect(ticked).toBeGreaterThan(30)
    expect(merged).toBeGreaterThan(20)
    expect(runs).toBeGreaterThan(8)
    expect(unwrapped).toBeGreaterThan(0)
    expect(viewMoves).toBeGreaterThan(5)
    expect(pasted).toBeGreaterThan(20)
    expect(pastedInto).toBeGreaterThan(0)
    expect(duplicated).toBeGreaterThan(10)
    expect(filled).toBeGreaterThan(FILLED_AT_LEAST)
    // Each gesture that makes or takes away a link alone on a row, met often
    // enough to hold it (6, 8, 5, 6 and 7 at the seed).
    expect(linkOnly.enter).toBeGreaterThan(2)
    expect(linkOnly.paste).toBeGreaterThan(2)
    expect(linkOnly.duplicate).toBeGreaterThan(2)
    expect(linkOnly.merge).toBeGreaterThan(2)
    expect(linkOnly.remove).toBeGreaterThan(2)
    // Each gesture that makes rows under a block whose tags give its rows a
    // tag, met often enough to hold the dressing, and the Template's rows.
    // (51, 4, 27, 11 and 13 at the seed, and 42 seeding a Template's rows.)
    for (const [kind, n] of Object.entries(underTags)) expect(n, kind).toBeGreaterThan(2)
    expect(templated).toBeGreaterThan(2)
  // About 105 s alone since the rows made under tags giving tags joined it
  // (75 s before); beside the writer's walk in the full suite, three times that.
  }, 1_200_000)

  // A Duplicate of rows a plain copy leaves (docs/plans/every-paste-at-the-key.md):
  // copied whole (`copyEdit`), every row read back as the window made it,
  // over a walk of its own on the writer's workspace with dated tasks added,
  // rows tagged, given values and views as it goes, and a tag whose
  // Template seeds rows. Its own walk, so the walk above keeps its path.
  // Since the review of 2026-11-20 it meets every kind `copyEdit` takes or
  // leaves: #task making tasks (its box taken off some rows, which copy at
  // the key with none since 2026-11-23), views hiding done rows or
  // filtering them, #trip binding a field with a default beside
  // one holding a value, and two sibling rows copied at once. A row the rules
  // leave to the main process is checked to be one they name: since
  // 2026-11-23 a row with a field that fills as its copy's tags come
  // (`RowFacts.fills`) among them.
  it('lands a Duplicate of rows a plain copy leaves, copied whole, as the main process holds it, over a walk of its own', async () => {
    db.close()
    db = openDatabase(join(dir, 'copies'))
    loadWorkspace(db, SOURCE.replace('** Calendar\n', DATED + '** Calendar\n'))
    const ctx = ctxOf()
    const random = seeded(0xd0c5)
    const { ops, at, pick } = walkOps(ctx, random, { tagSettings: false })
    updatePropertyDefinition(ctx, STATUS, { fromParent: true })
    for (const [row, option, name] of [[PROJECT, DONE, 'Done'], [STEP, TODO, 'Todo'], [PERSON, TODO, 'Todo'], [FILM, DONE, 'Done']] as const) {
      addTag(ctx, row, 'task')
      const field = getBlockProperties(ctx, row).find((p) => p.propertyId === STATUS)
      if (field?.values.length === 0) addPropertyValue(ctx, field, name, option)
    }
    // A #trip seeds two rows from its Template: a tagged row's copies come with it.
    const trip = findOrCreateTagBlock(ctx, 'trip', 1_790_000_000_000)
    const template = ensureTagContainer(ctx, trip, TEMPLATE_KIND, 1_790_000_000_000)
    createBlock(ctx, 'Pack', null, template, 'a0')
    createBlock(ctx, 'Book', null, template, 'a1')
    // #trip binds status and director, director with a default: a row
    // holding a status and no director is 'held', and the copy's tag would
    // give it the default (FD4), so it stays the main process's.
    addTagProperty(ctx, 'trip', STATUS)
    updatePropertyDefinition(ctx, DIRECTOR, { defaultValue: 'Wong' })
    addTagProperty(ctx, 'trip', DIRECTOR)
    // #task (and #note, extending it) makes tasks, its box onto status.
    setTagTask(ctx, TASK, { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO })
    // The review's kinds draw from a seed of their own, so the walk's own
    // picks keep their path.
    const more = seeded(0xd0c6)
    const views: Array<BlockView | null> = [
      { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false },
      { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, where: { filter: { kind: 'text', text: 'Note' } } },
      null,
    ]
    const outline = () => [...everyList(ctx).values()].flat().filter((r) => outlineRow(r) && (r.block.kind ?? null) === null)
    const counts = { copied: 0, tagged: 0, held: 0, dated: 0, view: 0, templated: 0, clone: 0, linked: 0, withRows: 0, done: 0, hiding: 0, boxOff: 0, fills: 0, pairs: 0 }
    const refusals: string[] = []
    for (let step = 0; step < 500; step++) {
      if (step % 10 === 9) await letGo()
      at.n = step
      try {
        pick(ops)()
        const rows = outline()
        const one = rows[Math.floor(random() * rows.length)]
        if (one !== undefined && step % 3 === 0) addTag(ctx, one.block.id, pick(['task', 'trip', 'note']))
        if (one !== undefined && step % 4 === 1) {
          const field = getBlockProperties(ctx, one.block.id).find((p) => p.propertyId === STATUS && p.values.length === 0)
          if (field !== undefined) addPropertyValue(ctx, field, pick(['Todo', 'Done']), pick([TODO, DONE]))
        }
        if (one !== undefined && step % 7 === 2) setBlockView(ctx, one.block.id, pick<BlockView | null>([null, { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false }]))
        if (one !== undefined && step % 5 === 4) setTaskState(ctx, one.block.id, pick(['todo', 'done', null] as const))
        if (one !== undefined && step % 6 === 5) setBlockNote(ctx, one.block.id, `Note ${step}`)
        // The review's kinds: a view that hides rows, a box taken off a row
        // its tags make a task, a field with a default left empty.
        const other = rows[Math.floor(more() * rows.length)]
        if (other !== undefined && step % 7 === 5) setBlockView(ctx, other.block.id, (views[Math.floor(more() * views.length)] ?? null))
        if (other !== undefined && step % 4 === 3 && (other.block.task ?? null) !== null && (other.tags ?? []).some((t) => t === 'task' || t === 'note')) setTaskState(ctx, other.block.id, null)
        const trips = rows.filter((r) => (r.tags ?? []).includes('trip'))
        const away = trips[Math.floor(more() * trips.length)]
        if (away !== undefined && step % 3 === 1) {
          const director = getBlockProperties(ctx, away.block.id).find((p) => p.propertyId === DIRECTOR)
          for (const v of director?.values ?? []) removePropertyValue(ctx, v.id)
        }
      } catch {
        // A step the services refuse writes nothing.
      }
      const before = everyList(ctx)
      const candidates = outline().filter((r) => copied(r, before) === null)
      if (candidates.length === 0) continue
      const row = present(candidates[Math.floor(random() * candidates.length)])
      const parentId = present(row.placement.parentId)
      const list = present(before.get(listKey(parentId)))
      if (list.some((r) => r.view !== undefined)) continue
      const i = list.findIndex((r) => r.placement.id === row.placement.id)
      // Now and then the row and the one after it, copied at once.
      const next = list[i + 1]
      const pair = next !== undefined && outlineRow(next) && (next.block.kind ?? null) === null && more() < 0.3
      const sources = pair ? [row, next] : [row]
      const hidden = hiddenOf(listKey(parentId))
      const slot: PasteSlot = { parentId, lower: present(sources[sources.length - 1]).placement.position, upper: list[i + sources.length]?.placement.position ?? null, replace: null, ...(hidden !== undefined ? { hidden } : {}), under: madeUnder(ctx, parentId) }
      const made_ = copyEdit(slot, sources, (id) => before.get(listKey(id)), () => ({ blockId: randomUUID(), placementId: randomUUID() }), 1_800_000_000_000 + step, headingAsLoaded)
      // A row the rules leave to the main process for the review's kinds: a
      // view that can hide rows, or a field that fills as the copy's tags
      // come. A row its tags make a task with its box taken off copies at the
      // key with none, as the main process's copy keeps it (your answer of
      // 2026-11-23).
      const shown = (r: BlockWithPlacement): BlockWithPlacement[] => [r, ...(before.get(listKey(r.block.id)) ?? []).flatMap(shown)]
      const met = sources.flatMap(shown)
      const hiding = met.some((r) => r.block.view?.hideDone === true || r.block.view?.where != null)
      const boxOff = met.some((r) => (r.block.task ?? null) === null && (r.tags ?? []).some((t) => t === 'task' || t === 'note'))
      const fills = met.some((r) => r.facts?.fills === true)
      if (hiding || fills) {
        refusals.push(...drifted(`step ${step}: a row the rules leave to the main process`, made_ === null ? [] : ['made an edit']))
        if (hiding) counts.hiding++
        if (fills) counts.fills++
        continue
      }
      if (made_ === null || movesDoneOutOfSight(before, made_.edit.ops, present(made_.rows))) continue
      const edit = made_.edit
      const window = landed(before, made_)
      try {
        atTheirTime(1_800_000_000_000 + step, () => applyOutlineEdit(ctx, edit))
      } catch (err) {
        refusals.push(`step ${step}: ${String(err)}`)
        refusals.push(...drifted(`step ${step}: a refusal wrote`, differences(before, everyList(ctx))))
        continue
      }
      const copies = [...present(made_.rows).values()]
      counts.copied++
      if (boxOff) counts.boxOff++
      if ((row.tags?.length ?? 0) > 0) counts.tagged++
      if (row.facts?.fields === 'held') counts.held++
      if (copies.some((r) => r.facts?.dated === true)) counts.dated++
      if (!isNoView(row.block.view)) counts.view++
      if (copies.some((r) => (r.block.templateTag ?? null) !== null)) counts.templated++
      if (row.isClone === true || row.placementCount > 1) counts.clone++
      if (copies.some((r) => Object.keys(r.facts?.links ?? {}).length > 0)) counts.linked++
      if (copies.length > 1) counts.withRows++
      if (copies.some((r) => r.block.task === 'done')) counts.done++
      if (pair) counts.pairs++
      // The nodes the copies' texts link to count a mention more, and the
      // nodes their fields hold a value more: elsewhere, with the change set.
      const ids = copies.map((r) => r.block.id)
      const linked = copies.flatMap((r) => [...r.block.content.matchAll(/\[\[id:([^\]]+)\]/g)].map((m) => present(m[1])))
      const held = ids.flatMap((id) =>
        db.prepare('SELECT v.ref_block_id FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = ? AND v.ref_block_id IS NOT NULL').pluck().all(id) as string[],
      )
      const leave = new Set([...elsewhere(edit, before, new Set()), ...linked, ...held])
      // A value copied whole has rows the window reads once it is opened (`copiedValueLists`).
      const diff = differences(window, everyList(ctx), leave, touchedBy(edit), new Set([...readLater(edit, before, leave), ...copiedValueLists(db, held, before)]))
      expect(diff, `step ${step}: ${JSON.stringify(edit)}`).toEqual([])
      expect(tiesMadeBy(edit), `step ${step}`).toEqual([])
    }
    expect(refusals).toEqual([])
    // Each kind of row met often enough to hold its copy, about a third of
    // what the seed meets (282 copies: 96 tagged, 60 holding a value, 20
    // dated, 6 with a view, 228 with Template copies, 111 of a clone or a
    // row with other places, 20 linking to a node, 34 with rows, 6 done).
    const floors = { copied: 90, tagged: 30, held: 20, dated: 6, view: 2, templated: 70, clone: 35, linked: 6, withRows: 10, done: 2, hiding: 0, boxOff: 0, fills: 0, pairs: 0 }
    for (const [kind, n] of Object.entries(counts)) expect(n, kind).toBeGreaterThan(floors[kind as keyof typeof floors])
    // About 55 s alone.
  }, 900_000)

  // A row made last under a page (backlog #1885): the + row, a letter typed on
  // it or with nothing focused, made at the key (`lastChildEdit`) after the
  // page's last row, or first under a block with none, dressed as the main
  // process reads a row made there ahead (`madeUnder`). Its own walk, so the
  // walk above keeps its path; a third of its steps on a page whose tags give
  // its rows a tag that makes them tasks and seeds a row from its Template.
  it('lands a row made last under a page as the main process holds it, over a walk of its own', async () => {
    const ctx = ctxOf()
    const random = seeded(0x1885)
    const { ops, at, pick } = walkOps(ctx, random, { tagSettings: false, formulas: false, restores: false })
    const agendaTag = findOrCreateTagBlock(ctx, 'agenda', 1_790_000_000_000)
    setTagChildTag(ctx, findOrCreateTagBlock(ctx, 'meeting', 1_790_000_000_000), agendaTag)
    setTagTask(ctx, agendaTag, { mode: 'on', fieldId: null, doneId: null, todoId: null })
    createBlock(ctx, 'Notes', null, ensureTagContainer(ctx, agendaTag, TEMPLATE_KIND, 1_790_000_000_000), 'a0')
    const toward = seeded(0x1886)
    const kindOf = db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck()
    const counts = { made: 0, first: 0, tagged: 0, left: 0 }
    const refusals: string[] = []
    for (let step = 0; step < 300; step++) {
      if (step % 10 === 9) await letGo()
      at.n = step
      try {
        pick(ops)()
        const rows = [...everyList(ctx).values()].flat().filter(outlineRow)
        const one = rows[Math.floor(toward() * rows.length)]
        if (one !== undefined && step % 5 === 2) addTag(ctx, one.block.id, 'meeting')
      } catch {
        // A step the services refuse writes nothing.
      }
      reconcileAllLibraryFiling(db)
      settleTrashHeld(db)
      const before = everyList(ctx)
      // A page the + row ends: a block outline rows stand under, or an outline row's own, with rows or none.
      const pages = [...new Set([...before.values()].flat().filter(outlineRow).flatMap((r) => [present(r.placement.parentId), r.block.id]))].filter((id) => !isTagBlock(ctx, id))
      const giving = pages.filter((id) => childTagsUnder(ctx, id).length > 0)
      const pageId = giving.length > 0 && toward() < 0.33 ? giving[Math.floor(toward() * giving.length)] : pick(pages)
      if (pageId === undefined) continue
      const list = before.get(listKey(pageId)) ?? []
      const view = getBlockView(db, pageId)
      const was = written()
      const under = madeUnder(ctx, pageId)
      expect(written()).toEqual(was)
      const made = { blockId: randomUUID(), placementId: randomUUID(), at: 1_800_000_000_000 + step }
      const made_ = lastChildEdit({ id: pageId, kind: kindOf.get(pageId) as BlockKind | null, ...(view !== null ? { view } : {}) }, list.at(-1) ?? null, made, hiddenOf, under)
      if (made_ === null) {
        counts.left++
        continue
      }
      const window = landed(before, made_)
      try {
        atTheirTime(made.at, () => applyOutlineEdit(ctx, made_.edit))
      } catch (err) {
        refusals.push(`step ${step}: ${String(err)}`, ...drifted(`step ${step}: a refusal wrote`, differences(before, everyList(ctx))))
        continue
      }
      counts.made++
      if (list.length === 0) counts.first++
      if (under !== null) counts.tagged++
      // The nodes the row's filled fields name count a value more, elsewhere, and the rows its tag's Template seeds under it, closed as it's made, are read when it opens.
      const named = db.prepare('SELECT v.ref_block_id FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = ? AND v.ref_block_id IS NOT NULL').pluck().all(made.blockId) as string[]
      const leave = new Set([...elsewhere(made_.edit, before, new Set()), ...named])
      const later = new Set([...readLater(made_.edit, before, leave), ...((under?.facts.children ?? 0) > 0 ? [listKey(made.blockId)] : [])])
      expect(differences(window, everyList(ctx), leave, touchedBy(made_.edit), later), `step ${step}: ${JSON.stringify(made_.edit)}`).toEqual([])
      expect(listRowsApart(db, `step ${step}`)).toBe('')
      expect(tiesMadeBy(made_.edit), `step ${step}`).toEqual([])
    }
    expect(refusals).toEqual([])
    // 265, 116, 103 and 35 on 2026-12-24.
    for (const [kind, n] of Object.entries(counts)) expect(n, kind).toBeGreaterThan({ made: 150, first: 50, tagged: 50, left: 10 }[kind as keyof typeof counts])
  }, 900_000)

  // The walk's finding of 2026-11-20 (step 348): a row holding a value in
  // one field, its box open and its status empty, status switched on to take
  // the row above's. Its copy's tags fill the status from the parent, Done,
  // and tick the box, where the window's copy stayed open. The row's facts
  // say a field fills (`RowFacts.fills`), and the copy is the main process's.
  it("leaves to the main process a Duplicate of a row whose empty field fills from the row above beside one holding a value", () => {
    const ctx = ctxOf()
    // #task's box on status, status taking the row above's, and #task
    // binding director too.
    setTagTask(ctx, TASK, { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO })
    updatePropertyDefinition(ctx, STATUS, { fromParent: true })
    addTagProperty(ctx, 'task', DIRECTOR)
    const status = (id: string) => present(getBlockProperties(ctx, id).find((p) => p.propertyId === STATUS))
    addTag(ctx, PROJECT, 'task')
    for (const v of status(PROJECT).values) removePropertyValue(ctx, v.id)
    addPropertyValue(ctx, status(PROJECT), 'Done', DONE)
    // A row of its own under the project: its box open, its status emptied,
    // a director held.
    const ROW = createBlock(ctx, 'Book the hotel', null, PROJECT, 'a5').block.id
    addTag(ctx, ROW, 'task')
    setTaskState(ctx, ROW, 'todo')
    for (const v of status(ROW).values) removePropertyValue(ctx, v.id)
    addPropertyValue(ctx, present(getBlockProperties(ctx, ROW).find((p) => p.propertyId === DIRECTOR)), 'Ana', PERSON)
    const list = present(getChildrenOf(ctx, [PROJECT])[0])
    const row = present(list.find((r) => r.block.id === ROW))
    // The row as the finding met it.
    expect(row.block.task).toBe('todo')
    expect(status(ROW).values).toEqual([])
    expect(status(PROJECT).values.map((v) => v.refBlockId)).toEqual([DONE])
    expect(row.facts?.fields).toBe('held')
    expect(row.facts?.fills).toBe(true)
    const i = list.indexOf(row)
    const slot: PasteSlot = { parentId: PROJECT, lower: row.placement.position, upper: list[i + 1]?.placement.position ?? null, replace: null, under: madeUnder(ctx, PROJECT) }
    const lists = new Map([[listKey(PROJECT), list], ...[...list].map((r) => [listKey(r.block.id), present(getChildrenOf(ctx, [r.block.id])[0])] as const)])
    expect(copyEdit(slot, [row], (id) => lists.get(listKey(id)), () => ({ blockId: randomUUID(), placementId: randomUUID() }), 1_800_000_000_000, headingAsLoaded)).toBeNull()
    // Why: the main process's copy takes the parent's status, and its box ticks.
    const copied = duplicateRows(ctx, { rows: [{ placementId: row.placement.id, blockId: ROW }] })
    const copy = present(present(getChildrenOf(ctx, [PROJECT])[0]).find((r) => r.block.id === present(copied.rows[0]).blockId))
    expect(copy.block.task).toBe('done')
  })

  // A field draws its own rows under its Values setting, and hides its
  // search while Values isn't Nodes (lib/definition-rows.ts): a move swapped
  // a row with one of those, and the row stood still on screen. It steps
  // over them, a drawn place a press, and lands right beside its target.
  it('moves a field\'s row past the row drawn beside it, over its Options and its hidden search', () => {
    const ctx = ctxOf()
    const last = () => getChildren(ctx, STATUS).at(-1)?.placement.position ?? null
    const a = createBlock(ctx, 'a', null, STATUS, generateKeyBetween(last(), null))
    createSourceSearch(ctx, STATUS)
    const b = createBlock(ctx, 'b', null, STATUS, generateKeyBetween(last(), null))
    // Fixed options: the Options under Values, the search hidden, a and b below.
    const drawn = () => definitionRows('fixed', null, getChildren(ctx, STATUS), true).listed
    const rowOf = (id: string) => present(getChildren(ctx, STATUS).find((r) => r.block.id === id))
    expect(drawn().map((r) => r.block.content)).toEqual(['a', 'b'])
    expect(getChildren(ctx, STATUS).map((r) => r.block.kind ?? r.block.content)).toEqual(['options', 'a', 'search', 'b'])

    // b up: past a, over the hidden search, right before a.
    const up = present(swapEdit(rowOf(b.block.id), getChildren(ctx, STATUS), 'up', undefined, drawn()))
    applyOutlineEdit(ctx, up.edit)
    expect(drawn().map((r) => r.block.content)).toEqual(['b', 'a'])
    expect(getChildren(ctx, STATUS).map((r) => r.block.kind ?? r.block.content)).toEqual(['options', 'b', 'a', 'search'])
    // The first row drawn goes no higher: the Options are Values' own.
    expect(swapEdit(rowOf(b.block.id), getChildren(ctx, STATUS), 'up', undefined, drawn())).toBeNull()
    // b down: past a, right after it.
    const down = present(swapEdit(rowOf(b.block.id), getChildren(ctx, STATUS), 'down', undefined, drawn()))
    applyOutlineEdit(ctx, down.edit)
    expect(drawn().map((r) => r.block.content)).toEqual(['a', 'b'])
    expect(getChildren(ctx, STATUS).map((r) => r.block.kind ?? r.block.content)).toEqual(['options', 'a', 'b', 'search'])
    // The last row drawn goes no lower: the search after it is hidden.
    expect(swapEdit(rowOf(b.block.id), getChildren(ctx, STATUS), 'down', undefined, drawn())).toBeNull()
    // A list drawn whole moves as it always did.
    const whole = present(swapEdit(rowOf(a.block.id), getChildren(ctx, STATUS), 'up'))
    applyOutlineEdit(ctx, whole.edit)
    expect(getChildren(ctx, STATUS).map((r) => r.block.kind ?? r.block.content)).toEqual(['a', 'options', 'b', 'search'])
  })

  // A row made between two rows of a list hiding its done tasks took the
  // very key a hidden task took, made between the same two before it was
  // ticked (2026-11-14): the window's read brings the hidden positions, and
  // the key keeps clear of them.
  it('makes a row clear of the positions of the done tasks a view hides', () => {
    const ctx = ctxOf()
    setBlockView(ctx, PROJECT, { sort: null, groupPropertyId: null, hideDone: true, showFields: null, showPath: false })
    const a = createBlock(ctx, 'first', null, PROJECT, 'a0')
    createBlock(ctx, 'second', null, PROJECT, 'a1')
    const enterAfterFirst = (hidden?: (key: string) => readonly string[] | undefined) => {
      const list = getChildren(ctx, PROJECT)
      const row = present(list.find((r) => r.block.id === a.block.id))
      const made = present(splitEdit({
        row, list, children: null, head: 'first', tail: '', before: 'first', where: 'after',
        made: { blockId: randomUUID(), placementId: randomUUID(), at: 1_800_000_000_000 }, task: null,
        ...(hidden !== undefined ? { hidden } : {}),
      }))
      applyOutlineEdit(ctx, made.edit)
      return present(made.edit.ops.find((op) => op.kind === 'create'))
    }
    // A row made between the two, then ticked: the view hides it.
    const ticked = enterAfterFirst()
    const tick = present(tickEdit(present(getChildren(ctx, PROJECT).find((r) => r.block.id === ticked.blockId)), 'done', 1_800_000_000_001))
    applyOutlineEdit(ctx, tick.edit)
    expect(getChildren(ctx, PROJECT).some((r) => r.block.id === ticked.blockId)).toBe(false)
    // Enter after the first again: clear of it.
    const again = enterAfterFirst(hiddenOf)
    expect(hiddenOf(listKey(PROJECT))).toEqual([ticked.position])
    expect(again.position).not.toBe(ticked.position)
    expect(tiesMadeBy({ ops: [again] })).toEqual([])
  })

  // A row a Tab puts into a list a view sorts by a field takes its place
  // there by the value the move fills (docs/plans/field-from-parent.md): the
  // window reads the list ahead with the fill made, so the row lands where
  // it stays, its disc with it.
  it('reads a move into a list a view sorts by a field ahead with its fill made', () => {
    const ctx = ctxOf()
    updatePropertyDefinition(ctx, STATUS, { fromParent: true })
    const statusOf = (blockId: string) => present(getBlockProperties(ctx, blockId).find((p) => p.propertyId === STATUS))
    addTag(ctx, PROJECT, 'task')
    addPropertyValue(ctx, statusOf(PROJECT), 'Done', DONE)
    // The step under it holds Todo; a task on Home, after the project, holds none.
    addTag(ctx, STEP, 'task')
    for (const v of statusOf(STEP).values) removePropertyValue(ctx, v.id)
    addPropertyValue(ctx, statusOf(STEP), 'Todo', TODO)
    setBlockView(ctx, PROJECT, { sort: { by: 'field', propertyId: STATUS, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
    const home = getChildren(ctx, HOME)
    const after = home.findIndex((r) => r.block.id === PROJECT)
    const task = createBlock(ctx, 'a loose task', null, HOME, generateKeyBetween(present(home[after]).placement.position, home[after + 1]?.placement.position ?? null)).block.id
    addTag(ctx, task, 'task')
    expect(statusOf(task).values).toEqual([])
    const at = present(getChildren(ctx, HOME).find((r) => r.block.id === task)).placement
    const kids = getChildren(ctx, PROJECT)
    const tab: MoveOp = { kind: 'move', placementId: at.id, blockId: task, from: { parentId: HOME, position: at.position }, to: { parentId: PROJECT, position: generateKeyBetween(kids.at(-1)?.placement.position ?? null, null) } }
    const order = (rows: readonly BlockWithPlacement[]) => rows.map((r) => [r.block.id, r.facts?.fields])
    const ahead = present(present(previewOutlineEdit(ctx, { ops: [tab] }, [PROJECT]))[0])
    // Read ahead with no fill, as an undo's move carries none: another order.
    const unfilled = present(present(previewOutlineEdit(ctx, { ops: [{ ...tab, unfill: 'none' }] }, [PROJECT]))[0])
    expect(order(unfilled)).not.toEqual(order(ahead))
    applyOutlineEdit(ctx, withFillTokens({ ops: [tab] }, randomUUID))
    expect(statusOf(task).values.map((v) => v.refBlockId)).toEqual([DONE])
    expect(order(ahead)).toEqual(order(getChildren(ctx, PROJECT)))
    expect(ahead.find((r) => r.block.id === task)?.facts?.fields).toBe('held')
  })

  // A gesture that makes or takes away a link alone on a row lands at the
  // key (backlog, Outliner, 2026-11-19): the rows it makes, writes and takes
  // away read back as the window made them. The node the link names gains or
  // loses a place, and its own row takes its clone mark with the change set,
  // as a wrapper's node's rows do (P4, What lands with the change set).
  it('lands Enter, a paste, a Duplicate, a merge and a Backspace that make or take away a link alone on a row', () => {
    const ctx = ctxOf()
    const marta = createBlock(ctx, 'Marta', null, PROJECT, generateKeyBetween(getChildren(ctx, PROJECT).at(-1)?.placement.position ?? null, null)).block.id
    const link = `[[id:${marta}][Marta]]`
    const met = createBlock(ctx, `met ${link}`, null, HOME, generateKeyBetween(getChildren(ctx, HOME).at(-1)?.placement.position ?? null, null)).block.id
    const martaIsClone = () => present(getChildren(ctx, PROJECT).find((r) => r.block.id === marta)).isClone
    expect(getPlaceCount(ctx, marta)).toBe(1)
    let before = everyList(ctx)
    let at = 1_800_000_000_000
    const onHome = (id: string) => present(present(before.get(listKey(HOME))).find((r) => r.block.id === id))
    const made = () => ({ blockId: randomUUID(), placementId: randomUUID(), at: ++at })
    /** The edit, landed as the window lands it and applied: every list reads back as the window holds it. */
    const lands = (edit: KeyEdit | 'refused' | null): KeyEdit => {
      expect(edit).not.toBeNull()
      expect(edit).not.toBe('refused')
      const key = edit as KeyEdit
      const window = landed(before, key)
      applyOutlineEdit(ctx, key.edit)
      const leave = elsewhere(key.edit, before, new Set())
      expect(differences(window, everyList(ctx), leave, touchedBy(key.edit), readLater(key.edit, before, leave))).toEqual([])
      before = everyList(ctx)
      return key
    }
    const createdIn = (key: KeyEdit) => key.edit.ops.flatMap((op) => (op.kind === 'create' ? [op.blockId] : []))

    // Enter before the link: the new row is the link alone, a place of Marta's.
    const row = onHome(met)
    const enter = lands(splitEdit({ row, list: present(before.get(listKey(HOME))), children: null, head: 'met', tail: link, before: row.block.content, where: 'after', made: made(), task: null, hidden: hiddenOf }))
    const alone = present(createdIn(enter)[0])
    expect(getPlaceCount(ctx, marta)).toBe(2)
    expect(martaIsClone()).toBe(true)

    // Duplicate it: a second link alone.
    const copy = present(copied(onHome(alone), before))
    const homeList = present(before.get(listKey(HOME)))
    const i = homeList.findIndex((r) => r.block.id === alone)
    const dup = rowsEdit({ parentId: HOME, lower: present(homeList[i]).placement.position, upper: homeList[i + 1]?.placement.position ?? null, replace: null }, [copy], () => ({ blockId: randomUUID(), placementId: randomUUID() }), ++at)
    lands(dup)
    const second = present(present(dup).top[0]).blockId
    expect(getPlaceCount(ctx, marta)).toBe(3)

    // A paste of lines into the first: its text is the link and a word now,
    // a mention, and the line pasted is the link alone.
    const first = onHome(alone)
    lands(linesEdit({ row: first, list: present(before.get(listKey(HOME))), content: `${first.block.content} pasted`, before: first.block.content, contents: [link], made: [{ blockId: randomUUID(), placementId: randomUUID() }], at: ++at, hidden: hiddenOf }))
    expect(getPlaceCount(ctx, marta)).toBe(3)

    // An empty row above the second, and Backspace at the second's start: the
    // empty row takes the link, alone, and the second goes.
    const above = lands(splitEdit({ row: onHome(second), list: present(before.get(listKey(HOME))), children: null, head: '', tail: onHome(second).block.content, before: onHome(second).block.content, where: 'above', made: made(), task: null, hidden: hiddenOf }))
    const empty = present(createdIn(above)[0])
    const into = onHome(empty)
    const away = onHome(second)
    lands(mergeEdit({ into, away, content: `${into.block.content}${away.block.content}`, before: into.block.content, note: null, awayRows: [], intoRows: [], at: ++at, hidden: hiddenOf }))
    expect(getPlaceCount(ctx, marta)).toBe(3)

    // Backspace on it, its editor emptied before its text was saved: the
    // list still holds the link, and the row goes.
    lands(removeEdit(onHome(empty)))
    expect(getPlaceCount(ctx, marta)).toBe(2)

    // The row the paste made merges into the first: Marta is back to her own
    // row and the mention.
    const list = present(before.get(listKey(HOME)))
    const pastedRow = present(list[list.findIndex((r) => r.block.id === alone) + 1])
    expect(pastedRow.block.content).toBe(link)
    const host = onHome(alone)
    lands(mergeEdit({ into: host, away: pastedRow, content: `${host.block.content}${pastedRow.block.content}`, before: host.block.content, note: null, awayRows: [], intoRows: [], at: ++at, hidden: hiddenOf }))
    expect(getPlaceCount(ctx, marta)).toBe(1)
    expect(martaIsClone()).toBe(false)
  })

  // An empty row goes for good at the Trash's door (your answer of
  // 2026-12-01, docs/plans/empty-rows-skip-the-trash.md): Backspace on it and
  // a merge that takes it away send the plain `trash` op the window always
  // sent, and the undo's `restore` makes it again as it was.
  it('takes an empty row away for good at the key, Backspace and a merge alike, and its undo makes it again', () => {
    const ctx = ctxOf()
    const next = () => generateKeyBetween(getChildren(ctx, HOME).at(-1)?.placement.position ?? null, null)
    const e1 = createBlock(ctx, '', null, HOME, next())
    const first = createBlock(ctx, 'first', null, HOME, next())
    const e2 = createBlock(ctx, '', null, HOME, next())
    let before = everyList(ctx)
    const at = 1_800_000_000_000
    const onHome = (id: string) => present(present(before.get(listKey(HOME))).find((r) => r.block.id === id))
    const lands = (edit: KeyEdit | 'refused' | null): KeyEdit => {
      expect(edit).not.toBeNull()
      expect(edit).not.toBe('refused')
      const key = edit as KeyEdit
      const window = landed(before, key)
      applyOutlineEdit(ctx, key.edit)
      const leave = elsewhere(key.edit, before, new Set())
      expect(differences(window, everyList(ctx), leave, touchedBy(key.edit), readLater(key.edit, before, leave))).toEqual([])
      before = everyList(ctx)
      return key
    }
    const blockRow = (id: string) => db.prepare('SELECT * FROM blocks WHERE id = ?').get(id)
    const inTrash = (id: string) => db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id)
    const wasRow = blockRow(e1.block.id)
    expect(wasRow).toBeDefined()
    const position = e1.placement.position

    // Backspace on the empty row: gone, nothing in the Trash.
    lands(removeEdit(onHome(e1.block.id)))
    expect(blockRow(e1.block.id)).toBeUndefined()
    expect(inTrash(e1.block.id)).toBeUndefined()

    // Its undo, as the window sends it: the row again, as it was.
    applyOutlineEdit(ctx, { ops: [{ kind: 'restore', blockId: e1.block.id, placementId: e1.placement.id, parentId: HOME, position }] })
    expect(blockRow(e1.block.id)).toEqual(wasRow)
    expect(db.prepare('SELECT position FROM placements WHERE id = ?').pluck().get(e1.placement.id)).toBe(position)

    // Its redo: gone again, nothing in the Trash.
    applyOutlineEdit(ctx, { ops: [{ kind: 'trash', blockId: e1.block.id, placementId: e1.placement.id, parentId: HOME }] })
    expect(blockRow(e1.block.id)).toBeUndefined()
    expect(inTrash(e1.block.id)).toBeUndefined()

    // Delete at the end of "first", the next row empty: it goes for good as well.
    before = everyList(ctx)
    lands(mergeEdit({ into: onHome(first.block.id), away: onHome(e2.block.id), content: 'first', before: 'first', note: null, awayRows: [], intoRows: [], at: at + 1 }))
    expect(blockRow(e2.block.id)).toBeUndefined()
    expect(inTrash(e2.block.id)).toBeUndefined()
  })

  // Delete on a row with rows (#1958): each row under it goes to the trash naming it, as the
  // main process's delete leaves them, and the undo lands the lists under it as the edit read them.
  it('takes a row away at the key with its rows, and its undo brings them back as the window kept them', () => {
    const ctx = ctxOf()
    const last = (parent: string) => generateKeyBetween(getChildren(ctx, parent).at(-1)?.placement.position ?? null, null)
    const root = createBlock(ctx, 'Errands', null, HOME, last(HOME)).block.id
    const milk = createBlock(ctx, 'Milk', null, root, last(root)).block.id
    const bread = createBlock(ctx, 'Bread', null, root, last(root)).block.id
    const oats = createBlock(ctx, 'Oat milk', null, milk, last(milk)).block.id
    const before = everyList(ctx)
    const row = present(before.get(listKey(HOME))?.find((r) => r.block.id === root))
    // A row under it whose list the window doesn't hold: the main process's.
    expect(removeEdit(row, undefined, (id) => (id === milk ? undefined : before.get(listKey(id))))).toBeNull()
    const made = present(removeEdit(row, undefined, (id) => before.get(listKey(id))))
    expect([...(made.under?.keys() ?? [])]).toEqual([listKey(root), listKey(milk)])
    const window = landed(before, made)
    applyOutlineEdit(ctx, made.edit)
    const leave = elsewhere(made.edit, before, new Set())
    expect(differences(window, everyList(ctx), leave, touchedBy(made.edit), readLater(made.edit, before, leave))).toEqual([])
    const trashed = (): Record<string, string | null> => Object.fromEntries(db.prepare('SELECT block_id, root_id FROM trash WHERE block_id IN (?, ?, ?, ?)').raw().all(root, milk, bread, oats) as Array<[string, string | null]>)
    expect(trashed()).toEqual({ [root]: null, [milk]: root, [bread]: root, [oats]: root })
    expect(listRowsApart(db, 'taken away with its rows')).toBe('')
    // Its undo: the row from the rows the step kept, onto lists that no longer hold the ones under it, and those from the edit.
    const restore: OutlineEdit = { ops: [{ kind: 'restore', blockId: root, placementId: row.placement.id, parentId: HOME, position: row.placement.position }] }
    const shown = new Map([...window].filter(([key]) => made.under?.has(key) !== true))
    const back = new Map([...landed(shown, { edit: restore, lists: new Map(), rows: new Map([[row.placement.id, row]]) }), ...(made.under ?? [])].map(([k, v]) => [k, [...v]]))
    applyOutlineEdit(ctx, restore)
    expect(trashed()).toEqual({})
    expect(differences(back, everyList(ctx))).toEqual([])
    expect(differences(before, everyList(ctx))).toEqual([])
  })

  // A group's heading that reads a renamed node (your answer of 2026-11-20):
  // a value with no place of its own, "Directed by [[Ana]]", heads its group
  // as text, which the window holds as it was until the change set lands.
  it('a group heading reading a node a paste renamed follows once the change set has landed', () => {
    const ctx = ctxOf()
    const film = present(getChildren(ctx, HOME).find((r) => r.block.id === FILM)).placement
    movePlacement(ctx, film.id, PROJECT, generateKeyBetween(getChildren(ctx, PROJECT).at(-1)?.placement.position ?? null, null))
    setBlockView(ctx, PROJECT, { sort: { by: 'field', propertyId: STATUS, desc: false }, groupPropertyId: DIRECTOR, hideDone: false, showFields: null, showPath: false })
    const headOf = (rows: BlockWithPlacement[]) => rows.find((r) => r.block.id === FILM)?.view?.group?.label
    const before = everyList(ctx)
    expect(headOf(present(before.get(listKey(PROJECT))))).toBe('Directed by Ana')
    const list = present(before.get(listKey(HOME)))
    const row = present(list.find((r) => r.block.id === PERSON))
    const made = present(linesEdit({ row, list, content: 'Ana pasted', before: 'Ana', contents: ['line'], made: [{ blockId: randomUUID(), placementId: randomUUID() }], at: 1_800_000_000_000, hidden: hiddenOf }))
    const window = landed(before, made)
    // At the key the window may still read the old name in the heading.
    expect(headOf(present(window.get(listKey(PROJECT))))).toBe('Directed by Ana')
    applyOutlineEdit(ctx, made.edit)
    // The change set landed: the read holds the new name.
    expect(headOf(present(everyList(ctx).get(listKey(PROJECT))))).toBe('Directed by Ana pasted')
    // The walk's comparison counts the list among the ones the change set lands.
    expect(headedByRenamed(made.edit, before)).toEqual(new Set([listKey(PROJECT)]))
  })

  it('refuses an edit whose row moved since it was made, writing nothing', () => {
    const ctx = ctxOf()
    const step = present(getChildren(ctx, PROJECT).find((r) => r.block.id === STEP))
    const edit: OutlineEdit = {
      ops: [{ kind: 'move', placementId: step.placement.id, blockId: STEP, from: { parentId: HOME, position: step.placement.position }, to: { parentId: HOME, position: 'zz' } }],
    }
    const before = everyList(ctx)
    expect(() => applyOutlineEdit(ctx, edit)).toThrow(/moved since/)
    expect(differences(before, everyList(ctx))).toEqual([])
  })

  it('refuses an edit a write would put elsewhere, writing nothing', () => {
    const ctx = ctxOf()
    const step = present(getChildren(ctx, PROJECT).find((r) => r.block.id === STEP))
    // Onto a tag, a row goes into its Template (C2): not where the edit put it.
    const edit: OutlineEdit = {
      ops: [{
        kind: 'move',
        placementId: step.placement.id,
        blockId: STEP,
        from: { parentId: PROJECT, position: step.placement.position },
        to: { parentId: TASK, position: generateKeyBetween(null, null) },
      }],
    }
    const before = everyList(ctx)
    expect(() => applyOutlineEdit(ctx, edit)).toThrow(/The row went somewhere else than the edit put it/)
    expect(differences(before, everyList(ctx))).toEqual([])
  })
})

// The rows that configure tags and fields (backlog, Performance, filed
// 2026-10-26 from P4's Decide first 4): a tag's row on the Tags page, a
// definition, a tag's Fields or Template and the rows directly in them. The
// window rings at the key the Tab and Shift+Tab the main process refuses, and
// makes an empty row at the key where it holds all it needs.
describe('a configuration row at the key', () => {
  it('rings where the main process refuses its Tab or Shift+Tab, and lands its Enter as the main process holds it, over a walk of its own', async () => {
    const ctx = ctxOf()
    // 0xc112 since 2026-12-09, when the walk gained formula rows (FX2 step 6) and 0xc10e to 0xc111 fell short of a
    // refusal's count. 0xc10e since 2026-12-01, when an empty row's delete went for good: the walk's path moved, and
    // 0xc0f1 fell short of the tag-split count. (0xc10c too, and found a difference after a refused move until backlog
    // #155: a row of a tag's second Template moved into the first.)
    const random = seeded(0xc112)
    const { ops, at, pick } = walkOps(ctx, random, { restores: false })
    const kindOf = (id: string | null) => (id === null ? null : ((db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck().get(id) as string | null | undefined) ?? null))
    // A container has one place: the row above it in every list that shows it.
    const parentOf = (id: string) => (db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY rowid LIMIT 1').pluck().get(id) as string | null | undefined) ?? null
    // As `OutlineItem` reads it: the row's parent's kind, and whether its parent and grandparent are live tags.
    const configOf = (row: BlockWithPlacement): ConfigRow | null => {
      const parent = row.placement.parentId
      const grand = parent === null ? null : parentOf(parent)
      return configRowOf(row, { parentKind: kindOf(parent), parentIsTag: parent !== null && isTagBlock(ctx, parent), grandparentIsTag: grand !== null && isTagBlock(ctx, grand) })
    }
    const trashed = (id: string) => db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined
    const refused: Record<string, number> = {}
    const made: Record<string, number> = {}
    let leftBySort = 0
    const failures: string[] = []
    for (let step = 0; step < 600; step++) {
      if (step % 10 === 9) await letGo()
      at.n = step
      try {
        pick(ops)()
      } catch {
        // A step the services refuse writes nothing.
      }
      // Every tenth step, a row put on a live tag, which goes into its
      // Template, and a definition bound to one, so their lists hold rows.
      if (step % 10 === 2) {
        const tags = getChildren(ctx, TAGS_BLOCK_ID).filter((t) => isTagBlock(ctx, t.block.id))
        const tag = tags[Math.floor(random() * tags.length)]
        const defs = getChildren(ctx, PROPERTIES_BLOCK_ID).filter((d) => d.block.content !== '')
        const def = defs[Math.floor(random() * defs.length)]
        try {
          if (tag !== undefined) createBlock(ctx, `template ${step}`, null, tag.block.id, 'a0')
          if (tag !== undefined && def !== undefined) addTagProperty(ctx, tag.block.content, def.block.id)
        } catch {
          // Refused: the walk goes on.
        }
      }
      // Every twenty-fifth step, the Tags or the Properties list sorted by
      // name, or in your order.
      if (step % 25 === 12) {
        const byName: BlockView = { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false }
        setBlockView(ctx, random() < 0.5 ? TAGS_BLOCK_ID : PROPERTIES_BLOCK_ID, random() < 0.5 ? byName : null)
      }
      reconcileAllLibraryFiling(db)
      settleTrashHeld(db)
      const before = everyList(ctx)
      const rows = [...before.values()].flat().filter((r) => configOf(r) !== null && !trashed(r.block.id) && (r.placement.parentId === null || !trashed(r.placement.parentId)))
      if (rows.length === 0) continue
      const row = present(rows[Math.floor(random() * rows.length)])
      const kind = present(configOf(row))
      const list = present(before.get(listKey(row.placement.parentId)))
      const gesture = pick(['indent', 'outdent', 'enter', 'enter'] as const)
      if (gesture !== 'enter') {
        if (!configMoveRefused(kind, gesture)) continue
        // Where the window's Tab and Shift+Tab would send the row today
        // (`handleTab`, `handleShiftTab`): last under the row shown above
        // it, or right after its parent.
        let to: { parentId: string | null; position: string }
        try {
          if (gesture === 'indent') {
            const above = list[list.findIndex((r) => r.placement.id === row.placement.id) - 1]
            // The first row rings with no rule.
            if (above === undefined) continue
            const own = byPosition(getChildren(ctx, above.block.id))
            to = { parentId: above.block.id, position: generateKeyBetween(own.at(-1)?.placement.position ?? null, null) }
          } else {
            const parent = present(row.placement.parentId)
            const grand = parentOf(parent)
            const around = byPosition(getChildren(ctx, grand))
            const i = around.findIndex((r) => r.block.id === parent)
            to = { parentId: grand, position: generateKeyBetween(around[i]?.placement.position ?? null, around[i + 1]?.placement.position ?? null) }
          }
        } catch {
          // Two rows at one position: no key between them.
          continue
        }
        try {
          movePlacement(ctx, row.placement.id, to.parentId, to.position)
          failures.push(`step ${step}: ${kind} ${gesture} moved, where the window rang`)
        } catch {
          // Refused, as the window foresaw.
        }
        failures.push(...drifted(`step ${step}: ${kind} ${gesture}`, differences(before, everyList(ctx))))
        refused[`${kind} ${gesture}`] = (refused[`${kind} ${gesture}`] ?? 0) + 1
        continue
      }
      const ids = { blockId: randomUUID(), placementId: randomUUID(), at: 1_800_000_000_000 + step }
      let key: KeyEdit | null
      let label: string = kind
      if (kind === 'slot') {
        if (childTagsUnder(ctx, row.block.id).length > 0) continue
        // Half the time closed: the window holds no list of it.
        key = slotEdit(row, random() < 0.5 ? (before.get(listKey(row.block.id)) ?? []) : null, ids, hiddenOf)
        label = `slot ${String(kindOf(row.block.id))}`
      } else {
        const where = pick(['above', 'after', 'after', 'first'] as const)
        if (childTagsUnder(ctx, where === 'first' ? row.block.id : present(row.placement.parentId)).length > 0) continue
        const content = row.block.content
        if (where === 'above' && content === '') continue
        // Half the time the caret splits the name.
        const cut = where === 'after' && content.length > 1 && random() < 0.5 ? 1 : content.length
        // Inside a tag's or a field's name, Enter rings at the key and sends
        // nothing (your answer of 2026-11-20), and the main process refuses
        // the split, made as a split anywhere else is, if it arrives.
        if (cut !== content.length && (kind === 'tag' || kind === 'definition')) {
          failures.push(...drifted(`step ${step}: ${kind} split went through the key`, configSplitRefused(kind, content.slice(0, cut), content.slice(cut)) ? [] : [true]))
          const i = list.findIndex((r) => r.placement.id === row.placement.id)
          let position: string
          try {
            position = generateKeyBetween(row.placement.position, list[i + 1]?.placement.position ?? null)
          } catch {
            // Two rows at one position: no key between them.
            continue
          }
          const split: OutlineEdit = {
            ops: [
              { kind: 'text', blockId: row.block.id, content: content.slice(0, cut), before: content, at: ids.at },
              { kind: 'create', blockId: ids.blockId, placementId: ids.placementId, parentId: row.placement.parentId, position, content: content.slice(cut), at: ids.at, task: null },
            ],
          }
          try {
            applyOutlineEdit(ctx, split)
            failures.push(`step ${step}: ${kind} name split, where the window rang`)
          } catch {
            // Refused, as the window foresaw.
          }
          failures.push(...drifted(`step ${step}: ${kind} split`, differences(before, everyList(ctx))))
          refused[`${kind} split`] = (refused[`${kind} split`] ?? 0) + 1
          continue
        }
        failures.push(...drifted(`step ${step}: ${kind} ${where} refused at the key`, (kind === 'tag' || kind === 'definition') && configSplitRefused(kind, where === 'above' ? '' : content, where === 'above' ? content : '') ? [true] : []))
        key = configSplitEdit(kind, {
          row,
          list,
          children: where === 'first' ? (before.get(listKey(row.block.id)) ?? null) : null,
          head: where === 'above' ? '' : content.slice(0, cut),
          tail: where === 'above' ? content : content.slice(cut),
          before: content,
          where,
          made: ids,
          task: null,
          hidden: hiddenOf,
        })
        // What keeps the main process's way: a name split, a first row, a
        // definition, a Template's row, a list a view orders.
        if (where === 'first' || cut !== content.length || kind === 'definition' || kind === 'in-template' || row.view !== undefined) {
          failures.push(...drifted(`step ${step}: ${kind} ${where} made an edit the main process keeps`, key === null ? [] : ['made an edit']))
          if (row.view !== undefined && kind === 'tag') leftBySort++
          continue
        }
      }
      if (key === null) continue
      const window = landed(before, key)
      const copiesBefore = new Set(db.prepare('SELECT id FROM blocks WHERE template_source_id IS NOT NULL').pluck().all() as string[])
      try {
        applyOutlineEdit(ctx, key.edit)
      } catch (err) {
        failures.push(`step ${step}: ${label} refused: ${String(err)}`)
        failures.push(...drifted(`step ${step}: ${label} refused and wrote`, differences(before, everyList(ctx))))
        continue
      }
      // A row made in a tag's subtree brings the tag's Template to each block
      // carrying it (`syncTagTemplate`): the copies it makes land with the
      // change set (P4, What lands with the change set).
      const holders = (db.prepare('SELECT b.id, p.parent_id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE b.template_source_id IS NOT NULL').all() as Array<{ id: string; parent_id: string }>)
        .filter((c) => !copiesBefore.has(c.id))
        .map((c) => c.parent_id)
      const leave = new Set([...elsewhere(key.edit, before, new Set()), ...holders])
      expect(differences(window, everyList(ctx), leave, touchedBy(key.edit), new Set(holders.map(listKey))), `step ${step}: ${JSON.stringify(key.edit)}`).toEqual([])
      made[label] = (made[label] ?? 0) + 1
    }
    const counts = JSON.stringify({ refused, made, leftBySort })
    expect(failures).toEqual([])
    // Each refusal and each row made met often enough to hold its rule (9, 10, 9, 15, 54, 43, 6 and 8 refused; 6, 5, 56 and 6 made; 10 left to the sort, at the seed).
    for (const k of ['definition indent', 'definition outdent', 'slot indent', 'slot outdent', 'in-fields outdent', 'in-template outdent', 'tag split', 'definition split']) expect(refused[k] ?? 0, `${k}, of ${counts}`).toBeGreaterThan(2)
    for (const k of ['tag', 'in-fields', 'slot fields', 'slot template']) expect(made[k] ?? 0, `${k}, of ${counts}`).toBeGreaterThan(2)
    expect(leftBySort, counts).toBeGreaterThan(2)
  }, 300_000)
})
