// What every part of the row shares: its props and the small helpers and constants beside the component.
// Split out of OutlineItem.tsx (code health, CH3 step 4): the code is moved as it was.
import { ANCHOR_BLOCK_IDS, listKey, type KeyEdit } from '@aleph/shared'
import type { BlockWithPlacement } from '@aleph/shared'
import type { BlockKind, Placement } from '@aleph/shared'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import type { RowContext, RowGestures } from '../../lib/row-gestures.js'
import type { MenuExtra } from '../BlockContextMenu.js'
import { catalogAction } from '../../lib/action-catalog.js'
import { eventMatches } from '../../lib/keymap.js'
import { readActions } from '../../lib/action-registry.js'
import { serializeEditorDOM } from '../../lib/editor-dom.js'
import { type ViewAhead } from '../../contexts/DataVersion.js'
import { useShownText } from '../../hooks/useShownText.js'

/** The key a tag's Fields list's + row takes the caret under: a field's pick sends it there. */
export const addFieldKey = (fieldsBlockId: string): string => `stop:add:${fieldsBlockId}`

// Every anchor: none is ever merged away, deleted or turned into something else.
export const PROTECTED_IDS = ANCHOR_BLOCK_IDS

/**
 * Whether two rows' editors stand on two sides of a field's settings: one
 * among the rows drawn under its Values setting (`.settings-row-children`,
 * `lib/definition-rows.ts`) and the other not, or under another's. A merge
 * between them would join a field's name, or its other rows, with its own
 * rows: it rings.
 */
export function acrossSettings(a: Element | null, b: Element | null): boolean {
  return (a?.closest('.settings-row-children') ?? null) !== (b?.closest('.settings-row-children') ?? null)
}

/**
 * The text each row in `under` holds in its editor, by block, as the editor
 * holds it (`editAtKey` turns it into what a save stores): the rows under
 * the row whose editor is `rowEl`, which a delete at the key takes away with it. Their
 * lists can lag the typing just saved, and an undo shows these (#1967). A
 * row with no editor open under it keeps its list's text.
 */
export function typedUnder(rowEl: Element | null, under: ReadonlyMap<string, readonly BlockWithPlacement[]> | undefined): Map<string, string> {
  const editors = new Map<string, HTMLElement>()
  for (const el of rowEl?.closest('.outline-item')?.querySelectorAll<HTMLElement>('.block-editor-input[data-block-id]') ?? []) {
    if (el.isContentEditable && el.dataset.blockId !== undefined) editors.set(el.dataset.blockId, el)
  }
  const texts = new Map<string, string>()
  for (const row of [...(under?.values() ?? [])].flat()) {
    const el = editors.get(row.block.id)
    if (el === undefined) continue
    texts.set(row.block.id, serializeEditorDOM(el))
  }
  return texts
}

// The children of a row whose surface shows none, one array for every render.
export const NO_ROWS: never[] = []

export const NO_KEYS: readonly string[] = []

/** Notified by nothing: a row its list's read brought reads no counts of its own. */
export const COUNTS_IDLE_TOPIC = 'counts-idle'

// Refcount of OutlineItem mounts per placement.id. Used by the
// portal-cleanup effect below to distinguish a real unmount of the
// last copy (where we want to close the portal under this host) from
// a transient unmount that React's StrictMode dev double-invoke
// reverses, AND from a listing copy unmounting (e.g. the
// references panel renders the same placement as a reference entry —
// when that copy unmounts on popover dismiss, the original outliner
// copy is still mounted and hosts the open portal).
export const portalHostMountCount = new Map<string, number>()

