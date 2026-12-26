// A row's gesture as the window makes it (P4,
// docs/plans/p4-instant-row-move.md): the window lands it in the lists it
// shows at the key, from what it holds, and the main process applies the
// same edit to the index in one transaction (`apply_outline_edit`). The
// main process refuses the edit whole when a row it names isn't where the
// edit found it, or when a write would break an invariant, and the window
// puts its lists back.

import type { BlockKind, BlockWithPlacement, RemovedRow, TaskFieldSnapshot, TaskState, TaskStateChange } from './block.js'
import type { RowFacts } from './row-facts.js'
import type { SearchQuery } from './search.js'

/**
 * What a rename's relabel changed (docs/plans/clones-pills-links.md, item 7),
 * so undo puts back exactly that: the labels that followed the name, and the
 * other name the new main name took. Recomputing the relabel backwards would
 * also take a label the user wrote as the new name, and leave the other name
 * dropped.
 */
export interface RelabelReceipt {
  /** The renamed block. */
  blockId: string
  /** Its text the labels followed to: the step this receipt belongs to. */
  content: string
  /** Other blocks whose text a mention's label changed in: before and after. */
  texts: Array<{ id: string; before: string; after: string }>
  /** Property values whose label changed: before and after. */
  values: Array<{ id: string; before: string; after: string }>
  /** Trails whose question's end (`:FROM:` or `:TO:`) changed its label: before and after. */
  trails: Array<{ id: string; end: 'from' | 'to'; before: string; after: string }>
  /** The renamed block's other names column, when the rename dropped one. */
  names: { before: string | null; after: string | null } | null
  /**
   * The text the labels still read when the write took them from a typing
   * that had not ended (backlog #1854). Its undo makes them wait again from
   * this text, and follow the block's text once the edit ends.
   */
  typedFrom?: string
}

/** Where a placement stands: its parent (null for the roots) and its position there. */
export interface OutlineSlot {
  parentId: string | null
  position: string
}

/** A placement moved, from where the window found it to where it goes. */
export interface MoveOp {
  kind: 'move'
  placementId: string
  blockId: string
  from: OutlineSlot
  to: OutlineSlot
  /**
   * A gesture's move under a new parent (a Tab, a drop, a merge's rows, and
   * a redo of one): the row's empty fields switched on to fill from the row
   * above take the new parent's values (docs/plans/field-from-parent.md),
   * the values' ids made from this token, the move's own, so a redo writes
   * the same values again. The window makes it (`withFillTokens`).
   */
  fill?: string
  /** An undo's move back: the values the move with this token filled taken away first. */
  unfill?: string
}

/**
 * A move made the main process's way (`move_placement`): with `fill`, a
 * gesture's move, filling as `MoveOp.fill` does; with `unfill`, an undo's
 * move back, taking that fill away.
 */
export interface MoveFill {
  fill?: string
  unfill?: string
}

/**
 * A clone made a wrapper (the clone rule, docs/plans/library-home-clones.md,
 * D4): its placement points at a new block, `wrapperId`, whose text is one
 * link to the node, `content`, so rows Tabbed under it stay local. The
 * window makes the wrapper's id and its time, `at`.
 */
export interface ReifyOp {
  kind: 'reify'
  placementId: string
  canonicalId: string
  wrapperId: string
  content: string
  at: number
  /** Whether the place was a reference placement: its undo puts it back as it was. */
  wasReference: boolean
}

/**
 * A row made: its block and placement with the ids and the time the window
 * made, under `parentId` at `position`, holding `content`, a task when
 * `task` says so. The main process gives it the child tags of its parent's
 * tags, as `create_block` does.
 */
export interface CreateOp {
  kind: 'create'
  blockId: string
  placementId: string
  parentId: string | null
  position: string
  content: string
  at: number
  task: TaskState | null
  /** Its note, normalized as a note is kept (a pasted or duplicated row's). */
  note?: string
  /** A done task's `CLOSED:` time, a pasted or duplicated one's as it was; `at` when left out. */
  closedAt?: number
  /**
   * Where the row came from, as `:ORIGIN:` writes it (docs/plans/mcp-and-api.md,
   * F6): `pasted` for text pasted from outside Aleph, a copied row's own. Left
   * out for a row you make.
   */
  origin?: string
}

