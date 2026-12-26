// A row's gesture as an edit of the lists that show it (P4,
// docs/plans/p4-instant-row-move.md). The window computes each gesture's
// ops from the rows it holds and lands them at the key with
// `applyOutlineOps`; the main process applies the same ops to the index
// (`apply_outline_edit`), and reads the lists back equal to what the window
// made of them, which the main process's prediction test holds.
import type { Block, BlockWithPlacement, Placement, TaskState } from './types/block.js'
import { FIELDS_KIND, TEMPLATE_KIND } from './types/block.js'
import type { CopyOp, CreateOp, MadeUnder, MoveOp, NoteOp, OutlineEdit, OutlineOp, ReifyOp, RestoreOp, TaskOp, TextOp, TrashOp, UnwrapOp } from './types/outline-edit.js'
import { isNoView } from './types/view.js'
import { contentKind } from './content-kind.js'
import { splitsKind, splitContent, keptText, formulaMergeRefused, landedKind } from './outline-formula-rules.js'
import { LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID } from './constants/index.js'
import { present } from './present'
import { keyBetween, keysBetween, laidOut, moveOp } from './outline-keys.js'
import { copiedRow, copiesWhole } from './outline-copy.js'

/** A whole text that is one file link (`db/links.ts`): a file's row. */
const SOLE_FILE_LINK = /^\[\[file:([^\]]+)\]\[((?:[^\]]|\]\u200B)*)\]\]$/

/** A children list's key, as the window keeps it: the parent's id, or `null` for the roots. */
export function listKey(parentId: string | null): string {
  return parentId ?? 'null'
}

/**
 * Whether a row's own list takes an edit at the key: a plain block's, shown
 * in your order. A list a view sorts, groups or filters places its rows by
 * values a row's read doesn't bring, and a block of another kind (a search
 * node, a tag's Fields or Template, a code block) keeps rows of its own
 * kinds: the main process places them. Numbers alone place nothing.
 */
export function editableList(row: BlockWithPlacement): boolean {
  return (row.block.kind ?? null) === null && isNoView(row.block.view && { ...row.block.view, numbered: false })
}

/**
 * A gesture's edit, with the lists it read that the window may not show (a
 * closed row's, which opens with the row in it) and the rows it makes, by
 * placement, as the main process will read them back. The window lands the
 * edit on what it shows and on these.
 */
export interface KeyEdit {
  edit: OutlineEdit
  lists: Map<string, readonly BlockWithPlacement[]>
  rows?: Map<string, BlockWithPlacement>
  /** The lists under a row it takes away, by key, as the window holds them: what its undo shows again with the row (`removeEdit`). */
  under?: Map<string, readonly BlockWithPlacement[]>
}

/**
 * The nodes a text links to, once each and in their order as the links
 * table lists them (`textLinks`, `batchLinkFacts`): what follows `[[id:` up
 * to the first `]`.
 */
export function idLinks(text: string): string[] {
  const out = new Set<string>()
  let pos = 0
  for (;;) {
    const at = text.indexOf('[[id:', pos)
    if (at === -1) break
    const end = text.indexOf(']', at + 5)
    if (end === -1) break
    const target = text.slice(at + 5, end)
    if (target !== '') out.add(target)
    pos = end + 1
  }
  return [...out].sort()
}

/**
 * A row made at the key, as the main process reads it back (`childRows`,
 * `finishRows`, `attachRowFacts`): one rendering, no clone mark, no rows of
 * its own, its links tinted by `links` (each node it links to, with its
 * tags). Under a block whose tags give its rows a tag, dressed as `under`
 * read such a row back: its tags, their box, fields and Template's rows,
 * its places; its text, ids and time stay the op's.
 */
export function madeRow(op: CreateOp, links: Record<string, string[] | null>, under: MadeUnder | null = null): BlockWithPlacement {
  return {
    block: madeBlock(op, op.task ?? under?.task ?? null),
    placement: { id: op.placementId, blockId: op.blockId, parentId: op.parentId, position: op.position, createdAt: op.at, isReference: false },
    placementCount: under?.placementCount ?? 1,
    propValueRefCount: under?.propValueRefCount ?? 0,
    referenceCount: under?.referenceCount ?? 1,
    tags: under === null ? [] : [...under.tags],
    ancestors: [],
    isClone: under?.isClone ?? false,
    facts: madeFacts(op, links, under),
  }
}

/** The block of a row made by `op`, whose box is `task`. */
function madeBlock(op: CreateOp, task: TaskState | null): Block {
  return laidOut({
    id: op.blockId,
    content: op.content,
    type: contentKind(op.content, null),
    kind: null,
    createdAt: op.at,
    updatedAt: op.at,
    ...(op.note !== undefined && op.note !== '' ? { note: op.note } : {}),
    ...(task !== null ? { task } : {}),
    ...(task === 'done' ? { closedAt: op.closedAt ?? op.at } : {}),
  })
}

/** The facts of a row made by `op`, as `madeRow` dresses them. */
function madeFacts(op: CreateOp, links: Record<string, string[] | null>, under: MadeUnder | null): NonNullable<BlockWithPlacement['facts']> {
  return {
    places: under?.facts.places ?? 1,
    fields: under?.facts.fields ?? 'none',
    ...(under?.facts.fills === true ? { fills: true as const } : {}),
    children: under?.facts.children ?? 0,
    tasks: under === null ? { done: 0, total: 0 } : { ...under.facts.tasks },
    links,
    ...(op.origin !== undefined ? { origin: op.origin } : {}),
  }
}

/**
 * The tints of the nodes `content` links to, as the row `from` holds them,
 * those in `had` left out; null when a link's node is one it doesn't hold.
 */
function linkTints(content: string, from: BlockWithPlacement, had?: ReadonlySet<string>): Record<string, string[] | null> | null {
  const links: Record<string, string[] | null> = {}
  for (const id of idLinks(content)) {
    if (had?.has(id) === true) continue
    const tags = from.facts?.links[id]
    if (tags === undefined) return null
    links[id] = tags
  }
  return links
}

/** The clone `clone` made a wrapper: the op that does it. */
function reifyOf(clone: BlockWithPlacement, wrapper: WrapperMade): ReifyOp {
  return {
    kind: 'reify',
    placementId: clone.placement.id,
    canonicalId: clone.block.id,
    wrapperId: wrapper.id,
    content: wrapper.content,
    at: wrapper.at,
    wasReference: clone.placement.isReference ?? true,
  }
}

/**
 * Whether a row made by `op` under a block whose tags give its rows
 * `under` reads back as `madeRow` dresses it: not when the tags tick it
 * (a box ticked by a field the block lends, done at the main process's
 * time), nor when the row brings a box other than the one they give
 * (ticking it sets the fields a tag maps the box onto).
 */
export function takesUnder(op: CreateOp, under: MadeUnder | null): boolean {
  if (under === null) return true
  if (under.task === 'done') return false
  return op.task === null || op.task === under.task
}

/** Enter in a row (`OutlineItem`'s `handleEnter`), as `splitEdit` takes it. */
export interface Split {
  /** The row Enter is pressed in, as its list shows it. */
  row: BlockWithPlacement
  /** The list the row is in, in your order. */
  list: readonly BlockWithPlacement[]
  /** Its own rows, when they show: the new row goes first among them. */
  children: readonly BlockWithPlacement[] | null
  /** The text before the caret, and after it; a selection is in neither. */
  head: string
  tail: string
  /** The text the row held as the key came: its editor's, saved before the key's write. */
  before: string
  /**
   * Where the new row goes: `above` (Enter at the start, the row's text
   * staying, or cut to its tail when a selection from the start was cut
   * out), `after` it, or `first` among its own rows.
   */
  where: 'above' | 'after' | 'first'
  /** The new row's ids and time, made by the caller. */
  made: { blockId: string; placementId: string; at: number }
  /** A task's Enter makes a task (O8). */
  task: TaskState | null
  /** The positions the lists' views hide (`HiddenOf`). */
  hidden?: HiddenOf
  /**
   * What a row made under the block the new row goes under takes from its
   * tags (`MadeUnder`, read ahead); null or left out where it takes nothing.
   */
  under?: MadeUnder | null
}

/**
 * Enter, at the key: the row keeps its head and a new row takes its tail,
 * after it or first among its rows; at the row's start, an empty row above.
 * Null when the window can't make the edit itself: a list a view orders, a
 * row of another kind, or a link in the tail whose node's tags it doesn't
 * hold.
 */
export function splitEdit(s: Split): KeyEdit | null {
  const { row, list, where } = s
  if (row.view !== undefined || !splitsKind(row)) return null
  if (where === 'first' && (s.children === null || !editableList(row))) return null
  const at = list.findIndex((r) => r.placement.id === row.placement.id)
  if (at === -1) return null
  const position = splitPosition(s, at)
  if (position === null) return null
  const content = splitContent(s)
  const links = linkTints(content, row)
  if (links === null) return null
  const create: CreateOp = {
    kind: 'create',
    blockId: s.made.blockId,
    placementId: s.made.placementId,
    parentId: where === 'first' ? row.block.id : row.placement.parentId,
    position,
    content,
    at: s.made.at,
    task: s.task,
  }
  const under = s.under ?? null
  if (!takesUnder(create, under)) return null
  const ops: OutlineOp[] = []
  // The row keeps its head, or its tail above, which differs from what it held only when a selection from its start was cut out.
  const kept = keptText(s)
  if (kept !== s.before) ops.push({ kind: 'text', blockId: row.block.id, content: kept, before: s.before, at: s.made.at })
  ops.push(create)
  const lists = new Map<string, readonly BlockWithPlacement[]>()
  if (where === 'first') lists.set(listKey(row.block.id), s.children ?? [])
  return { edit: { ops }, lists, rows: new Map([[create.placementId, madeRow(create, links, under)]]) }
}

