// A paste of rows, Paste as Clones and Duplicate
// (docs/plans/rows-on-the-clipboard.md, §4 to §6).
//
// A paste reads its text as a load reads the file (`org-sync/load.ts`), one
// heading at a time, with rule 3 for IDs: a heading whose `:ID:` the index
// holds, live or trashed, is a copy with a fresh ID, and one it doesn't
// hold keeps its own. A bare placement line places the live node it names.
// A cut's rows come back whole: a trashed node is restored and its
// placement moved, a removed clone placed again.
//
// Everything happens in one transaction, through the guards and follow-up
// passes the services run, so a refused paste leaves nothing behind. The
// receipt is what undo and redo need.

import { randomUUID } from 'node:crypto'
import { emptyRowText, hostTimeZone, present, now } from '@aleph/shared'
import {
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  FIELDS_KIND,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
  generateNKeysBetween,
  pasteIsOrg,
  readRowsClipboardPayload,
  type CopyOp,
  type DuplicateRowsRequest,
  type PasteReceipt,
  type PasteRowsRequest,
  type PastedRows,
  type PasteTarget,
  type RowsClipboardPayload,
} from '@aleph/shared'
import {
  parseFragment,
  parsePlacementLine,
  textFragmentRoots,
  type FragmentNode,
} from '@aleph/org'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { runSteps } from './write-line.js'
import { workspaceFormulaOptions } from './formula-text.js'
import { addTag } from './tag-edits.js'
import { resolveTagForTemplateBlock, syncTagTemplate } from './tag-blocks.js'
import { AppError, type Ctx, type WriteSteps } from './context.js'
import { assertNotIntoLibrary, fileIfUnplaced, reconcileLibraryFiling, reconcileLibraryFilingOf, valueTargets } from './library-filing.js'
import { movePlacement, removePlacement } from './placement-edits.js'
import { calendarDepth, duplicateText } from './rows-clipboard.js'
import { routeUnderTag } from './tag-routing.js'
import { readFieldLookups } from './drawer-fields.js'
import { restoreBlock, trashBlock } from './trash.js'
import { beginTaking, bringBack as bringBackTaken, isHeld, takeAwayMade } from './take-away.js'
import { applyChildTags } from './tag-children.js'
import { fillOnMove, unfillOnMove } from './field-from-parent.js'
import { ANCHORS, blockExists, insertNode, isTrashed, place, type Run } from './paste-node.js'

/** Parents no paste of rows writes under: their children are the app's. */
const CLOSED_PARENTS = new Set<string>([
  ROOT_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  DAYS_BLOCK_ID,
  TAGS_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  FAVORITES_BLOCK_ID,
])

/** The gap a paste fills: its parent, and the keys it goes between. */
interface Slot {
  parentId: string
  lower: string | null
  upper: string | null
  /** The empty row a `replace` paste trashes. */
  replace: string | null
}

// --- public ------------------------------------------------------------------

export function pasteRows(ctx: Ctx, request: PasteRowsRequest): PastedRows {
  const out = ctx.db.transaction(() => runSteps(pasteRowsSteps(ctx, request).steps))()
  ctx.requestOrgSync()
  return out
}

/**
 * How many rows a paste brings, counted from what the clipboard held before
 * anything is written: Aleph's rows as copied, the headings of Org text, or
 * the lines of any other. From `LONG_ROWS` on it runs in slices.
 */
export function pasteSize(request: PasteRowsRequest): number {
  const payload = readRowsClipboardPayload(request.payload)
  if (payload !== null) return payload.rows.length
  if (pasteIsOrg(request.text)) return request.text.match(/^\*+ /gmu)?.length ?? 0
  return request.text.split('\n').filter((line) => line.trim() !== '').length
}

/**
 * `pasteRows` as steps (EA15b part 3, `write-line.ts`): a row pasted at the
 * top a step, with everything under it, then each pass over them a step.
 */
export function pasteRowsSteps(ctx: Ctx, request: PasteRowsRequest): WriteSteps<PastedRows> {
  const { payload, roots } = pastedRoots(ctx.db, request)
  return {
    kind: 'add',
    total: roots.length,
    steps: placeRootsSteps(ctx, request.target, roots, payload, { asClones: request.asClones === true, origin: payload === null ? 'pasted' : null }),
  }
}

/**
 * Copies of the rows, each run of siblings' right after the run, in one
 * transaction. The text is written before the transaction opens, from the
 * rows as they stand.
 */
