// Decoration is the typed contract that drives the row primitive's
// rendering. It replaced the ad-hoc context props (`calendarMeta`,
// `informational`, `disableMorph`, …) accumulated on `OutlineItem` over
// time; `calendarMeta` and `informational` are gone, the first since a
// calendar row's heading names its date (docs/plans/datetree-names.md), and
// the second's eight suppressions are now eight fields a surface sets by
// name.
//
// Three sources combine into the final Decoration:
//   1. defaultsFor(role) — per-kind base. Same block in any context
//      starts here.
//   2. Context overrides — partial Decoration passed by the caller,
//      naming the capabilities this surface gives up (see `listingRow`).
//   3. Block-specific computation — performed inside
//      `useBlockDecoration` (which calls `defaultsFor` then merges
//      block-derived chips like the property-def TypeChip).
//
// See `docs/architecture-audit.md` R0 + `docs/plans/decoration-
// contract-property-defs.md` for the architectural rationale.

import type { ReactNode } from 'react'
import type { BlockRole } from '@aleph/shared'

type BulletKind =
  | 'block'              // Standard block bullet (round / diamond clone form).
  | 'calendar-readonly'  // Calendar tree bullet — always round, not hoist-clickable.
  | 'anchor'             // Anchor-block visual (root, library, days, tags, properties).

type BelowSlot =
  | 'children'    // Recursive child rows.
  | 'properties'  // BlockPropertiesSection.
  | 'references'  // ReferencesSection (when toggled open).
  | 'portal'      // In-place portal panel.