/** The key a split's new row takes, the row being at `at` in its list; null when none falls there. */
function splitPosition(s: Split, at: number): string | null {
  const { row, list, where } = s
  const own = s.hidden?.(listKey(row.placement.parentId))
  if (where === 'above') return keyBetween(list[at - 1]?.placement.position ?? null, row.placement.position, own)
  if (where === 'after') return keyBetween(row.placement.position, list[at + 1]?.placement.position ?? null, own)
  return keyBetween(null, s.children?.[0]?.placement.position ?? null, s.hidden?.(listKey(row.block.id)))
}

/**
 * Where a row stands among the rows that configure tags and fields (backlog,
 * Performance, filed 2026-10-26 from P4's Decide first 4): a tag's row on the
 * Tags page, a definition in Properties, a tag's Fields or Template, or a row
 * directly in one of them. Null for every other row, which the outline's
 * rules above take or leave to the main process.
 */
export type ConfigRow = 'tag' | 'definition' | 'slot' | 'in-fields' | 'in-template'

/** What the window knows of the rows above a row: the kind of its parent, and whether its parent and grandparent are live tags. */
export interface ConfigPlace {
  parentKind: string | null
  parentIsTag: boolean
  grandparentIsTag: boolean
}

export function configRowOf(row: { block: Pick<Block, 'kind'>; placement: Pick<Placement, 'parentId'> | null }, place: ConfigPlace): ConfigRow | null {
  const parent = row.placement?.parentId ?? null
  if (parent === null) return null
  if (parent === TAGS_BLOCK_ID) return 'tag'
  if (parent === PROPERTIES_BLOCK_ID) return 'definition'
  const kind = row.block.kind ?? null
  if (place.parentIsTag && (kind === FIELDS_KIND || kind === TEMPLATE_KIND)) return 'slot'
  if (place.grandparentIsTag && place.parentKind === FIELDS_KIND) return 'in-fields'
  if (place.grandparentIsTag && place.parentKind === TEMPLATE_KIND) return 'in-template'
  return null
}

/**
 * Tab (`indent`) or Shift+Tab (`outdent`) on a configuration row that the
 * main process always refuses (`movePlacement`): a definition keeps its place
 * in Properties (`leaveProperties`), a tag's Fields and Template stay on it,
 * and a row of either stays in it. The window rings at the key and sends
 * nothing.
 */
export function configMoveRefused(kind: ConfigRow, gesture: 'indent' | 'outdent'): boolean {
  if (kind === 'definition' || kind === 'slot') return true
  return gesture === 'outdent' && (kind === 'in-fields' || kind === 'in-template')
}

/**
 * Enter with the caret inside a tag's name on the Tags page, or a field's
 * name in Properties (backlog, Properties & tags, your answer of
 * 2026-11-20): the window rings at the key and sends nothing, and the main
 * process refuses the same edit (`applyOutlineEdit`). A split would rename
 * the row alone, its carriers keeping the old name, and make a second tag
 * or field of the tail. At the name's start or end Enter keeps making an
 * empty row above or below; a name is changed by typing in its row.
 */
export function configSplitRefused(kind: ConfigRow, head: string, tail: string): boolean {
  return (kind === 'tag' || kind === 'definition') && head !== '' && tail !== ''
}

/**
 * Enter on a configuration row, at the key: an empty row above it, or after
 * it with the caret at its end, on a tag's row in a Tags list in your order
 * and on a row of a tag's Fields. Null for the rest, which keeps the main
 * process's way: a text the key would write (a tag's or a field's name,
 * which every row carrying it reads, and which another's name refuses), a
 * first row under the row, a definition (the window marks one by a read), a
 * row of a tag's Template, and a list a view orders.
 */
export function configSplitEdit(kind: ConfigRow, s: Split): KeyEdit | null {
  if (kind !== 'tag' && kind !== 'in-fields') return null
  if (s.where === 'first') return null
  if (s.where === 'after' && (s.tail !== '' || s.head !== s.before)) return null
  if (s.where === 'above' && s.tail !== s.before) return null
  return splitEdit(s)
}

/**
 * Enter on a tag's Fields or Template, at the key: an empty first row inside
 * it (docs/plans/tag-page-config-only.md, 3), whose rows are `rows` (null
 * when the window hasn't read them). Null when they are unread, or the
 * container's list is one a view orders.
 */
export function slotEdit(
  container: BlockWithPlacement,
  rows: readonly BlockWithPlacement[] | null,
  made: { blockId: string; placementId: string; at: number },
  hidden?: HiddenOf,
): KeyEdit | null {
  const kind = container.block.kind ?? null
  if ((kind !== FIELDS_KIND && kind !== TEMPLATE_KIND) || !isNoView(container.block.view)) return null
  const own = rows ?? (container.facts?.children === 0 ? [] : null)
  if (own === null) return null
  const position = keyBetween(null, own[0]?.placement.position ?? null, hidden?.(listKey(container.block.id)))
  if (position === null) return null
  const op: CreateOp = { kind: 'create', blockId: made.blockId, placementId: made.placementId, parentId: container.block.id, position, content: '', at: made.at, task: null }
  return { edit: { ops: [op] }, lists: new Map([[listKey(container.block.id), own]]), rows: new Map([[op.placementId, madeRow(op, {})]]) }
}

/** The wrapper a clone becomes under a Tab, as the window makes it: its id, its text, its time. */
export interface WrapperMade {
  id: string
  content: string
  at: number
}

/**
 * Tab, at the key: the row goes last under `target`, the row shown above it,
 * whose own rows are `targetRows` (null when the window hasn't read them).
 * Under a clone the row stays local (the clone rule): the clone becomes
 * `wrapper` first and the row goes under it, alone. A clone whose node is
 * one link already is a wrapper as it is (`reifyPlacementToWrapper` hands
 * it back): `wrapper` is `'as-is'`, and the row goes under it.
 * Null when the window can't make the edit itself: a clone with no wrapper
 * made or in a list a view orders, a list it can't place a row in, or rows
 * it hasn't read.
 */
export function indentEdit(
  row: BlockWithPlacement,
  target: BlockWithPlacement,
  targetRows: readonly BlockWithPlacement[] | null,
  wrapper?: WrapperMade | 'as-is',
  hidden?: HiddenOf,
): KeyEdit | null {
  if (!editableList(target)) return null
  if (target.isClone === true && wrapper !== 'as-is') {
    // A wrapper takes a place in the view the clone held: the read gives it.
    if (wrapper === undefined || target.view !== undefined) return null
    const reify = reifyOf(target, wrapper)
    const into = { ...target, block: { ...target.block, id: wrapper.id } }
    const op = indentOp(row, into, [])
    return op === null ? null : { edit: { ops: [reify, op] }, lists: new Map() }
  }
  const rows = targetRows ?? (target.facts?.children === 0 ? [] : null)
  // A node holds one place under each parent: the main process refuses a
  // second, and rings.
  if (rows === null || rows.some((r) => r.block.id === row.block.id)) return null
  const op = indentOp(row, target, rows, hidden)
  return op === null ? null : { edit: { ops: [op] }, lists: new Map([[listKey(target.block.id), rows]]) }
}

/**
 * Shift+Enter, at the key: an empty row made first under `row`, whose own
 * rows are `rows` (null when the window hasn't read them). Under a clone the
 * row made stays local: the clone becomes `wrapper` first, and the row goes
 * under it, alone (the clone rule), as Tab's does.
 */
export function childEdit(
  row: BlockWithPlacement,
  rows: readonly BlockWithPlacement[] | null,
  made: { blockId: string; placementId: string; at: number },
  wrapper?: WrapperMade | 'as-is',
  hidden?: HiddenOf,
  /** What a row made under `row` takes from its tags (`MadeUnder`); a wrapper made here has none. */
  under: MadeUnder | null = null,
): KeyEdit | null {
  if (!editableList(row)) return null
  const create = (parentId: string, next: BlockWithPlacement | undefined): CreateOp | null => {
    const position = keyBetween(null, next?.placement.position ?? null, hidden?.(listKey(parentId)))
    return position === null
      ? null
      : { kind: 'create', blockId: made.blockId, placementId: made.placementId, parentId, position, content: '', at: made.at, task: null }
  }
  if (row.isClone === true && wrapper !== 'as-is') {
    if (wrapper === undefined || row.view !== undefined) return null
    const reify = reifyOf(row, wrapper)
    const op = create(wrapper.id, undefined)
    return op === null ? null : { edit: { ops: [reify, op] }, lists: new Map(), rows: new Map([[op.placementId, madeRow(op, {})]]) }
  }
  const own = rows ?? (row.facts?.children === 0 ? [] : null)
  if (own === null) return null
  const op = create(row.block.id, own[0])
  return op === null || !takesUnder(op, under)
    ? null
    : { edit: { ops: [op] }, lists: new Map([[listKey(row.block.id), own]]), rows: new Map([[op.placementId, madeRow(op, {}, under)]]) }
}