export interface OutlineItemProps {
  /**
   * The rendering this row shows.
   *
   * `placement` is nullable because a property VALUE has none — value blocks
   * are orphan by design. An outline row always has one, and
   * `BlockWithPlacement` is assignable here unchanged, so every existing
   * caller is unaffected. The nullability is what makes the compiler point
   * at each place that assumed a placement exists.
   */
  item: Omit<BlockWithPlacement, 'placement'> & { placement: Placement | null }
  parentBlockId: string
  // Parent's placement id — used to collapse a sole-link wrapper parent back
  // into a placement of its canonical when this child's removal leaves the
  // parent empty. Null at hoist roots and for OutlineItem renderings whose
  // parent is a non-collapsible host (search results, references panel, etc.)
  parentPlacementId?: string | null | undefined
  // Parent's parent blockId — where this block moves to on Shift+Tab.
  grandparentBlockId: string | null
  siblings: BlockWithPlacement[]
  selfIndex: number
  /**
   * In a list with a view (V1, docs/plans/views.md), the row shown above
   * this one in its group, which Tab indents under; null at a group's top.
   * Undefined in a list in your order, where it is `siblings[selfIndex - 1]`.
   */
  viewPrev?: BlockWithPlacement | null | undefined
  /**
   * The rows drawn beside it, in order, when some of `siblings` are drawn
   * elsewhere or hidden: a field's own rows under its Values setting
   * (`lib/definition-rows.ts`). A move steps over the others. Undefined:
   * `siblings`.
   */
  drawnSiblings?: BlockWithPlacement[] | undefined
  // ancestorIds: all block IDs from the current hoisted root down to (and including)
  // this block's parent. Passed through the tree so hoisting captures the full path.
  ancestorIds: string[]
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  parentIsCalendarBlock?: boolean
  // Override the key under which collapse state is stored for this row.
  // Used for cycle occurrences (`cycle:<path>`) so each rendering of the
  // same block down a cyclic path keeps its own expanded/collapsed state
  // and defaults to collapsed. Defaults to the bare blockId.
  collapseKey?: string | undefined
  // Strip the row's motion `layoutId` and its text's hoist morph.
  // Set when the same placement is rendered both in the main outliner and
  // here — references-panel entries and search-node results — so motion
  // doesn't see two simultaneously-mounted shared layoutIds and visually
  // teleport the original row into the listing.
  disableMorph?: boolean | undefined
  // Whether the list that draws the row numbers its rows (docs/plans/numbered-rows.md):
  // only then does the row mount its `RowNumber`, so a list without numbers costs
  // nothing for them (#2028).
  numbered?: boolean | undefined
  // Extra content appended at the end of the row's `below` slot. Used by
  // the portal view to show an "add a child" affordance even when the row
  // would otherwise have nothing under it. Forces `below` to render.
  belowSlotAppend?: ReactNode | undefined
  // Extra content appended at the end of the row's inline rowExtras slot,
  // after the reference badge, tags, and selection autocompletes. Used by
  // the unlinked-mentions list to render the "Link this" button inline so
  // it lines up with the row instead of overlapping the reference badge.
  // Accepts a function so a surface can gate its own content on editor
  // state only the row has — a saved-value popup has to stand down while the
  // mention list is up, and that flag lives in here.
  rowExtrasAppend?: ReactNode | ((row: RowContext) => ReactNode) | undefined
  // Informational rendering — the row appears as an entry inside another
  // panel (references list, search results in a panel, etc.) rather than
  // as a first-class outliner placement. Suppresses portal + references
  // inline expansion so a placement that's already hosting one of those
  // doesn't duplicate (or recursively render) the panel inside its own
  // listing copy.
  // Decoration overrides — applied on top of the per-role default
  // computed by `useBlockDecoration`. Phase A: type only, no consumer
  // reads it yet. Phase B: OutlineItem internally translates legacy
  // props (`disableMorph`) into this shape and merges callers' explicit
  // overrides last.
  /**
   * Kind of the block this row sits under. Only the parent knows it, and a
   * property definition cloned into a tag's `Fields` container needs it to
   * be recognised as a definition and keep its editors.
   */
  parentKind?: BlockKind | null | undefined
  /**
   * Set when this row IS a property value. The pair identifies the row the
   * way `BlockRowShell` already expects, and stands in for the placement a
   * value does not have.
   */
  propertyValueId?: string | undefined
  propertyId?: string | undefined
  /** The block whose field a value row is in: left out of its @ menu, as the row itself is. */
  fieldHolderId?: string | undefined
  /**
   * The tag whose subtree this row sits in, when it sits in one. Only an
   * ancestor knows it, and a binding inside a `Fields` container needs it:
   * `required` is per-(tag, property), so the word has no meaning without
   * the tag.
   */
  tagContext?: string | null | undefined
  decorationOverrides?: Partial<import('../../lib/decoration.js').Decoration> | undefined
  /**
   * Gestures this surface owns, replacing the tree-structural defaults.
   *
   * A property value is why this exists. Anything left unset keeps the tree
   * behaviour — which on a placement-less row is already a guarded no-op.
   * See `lib/row-gestures.ts`.
   */
  rowGestures?: RowGestures | undefined
  // Force this rendering to display as a non-editable clone pill (with
  // the diamond bullet), regardless of the block's actual rendering
  // count. Use for surfaces that mirror a canonical block but where
  // editing the canonical content would be the wrong gesture in
  // context — e.g. property-table key cells that show the property
  // def. Pair with `onDetachOverride` to define what "remove this
  // rendering" means here. Pair it with `listingRow()` overrides: the
  // pill visual is forced, the capabilities still have to be stated.
  asClonePill?: boolean
  // When `asClonePill` is true, this fires from the pill's Backspace/
  // Delete-on-selected gesture instead of the default placement-
  // detach path. Required when `asClonePill` is set.
  onDetachOverride?: () => void
  /**
   * Entries the rendering surface adds to this row's right-click menu, for
   * what only that surface knows — a block's property pane offers "Add to
   * #tag fields" on a property, since it knows the block's tags.
   */
  menuExtras?: MenuExtra[] | undefined
}

