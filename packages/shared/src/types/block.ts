import type { BuiltText, StoppedBuild } from './built-text.js'
import type { OwnTagRole } from './own-roles.js'
import type { SystemVariableId } from '../system-variables.js'
import type { BlockView, ViewPlace } from './view.js'
import type { SearchQuery } from './search.js'
import type { RowFacts } from './row-facts.js'
import type { AncestorEntry } from './ancestor.js'
import type { TrashFrom } from './trash.js'
import type { NodeCover } from './node-look.js'
import type { DateShow } from '../date-value.js'
/**
 * What a property's values are (docs/plans/property-types.md). A type earns
 * its place when it changes how a value is entered, compared, sorted or
 * added up, or which settings mean anything for it; how a value looks is
 * the renderer's. A field whose values are nodes is Free with
 * `:VALUES: nodes` (docs/plans/one-field-type-for-writing.md).
 */
export type PrimitiveType =
  | 'free'
  | 'number'
  | 'date'
  | 'boolean'

/**
 * A field's default (FD4): written as its value when a tag that binds it is
 * added to a block that has none. A system variable's id for a Date
 * (`today`, `now`, `created`, docs/plans/system-variables.md); an option's
 * link for fixed options; the text otherwise. Kept as `:DEFAULT:` on the
 * definition.
 */

/**
 * Data-layer kind, from the `:KIND:` drawer key.
 *
 * `search` gives a block a `block_search_queries` row. `code` makes the
 * block a code block (C3, docs/plans/code-and-type.md): its content is the
 * code, written as an Org source block under an empty heading. `quote`
 * makes it a quote block (MD2, docs/plans/media-figures.md): its content is
 * the passage, one paragraph, written as an Org quote block under an empty
 * heading; a clipping from a PDF is one, with its place. `trail` gives a
 * block a `block_trails` row (TQ3, docs/plans/trail-queries.md): the question
 * "connect X to Y" it keeps, its rows the path kept. `formula` is a formula
 * row (FX2, `FORMULA_KIND`). The other three are system CONTAINERS, and they
 * are identified by kind for a reason: by name would mean a typo in Emacs
 * destroys a tag's schema, by position would mean a reorder does.
 */
export type BlockKind = 'search' | 'code' | 'quote' | 'trail' | 'formula' | 'options' | 'fields' | 'template'

/** A code block (C3): its content is the code, over as many lines as it needs. */
export const CODE_KIND = 'code' satisfies BlockKind

/** A quote block (MD2): its content is the passage, one paragraph. */
export const QUOTE_KIND = 'quote' satisfies BlockKind

/** A trail (TQ3): the question it keeps in `block_trails`, the path as its rows. */
export const TRAIL_KIND = 'trail' satisfies BlockKind
/** A formula row (FX2, docs/plans/fx2-formula-rows.md): its text the formula in its stored form (`formula/stored.ts`), its value worked out and never written. */
export const FORMULA_KIND = 'formula' satisfies BlockKind

/** The container holding a property definition's options. */
export const OPTIONS_KIND = 'options' satisfies BlockKind
/** The container holding a tag's property bindings. */
export const FIELDS_KIND = 'fields' satisfies BlockKind
/** The container holding a tag's default content. */
export const TEMPLATE_KIND = 'template' satisfies BlockKind

/** Kinds that are system containers, never user content. */
export const CONTAINER_KINDS: readonly BlockKind[] = [
  OPTIONS_KIND,
  FIELDS_KIND,
  TEMPLATE_KIND,
]

// View-layer role assigned to a block by `getBlockRole(block, placement,
// ancestors)`. This is *not* the same as `BlockKind` on the data layer
// — `BlockKind` flags blocks that have a special data sub-table
// (search nodes have a `block_search_queries` row); `BlockRole` is
// derived purely from context (anchor IDs, ancestor chain, placement
// parent) and drives the row primitive's default decoration set.
//
// Detection priority (first match wins):
//   1. anchor — block.id matches an anchor UUID
//   2. search — block.kind === 'search'
//   3. code — block.kind === 'code' (C3)
//   3a. quote — block.kind === 'quote' (MD2)
//   3a'. formula — block.kind === 'formula' (FX2)
//   3b. date-value — the block's whole text is an active Org stamp: a Date
//       value's own block (DT1), read as the cell shows it
//   4. calendar — DAYS_BLOCK_ID appears in the ancestor chain
//   5. property-definition — placement.parent_id === PROPERTIES_BLOCK_ID
//   6. regular — default
export type BlockRole =
  | { role: 'regular' }
  | { role: 'search' }
  | { role: 'code' }
  | { role: 'quote' }
  | { role: 'formula' }
  | { role: 'date-value' }
  | { role: 'property-definition' }
  | { role: 'calendar'; depth: 'year' | 'month' | 'day' }
  | { role: 'anchor'; anchor: 'root' | 'home' | 'library' | 'days' | 'tags' | 'properties' }

/**
 * A task's state (O8, docs/plans/o8-task-blocks.md): unticked or ticked.
 * Written as Org's own keyword on the heading, `TODO` or `DONE`.
 */
export type TaskState = 'todo' | 'done'

/**
 * What a block's text holds (FD3, docs/plans/fields.md): a date (an Org
 * timestamp or a link to a day), any other link, or a number (the whole
 * text). Worked out from the text whenever it is written; a search clause
 * filters on it.
 */
export type ContentKind = 'date' | 'link' | 'number'