/**
 * Rows a Duplicate copies whole, made at the key (P4,
 * docs/plans/every-paste-at-the-key.md): the rows `sources` name, each
 * written as a Duplicate writes it (`duplicateText`) and made as a paste of
 * that text makes it (`paste-rows.ts`): its text, note, box, tags, fields,
 * dates, view and rows. Each row made takes the ids, parent and position
 * `made` gives it, in the order the rows are made (each row, then its
 * rows), and the time `at`. The main process refuses it whole where the
 * copy would make anything else: a node placed again, a tag made new.
 */
export interface CopyOp {
  kind: 'copy'
  sources: Array<{ blockId: string; placementId: string }>
  /** The parent the copies go under: the sources' own. */
  parentId: string
  made: Array<{ blockId: string; placementId: string; parentId: string; position: string }>
  at: number
}

/**
 * What a row made under a block takes from the child tags of the block's
 * tags (`:CHILDREN:`, `applyChildTags`), as the main process reads such a
 * row back: the tags, the box a tag gives, its fields, the rows its
 * Templates seed, and its places once the tags file it in the Library.
 * Read ahead when the caret settles (`made_under`: a row made under the
 * block and rolled back), so Enter, a paste and a Duplicate there make
 * their rows at the key, each with its own text, ids and time, dressed
 * with this (`madeRow`). Null from the read where the block gives its rows
 * no tag.
 */
export interface MadeUnder {
  tags: string[]
  /** The box its tags give it, or null. */
  task: TaskState | null
  placementCount: number
  propValueRefCount: number
  referenceCount: number
  isClone: boolean
  facts: Pick<RowFacts, 'places' | 'fields' | 'fills' | 'children' | 'tasks'>
  /** Whether such a row gives a row made under it a tag in turn. */
  givesTags: boolean
  /**
   * The blocks the read depends on besides the block's own fields (a field
   * filled from the row above): each tag its child tags extend, and their
   * Templates with their rows. A change set naming one in its lists, blocks
   * or fields makes the window read it again.
   */
  reads: string[]
}

/**
 * A row's origin a text write sets, and the one it held, which its undo puts
 * back (`OriginChange`): a paste fills an empty row, and the row is the paste's.
 */
export interface OriginChange {
  before: string | null
  after: string | null
}

/** A row's text written: Enter's head, a paste's first line. */
export interface TextOp {
  kind: 'text'
  blockId: string
  content: string
  /** The text it held: its undo writes it back. */
  before: string
  /** When the window wrote it: the row's time as edited. */
  at: number
  /**
   * The tags of each node a link the text gains points at, as the window
   * holds them (a merge takes the leaving row's): its tint, drawn at the key.
   */
  links?: Record<string, string[] | null>
  /**
   * The row's origin the write sets, exactly, in place of the mark your edit
   * leaves (`, edited`): a paste that fills an empty row.
   */
  origin?: OriginChange
  /**
   * The row's kind changes with its text, as one write (a formula: `=` typed
   * alone on an empty row makes it one, FX2). The main process refuses the
   * edit whole when the row's kind isn't `before`.
   */
  rowKind?: { before: BlockKind | null; after: BlockKind | null }
  /**
   * Undo's write: the labels the step's write changed go back from its
   * receipt (`restoreLabels`), so this one relabels none.
   */
  keepLabels?: true
}

/**
 * A row taken away: Backspace on an empty row, a merge's row. The main
 * process's delete (`deleteRendering`) trashes a node with no place, tag,
 * value or mention left, and the edit holds only when it does. The row goes
 * to the trash, or for good when it is empty (`trashBlock`).
 */
export interface TrashOp {
  kind: 'trash'
  blockId: string
  placementId: string
  parentId: string | null
  /**
   * The undo of the row's making: gone for good, its rows held for a redo,
   * where nothing else holds it (your answer of 2026-11-13; the main
   * process's `takeAwayMade`). The window takes it away as any trash op.
   */
  made?: boolean
}