/** A paste of lines (`OutlineItem`'s `handleMultiLinePaste`), as `linesEdit` takes it. */
export interface PastedLines {
  /** The row pasted into, as its list shows it. */
  row: BlockWithPlacement
  /** The list the row is in, in your order. */
  list: readonly BlockWithPlacement[]
  /** The row's text as the paste leaves it: its head and the first line. */
  content: string
  /** The text the row held as the paste came: its editor's, saved before the paste's write. */
  before: string
  /** The rows the other lines make, in order, the last one holding the row's tail. */
  contents: readonly string[]
  /** Their ids, made by the caller, and the paste's time. */
  made: ReadonlyArray<{ blockId: string; placementId: string }>
  at: number
  /** The positions the lists' views hide (`HiddenOf`). */
  hidden?: HiddenOf
  /**
   * The lines are text from outside Aleph, and `tail` the row's text after
   * the caret: a row all of whose text the paste brought is marked `pasted`
   * (F6), the row pasted into when it was empty (`pastedOrigins`).
   */
  pasted?: { tail: string }
  /** What a row made under the row's parent takes from its tags (`MadeUnder`); null or left out where it takes nothing. */
  under?: MadeUnder | null
}

/**
 * Empty as a row's editor shows it: nothing but spaces and the editor's
 * zero-width marks. The one test of an empty row's text, the window's and the
 * main process's (`takeAwayEmpty`).
 */
export function emptyRowText(text: string): boolean {
  return text.replace(/[\u200b\ufeff]/gu, '').trim() === ''
}

/**
 * Which rows of a paste of lines the paste alone wrote (F6): the row pasted
 * into when it held nothing, and each row made, the last unless the row's
 * tail went into it.
 */
export function pastedOrigins(before: string, tail: string, made: number): { row: boolean; made: boolean[] } {
  return { row: emptyRowText(before), made: Array.from({ length: made }, (_, i) => i < made - 1 || emptyRowText(tail)) }
}

/**
 * A paste of lines, at the key: the row takes its head and the first line,
 * and each other line becomes a row after it, in order, the last holding the
 * tail. Null when the window can't make the edit itself: a list a view
 * orders, a row of another kind, or a pasted link to a node whose tags it
 * doesn't hold, in a new row or the row's own text.
 */
export function linesEdit(p: PastedLines): KeyEdit | null {
  const { row, list } = p
  if (row.view !== undefined || (row.block.kind ?? null) !== null || p.made.length !== p.contents.length) return null
  const at = list.findIndex((r) => r.placement.id === row.placement.id)
  if (at === -1) return null
  // A link the row's own text gains points at a node whose tags it doesn't hold.
  const had = new Set(idLinks(p.before))
  if (idLinks(p.content).some((id) => !had.has(id) && row.facts?.links[id] === undefined)) return null
  const marks = p.pasted !== undefined ? pastedOrigins(p.before, p.pasted.tail, p.contents.length) : null
  const origin = marks?.row === true ? { origin: { before: row.facts?.origin ?? null, after: 'pasted' } } : {}
  const ops: OutlineOp[] = []
  if (p.content !== p.before) ops.push({ kind: 'text', blockId: row.block.id, content: p.content, before: p.before, at: p.at, ...origin })
  const made = pastedRows(p, list[at + 1]?.placement.position ?? null, marks)
  if (made === null) return null
  ops.push(...made.ops)
  return { edit: { ops }, lists: new Map(), rows: made.rows }
}

/** The rows a paste of lines makes after the row, in order, between its position and `upper`; null when no key falls or a link's node is unknown. */
function pastedRows(p: PastedLines, upper: string | null, marks: ReturnType<typeof pastedOrigins> | null): { ops: CreateOp[]; rows: Map<string, BlockWithPlacement> } | null {
  const { row } = p
  let lower = row.placement.position
  const ops: CreateOp[] = []
  const rows = new Map<string, BlockWithPlacement>()
  const hidden = p.hidden?.(listKey(row.placement.parentId))
  for (let i = 0; i < p.contents.length; i++) {
    const position = keyBetween(lower, upper, hidden)
    if (position === null) return null
    lower = position
    const content = present(p.contents[i])
    const links = linkTints(content, row)
    if (links === null) return null
    const { blockId, placementId } = present(p.made[i])
    const create: CreateOp = {
      kind: 'create',
      blockId,
      placementId,
      parentId: row.placement.parentId,
      position,
      content,
      at: p.at,
      task: null,
      ...(marks?.made[i] === true ? { origin: 'pasted' } : {}),
    }
    if (!takesUnder(create, p.under ?? null)) return null
    ops.push(create)
    rows.set(placementId, madeRow(create, links, p.under ?? null))
  }
  return { ops, rows }
}

/**
 * A row a paste of whole rows or a Duplicate makes (docs/plans/rows-on-the-clipboard.md),
 * as the window builds it from the clipboard or from the rows it holds: its
 * text, note and box, the tags of the nodes its links point at, and its rows.
 */
export interface PastedNode {
  content: string
  /** Normalized as a note is kept; empty for none. */
  note: string
  task: TaskState | null
  /** A done task's `CLOSED:` time, as it was. */
  closedAt: number | null
  /** The tags of each node its text links to: its links' tints. */
  links: Record<string, string[] | null>
  children: PastedNode[]
  /** Where it came from (F6): `pasted` for text from outside Aleph, a copied row's own. */
  origin?: string
}

/** Where a paste of rows lands: the gap between two positions under a parent, and an empty row it takes the place of. */
export interface PasteSlot {
  parentId: string
  lower: string | null
  upper: string | null
  /** The empty row a paste onto it replaces, to the trash. */
  replace: BlockWithPlacement | null
  /** The positions the parent's view hides (`HiddenOf`), which the rows' keys keep clear of. */
  hidden?: readonly string[]
  /**
   * What a row made under the parent takes from its tags (`MadeUnder`):
   * the rows at the top take it, the rows under them nothing.
   */
  under?: MadeUnder | null
}

/**
 * A paste of whole rows or a Duplicate, at the key: each node a row in
 * `slot`, in order, its rows under it, every row made with the ids `ids`
 * hands out, in the order the rows are made (each row, then its rows). The
 * rows made at the top come back in order (`top`). Null when no key falls
 * in the gap, or under a parent whose tags give its rows a tag (`slot.under`)
 * a row at the top brings rows of its own while the tag gives it rows or a
 * tag for them, or a box the tag doesn't.
 */
export function rowsEdit(
  slot: PasteSlot,
  nodes: readonly PastedNode[],
  ids: () => { blockId: string; placementId: string },
  at: number,
): (KeyEdit & { top: Array<{ blockId: string; placementId: string }> }) | null {
  if (nodes.length === 0) return null
  const ops: OutlineOp[] = []
  const lists = new Map<string, readonly BlockWithPlacement[]>()
  const rows = new Map<string, BlockWithPlacement>()
  if (slot.replace !== null) {
    const r = slot.replace
    ops.push({ kind: 'trash', blockId: r.block.id, placementId: r.placement.id, parentId: r.placement.parentId })
  }
  const keys = keysBetween(slot.lower, slot.upper, nodes.length, slot.hidden)
  if (keys === null) return null
  const under = slot.under ?? null
  // A tag's Template seeds its rows among a copy's own, and a tag that gives
  // its rows a tag in turn reaches the copy's rows: the main process's.
  if (under !== null && nodes.some((n) => n.children.length > 0) && (under.facts.children > 0 || under.givesTags)) return null
  const make = (node: PastedNode, parentId: string, position: string): { blockId: string; placementId: string } | null => {
    const made = ids()
    const create: CreateOp = {
      kind: 'create',
      blockId: made.blockId,
      placementId: made.placementId,
      parentId,
      position,
      content: node.content,
      at,
      task: node.task,
      ...(node.note !== '' ? { note: node.note } : {}),
      ...(node.task === 'done' && node.closedAt !== null ? { closedAt: node.closedAt } : {}),
      ...(node.origin !== undefined ? { origin: node.origin } : {}),
    }
    // The rows at the top take what their parent's tags give.
    const dressed = parentId === slot.parentId ? under : null
    if (!takesUnder(create, dressed)) return null
    ops.push(create)
    rows.set(create.placementId, madeRow(create, node.links, dressed))
    if (node.children.length > 0) {
      lists.set(listKey(made.blockId), [])
      const under = keysBetween(null, null, node.children.length)
      if (under === null) return null
      for (let i = 0; i < node.children.length; i++) if (make(present(node.children[i]), made.blockId, present(under[i])) === null) return null
    }
    return made
  }
  const top: Array<{ blockId: string; placementId: string }> = []
  for (let i = 0; i < nodes.length; i++) {
    const made = make(present(nodes[i]), slot.parentId, present(keys[i]))
    if (made === null) return null
    top.push(made)
  }
  return { edit: { ops }, lists, rows, top }
}