export interface Block {
  id: string           // UUID v4
  content: string
  type: ContentKind | null
  kind: BlockKind | null
  createdAt: number    // Unix ms
  updatedAt: number
  // Set when this block was created via tag-template seeding. Stores
  // the source tag name. Drives the colored-bullet UI affordance and
  // the always-on-top ordering inside its parent. Persisted in the
  // org file as `:TEMPLATE_TAG: <tag>` in the block's drawer.
  templateTag?: string | null
  // The block's note (O6): plain text shown under its row, written as body
  // lines under its heading. Absent or empty means no note. Carried by
  // `getBlock` and `getChildren`; other listings leave it out, and a row
  // reads it through `useBlock`. docs/plans/o6-block-notes.md.
  note?: string
  // Set when the block is a task (O8): its checkbox, unticked or ticked.
  // Absent on a plain block. Carried by `getBlock` and `getChildren`, like
  // the note.
  task?: TaskState
  // When a done task was ticked (O8b): its `CLOSED:` line, in Unix ms.
  // Absent while it's open. Carried with `task`; a field set by Task done
  // shows it (docs/plans/system-variables.md).
  closedAt?: number
  // A code block's header (C3): what follows `#+begin_src` in the file, the
  // language first, then any switches and header arguments Emacs added, as
  // written. Absent when the block names no language, which the app then
  // detects. Carried by `getBlock` and `getChildren`, like the note.
  codeHeader?: string
  // A clipping's place in its PDF (MD2, docs/plans/media-figures.md): the
  // `:NOTER_PAGE:` value as written, org-noter's location (`noterPage` reads
  // it). Absent on a quote block made by hand, and on every other block.
  // Carried by `getBlock` and `getChildren`, like the note.
  clipPlace?: string
  // The PDF a clipping came from (MD2b): `:NOTER_DOCUMENT:` as written, the
  // path the row's link holds (`assets/paper.pdf`). Kept on any block that
  // carries the key (an org-noter root heading has one). Absent otherwise.
  // Carried by `getBlock` and `getChildren`, like the note.
  clipDocument?: string
  // The node's other names (docs/plans/other-names.md), in order: plain text,
  // none empty, none equal to its content. A mention labelled with one keeps
  // it through a rename of the content. Written as `:ALIASES:`. Absent when
  // there are none. Carried by `getBlock` alone.
  aliases?: string[]
  // Its icon, the emoji drawn before its name, and its page's cover
  // (docs/plans/page-icons-and-covers.md): `:ICON:` and `:COVER:`. Absent
  // when it has none. Carried by `getBlock` and `getChildren`, like the note.
  icon?: string
  cover?: NodeCover
  // How the list under it shows (V1, docs/plans/views.md): sorted,
  // filtered, grouped. Absent when it shows your order, every row.
  view?: BlockView
  // A row its tag's formula builds (backlog #31): its typed text, which its
  // editor holds, and where it stands in `content`, the built text. Absent
  // on any other block and once building stopped. Carried by `getBlock`,
  // `getChildren` and a list of entries' rows, like the note.
  built?: BuiltText
  // A row whose building an edit outside Aleph stopped: its text is its own,
  // and its menu offers to build it again from this tag.
  buildStopped?: StoppedBuild
}

/**
 * A node's text and other names (docs/plans/other-names.md), as "Make main"
 * and its undo leave them.
 */
export interface NodeNames {
  content: string
  names: string[]
}

/**
 * A row under a block as the tree holds it, whatever the block's view shows
 * (a view that hides done tasks leaves some out of its list): what a merge
 * moves and the positions it places among.
 */
export interface ChildPlace {
  placementId: string
  blockId: string
  position: string
}

export interface Placement {
  id: string
  blockId: string
  parentId: string | null
  position: string     // fractional index key (lexicographic string)
  createdAt: number
  // True when this placement was created as a *reference* — the user
  // @-mentioned the canonical block here, or drag-cloned it. The writer
  // keeps it as `[[ref:…]]`. For a filed node the clone rule no longer reads
  // it: every place outside the Library is a clone once there are two
  // (docs/plans/library-home-clones.md, D4). It still decides for a node
  // never filed, such as a definition's Fields bindings. False for
  // categorization placements (Library entries from #tag, fresh blocks at
  // their first home, pinned/sidebar entries). Optional in the type to
  // allow legacy code paths and tests to keep working without the field;
  // the Rust side serializes it as `isReference` and parses missing as
  // false (matching the column default).
  isReference?: boolean
}