/** A row's box added, ticked, unticked or taken off (O8), at `at`. */
export interface TaskOp {
  kind: 'task'
  blockId: string
  before: TaskState | null
  after: TaskState | null
  at: number
  /** An undo's: the fields a tag maps the box onto, as they were (T9), written back. */
  fields?: TaskFieldSnapshot[]
}

/**
 * A row back from the trash, at its place: an undo of its delete, a redo of
 * its making. The window shows the row it kept.
 */
export interface RestoreOp {
  kind: 'restore'
  blockId: string
  placementId: string
  parentId: string | null
  position: string
}

/** A row's note written (O6): a merge joins the leaving row's onto it. */
export interface NoteOp {
  kind: 'note'
  blockId: string
  note: string
  /** The note it held: its undo writes it back. */
  before: string
  at: number
}

/**
 * A wrapper left with no rows of its own back to a clone of its node
 * (`convertToClone`): a placement of the node, `newPlacementId`, made at
 * `at` in the wrapper's slot, and the wrapper gone for good, or to the trash
 * when it holds more than its link (`RemovedRow`). The window shows
 * the node's row as the main process read it ahead (`preview_outline_edit`).
 */
export interface UnwrapOp {
  kind: 'unwrap'
  placementId: string
  wrapperId: string
  canonicalId: string
  newPlacementId: string
  at: number
}

/**
 * A Template row a calendar node draws from no block, made its copy
 * (docs/plans/calendar-tags.md, part 3): the row `sourceId` of the Template
 * of the tag `nodeId`'s level gives it, written under `parentId` (the node,
 * or a copy under it) at `position`, with the ids the window drew it under
 * and the time `at`. A gesture that changes a drawn row carries one ahead of
 * its own ops, for the row and for each drawn row it stands on. The main
 * process refuses it where the node's level gives no such row, the node
 * keeps the row out, or a copy of it stands there already.
 */
export interface DrawnOp {
  kind: 'drawn'
  nodeId: string
  sourceId: string
  blockId: string
  placementId: string
  parentId: string
  position: string
  at: number
}

/**
 * A Template row a calendar node draws: the row `sourceId` as its copy would
 * read back, under ids of the read's own, which the window replaces with the
 * ids it keeps for the pair of node and row. Its parent is the node, a copy
 * under it, or another row of the same answer.
 */
export interface DrawnRow {
  sourceId: string
  row: BlockWithPlacement
  /**
   * A search row's query, the Template search's own (part 4): the window
   * runs it while the row is on screen (`execute_drawn_search`), and the
   * main process keeps no results for it.
   */
  query?: SearchQuery
}

/**
 * The rows a calendar node draws from no block (`get_drawn_template`,
 * docs/plans/calendar-tags.md, part 3): the rows of the Template of the tag
 * its level gives it that it holds no copy of and has not kept out, each
 * where the copying would put it. Null from the read for a node whose level
 * gives no tag, and for one that carries the tag as its own, whose copies
 * are written.
 */
export interface DrawnTemplate {
  nodeId: string
  rows: DrawnRow[]
  /**
   * What the answer was read from: a change set naming one of these blocks or
   * lists makes the window read it again.
   */
  reads: { blocks: string[]; lists: string[] }
}

export type OutlineOp = MoveOp | ReifyOp | CreateOp | TextOp | TrashOp | TaskOp | NoteOp | RestoreOp | UnwrapOp | CopyOp | DrawnOp

/**
 * What the main process answers an edit with: for each op, in order, what
 * its undo needs that only the main process knows (a tick's mapped fields,
 * T9; an unwrapped wrapper gone for good; what a text's labels changed,
 * backlog #1837), or null.
 */
export interface OutlineEditAnswer {
  receipts: Array<TaskStateChange | RemovedRow | RelabelReceipt | null>
}

/**
 * What a text op's labels changed, from its receipt in the answer (backlog
 * #1837): the list its undo step keeps, empty when they changed nothing, so
 * its undo writes the text back with the labels kept and puts back these.
 */
export function textOpLabels(receipt: OutlineEditAnswer['receipts'][number] | undefined): RelabelReceipt[] {
  return receipt !== null && receipt !== undefined && 'texts' in receipt ? [receipt] : []
}

/** One gesture's ops, applied in order and as one. */
export interface OutlineEdit {
  ops: OutlineOp[]
}