export function duplicateRows(ctx: Ctx, request: DuplicateRowsRequest): PastedRows {
  // The text is written before the transaction opens.
  const { steps } = duplicateRowsSteps(ctx, request)
  const merged = ctx.db.transaction(() => runSteps(steps))()
  ctx.requestOrgSync()
  return merged
}

/**
 * `duplicateRows` as steps, a run of siblings a step (EA15b part 3,
 * `write-line.ts`). The text is written here, before any step, from the
 * rows as they stand.
 */
export function duplicateRowsSteps(ctx: Ctx, request: DuplicateRowsRequest): WriteSteps<PastedRows> {
  const { db } = ctx
  const parentOf = statement(db, 'SELECT parent_id FROM placements WHERE id = ?', { pluck: true })
  const runs: Array<{ last: string; rows: DuplicateRowsRequest['rows'] }> = []
  let runParent: string | null | undefined
  for (const row of request.rows) {
    if (row.placementId === null || row.listed === true) continue
    const parent = parentOf.get(row.placementId) as string | null | undefined
    if (parent === undefined || parent === null) continue
    const run = runs[runs.length - 1]
    if (run !== undefined && parent === runParent) {
      run.rows.push(row)
      run.last = row.placementId
    } else {
      runs.push({ last: row.placementId, rows: [row] })
      runParent = parent
    }
  }
  const texts = runs.map(run => ({ last: run.last, count: run.rows.length, payload: duplicateText(ctx, run.rows) }))
  function* steps(): Generator<number, PastedRows, void> {
    const all: PastedRows = {
      rows: [],
      headingPlacements: [],
      sourcePlacements: [],
      lastBlockId: null,
      refused: 0,
      receipt: emptyReceipt(),
    }
    let done = 0
    for (const { last, count, payload } of texts) {
      done += count
      if (payload.rows.length === 0) continue
      const one = runSteps(
        pasteRowsSteps(ctx, {
          target: { kind: 'after', placementId: last },
          payload: JSON.stringify(payload),
          text: '',
        }).steps,
      )
      all.rows.push(...one.rows)
      all.headingPlacements.push(...one.headingPlacements)
      all.sourcePlacements.push(...one.sourcePlacements)
      all.lastBlockId = one.lastBlockId ?? all.lastBlockId
      all.refused += one.refused
      mergeReceipt(all.receipt, one.receipt)
      yield done
    }
    return all
  }
  return { kind: 'add', total: request.rows.length, steps: steps() }
}

/** Take a paste back: its rows to the trash, its placements gone, a cut's rows back where the cut left them. */
export function undoPasteRows(ctx: Ctx, receipt: PasteReceipt): void {
  ctx.db.transaction(() => { runSteps(undoPasteRowsSteps(ctx, receipt).steps) })()
  ctx.requestOrgSync()
}

/** The rows a paste's receipt names, which its undo and its redo take one a step: their size, in slices from `LONG_ROWS` on. */
export const receiptRows = (receipt: PasteReceipt): number =>
  receipt.restored.length + receipt.placed.length + receipt.created.length + receipt.tagBlocks.length

/** `undoPasteRows` as steps, a row of the receipt a step (EA15b part 3, `write-line.ts`). */
export function undoPasteRowsSteps(ctx: Ctx, receipt: PasteReceipt): WriteSteps<void> {
  beginTaking(ctx.db)
  const { db } = ctx
  function* steps(): Generator<number, void, void> {
    let done = 0
    for (const row of [...receipt.restored].reverse()) {
      undoRestoredRow(ctx, receipt, row)
      yield ++done
    }
    for (const row of receipt.placed) {
      undoPlacedRow(ctx, receipt, row)
      yield ++done
    }
    // The rows it made go for good, held for a redo (`take-away.ts`); one
    // something else holds by now goes to the trash, as a Delete takes it.
    for (const row of receipt.created) {
      takeAwayIfFree(ctx, row.blockId)
      yield ++done
    }
    // And the tags it made new: for good while nothing holds them, else to the trash.
    for (const tagBlockId of receipt.tagBlocks) {
      takeAwayIfFree(ctx, tagBlockId)
      yield ++done
    }
    if (receipt.replaced !== null && isTrashed(db, receipt.replaced)) restoreBlock(ctx, receipt.replaced)
  }
  return { kind: 'delete', total: receiptRows(receipt), steps: steps() }
}