export interface BlockWithPlacement {
  block: Block
  placement: Placement
  placementCount: number  // outline placements only
  // How many `block_property_values` rows reference this block via
  // `ref_block_id` — i.e. the number of property fields rendering this
  // block as their value. Combined with `placementCount`, gives the total
  // number of "renderings" of the block (the clone-bullet decision uses
  // `placementCount + propValueRefCount > 1`).
  // Optional so reference-entry adapters that only know placement-side
  // counts keep type-checking — readers default `?? 0`.
  propValueRefCount?: number
  // Total references to this block: placements + property-value usages
  // + inline mentions from other blocks. The reference badge in the UI
  // shows `referenceCount - 1` (excluding the current rendering, whether
  // it's a placement or a property value).
  referenceCount: number
  // An orphan (O7): untagged, in the Library, with no place outside it and
  // nothing referencing it. Set by `getChildren` on the Library's own rows;
  // absent elsewhere. The row shows an "Orphan" chip.
  orphan?: boolean
  // Its place in its list's view (V1), set when the list has one: the
  // list shows in this order, under these groups, and keeps your order for
  // every edit.
  view?: ViewPlace
  // Tags attached to this block, prefetched alongside the placement so
  // the row's first paint already has them. Optional so existing
  // construction paths that don't have a tag list (ReferenceEntry-shaped
  // shims, in-memory builds in tests) keep compiling — useTags falls
  // back to an async fetch when this is absent.
  tags?: string[]
  // A search hit's other names that matched the query where its own name
  // didn't (docs/plans/other-names.md), set by `searchBlocks`. The @ menu
  // lists a row for each, whose link takes that name as its label.
  matchedNames?: string[]
  // A search hit found only as what was typed may have meant (S5,
  // docs/plans/s5-one-search.md, The rule 5): by a typo's neighbours,
  // which `near` names and its marks draw whole, or by a word holding a
  // typed one inside it (`near` empty). A picker lists such rows under a
  // label, and Enter alone never picks one.
  near?: string[]
  // This placement is a clone: a pill with a diamond bullet, and children
  // typed under it stay local (docs/plans/library-home-clones.md, D4). Set
  // by the outline's listing queries; absent on rows built elsewhere, which
  // fetch it (`isClonePlacement`).
  isClone?: boolean
  // Ancestor chain (root → parent) for breadcrumb display in search /
  // mention surfaces. Populated only by callers that need it
  // (e.g. searchBlocks); omitted elsewhere to avoid the breadcrumb
  // walk on hot paths like getRoots/getChildren.
  ancestors?: AncestorEntry[]
  // For a field's value with no place of its own: the node and the field
  // that hold it, which the pickers show as its path. Set where `ancestors`
  // is.
  heldIn?: ValueHolder
  // What the row draws besides, brought by its list's read (EA6), so the
  // row reads nothing for itself as it mounts. Absent on rows built
  // elsewhere, and on a long list's rows past its first
  // (`ROW_FACTS_CAP`), which read them.
  facts?: RowFacts
}

/**
 * Where a field's value with no place of its own is held: the node's path,
 * the node last, and the field's name. The pickers show it as the value's
 * path ("Ximena › idade"), so three values reading "13" can be told apart
 * (Miguel's answer of 2026-10-15).
 */
export interface ValueHolder {
  path: AncestorEntry[]
  field: string
}

/** A tag by its block and its name, as a setting that names one reads it. */
export interface NamedTag {
  tagId: string
  name: string
}

/**
 * The tag every new clipping from a PDF takes (Settings › PDFs, TASKS.md
 * 2026-10-18), kept as `:CLIPPINGS: on` on the tag's own drawer.
 */
export type ClippingsTag = NamedTag

/**
 * The tag each Calendar level gives its nodes now (Settings › Calendar,
 * docs/plans/calendar-tags.md): null for a level with none, and for one whose
 * tag is in the Trash.
 */
export type CalendarLevelTags = Record<'year' | 'month' | 'day', NamedTag | null>

export interface BlockTag {
  blockId: string
  tag: string
  createdAt: number
}

/**
 * What a property will accept as a value.
 *
 * `freeform` — anything the user types.
 * `fixed` — only the values the definition's `Options` container holds.
 * `nodes`: only a node, one the definition's search finds, or any node while
 * it has no search that asks for something.
 *
 * Declared, never inferred. Before this existed the constraint was derived
 * as `resolvedOptions.length > 0`, so a definition that happened to gain a
 * child silently became a picker with no way to say otherwise.
 *
 * A third mode, `tagged`, made a value a node carrying a tag; it was the
 * type's job, and a Search result type took it over until 2026-11-24
 * (docs/plans/property-types.md). The loader migrates it.
 */
export type ValuesMode = 'freeform' | 'fixed' | 'nodes'

/**
 * The section a part-of field's values list its holders under until the
 * field is given a name (Miguel's answer of 2026-10-18).
 */
export const PART_OF_SECTION_NAME = 'Parts'

/**
 * The name a field's values list its holders under: its own, "Parts" for a
 * part-of field with none, or null, and they stay in References.
 */
export function inverseSectionName(def: { inverseName: string | null; partOf: boolean }): string | null {
  return def.inverseName ?? (def.partOf ? PART_OF_SECTION_NAME : null)
}

export interface PropertyDefinition {
  id: string           // block ID (it's a real block under * Properties)
  name: string         // block content = human-readable name
  type: PrimitiveType  // from :TYPE: drawer property
  multi: boolean       // from :MULTI: drawer property (default true)
  /** From `:VALUES:`. Absent in the org file means `freeform`. */
  valuesMode: ValuesMode
  /**
   * From `:SUGGEST:`. Absent in the org file means `true`, which is what
   * every property did before the flag existed: the value editor offers
   * blocks already used as values for this property.
   *
   * Independent of {@link valuesMode} on purpose — a `fixed` property can
   * still want to surface values it held before the option list existed.
   */
  suggestSaved: boolean
  /**
   * From `:DEFAULT:` (FD4): the value a block takes when a tag binding the
   * field is added and it has none. Null for none.
   */
  defaultValue: string | null
  /**
   * From `:SET_BY:`: what sets the field's value, shown read only and never
   * written to its holders: a system variable (docs/plans/system-variables.md)
   * or the definition's formula (FX4). Null when the user sets it.
   */
  setBy: FieldSetBy | null
  /**
   * From `:INVERSE:`: the name the nodes its values point at list its
   * holders under, in a section under their Properties (inverse relations,
   * docs/plans/part-of-and-inverse.md). Null: they stay in References.
   */
  inverseName: string | null
  /**
   * From `:PART_OF:`: a holder of the field is part of its value (a city of
   * its country), which chains; the value lists its parts, under "Parts"
   * until the field is given a name, and the Part of clause follows the
   * chain (docs/plans/part-of-and-inverse.md).
   */
  partOf: boolean
  /**
   * From `:FROM_PARENT:`: an empty value takes the row above's, once, when
   * the two meet (docs/plans/field-from-parent.md).
   */
  fromParent: boolean
  /**
   * From `:DATE_SHOW:`: what a Date field's cell shows of a value, its day,
   * its time or both; the stored value never changes
   * (docs/plans/date-display.md). `both` for every other type.
   */
  dateShow: DateShow
  /** The tags whose Fields hold it, by name: what the part-of switch's line names. */
  onTags: string[]
  /**
   * Each tag whose Fields hold it, with the heading and switch it sets on
   * the field, null where it takes the field's own (`:INVERSE_FOR:`,
   * `:PART_OF_FOR:`, docs/plans/inverse-by-tag.md).
   */
  tagSettings: TagFieldSetting[]
  /**
   * For Values · nodes: the tag its first source search asks for, read
   * from that search's first tag clause, and the tag a new value is given.
   * Null when no search asks for one, and for the other types.
   */
  sourceTag: string | null
  /** For Values · nodes: whether the definition has a source search at all. */
  hasSource: boolean
  createdAt: number
  updatedAt: number
}