/**
 * A row's text, box and tags as a load of the heading the writer writes for
 * them reads them back (`@aleph/org`'s `headingAsLoaded`): the copy's text
 * is the source's as its heading holds it.
 */
export type HeadingAsLoaded = (content: string, task: TaskState | null, tags: readonly string[]) => { content: string; task: TaskState | null; tags: string[] }

/**
 * A Duplicate at the key of rows a plain copy leaves (docs/plans/every-paste-at-the-key.md):
 * each of `sources`, one run of siblings in your order, copied whole into
 * `slot`, after them, with its rows, as the main process's Duplicate makes
 * them (`CopyOp`). Every row made takes the ids `ids` hands out, in the
 * order made (each row, then its rows), and its text as its heading holds
 * it (`asLoaded`). A row keeps its box as it has it, none where its box was
 * taken off, as the main process's copy keeps it (your answer of
 * 2026-11-23). Null where a row isn't one `copiesWhole` takes, where
 * its heading reads back with another box or other tags, where its rows aren't all `held`, where the slot
 * replaces a row or its parent's tags give a row made there a tag, or where
 * no key falls in the gap.
 */
export function copyEdit(
  slot: PasteSlot,
  sources: readonly BlockWithPlacement[],
  held: (blockId: string) => readonly BlockWithPlacement[] | undefined,
  ids: () => { blockId: string; placementId: string },
  at: number,
  asLoaded: HeadingAsLoaded,
): (KeyEdit & { top: Array<{ blockId: string; placementId: string }> }) | null {
  if (sources.length === 0 || slot.replace !== null || (slot.under ?? null) !== null) return null
  const keys = keysBetween(slot.lower, slot.upper, sources.length, slot.hidden)
  if (keys === null) return null
  const made: CopyOp['made'] = []
  const lists = new Map<string, readonly BlockWithPlacement[]>()
  const rows = new Map<string, BlockWithPlacement>()
  const copy = (row: BlockWithPlacement, parentId: string, position: string, top: boolean): { blockId: string; placementId: string } | null => {
    if (!copiesWhole(row, top)) return null
    // A text its heading can't hold as it is reads back otherwise; one that
    // reads back as a box or a tag it doesn't carry is the main process's.
    const tags = row.tags ?? []
    const loaded = asLoaded(row.block.content, row.block.task ?? null, tags)
    if (loaded.task !== (row.block.task ?? null) || [...loaded.tags].sort().join(':') !== [...tags].sort().join(':')) return null
    const id = ids()
    made.push({ ...id, parentId, position })
    rows.set(id.placementId, copiedRow(row, loaded.content, { made: id, parentId, position, at }))
    const count = present(row.facts).children
    if (count === 0) return id
    const own = held(row.block.id)
    if (own?.length !== count) return null
    lists.set(listKey(id.blockId), [])
    const under = keysBetween(null, null, own.length)
    if (under === null) return null
    for (let i = 0; i < own.length; i++) if (copy(present(own[i]), id.blockId, present(under[i]), false) === null) return null
    return id
  }
  const top: Array<{ blockId: string; placementId: string }> = []
  for (let i = 0; i < sources.length; i++) {
    const id = copy(present(sources[i]), slot.parentId, present(keys[i]), true)
    if (id === null) return null
    top.push(id)
  }
  const op: CopyOp = { kind: 'copy', sources: sources.map((r) => ({ blockId: r.block.id, placementId: r.placement.id })), parentId: slot.parentId, made, at }
  return { edit: { ops: [op] }, lists, rows, top }
}

/**
 * Where Cmd+Shift+↑/↓ puts a row: past the row drawn above or below it, its
 * `target`, between `low` and `high`, its neighbours there in `list`, the
 * parent's rows as the file holds them. `drawn` is the rows drawn beside it,
 * in order, when some of the list's rows are drawn elsewhere or hidden (a
 * field's search under its Values setting, `lib/definition-rows.ts`): the
 * move steps over those, so every press moves the row one drawn place, and
 * the row lands right before or after its target in the file. Null at the
 * drawn list's end.
 */
export function swapNeighbours(
  row: BlockWithPlacement,
  list: readonly BlockWithPlacement[],
  dir: 'up' | 'down',
  drawn: readonly BlockWithPlacement[] = list,
): { target: BlockWithPlacement; low: BlockWithPlacement | undefined; high: BlockWithPlacement | undefined } | null {
  const at = drawn.findIndex((r) => r.placement.id === row.placement.id)
  if (at === -1) return null
  const target = drawn[dir === 'up' ? at - 1 : at + 1]
  if (target === undefined) return null
  const t = list.findIndex((r) => r.placement.id === target.placement.id)
  if (t === -1) return null
  return dir === 'up' ? { target, low: list[t - 1], high: target } : { target, low: target, high: list[t + 1] }
}

/**
 * Cmd+Shift+↑/↓, at the key: the row swaps with the one drawn above or below
 * it, in its list, in your order (`swapNeighbours`). Null at the list's end,
 * in a list a view orders, in the Library, which keeps its pages in the
 * order they were made (EA12), or with no key between its new neighbours.
 */
export function swapEdit(
  row: BlockWithPlacement,
  list: readonly BlockWithPlacement[],
  dir: 'up' | 'down',
  hidden?: HiddenOf,
  drawn?: readonly BlockWithPlacement[],
): KeyEdit | null {
  if (row.view !== undefined || row.placement.parentId === LIBRARY_BLOCK_ID) return null
  if (!list.some((r) => r.placement.id === row.placement.id)) return null
  const swap = swapNeighbours(row, list, dir, drawn)
  if (swap === null) return null
  const position = keyBetween(swap.low?.placement.position ?? null, swap.high?.placement.position ?? null, hidden?.(listKey(row.placement.parentId)))
  return position === null ? null : { edit: { ops: [moveOp(row, { parentId: row.placement.parentId, position })] }, lists: new Map() }
}

/** A merge (`OutlineItem`'s `handleMergeWithPrev` and `handleMergeWithNext`), as `mergeEdit` takes it. */
export interface Merge {
  /** The row that stays, taking the other's text, note and rows. */
  into: BlockWithPlacement
  /** The row that goes to the trash. */
  away: BlockWithPlacement
  /** The staying row's text after, the two joined (the editor shows it already), and before. */
  content: string
  before: string
  /** The staying row's note after, the two joined and normalized; null when the leaving row has none. */
  note: string | null
  /** The leaving row's own rows, which go last under the staying row. */
  awayRows: readonly BlockWithPlacement[]
  /** The staying row's own rows, null when the window hasn't read them. */
  intoRows: readonly BlockWithPlacement[] | null
  at: number
  /** A wrapper the leaving row leaves empty, back to a clone of its node, read ahead. */
  unwrap?: UnwrapAhead
  /** The positions the lists' views hide (`HiddenOf`). */
  hidden?: HiddenOf
}

/**
 * A merge, at the key: the staying row takes the leaving row's text, note
 * and rows, which go last under it, and the leaving row goes to the trash,
 * for good when it is empty. `'refused'` when a row the leaving row holds is placed under the staying
 * row already: a node holds one place under each parent, and the merge
 * rings, changing nothing.
 * Null when the leaving row is held elsewhere (another place, a reference, a
 * tag, a field), which a merge refuses, when either row is of another kind
 * or in a list a view orders (the joined text may move the row there), when
 * the leaving row is a file's (its clippings may hold it) or its view hides
 * done tasks among its rows, or when the rows the leaving row's go after are
 * unread or ordered by a view.
 */
export function mergeEdit(m: Merge): KeyEdit | 'refused' | null {
  const { into, away } = m
  if (mergeRefused(m)) return formulaMergeRefused(m, m.content === m.before) ? 'refused' : null
  const ops: OutlineOp[] = []
  if (m.content !== m.before) {
    const text = mergeTextOp(m)
    if (text === null) return null
    ops.push(text)
  }
  const intoNote = into.block.note ?? ''
  if (m.note !== null && m.note !== intoNote) ops.push({ kind: 'note', blockId: into.block.id, note: m.note, before: intoNote, at: m.at })
  if (m.awayRows.length > 0) {
    const moves = mergeRowOps(m)
    if (moves === null || moves === 'refused') return moves
    ops.push(...moves)
  }
  ops.push({ kind: 'trash', blockId: away.block.id, placementId: away.placement.id, parentId: away.placement.parentId })
  const lists = new Map<string, readonly BlockWithPlacement[]>([[listKey(away.block.id), m.awayRows]])
  if (m.intoRows !== null) lists.set(listKey(into.block.id), m.intoRows)
  const made: KeyEdit = { edit: { ops }, lists }
  return m.unwrap === undefined ? made : withUnwrap(made, m.unwrap)
}

/** Whether a merge is the main process's: the leaving row held elsewhere, a row of another kind or ordered by a view, a file's row, or a link to itself. */
function mergeRefused(m: Merge): boolean {
  const { into, away } = m
  const held =
    away.placementCount + (away.propValueRefCount ?? 0) > 1 || away.referenceCount > 1 || (away.tags?.length ?? 0) > 0 || away.facts?.fields !== 'none'
  if (held || (into.block.kind ?? null) !== null || (away.block.kind ?? null) !== null || away.view !== undefined || into.view !== undefined) return true
  // A file's row may hold its clippings' place (the main process keeps it
  // for them), and a view hiding done tasks hides rows from the window.
  if (away.block.view?.hideDone === true || SOLE_FILE_LINK.test(away.block.content.trim())) return true
  // A row can't link to itself: its write keeps the link's label alone.
  return idLinks(m.content).includes(into.block.id)
}