/** A row a cut moved, put back where the cut left it, and trashed if it isn't already. */
function undoRestoredRow(ctx: Ctx, receipt: PasteReceipt, row: PasteReceipt['restored'][number]): void {
  const { db } = ctx
  if (receipt.fill !== undefined) unfillOnMove(ctx, row.blockId, receipt.fill)
  if (placementExists(db, row.placementId)) {
    movePlacement(ctx, row.placementId, row.fromParentId, row.fromPosition)
  }
  if (!isTrashed(db, row.blockId)) trashBlock(ctx, row.blockId)
}

/** A placement the paste made, taken away. */
function undoPlacedRow(ctx: Ctx, receipt: PasteReceipt, row: PasteReceipt['placed'][number]): void {
  const { db } = ctx
  if (!placementExists(db, row.placementId)) return
  if (receipt.fill !== undefined) unfillOnMove(ctx, row.blockId, receipt.fill)
  removePlacement(ctx, row.placementId)
  // A node a cut kept, placed by the paste alone: filed, as a delete files
  // one (EA13d; until then it stood nowhere, and a load dropped it).
  fileIfUnplaced(db, row.blockId)
}

/** A block the paste made, gone for good unless it is trashed or something holds it. */
function takeAwayIfFree(ctx: Ctx, blockId: string): void {
  if (!isTrashed(ctx.db, blockId) && !isHeld(ctx.db, blockId)) takeAwayMade(ctx, blockId)
}

/** Put a paste back with the same IDs. A clone placed again gets a fresh placement, in the receipt returned. */
export function redoPasteRows(ctx: Ctx, receipt: PasteReceipt): PasteReceipt {
  const next = ctx.db.transaction(() => runSteps(redoPasteRowsSteps(ctx, receipt).steps))()
  ctx.requestOrgSync()
  return next
}

/** `redoPasteRows` as steps, a row of the receipt a step, then the fill (EA15b part 3, `write-line.ts`). */
export function redoPasteRowsSteps(ctx: Ctx, receipt: PasteReceipt): WriteSteps<PasteReceipt> {
  const { db } = ctx
  function* steps(): Generator<number, PasteReceipt, void> {
    let done = 0
    if (receipt.replaced !== null && !isTrashed(db, receipt.replaced)) trashBlock(ctx, receipt.replaced)
    for (const tagBlockId of receipt.tagBlocks) {
      bringBackIfTaken(ctx, tagBlockId)
      yield ++done
    }
    for (const row of receipt.created) {
      bringBackIfTaken(ctx, row.blockId)
      yield ++done
    }
    const placed: PasteReceipt['placed'] = []
    for (const row of receipt.placed) {
      placed.push(placeAgain(ctx, row))
      yield ++done
    }
    for (const row of receipt.restored) {
      redoRestoredRow(ctx, row)
      yield ++done
    }
    // The fill the paste made, written again with the same ids.
    if (receipt.fill !== undefined) {
      for (const row of receipt.restored) fillOnMove(ctx, row.blockId, row.toParentId, receipt.fill)
      for (const row of placed) fillOnMove(ctx, row.blockId, row.parentId, receipt.fill)
    }
    return { ...receipt, placed }
  }
  return { kind: 'add', total: receiptRows(receipt), steps: steps() }
}

/** A block the paste made, brought back when it is trashed or something holds it. */
function bringBackIfTaken(ctx: Ctx, blockId: string): void {
  if (isTrashed(ctx.db, blockId) || isHeld(ctx.db, blockId)) bringBackTaken(ctx, blockId)
}