/**
 * What sets a field's value when the user doesn't (`:SET_BY:`): a system
 * variable, live on its type, or the definition's formula, on every type,
 * worked out for each node that has the field (FX4,
 * docs/plans/fx4-formulas-in-fields.md 2.4).
 */
export type FieldSetBy = SystemVariableId | 'formula'

/** The fields of a definition a caller may change. Absent means "leave as is". */
/**
 * A field's heading and part-of switch for one tag that carries it
 * (docs/plans/inverse-by-tag.md): each null where the tag goes as the
 * field's own; a heading of '' for none, its holders left in References.
 */
export interface TagFieldSetting {
  tagId: string
  /** The tag's name, as its chip shows it. */
  tag: string
  inverseName: string | null
  partOf: boolean | null
}

/** A change to a tag's settings on a field: a key left out keeps what it has. */
export interface TagFieldSettingPatch {
  inverseName?: string | null
  partOf?: boolean | null
}

export interface PropertyDefinitionPatch {
  name?: string
  type?: PrimitiveType
  multi?: boolean
  valuesMode?: ValuesMode
  suggestSaved?: boolean
  /** The field's default (FD4); null clears it. */
  defaultValue?: string | null
  /** What sets the field's value: a system variable or a formula; null for the user. */
  setBy?: FieldSetBy | null
  /** The name its values' nodes list the holders under; null clears it. */
  inverseName?: string | null
  /** A holder is part of its value. */
  partOf?: boolean
  /** An empty value takes the row above's. */
  fromParent?: boolean
  /** What a Date field shows of a value: its day, its time or both. */
  dateShow?: DateShow
}

export interface TagSchemaProperty {
  tag: string
  propertyId: string   // references a PropertyDefinition block ID
  position: number     // ordering within the tag
  // Per-tag required flag (Stage 6). When true, applying this tag to a
  // block surfaces the inline required-fields prompt for any of the
  // tag's required properties that don't yet have a value. The same
  // property def can be required on one tag and optional on another.
  required: boolean
  createdAt: number
}

/**
 * What `bind_typed_field_row` did, so it can be undone exactly.
 *
 * Typing a name into a tag's `Fields` container resolves to a property
 * definition bound to that tag — which may mint the definition, replaces the
 * typed row's placement with a reference to it in every `Fields` container
 * holding the row, and trashes the row once nothing else holds it. Three
 * different things, each conditional, so the inverse has to be told which
 * ones happened.
 *
 * It predates the store's `removePlacement` undo keeping the placement's id
 * (2026-12-02), when a batch of placement commands could not name it twice.
 */
export interface BoundFieldRow {
  /** The definition the row now names. */
  defId: string
  /** The block the user typed into. */
  placeholderId: string
  /** Whether this bind created `defId`, or found one already named that. */
  defWasCreated: boolean
  replacements: Array<{
    fieldsId: string
    position: string
    /** The placement this replaced, or null if the row had none there. */
    placeholderPlacementId: string | null
    createdPlacementId: string
  }>
  /** Whether the typed row was trashed for having nothing left holding it. */
  placeholderTrashed?: boolean
}

/**
 * One entry in a tag's Fields picker (`searchFieldCandidates`).
 *
 * `usageCount` is how many blocks carrying the tag hold a value for the
 * property — the reason it is listed first. `bound` means the tag already
 * binds it: listed greyed, never picked.
 */
export interface FieldCandidate {
  definition: PropertyDefinition
  usageCount: number
  bound: boolean
}

export interface FieldCandidates {
  candidates: FieldCandidate[]
  /**
   * Keys the tag's blocks hold values under with no definition behind them,
   * ranked with the used definitions. Picking one turns it into a property
   * (`promoteAdhocKey`) and binds it.
   */
  adhocKeys: AdhocFieldCandidate[]
  /**
   * Whether some live definition has exactly the typed name — decided over
   * ALL definitions, never just the capped list. When true the picker offers
   * no Create entry, since leaving the row would bind that definition.
   */
  exactMatch: boolean
}

/**
 * What `promoteAdhocKey` changed, so `unpromoteAdhocKey` can put it back.
 *
 * An ad-hoc key is a drawer key no definition's name slugs to. Promoting it
 * gives it a definition — an existing one of that exact name, or a new text
 * property — and links every row holding the key to it. A block that
 * already had a row for that definition keeps that row, and the ad-hoc
 * row's values move into it.
 */