/** The staying row's text written, a link the joined text gains tinted as the leaving row had it; null when its node's tags aren't held. */
function mergeTextOp(m: Merge): TextOp | null {
  const links = linkTints(m.content, m.away, new Set(idLinks(m.before)))
  if (links === null) return null
  return { kind: 'text', blockId: m.into.block.id, content: m.content, before: m.before, at: m.at, ...(Object.keys(links).length > 0 ? { links } : {}) }
}

/** The moves of the leaving row's rows to the end of the staying row's; `'refused'` when one is placed there already, null when the window can't make them. */
function mergeRowOps(m: Merge): MoveOp[] | 'refused' | null {
  const { into, away } = m
  if (m.intoRows === null || !editableList(into)) return null
  const staying = m.intoRows.filter((r) => r.placement.id !== away.placement.id)
  if (m.awayRows.some((r) => staying.some((s) => s.block.id === r.block.id))) return 'refused'
  let last = staying[staying.length - 1]?.placement.position ?? null
  const hidden = m.hidden?.(listKey(into.block.id))
  const moves: MoveOp[] = []
  for (const row of m.awayRows) {
    const position = keyBetween(last, null, hidden)
    if (position === null) return null
    moves.push(moveOp(row, { parentId: into.block.id, position }))
    last = position
  }
  return moves
}

/**
 * A tick at the key (O8): the row's box from `before` to `after`. Null for a
 * task a tick moves on (it repeats: its dates move and its box stays open),
 * a row whose facts the window doesn't hold, a row of another kind, or a row
 * in a list a view orders, where a tick may move it (by the time it was
 * edited, or a field the tick sets).
 */
export function tickEdit(row: BlockWithPlacement, after: TaskState | null, at: number): KeyEdit | null {
  const before = row.block.task ?? null
  if (before === after || (row.block.kind ?? null) !== null || row.facts === undefined || row.view !== undefined) return null
  if (before === 'todo' && after === 'done' && row.facts.repeats === true) return null
  return { edit: { ops: [{ kind: 'task', blockId: row.block.id, before, after, at }] }, lists: new Map() }
}

/**
 * A selection's Tab, at the key (O3): each top-most selected row, in the
 * order shown, goes last under the nearest unselected row above it, as a
 * row's Tab does, the lists kept in step as the rows move. `held` reads the
 * lists the window holds. Null when one row can't go at the key: a clone
 * above (its wrapper is the main process's here), a list it can't place a
 * row in, rows it hasn't read, or a row a view orders.
 */
export function indentRunsEdit(
  rows: readonly BlockWithPlacement[],
  selected: ReadonlySet<string>,
  held: (key: string) => readonly BlockWithPlacement[] | undefined,
  hidden?: HiddenOf,
): (KeyEdit & { open: string[] }) | null {
  const run = { ...runState(held), lists: new Map<string, readonly BlockWithPlacement[]>(), open: [] as string[] }
  for (const row of rows) if (!indentRunStep(row, selected, hidden, run)) return null
  return run.ops.length === 0 ? null : { edit: { ops: run.ops }, lists: run.lists, open: run.open }
}

/** What a selection's Tab or Shift+Tab holds between two rows: the lists the moves so far changed, read before the key's, and the ops. */
interface RunState {
  work: Map<string, readonly BlockWithPlacement[]>
  read: (key: string) => readonly BlockWithPlacement[] | undefined
  ops: OutlineOp[]
}

function runState(held: (key: string) => readonly BlockWithPlacement[] | undefined): RunState {
  const work = new Map<string, readonly BlockWithPlacement[]>()
  return { work, read: (key) => work.get(key) ?? held(key), ops: [] }
}

/** One row of a selection's Tab; false when it can't go at the key. */
function indentRunStep(
  row: BlockWithPlacement,
  selected: ReadonlySet<string>,
  hidden: HiddenOf | undefined,
  run: RunState & { lists: Map<string, readonly BlockWithPlacement[]>; open: string[] },
): boolean {
  const parentKey = listKey(row.placement.parentId)
  if (row.placement.parentId === LIBRARY_BLOCK_ID) return true
  const siblings = run.read(parentKey)
  if (siblings === undefined) return false
  const at = siblings.findIndex((r) => r.placement.id === row.placement.id)
  if (at <= 0) return true
  let t = at - 1
  while (t >= 0 && selected.has(present(siblings[t]).placement.id)) t--
  if (t < 0) return true
  const target = present(siblings[t])
  const current = present(siblings[at])
  if (target.isClone === true || !editableList(target)) return false
  const targetKey = listKey(target.block.id)
  let kids = run.read(targetKey)
  if (kids === undefined) {
    if (target.facts?.children !== 0) return false
    kids = []
    run.lists.set(targetKey, kids)
  }
  if (kids.some((r) => r.block.id === current.block.id)) return false
  const op = indentOp(current, target, kids, hidden)
  if (op === null) return false
  run.ops.push(op)
  run.open.push(target.placement.id)
  for (const [key, next] of applyOutlineOps(new Map([[parentKey, siblings], [targetKey, kids]]), [op])) run.work.set(key, next)
  return true
}

/**
 * A selection's Shift+Tab, at the key (O3): each top-most selected row goes
 * right after its parent, in the grandparent's list, the rows of one parent
 * keeping their order. `parentOf` names a row's parent's row, as shown;
 * `wrappers`, the parents that are one link with rows of their own: a run
 * that leaves one empty goes the main process's way, which collapses it to
 * a clone of its node.
 */
export function outdentRunsEdit(
  rows: readonly BlockWithPlacement[],
  parentOf: (row: BlockWithPlacement) => BlockWithPlacement | undefined,
  held: (key: string) => readonly BlockWithPlacement[] | undefined,
  wrappers: ReadonlySet<string>,
  hidden?: HiddenOf,
): KeyEdit | null {
  const run = { ...runState(held), landed: new Map<string, string>() }
  for (const row of rows) if (!outdentRunStep(row, parentOf(row), hidden, run)) return null
  for (const id of wrappers) if ((run.read(listKey(id)) ?? [null]).length === 0) return null
  return run.ops.length === 0 ? null : { edit: { ops: run.ops }, lists: new Map() }
}

/** One row of a selection's Shift+Tab, `parent` its parent's row as shown; false when it can't go at the key. */
function outdentRunStep(row: BlockWithPlacement, parent: BlockWithPlacement | undefined, hidden: HiddenOf | undefined, run: RunState & { landed: Map<string, string> }): boolean {
  if (parent === undefined || parent.placement.parentId === null || parent.placement.parentId === LIBRARY_BLOCK_ID) return true
  const parentKey = listKey(row.placement.parentId)
  const outerKey = listKey(parent.placement.parentId)
  const own = run.read(parentKey)?.find((r) => r.placement.id === row.placement.id)
  const outer = run.read(outerKey)
  if (own === undefined || outer === undefined || parent.view !== undefined) return false
  if (outer.some((r) => r.block.id === own.block.id)) return false
  const after = run.landed.get(parentKey) ?? outer.find((r) => r.placement.id === parent.placement.id)?.placement.position
  if (after === undefined) return false
  const next = outer.find((r) => r.placement.position > after)
  const position = keyBetween(after, next?.placement.position ?? null, hidden?.(outerKey))
  if (position === null) return false
  const op = moveOp(own, { parentId: parent.placement.parentId, position })
  run.ops.push(op)
  run.landed.set(parentKey, position)
  for (const [key, list] of applyOutlineOps(new Map([[parentKey, present(run.read(parentKey))], [outerKey, outer]]), [op])) run.work.set(key, list)
  return true
}

/**
 * A drop, at the key: the dragged rows, in order, under `parentId` before the
 * row `insertBefore` (at the end when null), as `useOutlinerDnD`'s
 * `movePlacements` places them. Dropped under a clone, `parentRow`, the rows
 * stay local: the clone becomes `wrapper` first, and they go under it.
 * `targetRows` is the parent's list (null when unread). Null when the drop
 * can't go at the key: a list a view orders, a parent of another kind, the
 * Library, which orders its own pages (EA12), rows unread, or a node placed
 * twice under one parent. Nor when a row leaves the Library: whether the node
 * keeps its entry there (a tag, other places) is the main process's to say
 * as it files it, so the move goes its way, as Move to… does (2026-11-23).
 */
export function dropEdit(
  rows: readonly BlockWithPlacement[],
  parentId: string,
  parentRow: BlockWithPlacement | null,
  targetRows: readonly BlockWithPlacement[] | null,
  insertBefore: string | null,
  wrapper?: WrapperMade | 'as-is',
  hidden?: HiddenOf,
): KeyEdit | null {
  if (parentId === LIBRARY_BLOCK_ID || rows.some((r) => r.placement.parentId === LIBRARY_BLOCK_ID)) return null
  if (rows.some((r) => r.view !== undefined) || (parentRow !== null && !editableList(parentRow))) return null
  const ops: OutlineOp[] = []
  let into = parentId
  let list = targetRows
  let before = insertBefore
  if (parentRow?.isClone === true && wrapper !== 'as-is') {
    if (wrapper === undefined || parentRow.view !== undefined) return null
    ops.push(reifyOf(parentRow, wrapper))
    into = wrapper.id
    list = []
    before = null
  }
  list = list ?? (parentRow?.facts?.children === 0 ? [] : null)
  if (list === null) return null
  const moves = dropMoves(rows, list, before, into, hidden)
  if (moves === null) return null
  ops.push(...moves)
  const lists = new Map<string, readonly BlockWithPlacement[]>()
  if (ops[0]?.kind !== 'reify') lists.set(listKey(parentId), list)
  return { edit: { ops }, lists }
}