export interface Decoration {
  /** Bullet variant rendered in the row's leading column. */
  bullet: BulletKind
  /**
   * Override the displayed content. When non-null, the row renders a
   * read-only label (e.g. "Friday, 8 May" for a day block) instead of
   * a contentEditable. When null, the row renders the block's content
   * via the standard editor pipeline.
   */
  contentLabel: string | null
  /**
   * Replaces the editable content cell entirely.
   *
   * Distinct from {@link contentLabel}, which swaps the TEXT and keeps the
   * row read-only. This swaps the whole cell for a caller-supplied editor —
   * a date picker, a number field, a checkbox — while the row keeps its
   * bullet, its chips, its tags and everything below it.
   *
   * The row still mounts a hidden editable alongside it, because
   * `useBlockEditor` is what owns the block's content, its mention and tag
   * queries and its blur write-back. A typed editor writes through the same
   * service; it does not get its own data path.
   *
   * Null on every role: no role has a typed cell by DEFAULT, only a surface
   * that knows the property's type does.
   */
  contentCell: ReactNode | null
  /**
   * Trailing chips rendered after the content, before tags. Each chip
   * is a self-contained component (TypeChip, MultiFlag, …); ordering
   * is the array order. Default-empty for most roles; populated by
   * `useBlockDecoration` based on the block (e.g. property defs get a
   * TypeChip referring to their own id).
   */
  trailingChips: ReactNode[]
  /**
   * Inline expansion slots rendered under the row when not collapsed.
   * A row whose slots leave out `children` has none to show, and nothing
   * to open.
   */
  belowSlots: BelowSlot[]
  /**
   * Whether the row participates in shared-layout motion. False for
   * listing copies (references panel entries, search results mirroring
   * an outline placement) so two simultaneous mounts of the same
   * layoutId don't visually teleport.
   */
  motion: boolean
  /**
   * Whether the bullet is hoist-clickable. False for anchor blocks
   * that should never be hoisted away from their canonical location.
   *
   * NOTE: declared and read by nothing. It shipped with R0 ahead of its
   * consumer; setting it changes no behaviour today. (`belowSlots`, which
   * shipped beside it, is read for the children, properties and portal.)
   */
  hoistable: boolean
  /**
   * Whether this surface exposes the block's own editors — the trailing
   * chips, and the synthesised settings rows a property definition opens
   * into.
   *
   * Separate from {@link trailingChips} on purpose. An empty array means
   * "this role has no chips of its own"; `editors: false` means "this
   * surface does not show them", and a surface has to say which it means.
   * The distinction is the whole reason a tag's field list carries the
   * type / multi / values editors while a block's properties table does
   * not: one is where the definition is configured, the other is where a
   * value is entered.
   */
  editors: boolean
  /**
   * Whether Tab / Shift+Tab reparent the placement.
   *
   * False on listing surfaces, which are not tree positions: indenting a
   * property-def row in a schema panel would move the placement under its
   * previous sibling, out of the listing's source, and the row would
   * vanish. The editor still receives the focus event, which is all the
   * user sees.
   */
  structural: boolean
  /**
   * Whether the row may dress itself as a pill — the diamond-bulleted
   * clone form, or the sole-link "virtual" pill that appears the moment
   * content becomes a bare link.
   */
  pillable: boolean
  /**
   * The row stands for a node from elsewhere though no placement makes it a
   * clone: a Date value's pill stands for its day, which a double press on
   * the bullet opens. It takes the diamond, as a clone does. Absent: the
   * clone rule alone decides.
   */
  cloneGlyph?: boolean
  /**
   * The bullet's colour, and its halo's, given by where the row shows: a
   * field's name in a block's Properties table takes the colour of the tag
   * that brings the field (your answers, 2026-10-13). A `tagTintVar`.
   * Absent: the row's own colour (its tag, its tags, its template's tag).
   */
  bulletTint?: string
  /**
   * Whether the row can be dragged, and whether clicking it focuses the
   * editor. Both are the same question — "is this row a thing you
   * manipulate, or a thing you are being shown".
   */
  draggable: boolean
  /**
   * Whether the row shows the block's note and lets Alt+Enter open one (O6).
   * Off for value cells and the compact pills that stand for a block inside
   * another control; a references entry or a search result shows it.
   */
  notes: boolean
  /**
   * Whether the row shows the count of the block's other places, the number
   * that opens its References. Off for a field's name in a block's
   * properties table and in a tag's Fields, where the name is a column
   * heading and the count, the definition's own bindings, says nothing
   * about the row (TASKS.md, 2026-09-30).
   */
  referenceCount: boolean
  /**
   * Whether the block may be a task here (O8): a checkbox, Cmd+Enter, the
   * menu's "Add checkbox", and the count of finished tasks under the row.
   * Content only: off for anchors, calendar nodes, property definitions and
   * search nodes, and for value cells, whose block has no heading to carry
   * the keyword.
   */
  task: boolean
  /**
   * Whether `@` opens the mention list. Off in a value cell of a field that
   * keeps only a pick (fixed options, nodes): the field's own
   * list is the one picker there, and a mention offered any node, which
   * leaving the cell then dropped when it was none of the field's choices.
   */
  mentions: boolean
  /**
   * The row heads a group of its list's view (V1, docs/plans/views.md): the
   * value's node, in a header's dress, at the caption size with its bullet
   * hidden, keeping its click and its menu. Absent everywhere else.
   */
  header?: boolean
  /**
   * The row heads a day of the continuous calendar (VZ2,
   * docs/plans/virtualization.md): the day's name at the heading's size,
   * flush with the rows under it, which sit with no indent and no guide.
   * Absent everywhere else.
   */
  dayHeading?: boolean
  /**
   * The row is a place in the page's tree that it can't leave: a year, a
   * month or a day of the Calendar, whose place is its date. It takes no
   * drag and no tree gesture (`draggable` and `structural` are off), and a
   * selection holding it takes none either: the key rings (#1334). Its rows
   * are the page's own all the same, so a drop still lands among them.
   * Absent everywhere else.
   */
  placeFixed?: boolean
  /**
   * The row is a piece of the workspace's frame that no delete takes: a year
   * or a month of the Calendar, which holds its days (#1871). Its menu's
   * Delete is off, and a selection holding it takes no Delete and no cut: the
   * key rings. The main process refuses such a delete too
   * (`assertFramePlaceStays`). Absent everywhere else, a day included.
   */
  frame?: boolean
  /**
   * The row stands in the sidebar's lists, Pinned and Recent (R4,
   * docs/plans/r4-pinned-rows.md): its name alone on one line, cut with an
   * ellipsis, a press on it opening the node, and its bullet in its tags'
   * colour, as in the outline. Absent everywhere else.
   */
  sidebar?: boolean
  /**
   * The row is a value of a property whose values can be formulas (FX4,
   * docs/plans/fx4-formulas-in-fields.md 2.7, `takesFormula`): `=` typed
   * alone in it while empty makes it a formula row, as on a row of the tree.
   * Absent everywhere else.
   */
  formulaValue?: boolean
}