export interface PromotedAdhocKey {
  key: string
  definitionId: string
  definitionCreated: boolean
  relinkedRowIds: string[]
  movedValues: Array<{ valueId: string; fromRowId: string; fromPosition: number; toRowId: string }>
}

/** An ad-hoc key on blocks carrying a tag, for the Fields picker. */
export interface AdhocFieldCandidate {
  key: string
  usageCount: number
}

/** The two containers a tag holds. */
export type TagContainerKind = typeof FIELDS_KIND | typeof TEMPLATE_KIND

/**
 * A tag's containers and a field's Options: with the tag and the field
 * themselves, they list in the schema's order and take no view (V1,
 * 2026-10-11).
 */
export function isSchemaContainerKind(kind: string | null | undefined): boolean {
  return kind === FIELDS_KIND || kind === TEMPLATE_KIND || kind === OPTIONS_KIND
}

/**
 * What `addTagSlotRow` made: an empty row inside a tag's `Fields` or
 * `Template` container, and the container too when the tag had none.
 *
 * `+ Add field` and `+ Add template content` on a tag page. A bare tag has
 * no containers in the org file until one of these is used.
 */
export interface AddedTagSlotRow {
  containerId: string
  /** The container's placement under the tag, so the page can open it. */
  containerPlacementId: string
  /** Whether this call created the container. Undo trashes it as well. */
  containerCreated: boolean
  row: BlockWithPlacement
}

/**
 * A field taken off a block ("Remove from this block"): its row and values as
 * they were, whether a tag's binding hid it, and the nodes it put in the
 * Trash. Undo puts them back.
 */
export interface HiddenBlockField {
  blockId: string
  propertyId: string | null // null for a key no property defines, named by `key`
  key: string | null
  /** The block's field row, as SQLite held it; null when the block had none. */
  row: Record<string, unknown> | null
  values: Array<Record<string, unknown>>
  /** The hide marked the field hidden on the block (a tag binds it). */
  hidden: boolean
  /** The nodes its values named that the hide put in the Trash, as a removed value's (backlog #1840). Undo brings them back. */
  trashed: string[]
}

// What deleting a tag would cost, for the confirmation that precedes it.
//
// Both numbers are shown because they are affected differently. The blocks
// lose the tag; the search nodes keep a filter that now names a tag nothing
// carries, and go on returning nothing until someone edits them. Rewriting
// their queries automatically would silently widen a two-clause filter into a
// one-clause one, which is the kind of change nobody notices until the
// results are wrong.
export interface TagUsage {
  /** Blocks carrying the tag. */
  blockCount: number
  /** Search nodes whose saved query filters on it. */
  searchNodeCount: number
  /** Tags that extend it (T7), which lose what they inherit from it. */
  extendedByCount: number
}

/**
 * A tag's task setting (T9, docs/plans/t9-tag-driven-tasks.md): whether its
 * blocks are tasks, and the field the checkbox sets. `off` is a child tag
 * overruling a parent's `on`. `doneId` and `todoId` are option blocks of the
 * field; a Boolean field has neither (ticked is `true`).
 */
export interface TagTaskSetting {
  mode: 'on' | 'off'
  fieldId: string | null
  doneId: string | null
  todoId: string | null
}

/** A field a tag's checkbox can set, with its options when it has any. */
export interface TaskFieldChoice {
  id: string
  name: string
  type: PrimitiveType
  options: Array<{ id: string; label: string }>
}

/** What a tag's page needs for its task rows. */
export interface TagTaskInfo {
  /** Its own setting, or null when it takes the nearest tag's up its lineage. */
  own: TagTaskSetting | null
  /** The setting its blocks follow: its own, or the nearest tag's. */
  effective: TagTaskSetting | null
  /** The tag the effective setting comes from, when it isn't this one. */
  fromTag: string | null
  /**
   * What the tag would follow with no setting of its own: the nearest tag
   * above it with one, and that tag. Null when none does.
   */
  parent: { setting: TagTaskSetting; fromTag: string } | null
  /** The fields the checkbox can set: own and inherited, with Fixed options, or Boolean. */
  fields: TaskFieldChoice[]
}

/** A block whose checkbox a task change gave or took, and its state before. */
export interface TaskBoxChange {
  blockId: string
  before: TaskState | null
}

/** One field's values, as a tick or an untick found them, for its undo. */
export interface TaskFieldSnapshot {
  blockId: string
  /** The field's definition. */
  propertyId: string
  values: Array<{ value: string; refBlockId: string | null; refContent: string | null }>
}

/** What `set_task_state` changed. */
export interface TaskStateChange {
  /** The parents the block sits under, whose counts change. */
  parents: string[]
  /** The mapped fields a tick or an untick set, as they were (T9). */
  fields: TaskFieldSnapshot[]
  /**
   * A tick on a repeating task (docs/plans/datetime.md, DT3) moved its dates
   * on and left it to do: what it held before, for the undo. Null otherwise.
   */
  repeat: RepeatReceipt | null
}

/** What a repeating task held before a tick moved its dates on (DT3). */
export interface RepeatReceipt {
  blockId: string
  planning: string | null
  note: string
  lastRepeat: number | null
  /** Its values whose stamps moved: the value string and the block's text. */
  values: Array<{ valueId: string; value: string; refBlockId: string; content: string }>
}

/** What `set_tag_task` changed, so the caller can record the inverse. */
export interface SetTagTaskResult {
  before: TagTaskSetting | null
  after: TagTaskSetting | null
  /** The blocks that gained or lost a box. */
  boxes: TaskBoxChange[]
  /** The fields put in step with a box, as they were. */
  fields: TaskFieldSnapshot[]
}