/** The moves of a drop's `rows` into the list `list` of `into`, before the row placed `before` (the end when null); null when a node is placed twice or no key falls. */
function dropMoves(rows: readonly BlockWithPlacement[], list: readonly BlockWithPlacement[], before: string | null, into: string, hidden?: HiddenOf): MoveOp[] | null {
  const dragged = new Set(rows.map((r) => r.placement.id))
  const staying = list.filter((r) => !dragged.has(r.placement.id))
  if (rows.some((r) => staying.some((s) => s.block.id === r.block.id))) return null
  const at = before === null ? staying.length : staying.findIndex((r) => r.placement.id === before)
  const end = at === -1 ? staying.length : at
  const next = staying[end]?.placement.position ?? null
  let low = staying[end - 1]?.placement.position ?? null
  const clear = hidden?.(listKey(into))
  const moves: MoveOp[] = []
  for (const row of rows) {
    const position = keyBetween(low, next, clear)
    if (position === null) return null
    moves.push(moveOp(row, { parentId: into, position }))
    low = position
  }
  return moves
}

/**
 * A wrapper's node as the main process read it ahead: the op that turns the
 * wrapper back into a clone of it, and the node's row that op makes.
 */
export interface UnwrapAhead {
  op: UnwrapOp
  row: BlockWithPlacement
}

/** `made` with a wrapper the edit leaves empty turned back into a clone of its node, read ahead. */
export function withUnwrap(made: KeyEdit, ahead: UnwrapAhead): KeyEdit {
  return {
    ...made,
    edit: { ops: [...made.edit.ops, ahead.op] },
    rows: new Map([...(made.rows ?? []), [ahead.op.newPlacementId, ahead.row]]),
  }
}

/**
 * Shift+Tab, at the key: the row goes right after its parent's row,
 * `parentRow`, in the grandparent's list, `grandparentRows`. A wrapper the
 * row leaves empty (`emptiesWrapper`) becomes a clone of its node, `unwrap`,
 * read ahead. Null when the window can't make the edit itself: an emptied
 * wrapper's node unread, a list a view orders, or a grandparent's list that
 * doesn't show the parent's row.
 */
export function outdentEdit(
  row: BlockWithPlacement,
  parentRow: BlockWithPlacement,
  grandparentRows: readonly BlockWithPlacement[],
  emptiesWrapper: boolean,
  unwrap?: UnwrapAhead,
  hidden?: HiddenOf,
): KeyEdit | null {
  if ((emptiesWrapper && unwrap === undefined) || parentRow.view !== undefined) return null
  if (grandparentRows.some((r) => r.block.id === row.block.id)) return null
  const op = outdentOp(row, parentRow, grandparentRows, hidden)
  if (op === null) return null
  const made: KeyEdit = { edit: { ops: [op] }, lists: new Map([[listKey(parentRow.placement.parentId), grandparentRows]]) }
  return emptiesWrapper ? withUnwrap(made, present(unwrap)) : made
}

/**
 * Tab: the row goes last under `target`, the row shown above it, whose own
 * rows are `targetRows`.
 */
export function indentOp(
  row: BlockWithPlacement,
  target: BlockWithPlacement,
  targetRows: readonly BlockWithPlacement[],
  hidden?: HiddenOf,
): MoveOp | null {
  const last = targetRows[targetRows.length - 1]
  const position = keyBetween(last?.placement.position ?? null, null, hidden?.(listKey(target.block.id)))
  return position === null ? null : moveOp(row, { parentId: target.block.id, position })
}

/**
 * The positions each list's view hides, by the list's key (`listKey`): its
 * done tasks, when its view hides them, which the window holds beside its
 * rows (DataVersion's `hiddenIn`). A row made or moved into a list keeps its
 * key clear of them.
 */
export type HiddenOf = (key: string) => readonly string[] | undefined

/**
 * Shift+Tab: the row goes right after its parent's row, `parentRow`, in the
 * grandparent's list, `grandparentRows`. Null when that list doesn't hold
 * the parent's row, or no key falls between it and the next.
 */
export function outdentOp(
  row: BlockWithPlacement,
  parentRow: BlockWithPlacement,
  grandparentRows: readonly BlockWithPlacement[],
  hidden?: HiddenOf,
): MoveOp | null {
  const at = grandparentRows.findIndex((r) => r.placement.id === parentRow.placement.id)
  if (at === -1) return null
  const next = grandparentRows[at + 1]
  const position = keyBetween(parentRow.placement.position, next?.placement.position ?? null, hidden?.(listKey(parentRow.placement.parentId)))
  return position === null ? null : moveOp(row, { parentId: parentRow.placement.parentId, position })
}

/**
 * The lists `ops` change, from `lists` (every list held, by `listKey`), each
 * as the main process will read it back: a row moved out of one list and
 * into another at its position, a row made, a text written, a clone made a
 * wrapper, and the facts of the rows that show the parents (their rows' and
 * tasks' counts). A list `lists` doesn't hold stays out: a row leaving it is
 * only taken from the lists that hold it. Only the changed lists come back,
 * each a new array whose unchanged rows keep their objects.
 *
 * `rows`, by placement: the rows the edit makes (`KeyEdit.rows`), and each
 * moved row as the edit found it, for a move whose source list `lists`
 * doesn't hold: a list read before the edit, which the window brings up to
 * it (`DataVersion`).
 */
export function applyOutlineOps(
  lists: ReadonlyMap<string, readonly BlockWithPlacement[]>,
  ops: readonly OutlineOp[],
  rows?: ReadonlyMap<string, BlockWithPlacement>,
): Map<string, BlockWithPlacement[]> {
  const out = new Map<string, BlockWithPlacement[]>()
  const held: HeldLists = { lists, out, rows, read: (key) => out.get(key) ?? lists.get(key) }
  for (const op of ops) {
    if (op.kind === 'move') applyMove(op, held)
    else if (op.kind === 'reify') applyReify(op, held)
    else if (op.kind === 'create' || op.kind === 'drawn') applyCreate(op, held)
    else if (op.kind === 'text') applyText(op, held)
    else if (op.kind === 'trash') applyTrash(op, held)
    else if (op.kind === 'task') applyTask(op, held)
    else if (op.kind === 'note') applyNote(op, held)
    else if (op.kind === 'restore') applyRestore(op, held)
    else if (op.kind === 'unwrap') applyUnwrap(op, held)
    // A copy's rows, each made as a row is made, in the order made.
    else for (const m of op.made) applyCreate(m, held)
  }
  return out
}

/** The lists `applyOutlineOps` lands an edit's ops in, as it holds them between two ops. */
interface HeldLists {
  /** The lists it was given. */
  lists: ReadonlyMap<string, readonly BlockWithPlacement[]>
  /** The lists the ops changed so far, each a new array. */
  out: Map<string, BlockWithPlacement[]>
  /** Its `rows`: the rows the edit makes, and the moved rows as the edit found them. */
  rows: ReadonlyMap<string, BlockWithPlacement> | undefined
  /** The list at `key` as the ops so far left it. */
  read: (key: string) => readonly BlockWithPlacement[] | undefined
}

/** The key of every list `held` holds: those it was given, and those the ops made. */
function listKeys(held: HeldLists): Set<string> {
  return new Set([...held.lists.keys(), ...held.out.keys()])
}

/**
 * Each list that shows `blockId` in your order, its rows of that block
 * changed by `change`: a write to the block itself, which a list a view
 * orders takes with its read (`shownInOrder`).
 */
function changeShown(held: HeldLists, blockId: string, change: (r: BlockWithPlacement) => BlockWithPlacement): void {
  for (const key of listKeys(held)) {
    const rows = held.read(key)
    if (rows === undefined || !shownInOrder(rows, blockId)) continue
    held.out.set(key, rows.map((r) => (r.block.id === blockId ? change(r) : r)))
  }
}

/**
 * A wrapper back to a clone of its node: its row, where a list shows it,
 * becomes the node's as the main process read it ahead (`rows`, by the new
 * placement), counted in its parent where the wrapper was.
 */
function applyUnwrap(op: UnwrapOp, held: HeldLists): void {
  const clone = held.rows?.get(op.newPlacementId)
  if (clone === undefined) return
  for (const key of listKeys(held)) {
    const shown = held.read(key)
    const at = shown?.findIndex((r) => r.placement.id === op.placementId) ?? -1
    if (shown === undefined || at === -1) continue
    const wrapper = present(shown[at])
    held.out.set(key, [...shown.slice(0, at), clone, ...shown.slice(at + 1)])
    if (wrapper.placement.parentId !== null) {
      countRow(wrapper.placement.parentId, wrapper, -1, held)
      countRow(wrapper.placement.parentId, clone, 1, held)
    }
  }
}