/** The row menu's entries on a pin itself: all but Delete, which Unpin stands for. */
export const offersOnAPin = (id: string): boolean => id !== 'delete'

/**
 * A sidebar row's name (R4): one line, cut with an ellipsis, a press on it
 * opening the node. It stands in the row's content cell, as a view's group
 * head does, so the row keeps its bullet, its menu and its rows.
 */
export function SidebarName({ label, node, onOpen }: { label: string; node: { id: string; content: string }; onOpen: (e: ReactMouseEvent) => void }) {
  // A formula in the node's sentence shows its value (#1641).
  const shownOf = useShownText()
  const shown = shownOf(node.id, label, node.content).trim() || 'Untitled'
  return (
    <button type="button" className="sidebar-row-name" title={shown} onClick={onOpen}>
      {shown}
    </button>
  )
}

/** What a search node's result row takes away: it is not a tree position. */
export const SEARCH_RESULT = { structural: false } as const

/** Two notes as one, when a merge keeps one block of two (O6). */
/**
 * Add tag's own keys, Cmd+Shift+T (your answer, 2026-10-16): the row menu's
 * Add tag, as the palette runs it, so the keys reach only a row that offers
 * it. Keys the person gave it instead run it from `useCustomShortcuts`,
 * which then keeps these from doing anything.
 */
export function runAddTagKeys(e: React.KeyboardEvent): boolean {
  const keys = catalogAction('row.add-tag')?.keys
  if (keys === undefined || !eventMatches(keys, e.nativeEvent)) return false
  const addTag = readActions(['Row']).find((a) => a.id === 'row.add-tag')
  if (addTag === undefined) return false
  e.preventDefault()
  addTag.run()
  return true
}

export function joinNotes(a: string, b: string): string {
  return a !== '' && b !== '' ? `${a}\n\n${b}` : a || b
}

/**
 * A move into a list a view orders, read ahead (`viewAhead`), as the edit
 * its key makes, that list landed as the main process read it. Null when
 * nothing was read ahead, or the row has moved since.
 */
export function viewMove(ahead: ViewAhead | undefined, placement: Placement): (KeyEdit & { overrides: Map<string, readonly BlockWithPlacement[]> }) | null {
  if (ahead?.op.from.parentId !== placement.parentId || ahead.op.from.position !== placement.position) return null
  return { edit: { ops: [ahead.op] }, lists: new Map(), overrides: new Map([[listKey(ahead.op.to.parentId), ahead.rows]]) }
}