/** What `set_tag_extends` changed, so the caller can record the inverse. */
export interface SetTagExtendsResult {
  /** The names the tag extended before, in order. */
  before: string[]
  /** And after. */
  after: string[]
  /** The Template rows the change copied onto blocks; undo takes them away. */
  seeded: string[]
  /** The boxes the change gave or took (T9), and the fields it put in step. */
  tasks: SetTagTaskResult
}

/**
 * What `delete_tag` removed, so the caller can record the inverse.
 *
 * Read BEFORE the delete, inside the same transaction: afterwards there is
 * nothing left to ask.
 */
/**
 * What deleting one rendering did (O7): only that placement went, or it was
 * the node's last place outside the Library and the node went to the trash.
 */
/**
 * What deleting one rendering did. A detached placement carries its kind, so
 * undo puts back an @-mention clone as a clone and the node's own row as the
 * node (docs/plans/library-home-clones.md, D2).
 */
/**
 * What deleting one rendering did. A detach that left the node with no place
 * outside the Library took its pin too (`unpinned`, the pin's placement, for
 * the undo to put back). `'trashed'` covers an empty row removed for good,
 * which `restoreBlock` brings back the same way (`takeAwayEmpty`).
 */
export type DeletedRendering =
  | {
      kind: 'detached'
      isReference: boolean
      unpinned: { placementId: string; position: string } | null
      /**
       * The node stands nowhere but the Library now, kept there because
       * something names it (2026-11-14): how many field values and mentions,
       * for the toast that says so.
       */
      staysNamed?: { values: number; mentions: number }
    }
  | { kind: 'trashed' }

/**
 * A row Aleph took away for good as it tidied the outline: one swapped for
 * the node its one link names (`convertToClone`). Such a row holds its text and its one place, and nothing else, so it
 * leaves nothing for the Trash to keep; this is all an undo needs to make it
 * again as it was (your answer of 2026-10-28: the Trash lists what you
 * deleted).
 */
export interface RemovedRow {
  block: { id: string; content: string; type: ContentKind | null; createdAt: number; updatedAt: number }
  placement: { id: string; parentId: string | null; position: string; createdAt: number; isReference: boolean }
  /**
   * The rows that sat under it in the trash, each its place's id and its
   * position there, moved out to where it stood as it went: a pill row
   * whose last row you deleted turns back into its node, and only that row
   * stays in the Trash (your Inbox, 2026-11-15). Its undo puts them back
   * under it.
   */
  held?: Array<{ placementId: string; position: string }>
}

/** A row swapped for its node: the node's new placement, and the row when it went for good (null: it went to the trash). */
export interface ConvertedToClone extends BlockWithPlacement {
  removed: RemovedRow | null
}

/** What deleting a Library row would touch: the counts its warning gives. */
export interface LibraryNodeUsage {
  /** Places outside the Library: its rows there and the rows that stand for it. */
  places: number
  /** Blocks whose text links to it: Delete everywhere leaves each the plain label. */
  mentions: number
  /** Property values that name it, each given a plain block. */
  values: number
}

/**
 * What tagging a block did besides the tag (`addTag`), for its undo: the
 * tag's block when the tag was new, and the rows of the tag's Template copied
 * under the block.
 */
export interface AddedTag {
  /** The tag's block under Tags, when tagging made it. */
  tagBlockCreated: string | null
  /** The Template's top-level rows, copied under the block. */
  seeded: string[]
  /** The values its fields' defaults wrote (FD4), which undo takes back. */
  defaulted?: string[]
  /**
   * The rows of its Templates the block kept out until the tag came on
   * afresh, which gave them back (docs/plans/template-rows-you-delete.md):
   * undo keeps them out again.
   */
  undeclined?: string[]
}

/**
 * What deleting a Library row did (O7, `dissolveLibraryNode`), in enough
 * detail to undo it exactly. The node went to the Trash keeping every place
 * it held (the user's answers of 2026-11-14 and 2026-11-15).
 */
export interface DissolvedLibraryNode {
  blockId: string
  /** The rows that stood for it, gone to the Trash with their rows. */
  standIns: string[]
  /** Blocks whose text linked to it, with the text they had and the plain text they took. */
  mentions: Array<{ blockId: string; before: string; after: string }>
  /**
   * Values that named it, the plain block each now names, and the label each
   * stored before (its own, or empty when it followed the node), which undo
   * puts back: the value's label follows its plain block meanwhile.
   */
  values: Array<{ valueId: string; plainId: string; label: string }>
}

export interface DeletedTag {
  /** Every block that carried the tag. */
  carriers: string[]
  /** Property definition ids the tag's schema bound. */
  bindings: string[]
  /** The tag's block under the Tags anchor, if it had one. */
  tagBlockId: string | null
  /** The boxes the delete took (T9), for the undo to give back. */
  tasks: SetTagTaskResult
}

/**
 * A block a tag goes back on (`put_tag_back_on_blocks`): the undo of the
 * tag taken off it, a tag's delete among them, many blocks in one call.
 */
export interface TagBackItem {
  blockId: string
  /** The box taking the tag off took, given back as it was (T9). */
  boxes?: TaskBoxChange[]
}

/**
 * A section under a block's Properties: the blocks whose fields point at it,
 * under the name those fields' definitions give (`:INVERSE:`), every field
 * of that name together (inverse relations, docs/plans/part-of-and-inverse.md).
 */