/**
 * The own lists of the rows `ops` bring back that other rows they bring back
 * go under, each empty, for `applyOutlineOps` to land them in: a redo of rows
 * made at the key (a Duplicate's copy and its rows), whose own lists nothing
 * on screen holds after the undo. Only a row kept with no rows of its own
 * counted (as made: its rows are counted in as each comes back), so the
 * list holds exactly the rows brought back under it.
 */
export function restoredOwnLists(
  ops: readonly OutlineOp[],
  rows: ReadonlyMap<string, BlockWithPlacement>,
): Map<string, BlockWithPlacement[]> {
  const restored = ops.filter((op): op is RestoreOp => op.kind === 'restore')
  const ids = new Set(restored.map((op) => op.blockId))
  const out = new Map<string, BlockWithPlacement[]>()
  for (const op of restored) {
    if (op.parentId === null || !ids.has(op.parentId)) continue
    const parent = present(restored.find((p) => p.blockId === op.parentId))
    if (rows.get(parent.placementId)?.facts?.children !== 0) continue
    out.set(listKey(op.parentId), [])
  }
  return out
}

/** A row back from the trash: the row kept for it, into its parent's list at its position, counted there. */
function applyRestore(op: RestoreOp, held: HeldLists): void {
  const kept = held.rows?.get(op.placementId)
  if (kept === undefined) return
  const key = listKey(op.parentId)
  const target = held.read(key)
  const hidden = kept.block.task === 'done' && op.parentId !== null && hidesDone(op.parentId, held)
  if (target !== undefined && !hidden) held.out.set(key, insertByPosition(target.filter((r) => r.placement.id !== op.placementId), kept))
  if (op.parentId !== null) countRow(op.parentId, kept, 1, held)
}

/**
 * A row's note written, on every row that shows its block in your order:
 * none when it is empty, as `toBlock` reads it.
 */
function applyNote(op: NoteOp, held: HeldLists): void {
  changeShown(held, op.blockId, (r) => {
    const { note: _note, ...rest } = r.block
    return { ...r, block: laidOut({ ...rest, updatedAt: op.at, ...(op.note !== '' ? { note: op.note } : {}) }) }
  })
}

/**
 * A row's box, on every row that shows its block in your order: ticked at
 * `at` (a done task's time stays when it was done already), and the counts
 * of each list holding it, a done task left out where its parent's view
 * hides them, and the row with it, where the window holds that view.
 */
function applyTask(op: TaskOp, held: HeldLists): void {
  const ticked = (r: BlockWithPlacement): BlockWithPlacement => {
    const { task: _task, closedAt, ...rest } = r.block
    const block = laidOut({
      ...rest,
      updatedAt: op.at,
      ...(op.after !== null ? { task: op.after } : {}),
      ...(op.after === 'done' ? { closedAt: op.before === 'done' && closedAt !== undefined ? closedAt : op.at } : {}),
    })
    return { ...r, block }
  }
  const parents = new Map<string, BlockWithPlacement>()
  for (const key of listKeys(held)) {
    const rows = held.read(key)
    if (!rows?.some((r) => r.block.id === op.blockId)) continue
    // A list a view orders is counted, and its row left to the read.
    const inOrder = shownInOrder(rows, op.blockId)
    const next = rows.map((r) => {
      if (r.block.id !== op.blockId) return r
      const changed = ticked(r)
      if (r.placement.parentId !== null) parents.set(r.placement.parentId, changed)
      return inOrder ? changed : r
    })
    if (inOrder) held.out.set(key, next)
  }
  for (const [parentId, row] of parents) {
    const { task: _now, ...plain } = row.block
    const was: BlockWithPlacement = { ...row, block: laidOut({ ...plain, ...(op.before !== null ? { task: op.before } : {}) }) }
    countRow(parentId, was, -1, held)
    countRow(parentId, row, 1, held)
    // A done task leaves the list of a parent whose view hides them.
    if (op.after === 'done' && hidesDone(parentId, held)) {
      const key = listKey(parentId)
      const shown = held.read(key)
      const gone = shown?.find((r) => r.block.id === op.blockId)
      if (shown !== undefined && gone !== undefined) held.out.set(key, without(shown, gone))
    }
  }
}

/** Whether a row the lists hold shows `parentId` with a view that hides done tasks. */
function hidesDone(parentId: string, held: HeldLists): boolean {
  return [...listKeys(held)].some((key) =>
    (held.read(key) ?? []).some((r) => r.block.id === parentId && r.block.view?.hideDone === true),
  )
}

/**
 * Whether `rows` show `blockId` in your order: a list a view orders places
 * the row by values a write may change (its text, its time edited, a field),
 * and its read places it, with the change set.
 */
function shownInOrder(rows: readonly BlockWithPlacement[], blockId: string): boolean {
  return rows.some((r) => r.block.id === blockId) && !rows.some((r) => r.block.id === blockId && r.view !== undefined)
}

/** A row taken away: out of every list that shows its placement, and counted out of its parent. */
function applyTrash(op: TrashOp, held: HeldLists): void {
  const key = listKey(op.parentId)
  const rows = held.read(key)
  const gone = rows?.find((r) => r.placement.id === op.placementId)
  if (rows === undefined || gone === undefined) return
  held.out.set(key, without(rows, gone))
  if (op.parentId !== null) countRow(op.parentId, gone, -1, held)
}

/** A row made: into its parent's list at its position, and counted there. */
function applyCreate(op: Pick<CreateOp, 'placementId' | 'parentId'>, held: HeldLists): void {
  const made = held.rows?.get(op.placementId)
  if (made === undefined) return
  const key = listKey(op.parentId)
  const target = held.read(key)
  if (target !== undefined) held.out.set(key, insertByPosition(target.filter((r) => r.placement.id !== op.placementId), made))
  if (op.parentId !== null) countRow(op.parentId, made, 1, held)
}

/**
 * A row's text written, on every row that shows its block in your order: its
 * content kind with it, and its links' tints kept for the nodes it still
 * links to, a link it gains tinted as the op says (`TextOp.links`). Any
 * other link it gains comes with the main process's answer, as its node's
 * tags do.
 */
function applyText(op: TextOp, held: HeldLists): void {
  const linked = idLinks(op.content)
  changeShown(held, op.blockId, (r) => {
    const block = { ...r.block, ...landedKind(op, r.block.kind), content: op.content, updatedAt: op.at }
    if (r.facts === undefined) return { ...r, block }
    const tints = r.facts.links
    // In the order the links table lists them, by node.
    const links: Record<string, string[] | null> = {}
    for (const id of linked) {
      const tags = id in tints ? tints[id] : op.links?.[id]
      if (tags !== undefined) links[id] = tags
    }
    // A paste that fills an empty row sets its origin exactly (F6,
    // `updateBlock`'s `origin` in the main process).
    if (op.origin !== undefined) {
      const { changedBy: _app, origin: _was, ...facts } = r.facts
      return { ...r, block, facts: { ...facts, ...(op.origin.after !== null ? { origin: op.origin.after } : {}), links } }
    }
    // Your text edit says so where the row came from elsewhere, and takes
    // an app's mark away (F6, `markTextEdit` in the main process).
    if (op.content === op.before) return { ...r, block, facts: { ...r.facts, links } }
    const { changedBy: _app, ...facts } = r.facts
    const origin = facts.origin !== undefined && !facts.origin.endsWith(', edited') ? `${facts.origin}, edited` : facts.origin
    return { ...r, block, facts: { ...facts, ...(origin !== undefined ? { origin } : {}), links } }
  })
}

/**
 * A clone made a wrapper: its row, wherever a list shows it, becomes the
 * wrapper's, as the main process reads it back (`childRows`, `finishRows`,
 * `attachRowFacts`): a new block holding one link to the node, with the
 * clone's placement, one rendering, no clone mark, and the node's tags on
 * its link. The wrapper's own list starts empty.
 */
function applyReify(op: ReifyOp, held: HeldLists): void {
  let swapped: [BlockWithPlacement, BlockWithPlacement] | null = null
  for (const key of listKeys(held)) {
    const rows = held.read(key)
    const at = rows?.findIndex((r) => r.placement.id === op.placementId) ?? -1
    if (rows === undefined || at === -1) continue
    const clone = present(rows[at])
    const wrapper: BlockWithPlacement = {
      block: { id: op.wrapperId, content: op.content, type: contentKind(op.content, null), kind: null, createdAt: op.at, updatedAt: op.at },
      placement: { ...clone.placement, blockId: op.wrapperId },
      placementCount: 1,
      propValueRefCount: 0,
      referenceCount: 1,
      tags: [],
      ancestors: [],
      isClone: false,
      facts: { places: 1, fields: 'none', children: 0, tasks: { done: 0, total: 0 }, links: { [op.canonicalId]: clone.tags ?? [] } },
    }
    held.out.set(key, [...rows.slice(0, at), wrapper, ...rows.slice(at + 1)])
    swapped = [clone, wrapper]
  }
  held.out.set(listKey(op.wrapperId), [])
  // The parent counts the wrapper where it counted the clone: a task's clone
  // was a task, the wrapper isn't.
  const parentId = swapped?.[0].placement.parentId ?? null
  if (swapped !== null && parentId !== null) {
    countRow(parentId, swapped[0], -1, held)
    countRow(parentId, swapped[1], 1, held)
  }
}