/**
 * Every capability off except the one every listing has to decide about.
 *
 * `editors` is a REQUIRED argument, deliberately. It was a silent default of
 * `false`, and a surface that forgot to think about it quietly rendered a
 * property definition with its real children and without its settings rows —
 * which is what a tagged block's properties pane did until 2026-09-24: it
 * showed `Options` and hid Type / Multi / Values / Suggest saved.
 *
 * Making it an argument means the compiler asks the question at every call
 * site. A test can only check the surfaces someone remembered to list; this
 * catches the surface nobody thought of, which is the one that breaks.
 *
 * Pass `editors: true` wherever the block can be CONFIGURED — anywhere its
 * subtree is on screen. Pass `false` for a compact listing that shows the row
 * and nothing under it.
 *
 * Returned fresh each call so a caller can spread and override without
 * touching a shared object.
 */
export function listingRow(opts: { editors: boolean }): Partial<Decoration> {
  return {
    motion: false,
    editors: opts.editors,
    structural: false,
    pillable: false,
    draggable: false,
  }
}

/**
 * A row in the sidebar's lists, Pinned and Recent (R4,
 * docs/plans/r4-pinned-rows.md; your answers of 2026-11-13 and 2026-11-16).
 * The sidebar is for going places: the name opens the node, read-only, and
 * an open row lists its rows, or a search's results, and nothing else. Its
 * menu is the node's own; a pin's Delete is left to Unpin. Its rows take
 * the same dress, as the shell gives every row under it.
 */
export function sidebarRow(): Partial<Decoration> {
  return {
    ...listingRow({ editors: false }),
    belowSlots: ['children'],
    notes: false,
    task: false,
    mentions: false,
    referenceCount: false,
    sidebar: true,
  }
}

/**
 * A row not written yet: a trail's answer shows each path as the rows Keep
 * will write (TQ5, docs/plans/trail-queries.md), and nothing in the index
 * stands behind them. The row primitive draws them as any row reads, its
 * text with its links, and every capability that acts on a block is off:
 * a listing's, and no note, task, mention list, reference count or hoist.
 */
export function unwrittenRow(): Partial<Decoration> {
  return {
    ...listingRow({ editors: false }),
    hoistable: false,
    notes: false,
    task: false,
    mentions: false,
    referenceCount: false,
  }
}

/**
 * A row that is a property VALUE — one entry in a field, not a position in
 * the tree.
 *
 * Deliberately a context override and NOT a `BlockRole`, though the stage-4
 * plan proposed a role. A role answers "what is this block": a search node, a
 * property definition, a calendar day. Value-ness is a fact about the
 * RENDERING, and the two are independent — the user can turn a property value
 * into a search node from its own context menu, and when they do it has to
 * keep `role: 'search'` and open its setup panel. A `property-value` role
 * would have shadowed that, quietly reintroducing the §10a case B gap that
 * `useBlockMenuActions` closed on 2026-09-23.
 *
 * So a value row is any block, on a surface that takes seven capabilities away:
 *
 * - `structural` — Tab would reparent a placement the row does not have.
 * - `draggable` — values reorder through `onReorderValues`, by keyboard. It
 *   also gates side-click-to-focus on pill rows, which a value cell has never
 *   had.
 * - `motion` — a value cell has never carried a `layoutId`; shared-layout
 *   motion between a field and the outline would animate across panels.
 * - `pillable` when a typed cell is in play: a date or a number renders its
 *   own editor, so there is nothing for the pill form to replace.
 * - `notes` — a value block has no place in the outline, so no heading in the
 *   org file to carry a note (O6).
 * - `task` — the same reason: no heading for the keyword (O8).
 * - `mentions` in a field that keeps only a pick: the field's own list is
 *   the picker, and it offers only what the field keeps.
 *
 * And it gives one: `formula`, a Free or Number property's freeform value,
 * where `=` makes the value a formula (`formulaValue`, FX4).
 *
 * `editors` stays TRUE. A value row shows its subtree — children, its own
 * fields (2026-10-13; filled ones give its bullet the disc) and the
 * references panel — so by `listingRow`'s own rule it is a place where the
 * block is configured, and a definition that turns up as a value should show
 * what it shows everywhere else.
 */