export interface InverseRelation {
  name: string
  /**
   * A place's Made here (docs/plans/map-section.md, part 2): the notes made
   * there, read by window as `{ kind: 'made' }`, in place of a field's.
   */
  made?: true
  propertyIds: string[]
  /** Its first entries, `LIST_FIRST_WINDOW` at most; a window reads the rest (EA10). */
  entries: ReferenceEntry[]
  /** How many entries it lists. */
  total: number
}

/**
 * A template copy whose marks a tag replace cleared: an edited copy of the
 * old tag's Template, the row's own now (`:TEMPLATE_TAG:`,
 * `:TEMPLATE_SOURCE:`), kept for the undo to put back.
 */
export interface ClearedTemplateMark {
  blockId: string
  tag: string
  sourceId: string | null
}

/**
 * What replacing one tag with another did, part by part, in the shapes the
 * history's commands take (TASKS.md, Properties & tags;
 * docs/plans/tag-deletion.md, Replace with another tag). One write did it;
 * the renderer records each part as already applied, so one undo takes it
 * all back and a redo replays it.
 */
export interface ReplacedTag {
  /** The tag replaced, and the one in its place. */
  old: string
  next: string
  /** Each carrier that lacked `next` and took it, with what adding it did. */
  added: Array<{ blockId: string; receipt: AddedTag }>
  /** Unedited copies of `old`'s Template, trashed. */
  copiesTrashed: string[]
  /** Edited copies, kept as their rows' own. */
  marksCleared: ClearedTemplateMark[]
  /** Search nodes whose query named `old`, rewritten to `next`. */
  queries: Array<{ blockId: string; before: SearchQuery | null; after: SearchQuery | null }>
  /** Tags that extended `old`, extending `next` now (or nothing, where that would loop). */
  lineage: Array<{ tagId: string; before: string[]; after: string[]; seeded: string[]; tasks?: SetTagTaskResult }>
  /** Texts that linked `old`'s block, linking `next`'s now. */
  links: Array<{ blockId: string; before: string; after: string; kind: BlockKind | null }>
  /** Field values that pointed at `old`'s block, pointing at `next`'s now. */
  values: Array<{ valueId: string; oldLabel: string; newRefBlockId: string; newLabel: string; oldRefBlockId: string }>
  /** The workspace's clippings tag, moved from `old` to `next`, by tag id. */
  clippingsTag: { before: string | null; after: string | null } | null
  /** What Aleph used `old` for (CLAUDE.md, rule 12), moved to `next`, by tag id. */
  ownRole: { role: OwnTagRole; before: string | null; after: string | null } | null
  /** Default tags for children: tags whose children took `old`, and `old`'s own setting. */
  childTags: Array<{ tagId: string; before: string | null; after: string | null }>
  /** The delete of `old` itself, as `deleteTag` reports it. */
  deleted: DeletedTag
}

// Returned by `get_missing_required_props` — one entry per required
// property def the block hasn't yet filled for a given tag.
export interface MissingRequiredProp {
  propertyId: string
  name: string
  propertyType: PrimitiveType
  propertyMulti: boolean
}

export type PropertySource = 'tag' | 'adhoc' | 'trashed'

/**
 * Where a field lives on a block (docs/plans/p3-tag-changes-without-a-row-per-block.md).
 * An empty field a tag gives has no stored row: its `id` is computed from
 * the block and the definition, and the first value written creates the
 * row under it. So a write names all three, and the id stays valid whether
 * the row exists or not. A `BlockProperty` carries all three.
 */
export interface FieldAddress {
  /** The field's row id, as the read gave it out. */
  id: string
  blockId: string
  /** The definition, or null for an ad-hoc key, which always has its row. */
  propertyId: string | null
}

/**
 * What removing a field's value did besides (2026-11-14): the node it named,
 * gone to the Trash with it, when that node lived only in the field and held
 * something (text, a note, rows, an image); null otherwise.
 */
export interface RemovedValue {
  trashed: string | null
}

/**
 * What binding a field's value to another node did besides: the node the
 * value held before, put in the Trash when nothing else held it; null
 * otherwise. Its undo brings that node back before binding to it again.
 *
 * A pick that replaces a value typed in its cell lists that value in the
 * Trash as a removed value is (your answer of 2026-11-20): `replaced` is the
 * text the node held at the pick, before it went back to what the cell held
 * when it was entered; the undo puts it back. Null when the pick listed nothing.
 */
export interface ReboundValue {
  trashed: string | null
  replaced?: string | null
}

/**
 * The text a rebind trades with the Trash (2026-11-20). `entered`, on a pick:
 * what the cell held when it was entered, which the value it replaces goes to
 * the Trash's list with, when it is not empty and nothing else holds the
 * value. `back`, on an undo or redo that brings a node out of the Trash: the
 * text it held before a pick listed it (`ReboundValue.replaced`). `exact`, on
 * an undo: the value takes back the node it held as it stands, even while its
 * text is one link, which the step's typing then takes back (backlog #1928).
 */
export interface RebindText {
  entered?: string | null
  back?: string | null
  exact?: boolean
}

export interface PropertyValue {
  id: string
  propertyId: string
  value: string
  refBlockId: string | null
  position: number
  createdAt: number
  updatedAt: number
  /**
   * A Date value's repeater, as its stamp holds it (`+1w`, `++2d`, `.+1m`;
   * DT4, docs/plans/datetime.md). Absent on a value that doesn't repeat.
   */
  repeat?: string
}