/** A node the paste placed, placed again under a fresh placement. */
function placeAgain(ctx: Ctx, row: PasteReceipt['placed'][number]): PasteReceipt['placed'][number] {
  const placementId = randomUUID()
  statement(ctx.db,
    'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(placementId, row.blockId, row.parentId, row.position, now(), row.isReference ? 1 : 0)
  reconcileLibraryFiling(ctx, row.blockId)
  return { ...row, placementId }
}

/** A row a cut moved, restored and moved in again. */
function redoRestoredRow(ctx: Ctx, row: PasteReceipt['restored'][number]): void {
  if (isTrashed(ctx.db, row.blockId)) restoreBlock(ctx, row.blockId)
  if (placementExists(ctx.db, row.placementId)) movePlacement(ctx, row.placementId, row.toParentId, row.toPosition)
}

// --- the paste -----------------------------------------------------------------

/** What a paste brings: Aleph's payload when the clipboard held it, and the headings it makes rows of. */
function pastedRoots(db: Database, request: PasteRowsRequest): { payload: RowsClipboardPayload | null; roots: FragmentNode[] } {
  const payload = readRowsClipboardPayload(request.payload)
  // The clipboard's times are the Mac's (docs/plans/home-time-zone.md); text
  // from outside is typed at the workspace's marks.
  const roots =
    payload !== null
      ? parseFragment(payload.org, hostTimeZone()).roots
      : textFragmentRoots(request.text, hostTimeZone(), workspaceFormulaOptions(db))
  return { payload, roots }
}

/**
 * A Duplicate made at the key (P4, docs/plans/every-paste-at-the-key.md):
 * the rows `op.sources` name, written as `duplicateRows` writes them and
 * made as its paste makes them, inside the edit's transaction, each row
 * with the ids, parent and position the window gave it and the window's
 * time. Throws, so the edit is refused whole, where the copy makes anything
 * the window didn't: a source moved or gone, a node placed again, a tag
 * made new, a row more or less.
 */
export function copyRowsAt(ctx: Ctx, op: CopyOp): void {
  const { db } = ctx
  const parentOf = statement(db, 'SELECT block_id, parent_id FROM placements WHERE id = ?')
  for (const source of op.sources) {
    const at = parentOf.get(source.placementId) as { block_id: string; parent_id: string | null } | undefined
    if (at?.block_id !== source.blockId || at.parent_id !== op.parentId) throw AppError.invalidInput(`The row moved since the copy was made: ${source.placementId}`)
  }
  assertCanHoldRows(ctx, op.parentId)
  if ((routeUnderTag(ctx, op.parentId, { id: null, kind: null }) ?? op.parentId) !== op.parentId) throw AppError.invalidInput(`Rows copied under ${op.parentId} go into its Template`)
  const payload = duplicateText(ctx, op.sources.map((s) => ({ placementId: s.placementId, blockId: s.blockId })))
  if (payload.rows.length !== op.sources.length) throw AppError.invalidInput('A row the copy names copies as nothing')
  const roots = parseFragment(payload.org, hostTimeZone()).roots
  const run: Run = { now: op.at, lookups: readFieldLookups(db), tags: [], touched: [], refused: 0, headings: [], origin: null, keepBoxes: true, ids: [...op.made] }
  const receipt = emptyReceipt()
  for (const node of roots) {
    const row = insertNode(ctx, node, op.parentId, '', run)
    if (row === null) throw AppError.invalidInput('The copy places a node again')
    if (!run.touched.includes(row.blockId)) run.touched.push(row.blockId)
    receipt.created.push(row)
  }
  if (present(run.ids).length > 0 || run.headings.length !== op.made.length || run.headings.some((p, i) => p !== present(op.made[i]).placementId)) {
    throw AppError.invalidInput('The copy makes other rows than the edit made')
  }
  runSteps(finishPasteSteps(ctx, op.parentId, run, receipt, 0))
  if (receipt.tagBlocks.length > 0) throw AppError.invalidInput('The copy makes a tag new')
  // Made at the key: every row keeps the window's time as edited, the box and
  // fields its tags gave it included.
  statement(db, 'UPDATE blocks SET updated_at = ? WHERE id IN (SELECT value FROM json_each(?))').run(op.at, JSON.stringify(op.made.map((m) => m.blockId)))
  ctx.requestOrgSync()
}

/**
 * Rows from headings Aleph built itself, as a paste of them would make: a
 * kept trail (TQ3, `trail-keep.ts`). One transaction, and the receipt undo
 * and redo take.
 */
export function pasteHeadings(ctx: Ctx, target: PasteTarget, roots: FragmentNode[]): PastedRows {
  const out = ctx.db.transaction(() => runSteps(placeRootsSteps(ctx, target, roots, null, { asClones: false, origin: null })))()
  ctx.requestOrgSync()
  return out
}

/**
 * The paste itself, as steps (EA15b part 3, `write-line.ts`): a root a step,
 * with everything under it, then each pass over what they made a step. It
 * yields the roots done.
 */
function* placeRootsSteps(
  ctx: Ctx,
  target: PasteTarget,
  roots: FragmentNode[],
  payload: RowsClipboardPayload | null,
  options: { asClones: boolean; origin: string | null },
): Generator<number, PastedRows, void> {
  const { db } = ctx
  const slot = resolveSlot(ctx, target)
  const run: Run = { now: now(), lookups: readFieldLookups(db), tags: [], touched: [], refused: 0, headings: [], origin: options.origin, keepBoxes: payload !== null }
  const receipt = emptyReceipt()

  // A cut moves rows within the workspace it was cut in; anywhere else it is a copy.
  const sameWorkspace = payload !== null && payload.workspace === (ctx.workspace ?? '')
  if (roots.length === 0) throw AppError.invalidInput('nothing to paste')

  const keys = generateNKeysBetween(slot.lower, slot.upper, roots.length)
  const made: Array<{ placementId: string; blockId: string }> = []
  const roster: RootPaste = { ctx, slot, run, receipt, payload, asClones: options.asClones, sameWorkspace }
  for (let i = 0; i < roots.length; i++) {
    const row = placeRoot(roster, present(roots[i]), present(keys[i]), payload?.rows[i])
    if (row !== null) made.push(row)
    yield i + 1
  }

  // The empty row the paste was aimed at goes once a row has landed after
  // it: a paste whose every row is refused leaves it, and what the window
  // writes back into it, where it was (#1293).
  if (slot.replace !== null && made.length > 0) {
    trashBlock(ctx, slot.replace)
    receipt.replaced = slot.replace
  }

  yield* finishPasteSteps(ctx, slot.parentId, run, receipt, roots.length)
  return {
    rows: made,
    headingPlacements: run.headings,
    sourcePlacements: run.headings.map((_, i) => payload?.placements[i] ?? null),
    lastBlockId: made[made.length - 1]?.blockId ?? null,
    refused: run.refused,
    receipt,
  }
}

/** What the roots of one paste share while each is placed. */
interface RootPaste {
  ctx: Ctx
  slot: Slot
  run: Run
  receipt: PasteReceipt
  payload: RowsClipboardPayload | null
  asClones: boolean
  /** A cut moves rows within the workspace it was cut in. */
  sameWorkspace: boolean
}

/** A root of the paste at `key`, `source` its row on the clipboard: brought back whole, or written as a load reads it. Null where it is refused. */
function placeRoot(st: RootPaste, node: FragmentNode, key: string, source: RowsClipboardPayload['rows'][number] | undefined): { placementId: string; blockId: string } | null {
  const { ctx, slot, run, receipt } = st
  const back = bringRoot(st, node, key, source)
  if (back === 'refused') return null
  if (back !== null) return back
  const row = insertNode(ctx, node, slot.parentId, key, run)
  if (row === null) return null
  if (!run.touched.includes(row.blockId)) run.touched.push(row.blockId)
  if (isPlacementOfExisting(node, row, ctx.db)) {
    receipt.placed.push({
      placementId: row.placementId,
      blockId: row.blockId,
      parentId: slot.parentId,
      position: key,
      isReference: parsePlacementLine(node.block.content)?.isReference ?? false,
    })
  } else {
    receipt.created.push(row)
  }
  return row
}

/** A root a cut or Paste as Clones brings back whole; 'refused' where the node can't go, null where it comes in as a copy. */
function bringRoot(st: RootPaste, node: FragmentNode, key: string, source: RowsClipboardPayload['rows'][number] | undefined): { placementId: string; blockId: string } | 'refused' | null {
  const { payload, run } = st
  const cut = payload?.mode === 'cut' && st.sameWorkspace
  if (source === undefined || payload === null || !(cut || st.asClones)) return null
  const back = bringBack(st.ctx, source, { parentId: st.slot.parentId, key, cut, asClone: st.asClones }, st.receipt, run)
  if (back !== null) {
    run.headings.push(back === 'refused' ? null : back.placementId)
    skipHeadings(node, run)
  }
  return back
}

/**
 * What a paste does once its rows are in, under `parentId`: their tags, the
 * child tags of the parent, the fields a cut's row or a placed node fills
 * from it, the Library's filing and a Template's copies. Each pass a step
 * (EA15b part 3), yielding `done`, the roots the paste made.
 */
function* finishPasteSteps(ctx: Ctx, parentId: string, run: Run, receipt: PasteReceipt, done: number): Generator<number, void, void> {
  // Tags last: a tagged copy's template rows are already under it, so the
  // tag seeds nothing twice, and the rows its row kept out stay out
  // (docs/plans/template-rows-you-delete.md).
  for (const [blockId, tag] of run.tags) {
    const added = addTag(ctx, blockId, tag, { keepDeclines: true, keepBox: run.keepBoxes })
    if (added.tagBlockCreated !== null) receipt.tagBlocks.push(added.tagBlockCreated)
  }
  yield done
  // A row made under a block takes that block's child tags (tag-children.ts):
  // the rows pasted at the top, not a clone placed, nor what came under them.
  for (const row of receipt.created) applyChildTags(ctx, parentId, row.blockId)
  yield done
  // A cut's row moved back in, or a node placed, fills its empty fields from
  // the row it went under, as a move does (./field-from-parent.ts); a copy's
  // tags filled its own as they came. One token for the paste: its undo
  // takes those values away, its redo writes them again.
  const token = randomUUID()
  for (const row of [...receipt.restored.map((r) => r.blockId), ...receipt.placed.map((r) => r.blockId)]) {
    if (fillOnMove(ctx, row, parentId, token).length > 0) receipt.fill = token
  }
  yield done
  // And the nodes their fields hold, which a field files while they have a row (docs/plans/exact-clones.md).
  if (run.touched.length > 0) reconcileLibraryFilingOf(ctx, [...run.touched, ...valueTargets(ctx.db, run.touched)])
  yield done
  // Rows pasted into a tag's Template reach every block the tag is on.
  let tag: [string, string] | null
  try {
    tag = resolveTagForTemplateBlock(ctx, parentId)
  } catch {
    tag = null // why: as createBlock reads it: an error walking the chain leaves templates alone.
  }
  if (tag !== null) syncTagTemplate(ctx, tag[1], run.now)
}

/**
 * A cut's row moved back in, or a row placed as a clone (Paste as Clones);
 * 'refused' where the node can't go (it is under that parent already, or
 * the parent is inside it); or null when it comes in as a copy after all:
 * the node is gone, or the cut was undone and the row stands where it was.
 */
function bringBack(
  ctx: Ctx,
  source: RowsClipboardPayload['rows'][number],
  landing: { parentId: string; key: string; cut: boolean; asClone: boolean },
  receipt: PasteReceipt,
  run: Run,
): { placementId: string; blockId: string } | 'refused' | null {
  const { db } = ctx
  const { parentId, key, cut, asClone } = landing
  if (!blockExists(db, source.blockId) || ANCHORS.has(source.blockId)) return null
  const trashed = isTrashed(db, source.blockId)
  const placement =
    source.placementId === null
      ? undefined
      : (statement(db, 'SELECT block_id, parent_id, position FROM placements WHERE id = ?').get(source.placementId) as
          | { block_id: string; parent_id: string | null; position: string }
          | undefined)
  if (cut && trashed && placement?.block_id === source.blockId && source.placementId !== null) {
    restoreBlock(ctx, source.blockId)
    movePlacement(ctx, source.placementId, parentId, key)
    receipt.restored.push({
      blockId: source.blockId,
      placementId: source.placementId,
      fromParentId: placement.parent_id,
      fromPosition: placement.position,
      toParentId: parentId,
      toPosition: key,
    })
    run.touched.push(source.blockId)
    return { placementId: source.placementId, blockId: source.blockId }
  }
  const detached = cut && !trashed && placement === undefined
  if ((detached || asClone) && !trashed) {
    // Pasted as a clone, it is one the way a mention's is: it stays a clone.
    const isReference = asClone || source.clone
    const placementId = place(ctx, source.blockId, { parentId, key, isReference }, run)
    if (placementId === null) return 'refused'
    receipt.placed.push({ placementId, blockId: source.blockId, parentId, position: key, isReference })
    run.touched.push(source.blockId)
    return { placementId, blockId: source.blockId }
  }
  return null
}

// --- where it lands --------------------------------------------------------------

function resolveSlot(ctx: Ctx, target: PasteTarget): Slot {
  const { db } = ctx
  let slot: Slot
  if (target.kind === 'end') {
    const last = statement(db, 'SELECT MAX(position) FROM placements WHERE parent_id = ?', { pluck: true }).get(target.parentId) as
      | string
      | null
    slot = { parentId: target.parentId, lower: last ?? null, upper: null, replace: null }
  } else {
    const p = statement(db, 'SELECT block_id, parent_id, position FROM placements WHERE id = ?').get(target.placementId) as
      | { block_id: string; parent_id: string | null; position: string }
      | undefined
    if (p === undefined || p.parent_id === null) throw AppError.notFound(target.placementId)
    const before = statement(db, 'SELECT MAX(position) FROM placements WHERE parent_id = ? AND position < ?', { pluck: true })
      .get(p.parent_id, p.position) as string | null
    const after = statement(db, 'SELECT MIN(position) FROM placements WHERE parent_id = ? AND position > ?', { pluck: true })
      .get(p.parent_id, p.position) as string | null
    if (target.kind === 'before') slot = { parentId: p.parent_id, lower: before, upper: p.position, replace: null }
    else {
      const replace = target.kind === 'replace' && isEmptyRow(db, p.block_id) ? p.block_id : null
      slot = { parentId: p.parent_id, lower: p.position, upper: after, replace }
    }
  }
  assertCanHoldRows(ctx, slot.parentId)
  // Rows pasted onto a tag go into its Template, after what is there (C2).
  const routed = routeUnderTag(ctx, slot.parentId, { id: null, kind: null })
  if (routed !== null && routed !== slot.parentId) {
    const last = statement(db, 'SELECT MAX(position) FROM placements WHERE parent_id = ?', { pluck: true }).get(routed) as string | null
    slot = { parentId: routed, lower: last ?? null, upper: null, replace: null }
  }
  return slot
}

/** Where rows can't be pasted: the app's own lists, the calendar above a day, a Fields container. */
function assertCanHoldRows(ctx: Ctx, parentId: string): void {
  const { db } = ctx
  assertNotIntoLibrary(null, parentId)
  if (CLOSED_PARENTS.has(parentId)) throw AppError.invalidInput('rows cannot be pasted here')
  const depth = calendarDepth(db, parentId)
  if (depth === 1 || depth === 2) throw AppError.invalidInput('rows cannot be pasted into a calendar year or month')
  const kind = statement(db, 'SELECT kind FROM blocks WHERE id = ?', { pluck: true }).get(parentId) as string | null | undefined
  if (kind === undefined) throw AppError.notFound(parentId)
  if (kind === FIELDS_KIND) throw AppError.invalidInput("rows cannot be pasted into a tag's Fields")
}

/** A row with no text, no children, no tags and one place: what a paste may take the place of. */
function isEmptyRow(db: Database, blockId: string): boolean {
  const row = statement(db,
      `SELECT b.content, b.kind,
              (SELECT COUNT(*) FROM placements c WHERE c.parent_id = b.id AND c.block_id NOT IN (SELECT block_id FROM trash)) AS kids,
              (SELECT COUNT(*) FROM placements p WHERE p.block_id = b.id) AS places,
              (SELECT COUNT(*) FROM block_tags t WHERE t.block_id = b.id AND t.implied = 0) AS tags
         FROM blocks b WHERE b.id = ?`,
    )
    .get(blockId) as { content: string; kind: string | null; kids: number; places: number; tags: number } | undefined
  if (row === undefined) return false
  return emptyRowText(row.content) && row.kind === null && row.kids === 0 && row.places === 1 && row.tags === 0
}

// --- small reads ---------------------------------------------------------------

function placementExists(db: Database, id: string): boolean {
  return statement(db, 'SELECT 1 FROM placements WHERE id = ?').get(id) !== undefined
}

/** Whether a paste's top-level row placed a node that was already there, for the receipt. */
function isPlacementOfExisting(node: FragmentNode, row: { blockId: string }, db: Database): boolean {
  const sole = node.block.id === null ? parsePlacementLine(node.block.content) : null
  return sole !== null && sole.uuid === row.blockId && blockExists(db, row.blockId)
}

/** Keep the headings' alignment for a row brought back whole: its subtree's placements are its own. */
function skipHeadings(node: FragmentNode, run: Run): void {
  for (const child of node.children) {
    run.headings.push(null)
    skipHeadings(child, run)
  }
}

function emptyReceipt(): PasteReceipt {
  return { created: [], placed: [], restored: [], replaced: null, tagBlocks: [] }
}

function mergeReceipt(into: PasteReceipt, from: PasteReceipt): void {
  into.created.push(...from.created)
  into.placed.push(...from.placed)
  into.restored.push(...from.restored)
  into.tagBlocks.push(...from.tagBlocks)
  into.replaced ??= from.replaced
  // Only a Duplicate merges receipts, and it places no node under a new
  // parent (one already under that parent is refused): nothing it makes fills.
  if (into.fill === undefined && from.fill !== undefined) into.fill = from.fill
}