export function propertyValueRow(opts: { pillable: boolean; mentions: boolean; formula?: boolean }): Partial<Decoration> {
  return {
    ...(opts.formula === true ? { formulaValue: true } : {}),
    motion: false,
    structural: false,
    draggable: false,
    pillable: opts.pillable,
    editors: true,
    belowSlots: ['children', 'properties', 'references'],
    notes: false,
    task: false,
    mentions: opts.mentions,
  }
}

/**
 * Per-role base decoration. The `trailingChips` array is left empty
 * here even for property definitions — chips that reference the
 * specific block (TypeChip needing the propertyId) are added by
 * `useBlockDecoration` after this base is fetched. This keeps
 * `defaultsFor` pure and React-free.
 */
export function defaultsFor(role: BlockRole): Decoration {
  switch (role.role) {
    // A quote block (MD2) is a row like any other: its passage is one
    // line in the plain editor, and its page mark is a decoration.
    case 'quote':
    case 'regular':
      return rowOf({ task: true })
    // Search nodes always reveal their setup panel + result list
    // under the row, under the Properties its tags bind (2026-10-11);
    // a portal doesn't apply.
    case 'search':
      return rowOf({ belowSlots: ['children', 'properties', 'references'] })
    // A code block (C3): a row, but its text is code. It never dresses as
    // a pill (a clone stays a code block, its lines whole), and it takes
    // no checkbox, since Cmd+Enter leaves it.
    case 'code':
      return rowOf({ pillable: false })
    // A formula row (FX2): a row whose text works out a value. It never
    // dresses as a pill (a clone shows its value, as the row does), and it
    // takes no checkbox (docs/plans/fx2-formula-rows.md 2.5).
    case 'formula':
      return rowOf({ pillable: false })
    // Its trailing chips are populated by useBlockDecoration with TypeChip + MultiFlag.
    case 'property-definition':
      return rowOf({})
    // A Date value's own block (DT1) reads as a calendar day does: a label
    // in place of an editor, the value changed through its holder's picker.
    // The label is populated by useBlockDecoration with the formatted day
    // when role.depth === 'day', and with the date a Date value's block
    // holds. For year/month, it stays the raw content (year string or month
    // name). A day can be tagged, and a tagged block shows its property
    // table: `belowSlots` is READ now, so it lists what the row does.
    case 'date-value':
      return rowOf({ bullet: 'calendar-readonly' })
    // A year, a month or a day stays at its date: no drag, no Tab, no move
    // (#1334). The main process refuses such a move too (`assertCalendarStays`).
    // A year or a month also stays: it holds its days (#1871).
    case 'calendar':
      return rowOf({ bullet: 'calendar-readonly', draggable: false, structural: false, placeFixed: true, ...(role.depth === 'day' ? {} : { frame: true }) })
    // Same as the calendar case: what an anchor does today, not what it was
    // hoped to do. An anchor cannot be tagged, so the properties slot is
    // empty in practice — but that is the data saying so, not this table.
    // Anchors are not user-hoistable away — they are the workspace root
    // navigation entries.
    case 'anchor':
      return rowOf({ bullet: 'anchor', hoistable: false })
  }
}

/** A row's decoration as most blocks have it, with `over` set on top; its arrays are its own. */
function rowOf(over: Partial<Decoration>): Decoration {
  return {
    bullet: 'block',
    contentLabel: null,
    contentCell: null,
    trailingChips: [],
    belowSlots: ['children', 'properties', 'references', 'portal'],
    motion: true,
    hoistable: true,
    editors: true,
    structural: true,
    pillable: true,
    draggable: true,
    notes: true,
    referenceCount: true,
    task: false,
    mentions: true,
    ...over,
  }
}

/**
 * Apply a partial override on top of a base decoration. Caller-provided
 * overrides win field-by-field. Used inside `OutlineItem` to translate
 * `disableMorph` and caller overrides into Decoration deltas.
 */
export function applyOverrides(
  base: Decoration,
  overrides: Partial<Decoration> | undefined,
): Decoration {
  if (!overrides) return base
  return { ...base, ...overrides }
}