/**
 * The edit with a token, from `token`, on each move that puts a row under a
 * new parent and carries none: a gesture's move, whose row's fields
 * switched on to fill from the row above take the new parent's values, the
 * values' ids made from the token (docs/plans/field-from-parent.md). The
 * step keeps it, so its undo names that fill before the main process
 * answers, and a redo writes the same values again. An undo's move back
 * carries its `unfill` and fills nothing.
 */
export function withFillTokens(edit: OutlineEdit, token: () => string): OutlineEdit {
  const fills = (op: OutlineOp): op is MoveOp => op.kind === 'move' && op.to.parentId !== op.from.parentId && op.fill === undefined && op.unfill === undefined
  if (!edit.ops.some(fills)) return edit
  return { ...edit, ops: edit.ops.map((op) => (fills(op) ? { ...op, fill: token() } : op)) }
}

/**
 * Whether an op moves a row under a block inside its own subtree, as `lists`
 * show it, a wrapper the edit makes standing where its clone stood: cut off
 * from every root, which the main process refuses. A subtree the window
 * doesn't show is the main process's to find.
 */
export function movesInsideItself(lists: ReadonlyMap<string, readonly BlockWithPlacement[]>, ops: readonly OutlineOp[]): boolean {
  const wrapperAt = new Map(ops.flatMap((op) => (op.kind === 'reify' ? [[op.placementId, op.wrapperId] as const] : [])))
  for (const op of ops) {
    if (op.kind !== 'move' || op.to.parentId === null) continue
    if (op.to.parentId === op.blockId || reachesBelow(op.blockId, op.to.parentId, lists, wrapperAt)) return true
  }
  return false
}

/** Whether the block `parentId`, or a wrapper standing at one of its rows, is under `blockId` in `lists`. */
function reachesBelow(blockId: string, parentId: string, lists: ReadonlyMap<string, readonly BlockWithPlacement[]>, wrapperAt: ReadonlyMap<string, string>): boolean {
  const seen = new Set<string>()
  const below = [blockId]
  while (below.length > 0) {
    const id = present(below.pop())
    if (seen.has(id)) continue
    seen.add(id)
    for (const r of lists.get(listKey(id)) ?? []) {
      if (r.block.id === parentId || wrapperAt.get(r.placement.id) === parentId) return true
      below.push(r.block.id)
    }
  }
  return false
}

/**
 * Whether `ops` put a done task, as `rows` hold it (by placement, as
 * `applyOutlineOps` takes them), under a parent whose view may keep it out
 * of the window's sight: one a row in `lists` shows hiding done tasks, where
 * the node may stand already, unseen, or one no row in `lists` or `rows`
 * shows (a row the edit makes shows no view). The main process's way then.
 */
export function movesDoneOutOfSight(
  lists: ReadonlyMap<string, readonly BlockWithPlacement[]>,
  ops: readonly OutlineOp[],
  rows: ReadonlyMap<string, BlockWithPlacement>,
): boolean {
  for (const { into, placementId } of placedBy(ops)) {
    if (into === null || placementId === null || rows.get(placementId)?.block.task !== 'done') continue
    if (unseenUnder(into, lists, rows)) return true
  }
  return false
}

/** Each row an op puts somewhere: a copy's, each row it makes. */
function placedBy(ops: readonly OutlineOp[]): Array<{ into: string | null; placementId: string | null }> {
  return ops.flatMap((op) =>
    op.kind === 'copy'
      ? op.made.map((m) => ({ into: m.parentId, placementId: m.placementId }))
      : [{ into: op.kind === 'move' ? op.to.parentId : op.kind === 'restore' || op.kind === 'create' || op.kind === 'drawn' ? op.parentId : null, placementId: 'placementId' in op ? op.placementId : null }],
  )
}

/** Whether `into` is a block a row in `lists` shows hiding done tasks, or none in `lists` or `rows` shows. */
function unseenUnder(into: string, lists: ReadonlyMap<string, readonly BlockWithPlacement[]>, rows: ReadonlyMap<string, BlockWithPlacement>): boolean {
  let shown = [...rows.values()].some((r) => r.block.id === into && isNoView(r.block.view))
  for (const list of lists.values()) {
    for (const r of list) {
      if (r.block.id !== into) continue
      if (r.block.view?.hideDone === true) return true
      shown = true
    }
  }
  return !shown
}

/**
 * Each row `ops` move or take away, as `lists` hold it before them, by
 * placement: some of `applyOutlineOps`'s `rows`, and what an undo of a
 * row's delete shows again.
 */
export function rowsMovedBy(
  lists: ReadonlyMap<string, readonly BlockWithPlacement[]>,
  ops: readonly OutlineOp[],
): Map<string, BlockWithPlacement> {
  const out = new Map<string, BlockWithPlacement>()
  for (const op of ops) {
    if (op.kind !== 'move' && op.kind !== 'trash') continue
    const parentId = op.kind === 'move' ? op.from.parentId : op.parentId
    const row = lists.get(listKey(parentId))?.find((r) => r.placement.id === op.placementId)
    if (row !== undefined) out.set(op.placementId, row)
  }
  return out
}

function applyMove(op: MoveOp, held: HeldLists): void {
  const fromKey = listKey(op.from.parentId)
  const toKey = listKey(op.to.parentId)
  const source = held.read(fromKey)
  const there = source?.find((r) => r.placement.id === op.placementId)
  if (source !== undefined && there !== undefined) held.out.set(fromKey, without(source, there))
  const found = there ?? held.rows?.get(op.placementId)
  if (found === undefined) return
  // Its place in the view it left goes with it: the window moves rows into
  // lists in your order only.
  const { view: _view, ...unplaced } = found
  const moved: BlockWithPlacement = {
    ...(fromKey === toKey ? found : unplaced),
    placement: { ...found.placement, parentId: op.to.parentId, position: op.to.position },
  }
  const target = held.read(toKey)
  // A done task goes out of sight under a parent whose view hides them.
  const hidden = moved.block.task === 'done' && op.to.parentId !== null && hidesDone(op.to.parentId, held)
  if (target !== undefined && !hidden) {
    held.out.set(toKey, insertByPosition(target.filter((r) => r.placement.id !== op.placementId), moved))
  }
  if (fromKey === toKey) return
  if (op.from.parentId !== null) countRow(op.from.parentId, moved, -1, held)
  if (op.to.parentId !== null) countRow(op.to.parentId, moved, 1, held)
}

/**
 * `rows` without `gone`: in a list a view orders, the rows it showed below
 * take a rank one higher, as the main process's read renumbers them
 * (`placeInView`), their groups and values as they were. The row that took
 * its rank heads its group when the row now above it is in another, as the
 * read heads it.
 */
function without(rows: readonly BlockWithPlacement[], gone: BlockWithPlacement): BlockWithPlacement[] {
  const rank = gone.view?.rank
  const out = rows
    .filter((r) => r !== gone)
    .map((r) => (rank === undefined || r.view === undefined || r.view.rank < rank ? r : { ...r, view: { ...r.view, rank: r.view.rank - 1 } }))
  if (rank === undefined) return out
  const at = out.findIndex((r) => r.view?.rank === rank)
  const next = out[at]
  if (next?.view === undefined) return out
  const above = out.find((r) => r.view?.rank === rank - 1)
  // Its keys in the read's order (`placeInView`): a row lands as it reads.
  const { headed: _headed, details, ...view } = next.view
  const headed = view.group !== null && (above === undefined || above.view?.group?.key !== view.group.key)
  out[at] = { ...next, view: { ...view, ...(headed ? { headed: true as const } : {}), ...(details !== undefined ? { details } : {}) } }
  return out
}

/** `rows` with `row` at its position, after any row whose position is equal. */
function insertByPosition(rows: readonly BlockWithPlacement[], row: BlockWithPlacement): BlockWithPlacement[] {
  const at = rows.findIndex((r) => r.placement.position > row.placement.position)
  return at === -1 ? [...rows, row] : [...rows.slice(0, at), row, ...rows.slice(at)]
}

/**
 * `row` counted in, or out of, `parentId`'s own list, on every row that
 * shows that block and carries its facts: its rows and its tasks, as
 * `batchChildFacts` counts them, a done task left out where the parent's
 * view hides done tasks.
 */
function countRow(parentId: string, row: BlockWithPlacement, sign: 1 | -1, held: HeldLists): void {
  const task = row.block.task ?? null
  for (const key of listKeys(held)) {
    const rows = held.read(key)
    if (!rows?.some((r) => r.block.id === parentId && r.facts !== undefined)) continue
    held.out.set(
      key,
      rows.map((r) => {
        if (r.block.id !== parentId || r.facts === undefined) return r
        if (r.block.view?.hideDone === true && task === 'done') return r
        const { children, tasks } = r.facts
        return {
          ...r,
          facts: {
            ...r.facts,
            children: children + sign,
            tasks: task === null ? tasks : { done: tasks.done + (task === 'done' ? sign : 0), total: tasks.total + sign },
          },
        }
      }),
    )
  }
}