export interface BlockProperty {
  /** The stored row's id; an empty tag field's is the one its first value creates (`FieldAddress`). */
  id: string
  blockId: string
  /**
   * The definition this row is a value of, or null for an ad-hoc key — a
   * drawer key on a block that no definition's name slugs to. Such a key is
   * written back verbatim, and "Turn into property" (`promoteAdhocKey`)
   * gives it a definition.
   */
  propertyId: string | null
  key: string          // resolved from property definition's name (for display)
  propertyType: PrimitiveType  // resolved from property definition
  propertyMulti: boolean       // resolved from property definition
  // Also resolved from the definition, and carried here for the same reason
  // as the two above: the value editor needs them on every value row, and
  // fetching every definition per row would be one IPC call per value.
  propertyValuesMode: ValuesMode
  propertySuggestSaved: boolean
  /** The definition's `sourceTag`: what a new node in a Values · nodes cell is tagged with. */
  propertySourceTag: string | null
  /** The definition's `hasSource`: with none, any node is a value. */
  propertyHasSource: boolean
  /** The definition's `setBy`: the variable or formula whose value the cell shows, read only. */
  propertySetBy: FieldSetBy | null
  /** The definition's `dateShow`: what a Date cell shows of a value (docs/plans/date-display.md). */
  propertyDateShow: DateShow
  // True when this property is marked required on at least one of the
  // block's tags (Stage 6). Empty value cells render with a "required"
  // affordance to surface the constraint in-place.
  isRequired?: boolean
  source: PropertySource
  /**
   * The tag of the block that brings this field: the first, in the order
   * the block got its tags, whose fields hold it, its own or inherited (a
   * field #cliente has from #empresa is #cliente's). Null for a field no
   * tag of the block binds. Its colour is the field's bullet's in the
   * block's Properties table.
   */
  fromTag: string | null
  /**
   * A field a tag of the block binds that × took off this block (P3). It
   * comes with no values, and the section lists it in its tray, where
   * "+ field" shows it again.
   */
  hidden?: boolean
  values: PropertyValue[]
  createdAt: number
  updatedAt: number
}

export interface CalendarPath {
  dayId: string
  monthId: string
  yearId: string
}

// ---------------------------------------------------------------------------
// References / Backlinks
// ---------------------------------------------------------------------------

// A block listed by one of its places, with the path to it: a row as its
// list's read brings it (EA6), whole, with its tags, counts and facts.
export interface ReferenceEntry extends BlockWithPlacement {
  ancestors: AncestorEntry[]
}

// One entry in the "Cloned in" section. The hoisted block has a clone under
// `parent`; the entry surfaces the parent (rendered as an OutlineItem)
// with breadcrumbs that stop at the grandparent — the clone itself is not
// repeated, since the hoisted view already shows it.
export interface ClonedInEntry {
  parent: BlockWithPlacement
  clonedBlockId: string
  ancestors: AncestorEntry[]
}

export interface PropertyReferenceGroup {
  propertyName: string
  propertyId: string
  entries: ReferenceEntry[]
  total: number
}

export interface BlockReferences {
  mentionedIn: ReferenceEntry[]
  mentionedInTotal: number
  clonedIn: ClonedInEntry[]
  clonedInTotal: number
  appearsAsProperty: PropertyReferenceGroup[]
  /**
   * The tag BLOCKS whose `Fields` container binds this property.
   *
   * Was `string[]` — tag names — because tags were not blocks and the panel
   * drew an outline-ish row by hand for each one. They are blocks now: they
   * live under the Tags anchor, they hold `Fields` and `Template`, and they
   * render through the row primitive like everything else.
   */
  usedByTags: ReferenceEntry[]
  /** The nodes holding this property with no tag giving it, ad hoc (docs/plans/ad-hoc-keys.md, step 4). */
  heldBy: ReferenceEntry[]
  /**
   * The tag blocks that extend this one (T7). Only populated when the hoisted
   * block is a tag.
   */
  extendedBy: ReferenceEntry[]
  /**
   * The clippings of the PDF this block holds (MD2b), wherever they are:
   * every quote block whose `:NOTER_DOCUMENT:` names the PDF, and the quote
   * blocks with a place under this block that name none, from before a
   * clipping carried its PDF. Empty for a block holding no PDF.
   */
  clippings: ReferenceEntry[]
  /** The PDF a clipping was clipped from (its `:NOTER_DOCUMENT:`); null for any other block. */
  clipDocument: string | null
  /**
   * A clipping's rows holding its PDF, each at its first place: "Clipped
   * from" (your answer of 2026-11-13). Empty for any other block, or when
   * the PDF's row is gone.
   */
  clippedFrom: ReferenceEntry[]
  /** A clipping's siblings: the other clippings of the same PDF, in page order. */
  otherClippings: ReferenceEntry[]
}

export interface UnlinkedMentions {
  entries: ReferenceEntry[]
  total: number
}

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
}

/**
 * A row of the Trash view (TV1, docs/plans/trash-view.md): a trashed block
 * as References lists one, with where it was, when it went, and the
 * trashed blocks it stands for (exact duplicates from the same place, newest
 * first). A trashed block with nothing to show is not listed (EA4,
 * docs/plans/ea4-trash-from-the-index.md).
 */
export interface TrashEntry {
  ids: string[]
  trashedAt: number
  entry: ReferenceEntry
  /** A value's entry: the row and the field it came from (`trash.value_from`); null for any other. */
  from: TrashFrom | null
}

/**
 * What a restore did. A tag, or a tag's Fields or Template, restored beside
 * a live one joins it (EA13d; backlog #155): `joinedInto` names that one,
 * and the restored block is gone, so the restore leaves no step for an undo.
 */
export interface RestoredBlock {
  joinedInto: string | null
}
